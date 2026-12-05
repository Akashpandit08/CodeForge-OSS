import { z } from 'zod';
import { SupportedLanguageSchema } from '@codeforge/shared';
import { FrameworkIdSchema, HttpMethodSchema } from '@codeforge/manifest';
import {
  EvidenceReferenceSchema,
  JsonSchemaNodeSchema,
  ToolNameSchema,
} from '@codeforge/ai-engine';

export const BLUEPRINT_VERSION = '1.0' as const;

export const AdapterTypeSchema = z.enum([
  'http',
  'direct_typescript',
  'python_subprocess',
  'unsupported',
]);
export type AdapterType = z.infer<typeof AdapterTypeSchema>;

export const BlueprintRiskLevelSchema = z.enum([
  'low',
  'medium',
  'high',
  'critical',
  'unknown',
]);
export type BlueprintRiskLevel = z.infer<typeof BlueprintRiskLevelSchema>;

export const ApprovalStatusSchema = z.enum([
  'approved',
  'approved_high_risk',
  'rejected',
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const BlueprintEndpointSchema = z
  .object({
    endpointId: z.string().min(1),
    method: HttpMethodSchema,
    path: z.string().min(1),
    controllerName: z.string().optional(),
    handlerName: z.string().min(1),
    parameters: z.array(z.string()),
    queryParameters: z.array(z.string()).optional(),
    headerParameters: z.array(z.string()).optional(),
    staticHeaders: z.record(z.string()).optional(),
    contentType: z.string().optional(),
    timeoutMs: z.number().int().positive().optional(),
    isWebhookReceiver: z.boolean().optional(),
  })
  .strict();
export type BlueprintEndpoint = z.infer<typeof BlueprintEndpointSchema>;

export const ToolBlueprintSchema = z
  .object({
    toolId: z.string().min(1),
    toolName: ToolNameSchema,
    shortDescription: z.string().min(10).max(160),
    detailedDescription: z.string().min(10).max(2000),
    inputSchema: JsonSchemaNodeSchema,
    outputSchema: JsonSchemaNodeSchema.optional(),
    sourceFunctionId: z.string().min(1),
    sourceFilePath: z.string().min(1),
    sourceLanguage: SupportedLanguageSchema,
    framework: FrameworkIdSchema.optional(),
    adapterType: AdapterTypeSchema,
    adapterReason: z.string().min(1),
    endpoint: BlueprintEndpointSchema.optional(),
    authRequired: z.boolean(),
    riskLevel: BlueprintRiskLevelSchema,
    suitable: z.boolean(),
    sideEffects: z.array(z.string()),
    evidenceRefs: z.array(EvidenceReferenceSchema),
    confidence: z.number().min(0).max(100),
    warnings: z.array(z.string()),
    approvalStatus: ApprovalStatusSchema,
    approvalReasons: z.array(z.string()),
    usedAiAnalysis: z.boolean(),
  })
  .strict();

export type ToolBlueprint = z.infer<typeof ToolBlueprintSchema>;

export const BlueprintBuilderOptionsSchema = z.object({
  allowHighRisk: z.boolean().default(false),
  includeRejected: z.boolean().default(false),
  maxSchemaDepth: z.number().int().positive().max(10).default(5),
  includeFunctionIds: z.array(z.string().min(1)).optional(),
});
export type BlueprintBuilderOptions = z.input<typeof BlueprintBuilderOptionsSchema>;

export interface ToolBlueprintBuildResult {
  version: typeof BLUEPRINT_VERSION;
  projectName: string;
  blueprints: ToolBlueprint[];
  rejectedCount: number;
  approvedCount: number;
  highRiskApprovedCount: number;
  warnings: string[];
}
