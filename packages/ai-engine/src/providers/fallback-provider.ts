import type {
  AICompletionRequest,
  AICompletionResponse,
  AIProviderCapabilities,
  AIProviderName,
} from '../types.js';
import { AIProviderError, redactSecret, type AIProvider } from './provider.interface.js';

export interface FallbackProviderOptions {
  primary: AIProvider;
  resolveFallback: () => AIProvider | Promise<AIProvider>;
  onFallback?: (info: {
    primaryProvider: AIProviderName;
    primaryModel: string;
    reason: string;
  }) => void;
}

/**
 * Returns true only for transient provider overload/server failures (429 / 5xx)
 * when the request has not been cancelled.
 */
export function isEligibleFallbackError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return false;
  }
  if (!(err instanceof AIProviderError)) {
    return false;
  }
  return err.errorCode === 'RATE_LIMIT' || err.errorCode === 'SERVER_ERROR';
}

/**
 * Wraps a primary AIProvider with a single-hop overload fallback.
 * Never loops infinitely and never swallows auth, validation, or security-policy errors.
 */
export class FallbackAIProvider implements AIProvider {
  public readonly name: AIProviderName;
  public readonly model: string;
  public readonly capabilities?: AIProviderCapabilities;

  private readonly primary: AIProvider;
  private readonly resolveFallback: () => AIProvider | Promise<AIProvider>;
  private readonly onFallback?: FallbackProviderOptions['onFallback'];

  constructor(options: FallbackProviderOptions) {
    this.primary = options.primary;
    this.resolveFallback = options.resolveFallback;
    this.onFallback = options.onFallback;
    this.name = options.primary.name;
    this.model = options.primary.model;
    this.capabilities = options.primary.capabilities;
  }

  async completeStructured(request: AICompletionRequest): Promise<AICompletionResponse> {
    try {
      return await this.primary.completeStructured(request);
    } catch (primaryErr) {
      if (!isEligibleFallbackError(primaryErr, request.signal)) {
        throw primaryErr;
      }

      const reason = redactSecret(
        primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
      );
      this.onFallback?.({
        primaryProvider: this.primary.name,
        primaryModel: this.primary.model,
        reason,
      });

      const fallback = await this.resolveFallback();
      if (request.signal?.aborted) {
        throw new AIProviderError({
          message: `${fallback.name} request aborted.`,
          provider: fallback.name,
          errorCode: 'TIMEOUT',
          retryable: false,
        });
      }

      // Single-hop fallback: unwrap if someone passed a FallbackAIProvider to prevent loops
      const target = fallback instanceof FallbackAIProvider ? fallback.primary : fallback;
      return target.completeStructured(request);
    }
  }
}
