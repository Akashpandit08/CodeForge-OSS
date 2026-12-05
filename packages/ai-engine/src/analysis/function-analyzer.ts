import { normalizePath } from '@codeforge/shared';
import type { AIProviderName } from '../types.js';
import type { AnalysisCache } from '../cache/analysis-cache.js';
import { computeCacheKey, hashSourceContent } from '../cache/analysis-cache.js';
import type { FunctionCodeContext } from '../context/code-context.js';
import { AIProviderError, type AIProvider } from '../providers/provider.interface.js';
import { frameUntrustedPrompt } from '../security/prompt-sanitizer.js';
import {
  assertProviderUploadAllowed,
  type ResolvedSecurityPolicyConfig,
} from '../security/security-policy.js';
import {
  ANALYSIS_PROMPT_VERSION,
  SemanticFunctionOutputSchema,
  type EvidenceReference,
  type SemanticFunctionAnalysis,
  type SemanticFunctionOutput,
} from './semantic-types.js';

const DEFAULT_MAX_RESPONSE_CHARS = 24_000;

const SEMANTIC_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'purpose',
    'problemSolved',
    'parameterMeanings',
    'returnMeaning',
    'internalOperations',
    'dependenciesAndCalls',
    'authRequirements',
    'databaseInteractions',
    'externalApiInteractions',
    'sideEffects',
    'errorHandling',
    'businessOperations',
    'assumptions',
    'unknowns',
    'evidenceRefs',
    'confidence',
    'warnings',
  ],
  properties: {
    purpose: { type: 'string' },
    problemSolved: { type: 'string' },
    parameterMeanings: { type: 'array' },
    returnMeaning: { type: 'object' },
    internalOperations: { type: 'array', items: { type: 'string' } },
    dependenciesAndCalls: { type: 'array', items: { type: 'string' } },
    authRequirements: { type: 'object' },
    databaseInteractions: { type: 'object' },
    externalApiInteractions: { type: 'object' },
    sideEffects: { type: 'array', items: { type: 'string' } },
    errorHandling: { type: 'object' },
    businessOperations: { type: 'array' },
    assumptions: { type: 'array', items: { type: 'string' } },
    unknowns: { type: 'array', items: { type: 'string' } },
    evidenceRefs: { type: 'array' },
    confidence: { type: 'number' },
    warnings: { type: 'array', items: { type: 'string' } },
  },
};

function validateEvidenceRefs(
  refs: EvidenceReference[],
  context: FunctionCodeContext,
): void {
  const expectedFile = normalizePath(context.verifiedMetadata.filePath);
  const maxLine = Math.max(context.verifiedMetadata.endLine, 1);

  for (const ref of refs) {
    const refFile = normalizePath(ref.filePath);
    if (refFile !== expectedFile) {
      throw new AIProviderError({
        message: `AI output referenced unknown file "${ref.filePath}" (expected "${expectedFile}")`,
        provider: 'mock',
        errorCode: 'INVALID_RESPONSE',
        retryable: false,
      });
    }
    if (ref.startLine < 1 || ref.startLine > maxLine) {
      throw new AIProviderError({
        message: `AI output referenced out-of-range line ${ref.startLine} in "${expectedFile}" (max ${maxLine})`,
        provider: 'mock',
        errorCode: 'INVALID_RESPONSE',
        retryable: false,
      });
    }
  }
}

export function validateAndGroundSemanticOutput(
  rawText: string,
  parsedJson: unknown,
  context: FunctionCodeContext,
  providerName: AIProviderName,
  maxResponseChars = DEFAULT_MAX_RESPONSE_CHARS,
): { validated: SemanticFunctionOutput; validationWarnings: string[] } {
  if (rawText.length > maxResponseChars) {
    throw new AIProviderError({
      message: `AI response exceeded maximum allowed length (${rawText.length} > ${maxResponseChars})`,
      provider: providerName,
      errorCode: 'INVALID_RESPONSE',
      retryable: false,
    });
  }

  const parsed = SemanticFunctionOutputSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new AIProviderError({
      message: `AI output failed strict Zod validation: ${parsed.error.issues[0]?.message ?? 'invalid schema'}`,
      provider: providerName,
      errorCode: 'INVALID_RESPONSE',
      retryable: false,
      cause: parsed.error,
    });
  }

  const output = structuredClone(parsed.data);
  const validationWarnings: string[] = [];

  // Ground evidence references against known file & line bounds
  try {
    validateEvidenceRefs(output.evidenceRefs, context);
    for (const op of output.businessOperations) {
      validateEvidenceRefs(op.evidenceRefs, context);
    }
  } catch (err) {
    if (err instanceof AIProviderError) {
      throw new AIProviderError({
        message: err.message,
        provider: providerName,
        errorCode: 'INVALID_RESPONSE',
        retryable: false,
        cause: err,
      });
    }
    throw err;
  }

  // Ground parameter meanings against actual Phase 1 parameters
  const knownParamNames = new Set(context.verifiedMetadata.parameters.map((p) => p.name));
  for (const pm of output.parameterMeanings) {
    if (!knownParamNames.has(pm.name)) {
      throw new AIProviderError({
        message: `AI output referenced non-existent parameter "${pm.name}"`,
        provider: providerName,
        errorCode: 'INVALID_RESPONSE',
        retryable: false,
      });
    }
  }

  // Never allow unverified business operation claims to masquerade as "verified"
  for (const op of output.businessOperations) {
    if (op.certainty === 'verified' && op.evidenceRefs.length === 0) {
      op.certainty = 'inferred';
      validationWarnings.push(
        `Downgraded business operation "${op.category}" from verified to inferred due to missing evidenceRefs`,
      );
    }
  }

  // Adjust confidence conservatively when source snippet is missing or injection/unknowns exist
  if (!context.sourceEvidence.snippetAvailable && output.confidence > 60) {
    output.confidence = 60;
    validationWarnings.push('Confidence capped at 60 because source snippet was unavailable');
  }
  if (context.sourceEvidence.injectionWarnings.length > 0 && output.confidence > 75) {
    output.confidence = 75;
    validationWarnings.push(
      'Confidence capped at 75 due to suspicious prompt-injection patterns in source comments',
    );
  }

  return { validated: output, validationWarnings };
}

export interface AnalyzeFunctionOptions {
  provider: AIProvider;
  securityPolicy: ResolvedSecurityPolicyConfig;
  cache?: AnalysisCache<SemanticFunctionAnalysis>;
  maxResponseChars?: number;
  signal?: AbortSignal;
}

export async function analyzeFunctionContext(
  context: FunctionCodeContext,
  options: AnalyzeFunctionOptions,
): Promise<SemanticFunctionAnalysis> {
  assertProviderUploadAllowed(options.provider.name, options.securityPolicy);

  const sourceHash = hashSourceContent(
    JSON.stringify({
      snippet: context.sourceEvidence.snippet,
      metadata: context.verifiedMetadata,
      inferred: context.inferredContext,
    }),
  );
  const cacheKey = computeCacheKey({
    sourceHash,
    contextVersion: context.contextVersion,
    provider: options.provider.name,
    model: options.provider.model,
    analysisConfig: { promptVersion: ANALYSIS_PROMPT_VERSION },
  });

  if (options.cache) {
    const hit = options.cache.get(cacheKey);
    if (hit) {
      return {
        ...hit,
        preservedPhase2Assessment: structuredClone(context.phase2Assessment),
        cached: true,
      };
    }
  }

  const systemInstructions = [
    'You are a static code semantic analyzer for CodeForge.',
    'Analyze ONLY the provided metadata, relationships, and source snippet.',
    'Distinguish verified facts (directly observed in code/metadata), inferred meanings, and unknowns.',
    'Never invent parameters, APIs, database calls, or file/line references.',
    'Every business operation must cite evidenceRefs or be marked "inferred".',
  ].join('\n');

  const metadataSummary = JSON.stringify(
    {
      verifiedMetadata: context.verifiedMetadata,
      inferredContext: context.inferredContext,
      phase2Assessment: {
        authRequired: context.phase2Assessment.authRequired,
        hasSideEffects: context.phase2Assessment.hasSideEffects,
      },
    },
    null,
    2,
  );

  const framed = frameUntrustedPrompt(systemInstructions, [
    { label: 'verified_metadata_and_relationships', content: metadataSummary },
    {
      label: `${context.verifiedMetadata.filePath}:${context.verifiedMetadata.startLine}-${context.verifiedMetadata.endLine}`,
      content: context.sourceEvidence.snippet || '// [Source snippet unavailable]',
    },
  ]);

  const response = await options.provider.completeStructured({
    systemPrompt: framed.systemPrompt,
    userPrompt: framed.userPrompt,
    jsonSchemaName: 'semantic_function_analysis',
    jsonSchema: SEMANTIC_JSON_SCHEMA,
    temperature: 0,
    signal: options.signal,
  });

  const { validated, validationWarnings } = validateAndGroundSemanticOutput(
    response.rawText,
    response.parsedJson,
    context,
    options.provider.name,
    options.maxResponseChars,
  );

  const result: SemanticFunctionAnalysis = {
    functionId: context.verifiedMetadata.functionId,
    candidateId: context.verifiedMetadata.candidateId,
    functionName: context.verifiedMetadata.name,
    filePath: context.verifiedMetadata.filePath,
    language: context.verifiedMetadata.language,
    provider: options.provider.name,
    model: options.provider.model,
    analysis: validated,
    preservedPhase2Assessment: structuredClone(context.phase2Assessment),
    validationWarnings,
    cached: false,
  };

  if (options.cache) {
    options.cache.set(cacheKey, result);
  }

  return result;
}
