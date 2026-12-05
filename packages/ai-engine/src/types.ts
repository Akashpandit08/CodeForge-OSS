import { z } from 'zod';

export const AIProviderNameSchema = z.enum([
  'openai',
  'anthropic',
  'ollama',
  'groq',
  'xai',
  'openrouter',
  'openai-compatible',
  'bedrock',
  'vertex',
  'mock',
]);
export type AIProviderName = z.infer<typeof AIProviderNameSchema>;

export const AIProviderErrorCodeSchema = z.enum([
  'MISSING_API_KEY',
  'AUTH_ERROR',
  'INVALID_REQUEST',
  'RATE_LIMIT',
  'TIMEOUT',
  'SERVER_ERROR',
  'INVALID_RESPONSE',
  'NETWORK_ERROR',
]);
export type AIProviderErrorCode = z.infer<typeof AIProviderErrorCodeSchema>;

export interface AICompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  jsonSchemaName: string;
  jsonSchema: Record<string, unknown>;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  enablePromptCaching?: boolean;
  signal?: AbortSignal;
}

export interface AIUsageMetrics {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
}

export interface AICompletionResponse {
  rawText: string;
  parsedJson: unknown;
  model: string;
  provider: AIProviderName;
  usage?: AIUsageMetrics;
  latencyMs: number;
}

export interface AIProviderCapabilities {
  supportsToolChoice: boolean;
  supportsStreaming: boolean;
  supportsModelDiscovery: boolean;
  supportsHealthCheck: boolean;
  authMode: 'none' | 'api_key' | 'aws_sdk' | 'gcp_adc';
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  supportsTemperature?: boolean;
  defaultHeaders?: Record<string, string>;
}

export interface AIProviderHealthStatus {
  provider: AIProviderName;
  ok: boolean;
  supported: boolean;
  latencyMs?: number;
  message: string;
  details?: Record<string, unknown>;
}

export interface AIModelInfo {
  id: string;
  displayName?: string;
  ownedBy?: string;
}

export interface AIModelDiscoveryResult {
  provider: AIProviderName;
  supported: boolean;
  models: AIModelInfo[];
  message: string;
}

export const AIProviderConfigSchema = z.object({
  provider: AIProviderNameSchema,
  model: z.string().min(1).optional(),
  apiKeyEnvVar: z.string().min(1).optional(),
  baseUrl: z.string().url().optional(),
  region: z.string().min(1).optional(),
  project: z.string().min(1).optional(),
  awsProfile: z.string().min(1).optional(),
  toolChoice: z.boolean().optional(),
  maxTokensField: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
  temperature: z.boolean().optional(),
  headers: z.record(z.string().min(1), z.string()).optional(),
  timeoutMs: z.number().int().positive().max(300_000).default(30_000),
  maxRetries: z.number().int().min(0).max(5).default(2),
  retryDelayMs: z.number().int().min(0).max(30_000).default(250),
});

export type AIProviderConfig = z.input<typeof AIProviderConfigSchema>;
export type ResolvedAIProviderConfig = z.infer<typeof AIProviderConfigSchema>;
