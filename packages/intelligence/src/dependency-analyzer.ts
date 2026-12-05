import path from 'node:path';
import type { ParsedFileResult, SupportedLanguage } from '@codeforge/shared';
import { normalizePath } from '@codeforge/shared';
import type {
  CircularDependency,
  DependencyAnalysis,
  ExternalPackageDependency,
  InternalModuleDependency,
} from './types.js';

function resolveRelativeImport(
  fromFile: string,
  importSource: string,
  language: SupportedLanguage,
  knownFiles: Set<string>,
): string | null {
  const fromDir = path.posix.dirname(normalizePath(fromFile));

  if (language === 'python') {
    const leadingDotsMatch = importSource.match(/^(\.+)(.*)$/);
    if (!leadingDotsMatch) return null;
    const dots = leadingDotsMatch[1]!.length;
    const rest = (leadingDotsMatch[2] ?? '').replace(/\./g, '/');
    let baseDir = fromDir;
    for (let i = 1; i < dots; i += 1) {
      baseDir = path.posix.dirname(baseDir);
    }
    const targetBase = rest ? path.posix.join(baseDir, rest) : baseDir;
    const candidates = [`${targetBase}.py`, path.posix.join(targetBase, '__init__.py')];
    return candidates.find((c) => knownFiles.has(normalizePath(c))) ?? null;
  }

  const cleanSource = importSource.replace(/\.(js|jsx|mjs|cjs)$/, '');
  const targetBase = normalizePath(path.posix.join(fromDir, cleanSource));
  const candidates = [
    targetBase,
    `${targetBase}.ts`,
    `${targetBase}.tsx`,
    `${targetBase}.mts`,
    `${targetBase}.cts`,
    path.posix.join(targetBase, 'index.ts'),
    path.posix.join(targetBase, 'index.tsx'),
  ];
  return candidates.find((c) => knownFiles.has(normalizePath(c))) ?? null;
}

function detectCycles(adjacency: Map<string, string[]>): CircularDependency[] {
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const seenCycleKeys = new Set<string>();
  const cycles: CircularDependency[] = [];

  const dfs = (node: string): void => {
    visited.add(node);
    onStack.add(node);
    stack.push(node);

    const neighbors = [...(adjacency.get(node) ?? [])].sort();
    for (const next of neighbors) {
      if (!visited.has(next)) {
        dfs(next);
      } else if (onStack.has(next)) {
        const idx = stack.indexOf(next);
        if (idx !== -1) {
          const rawCycle = stack.slice(idx);
          // Canonicalize cycle rotation for deterministic deduplication
          let minIdx = 0;
          for (let i = 1; i < rawCycle.length; i += 1) {
            if (rawCycle[i]!.localeCompare(rawCycle[minIdx]!) < 0) {
              minIdx = i;
            }
          }
          const canonical = [...rawCycle.slice(minIdx), ...rawCycle.slice(0, minIdx)];
          const key = canonical.join(' -> ');
          if (!seenCycleKeys.has(key)) {
            seenCycleKeys.add(key);
            cycles.push({ cycle: [...canonical, canonical[0]!] });
          }
        }
      }
    }

    stack.pop();
    onStack.delete(node);
  };

  for (const node of [...adjacency.keys()].sort()) {
    if (!visited.has(node)) {
      dfs(node);
    }
  }

  return cycles;
}

export function analyzeDependencies(parsedResults: ParsedFileResult[]): DependencyAnalysis {
  const knownFiles = new Set(parsedResults.map((r) => normalizePath(r.file.path)));
  const importsFromMap = new Map<string, Set<string>>();
  const importedByMap = new Map<string, Set<string>>();
  const externalMap = new Map<
    string,
    { name: string; language: SupportedLanguage; count: number; files: Set<string> }
  >();

  for (const filePath of knownFiles) {
    importsFromMap.set(filePath, new Set());
    importedByMap.set(filePath, new Set());
  }

  for (const result of parsedResults) {
    const filePath = normalizePath(result.file.path);
    for (const imp of result.imports) {
      if (imp.isRelative) {
        const resolved = resolveRelativeImport(filePath, imp.source, imp.language, knownFiles);
        if (resolved) {
          importsFromMap.get(filePath)?.add(resolved);
          importedByMap.get(resolved)?.add(filePath);
        }
      } else {
        const pkgName = imp.packageName ?? imp.source;
        const key = `${imp.language}:${pkgName}`;
        const existing = externalMap.get(key);
        if (existing) {
          existing.count += 1;
          existing.files.add(filePath);
        } else {
          externalMap.set(key, {
            name: pkgName,
            language: imp.language,
            count: 1,
            files: new Set([filePath]),
          });
        }
      }
    }
  }

  const adjacency = new Map<string, string[]>();
  const internalModules: InternalModuleDependency[] = [...knownFiles]
    .sort()
    .map((filePath) => {
      const fromList = [...(importsFromMap.get(filePath) ?? [])].sort();
      const byList = [...(importedByMap.get(filePath) ?? [])].sort();
      adjacency.set(filePath, fromList);
      return {
        filePath,
        importsFrom: fromList,
        importedBy: byList,
      };
    });

  const externalPackages: ExternalPackageDependency[] = [...externalMap.values()]
    .map((e) => ({
      name: e.name,
      language: e.language,
      importCount: e.count,
      files: [...e.files].sort(),
    }))
    .sort((a, b) => b.importCount - a.importCount || a.name.localeCompare(b.name));

  const circularDependencies = detectCycles(adjacency);

  return {
    internalModules,
    externalPackages,
    circularDependencies,
  };
}
