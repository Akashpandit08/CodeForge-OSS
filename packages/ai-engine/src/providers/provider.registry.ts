import type { AIProviderCapabilities, AIProviderName } from '../types.js';
import { resolveApiKey } from './provider.interface.js';

export interface AIProviderPreset {
  provider: AIProviderName;
  displayName: string;
  defaultModel: string;
  defaultBaseUrl?: string;
  baseUrlEnvVars?: string[];
  apiKeyEnvVar?: string;
  apiKeyEnvVars?: string[];
  requireApiKey: boolean;
  isOpenAICompatible: boolean;
  capabilities: AIProviderCapabilities;
  description: string;
}

export const AI_PROVIDER_PRESETS: Record<AIProviderName, AIProviderPreset> = {
  mock: {
    provider: 'mock',
    displayName: 'Offline Mock',
    defaultModel: 'codeforge-mock-v1',
    requireApiKey: false,
    isOpenAICompatible: false,
    capabilities: {
      supportsToolChoice: false,
      supportsStreaming: false,
      supportsModelDiscovery: false,
      supportsHealthCheck: true,
      authMode: 'none',
    },
    description: 'Deterministic offline mock provider (no network calls, no API key)',
  },
  ollama: {
    provider: 'ollama',
    displayName: 'Ollama (Local)',
    defaultModel: 'llama3.2',
    defaultBaseUrl: 'http://localhost:11434/v1',
    baseUrlEnvVars: ['OLLAMA_BASE_URL', 'OLLAMA_HOST'],
    apiKeyEnvVar: 'OLLAMA_API_KEY',
    requireApiKey: false,
    isOpenAICompatible: true,
    capabilities: {
      supportsToolChoice: false,
      supportsStreaming: false,
      supportsModelDiscovery: true,
      supportsHealthCheck: true,
      authMode: 'none',
    },
    description: 'Local Ollama server via OpenAI-compatible /v1 API',
  },
  openai: {
    provider: 'openai',
    displayName: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    defaultBaseUrl: 'https://api.openai.com/v1',
    apiKeyEnvVar: 'OPENAI_API_KEY',
    requireApiKey: true,
    isOpenAICompatible: true,
    capabilities: {
      supportsToolChoice: true,
      supportsStreaming: false,
      supportsModelDiscovery: true,
      supportsHealthCheck: true,
      authMode: 'api_key',
      maxTokensField: 'max_completion_tokens',
      supportsTemperature: true,
    },
    description: 'OpenAI Chat Completions API with structured JSON output',
  },
  anthropic: {
    provider: 'anthropic',
    displayName: 'Anthropic',
    defaultModel: 'claude-3-5-haiku-latest',
    defaultBaseUrl: 'https://api.anthropic.com',
    apiKeyEnvVar: 'ANTHROPIC_API_KEY',
    requireApiKey: true,
    isOpenAICompatible: false,
    capabilities: {
      supportsToolChoice: true,
      supportsStreaming: false,
      supportsModelDiscovery: false,
      supportsHealthCheck: true,
      authMode: 'api_key',
    },
    description: 'Anthropic Messages API',
  },
  groq: {
    provider: 'groq',
    displayName: 'Groq',
    defaultModel: 'llama-3.3-70b-versatile',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    apiKeyEnvVar: 'GROQ_API_KEY',
    requireApiKey: true,
    isOpenAICompatible: true,
    capabilities: {
      supportsToolChoice: true,
      supportsStreaming: false,
      supportsModelDiscovery: true,
      supportsHealthCheck: true,
      authMode: 'api_key',
    },
    description: 'Groq fast inference OpenAI-compatible API',
  },
  xai: {
    provider: 'xai',
    displayName: 'xAI (Grok)',
    defaultModel: 'grok-2-latest',
    defaultBaseUrl: 'https://api.x.ai/v1',
    apiKeyEnvVar: 'XAI_API_KEY',
    apiKeyEnvVars: ['XAI_API_KEY', 'GROK_API_KEY'],
    requireApiKey: true,
    isOpenAICompatible: true,
    capabilities: {
      supportsToolChoice: true,
      supportsStreaming: false,
      supportsModelDiscovery: true,
      supportsHealthCheck: true,
      authMode: 'api_key',
    },
    description: 'xAI Grok OpenAI-compatible API',
  },
  openrouter: {
    provider: 'openrouter',
    displayName: 'OpenRouter',
    defaultModel: 'openai/gpt-4o-mini',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnvVar: 'OPENROUTER_API_KEY',
    requireApiKey: true,
    isOpenAICompatible: true,
    capabilities: {
      supportsToolChoice: true,
      supportsStreaming: false,
      supportsModelDiscovery: true,
      supportsHealthCheck: true,
      authMode: 'api_key',
      defaultHeaders: {
        'HTTP-Referer': 'https://codeforge.omneaxa.dev',
        'X-Title': 'CodeForge',
      },
    },
    description: 'OpenRouter multi-model OpenAI-compatible gateway',
  },
  'openai-compatible': {
    provider: 'openai-compatible',
    displayName: 'OpenAI-Compatible',
    defaultModel: 'default',
    defaultBaseUrl: 'http://localhost:8000/v1',
    baseUrlEnvVars: ['OPENAI_COMPATIBLE_BASE_URL'],
    apiKeyEnvVar: 'OPENAI_COMPATIBLE_API_KEY',
    requireApiKey: false,
    isOpenAICompatible: true,
    capabilities: {
      supportsToolChoice: false,
      supportsStreaming: false,
      supportsModelDiscovery: true,
      supportsHealthCheck: true,
      authMode: 'api_key',
    },
    description: 'Any local or hosted OpenAI-compatible /v1/chat/completions endpoint',
  },
  bedrock: {
    provider: 'bedrock',
    displayName: 'Amazon Bedrock',
    defaultModel: 'us.anthropic.claude-3-5-sonnet-20241022-v2:0',
    requireApiKey: false,
    isOpenAICompatible: false,
    capabilities: {
      supportsToolChoice: true,
      supportsStreaming: true,
      supportsModelDiscovery: true,
      supportsHealthCheck: true,
      authMode: 'aws_sdk',
    },
    description: 'AWS Bedrock Converse API via official AWS SDK v3 & SigV4',
  },
  vertex: {
    provider: 'vertex',
    displayName: 'Google Vertex AI',
    defaultModel: 'gemini-2.5-flash',
    requireApiKey: false,
    isOpenAICompatible: false,
    capabilities: {
      supportsToolChoice: true,
      supportsStreaming: true,
      supportsModelDiscovery: true,
      supportsHealthCheck: true,
      authMode: 'gcp_adc',
    },
    description: 'Google Cloud Vertex AI (Gemini & Claude) via official Google Auth ADC',
  },
};

export function getAIProviderPreset(provider: AIProviderName): AIProviderPreset {
  return AI_PROVIDER_PRESETS[provider];
}

export function resolveProviderBaseUrl(
  provider: AIProviderName,
  explicitBaseUrl?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (explicitBaseUrl && explicitBaseUrl.trim().length > 0) {
    return explicitBaseUrl.trim().replace(/\/+$/, '');
  }
  const universalBaseUrl = env.CODEFORGE_LLM_BASE_URL?.trim();
  if (universalBaseUrl) {
    return universalBaseUrl.replace(/\/+$/, '');
  }
  const preset = AI_PROVIDER_PRESETS[provider];
  for (const envVar of preset.baseUrlEnvVars ?? []) {
    const raw = env[envVar]?.trim();
    if (raw) {
      const normalized = raw.startsWith('http://') || raw.startsWith('https://') ? raw : `http://${raw}`;
      const stripped = normalized.replace(/\/+$/, '');
      if (provider === 'ollama' && !stripped.endsWith('/v1')) {
        return `${stripped}/v1`;
      }
      return stripped;
    }
  }
  return preset.defaultBaseUrl;
}

export function isLocalBaseUrl(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const url = new URL(baseUrl);
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function validateProviderCredentials(
  provider: AIProviderName,
  apiKeyEnvVar?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const preset = AI_PROVIDER_PRESETS[provider];
  const candidates = new Set<string>();
  if (apiKeyEnvVar) candidates.add(apiKeyEnvVar);
  for (const v of preset.apiKeyEnvVars ?? []) candidates.add(v);
  if (preset.apiKeyEnvVar) candidates.add(preset.apiKeyEnvVar);
  candidates.add('CODEFORGE_LLM_API_KEY');

  for (const envVar of candidates) {
    const existing = env[envVar]?.trim();
    if (existing) return existing;
  }

  const targetEnvVar = apiKeyEnvVar ?? preset.apiKeyEnvVar;
  if (!targetEnvVar) return undefined;
  if (preset.requireApiKey) {
    return resolveApiKey(provider, targetEnvVar, env);
  }
  return undefined;
}

export interface AIProviderStatus {
  provider: AIProviderName;
  displayName: string;
  defaultModel: string;
  baseUrl?: string;
  apiKeyEnvVar?: string;
  requireApiKey: boolean;
  configured: boolean;
  isLocal: boolean;
  description: string;
}

export function listAIProviderStatuses(env: NodeJS.ProcessEnv = process.env): AIProviderStatus[] {
  return (Object.keys(AI_PROVIDER_PRESETS) as AIProviderName[]).map((provider) => {
    const preset = AI_PROVIDER_PRESETS[provider];
    const baseUrl = resolveProviderBaseUrl(provider, undefined, env);
    let configured = true;
    if (provider === 'bedrock') {
      configured = Boolean(
        (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) ||
          env.AWS_PROFILE ||
          env.AWS_WEB_IDENTITY_TOKEN_FILE ||
          env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI ||
          env.AWS_CONTAINER_CREDENTIALS_FULL_URI ||
          env.AWS_BEARER_TOKEN_BEDROCK,
      );
    } else if (provider === 'vertex') {
      configured = Boolean(
        env.GOOGLE_APPLICATION_CREDENTIALS ||
          env.GOOGLE_CLOUD_PROJECT ||
          env.GCLOUD_PROJECT,
      );
    } else if (preset.requireApiKey && preset.apiKeyEnvVar) {
      const envCandidates = [...(preset.apiKeyEnvVars ?? [preset.apiKeyEnvVar]), 'CODEFORGE_LLM_API_KEY'];
      configured = envCandidates.some((v) => Boolean(env[v]?.trim()));
    }
    const isLocal = provider === 'mock' || isLocalBaseUrl(baseUrl);

    return {
      provider,
      displayName: preset.displayName,
      defaultModel: preset.defaultModel,
      baseUrl,
      apiKeyEnvVar: preset.apiKeyEnvVar,
      requireApiKey: preset.requireApiKey,
      configured,
      isLocal,
      description: preset.description,
    };
  });
}
