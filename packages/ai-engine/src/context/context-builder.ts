import { normalizePath, type FunctionInfo } from '@codeforge/shared';
import type { ProjectManifest } from '@codeforge/manifest';
import { sanitizeUntrustedText } from '../security/prompt-sanitizer.js';
import { evaluateCandidatePolicy } from '../security/security-policy.js';
import {
  CONTEXT_VERSION,
  ContextBuilderOptionsSchema,
  type ContextBuildResult,
  type ContextBuilderOptions,
  type FunctionCodeContext,
  type SkippedContextCandidate,
} from './code-context.js';

export interface BuildCodeContextsInput {
  manifest: ProjectManifest;
  sourceFiles?: Map<string, string>;
  options?: ContextBuilderOptions;
}

function extractLineSnippet(
  content: string | undefined,
  startLine: number,
  endLine: number,
): string | null {
  if (!content) return null;
  const lines = content.split(/\r?\n/);
  const startIdx = Math.max(0, startLine - 1);
  const endIdx = Math.min(lines.length, endLine);
  if (startIdx >= endIdx) return null;
  return lines.slice(startIdx, endIdx).join('\n');
}

function collectBoundedRelationships(
  rootFunctionId: string,
  maxDepth: number,
  outgoing: Map<string, Array<{ id: string; name: string }>>,
  incoming: Map<string, Array<{ id: string; name: string }>>,
): { calls: string[]; calledBy: string[] } {
  if (maxDepth <= 0) {
    return { calls: [], calledBy: [] };
  }

  const traverse = (
    startId: string,
    adj: Map<string, Array<{ id: string; name: string }>>,
  ): string[] => {
    const visited = new Set<string>([startId]);
    const names = new Set<string>();
    const queue: Array<{ id: string; depth: number }> = [{ id: startId, depth: 0 }];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.depth >= maxDepth) continue;
      for (const edge of adj.get(current.id) ?? []) {
        names.add(edge.name);
        if (!visited.has(edge.id)) {
          visited.add(edge.id);
          queue.push({ id: edge.id, depth: current.depth + 1 });
        }
      }
    }
    return [...names].sort();
  };

  return {
    calls: traverse(rootFunctionId, outgoing),
    calledBy: traverse(rootFunctionId, incoming),
  };
}

export function buildCodeContexts(input: BuildCodeContextsInput): ContextBuildResult {
  const resolved = ContextBuilderOptionsSchema.parse(input.options ?? {});
  const { manifest, sourceFiles } = input;
  const intelligence = manifest.intelligence;

  if (!intelligence) {
    return {
      contexts: [],
      skipped: [],
      totalContextChars: 0,
      warnings: ['Manifest does not contain Phase 2 intelligence data.'],
    };
  }

  const fnById = new Map<string, FunctionInfo>(manifest.functions.map((f) => [f.id, f]));
  const outgoing = new Map<string, Array<{ id: string; name: string }>>();
  const incoming = new Map<string, Array<{ id: string; name: string }>>();

  for (const rel of intelligence.functionRelationships) {
    const outList = outgoing.get(rel.callerId) ?? [];
    outList.push({ id: rel.calleeId, name: rel.calleeName });
    outgoing.set(rel.callerId, outList);

    const inList = incoming.get(rel.calleeId) ?? [];
    inList.push({ id: rel.callerId, name: rel.callerName });
    incoming.set(rel.calleeId, inList);
  }

  const normalizedSourceMap = new Map<string, string>();
  if (sourceFiles) {
    for (const [k, v] of sourceFiles.entries()) {
      normalizedSourceMap.set(normalizePath(k), v);
    }
  }

  const externalDepsByFile = new Map<string, string[]>();
  for (const pkg of intelligence.dependencies.externalPackages) {
    for (const file of pkg.files) {
      const norm = normalizePath(file);
      const list = externalDepsByFile.get(norm) ?? [];
      list.push(pkg.name);
      externalDepsByFile.set(norm, list);
    }
  }

  const effectiveMaxCandidates = Math.min(
    resolved.maxCandidates,
    resolved.securityPolicy.maxCandidates,
  );
  const effectiveMaxTotalChars = Math.min(
    resolved.maxTotalContextChars,
    resolved.securityPolicy.maxTotalContextChars,
  );

  const contexts: FunctionCodeContext[] = [];
  const skipped: SkippedContextCandidate[] = [];
  const warnings: string[] = [];
  let totalContextChars = 0;

  for (const candidate of intelligence.toolCandidates) {
    if (contexts.length >= effectiveMaxCandidates) {
      skipped.push({
        candidateId: candidate.candidateId,
        functionId: candidate.functionId,
        reason: `Reached maxCandidates limit (${effectiveMaxCandidates})`,
      });
      continue;
    }

    const policyDecision = evaluateCandidatePolicy(candidate, resolved.securityPolicy);
    if (!policyDecision.allowed) {
      skipped.push({
        candidateId: candidate.candidateId,
        functionId: candidate.functionId,
        reason: policyDecision.reason ?? 'Excluded by security policy',
      });
      continue;
    }

    const fn = fnById.get(candidate.functionId);
    if (!fn) {
      skipped.push({
        candidateId: candidate.candidateId,
        functionId: candidate.functionId,
        reason: 'Function metadata missing from manifest',
      });
      continue;
    }

    const normFilePath = normalizePath(fn.filePath);
    const rawFileContent = normalizedSourceMap.get(normFilePath);
    const rawSnippet = extractLineSnippet(rawFileContent, fn.startLine, fn.endLine);

    const snippetSanitization = sanitizeUntrustedText(rawSnippet ?? '', {
      ...resolved.sanitizer,
      maxSnippetChars: resolved.maxSnippetChars,
    });

    const docSanitization = fn.documentation
      ? sanitizeUntrustedText(fn.documentation, {
          ...resolved.sanitizer,
          maxSnippetChars: 1000,
        })
      : undefined;

    const { calls, calledBy } = collectBoundedRelationships(
      fn.id,
      resolved.maxRelationshipDepth,
      outgoing,
      incoming,
    );

    const endpoints = intelligence.apiMappings
      .filter((m) => m.handlerFunctionId === fn.id)
      .map((m) => ({
        method: m.method,
        path: m.path,
        authRequired: m.authRequired,
      }));

    const databaseInteractions = intelligence.databaseInteractions
      .filter((d) => d.functionId === fn.id)
      .map((d) => ({
        pattern: d.pattern,
        operationType: d.operationType,
      }));

    const externalDependencies = [...new Set(externalDepsByFile.get(normFilePath) ?? [])].sort();

    const contextObj: FunctionCodeContext = {
      contextVersion: CONTEXT_VERSION,
      verifiedMetadata: {
        functionId: fn.id,
        candidateId: candidate.candidateId,
        name: fn.name,
        suggestedToolName: candidate.suggestedToolName,
        className: fn.className,
        language: fn.language,
        filePath: normFilePath,
        startLine: fn.startLine,
        endLine: fn.endLine,
        isExported: fn.isExported,
        isAsync: fn.isAsync,
        parameters: fn.parameters,
        returnType: fn.returnType,
        decorators: fn.decorators,
      },
      phase2Assessment: {
        score: candidate.score,
        confidence: candidate.confidence,
        riskLevel: policyDecision.preservedRiskLevel,
        isSuitable: policyDecision.preservedSuitable,
        authRequired: candidate.authRequired,
        hasSideEffects: candidate.hasSideEffects,
        selectionReasons: [...candidate.selectionReasons],
        warnings: [...candidate.warnings],
        rejectionReasons: [...candidate.rejectionReasons],
      },
      sourceEvidence: {
        snippet: snippetSanitization.sanitizedText,
        snippetAvailable: rawSnippet !== null,
        truncated: snippetSanitization.truncated,
        filePath: normFilePath,
        startLine: fn.startLine,
        endLine: fn.endLine,
        documentation: docSanitization?.sanitizedText,
        redactedCount:
          snippetSanitization.redactedCount + (docSanitization?.redactedCount ?? 0),
        injectionWarnings: [
          ...snippetSanitization.injectionWarnings,
          ...(docSanitization?.injectionWarnings ?? []),
        ],
        sanitizationWarnings: [
          ...snippetSanitization.warnings,
          ...(docSanitization?.warnings ?? []),
        ],
      },
      inferredContext: {
        calls,
        calledBy,
        relationshipDepthUsed: resolved.maxRelationshipDepth,
        endpoints,
        databaseInteractions,
        externalDependencies,
      },
      estimatedChars: 0,
    };

    const estimatedChars = JSON.stringify(contextObj).length;
    contextObj.estimatedChars = estimatedChars;

    if (totalContextChars + estimatedChars > effectiveMaxTotalChars) {
      skipped.push({
        candidateId: candidate.candidateId,
        functionId: candidate.functionId,
        reason: `Exceeds maxTotalContextChars budget (${effectiveMaxTotalChars})`,
      });
      continue;
    }

    if (rawSnippet === null) {
      warnings.push(`Source snippet unavailable for ${normFilePath}:${fn.startLine}-${fn.endLine}`);
    }

    totalContextChars += estimatedChars;
    contexts.push(contextObj);
  }

  return {
    contexts,
    skipped,
    totalContextChars,
    warnings,
  };
}
