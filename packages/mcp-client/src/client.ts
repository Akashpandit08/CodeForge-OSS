import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  Client,
  StreamableHTTPClientTransport,
  type FetchLike,
  type Transport,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  ConnectionError,
  TimeoutError,
  ToolExecutionError,
  ToolNotFoundError,
  ValidationError,
  collectHeaderSecrets,
  redactMcpSecrets,
} from './errors.js';
import type {
  CallToolOptions,
  McpClientConnectConfig,
  McpToolCallResult,
  McpToolInfo,
} from './types.js';

interface AjvValidateFn {
  (data: unknown): boolean;
  errors?: Array<{ instancePath?: string; message?: string }> | null;
}

type AjvCtor = new (opts: Record<string, unknown>) => {
  compile: (schema: Record<string, unknown>) => AjvValidateFn;
};

const AjvConstructor = ((Ajv2020 as unknown as { default?: AjvCtor }).default ??
  Ajv2020) as unknown as AjvCtor;

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_CONNECT_RETRIES_CAP = 2;
const DEFAULT_CONNECT_RETRY_DELAY_MS = 150;

function isTimeoutOrAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string; code?: number };
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return true;
  if (e.code === -32001) return true; // MCP SDK Request timed out
  if (typeof e.message === 'string' && /timed out|aborted/i.test(e.message)) return true;
  return false;
}

async function ensureProcessTerminated(pid: number, maxWaitMs = 500): Promise<void> {
  const isAlive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  if (!isAlive()) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    return;
  }

  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline && isAlive()) {
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

interface PerCallContext {
  headers?: Record<string, string>;
  onSend?: () => void;
}

export class CodeForgeMcpClient {
  private readonly ajv = new AjvConstructor({ allErrors: true, strict: false });
  private readonly perCallContext = new AsyncLocalStorage<PerCallContext>();

  private config: McpClientConnectConfig | null = null;
  private client: Client | null = null;
  private transport: Transport | null = null;
  private cachedTools: McpToolInfo[] | null = null;
  private compiledValidators = new Map<string, AjvValidateFn>();
  private allowedToolsSet: Set<string> | null = null;

  public get isConnected(): boolean {
    return this.client !== null && this.transport !== null;
  }

  public async connect(config: McpClientConnectConfig): Promise<void> {
    const correlationId = randomUUID();
    await this.close();

    if (config.transport === 'streamable_http') {
      try {
        new URL(config.url);
      } catch (err) {
        throw new ConnectionError(
          `Invalid streamable_http URL "${config.url}".`,
          correlationId,
          err,
        );
      }
    } else if (!config.command || config.command.trim().length === 0) {
      throw new ConnectionError('Stdio transport requires a non-empty command.', correlationId);
    }

    this.config = config;
    this.allowedToolsSet = config.allowedTools ? new Set(config.allowedTools) : null;

    const maxRetries = Math.min(config.maxConnectRetries ?? MAX_CONNECT_RETRIES_CAP, MAX_CONNECT_RETRIES_CAP);
    const baseDelayMs = config.connectRetryDelayMs ?? DEFAULT_CONNECT_RETRY_DELAY_MS;
    const baseSecrets =
      config.transport === 'streamable_http' ? collectHeaderSecrets(config.headers) : [];

    let lastError: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const client = new Client(config.clientInfo ?? { name: 'codeforge-mcp-client', version: '0.1.0' });
      const transport = this.createTransport(config);
      let capturedStdioPid: number | null = null;
      if (transport instanceof StdioClientTransport) {
        const origStart = transport.start.bind(transport);
        transport.start = async () => {
          await origStart();
          capturedStdioPid = transport.pid;
        };
      }

      try {
        const timeoutMs = config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
        await client.connect(transport, {
          timeout: timeoutMs,
          signal: AbortSignal.timeout(timeoutMs),
        });
        this.client = client;
        this.transport = transport;
        return;
      } catch (err) {
        lastError = err;
        const stdioPid =
          capturedStdioPid ?? (transport instanceof StdioClientTransport ? transport.pid : null);
        await client.close().catch(() => undefined);
        await transport.close().catch(() => undefined);
        if (stdioPid !== null) {
          await ensureProcessTerminated(stdioPid);
        }

        if (attempt < maxRetries) {
          const delay = baseDelayMs * Math.pow(2, attempt);
          if (delay > 0) {
            await new Promise((resolve) => setTimeout(resolve, delay));
          }
        }
      }
    }

    const rawMsg = lastError instanceof Error ? lastError.message : String(lastError);
    throw new ConnectionError(
      `Failed to connect via ${config.transport}: ${redactMcpSecrets(rawMsg, baseSecrets)}`,
      correlationId,
      lastError,
    );
  }

  private createTransport(config: McpClientConnectConfig): Transport {
    if (config.transport === 'stdio') {
      return new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: config.env,
        cwd: config.cwd,
        stderr: 'pipe',
      });
    }

    const baseFetch: FetchLike = config.fetch ?? (fetch as unknown as FetchLike);
    const headerAwareFetch: FetchLike = async (url, init) => {
      const ctx = this.perCallContext.getStore();
      ctx?.onSend?.();
      const callHeaders = ctx?.headers;
      if (!callHeaders || Object.keys(callHeaders).length === 0) {
        return baseFetch(url, init);
      }
      const mergedHeaders = new Headers(init?.headers);
      for (const [k, v] of Object.entries(callHeaders)) {
        mergedHeaders.set(k, v);
      }
      return baseFetch(url, {
        ...init,
        headers: mergedHeaders,
      });
    };

    return new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: config.headers ? { headers: config.headers } : undefined,
      fetch: headerAwareFetch,
    });
  }

  public async listTools(): Promise<McpToolInfo[]> {
    if (this.cachedTools) {
      return this.cachedTools;
    }
    return this.refreshTools();
  }

  public async refreshTools(): Promise<McpToolInfo[]> {
    const correlationId = randomUUID();
    if (!this.client || !this.config) {
      throw new ConnectionError('MCP client is not connected.', correlationId);
    }

    const timeoutMs = this.config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const baseSecrets =
      this.config.transport === 'streamable_http' ? collectHeaderSecrets(this.config.headers) : [];

    try {
      const result = await this.client.listTools(undefined, {
        timeout: timeoutMs,
        signal: AbortSignal.timeout(timeoutMs),
      });

      const allTools: McpToolInfo[] = (result.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
        ...(t.outputSchema ? { outputSchema: t.outputSchema as Record<string, unknown> } : {}),
      }));

      const filtered = this.allowedToolsSet
        ? allTools.filter((t) => this.allowedToolsSet!.has(t.name))
        : allTools;

      const nextValidators = new Map<string, AjvValidateFn>();
      for (const tool of filtered) {
        try {
          nextValidators.set(tool.name, this.ajv.compile(tool.inputSchema));
        } catch (err) {
          throw new ValidationError(
            `Failed to compile inputSchema for tool "${tool.name}": ${
              err instanceof Error ? err.message : String(err)
            }`,
            [],
            correlationId,
            err,
          );
        }
      }

      this.cachedTools = filtered;
      this.compiledValidators = nextValidators;
      return filtered;
    } catch (err) {
      if (err instanceof ValidationError) throw err;
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (isTimeoutOrAbortError(err)) {
        throw new TimeoutError(
          `Timed out listing MCP tools after ${timeoutMs}ms: ${redactMcpSecrets(rawMsg, baseSecrets)}`,
          timeoutMs,
          correlationId,
          err,
        );
      }
      throw new ConnectionError(
        `Failed to list MCP tools: ${redactMcpSecrets(rawMsg, baseSecrets)}`,
        correlationId,
        err,
      );
    }
  }

  /**
   * Invokes an MCP tool after validating `args` against its `inputSchema` with Ajv.
   *
   * Never automatically retries failed tool calls. If a `TimeoutError` is thrown
   * with `outcome === 'unknown'`, the request was already dispatched to the server
   * (and an MCP cancellation signal/notification was sent where supported by the SDK),
   * so callers MUST reconcile state (e.g., call a get/status tool) before retrying a
   * mutating operation. If `outcome === 'not_sent'`, the call aborted before dispatch.
   */
  public async callTool(
    name: string,
    args: Record<string, unknown> = {},
    options: CallToolOptions = {},
  ): Promise<McpToolCallResult> {
    const correlationId = randomUUID();
    if (!this.client || !this.config) {
      throw new ConnectionError('MCP client is not connected.', correlationId);
    }

    if (this.allowedToolsSet && !this.allowedToolsSet.has(name)) {
      throw new ToolNotFoundError(
        name,
        `Tool "${name}" is not permitted by the configured allowedTools allowlist.`,
        correlationId,
      );
    }

    const tools = await this.listTools();
    const tool = tools.find((t) => t.name === name);
    if (!tool) {
      throw new ToolNotFoundError(name, undefined, correlationId);
    }

    const validator = this.compiledValidators.get(name);
    if (validator) {
      const ok = validator(args ?? {});
      if (!ok) {
        const errors = (validator.errors ?? []).map(
          (e) => `${e.instancePath || '/'} ${e.message ?? 'invalid value'}`.trim(),
        );
        throw new ValidationError(
          `Invalid arguments for tool "${name}": ${errors.join('; ')}`,
          errors,
          correlationId,
        );
      }
    }

    const timeoutMs = options.timeoutMs ?? this.config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (options.signal?.aborted) {
      throw new TimeoutError(
        `Tool "${name}" was aborted before dispatch.`,
        timeoutMs,
        correlationId,
        options.signal.reason,
        'not_sent',
      );
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = options.signal
      ? AbortSignal.any([timeoutSignal, options.signal])
      : timeoutSignal;

    const baseSecrets =
      this.config.transport === 'streamable_http' ? collectHeaderSecrets(this.config.headers) : [];
    const allSecrets = [...baseSecrets, ...collectHeaderSecrets(options.headers)];

    let requestSent = this.config.transport === 'stdio';

    try {
      const rawResult = await this.perCallContext.run(
        {
          headers: options.headers,
          onSend: () => {
            requestSent = true;
          },
        },
        async () =>
          this.client!.callTool(
            {
              name,
              arguments: args,
            },
            {
              timeout: timeoutMs,
              signal: combinedSignal,
            },
          ),
      );

      if (rawResult.isError) {
        const contentArr = Array.isArray(rawResult.content) ? rawResult.content : [];
        const textMsg = contentArr
          .map((item) =>
            typeof item === 'object' && item !== null && 'text' in item
              ? String((item as { text?: unknown }).text ?? '')
              : JSON.stringify(item),
          )
          .filter(Boolean)
          .join('; ');
        throw new ToolExecutionError(
          name,
          `Tool "${name}" returned an execution error: ${redactMcpSecrets(
            textMsg || 'Unknown tool error',
            allSecrets,
          )}`,
          contentArr,
          correlationId,
        );
      }

      return {
        content: Array.isArray(rawResult.content) ? rawResult.content : [],
        structuredContent: rawResult.structuredContent,
        raw: rawResult,
      };
    } catch (err) {
      if (
        err instanceof ToolExecutionError ||
        err instanceof ValidationError ||
        err instanceof ToolNotFoundError
      ) {
        throw err;
      }

      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = redactMcpSecrets(rawMsg, allSecrets);

      if (options.signal?.aborted || isTimeoutOrAbortError(err)) {
        const outcome = requestSent ? 'unknown' : 'not_sent';
        throw new TimeoutError(
          options.signal?.aborted
            ? `Tool "${name}" was aborted: ${safeMsg}`
            : `Tool "${name}" timed out after ${timeoutMs}ms: ${safeMsg}`,
          timeoutMs,
          correlationId,
          err,
          outcome,
        );
      }

      throw new ConnectionError(
        `Failed calling tool "${name}": ${safeMsg}`,
        correlationId,
        err,
      );
    }
  }

  public async close(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.client = null;
    this.transport = null;
    this.cachedTools = null;
    this.compiledValidators.clear();
    this.allowedToolsSet = null;
    this.config = null;

    if (client) {
      await client.close().catch(() => undefined);
    }
    if (transport) {
      await transport.close().catch(() => undefined);
    }
  }
}

export async function connectMcpClient(
  config: McpClientConnectConfig,
): Promise<CodeForgeMcpClient> {
  const client = new CodeForgeMcpClient();
  await client.connect(config);
  return client;
}
