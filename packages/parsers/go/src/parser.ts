import path from 'node:path';
import type {
  ClassInfo,
  EndpointInfo,
  FunctionInfo,
  HttpMethod,
  ImportInfo,
  LanguageParser,
  ParameterInfo,
  ParsedFileResult,
} from '@codeforge/shared';

function findBlockEndLine(lines: string[], startIndex: number): number {
  let depth = 0;
  let seenOpen = false;
  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    for (const ch of line) {
      if (ch === '{') {
        depth += 1;
        seenOpen = true;
      } else if (ch === '}') {
        depth -= 1;
        if (seenOpen && depth <= 0) {
          return i + 1;
        }
      }
    }
  }
  return startIndex + 1;
}

function extractLeadingGoDoc(lines: string[], index: number): string | undefined {
  const docs: string[] = [];
  for (let i = index - 1; i >= 0; i -= 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.startsWith('//')) {
      docs.unshift(trimmed.replace(/^\/\/\s?/, ''));
    } else if (trimmed === '') {
      break;
    } else {
      break;
    }
  }
  return docs.length > 0 ? docs.join('\n') : undefined;
}

function parseGoParams(rawParams: string): ParameterInfo[] {
  const trimmed = rawParams.trim();
  if (!trimmed) return [];
  return trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const tokens = part.split(/\s+/);
      if (tokens.length >= 2) {
        return {
          name: tokens[0] ?? part,
          type: tokens.slice(1).join(' '),
          optional: false,
        };
      }
      return {
        name: tokens[0] ?? part,
        optional: false,
      };
    });
}

export class GoParser implements LanguageParser {
  public readonly language = 'go' as const;
  public readonly supportedExtensions = ['.go'] as const;

  canParse(filePath: string): boolean {
    return path.extname(filePath).toLowerCase() === '.go';
  }

  async parse(filePath: string, content: string): Promise<ParsedFileResult> {
    const lines = content.split(/\r?\n/);
    const functions: FunctionInfo[] = [];
    const classes: ClassInfo[] = [];
    const imports: ImportInfo[] = [];
    const endpoints: EndpointInfo[] = [];
    const structMethods = new Map<string, FunctionInfo[]>();

    let inImportBlock = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      const trimmed = line.trim();
      const lineNum = i + 1;

      if (trimmed.startsWith('import (')) {
        inImportBlock = true;
        continue;
      }
      if (inImportBlock) {
        if (trimmed === ')') {
          inImportBlock = false;
          continue;
        }
        const m = trimmed.match(/^(?:([A-Za-z0-9_]+)\s+)?["']([^"']+)["']/);
        if (m?.[2]) {
          imports.push({
            id: `${filePath}:import:${lineNum}`,
            source: m[2],
            packageName: m[2].split('/').pop(),
            symbols: m[1] ? [m[1]] : [],
            isRelative: m[2].startsWith('.'),
            isTypeOnly: false,
            filePath,
            line: lineNum,
            language: 'go',
          });
        }
        continue;
      }

      const singleImport = trimmed.match(/^import\s+(?:([A-Za-z0-9_]+)\s+)?["']([^"']+)["']/);
      if (singleImport?.[2]) {
        imports.push({
          id: `${filePath}:import:${lineNum}`,
          source: singleImport[2],
          packageName: singleImport[2].split('/').pop(),
          symbols: singleImport[1] ? [singleImport[1]] : [],
          isRelative: singleImport[2].startsWith('.'),
          isTypeOnly: false,
          filePath,
          line: lineNum,
          language: 'go',
        });
        continue;
      }

      const typeMatch = trimmed.match(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/);
      if (typeMatch?.[1]) {
        const name = typeMatch[1];
        const endLine = findBlockEndLine(lines, i);
        classes.push({
          id: `${filePath}:class:${name}:${lineNum}`,
          name,
          language: 'go',
          filePath,
          startLine: lineNum,
          endLine,
          properties: [],
          methods: [],
          extends: [],
          implements: [],
          decorators: [],
          isExported: /^[A-Z]/.test(name),
          documentation: extractLeadingGoDoc(lines, i),
        });
        continue;
      }

      const funcMatch = trimmed.match(
        /^func\s+(?:\([^)]*\s+\*?([A-Za-z_][A-Za-z0-9_]*)\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:\(([^)]*)\)|([^{]+))?/,
      );
      if (funcMatch?.[2]) {
        const receiver = funcMatch[1];
        const name = funcMatch[2];
        const rawParams = funcMatch[3] ?? '';
        const rawReturn = (funcMatch[4] ?? funcMatch[5] ?? '').replace(/\{.*$/, '').trim();
        const endLine = findBlockEndLine(lines, i);
        const fn: FunctionInfo = {
          id: `${filePath}:${receiver ? `${receiver}.` : ''}${name}:${lineNum}`,
          name,
          language: 'go',
          filePath,
          startLine: lineNum,
          endLine,
          parameters: parseGoParams(rawParams),
          returnType: rawReturn || undefined,
          isExported: /^[A-Z]/.test(name),
          isAsync: false,
          decorators: [],
          documentation: extractLeadingGoDoc(lines, i),
          className: receiver,
        };
        functions.push(fn);
        if (receiver) {
          const list = structMethods.get(receiver) ?? [];
          list.push(fn);
          structMethods.set(receiver, list);
        }
        continue;
      }

      const routeMatch = trimmed.match(
        /\.(GET|POST|PUT|PATCH|DELETE|HandleFunc)\s*\(\s*["']([^"']+)["']\s*,\s*([A-Za-z0-9_.]+)/i,
      );
      if (routeMatch?.[1] && routeMatch[2] && routeMatch[3]) {
        const rawMethod = routeMatch[1].toUpperCase();
        const method: HttpMethod =
          rawMethod === 'HANDLEFUNC' ? 'ALL' : (rawMethod as HttpMethod);
        endpoints.push({
          id: `${filePath}:endpoint:${lineNum}`,
          method,
          path: routeMatch[2],
          handlerName: routeMatch[3],
          filePath,
          line: lineNum,
          parameters: [],
          language: 'go',
        });
      }
    }

    for (const cls of classes) {
      cls.methods = structMethods.get(cls.name) ?? [];
    }

    return {
      file: {
        id: filePath,
        path: filePath,
        language: 'go',
        sizeBytes: Buffer.byteLength(content, 'utf8'),
        linesOfCode: lines.length,
        parseStatus: 'success',
      },
      functions,
      classes,
      endpoints,
      imports,
      warnings: [],
    };
  }
}
