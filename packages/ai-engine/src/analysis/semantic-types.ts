import { z } from 'zod';
import type { SupportedLanguage } from '@codeforge/shared';
import type { AIProviderName } from '../types.js';
import type { ImmutablePhase2Assessment } from '../context/code-context.js';

export const ANALYSIS_PROMPT_VERSION = '1.0' as const;

export const BusinessOperationCategorySchema = z.enum([
  'authentication_authorization',
  'user_account_management',
  'crud_operations',
  'payment_billing',
  'data_validation',
  'calculations',
  'workflow_automation',
  'messaging_notifications',
  'reporting_analytics',
  'file_operations',
  'external_service_integration',
  'unknown',
]);
export type BusinessOperationCategory = z.infer<typeof BusinessOperationCategorySchema>;

export const EvidenceCertaintySchema = z.enum(['verified', 'inferred', 'unknown']);
export type EvidenceCertainty = z.infer<typeof EvidenceCertaintySchema>;

export const EvidenceReferenceSchema = z
  .object({
    filePath: z.string().min(1),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive().optional(),
    note: z.string().min(1),
  })
  .strict();
export type EvidenceReference = z.infer<typeof EvidenceReferenceSchema>;

export const SemanticParameterMeaningSchema = z
  .object({
    name: z.string().min(1),
    meaning: z.string().min(1),
    certainty: EvidenceCertaintySchema,
  })
  .strict();
export type SemanticParameterMeaning = z.infer<typeof SemanticParameterMeaningSchema>;

export const BusinessOperationClassificationSchema = z
  .object({
    category: BusinessOperationCategorySchema,
    certainty: EvidenceCertaintySchema,
    rationale: z.string().min(1),
    evidenceRefs: z.array(EvidenceReferenceSchema),
  })
  .strict();
export type BusinessOperationClassification = z.infer<
  typeof BusinessOperationClassificationSchema
>;

export const SemanticFunctionOutputSchema = z
  .object({
    purpose: z.string().min(1),
    problemSolved: z.string().min(1),
    parameterMeanings: z.array(SemanticParameterMeaningSchema),
    returnMeaning: z
      .object({
        description: z.string().min(1),
        certainty: EvidenceCertaintySchema,
      })
      .strict(),
    internalOperations: z.array(z.string()),
    dependenciesAndCalls: z.array(z.string()),
    authRequirements: z
      .object({
        required: z.boolean(),
        detail: z.string().min(1),
        certainty: EvidenceCertaintySchema,
      })
      .strict(),
    databaseInteractions: z
      .object({
        present: z.boolean(),
        detail: z.string().min(1),
        certainty: EvidenceCertaintySchema,
      })
      .strict(),
    externalApiInteractions: z
      .object({
        present: z.boolean(),
        detail: z.string().min(1),
        certainty: EvidenceCertaintySchema,
      })
      .strict(),
    sideEffects: z.array(z.string()),
    errorHandling: z
      .object({
        detail: z.string().min(1),
        certainty: EvidenceCertaintySchema,
      })
      .strict(),
    businessOperations: z.array(BusinessOperationClassificationSchema),
    assumptions: z.array(z.string()),
    unknowns: z.array(z.string()),
    evidenceRefs: z.array(EvidenceReferenceSchema),
    confidence: z.number().min(0).max(100),
    warnings: z.array(z.string()),
  })
  .strict();

export type SemanticFunctionOutput = z.infer<typeof SemanticFunctionOutputSchema>;

export interface SemanticFunctionAnalysis {
  functionId: string;
  candidateId: string;
  functionName: string;
  filePath: string;
  language: SupportedLanguage;
  provider: AIProviderName;
  model: string;
  analysis: SemanticFunctionOutput;
  preservedPhase2Assessment: ImmutablePhase2Assessment;
  validationWarnings: string[];
  cached: boolean;
}

export interface BusinessCapabilitySummary {
  category: BusinessOperationCategory;
  functionIds: string[];
  verifiedCount: number;
  inferredCount: number;
  evidenceRefs: EvidenceReference[];
}

export interface SemanticAnalysisFailure {
  functionId: string;
  candidateId: string;
  error: string;
  code: string;
}

export interface SemanticAnalysisReport {
  promptVersion: typeof ANALYSIS_PROMPT_VERSION;
  provider: AIProviderName;
  model: string;
  analyses: SemanticFunctionAnalysis[];
  businessCapabilities: BusinessCapabilitySummary[];
  failures: SemanticAnalysisFailure[];
  skipped: Array<{ candidateId: string; functionId: string; reason: string }>;
  stats: {
    analyzedCount: number;
    cachedCount: number;
    failedCount: number;
    skippedCount: number;
  };
}
