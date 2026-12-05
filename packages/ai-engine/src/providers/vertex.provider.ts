import { GoogleAuth } from 'google-auth-library';
import type {
  AICompletionRequest,
  AICompletionResponse,
  AIModelDiscoveryResult,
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
import { getAIProviderPreset } from './provider.registry.js';

export interface GoogleAuthLike {
  getAccessToken(): Promise<string | null | undefined>;
  getProjectId(): Promise<string | null | undefined>;
}

export interface VertexProviderDependencies {
  auth?: GoogleAuthLike;
  fetchFn?: typeof fetch;
}

const DEFAULT_VERTEX_REGION = 'us-central1';

function isClaudeVertexModel(model: string): boolean {
  return model.toLowerCase().includes('claude');
}

function resolveVertexApiBase(region: string, explicitBaseUrl?: string): string {
  if (explicitBaseUrl) {
    return explicitBaseUrl.replace(/\/+$/, '');
  }
  return region === 'global'
    ? 'https://aiplatform.googleapis.com'
    : `https://${region}-aiplatform.googleapis.com`;
}

export class VertexProvider implements AIProvider {
  public readonly name = 'vertex' as const;
  public readonly model: string;
  public readonly region: string;
  public readonly capabilities: AIProviderCapabilities = getAIProviderPreset('vertex').capabilities;

  private readonly configuredProject?: string;
  private readonly apiBase: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly auth: GoogleAuthLike;
  private readonly fetchFn: typeof fetch;

  constructor(
    config: ResolvedAIProviderConfig,
    env: NodeJS.ProcessEnv = process.env,
    deps: VertexProviderDependencies = {},
  ) {
    const preset = getAIProviderPreset('vertex');
    this.model = config.model ?? preset.defaultModel;
    this.region =
      config.region?.trim() ||
      env.GOOGLE_CLOUD_LOCATION?.trim() ||
      env.GOOGLE_CLOUD_REGION?.trim() ||
      DEFAULT_VERTEX_REGION;
    this.configuredProject =
      config.project?.trim() ||
      env.GOOGLE_CLOUD_PROJECT?.trim() ||
      env.GCLOUD_PROJECT?.trim();
    this.apiBase = resolveVertexApiBase(this.region, config.baseUrl);
    this.timeoutMs = config.timeoutMs;
    this.maxRetries = config.maxRetries;
    this.retryDelayMs = config.retryDelayMs;

    this.auth =
      deps.auth ??
      new GoogleAuth({
        scopes: ['https://www.googleapis.com/auth/cloud-platform'],
      });
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  private async resolveProjectAndToken(): Promise<{ projectId: string; accessToken: string }> {
    let projectId = this.configuredProject;
    if (!projectId) {
      try {
        projectId = (await this.auth.getProjectId()) ?? undefined;
      } catch (err) {
        throw new AIProviderError({
          message: `vertex failed to resolve GCP project ID via ADC: ${redactSecret(
            err instanceof Error ? err.message : String(err),
          )}`,
          provider: 'vertex',
          errorCode: 'MISSING_API_KEY',
          retryable: false,
          cause: err,
        });
      }
    }

    if (!projectId) {
      throw new AIProviderError({
        message:
          'Missing GCP project ID for vertex provider: set GOOGLE_CLOUD_PROJECT or pass --project.',
        provider: 'vertex',
        errorCode: 'MISSING_API_KEY',
        retryable: false,
      });
    }

    let accessToken: string | null | undefined;
    try {
      accessToken = await this.auth.getAccessToken();
    } catch (err) {
      throw new AIProviderError({
        message: `vertex ADC authentication failed: ${redactSecret(
          err instanceof Error ? err.message : String(err),
        )}`,
        provider: 'vertex',
        errorCode: 'AUTH_ERROR',
        retryable: false,
        cause: err,
      });
    }

    if (!accessToken) {
      throw new AIProviderError({
        message:
          'vertex ADC did not return an access token. Run "gcloud auth application-default login" or set GOOGLE_APPLICATION_CREDENTIALS.',
        provider: 'vertex',
        errorCode: 'MISSING_API_KEY',
        retryable: false,
      });
    }

    return { projectId, accessToken };
  }

  private buildEndpoint(projectId: string, streaming: boolean): string {
    if (isClaudeVertexModel(this.model)) {
      const action = streaming ? 'streamRawPredict' : 'rawPredict';
      return `${this.apiBase}/v1/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(this.region)}/publishers/anthropic/models/${encodeURIComponent(this.model)}:${action}`;
    }
    const action = streaming ? 'streamGenerateContent?alt=sse' : 'generateContent';
    return `${this.apiBase}/v1/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(this.region)}/publishers/google/models/${encodeURIComponent(this.model)}:${action}`;
  }

  private buildRequestBody(request: AICompletionRequest, streaming: boolean): Record<string, unknown> {
    if (isClaudeVertexModel(this.model)) {
      const systemText = `${request.systemPrompt}\n\nRespond ONLY with valid JSON matching schema "${request.jsonSchemaName}":\n${JSON.stringify(request.jsonSchema)}`;
      return {
        anthropic_version: 'vertex-2023-10-16',
        max_tokens: request.maxTokens ?? 1500,
        temperature: request.temperature ?? 0,
        stream: streaming,
        system: request.enablePromptCaching
          ? [{ type: 'text', text: systemText, cache_control: { type: 'ephemeral' } }]
          : systemText,
        messages: [{ role: 'user', content: request.userPrompt }],
      };
    }

    return {
      systemInstruction: {
        parts: [
          {
            text: `${request.systemPrompt}\n\nRespond ONLY with valid JSON matching schema "${request.jsonSchemaName}":\n${JSON.stringify(request.jsonSchema)}`,
          },
        ],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: request.userPrompt }],
        },
      ],
      generationConfig: {
        temperature: request.temperature ?? 0,
        maxOutputTokens: request.maxTokens ?? 1500,
        responseMimeType: 'application/json',
      },
    };
  }

  private extractResponseTextAndUsage(
    payload: Record<string, unknown>,
    accessToken: string,
  ): {
    text: string;
    usage?: {
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      cacheCreationInputTokens?: number;
      cacheReadInputTokens?: number;
    };
  } {
    if (isClaudeVertexModel(this.model)) {
      const contentArr = payload.content as Array<{ type?: string; text?: string }> | undefined;
      const textBlock = contentArr?.find((b) => b.type === 'text' && typeof b.text === 'string');
      if (!textBlock?.text) {
        throw new AIProviderError({
          message: 'vertex Claude response missing text content block',
          provider: 'vertex',
          errorCode: 'INVALID_RESPONSE',
          retryable: false,
        });
      }
      const usageObj = payload.usage as
        | {
            input_tokens?: number;
            output_tokens?: number;
            cache_creation_input_tokens?: number;
            cache_read_input_tokens?: number;
          }
        | undefined;
      const inputTokens = usageObj?.input_tokens ?? 0;
      const outputTokens = usageObj?.output_tokens ?? 0;
      return {
        text: textBlock.text,
        usage: usageObj
          ? {
              inputTokens,
              outputTokens,
              totalTokens: inputTokens + outputTokens,
              ...(usageObj.cache_creation_input_tokens !== undefined
                ? { cacheCreationInputTokens: usageObj.cache_creation_input_tokens }
                : {}),
              ...(usageObj.cache_read_input_tokens !== undefined
                ? { cacheReadInputTokens: usageObj.cache_read_input_tokens }
                : {}),
            }
          : undefined,
      };
    }

    const candidates = payload.candidates as
      | Array<{ content?: { parts?: Array<{ text?: string }> } }>
      | undefined;
    const text = candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? '')
      .join('')
      .trim();

    if (!text) {
      throw new AIProviderError({
        message: redactSecret('vertex Gemini response missing candidate text', accessToken),
        provider: 'vertex',
        errorCode: 'INVALID_RESPONSE',
        retryable: false,
      });
    }

    const usageMeta = payload.usageMetadata as
      | {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        }
      | undefined;
    const inputTokens = usageMeta?.promptTokenCount ?? 0;
    const outputTokens = usageMeta?.candidatesTokenCount ?? 0;
    return {
      text,
      usage: usageMeta
        ? {
            inputTokens,
            outputTokens,
            totalTokens: usageMeta.totalTokenCount ?? inputTokens + outputTokens,
          }
        : undefined,
    };
  }

  async completeStructured(request: AICompletionRequest): Promise<AICompletionResponse> {
    const { projectId, accessToken } = await this.resolveProjectAndToken();
    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    const startMs = Date.now();
    const url = this.buildEndpoint(projectId, false);

    return executeWithRetries(
      {
        provider: 'vertex',
        maxRetries: this.maxRetries,
        retryDelayMs: this.retryDelayMs,
        signal: request.signal,
      },
      async () => {
        const signal = createCombinedSignal(timeoutMs, request.signal);
        let response: Response;

        try {
          response = await this.fetchFn(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify(this.buildRequestBody(request, false)),
            signal,
          });
        } catch (err) {
          const isTimeout =
            (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
            (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'));

          if (isTimeout) {
            throw new AIProviderError({
              message: `vertex request timed out after ${timeoutMs}ms`,
              provider: 'vertex',
              errorCode: 'TIMEOUT',
              retryable: !request.signal?.aborted,
              cause: err,
            });
          }

          throw new AIProviderError({
            message: `vertex network error: ${redactSecret((err as Error).message, accessToken)}`,
            provider: 'vertex',
            errorCode: 'NETWORK_ERROR',
            retryable: true,
            cause: err,
          });
        }

        const rawBody = await response.text();
        if (!response.ok) {
          throw classifyHttpStatus(response.status, 'vertex', rawBody, accessToken);
        }

        const payload = parseJsonSafely(rawBody, 'vertex', accessToken) as Record<string, unknown>;
        const { text, usage } = this.extractResponseTextAndUsage(payload, accessToken);
        const parsedJson = parseJsonSafely(text, 'vertex', accessToken);

        return {
          rawText: text,
          parsedJson,
          model: this.model,
          provider: 'vertex',
          usage,
          latencyMs: Date.now() - startMs,
        };
      },
    );
  }

  async completeStructuredStream(
    request: AICompletionRequest,
    onChunk: (chunk: string) => void,
  ): Promise<AICompletionResponse> {
    const { projectId, accessToken } = await this.resolveProjectAndToken();
    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    const startMs = Date.now();
    const url = this.buildEndpoint(projectId, true);

    return executeWithRetries(
      {
        provider: 'vertex',
        maxRetries: this.maxRetries,
        retryDelayMs: this.retryDelayMs,
        signal: request.signal,
      },
      async () => {
        const signal = createCombinedSignal(timeoutMs, request.signal);
        let response: Response;

        try {
          response = await this.fetchFn(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify(this.buildRequestBody(request, true)),
            signal,
          });
        } catch (err) {
          const isTimeout =
            (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
            (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'));

          if (isTimeout) {
            throw new AIProviderError({
              message: `vertex stream timed out after ${timeoutMs}ms`,
              provider: 'vertex',
              errorCode: 'TIMEOUT',
              retryable: !request.signal?.aborted,
              cause: err,
            });
          }

          throw new AIProviderError({
            message: `vertex network error: ${redactSecret((err as Error).message, accessToken)}`,
            provider: 'vertex',
            errorCode: 'NETWORK_ERROR',
            retryable: true,
            cause: err,
          });
        }

        if (!response.ok) {
          const errBody = await response.text();
          throw classifyHttpStatus(response.status, 'vertex', errBody, accessToken);
        }

        const sseText = await response.text();
        let accumulated = '';
        let inputTokens = 0;
        let outputTokens = 0;

        for (const rawLine of sseText.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr || jsonStr === '[DONE]') continue;

          try {
            const chunkObj = JSON.parse(jsonStr) as Record<string, unknown>;
            if (isClaudeVertexModel(this.model)) {
              const delta = chunkObj.delta as { text?: string } | undefined;
              if (typeof delta?.text === 'string' && delta.text.length > 0) {
                accumulated += delta.text;
                onChunk(delta.text);
              }
            } else {
              const candidates = chunkObj.candidates as
                | Array<{ content?: { parts?: Array<{ text?: string }> } }>
                | undefined;
              const partText = candidates?.[0]?.content?.parts
                ?.map((p) => p.text ?? '')
                .join('');
              if (partText) {
                accumulated += partText;
                onChunk(partText);
              }
              const usageMeta = chunkObj.usageMetadata as
                | { promptTokenCount?: number; candidatesTokenCount?: number }
                | undefined;
              if (usageMeta) {
                inputTokens = usageMeta.promptTokenCount ?? inputTokens;
                outputTokens = usageMeta.candidatesTokenCount ?? outputTokens;
              }
            }
          } catch {
            // Skip partial or non-JSON SSE control frames
          }
        }

        if (!accumulated.trim()) {
          throw new AIProviderError({
            message: 'vertex stream completed with empty output',
            provider: 'vertex',
            errorCode: 'INVALID_RESPONSE',
            retryable: false,
          });
        }

        const parsedJson = parseJsonSafely(accumulated, 'vertex', accessToken);
        return {
          rawText: accumulated,
          parsedJson,
          model: this.model,
          provider: 'vertex',
          usage:
            inputTokens > 0 || outputTokens > 0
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

  async discoverModels(): Promise<AIModelDiscoveryResult> {
    const { projectId, accessToken } = await this.resolveProjectAndToken();
    const url = `${this.apiBase}/v1/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(this.region)}/models`;

    const response = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: createCombinedSignal(this.timeoutMs),
    });

    const rawBody = await response.text();
    if (!response.ok) {
      throw classifyHttpStatus(response.status, 'vertex', rawBody, accessToken);
    }

    const parsed = parseJsonSafely(rawBody, 'vertex', accessToken) as {
      models?: Array<{ name?: string; displayName?: string }>;
    };
    const models = (parsed.models ?? [])
      .filter((m): m is { name: string; displayName?: string } => typeof m.name === 'string')
      .map((m) => ({
        id: m.name.split('/').pop() ?? m.name,
        displayName: m.displayName,
        ownedBy: 'google-vertex',
      }));

    return {
      provider: 'vertex',
      supported: true,
      models,
      message: `Discovered ${models.length} Vertex AI model(s) in ${projectId}/${this.region}.`,
    };
  }

  async checkHealth(): Promise<AIProviderHealthStatus> {
    const startMs = Date.now();
    try {
      const { projectId } = await this.resolveProjectAndToken();
      return {
        provider: 'vertex',
        ok: true,
        supported: true,
        latencyMs: Date.now() - startMs,
        message: `Vertex AI ADC authenticated for project "${projectId}" (${this.region}).`,
        details: { projectId, region: this.region, model: this.model },
      };
    } catch (err) {
      const message =
        err instanceof Error ? redactSecret(err.message) : 'Vertex AI health check failed';
      return {
        provider: 'vertex',
        ok: false,
        supported: true,
        latencyMs: Date.now() - startMs,
        message,
      };
    }
  }
}
