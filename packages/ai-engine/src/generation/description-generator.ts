import type { AnalysisCache } from '../cache/analysis-cache.js';
import { computeCacheKey, hashSourceContent } from '../cache/analysis-cache.js';
import type { FunctionCodeContext } from '../context/code-context.js';
import type { SemanticFunctionAnalysis } from '../analysis/semantic-types.js';
import { AIProviderError, type AIProvider } from '../providers/provider.interface.js';
import { frameUntrustedPrompt } from '../security/prompt-sanitizer.js';
import {
  SecurityPolicyConfigSchema,
  assertProviderUploadAllowed,
  type SecurityPolicyConfig,
} from '../security/security-policy.js';
import {
  AIEnrichedDescriptionSchema,
  GENERATION_VERSION,
  type GeneratedToolDescription,
  type GeneratedToolSpec,
} from './generation-types.js';
import { suggestSchemasForFunction, type SchemaSuggestionOptions } from './schema-suggester.js';

const DESCRIPTION_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'toolName',
    'shortDescription',
    'detailedDescription',
    'businessPurpose',
    'whenToUse',
    'sideEffects',
    'authRequirements',
    'warnings',
    'usageConstraints',
    'confidence',
    'certainty',
    'assumptions',
  ],
  properties: {
    toolName: { type: 'string' },
    shortDescription: { type: 'string' },
    detailedDescription: { type: 'string' },
    businessPurpose: { type: 'string' },
    whenToUse: { type: 'string' },
    sideEffects: { type: 'array', items: { type: 'string' } },
    authRequirements: { type: 'string' },
    warnings: { type: 'array', items: { type: 'string' } },
    usageConstraints: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'number' },
    certainty: { type: 'string', enum: ['verified', 'inferred', 'unknown'] },
    assumptions: { type: 'array', items: { type: 'string' } },
  },
};

export interface GenerateDescriptionOptions {
  provider: AIProvider;
  securityPolicy?: SecurityPolicyConfig;
  cache?: AnalysisCache<GeneratedToolDescription>;
  includeRejectedDiagnostic?: boolean;
  signal?: AbortSignal;
}

export async function generateToolDescription(
  context: FunctionCodeContext,
  semanticAnalysis: SemanticFunctionAnalysis,
  options: GenerateDescriptionOptions,
): Promise<GeneratedToolDescription> {
  const policy = SecurityPolicyConfigSchema.parse(options.securityPolicy ?? {});
  assertProviderUploadAllowed(options.provider.name, policy);

  const { verifiedMetadata, phase2Assessment } = context;

  if (phase2Assessment.riskLevel === 'critical' && !options.includeRejectedDiagnostic) {
    throw new AIProviderError({
      message: `Refusing tool description generation for critical-risk function "${verifiedMetadata.name}"`,
      provider: options.provider.name,
      errorCode: 'INVALID_REQUEST',
      retryable: false,
    });
  }

  if (!phase2Assessment.isSuitable && !options.includeRejectedDiagnostic) {
    throw new AIProviderError({
      message: `Refusing tool description generation for rejected candidate "${verifiedMetadata.name}"`,
      provider: options.provider.name,
      errorCode: 'INVALID_REQUEST',
      retryable: false,
    });
  }

  const sourceHash = hashSourceContent(
    JSON.stringify({
      metadata: verifiedMetadata,
      semantic: semanticAnalysis.analysis,
    }),
  );

  const cacheKey = computeCacheKey({
    sourceHash,
    contextVersion: GENERATION_VERSION,
    provider: options.provider.name,
    model: options.provider.model,
    analysisConfig: { type: 'tool_description' },
  });

  if (options.cache) {
    const cached = options.cache.get(cacheKey);
    if (cached) {
      return {
        ...cached,
        preservedPhase2Assessment: structuredClone(phase2Assessment),
        cached: true,
      };
    }
  }

  const systemInstructions = [
    'You are generating structured AI tool documentation for CodeForge.',
    'Ground every statement in the provided semantic analysis and verified metadata.',
    'Keep toolName in lowercase snake_case, shortDescription concise (10-160 chars), and avoid inventing capabilities.',
    'Explicitly note side effects, auth requirements, and usage constraints.',
  ].join('\n');

  const payload = JSON.stringify(
    {
      suggestedToolName: verifiedMetadata.suggestedToolName,
      parameters: verifiedMetadata.parameters,
      returnType: verifiedMetadata.returnType,
      semanticAnalysis: semanticAnalysis.analysis,
      phase2Assessment: {
        authRequired: phase2Assessment.authRequired,
        hasSideEffects: phase2Assessment.hasSideEffects,
        riskLevel: phase2Assessment.riskLevel,
      },
    },
    null,
    2,
  );

  const framed = frameUntrustedPrompt(systemInstructions, [
    { label: `${verifiedMetadata.filePath}:${verifiedMetadata.startLine}`, content: payload },
  ]);

  const response = await options.provider.completeStructured({
    systemPrompt: framed.systemPrompt,
    userPrompt: framed.userPrompt,
    jsonSchemaName: 'tool_description_generation',
    jsonSchema: DESCRIPTION_JSON_SCHEMA,
    temperature: 0,
    signal: options.signal,
  });

  const parsed = AIEnrichedDescriptionSchema.safeParse(response.parsedJson);
  if (!parsed.success) {
    throw new AIProviderError({
      message: `Generated tool description failed validation: ${parsed.error.issues[0]?.message ?? 'invalid format'}`,
      provider: options.provider.name,
      errorCode: 'INVALID_RESPONSE',
      retryable: false,
      cause: parsed.error,
    });
  }

  const result: GeneratedToolDescription = {
    ...parsed.data,
    functionId: verifiedMetadata.functionId,
    candidateId: verifiedMetadata.candidateId,
    provider: options.provider.name,
    model: options.provider.model,
    evidenceRefs: [...semanticAnalysis.analysis.evidenceRefs],
    preservedPhase2Assessment: structuredClone(phase2Assessment),
    cached: false,
  };

  if (options.cache) {
    options.cache.set(cacheKey, result);
  }

  return result;
}

export async function generateToolSpecsBatch(
  items: Array<{ context: FunctionCodeContext; semanticAnalysis: SemanticFunctionAnalysis }>,
  options: GenerateDescriptionOptions & SchemaSuggestionOptions,
): Promise<{
  specs: GeneratedToolSpec[];
  failures: Array<{ functionId: string; error: string }>;
}> {
  const policy = SecurityPolicyConfigSchema.parse(options.securityPolicy ?? {});
  assertProviderUploadAllowed(options.provider.name, policy);

  const seenToolNames = new Set<string>();
  const specs: GeneratedToolSpec[] = [];
  const failures: Array<{ functionId: string; error: string }> = [];

  for (const item of items) {
    try {
      const description = await generateToolDescription(item.context, item.semanticAnalysis, options);
      if (seenToolNames.has(description.toolName)) {
        throw new AIProviderError({
          message: `Duplicate tool name detected: "${description.toolName}"`,
          provider: options.provider.name,
          errorCode: 'INVALID_RESPONSE',
          retryable: false,
        });
      }
      seenToolNames.add(description.toolName);

      const { inputSchema, outputSchema } = suggestSchemasForFunction(
        item.context,
        item.semanticAnalysis,
        {
          maxSchemaDepth: options.maxSchemaDepth,
          includeRejectedDiagnostic: options.includeRejectedDiagnostic,
        },
      );

      specs.push({ description, inputSchema, outputSchema });
    } catch (err) {
      failures.push({
        functionId: item.context.verifiedMetadata.functionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { specs, failures };
}
