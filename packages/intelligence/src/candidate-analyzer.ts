import type { CodeSignalInfo, FunctionInfo, ParsedFileResult } from '@codeforge/shared';
import { createStableId } from '@codeforge/shared';
import type {
  ApiRelationshipMapping,
  DatabaseInteraction,
  DependencyAnalysis,
  FunctionRelationship,
  RiskLevel,
  ToolCandidateAnalysis,
  UnsafeFunctionReport,
} from './types.js';

function buildToolName(fn: FunctionInfo): string {
  const base = fn.className ? `${fn.className}_${fn.name}` : fn.name;
  return base.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

export function analyzeToolCandidates(input: {
  parsedResults: ParsedFileResult[];
  relationships: FunctionRelationship[];
  dependencies: DependencyAnalysis;
  apiMappings: ApiRelationshipMapping[];
  databaseInteractions: DatabaseInteraction[];
}): {
  toolCandidates: ToolCandidateAnalysis[];
  unsafeFunctions: UnsafeFunctionReport[];
} {
  const allFunctions = input.parsedResults.flatMap((r) => r.functions);
  const allSignals = input.parsedResults.flatMap((r) => r.signals ?? []);

  const circularFiles = new Set(
    input.dependencies.circularDependencies.flatMap((c) => c.cycle),
  );

  const callsByCaller = new Map<string, string[]>();
  const calledByCallee = new Map<string, string[]>();
  for (const rel of input.relationships) {
    const out = callsByCaller.get(rel.callerId) ?? [];
    out.push(rel.calleeName);
    callsByCaller.set(rel.callerId, out);

    const inc = calledByCallee.get(rel.calleeId) ?? [];
    inc.push(rel.callerName);
    calledByCallee.set(rel.calleeId, inc);
  }

  const endpointsByFnId = new Map<string, string[]>();
  for (const api of input.apiMappings) {
    if (api.handlerFunctionId) {
      const list = endpointsByFnId.get(api.handlerFunctionId) ?? [];
      list.push(api.endpointId);
      endpointsByFnId.set(api.handlerFunctionId, list);
    }
  }

  const dbByFnId = new Map<string, DatabaseInteraction[]>();
  for (const db of input.databaseInteractions) {
    if (!db.functionId) continue;
    const list = dbByFnId.get(db.functionId) ?? [];
    list.push(db);
    dbByFnId.set(db.functionId, list);
  }

  const signalsByFn = new Map<string, CodeSignalInfo[]>();
  const classLevelSignals = new Map<string, CodeSignalInfo[]>();
  for (const sig of allSignals) {
    if (sig.functionName) {
      const key = sig.className
        ? `${sig.filePath}::${sig.className}.${sig.functionName}`
        : `${sig.filePath}::${sig.functionName}`;
      const list = signalsByFn.get(key) ?? [];
      list.push(sig);
      signalsByFn.set(key, list);
    } else if (sig.className) {
      const clsKey = `${sig.filePath}::${sig.className}`;
      const list = classLevelSignals.get(clsKey) ?? [];
      list.push(sig);
      classLevelSignals.set(clsKey, list);
    }
  }

  const toolCandidates: ToolCandidateAnalysis[] = [];
  const unsafeFunctions: UnsafeFunctionReport[] = [];

  for (const fn of allFunctions) {
    if (fn.name === 'constructor' || fn.name === '__init__') continue;

    const sigKey = fn.className
      ? `${fn.filePath}::${fn.className}.${fn.name}`
      : `${fn.filePath}::${fn.name}`;
    const fnDirectSignals = signalsByFn.get(sigKey) ?? [];
    const clsInheritedSignals = fn.className
      ? (classLevelSignals.get(`${fn.filePath}::${fn.className}`) ?? [])
      : [];
    const fnSignals = [...fnDirectSignals, ...clsInheritedSignals];
    const unsafeSignals = fnSignals.filter((s) => s.kind === 'unsafe');
    const sideEffectSignals = fnSignals.filter((s) => s.kind === 'side_effect');
    const authSignals = fnSignals.filter((s) => s.kind === 'auth');
    const dbInteractions = dbByFnId.get(fn.id) ?? [];
    const endpointIds = endpointsByFnId.get(fn.id) ?? [];
    const calls = [...new Set(callsByCaller.get(fn.id) ?? [])].sort();
    const calledBy = [...new Set(calledByCallee.get(fn.id) ?? [])].sort();

    const allTyped = fn.parameters.every((p) => Boolean(p.type));
    const requiredCount = fn.parameters.filter((p) => !p.optional).length;
    const optionalCount = fn.parameters.length - requiredCount;

    let score = 20;
    const selectionReasons: string[] = [];
    const warnings: string[] = [];
    const rejectionReasons: string[] = [];

    // 1. Visibility & external accessibility
    if (fn.isExported && !fn.name.startsWith('_')) {
      score += 15;
      selectionReasons.push('Exported / publicly accessible symbol');
    } else {
      score -= 25;
      rejectionReasons.push('Internal or private function not intended for external exposure');
    }

    // 2. Name & documentation quality
    if (fn.documentation && fn.documentation.length >= 8) {
      score += 15;
      selectionReasons.push('Has descriptive documentation');
    } else {
      warnings.push('Missing or minimal documentation');
    }

    if (fn.name.length >= 3 && !/^(fn|tmp|helper|do)_?\d*$/i.test(fn.name)) {
      score += 5;
      selectionReasons.push('Clear, descriptive function name');
    }

    // 3. Input parameter clarity
    if (fn.parameters.length === 0 || allTyped) {
      score += 15;
      selectionReasons.push(
        fn.parameters.length === 0 ? 'Zero-argument signature' : 'All parameters have explicit types',
      );
    } else {
      score -= 10;
      warnings.push('Missing type annotations on one or more parameters');
    }

    // 4. Return type clarity
    if (fn.returnType) {
      score += 10;
      selectionReasons.push(`Explicit return type (${fn.returnType})`);
    } else {
      warnings.push('Missing explicit return type');
    }

    // 5. API endpoint association
    if (endpointIds.length > 0) {
      score += 10;
      selectionReasons.push(`Mapped to ${endpointIds.length} API endpoint(s)`);
    }

    // 6. Database interaction
    const hasDbWrite = dbInteractions.some((d) => d.operationType === 'write');
    if (dbInteractions.length > 0) {
      score += 5;
      selectionReasons.push(`Interacts with database (${dbInteractions.length} operation(s))`);
      if (hasDbWrite) {
        warnings.push('Performs database write/mutation operations');
      }
    }

    // 7. Dependency availability / circularity
    if (circularFiles.has(fn.filePath)) {
      score -= 5;
      warnings.push('Defined in a module participating in a circular dependency');
    } else {
      score += 5;
      selectionReasons.push('Clean module dependency graph');
    }

    // 8. Auth & side effects
    const authRequired = authSignals.length > 0;
    if (authRequired) {
      warnings.push('Requires authentication or authorization context');
    }

    const hasSideEffects = sideEffectSignals.length > 0 || hasDbWrite;
    if (sideEffectSignals.length > 0) {
      score -= 5;
      warnings.push(
        `Has external side effects: ${sideEffectSignals.map((s) => s.pattern).join(', ')}`,
      );
    }

    // 9. Unsafe pattern detection
    let riskLevel: RiskLevel = 'low';
    if (unsafeSignals.length > 0) {
      riskLevel = 'critical';
      score = Math.min(score, 15);
      for (const u of unsafeSignals) {
        rejectionReasons.push(u.detail);
      }
      unsafeFunctions.push({
        id: createStableId('unsafe', fn.id),
        functionId: fn.id,
        functionName: fn.className ? `${fn.className}.${fn.name}` : fn.name,
        filePath: fn.filePath,
        line: fn.startLine,
        riskLevel: 'critical',
        reasons: unsafeSignals.map((u) => u.detail),
      });
    } else if (hasDbWrite && sideEffectSignals.length > 0) {
      riskLevel = 'high';
    } else if (hasDbWrite || sideEffectSignals.length > 0) {
      riskLevel = 'medium';
    }

    const boundedScore = Math.max(0, Math.min(100, score));
    const confidence = Number((boundedScore / 100).toFixed(2));
    const isSuitable =
      unsafeSignals.length === 0 &&
      rejectionReasons.length === 0 &&
      boundedScore >= 50;

    if (!isSuitable && rejectionReasons.length === 0) {
      rejectionReasons.push(`Score ${boundedScore}/100 below suitability threshold (50)`);
    }

    toolCandidates.push({
      candidateId: createStableId('cand', fn.id),
      functionId: fn.id,
      suggestedToolName: buildToolName(fn),
      description:
        fn.documentation ??
        `${fn.isAsync ? 'Async ' : ''}function ${fn.name} in ${fn.filePath}`,
      filePath: fn.filePath,
      language: fn.language,
      inputSchemaEvidence: {
        parameters: fn.parameters,
        allTyped,
        requiredCount,
        optionalCount,
      },
      relationships: {
        calls,
        calledBy,
        endpointIds,
        databaseInteractions: [...new Set(dbInteractions.map((d) => d.pattern))].sort(),
      },
      score: boundedScore,
      confidence,
      riskLevel,
      isSuitable,
      authRequired,
      hasSideEffects,
      selectionReasons,
      warnings,
      rejectionReasons,
    });
  }

  toolCandidates.sort(
    (a, b) => b.score - a.score || a.suggestedToolName.localeCompare(b.suggestedToolName),
  );
  unsafeFunctions.sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line,
  );

  return { toolCandidates, unsafeFunctions };
}
