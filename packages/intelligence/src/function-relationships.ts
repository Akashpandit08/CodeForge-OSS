import type { FunctionInfo, ParsedFileResult } from '@codeforge/shared';
import { createStableId } from '@codeforge/shared';
import type { FunctionRelationship } from './types.js';

const BUILTIN_RECEIVERS = new Set([
  'console',
  'math',
  'json',
  'object',
  'array',
  'promise',
  'process',
  'res',
  'req',
  'app',
  'router',
  'fastify',
  'os',
  'sys',
  'dict',
  'list',
  'str',
]);

export function analyzeFunctionRelationships(
  parsedResults: ParsedFileResult[],
): FunctionRelationship[] {
  const allFunctions = parsedResults.flatMap((r) => r.functions);
  const byFileAndQualified = new Map<string, FunctionInfo>();
  const topLevelByFileAndName = new Map<string, FunctionInfo>();
  const byName = new Map<string, FunctionInfo[]>();
  const byClassAndMethod = new Map<string, FunctionInfo[]>();

  for (const fn of allFunctions) {
    if (fn.className) {
      byFileAndQualified.set(`${fn.filePath}::${fn.className}.${fn.name}`, fn);
      const classKey = `${fn.className.toLowerCase()}.${fn.name}`;
      const clsList = byClassAndMethod.get(classKey) ?? [];
      clsList.push(fn);
      byClassAndMethod.set(classKey, clsList);
    } else {
      topLevelByFileAndName.set(`${fn.filePath}::${fn.name}`, fn);
    }
    const list = byName.get(fn.name) ?? [];
    list.push(fn);
    byName.set(fn.name, list);
  }

  const relationships: FunctionRelationship[] = [];
  const seenKeys = new Set<string>();

  for (const result of parsedResults) {
    const filePath = result.file.path;
    const importedSymbols = new Set(
      result.imports.filter((i) => i.isRelative).flatMap((i) => i.symbols),
    );

    for (const call of result.callSites ?? []) {
      if (!call.callerName) continue;

      const caller = call.callerClassName
        ? byFileAndQualified.get(`${filePath}::${call.callerClassName}.${call.callerName}`)
        : topLevelByFileAndName.get(`${filePath}::${call.callerName}`);
      if (!caller) continue;

      let callee: FunctionInfo | undefined;
      let callType: FunctionRelationship['callType'] = 'direct';

      if (call.receiver) {
        const lowerReceiver = call.receiver.toLowerCase();
        if (lowerReceiver === 'this' || lowerReceiver === 'self' || lowerReceiver === 'cls') {
          if (call.callerClassName) {
            callee = byFileAndQualified.get(
              `${filePath}::${call.callerClassName}.${call.calleeName}`,
            );
            callType = 'method';
          }
        } else if (!BUILTIN_RECEIVERS.has(lowerReceiver)) {
          // Match receiver against class/instance name (e.g. orderService.findById -> OrderService.findById)
          const receiverTail = lowerReceiver.split('.').pop() ?? lowerReceiver;
          const classMatches = byClassAndMethod.get(`${receiverTail}.${call.calleeName}`) ?? [];
          if (classMatches.length === 1) {
            const match = classMatches[0]!;
            callee = match;
            callType = match.filePath === filePath ? 'method' : 'cross_file';
          } else if (classMatches.length > 1) {
            const sameFile = classMatches.find((m) => m.filePath === filePath);
            if (sameFile) {
              callee = sameFile;
              callType = 'method';
            } else {
              const imported = classMatches.find(
                (m) => m.className && importedSymbols.has(m.className),
              );
              if (imported) {
                callee = imported;
                callType = 'cross_file';
              }
            }
          } else {
            // Fallback: match unique method on an imported class (e.g. `service = OrderService(); service.find_by_id()`)
            const importedMethodMatches = (byName.get(call.calleeName) ?? []).filter(
              (m) => m.className && (m.filePath === filePath || importedSymbols.has(m.className)),
            );
            if (importedMethodMatches.length === 1) {
              const match = importedMethodMatches[0]!;
              callee = match;
              callType = match.filePath === filePath ? 'method' : 'cross_file';
            }
          }
        }
      } else {
        // Bare function call: check same-file top-level function first, then cross-file imported
        callee = topLevelByFileAndName.get(`${filePath}::${call.calleeName}`);
        if (callee) {
          callType = 'direct';
        } else {
          const candidates = (byName.get(call.calleeName) ?? []).filter(
            (c) => !c.className && c.filePath !== filePath && c.isExported,
          );
          if (candidates.length === 1 && importedSymbols.has(call.calleeName)) {
            callee = candidates[0];
            callType = 'cross_file';
          } else if (candidates.length > 1 && importedSymbols.has(call.calleeName)) {
            callee = candidates[0];
            callType = 'cross_file';
          }
        }
      }

      if (!callee) continue;

      if (callee.id === caller.id) {
        callType = 'recursive';
      }

      const dedupeKey = `${caller.id}->${callee.id}:${call.line}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      relationships.push({
        id: createStableId('rel', caller.id, callee.id, String(call.line)),
        callerId: caller.id,
        callerName: caller.className ? `${caller.className}.${caller.name}` : caller.name,
        calleeId: callee.id,
        calleeName: callee.className ? `${callee.className}.${callee.name}` : callee.name,
        callType,
        filePath,
        line: call.line,
      });
    }
  }

  return relationships.sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line,
  );
}
