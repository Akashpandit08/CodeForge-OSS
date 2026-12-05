import type { AIStageName, EffectiveAIConfig } from '@codeforge/shared';
import type { AIProviderConfig, AIProviderName } from '../types.js';
import { getAIProviderPreset } from './provider.registry.js';

export interface ResolvedStageConfig {
  stage: AIStageName;
  provider: AIProviderName;
  model: string;
  baseUrl?: string;
  apiKeyEnvVar?: string;
  region?: string;
  project?: string;
  awsProfile?: string;
  toolChoice?: boolean;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  temperature?: boolean;
  headers?: Record<string, string>;
  isStageOverride: boolean;
}

export function resolveStageModelConfig(
  stage: AIStageName,
  effective: EffectiveAIConfig,
): ResolvedStageConfig {
  const baseProvider = effective.provider as AIProviderName;
  const override = effective.models?.[stage];

  let provider: AIProviderName = baseProvider;
  let model: string | undefined = effective.model;
  let isStageOverride = false;

  if (typeof override === 'string') {
    model = override;
    isStageOverride = true;
  } else if (override && typeof override === 'object') {
    provider = (override.provider as AIProviderName | undefined) ?? baseProvider;
    model = override.model ?? (provider === baseProvider ? effective.model : undefined);
    isStageOverride = Boolean(override.provider || override.model);
  }

  const preset = getAIProviderPreset(provider);
  const sameProviderAsBase = provider === baseProvider;

  return {
    stage,
    provider,
    model: model ?? preset.defaultModel,
    baseUrl: sameProviderAsBase ? effective.baseUrl : undefined,
    apiKeyEnvVar: sameProviderAsBase ? effective.apiKeyEnvVar : preset.apiKeyEnvVar,
    region: sameProviderAsBase ? effective.region : undefined,
    project: sameProviderAsBase ? effective.project : undefined,
    awsProfile: sameProviderAsBase ? effective.awsProfile : undefined,
    toolChoice: sameProviderAsBase ? effective.toolChoice : undefined,
    maxTokensField: sameProviderAsBase ? effective.maxTokensField : undefined,
    temperature: sameProviderAsBase ? effective.temperature : undefined,
    headers: sameProviderAsBase ? effective.headers : undefined,
    isStageOverride,
  };
}

export function toAIProviderConfig(stageCfg: ResolvedStageConfig): AIProviderConfig {
  return {
    provider: stageCfg.provider,
    model: stageCfg.model,
    baseUrl: stageCfg.baseUrl,
    apiKeyEnvVar: stageCfg.apiKeyEnvVar,
    region: stageCfg.region,
    project: stageCfg.project,
    awsProfile: stageCfg.awsProfile,
    toolChoice: stageCfg.toolChoice,
    maxTokensField: stageCfg.maxTokensField,
    temperature: stageCfg.temperature,
    headers: stageCfg.headers,
  };
}
