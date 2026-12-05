import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { redactSensitiveTestText } from '../test-context.js';
import { SchemaTestRunner } from '../schema/schema-test-runner.js';
import type {
  DirectFunctionHandler,
  DirectTargetDescriptor,
  DirectTestAdapterConfig,
  HttpEndpointTestDescriptor,
  HttpTestAdapterConfig,
  PythonTargetDescriptor,
  PythonTestAdapterConfig,
  RuntimeAuditEvent,
  RuntimePolicyExecutionInput,
} from './adapter-test-types.js';

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_OUTPUT_BYTES = 32_768;
const DEFAULT_MAX_HTTP_RESPONSE_BYTES = 1_048_576;
const DEFAULT_MAX_PYTHON_STDOUT_BYTES = 1_048_576;
const DEFAULT_MAX_PYTHON_STDERR_BYTES = 65_536;

const PYTHON_MODULE_PATH_REGEX = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const PYTHON_FUNCTION_NAME_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function sanitizeAdapterText(
  raw: string,
  explicitSecrets: string[] = [],
  maxBytes = DEFAULT_MAX_OUTPUT_BYTES,
): string {
  let text = raw;
  for (const secret of explicitSecrets) {
    if (secret && secret.length > 0) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  text = redactSensitiveTestText(text);
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    const truncated = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
    return `${truncated}\n[TRUNCATED]`;
  }
  return text;
}

export class TestableHttpAdapter {
  private readonly baseUrl: string;
  private readonly authToken?: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly fetchFn: HttpTestAdapterConfig['fetchFn'];

  constructor(config: HttpTestAdapterConfig) {
    this.baseUrl = (config.baseUrl ?? '').replace(/\/+$/, '');
    this.authToken = config.authToken;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = config.maxResponseBytes ?? DEFAULT_MAX_HTTP_RESPONSE_BYTES;
    this.fetchFn = config.fetchFn;
  }

  async invoke(
    endpoint: HttpEndpointTestDescriptor,
    args: Record<string, unknown>,
    externalSignal?: AbortSignal,
  ): Promise<string> {
    if (!this.baseUrl) {
      throw new Error('Base URL is not configured for HTTP tool execution.');
    }
    if (!endpoint.path || !endpoint.method) {
      throw new Error('Verified endpoint method and path are required.');
    }
    if (endpoint.authRequired && !this.authToken) {
      throw new Error('Authentication required: authToken is not set.');
    }

    let resolvedPath = endpoint.path;
    const remainingArgs: Record<string, unknown> = { ...args };

    for (const param of endpoint.pathParameters) {
      const value = remainingArgs[param];
      if (value === undefined || value === null) {
        throw new Error(`Missing required route parameter "${param}"`);
      }
      const encoded = encodeURIComponent(String(value));
      resolvedPath = resolvedPath
        .replace(`:${param}`, encoded)
        .replace(`{${param}}`, encoded);
      delete remainingArgs[param];
    }

    const url = new URL(
      `${this.baseUrl}${resolvedPath.startsWith('/') ? '' : '/'}${resolvedPath}`,
    );
    const method = endpoint.method.toUpperCase();
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (this.authToken) {
      headers.Authorization = `Bearer ${this.authToken}`;
    }

    let body: string | undefined;
    if (method === 'GET' || method === 'HEAD') {
      for (const [k, v] of Object.entries(remainingArgs)) {
        if (v !== undefined && v !== null) {
          url.searchParams.set(k, String(v));
        }
      }
    } else if (Object.keys(remainingArgs).length > 0) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(remainingArgs);
    }

    const secrets = this.authToken ? [this.authToken] : [];
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([timeoutSignal, externalSignal])
      : timeoutSignal;

    let response;
    try {
      response = await this.fetchFn(url.toString(), {
        method,
        headers,
        body,
        signal,
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      throw new Error(`HTTP request failed: ${sanitizeAdapterText(rawMessage, secrets)}`);
    }

    const rawText = await response.text();
    if (Buffer.byteLength(rawText, 'utf8') > this.maxResponseBytes) {
      throw new Error(
        `HTTP response exceeded maximum size of ${this.maxResponseBytes} bytes`,
      );
    }

    if (!response.ok) {
      const safeErr = sanitizeAdapterText(rawText.slice(0, 500), secrets);
      throw new Error(`HTTP ${response.status} from ${method} ${endpoint.path}: ${safeErr}`);
    }

    return sanitizeAdapterText(rawText, secrets);
  }
}

export class TestableDirectTypeScriptAdapter {
  private readonly handlers = new Map<string, DirectFunctionHandler>();
  private readonly modules: Record<string, Record<string, unknown>>;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(config: DirectTestAdapterConfig = {}) {
    if (config.handlers) {
      for (const [id, fn] of Object.entries(config.handlers)) {
        this.handlers.set(id, fn);
      }
    }
    this.modules = config.modules ?? {};
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxOutputBytes = config.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  }

  registerHandler(functionId: string, handler: DirectFunctionHandler): void {
    this.handlers.set(functionId, handler);
  }

  async invoke(
    descriptor: DirectTargetDescriptor,
    args: Record<string, unknown>,
    explicitSecrets: string[] = [],
  ): Promise<string> {
    if (!descriptor.targetModulePath || !descriptor.functionName) {
      throw new Error(
        `Invalid direct target metadata for "${descriptor.functionName || descriptor.functionId}".`,
      );
    }

    let handler = this.handlers.get(descriptor.functionId);
    if (!handler) {
      const mod = this.modules[descriptor.targetModulePath];
      if (!mod) {
        throw new Error(
          `Target module "${descriptor.targetModulePath}" is not registered in isolated test fixtures.`,
        );
      }
      const candidate = mod[descriptor.functionName];
      if (typeof candidate !== 'function') {
        throw new Error(
          `Exported function "${descriptor.functionName}" not found in "${descriptor.targetModulePath}".`,
        );
      }
      handler = async (input) => {
        const orderedArgs = descriptor.parameterOrder
          ? descriptor.parameterOrder.map((key) => input[key])
          : Object.values(input);
        return (candidate as (...fnArgs: unknown[]) => unknown)(...orderedArgs);
      };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => handler!(args)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(`Direct TypeScript adapter timed out after ${this.timeoutMs}ms`),
            );
          }, this.timeoutMs);
        }),
      ]);
      if (timer) clearTimeout(timer);

      const serialized = typeof result === 'string' ? result : JSON.stringify(result);
      return sanitizeAdapterText(serialized ?? 'null', explicitSecrets, this.maxOutputBytes);
    } catch (err) {
      if (timer) clearTimeout(timer);
      const rawMessage = err instanceof Error ? err.message : String(err);
      throw new Error(sanitizeAdapterText(rawMessage, explicitSecrets, this.maxOutputBytes));
    }
  }
}

export class TestablePythonBridgeAdapter {
  private readonly pythonBin: string;
  private readonly bridgeScriptPath: string;
  private readonly workingDir: string;
  private readonly timeoutMs: number;
  private readonly maxStdoutBytes: number;
  private readonly maxStderrBytes: number;
  private readonly spawnFn: PythonTestAdapterConfig['spawnFn'];

  constructor(config: PythonTestAdapterConfig) {
    this.pythonBin = config.pythonBin ?? 'python3';
    this.bridgeScriptPath =
      config.bridgeScriptPath ?? path.resolve('/mock-sandbox', 'python', 'codeforge_bridge.py');
    this.workingDir = config.workingDir ?? '/mock-sandbox';
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxStdoutBytes = config.maxStdoutBytes ?? DEFAULT_MAX_PYTHON_STDOUT_BYTES;
    this.maxStderrBytes = config.maxStderrBytes ?? DEFAULT_MAX_PYTHON_STDERR_BYTES;
    this.spawnFn = config.spawnFn;
  }

  async invoke(
    descriptor: PythonTargetDescriptor,
    args: Record<string, unknown>,
    explicitSecrets: string[] = [],
  ): Promise<string> {
    if (!PYTHON_MODULE_PATH_REGEX.test(descriptor.modulePath)) {
      throw new Error(`Invalid Python module path "${descriptor.modulePath}"`);
    }
    if (!PYTHON_FUNCTION_NAME_REGEX.test(descriptor.functionName)) {
      throw new Error(`Invalid Python function name "${descriptor.functionName}"`);
    }

    const requestPayload = JSON.stringify({
      functionId: descriptor.functionId,
      modulePath: descriptor.modulePath,
      functionName: descriptor.functionName,
      args,
    });

    const sanitizedEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      PYTHONPATH: this.workingDir,
      PYTHONIOENCODING: 'utf-8',
    };

    return new Promise<string>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = this.spawnFn(this.pythonBin, [this.bridgeScriptPath], {
          cwd: this.workingDir,
          env: sanitizedEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        reject(
          new Error(`Failed to start Python bridge: ${sanitizeAdapterText(msg, explicitSecrets)}`),
        );
        return;
      }

      let stdoutBytes = 0;
      let stderrBytes = 0;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;

      const finishError = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore kill errors on already exited mock/process
        }
        finishError(new Error(`Python bridge execution timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      child.stdout.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
        stdoutBytes += buf.byteLength;
        if (stdoutBytes > this.maxStdoutBytes) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore
          }
          finishError(new Error(`Python bridge stdout exceeded ${this.maxStdoutBytes} bytes`));
          return;
        }
        stdoutChunks.push(buf);
      });

      child.stderr.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
        stderrBytes += buf.byteLength;
        if (stderrBytes <= this.maxStderrBytes) {
          stderrChunks.push(buf);
        }
      });

      child.on('error', (err) => {
        finishError(
          new Error(
            `Python bridge process error: ${sanitizeAdapterText(err.message, explicitSecrets)}`,
          ),
        );
      });

      child.on('close', (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        const stderrText = sanitizeAdapterText(
          Buffer.concat(stderrChunks).toString('utf8'),
          explicitSecrets,
        );
        if (signal) {
          reject(new Error(`Python bridge terminated by signal ${signal}: ${stderrText}`));
          return;
        }

        const stdoutText = Buffer.concat(stdoutChunks).toString('utf8').trim();
        if (code !== 0) {
          reject(
            new Error(
              `Python bridge exited with code ${String(code)}: ${
                stderrText || sanitizeAdapterText(stdoutText, explicitSecrets)
              }`,
            ),
          );
          return;
        }

        if (!stdoutText) {
          reject(new Error('Python bridge returned empty output'));
          return;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(stdoutText);
        } catch {
          reject(new Error('Python bridge returned invalid JSON output'));
          return;
        }

        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          typeof (parsed as { ok?: unknown }).ok !== 'boolean'
        ) {
          reject(new Error('Python bridge returned malformed contract response'));
          return;
        }

        const contract = parsed as { ok: boolean; result?: unknown; error?: string };
        if (!contract.ok) {
          reject(
            new Error(
              sanitizeAdapterText(
                contract.error ?? 'Python function returned an error',
                explicitSecrets,
              ),
            ),
          );
          return;
        }

        const serialized =
          typeof contract.result === 'string'
            ? contract.result
            : JSON.stringify(contract.result ?? null);
        resolve(sanitizeAdapterText(serialized, explicitSecrets));
      });

      child.stdin.write(requestPayload, 'utf8');
      child.stdin.end();
    });
  }
}

export async function executeWithTestableSecurityGate(
  input: RuntimePolicyExecutionInput,
  executeFn: (validatedArgs: Record<string, unknown>) => Promise<string>,
): Promise<{
  isError: boolean;
  text: string;
  auditEvents: RuntimeAuditEvent[];
}> {
  const startMs = Date.now();
  const auditEvents: RuntimeAuditEvent[] = [];
  const secrets = [input.authToken ?? '', input.expectedAuthToken ?? ''].filter(Boolean);
  const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  const recordAudit = (event: RuntimeAuditEvent): void => {
    auditEvents.push(event);
    input.onAudit?.(event);
  };

  if (
    input.approvalStatus === 'rejected' ||
    input.riskLevel === 'critical' ||
    input.riskLevel === 'unknown'
  ) {
    recordAudit({
      timestamp: new Date().toISOString(),
      toolName: input.toolName,
      adapterType: input.adapterType,
      riskLevel: input.riskLevel,
      status: 'denied',
      durationMs: Math.max(0, Date.now() - startMs),
      reason: 'Approval policy blocked execution',
    });
    return {
      isError: true,
      text: sanitizeAdapterText(
        'Tool execution blocked by runtime security policy.',
        secrets,
        maxOutputBytes,
      ),
      auditEvents,
    };
  }

  if (input.authRequired) {
    const provided = input.authToken;
    const expected = input.expectedAuthToken;
    if (!provided || (expected && provided !== expected)) {
      recordAudit({
        timestamp: new Date().toISOString(),
        toolName: input.toolName,
        adapterType: input.adapterType,
        riskLevel: input.riskLevel,
        status: 'denied',
        durationMs: Math.max(0, Date.now() - startMs),
        reason: 'Authorization check failed',
      });
      return {
        isError: true,
        text: sanitizeAdapterText(
          'Unauthorized: valid authorization token required.',
          secrets,
          maxOutputBytes,
        ),
        auditEvents,
      };
    }
  }

  const schemaRunner = new SchemaTestRunner();
  const compiled = schemaRunner.compileSchema(input.inputSchema);
  if (!compiled.ok || !compiled.validator) {
    recordAudit({
      timestamp: new Date().toISOString(),
      toolName: input.toolName,
      adapterType: input.adapterType,
      riskLevel: input.riskLevel,
      status: 'denied',
      durationMs: Math.max(0, Date.now() - startMs),
      reason: 'Schema compilation failed before invocation',
    });
    return {
      isError: true,
      text: sanitizeAdapterText(
        `Invalid tool schema: ${compiled.error ?? 'unknown schema error'}`,
        secrets,
        maxOutputBytes,
      ),
      auditEvents,
    };
  }

  const validation = schemaRunner.validatePayload(compiled.validator, input.args);
  if (!validation.valid) {
    recordAudit({
      timestamp: new Date().toISOString(),
      toolName: input.toolName,
      adapterType: input.adapterType,
      riskLevel: input.riskLevel,
      status: 'denied',
      durationMs: Math.max(0, Date.now() - startMs),
      reason: 'Input validation failed',
    });
    return {
      isError: true,
      text: sanitizeAdapterText(
        `Invalid tool arguments: ${validation.errors.join('; ')}`,
        secrets,
        maxOutputBytes,
      ),
      auditEvents,
    };
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const result = await Promise.race([
      executeFn(input.args as Record<string, unknown>),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Tool execution timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
    if (timer) clearTimeout(timer);

    recordAudit({
      timestamp: new Date().toISOString(),
      toolName: input.toolName,
      adapterType: input.adapterType,
      riskLevel: input.riskLevel,
      status: 'success',
      durationMs: Math.max(0, Date.now() - startMs),
    });

    return {
      isError: false,
      text: sanitizeAdapterText(result, secrets, maxOutputBytes),
      auditEvents,
    };
  } catch (err) {
    if (timer) clearTimeout(timer);
    const rawMsg = err instanceof Error ? err.message : String(err);
    recordAudit({
      timestamp: new Date().toISOString(),
      toolName: input.toolName,
      adapterType: input.adapterType,
      riskLevel: input.riskLevel,
      status: 'error',
      durationMs: Math.max(0, Date.now() - startMs),
      reason: 'Execution failed',
    });
    return {
      isError: true,
      text: sanitizeAdapterText(rawMsg, secrets, maxOutputBytes),
      auditEvents,
    };
  }
}
