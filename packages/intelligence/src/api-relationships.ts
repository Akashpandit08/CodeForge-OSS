import type { EndpointInfo, FunctionInfo, ParsedFileResult } from '@codeforge/shared';
import { createStableId } from '@codeforge/shared';
import type {
  ApiRelationshipMapping,
  DatabaseInteraction,
  FunctionRelationship,
} from './types.js';

export function mapApiRelationships(
  parsedResults: ParsedFileResult[],
  relationships: FunctionRelationship[],
  databaseInteractions: DatabaseInteraction[],
): ApiRelationshipMapping[] {
  const allEndpoints: EndpointInfo[] = parsedResults.flatMap((r) => r.endpoints);
  const allFunctions: FunctionInfo[] = parsedResults.flatMap((r) => r.functions);
  const allSignals = parsedResults.flatMap((r) => r.signals ?? []);

  const outgoingByCaller = new Map<string, string[]>();
  for (const rel of relationships) {
    const list = outgoingByCaller.get(rel.callerId) ?? [];
    list.push(rel.calleeId);
    outgoingByCaller.set(rel.callerId, list);
  }

  const dbByFunction = new Map<string, DatabaseInteraction[]>();
  for (const db of databaseInteractions) {
    if (!db.functionId) continue;
    const list = dbByFunction.get(db.functionId) ?? [];
    list.push(db);
    dbByFunction.set(db.functionId, list);
  }

  const mappings: ApiRelationshipMapping[] = [];

  for (const ep of allEndpoints) {
    const handlerFn = allFunctions.find(
      (f) =>
        f.filePath === ep.filePath &&
        f.name === ep.handlerName &&
        (ep.controllerName === undefined || f.className === ep.controllerName),
    );

    const serviceFunctionIds = new Set<string>();
    const dbPatterns = new Set<string>();
    let authRequired = false;

    if (handlerFn) {
      // BFS downstream callees (up to depth 3)
      const queue: Array<{ id: string; depth: number }> = [{ id: handlerFn.id, depth: 0 }];
      const visited = new Set<string>([handlerFn.id]);

      while (queue.length > 0) {
        const current = queue.shift()!;
        for (const db of dbByFunction.get(current.id) ?? []) {
          dbPatterns.add(db.pattern);
        }
        if (current.depth >= 3) continue;
        for (const calleeId of outgoingByCaller.get(current.id) ?? []) {
          serviceFunctionIds.add(calleeId);
          if (!visited.has(calleeId)) {
            visited.add(calleeId);
            queue.push({ id: calleeId, depth: current.depth + 1 });
          }
        }
      }

      const handlerAuth = allSignals.some(
        (s) =>
          s.kind === 'auth' &&
          s.filePath === ep.filePath &&
          ((s.functionName === handlerFn.name && s.className === ep.controllerName) ||
            (ep.controllerName !== undefined &&
              s.className === ep.controllerName &&
              s.functionName === undefined)),
      );
      const calleeAuth = allSignals.some(
        (s) =>
          s.kind === 'auth' &&
          s.functionName !== undefined &&
          allFunctions.some(
            (f) =>
              serviceFunctionIds.has(f.id) &&
              f.filePath === s.filePath &&
              f.name === s.functionName &&
              f.className === s.className,
          ),
      );
      authRequired = handlerAuth || calleeAuth;
    }

    mappings.push({
      id: createStableId('api', ep.id),
      endpointId: ep.id,
      method: ep.method,
      path: ep.path,
      controllerName: ep.controllerName,
      handlerFunctionId: handlerFn?.id,
      handlerName: ep.handlerName,
      serviceFunctionIds: [...serviceFunctionIds].sort(),
      databaseInteractions: [...dbPatterns].sort(),
      authRequired,
    });
  }

  return mappings.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}
