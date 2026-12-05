import path from 'node:path';
import { z } from 'zod';
import { RuntimeConfigError } from './runtime-errors.js';
import {
  RuntimeAuthTypeSchema,
  RuntimeModeSchema,
  RuntimeTransportSchema,
} from './runtime-types.js';

const ENV_VAR_NAME_REGEX = /^[A-Z_][A-Z0-9_]*$/;

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  /\bcf_live_[A-Za-z0-9_-]{12,}\b/g,
  /\bcf_dev_[A-Za-z0-9_-]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /Bearer\s+[A-Za-z0-9._-]{12,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export function containsSecretPattern(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(value);
  });
}

export function redactRuntimeText(raw: string, explicitSecrets: string[] = []): string {
  let text = raw;
  for (const secret of explicitSecrets) {
    if (secret && secret.length > 0) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, '[REDACTED]');
  }
  return text;
}

export const RuntimeLoggingConfigSchema = z
  .object({
    level: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
    auditEnabled: z.boolean().default(true),
    redactSecrets: z.literal(true).default(true),
  })
  .strict();

export const RuntimeAuthConfigSchema = z
  .object({
    type: RuntimeAuthTypeSchema.default('none'),
    tokenEnvVar: z
      .string()
      .regex(
        ENV_VAR_NAME_REGEX,
        'tokenEnvVar must be an environment variable name (e.g. CODEFORGE_RUNTIME_TOKEN), never a literal secret',
      )
      .optional(),
    tenantId: z.string().min(1).max(128).optional(),
  })
  .strict();

export const HostedEndpointConfigSchema = z
  .object({
    endpointUrl: z.string().url().optional(),
    allowSourceUpload: z.literal(false).default(false),
    verifyTls: z.literal(true).default(true),
  })
  .strict();

export const RuntimeConfigSchema = z
  .object({
    mode: RuntimeModeSchema,
    projectId: z.string().min(1).max(128),
    generatedProjectDir: z.string().min(1).optional(),
    transport: RuntimeTransportSchema.default('stdio'),
    timeoutMs: z.number().int().positive().max(300_000).default(15_000),
    maxConcurrentExecutions: z.number().int().positive().max(64).default(4),
    envVarRefs: z
      .record(
        z.string().min(1),
        z
          .string()
          .regex(
            ENV_VAR_NAME_REGEX,
            'envVarRefs values must be environment variable names, never literal values',
          ),
      )
      .default({}),
    logging: RuntimeLoggingConfigSchema.default({}),
    auth: RuntimeAuthConfigSchema.default({}),
    hosted: HostedEndpointConfigSchema.default({}),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    // 1. Reject literal secret patterns anywhere in config strings
    const candidates: Array<[string, string | undefined]> = [
      ['projectId', cfg.projectId],
      ['generatedProjectDir', cfg.generatedProjectDir],
      ['auth.tokenEnvVar', cfg.auth.tokenEnvVar],
      ['auth.tenantId', cfg.auth.tenantId],
      ['hosted.endpointUrl', cfg.hosted.endpointUrl],
    ];
    for (const [fieldPath, val] of candidates) {
      if (val && containsSecretPattern(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: fieldPath.split('.'),
          message: `Literal secret detected in "${fieldPath}". Store only environment variable references.`,
        });
      }
    }

    // 2. Local mode validation
    if (cfg.mode === 'local') {
      if (!cfg.generatedProjectDir) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['generatedProjectDir'],
          message: 'Local mode requires "generatedProjectDir".',
        });
      } else {
        const normalized = cfg.generatedProjectDir.replace(/\\/g, '/');
        if (normalized.split('/').includes('..')) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['generatedProjectDir'],
            message: 'generatedProjectDir must not contain ".." path traversal segments.',
          });
        }
        if (path.basename(normalized).toLowerCase().startsWith('.env')) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['generatedProjectDir'],
            message: 'generatedProjectDir must not point to a .env file.',
          });
        }
      }

      if (cfg.transport !== 'stdio') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['transport'],
          message: 'Local mode currently supports only "stdio" transport.',
        });
      }
    }

    // 3. Hosted mode validation (never falls back to local)
    if (cfg.mode === 'hosted') {
      if (!cfg.hosted.endpointUrl) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['hosted', 'endpointUrl'],
          message: 'Hosted mode requires "hosted.endpointUrl".',
        });
      } else {
        try {
          const parsedUrl = new URL(cfg.hosted.endpointUrl);
          if (parsedUrl.protocol !== 'https:') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['hosted', 'endpointUrl'],
              message: `Hosted endpoint must use https:// (received "${parsedUrl.protocol}").`,
            });
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['hosted', 'endpointUrl'],
            message: 'Hosted endpointUrl must be a valid HTTPS URL.',
          });
        }
      }

      if (cfg.auth.type === 'none' || !cfg.auth.tokenEnvVar) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['auth'],
          message:
            'Hosted mode requires authenticated communication (auth.type != "none" and auth.tokenEnvVar).',
        });
      }

      if (!cfg.auth.tenantId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['auth', 'tenantId'],
          message: 'Hosted mode requires "auth.tenantId" for tenant isolation.',
        });
      }
    }
  });

export type RuntimeConfigInput = z.input<typeof RuntimeConfigSchema>;
export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;

export function parseRuntimeConfig(raw: unknown): RuntimeConfig {
  const result = RuntimeConfigSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues
      .map((i) => `${i.path.join('.') || 'config'}: ${i.message}`)
      .join('; ');
    throw new RuntimeConfigError(`Invalid runtime configuration: ${redactRuntimeText(details)}`);
  }
  return result.data;
}

export function formatSafeRuntimeConfigSummary(config: RuntimeConfig): Record<string, unknown> {
  return {
    mode: config.mode,
    projectId: config.projectId,
    generatedProjectDir: config.generatedProjectDir ?? null,
    transport: config.transport,
    timeoutMs: config.timeoutMs,
    maxConcurrentExecutions: config.maxConcurrentExecutions,
    envVarRefKeys: Object.keys(config.envVarRefs),
    logging: config.logging,
    auth: {
      type: config.auth.type,
      tokenEnvVar: config.auth.tokenEnvVar ?? null,
      tenantId: config.auth.tenantId ?? null,
    },
    hosted: {
      endpointUrl: config.hosted.endpointUrl ?? null,
      allowSourceUpload: config.hosted.allowSourceUpload,
      verifyTls: config.hosted.verifyTls,
    },
  };
}
