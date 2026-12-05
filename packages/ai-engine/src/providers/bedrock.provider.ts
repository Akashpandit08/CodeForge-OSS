import {
  BedrockClient,
  ListFoundationModelsCommand,
} from '@aws-sdk/client-bedrock';
import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
  type ConverseCommandInput,
  type ConverseCommandOutput,
} from '@aws-sdk/client-bedrock-runtime';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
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
  createCombinedSignal,
  executeWithRetries,
  parseJsonSafely,
  redactSecret,
  type AIProvider,
} from './provider.interface.js';
import { getAIProviderPreset } from './provider.registry.js';

export interface BedrockRuntimeLike {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export interface BedrockControlLike {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export interface BedrockProviderDependencies {
  runtimeClient?: BedrockRuntimeLike;
  controlClient?: BedrockControlLike;
}

const DEFAULT_BEDROCK_REGION = 'us-east-1';

function resolveBedrockRegion(
  configRegion: string | undefined,
  env: NodeJS.ProcessEnv,
): string {
  return (
    configRegion?.trim() ||
    env.AWS_REGION?.trim() ||
    env.AWS_DEFAULT_REGION?.trim() ||
    DEFAULT_BEDROCK_REGION
  );
}

function classifyBedrockError(err: unknown, timeoutMs: number): AIProviderError {
  if (err instanceof AIProviderError) return err;

  const name = err instanceof Error ? err.name : 'UnknownError';
  const rawMessage = err instanceof Error ? err.message : String(err);
  const safeMessage = redactSecret(rawMessage);
  const statusCode =
    typeof (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode ===
    'number'
      ? (err as { $metadata: { httpStatusCode: number } }).$metadata.httpStatusCode
      : undefined;

  if (name === 'TimeoutError' || name === 'AbortError') {
    return new AIProviderError({
      message: `bedrock request timed out after ${timeoutMs}ms`,
      provider: 'bedrock',
      errorCode: 'TIMEOUT',
      statusCode,
      retryable: true,
      cause: err,
    });
  }

  if (
    name === 'CredentialsProviderError' ||
    /could not load credentials/i.test(rawMessage) ||
    /missing credentials/i.test(rawMessage)
  ) {
    return new AIProviderError({
      message: `bedrock credentials not available: ${safeMessage}`,
      provider: 'bedrock',
      errorCode: 'MISSING_API_KEY',
      statusCode,
      retryable: false,
      cause: err,
    });
  }

  if (
    name === 'AccessDeniedException' ||
    name === 'UnrecognizedClientException' ||
    name === 'InvalidSignatureException' ||
    name === 'ExpiredTokenException' ||
    statusCode === 401 ||
    statusCode === 403
  ) {
    return new AIProviderError({
      message: `bedrock authentication/authorization failed (${name}): ${safeMessage}`,
      provider: 'bedrock',
      errorCode: 'AUTH_ERROR',
      statusCode,
      retryable: false,
      cause: err,
    });
  }

  if (
    name === 'ThrottlingException' ||
    name === 'TooManyRequestsException' ||
    statusCode === 429
  ) {
    return new AIProviderError({
      message: `bedrock rate limit exceeded: ${safeMessage}`,
      provider: 'bedrock',
      errorCode: 'RATE_LIMIT',
      statusCode: statusCode ?? 429,
      retryable: true,
      cause: err,
    });
  }

  if (
    name === 'ValidationException' ||
    name === 'ResourceNotFoundException' ||
    name === 'ModelNotReadyException' ||
    statusCode === 400 ||
    statusCode === 404
  ) {
    return new AIProviderError({
      message: `bedrock rejected request (${name}): ${safeMessage}`,
      provider: 'bedrock',
      errorCode: 'INVALID_REQUEST',
      statusCode,
      retryable: false,
      cause: err,
    });
  }

  return new AIProviderError({
    message: `bedrock error (${name}): ${safeMessage}`,
    provider: 'bedrock',
    errorCode: 'SERVER_ERROR',
    statusCode,
    retryable: statusCode === undefined || statusCode >= 500,
    cause: err,
  });
}

function supportsBedrockToolChoice(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return (
    lower.includes('anthropic.') ||
    lower.includes('claude') ||
    lower.includes('amazon.nova') ||
    lower.includes('mistral') ||
    lower.includes('cohere.command-r')
  );
}

export class BedrockProvider implements AIProvider {
  public readonly name = 'bedrock' as const;
  public readonly model: string;
  public readonly region: string;
  public readonly capabilities: AIProviderCapabilities = getAIProviderPreset('bedrock').capabilities;

  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly runtimeClient: BedrockRuntimeLike;
  private readonly controlClient: BedrockControlLike;

  constructor(
    config: ResolvedAIProviderConfig,
    env: NodeJS.ProcessEnv = process.env,
    deps: BedrockProviderDependencies = {},
  ) {
    const preset = getAIProviderPreset('bedrock');
    this.model = config.model ?? preset.defaultModel;
    this.region = resolveBedrockRegion(config.region, env);
    this.timeoutMs = config.timeoutMs;
    this.maxRetries = config.maxRetries;
    this.retryDelayMs = config.retryDelayMs;

    const credentials = fromNodeProviderChain({
      profile: config.awsProfile ?? env.AWS_PROFILE,
    });

    this.runtimeClient =
      deps.runtimeClient ??
      new BedrockRuntimeClient({
        region: this.region,
        credentials,
      });

    this.controlClient =
      deps.controlClient ??
      new BedrockClient({
        region: this.region,
        credentials,
      });
  }

  private buildConverseInput(request: AICompletionRequest): ConverseCommandInput {
    const useToolChoice = supportsBedrockToolChoice(this.model);
    const structuredSystemPrompt = useToolChoice
      ? `${request.systemPrompt}\n\nUse the "${request.jsonSchemaName}" tool to return your structured JSON response.`
      : `${request.systemPrompt}\n\nRespond ONLY with valid JSON matching schema "${request.jsonSchemaName}":\n${JSON.stringify(request.jsonSchema)}`;

    const input: ConverseCommandInput = {
      modelId: this.model,
      system: [{ text: structuredSystemPrompt }],
      messages: [
        {
          role: 'user',
          content: [{ text: request.userPrompt }],
        },
      ],
      inferenceConfig: {
        maxTokens: request.maxTokens ?? 1500,
        temperature: request.temperature ?? 0,
      },
    };

    if (useToolChoice) {
      input.toolConfig = {
        tools: [
          {
            toolSpec: {
              name: request.jsonSchemaName,
              description: `Structured output for ${request.jsonSchemaName}`,
              inputSchema: {
                json: request.jsonSchema as never,
              },
            },
          },
        ],
        toolChoice: {
          tool: {
            name: request.jsonSchemaName,
          },
        },
      };
    }

    return input;
  }

  async completeStructured(request: AICompletionRequest): Promise<AICompletionResponse> {
    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    const startMs = Date.now();

    return executeWithRetries(
      {
        provider: 'bedrock',
        maxRetries: this.maxRetries,
        retryDelayMs: this.retryDelayMs,
        signal: request.signal,
      },
      async () => {
        const signal = createCombinedSignal(timeoutMs, request.signal);
        let output: ConverseCommandOutput;
        try {
          output = (await this.runtimeClient.send(
            new ConverseCommand(this.buildConverseInput(request)),
            { abortSignal: signal },
          )) as ConverseCommandOutput;
        } catch (err) {
          throw classifyBedrockError(err, timeoutMs);
        }

        const blocks = output.output?.message?.content ?? [];
        const toolUseBlock = blocks.find((b) => b.toolUse?.input !== undefined);
        const textBlock = blocks.find((b) => typeof b.text === 'string' && b.text.trim().length > 0);

        let rawText: string;
        let parsedJson: unknown;

        if (toolUseBlock?.toolUse?.input !== undefined) {
          parsedJson = toolUseBlock.toolUse.input;
          rawText = JSON.stringify(parsedJson);
        } else if (textBlock?.text) {
          rawText = textBlock.text;
          parsedJson = parseJsonSafely(rawText, 'bedrock');
        } else {
          throw new AIProviderError({
            message: 'bedrock Converse response missing toolUse or text content',
            provider: 'bedrock',
            errorCode: 'INVALID_RESPONSE',
            retryable: false,
          });
        }

        const inputTokens = output.usage?.inputTokens ?? 0;
        const outputTokens = output.usage?.outputTokens ?? 0;

        return {
          rawText,
          parsedJson,
          model: this.model,
          provider: 'bedrock',
          usage: output.usage
            ? {
                inputTokens,
                outputTokens,
                totalTokens: output.usage.totalTokens ?? inputTokens + outputTokens,
              }
            : undefined,
          latencyMs: Date.now() - startMs,
        };
      },
    );
  }

  async completeStructuredStream(
    request: AICompletionRequest,
    onChunk: (chunk: string) => void,
  ): Promise<AICompletionResponse> {
    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    const startMs = Date.now();

    return executeWithRetries(
      {
        provider: 'bedrock',
        maxRetries: this.maxRetries,
        retryDelayMs: this.retryDelayMs,
        signal: request.signal,
      },
      async () => {
        const signal = createCombinedSignal(timeoutMs, request.signal);
        let response: {
          stream?: AsyncIterable<{
            contentBlockDelta?: {
              delta?: {
                text?: string;
                toolUse?: { input?: string };
              };
            };
            metadata?: {
              usage?: {
                inputTokens?: number;
                outputTokens?: number;
                totalTokens?: number;
              };
            };
          }>;
        };

        try {
          response = (await this.runtimeClient.send(
            new ConverseStreamCommand(this.buildConverseInput(request)),
            { abortSignal: signal },
          )) as typeof response;
        } catch (err) {
          throw classifyBedrockError(err, timeoutMs);
        }

        if (!response.stream) {
          throw new AIProviderError({
            message: 'bedrock ConverseStream response missing event stream',
            provider: 'bedrock',
            errorCode: 'INVALID_RESPONSE',
            retryable: false,
          });
        }

        let accumulated = '';
        let inputTokens = 0;
        let outputTokens = 0;
        let totalTokens = 0;

        try {
          for await (const event of response.stream) {
            const deltaText =
              event.contentBlockDelta?.delta?.toolUse?.input ??
              event.contentBlockDelta?.delta?.text;
            if (typeof deltaText === 'string' && deltaText.length > 0) {
              accumulated += deltaText;
              onChunk(deltaText);
            }
            if (event.metadata?.usage) {
              inputTokens = event.metadata.usage.inputTokens ?? inputTokens;
              outputTokens = event.metadata.usage.outputTokens ?? outputTokens;
              totalTokens = event.metadata.usage.totalTokens ?? inputTokens + outputTokens;
            }
          }
        } catch (err) {
          throw classifyBedrockError(err, timeoutMs);
        }

        if (!accumulated.trim()) {
          throw new AIProviderError({
            message: 'bedrock ConverseStream completed with empty output',
            provider: 'bedrock',
            errorCode: 'INVALID_RESPONSE',
            retryable: false,
          });
        }

        const parsedJson = parseJsonSafely(accumulated, 'bedrock');
        return {
          rawText: accumulated,
          parsedJson,
          model: this.model,
          provider: 'bedrock',
          usage:
            inputTokens > 0 || outputTokens > 0
              ? {
                  inputTokens,
                  outputTokens,
                  totalTokens: totalTokens || inputTokens + outputTokens,
                }
              : undefined,
          latencyMs: Date.now() - startMs,
        };
      },
    );
  }

  async discoverModels(): Promise<AIModelDiscoveryResult> {
    const signal = createCombinedSignal(this.timeoutMs);
    try {
      const result = (await this.controlClient.send(
        new ListFoundationModelsCommand({}),
        { abortSignal: signal },
      )) as {
        modelSummaries?: Array<{
          modelId?: string;
          modelName?: string;
          providerName?: string;
        }>;
      };

      const models = (result.modelSummaries ?? [])
        .filter((m): m is { modelId: string; modelName?: string; providerName?: string } =>
          Boolean(m.modelId),
        )
        .map((m) => ({
          id: m.modelId,
          displayName: m.modelName,
          ownedBy: m.providerName,
        }));

      return {
        provider: 'bedrock',
        supported: true,
        models,
        message: `Discovered ${models.length} Bedrock foundation model(s) in ${this.region}.`,
      };
    } catch (err) {
      throw classifyBedrockError(err, this.timeoutMs);
    }
  }

  async checkHealth(): Promise<AIProviderHealthStatus> {
    const startMs = Date.now();
    try {
      const discovery = await this.discoverModels();
      return {
        provider: 'bedrock',
        ok: true,
        supported: true,
        latencyMs: Date.now() - startMs,
        message: `Bedrock (${this.region}) is healthy (${discovery.models.length} models accessible).`,
        details: { region: this.region, modelCount: discovery.models.length },
      };
    } catch (err) {
      const classified = classifyBedrockError(err, this.timeoutMs);
      return {
        provider: 'bedrock',
        ok: false,
        supported: true,
        latencyMs: Date.now() - startMs,
        message: classified.message,
        details: { region: this.region, errorCode: classified.errorCode },
      };
    }
  }
}
