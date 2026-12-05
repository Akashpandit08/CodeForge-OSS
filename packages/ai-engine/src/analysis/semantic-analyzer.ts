import { z } from 'zod';
import type { ProjectManifest } from '@codeforge/manifest';
import type { AnalysisCache } from '../cache/analysis-cache.js';
import { ContextBuilderOptionsSchema, type ContextBuilderOptions } from '../context/code-context.js';
import { buildCodeContexts } from '../context/context-builder.js';
import { AIProviderError, type AIProvider } from '../providers/provider.interface.js';
import { assertProviderUploadAllowed } from '../security/security-policy.js';
import { aggregateBusinessLogic } from './business-logic-analyzer.js';
import { analyzeFunctionContext } from './function-analyzer.js';
import {
  ANALYSIS_PROMPT_VERSION,
  type SemanticAnalysisFailure,
  type SemanticAnalysisReport,
  type SemanticFunctionAnalysis,
} from './semantic-types.js';

export const SemanticAnalyzerOptionsSchema = z.object({
  concurrency: z.number().int().positive().max(10).default(3),
  maxResponseChars: z.number().int().positive().max(100_000).default(24_000),
});

export interface AnalyzeSemanticsInput {
  manifest: ProjectManifest;
  sourceFiles?: Map<string, string>;
  provider: AIProvider;
  cache?: AnalysisCache<SemanticFunctionAnalysis>;
  contextOptions?: ContextBuilderOptions;
  concurrency?: number;
  maxResponseChars?: number;
  signal?: AbortSignal;
}

export async function analyzeSemantics(
  input: AnalyzeSemanticsInput,
): Promise<SemanticAnalysisReport> {
  const resolvedContextOpts = ContextBuilderOptionsSchema.parse(input.contextOptions ?? {});
  const resolvedAnalyzerOpts = SemanticAnalyzerOptionsSchema.parse({
    concurrency: input.concurrency,
    maxResponseChars: input.maxResponseChars,
  });

  // Enforce network-upload consent upfront before processing any candidate
  assertProviderUploadAllowed(input.provider.name, resolvedContextOpts.securityPolicy);

  const built = buildCodeContexts({
    manifest: input.manifest,
    sourceFiles: input.sourceFiles,
    options: resolvedContextOpts,
  });

  const analyses: SemanticFunctionAnalysis[] = [];
  const failures: SemanticAnalysisFailure[] = [];

  let cursor = 0;
  const workerCount = Math.min(resolvedAnalyzerOpts.concurrency, Math.max(1, built.contexts.length));

  const runWorker = async (): Promise<void> => {
    while (cursor < built.contexts.length) {
      if (input.signal?.aborted) {
        return;
      }
      const idx = cursor;
      cursor += 1;
      const ctx = built.contexts[idx]!;

      try {
        const result = await analyzeFunctionContext(ctx, {
          provider: input.provider,
          securityPolicy: resolvedContextOpts.securityPolicy,
          cache: input.cache,
          maxResponseChars: resolvedAnalyzerOpts.maxResponseChars,
          signal: input.signal,
        });
        analyses.push(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = err instanceof AIProviderError ? err.errorCode : 'ANALYSIS_ERROR';
        failures.push({
          functionId: ctx.verifiedMetadata.functionId,
          candidateId: ctx.verifiedMetadata.candidateId,
          error: message,
          code,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  analyses.sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.functionName.localeCompare(b.functionName),
  );
  failures.sort((a, b) => a.functionId.localeCompare(b.functionId));

  const cachedCount = analyses.filter((a) => a.cached).length;
  const businessCapabilities = aggregateBusinessLogic(analyses);

  return {
    promptVersion: ANALYSIS_PROMPT_VERSION,
    provider: input.provider.name,
    model: input.provider.model,
    analyses,
    businessCapabilities,
    failures,
    skipped: built.skipped,
    stats: {
      analyzedCount: analyses.length,
      cachedCount,
      failedCount: failures.length,
      skippedCount: built.skipped.length,
    },
  };
}
