import type {
  AICompletionRequest,
  AICompletionResponse,
  AIModelDiscoveryResult,
  AIProviderCapabilities,
  AIProviderHealthStatus,
  AIProviderName,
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
import {
  getAIProviderPreset,
  resolveProviderBaseUrl,
  validateProviderCredentials,
} from './provider.registry.js';

interface OpenAIChatCompletionPayload {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        type?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function isOpenAIReasoningModel(provider: AIProviderName, model: string): boolean {
  if (provider !== 'openai') return false;
  return /^(?:gpt-5|o1|o3|o4)(?:[-_]|$)/i.test(model.trim());
}

export class OpenAIProvider implements AIProvider {
  public readonly name: AIProviderName;
  public readonly model: string;
  public readonly capabilities: AIProviderCapabilities;
  private readonly baseUrl: string;
  private readonly apiKeyEnvVar?: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly toolChoiceOverride?: boolean;
  private readonly maxTokensFieldOverride?: 'max_tokens' | 'max_completion_tokens';
  private readonly temperatureOverride?: boolean;
  private readonly customHeaders?: Record<string, string>;

  constructor(config: ResolvedAIProviderConfig, env: NodeJS.ProcessEnv = process.env) {
    const preset = getAIProviderPreset(config.provider);
    this.name = config.provider;
    this.model = config.model ?? preset.defaultModel;
    this.capabilities = preset.capabilities;
    this.baseUrl =
      resolveProviderBaseUrl(config.provider, config.baseUrl, env) ?? 'https://api.openai.com/v1';
    this.apiKeyEnvVar = config.apiKeyEnvVar ?? preset.apiKeyEnvVar;
    const envTimeout = Number(env.CODEFORGE_LLM_TIMEOUT_MS);
    this.timeoutMs = Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : config.timeoutMs;
    this.maxRetries = config.maxRetries;
    this.retryDelayMs = config.retryDelayMs;
    this.env = env;
    this.toolChoiceOverride = config.toolChoice;
    this.maxTokensFieldOverride = config.maxTokensField;
    this.temperatureOverride = config.temperature;
    this.customHeaders = config.headers;
  }

  async completeStructured(request: AICompletionRequest): Promise<AICompletionResponse> {
    const apiKey = validateProviderCredentials(this.name, this.apiKeyEnvVar, this.env);
    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    const startMs = Date.now();

    return executeWithRetries(
      {
        provider: this.name,
        maxRetries: this.maxRetries,
        retryDelayMs: this.retryDelayMs,
        signal: request.signal,
      },
      async () => {
        const signal = createCombinedSignal(timeoutMs, request.signal);
        let response: Response;

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...(this.capabilities.defaultHeaders ?? {}),
          ...(this.customHeaders ?? {}),
        };
        if (apiKey) {
          headers.Authorization = `Bearer ${apiKey}`;
        }

        const useForcedToolChoice =
          this.toolChoiceOverride === true ||
          (this.toolChoiceOverride === undefined &&
            this.capabilities.supportsToolChoice &&
            this.name !== 'openai');
        const maxTokensField =
          this.maxTokensFieldOverride ?? this.capabilities.maxTokensField ?? 'max_tokens';
        const includeTemperature =
          (this.temperatureOverride ?? this.capabilities.supportsTemperature ?? true) &&
          !isOpenAIReasoningModel(this.name, this.model);

        const toolDefinition = {
          type: 'function',
          function: {
            name: request.jsonSchemaName,
            description: `Emit structured JSON matching schema ${request.jsonSchemaName}`,
            parameters: request.jsonSchema,
          },
        };

        const systemContent = useForcedToolChoice
          ? request.systemPrompt
          : `${request.systemPrompt}\n\nRespond ONLY with valid JSON matching schema "${request.jsonSchemaName}":\n${JSON.stringify(request.jsonSchema)}`;

        const requestBody: Record<string, unknown> = {
          model: this.model,
          [maxTokensField]: request.maxTokens ?? 1500,
          messages: [
            { role: 'system', content: systemContent },
            { role: 'user', content: request.userPrompt },
          ],
          tools: [toolDefinition],
        };

        if (includeTemperature) {
          requestBody.temperature = request.temperature ?? 0;
        }
        if (useForcedToolChoice) {
          requestBody.tool_choice = {
            type: 'function',
            function: { name: request.jsonSchemaName },
          };
        } else if (this.name === 'openai' && this.toolChoiceOverride !== false) {
          requestBody.response_format = {
            type: 'json_schema',
            json_schema: {
              name: request.jsonSchemaName,
              strict: true,
              schema: request.jsonSchema,
            },
          };
        } else {
          requestBody.response_format = { type: 'json_object' };
        }

        try {
          response = await fetch(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify(requestBody),
            signal,
          });
        } catch (err) {
          const isTimeout =
            (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
            (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'));

          if (isTimeout) {
            throw new AIProviderError({
              message: `${this.name} request timed out after ${timeoutMs}ms`,
              provider: this.name,
              errorCode: 'TIMEOUT',
              retryable: !request.signal?.aborted,
              cause: err,
            });
          }

          throw new AIProviderError({
            message: `${this.name} network error: ${redactSecret((err as Error).message, apiKey)}`,
            provider: this.name,
            errorCode: 'NETWORK_ERROR',
            retryable: true,
            cause: err,
          });
        }

        const rawBody = await response.text();
        if (!response.ok) {
          throw classifyHttpStatus(response.status, this.name, rawBody, apiKey);
        }

        const payload = parseJsonSafely(rawBody, this.name, apiKey) as OpenAIChatCompletionPayload;
        const message = payload.choices?.[0]?.message;
        const toolArgs = message?.tool_calls?.[0]?.function?.arguments;
        const rawText =
          typeof toolArgs === 'string' && toolArgs.trim().length > 0
            ? toolArgs
            : message?.content;
        if (typeof rawText !== 'string' || rawText.trim().length === 0) {
          throw new AIProviderError({
            message: `${this.name} response missing message content`,
            provider: this.name,
            errorCode: 'INVALID_RESPONSE',
            retryable: false,
          });
        }

        const parsedJson = parseJsonSafely(rawText, this.name, apiKey);
        const inputTokens = payload.usage?.prompt_tokens ?? 0;
        const outputTokens = payload.usage?.completion_tokens ?? 0;

        return {
          rawText,
          parsedJson,
          model: this.model,
          provider: this.name,
          usage: payload.usage
            ? {
                inputTokens,
                outputTokens,
                totalTokens: payload.usage.total_tokens ?? inputTokens + outputTokens,
              }
            : undefined,
          latencyMs: Date.now() - startMs,
        };
      },
    );
  }

  async discoverModels(): Promise<AIModelDiscoveryResult> {
    const apiKey = validateProviderCredentials(this.name, this.apiKeyEnvVar, this.env);
    const headers: Record<string, string> = {};
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const response = await fetch(`${this.baseUrl}/models`, {
      method: 'GET',
      headers,
      signal: createCombinedSignal(this.timeoutMs),
    });
    const rawBody = await response.text();
    if (!response.ok) {
      throw classifyHttpStatus(response.status, this.name, rawBody, apiKey);
    }

    const parsed = parseJsonSafely(rawBody, this.name, apiKey) as {
      data?: Array<{ id?: string; owned_by?: string }>;
    };
    const models = (parsed.data ?? [])
      .filter((m): m is { id: string; owned_by?: string } => typeof m.id === 'string')
      .map((m) => ({ id: m.id, ownedBy: m.owned_by }));

    return {
      provider: this.name,
      supported: true,
      models,
      message: `Discovered ${models.length} model(s) from ${this.name}.`,
    };
  }

  async checkHealth(): Promise<AIProviderHealthStatus> {
    const startMs = Date.now();
    try {
      const discovery = await this.discoverModels();
      return {
        provider: this.name,
        ok: true,
        supported: true,
        latencyMs: Date.now() - startMs,
        message: `${this.name} is healthy (${discovery.models.length} models listed).`,
      };
    } catch (err) {
      const message =
        err instanceof Error ? redactSecret(err.message) : `${this.name} health check failed`;
      return {
        provider: this.name,
        ok: false,
        supported: true,
        latencyMs: Date.now() - startMs,
        message,
      };
    }
  }
}
