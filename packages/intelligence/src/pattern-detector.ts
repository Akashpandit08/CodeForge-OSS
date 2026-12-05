import type { FunctionInfo, ParsedFileResult } from '@codeforge/shared';
import { createStableId } from '@codeforge/shared';
import type { BusinessLogicPattern, DatabaseInteraction } from './types.js';

const WRITE_PATTERNS = [
  'create',
  'upsert',
  'save',
  'insert',
  'update',
  'delete',
  'remove',
  'add',
  'commit',
  'execute',
];

const READ_PATTERNS = ['find', 'get', 'select', 'query', 'fetch', 'scalar', 'filter', 'all'];

function inferDbOperationType(pattern: string): DatabaseInteraction['operationType'] {
  const lower = pattern.toLowerCase();
  if (WRITE_PATTERNS.some((w) => lower.includes(w))) return 'write';
  if (READ_PATTERNS.some((r) => lower.includes(r))) return 'read';
  return 'unknown';
}

function findFunctionId(
  functions: FunctionInfo[],
  filePath: string,
  fnName?: string,
  className?: string,
): string | undefined {
  if (!fnName) return undefined;
  return functions.find(
    (f) =>
      f.filePath === filePath &&
      f.name === fnName &&
      (className === undefined || f.className === className),
  )?.id;
}

export function detectPatterns(parsedResults: ParsedFileResult[]): {
  databaseInteractions: DatabaseInteraction[];
  businessLogicPatterns: BusinessLogicPattern[];
} {
  const allFunctions = parsedResults.flatMap((r) => r.functions);
  const databaseInteractions: DatabaseInteraction[] = [];
  const businessLogicPatterns: BusinessLogicPattern[] = [];

  for (const result of parsedResults) {
    for (const sig of result.signals ?? []) {
      const fnId = findFunctionId(allFunctions, sig.filePath, sig.functionName, sig.className);
      if (sig.kind === 'database') {
        databaseInteractions.push({
          id: createStableId('db', sig.filePath, String(sig.line), sig.pattern),
          functionId: fnId,
          functionName: sig.functionName,
          filePath: sig.filePath,
          line: sig.line,
          pattern: sig.pattern,
          detail: sig.detail,
          operationType: inferDbOperationType(sig.pattern),
        });
      } else if (sig.kind === 'business_logic') {
        businessLogicPatterns.push({
          id: createStableId('biz', sig.filePath, String(sig.line), sig.pattern),
          functionId: fnId,
          functionName: sig.functionName,
          filePath: sig.filePath,
          line: sig.line,
          pattern: sig.pattern,
          detail: sig.detail,
        });
      }
    }
  }

  return {
    databaseInteractions: databaseInteractions.sort(
      (a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line,
    ),
    businessLogicPatterns: businessLogicPatterns.sort(
      (a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line,
    ),
  };
}
