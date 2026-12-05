import { CodeForgeError } from '@codeforge/shared';
import type {
  AICompletionRequest,
  AICompletionResponse,
  AIModelDiscoveryResult,
  AIProviderCapabilities,
  AIProviderErrorCode,
  AIProviderHealthStatus,
  AIProviderName,
} from '../types.js';

export interface AIProvider {
  readonly name: AIProviderName;
  readonly model: string;
  readonly capabilities?: AIProviderCapabilities;
  completeStructured(request: AICompletionRequest): Promise<AICompletionResponse>;
  completeStructuredStream?(
    request: AICompletionRequest,
    onChunk: (chunk: string) => void,
  ): Promise<AICompletionResponse>;
  discoverModels?(): Promise<AIModelDiscoveryResult>;
  checkHealth?(): Promise<AIProviderHealthStatus>;
}

export async function discoverProviderModels(
  provider: AIProvider,
): Promise<AIModelDiscoveryResult> {
  if (!provider.discoverModels) {
    return {
      provider: provider.name,
      supported: false,
      models: [],
      message: `Model discovery is not supported by the "${provider.name}" provider.`,
    };
  }
  return provider.discoverModels();
}

export async function checkProviderHealth(
  provider: AIProvider,
): Promise<AIProviderHealthStatus> {
  if (!provider.checkHealth) {
    return {
      provider: provider.name,
      ok: false,
      supported: false,
      message: `Health check is not supported by the "${provider.name}" provider.`,
    };
  }
  return provider.checkHealth();
}

export class AIProviderError extends CodeForgeError {
  public readonly provider: AIProviderName;
  public readonly errorCode: AIProviderErrorCode;
  public readonly statusCode?: number;
  public readonly retryable: boolean;

  constructor(options: {
    message: string;
    provider: AIProviderName;
    errorCode: AIProviderErrorCode;
    statusCode?: number;
    retryable: boolean;
    cause?: unknown;
  }) {
    super(options.message, `AI_${options.errorCode}`, options.cause);
    this.name = 'AIProviderError';
    this.provider = options.provider;
    this.errorCode = options.errorCode;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable;
  }
}

const GENERIC_SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /ya29\.[A-Za-z0-9._-]+/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

export function redactSecret(text: string, explicitSecret?: string): string {
  let sanitized = text;
  if (explicitSecret && explicitSecret.length > 0) {
    sanitized = sanitized.split(explicitSecret).join('[REDACTED]');
  }
  for (const pattern of GENERIC_SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED]');
  }
  return sanitized;
}

export function resolveApiKey(
  provider: AIProviderName,
  envVarName: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const value = env[envVarName]?.trim();
  if (!value) {
    throw new AIProviderError({
      message: `Missing API key: environment variable ${envVarName} is not set for ${provider} provider.`,
      provider,
      errorCode: 'MISSING_API_KEY',
      retryable: false,
    });
  }
  return value;
}

export function classifyHttpStatus(
  status: number,
  provider: AIProviderName,
  rawBody: string,
  apiKey?: string,
): AIProviderError {
  const safeBody = redactSecret(rawBody.slice(0, 300), apiKey);
  if (status === 401 || status === 403) {
    return new AIProviderError({
      message: `${provider} authentication failed (HTTP ${status}): ${safeBody}`,
      provider,
      errorCode: 'AUTH_ERROR',
      statusCode: status,
      retryable: false,
    });
  }
  if (status === 400 || status === 404 || status === 422) {
    return new AIProviderError({
      message: `${provider} rejected request (HTTP ${status}): ${safeBody}`,
      provider,
      errorCode: 'INVALID_REQUEST',
      statusCode: status,
      retryable: false,
    });
  }
  if (status === 429) {
    return new AIProviderError({
      message: `${provider} rate limit exceeded (HTTP 429): ${safeBody}`,
      provider,
      errorCode: 'RATE_LIMIT',
      statusCode: status,
      retryable: true,
    });
  }
  return new AIProviderError({
    message: `${provider} server error (HTTP ${status}): ${safeBody}`,
    provider,
    errorCode: 'SERVER_ERROR',
    statusCode: status,
    retryable: status >= 500,
  });
}

export async function executeWithRetries<T>(
  options: {
    provider: AIProviderName;
    maxRetries: number;
    retryDelayMs: number;
    signal?: AbortSignal;
  },
  fn: () => Promise<T>,
): Promise<T> {
  let attempt = 0;
  while (true) {
    if (options.signal?.aborted) {
      throw new AIProviderError({
        message: `${options.provider} request aborted.`,
        provider: options.provider,
        errorCode: 'TIMEOUT',
        retryable: false,
      });
    }

    try {
      return await fn();
    } catch (err) {
      const isProviderErr = err instanceof AIProviderError;
      const retryable = isProviderErr ? err.retryable : false;

      if (!retryable || attempt >= options.maxRetries) {
        throw err;
      }

      attempt += 1;
      const baseDelay = options.retryDelayMs * Math.pow(2, attempt - 1);
      const jitter = baseDelay > 0 ? Math.floor(Math.random() * Math.min(100, baseDelay)) : 0;
      const delay = baseDelay + jitter;
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
}

export function createCombinedSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  return AbortSignal.any([timeoutSignal, externalSignal]);
}

export function parseJsonSafely(
  rawText: string,
  provider: AIProviderName,
  apiKey?: string,
): unknown {
  const trimmed = rawText.trim();
  const withoutFence = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
    : trimmed;

  try {
    return JSON.parse(withoutFence);
  } catch (err) {
    throw new AIProviderError({
      message: `${provider} returned malformed JSON: ${redactSecret((err as Error).message, apiKey)}`,
      provider,
      errorCode: 'INVALID_RESPONSE',
      retryable: false,
      cause: err,
    });
  }
}
