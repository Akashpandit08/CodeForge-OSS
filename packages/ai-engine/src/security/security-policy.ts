import { z } from 'zod';
import { isSensitiveFile } from '@codeforge/shared';
import type { RiskLevel, ToolCandidateAnalysis } from '@codeforge/intelligence';
import type { AIProviderName } from '../types.js';
import { AIProviderError } from '../providers/provider.interface.js';
import { isLocalBaseUrl, resolveProviderBaseUrl } from '../providers/provider.registry.js';

export const SecurityPolicyConfigSchema = z.object({
  allowNetworkUpload: z.boolean().default(false),
  excludeCriticalRisk: z.boolean().default(true),
  excludeUnsuitable: z.boolean().default(false),
  maxCandidates: z.number().int().positive().max(500).default(25),
  maxTotalContextChars: z.number().int().positive().max(500_000).default(50_000),
});

export type SecurityPolicyConfig = z.input<typeof SecurityPolicyConfigSchema>;
export type ResolvedSecurityPolicyConfig = z.infer<typeof SecurityPolicyConfigSchema>;

export interface CandidatePolicyDecision {
  allowed: boolean;
  reason?: string;
  preservedRiskLevel: RiskLevel;
  preservedSuitable: boolean;
}

export function evaluateCandidatePolicy(
  candidate: ToolCandidateAnalysis,
  policy: ResolvedSecurityPolicyConfig,
): CandidatePolicyDecision {
  const preservedRiskLevel = candidate.riskLevel;
  const preservedSuitable = candidate.isSuitable;

  if (isSensitiveFile(candidate.filePath)) {
    return {
      allowed: false,
      reason: `Excluded sensitive file: ${candidate.filePath}`,
      preservedRiskLevel,
      preservedSuitable,
    };
  }

  if (policy.excludeCriticalRisk && candidate.riskLevel === 'critical') {
    return {
      allowed: false,
      reason: 'Excluded critical-risk function per security policy',
      preservedRiskLevel,
      preservedSuitable,
    };
  }

  if (policy.excludeUnsuitable && !candidate.isSuitable) {
    return {
      allowed: false,
      reason: 'Excluded unsuitable candidate per security policy',
      preservedRiskLevel,
      preservedSuitable,
    };
  }

  return {
    allowed: true,
    preservedRiskLevel,
    preservedSuitable,
  };
}

export function assertProviderUploadAllowed(
  provider: AIProviderName,
  policy: ResolvedSecurityPolicyConfig,
  baseUrl?: string,
): void {
  if (provider === 'mock') {
    return;
  }
  const resolvedBaseUrl = resolveProviderBaseUrl(provider, baseUrl);
  if ((provider === 'ollama' || provider === 'openai-compatible') && isLocalBaseUrl(resolvedBaseUrl)) {
    return;
  }
  if (!policy.allowNetworkUpload) {
    throw new AIProviderError({
      message: `Network upload to "${provider}" is blocked by security policy (allowNetworkUpload=false). Pass --allow-network-upload (or set allowNetworkUpload=true) to explicitly grant consent.`,
      provider,
      errorCode: 'INVALID_REQUEST',
      retryable: false,
    });
  }
}
