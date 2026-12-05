export function emitInputValidator(): string {
  return `import Ajv2020 from 'ajv/dist/2020.js';

interface AjvCompiledValidator {
  (data: unknown): boolean;
  errors?: Array<{ instancePath?: string; message?: string }> | null;
}

type AjvConstructor = new (opts: Record<string, unknown>) => {
  compile: (schema: Record<string, unknown>) => AjvCompiledValidator;
};

const AjvCtor = ((Ajv2020 as unknown as { default?: AjvConstructor }).default ??
  Ajv2020) as unknown as AjvConstructor;
const MAX_INPUT_BYTES = 65_536;
const ajv = new AjvCtor({ allErrors: true, strict: false });

export interface ValidationFailure {
  valid: false;
  errors: string[];
}

export interface ValidationSuccess {
  valid: true;
  data: Record<string, unknown>;
}

export type InputValidationResult = ValidationSuccess | ValidationFailure;

export function compileInputValidator(schema: Record<string, unknown>) {
  const validateFn = ajv.compile(schema);

  return {
    validate(input: unknown): InputValidationResult {
      const serialized = JSON.stringify(input ?? {});
      if (Buffer.byteLength(serialized, 'utf8') > MAX_INPUT_BYTES) {
        return {
          valid: false,
          errors: [\`Input payload exceeds maximum size of \${MAX_INPUT_BYTES} bytes\`],
        };
      }

      const candidate = input === undefined || input === null ? {} : input;
      if (typeof candidate !== 'object' || Array.isArray(candidate)) {
        return { valid: false, errors: ['Tool arguments must be a JSON object'] };
      }

      const ok = validateFn(candidate);
      if (!ok) {
        const errors = (validateFn.errors ?? []).map(
          (err: { instancePath?: string; message?: string }) =>
            \`\${err.instancePath || '/'} \${err.message ?? 'invalid value'}\`.trim(),
        );
        return { valid: false, errors };
      }

      return { valid: true, data: candidate as Record<string, unknown> };
    },
  };
}

/**
 * StandardSchemaWithJSON-compatible wrapper around Ajv Draft 2020-12
 * for @modelcontextprotocol/server v2 registerTool().
 */
export function createStandardJsonSchema(schema: Record<string, unknown>) {
  const compiled = compileInputValidator(schema);

  return {
    '~standard': {
      version: 1 as const,
      vendor: 'codeforge-ajv-2020',
      validate(value: unknown) {
        const res = compiled.validate(value);
        if (res.valid) {
          return { value: res.data };
        }
        return {
          issues: res.errors.map((message) => ({ message })),
        };
      },
      jsonSchema: {
        input: () => schema,
        output: () => schema,
      },
    },
  };
}
`;
}

export function emitOutputSanitizer(): string {
  return `const MAX_OUTPUT_CHARS = 32_768;

const SECRET_PATTERNS = [
  /\\bsk-[A-Za-z0-9_-]{12,}\\b/g,
  /\\bsk-ant-[A-Za-z0-9_-]{12,}\\b/g,
  /\\bAKIA[0-9A-Z]{16}\\b/g,
  /\\bgh[pousr]_[A-Za-z0-9]{20,}\\b/g,
  /Bearer\\s+[A-Za-z0-9._-]{12,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/**
 * Best-effort defense-in-depth sanitizer for tool outputs and error strings.
 * Note: Output redaction does NOT guarantee removal of all sensitive data.
 */
export function sanitizeOutputText(raw: string, explicitSecrets: string[] = []): string {
  let text = raw;
  for (const secret of explicitSecrets) {
    if (secret && secret.length > 0) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, '[REDACTED]');
  }
  if (text.length > MAX_OUTPUT_CHARS) {
    text = \`\${text.slice(0, MAX_OUTPUT_CHARS)}\\n[TRUNCATED]\`;
  }
  return text;
}

export function formatSafeToolError(err: unknown, explicitSecrets: string[] = []): {
  isError: true;
  content: Array<{ type: 'text'; text: string }>;
} {
  const raw = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text', text: sanitizeOutputText(raw, explicitSecrets) }],
  };
}
`;
}

export function emitRuntimeSecurityMiddleware(): string {
  return `import { formatSafeToolError, sanitizeOutputText } from './output-sanitizer.js';

export interface AuditEvent {
  timestamp: string;
  toolName: string;
  adapterType: string;
  riskLevel: string;
  status: 'allowed' | 'denied' | 'success' | 'error';
  durationMs: number;
  reason?: string;
}

export interface RuntimeSecurityContext {
  toolName: string;
  adapterType: string;
  riskLevel: string;
  authRequired: boolean;
  isApproved: boolean;
  timeoutMs?: number;
  authToken?: string;
  onAudit?: (event: AuditEvent) => void;
}

function emitAudit(event: AuditEvent, customSink?: (e: AuditEvent) => void): void {
  if (customSink) {
    customSink(event);
    return;
  }
  console.error(JSON.stringify({ audit: event }));
}

export async function executeWithSecurityMiddleware(
  ctx: RuntimeSecurityContext,
  validateInput: () =>
    | { valid: true; data: Record<string, unknown> }
    | { valid: false; errors: string[] },
  executeFn: (validatedArgs: Record<string, unknown>) => Promise<string>,
): Promise<{
  isError?: boolean;
  content: Array<{ type: 'text'; text: string }>;
}> {
  const startMs = Date.now();
  const secrets = [
    process.env.CODEFORGE_API_TOKEN ?? '',
    process.env.CODEFORGE_MCP_AUTH_TOKEN ?? '',
    ctx.authToken ?? '',
  ].filter(Boolean);

  if (!ctx.isApproved || ctx.riskLevel === 'critical' || ctx.riskLevel === 'unknown') {
    emitAudit(
      {
        timestamp: new Date().toISOString(),
        toolName: ctx.toolName,
        adapterType: ctx.adapterType,
        riskLevel: ctx.riskLevel,
        status: 'denied',
        durationMs: Date.now() - startMs,
        reason: 'Approval policy blocked execution',
      },
      ctx.onAudit,
    );
    return formatSafeToolError('Tool execution blocked by runtime security policy.', secrets);
  }

  const requireAuth = ctx.authRequired || process.env.CODEFORGE_REQUIRE_AUTH === 'true';
  if (requireAuth) {
    const expected = process.env.CODEFORGE_MCP_AUTH_TOKEN;
    const provided = ctx.authToken ?? process.env.CODEFORGE_API_TOKEN;
    if (!provided || (expected && provided !== expected)) {
      emitAudit(
        {
          timestamp: new Date().toISOString(),
          toolName: ctx.toolName,
          adapterType: ctx.adapterType,
          riskLevel: ctx.riskLevel,
          status: 'denied',
          durationMs: Date.now() - startMs,
          reason: 'Authorization check failed',
        },
        ctx.onAudit,
      );
      return formatSafeToolError('Unauthorized: valid authorization token required.', secrets);
    }
  }

  const validation = validateInput();
  if (!validation.valid) {
    emitAudit(
      {
        timestamp: new Date().toISOString(),
        toolName: ctx.toolName,
        adapterType: ctx.adapterType,
        riskLevel: ctx.riskLevel,
        status: 'denied',
        durationMs: Date.now() - startMs,
        reason: 'Input validation failed',
      },
      ctx.onAudit,
    );
    return formatSafeToolError(\`Invalid tool arguments: \${validation.errors.join('; ')}\`, secrets);
  }

  const timeoutMs = ctx.timeoutMs ?? Number(process.env.CODEFORGE_TOOL_TIMEOUT_MS ?? 15_000);

  try {
    const result = await Promise.race([
      executeFn(validation.data),
      new Promise<never>((_, reject) => {
        setTimeout(
          () => reject(new Error(\`Tool execution timed out after \${timeoutMs}ms\`)),
          timeoutMs,
        );
      }),
    ]);

    emitAudit(
      {
        timestamp: new Date().toISOString(),
        toolName: ctx.toolName,
        adapterType: ctx.adapterType,
        riskLevel: ctx.riskLevel,
        status: 'success',
        durationMs: Date.now() - startMs,
      },
      ctx.onAudit,
    );

    return {
      content: [{ type: 'text' as const, text: sanitizeOutputText(result, secrets) }],
    };
  } catch (err) {
    emitAudit(
      {
        timestamp: new Date().toISOString(),
        toolName: ctx.toolName,
        adapterType: ctx.adapterType,
        riskLevel: ctx.riskLevel,
        status: 'error',
        durationMs: Date.now() - startMs,
        reason: 'Execution failed',
      },
      ctx.onAudit,
    );
    return formatSafeToolError(err, secrets);
  }
}
`;
}
