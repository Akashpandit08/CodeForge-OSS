import { z } from 'zod';
import type { ParameterInfo, SupportedLanguage } from '@codeforge/shared';
import type { RiskLevel } from '@codeforge/intelligence';
import { PromptSanitizerOptionsSchema } from '../security/prompt-sanitizer.js';
import { SecurityPolicyConfigSchema } from '../security/security-policy.js';

export const CONTEXT_VERSION = '1.0' as const;

export const ContextBuilderOptionsSchema = z.object({
  maxCandidates: z.number().int().positive().max(500).default(25),
  maxSnippetChars: z.number().int().positive().max(100_000).default(4000),
  maxTotalContextChars: z.number().int().positive().max(500_000).default(50_000),
  maxRelationshipDepth: z.number().int().min(0).max(5).default(1),
  sanitizer: PromptSanitizerOptionsSchema.default({}),
  securityPolicy: SecurityPolicyConfigSchema.default({}),
});

export type ContextBuilderOptions = z.input<typeof ContextBuilderOptionsSchema>;
export type ResolvedContextBuilderOptions = z.infer<typeof ContextBuilderOptionsSchema>;

export interface VerifiedFunctionMetadata {
  functionId: string;
  candidateId: string;
  name: string;
  suggestedToolName: string;
  className?: string;
  language: SupportedLanguage;
  filePath: string;
  startLine: number;
  endLine: number;
  isExported: boolean;
  isAsync: boolean;
  parameters: ParameterInfo[];
  returnType?: string;
  decorators: string[];
}

export interface ImmutablePhase2Assessment {
  score: number;
  confidence: number;
  riskLevel: RiskLevel;
  isSuitable: boolean;
  authRequired: boolean;
  hasSideEffects: boolean;
  selectionReasons: string[];
  warnings: string[];
  rejectionReasons: string[];
}

export interface SourceEvidenceContext {
  snippet: string;
  snippetAvailable: boolean;
  truncated: boolean;
  filePath: string;
  startLine: number;
  endLine: number;
  documentation?: string;
  redactedCount: number;
  injectionWarnings: string[];
  sanitizationWarnings: string[];
}

export interface InferredRelationshipContext {
  calls: string[];
  calledBy: string[];
  relationshipDepthUsed: number;
  endpoints: Array<{ method: string; path: string; authRequired: boolean }>;
  databaseInteractions: Array<{ pattern: string; operationType: string }>;
  externalDependencies: string[];
}

export interface FunctionCodeContext {
  contextVersion: typeof CONTEXT_VERSION;
  verifiedMetadata: VerifiedFunctionMetadata;
  phase2Assessment: ImmutablePhase2Assessment;
  sourceEvidence: SourceEvidenceContext;
  inferredContext: InferredRelationshipContext;
  estimatedChars: number;
}

export interface SkippedContextCandidate {
  candidateId: string;
  functionId: string;
  reason: string;
}

export interface ContextBuildResult {
  contexts: FunctionCodeContext[];
  skipped: SkippedContextCandidate[];
  totalContextChars: number;
  warnings: string[];
}
