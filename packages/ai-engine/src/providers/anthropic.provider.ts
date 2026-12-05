import type {
  AICompletionRequest,
  AICompletionResponse,
  AIProviderCapabilities,
  AIProviderHealthStatus,
  ResolvedAIProviderConfig,
} from '../types.js';
import {
  AIProviderError,
  classifyHttpStatus,
  createCombinedSignal,
  executeWithRetries,
  parseJsonSafely,
  redactSecret,
  type AIProvider,
} from './provider.interface.js';
import { getAIProviderPreset, validateProviderCredentials } from './provider.registry.js';

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
const DEFAULT_ANTHROPIC_MODEL = 'claude-3-5-sonnet-latest';
const ANTHROPIC_VERSION = '2023-06-01';

interface AnthropicMessagePayload {
  content?: Array<{
    type?: string;
    text?: string;
    name?: string;
    input?: unknown;
  }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

export class AnthropicProvider implements AIProvider {
  public readonly name = 'anthropic' as const;
  public readonly model: string;
  public readonly capabilities: AIProviderCapabilities = getAIProviderPreset('anthropic').capabilities;
  private readonly baseUrl: string;
  private readonly apiKeyEnvVar: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly useToolChoice: boolean;

  constructor(config: ResolvedAIProviderConfig, env: NodeJS.ProcessEnv = process.env) {
    this.model = config.model ?? DEFAULT_ANTHROPIC_MODEL;
    this.baseUrl = (config.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, '');
    this.apiKeyEnvVar = config.apiKeyEnvVar ?? 'ANTHROPIC_API_KEY';
    const envTimeout = Number(env.CODEFORGE_LLM_TIMEOUT_MS);
    this.timeoutMs = Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : config.timeoutMs;
    this.maxRetries = config.maxRetries;
    this.retryDelayMs = config.retryDelayMs;
    this.env = env;
    this.useToolChoice = config.toolChoice ?? this.capabilities.supportsToolChoice;
  }

  async completeStructured(request: AICompletionRequest): Promise<AICompletionResponse> {
    const apiKey = validateProviderCredentials('anthropic', this.apiKeyEnvVar, this.env) ?? '';
    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    const startMs = Date.now();

    const structuredSystemPrompt = `${request.systemPrompt}\n\nRespond ONLY with valid JSON matching schema "${request.jsonSchemaName}":\n${JSON.stringify(request.jsonSchema)}`;

    return executeWithRetries(
      {
        provider: 'anthropic',
        maxRetries: this.maxRetries,
        retryDelayMs: this.retryDelayMs,
        signal: request.signal,
      },
      async () => {
        const signal = createCombinedSignal(timeoutMs, request.signal);
        let response: Response;

        const systemPayload = request.enablePromptCaching
          ? [
              {
                type: 'text',
                text: structuredSystemPrompt,
                cache_control: { type: 'ephemeral' },
              },
            ]
          : structuredSystemPrompt;

        const bodyPayload: Record<string, unknown> = {
          model: this.model,
          max_tokens: request.maxTokens ?? 1500,
          temperature: request.temperature ?? 0,
          system: systemPayload,
          messages: [{ role: 'user', content: request.userPrompt }],
        };

        if (this.useToolChoice) {
          bodyPayload.tools = [
            {
              name: request.jsonSchemaName,
              description: `Emit structured JSON matching schema ${request.jsonSchemaName}`,
              input_schema: request.jsonSchema,
            },
          ];
          bodyPayload.tool_choice = {
            type: 'tool',
            name: request.jsonSchemaName,
          };
        }

        try {
          response = await fetch(`${this.baseUrl}/messages`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': ANTHROPIC_VERSION,
            },
            body: JSON.stringify(bodyPayload),
            signal,
          });
        } catch (err) {
          const isTimeout =
            (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
            (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'));

          if (isTimeout) {
            throw new AIProviderError({
              message: `anthropic request timed out after ${timeoutMs}ms`,
              provider: 'anthropic',
              errorCode: 'TIMEOUT',
              retryable: !request.signal?.aborted,
              cause: err,
            });
          }

          throw new AIProviderError({
            message: `anthropic network error: ${redactSecret((err as Error).message, apiKey)}`,
            provider: 'anthropic',
            errorCode: 'NETWORK_ERROR',
            retryable: true,
            cause: err,
          });
        }

        const rawBody = await response.text();
        if (!response.ok) {
          throw classifyHttpStatus(response.status, 'anthropic', rawBody, apiKey);
        }

        const payload = parseJsonSafely(rawBody, 'anthropic', apiKey) as AnthropicMessagePayload;
        const toolUseBlock = payload.content?.find(
          (b) => b.type === 'tool_use' && b.input !== undefined,
        );
        if (toolUseBlock) {
          const rawText = JSON.stringify(toolUseBlock.input);
          const inputTokens = payload.usage?.input_tokens ?? 0;
          const outputTokens = payload.usage?.output_tokens ?? 0;
          const cacheCreationInputTokens = payload.usage?.cache_creation_input_tokens;
          const cacheReadInputTokens = payload.usage?.cache_read_input_tokens;
          return {
            rawText,
            parsedJson: toolUseBlock.input,
            model: this.model,
            provider: 'anthropic',
            usage: payload.usage
              ? {
                  inputTokens,
                  outputTokens,
                  totalTokens: inputTokens + outputTokens,
                  ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
                  ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {}),
                }
              : undefined,
            latencyMs: Date.now() - startMs,
          };
        }

        const textBlock = payload.content?.find((b) => b.type === 'text' && typeof b.text === 'string');
        const content = textBlock?.text;
        if (!content || content.trim().length === 0) {
          throw new AIProviderError({
            message: 'anthropic response missing tool_use or text content block',
            provider: 'anthropic',
            errorCode: 'INVALID_RESPONSE',
            retryable: false,
          });
        }

        const parsedJson = parseJsonSafely(content, 'anthropic', apiKey);
        const inputTokens = payload.usage?.input_tokens ?? 0;
        const outputTokens = payload.usage?.output_tokens ?? 0;

        return {
          rawText: content,
          parsedJson,
          model: this.model,
          provider: 'anthropic',
          usage: payload.usage
            ? {
                inputTokens,
                outputTokens,
                totalTokens: inputTokens + outputTokens,
              }
            : undefined,
          latencyMs: Date.now() - startMs,
        };
      },
    );
  }

  async checkHealth(): Promise<AIProviderHealthStatus> {
    try {
      validateProviderCredentials('anthropic', this.apiKeyEnvVar, this.env);
      return {
        provider: 'anthropic',
        ok: true,
        supported: true,
        message: 'Anthropic API key is configured.',
      };
    } catch (err) {
      return {
        provider: 'anthropic',
        ok: false,
        supported: true,
        message: err instanceof Error ? redactSecret(err.message) : 'Anthropic check failed',
      };
    }
  }
}
