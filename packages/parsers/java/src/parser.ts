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

function extractLeadingJavadoc(lines: string[], index: number): string | undefined {
  let i = index - 1;
  while (i >= 0 && (lines[i] ?? '').trim().startsWith('@')) {
    i -= 1;
  }
  if (i < 0 || !(lines[i] ?? '').trim().endsWith('*/')) {
    return undefined;
  }
  const docs: string[] = [];
  for (; i >= 0; i -= 1) {
    const trimmed = (lines[i] ?? '').trim();
    docs.unshift(
      trimmed
        .replace(/^\/\*\*\s?/, '')
        .replace(/^\*\/\s?/, '')
        .replace(/^\*\s?/, '')
        .replace(/\*\/$/, '')
        .trim(),
    );
    if (trimmed.startsWith('/**') || trimmed.startsWith('/*')) {
      break;
    }
  }
  const cleaned = docs.filter(Boolean).join('\n');
  return cleaned || undefined;
}

function collectAnnotations(lines: string[], index: number): string[] {
  const annotations: string[] = [];
  for (let i = index - 1; i >= 0; i -= 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.startsWith('@')) {
      annotations.unshift(trimmed);
    } else if (trimmed === '') {
      continue;
    } else {
      break;
    }
  }
  return annotations;
}

function parseJavaParams(raw: string): ParameterInfo[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((part) => {
      const cleaned = part.replace(/@\w+(?:\([^)]*\))?\s+/g, '').trim();
      const tokens = cleaned.split(/\s+/);
      const name = tokens.pop() ?? cleaned;
      const type = tokens.join(' ') || undefined;
      return {
        name,
        type,
        optional: false,
      };
    });
}

function parseSpringMapping(annotations: string[]): { method: HttpMethod; path: string } | null {
  for (const ann of annotations) {
    const m = ann.match(/^@(Get|Post|Put|Patch|Delete|Request)Mapping\s*(?:\(\s*(?:value\s*=\s*)?["']([^"']+)["'])?/i);
    if (m?.[1]) {
      const raw = m[1].toUpperCase();
      const method: HttpMethod = raw === 'REQUEST' ? 'ALL' : (raw as HttpMethod);
      return { method, path: m[2] ?? '/' };
    }
  }
  return null;
}

export class JavaParser implements LanguageParser {
  public readonly language = 'java' as const;
  public readonly supportedExtensions = ['.java'] as const;

  canParse(filePath: string): boolean {
    return path.extname(filePath).toLowerCase() === '.java';
  }

  async parse(filePath: string, content: string): Promise<ParsedFileResult> {
    const lines = content.split(/\r?\n/);
    const functions: FunctionInfo[] = [];
    const classes: ClassInfo[] = [];
    const imports: ImportInfo[] = [];
    const endpoints: EndpointInfo[] = [];

    let currentClass: ClassInfo | undefined;
    let currentClassEndLine = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      const trimmed = line.trim();
      const lineNum = i + 1;

      if (currentClass && lineNum > currentClassEndLine) {
        currentClass = undefined;
      }

      const importMatch = trimmed.match(/^import\s+(?:static\s+)?([A-Za-z0-9_.*]+)\s*;/);
      if (importMatch?.[1]) {
        const source = importMatch[1];
        imports.push({
          id: `${filePath}:import:${lineNum}`,
          source,
          packageName: source.split('.').slice(0, -1).join('.'),
          symbols: [source.split('.').pop() ?? source],
          isRelative: false,
          isTypeOnly: false,
          filePath,
          line: lineNum,
          language: 'java',
        });
        continue;
      }

      const classMatch = trimmed.match(
        /^(?:(public|protected|private)\s+)?(?:(?:abstract|final|static)\s+)*(class|interface|record|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (classMatch?.[3]) {
        const name = classMatch[3];
        const endLine = findBlockEndLine(lines, i);
        const decorators = collectAnnotations(lines, i);
        const cls: ClassInfo = {
          id: `${filePath}:class:${name}:${lineNum}`,
          name,
          language: 'java',
          filePath,
          startLine: lineNum,
          endLine,
          properties: [],
          methods: [],
          extends: [],
          implements: [],
          decorators,
          isExported: classMatch[1] === 'public' || classMatch[1] === undefined,
          documentation: extractLeadingJavadoc(lines, i),
        };
        classes.push(cls);
        currentClass = cls;
        currentClassEndLine = endLine;
        continue;
      }

      const methodMatch = trimmed.match(
        /^(?:(public|protected|private)\s+)?(?:(?:static|final|synchronized|abstract|default)\s+)*([A-Za-z_][A-Za-z0-9_<>[\].,\s]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:throws\s+[^{]+)?\{/,
      );
      if (
        methodMatch?.[3] &&
        !['if', 'for', 'while', 'switch', 'catch', 'synchronized'].includes(methodMatch[3])
      ) {
        const visibility = methodMatch[1];
        const returnType = methodMatch[2]?.trim();
        const name = methodMatch[3];
        const rawParams = methodMatch[4] ?? '';
        const endLine = findBlockEndLine(lines, i);
        const decorators = collectAnnotations(lines, i);
        const fn: FunctionInfo = {
          id: `${filePath}:${currentClass ? `${currentClass.name}.` : ''}${name}:${lineNum}`,
          name,
          language: 'java',
          filePath,
          startLine: lineNum,
          endLine,
          parameters: parseJavaParams(rawParams),
          returnType,
          isExported: visibility === 'public',
          isAsync: Boolean(returnType?.includes('CompletableFuture')),
          decorators,
          documentation: extractLeadingJavadoc(lines, i),
          className: currentClass?.name,
        };
        functions.push(fn);
        if (currentClass) {
          currentClass.methods.push(fn);
        }

        const mapping = parseSpringMapping(decorators);
        if (mapping) {
          endpoints.push({
            id: `${filePath}:endpoint:${lineNum}`,
            method: mapping.method,
            path: mapping.path,
            controllerName: currentClass?.name,
            handlerName: name,
            filePath,
            line: lineNum,
            parameters: fn.parameters.map((p) => p.name),
            language: 'java',
          });
        }
      }
    }

    return {
      file: {
        id: filePath,
        path: filePath,
        language: 'java',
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
