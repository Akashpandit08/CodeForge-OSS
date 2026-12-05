import { z } from 'zod';
import type { EvidenceCertainty, EvidenceReference } from '../analysis/semantic-types.js';
import type { ImmutablePhase2Assessment } from '../context/code-context.js';
import type { AIProviderName } from '../types.js';

export const GENERATION_VERSION = '1.0' as const;

export const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema' as const;

export const JsonSchemaPrimitiveTypeSchema = z.enum([
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
  'null',
]);
export type JsonSchemaPrimitiveType = z.infer<typeof JsonSchemaPrimitiveTypeSchema>;

export interface JsonSchemaNode {
  $schema?: string;
  type?: JsonSchemaPrimitiveType | JsonSchemaPrimitiveType[];
  description?: string;
  enum?: Array<string | number | boolean>;
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchemaNode;
  default?: unknown;
}

export const JsonSchemaNodeSchema: z.ZodType<JsonSchemaNode> = z.lazy(() =>
  z
    .object({
      $schema: z.literal(JSON_SCHEMA_DIALECT).optional(),
      type: z
        .union([
          JsonSchemaPrimitiveTypeSchema,
          z.array(JsonSchemaPrimitiveTypeSchema).min(1),
        ])
        .optional(),
      description: z.string().max(500).optional(),
      enum: z.array(z.union([z.string(), z.number(), z.boolean()])).min(1).optional(),
      properties: z.record(JsonSchemaNodeSchema).optional(),
      required: z.array(z.string().min(1)).optional(),
      additionalProperties: z.boolean().optional(),
      items: JsonSchemaNodeSchema.optional(),
      default: z.unknown().optional(),
    })
    .strict(),
);

export const ToolNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,63}$/, 'Tool name must be 2-64 lowercase snake_case characters');

export interface SchemaFieldEvidence {
  fieldPath: string;
  sourceType?: string;
  certainty: EvidenceCertainty;
  rationale: string;
  evidenceRefs: EvidenceReference[];
}

export interface SuggestedJsonSchema {
  schema: JsonSchemaNode;
  fieldEvidence: SchemaFieldEvidence[];
  depth: number;
  confidence: number;
  certainty: EvidenceCertainty;
  warnings: string[];
  assumptions: string[];
  evidenceRefs: EvidenceReference[];
}

export const AIEnrichedDescriptionSchema = z
  .object({
    toolName: ToolNameSchema,
    shortDescription: z.string().min(10).max(160),
    detailedDescription: z.string().min(20).max(2000),
    businessPurpose: z.string().min(5).max(500),
    whenToUse: z.string().min(5).max(500),
    sideEffects: z.array(z.string()),
    authRequirements: z.string().min(1),
    warnings: z.array(z.string()),
    usageConstraints: z.array(z.string()),
    confidence: z.number().min(0).max(100),
    certainty: z.enum(['verified', 'inferred', 'unknown']),
    assumptions: z.array(z.string()),
  })
  .strict();

export type AIEnrichedDescription = z.infer<typeof AIEnrichedDescriptionSchema>;

export interface GeneratedToolDescription extends AIEnrichedDescription {
  functionId: string;
  candidateId: string;
  provider: AIProviderName;
  model: string;
  evidenceRefs: EvidenceReference[];
  preservedPhase2Assessment: ImmutablePhase2Assessment;
  cached: boolean;
}

export interface GeneratedToolSpec {
  description: GeneratedToolDescription;
  inputSchema: SuggestedJsonSchema;
  outputSchema: SuggestedJsonSchema;
}
