import { z } from 'zod';
import { SupportedLanguageSchema } from '@codeforge/shared';

export const MANIFEST_SCHEMA_VERSION = '1.0' as const;

export const FrameworkIdSchema = z.enum([
  'nestjs',
  'express',
  'fastify',
  'fastapi',
  'flask',
  'django',
]);

export const HttpMethodSchema = z.enum([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'HEAD',
  'ALL',
]);

export const ParameterInfoSchema = z.object({
  name: z.string().min(1),
  type: z.string().optional(),
  optional: z.boolean(),
  defaultValue: z.string().optional(),
});

export const McpCandidateHintSchema = z.object({
  isCandidate: z.boolean(),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
  suggestedToolName: z.string().min(1),
});

export const FunctionInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  language: SupportedLanguageSchema,
  filePath: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  parameters: z.array(ParameterInfoSchema),
  returnType: z.string().optional(),
  isExported: z.boolean(),
  isAsync: z.boolean(),
  decorators: z.array(z.string()),
  documentation: z.string().optional(),
  className: z.string().optional(),
  mcpCandidate: McpCandidateHintSchema.optional(),
});

export const PropertyInfoSchema = z.object({
  name: z.string().min(1),
  type: z.string().optional(),
  visibility: z.enum(['public', 'private', 'protected']).optional(),
  isStatic: z.boolean().optional(),
  isReadonly: z.boolean().optional(),
});

export const ClassInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  language: SupportedLanguageSchema,
  filePath: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  properties: z.array(PropertyInfoSchema),
  methods: z.array(FunctionInfoSchema),
  extends: z.array(z.string()),
  implements: z.array(z.string()),
  decorators: z.array(z.string()),
  isExported: z.boolean(),
  documentation: z.string().optional(),
});

export const EndpointInfoSchema = z.object({
  id: z.string().min(1),
  method: HttpMethodSchema,
  path: z.string().min(1),
  framework: FrameworkIdSchema.optional(),
  controllerName: z.string().optional(),
  handlerName: z.string().min(1),
  filePath: z.string().min(1),
  line: z.number().int().positive(),
  parameters: z.array(z.string()),
  language: SupportedLanguageSchema,
});

export const ImportInfoSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  packageName: z.string().optional(),
  symbols: z.array(z.string()),
  isRelative: z.boolean(),
  isTypeOnly: z.boolean(),
  filePath: z.string().min(1),
  line: z.number().int().positive(),
  language: SupportedLanguageSchema,
});

export const ScannedFileInfoSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  language: SupportedLanguageSchema,
  sizeBytes: z.number().int().nonnegative(),
  linesOfCode: z.number().int().nonnegative(),
  parseStatus: z.enum(['success', 'error', 'skipped']),
  parseError: z.string().optional(),
});

export const DetectedFrameworkSchema = z.object({
  id: FrameworkIdSchema,
  name: z.string().min(1),
  language: SupportedLanguageSchema,
  confidence: z.number().min(0).max(1),
  evidence: z.array(z.string()),
});

export const McpCandidateEntrySchema = z.object({
  id: z.string().min(1),
  functionId: z.string().min(1),
  name: z.string().min(1),
  suggestedToolName: z.string().min(1),
  filePath: z.string().min(1),
  language: SupportedLanguageSchema,
  confidence: z.number().min(0).max(1),
  reason: z.string(),
  parameters: z.array(ParameterInfoSchema),
  returnType: z.string().optional(),
  documentation: z.string().optional(),
});

export const RiskLevelSchema = z.enum(['low', 'medium', 'high', 'critical']);

export const FunctionRelationshipSchema = z.object({
  id: z.string().min(1),
  callerId: z.string().min(1),
  callerName: z.string().min(1),
  calleeId: z.string().min(1),
  calleeName: z.string().min(1),
  callType: z.enum(['direct', 'method', 'cross_file', 'recursive']),
  filePath: z.string().min(1),
  line: z.number().int().positive(),
});

export const DependencyAnalysisSchema = z.object({
  internalModules: z.array(
    z.object({
      filePath: z.string().min(1),
      importsFrom: z.array(z.string()),
      importedBy: z.array(z.string()),
    }),
  ),
  externalPackages: z.array(
    z.object({
      name: z.string().min(1),
      language: SupportedLanguageSchema,
      importCount: z.number().int().nonnegative(),
      files: z.array(z.string()),
    }),
  ),
  circularDependencies: z.array(
    z.object({
      cycle: z.array(z.string()),
    }),
  ),
});

export const ApiRelationshipMappingSchema = z.object({
  id: z.string().min(1),
  endpointId: z.string().min(1),
  method: HttpMethodSchema,
  path: z.string().min(1),
  controllerName: z.string().optional(),
  handlerFunctionId: z.string().optional(),
  handlerName: z.string().min(1),
  serviceFunctionIds: z.array(z.string()),
  databaseInteractions: z.array(z.string()),
  authRequired: z.boolean(),
});

export const DatabaseInteractionSchema = z.object({
  id: z.string().min(1),
  functionId: z.string().optional(),
  functionName: z.string().optional(),
  filePath: z.string().min(1),
  line: z.number().int().positive(),
  pattern: z.string().min(1),
  detail: z.string(),
  operationType: z.enum(['read', 'write', 'unknown']),
});

export const BusinessLogicPatternSchema = z.object({
  id: z.string().min(1),
  functionId: z.string().optional(),
  functionName: z.string().optional(),
  filePath: z.string().min(1),
  line: z.number().int().positive(),
  pattern: z.string().min(1),
  detail: z.string(),
});

export const ToolCandidateAnalysisSchema = z.object({
  candidateId: z.string().min(1),
  functionId: z.string().min(1),
  suggestedToolName: z.string().min(1),
  description: z.string(),
  filePath: z.string().min(1),
  language: SupportedLanguageSchema,
  inputSchemaEvidence: z.object({
    parameters: z.array(ParameterInfoSchema),
    allTyped: z.boolean(),
    requiredCount: z.number().int().nonnegative(),
    optionalCount: z.number().int().nonnegative(),
  }),
  relationships: z.object({
    calls: z.array(z.string()),
    calledBy: z.array(z.string()),
    endpointIds: z.array(z.string()),
    databaseInteractions: z.array(z.string()),
  }),
  score: z.number().min(0).max(100),
  confidence: z.number().min(0).max(1),
  riskLevel: RiskLevelSchema,
  isSuitable: z.boolean(),
  authRequired: z.boolean(),
  hasSideEffects: z.boolean(),
  selectionReasons: z.array(z.string()),
  warnings: z.array(z.string()),
  rejectionReasons: z.array(z.string()),
});

export const UnsafeFunctionReportSchema = z.object({
  id: z.string().min(1),
  functionId: z.string().optional(),
  functionName: z.string().min(1),
  filePath: z.string().min(1),
  line: z.number().int().positive(),
  riskLevel: z.enum(['high', 'critical']),
  reasons: z.array(z.string()),
});

export const CodeIntelligenceSchema = z.object({
  version: z.literal('2.0'),
  functionRelationships: z.array(FunctionRelationshipSchema),
  dependencies: DependencyAnalysisSchema,
  apiMappings: z.array(ApiRelationshipMappingSchema),
  databaseInteractions: z.array(DatabaseInteractionSchema),
  businessLogicPatterns: z.array(BusinessLogicPatternSchema),
  toolCandidates: z.array(ToolCandidateAnalysisSchema),
  unsafeFunctions: z.array(UnsafeFunctionReportSchema),
  summary: z.object({
    totalRelationships: z.number().int().nonnegative(),
    internalModuleCount: z.number().int().nonnegative(),
    externalPackageCount: z.number().int().nonnegative(),
    circularDependencyCount: z.number().int().nonnegative(),
    apiMappingsCount: z.number().int().nonnegative(),
    databaseInteractionCount: z.number().int().nonnegative(),
    businessLogicPatternCount: z.number().int().nonnegative(),
    suitableCandidatesCount: z.number().int().nonnegative(),
    unsafeFunctionsCount: z.number().int().nonnegative(),
  }),
});

export const AIAnalysisToolSpecSchema = z.object({
  functionId: z.string().min(1),
  candidateId: z.string().min(1),
  toolName: z.string().min(1),
  shortDescription: z.string().min(1),
  detailedDescription: z.string().min(1),
  businessPurpose: z.string().min(1),
  whenToUse: z.string().min(1),
  sideEffects: z.array(z.string()),
  authRequirements: z.string().min(1),
  warnings: z.array(z.string()),
  usageConstraints: z.array(z.string()),
  confidence: z.number().min(0).max(100),
  certainty: z.enum(['verified', 'inferred', 'unknown']),
  assumptions: z.array(z.string()),
  evidenceRefs: z.array(
    z.object({
      filePath: z.string().min(1),
      startLine: z.number().int().positive(),
      endLine: z.number().int().positive().optional(),
      note: z.string().min(1),
    }),
  ),
  inputSchema: z.unknown(),
  outputSchema: z.unknown(),
  preservedRiskLevel: RiskLevelSchema,
  preservedSuitable: z.boolean(),
});

export const AIAnalysisManifestSchema = z.object({
  version: z.literal('3.0'),
  provider: z.enum([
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
  ]),
  model: z.string().min(1),
  generatedAt: z.string().datetime(),
  tools: z.array(AIAnalysisToolSpecSchema),
  businessCapabilities: z.array(
    z.object({
      category: z.string().min(1),
      functionIds: z.array(z.string()),
      verifiedCount: z.number().int().nonnegative(),
      inferredCount: z.number().int().nonnegative(),
    }),
  ),
  failures: z.array(
    z.object({
      functionId: z.string().min(1),
      error: z.string(),
    }),
  ),
  stats: z.object({
    analyzedCount: z.number().int().nonnegative(),
    cachedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
  }),
});

export type AIAnalysisManifest = z.infer<typeof AIAnalysisManifestSchema>;

export const ProjectManifestSchema = z.object({
  schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
  project: z.object({
    name: z.string().min(1),
    root: z.string().min(1),
    languages: z.array(SupportedLanguageSchema),
    frameworks: z.array(DetectedFrameworkSchema),
  }),
  statistics: z.object({
    filesScanned: z.number().int().nonnegative(),
    filesFailed: z.number().int().nonnegative(),
    linesOfCode: z.number().int().nonnegative(),
    functionsFound: z.number().int().nonnegative(),
    classesFound: z.number().int().nonnegative(),
    endpointsFound: z.number().int().nonnegative(),
    importsFound: z.number().int().nonnegative(),
    mcpCandidatesFound: z.number().int().nonnegative(),
  }),
  files: z.array(ScannedFileInfoSchema),
  functions: z.array(FunctionInfoSchema),
  classes: z.array(ClassInfoSchema),
  endpoints: z.array(EndpointInfoSchema),
  imports: z.array(ImportInfoSchema),
  mcpCandidates: z.array(McpCandidateEntrySchema),
  intelligence: CodeIntelligenceSchema.optional(),
  aiAnalysis: AIAnalysisManifestSchema.optional(),
  scanMetadata: z.object({
    startedAt: z.string().datetime(),
    completedAt: z.string().datetime(),
    durationMs: z.number().nonnegative(),
    codeforgeVersion: z.string().min(1),
  }),
});

export type McpCandidateEntry = z.infer<typeof McpCandidateEntrySchema>;
export type ProjectManifest = z.infer<typeof ProjectManifestSchema>;
