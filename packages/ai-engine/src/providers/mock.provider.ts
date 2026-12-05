import type {
  AICompletionRequest,
  AICompletionResponse,
  AIProviderCapabilities,
  AIProviderHealthStatus,
} from '../types.js';
import { AIProviderError, type AIProvider } from './provider.interface.js';
import { getAIProviderPreset } from './provider.registry.js';

export type MockResponseFactory = (
  request: AICompletionRequest,
  invocationIndex: number,
) => unknown | Promise<unknown>;

export interface MockProviderOptions {
  model?: string;
  staticResponse?: unknown;
  responseFactory?: MockResponseFactory;
  simulatedError?: AIProviderError | Error;
  simulatedLatencyMs?: number;
}

export class MockProvider implements AIProvider {
  public readonly name = 'mock' as const;
  public readonly model: string;
  public readonly capabilities: AIProviderCapabilities = getAIProviderPreset('mock').capabilities;
  public invocationCount = 0;
  public readonly recordedRequests: AICompletionRequest[] = [];

  private readonly staticResponse: unknown;
  private readonly responseFactory?: MockResponseFactory;
  private readonly simulatedError?: AIProviderError | Error;
  private readonly simulatedLatencyMs: number;

  constructor(options: MockProviderOptions = {}) {
    this.model = options.model ?? 'mock-deterministic-v1';
    this.staticResponse = options.staticResponse;
    this.responseFactory = options.responseFactory;
    this.simulatedError = options.simulatedError;
    this.simulatedLatencyMs = options.simulatedLatencyMs ?? 0;
  }

  async completeStructured(request: AICompletionRequest): Promise<AICompletionResponse> {
    this.invocationCount += 1;
    this.recordedRequests.push(request);

    if (request.signal?.aborted) {
      throw new AIProviderError({
        message: 'mock request aborted.',
        provider: 'mock',
        errorCode: 'TIMEOUT',
        retryable: false,
      });
    }

    if (this.simulatedLatencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.simulatedLatencyMs));
    }

    if (this.simulatedError) {
      if (this.simulatedError instanceof AIProviderError) {
        throw this.simulatedError;
      }
      throw new AIProviderError({
        message: this.simulatedError.message,
        provider: 'mock',
        errorCode: 'SERVER_ERROR',
        retryable: false,
        cause: this.simulatedError,
      });
    }

    const payload = this.responseFactory
      ? await this.responseFactory(request, this.invocationCount)
      : (this.staticResponse ?? {
          status: 'ok',
          schemaName: request.jsonSchemaName,
        });

    const rawText = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const parsedJson = typeof payload === 'string' ? JSON.parse(payload) : payload;

    return {
      rawText,
      parsedJson,
      model: this.model,
      provider: 'mock',
      usage: {
        inputTokens: Math.ceil((request.systemPrompt.length + request.userPrompt.length) / 4),
        outputTokens: Math.ceil(rawText.length / 4),
        totalTokens:
          Math.ceil((request.systemPrompt.length + request.userPrompt.length) / 4) +
          Math.ceil(rawText.length / 4),
      },
      latencyMs: this.simulatedLatencyMs,
    };
  }

  async checkHealth(): Promise<AIProviderHealthStatus> {
    return {
      provider: 'mock',
      ok: true,
      supported: true,
      latencyMs: 0,
      message: 'Offline mock provider is ready.',
    };
  }
}
