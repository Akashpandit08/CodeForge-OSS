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

function extractLeadingRustDoc(lines: string[], index: number): string | undefined {
  let i = index - 1;
  while (i >= 0 && (lines[i] ?? '').trim().startsWith('#[')) {
    i -= 1;
  }
  const docs: string[] = [];
  for (; i >= 0; i -= 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.startsWith('///')) {
      docs.unshift(trimmed.replace(/^\/\/\/\s?/, ''));
    } else if (trimmed === '') {
      break;
    } else {
      break;
    }
  }
  return docs.length > 0 ? docs.join('\n') : undefined;
}

function collectAttributes(lines: string[], index: number): string[] {
  const attrs: string[] = [];
  for (let i = index - 1; i >= 0; i -= 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.startsWith('#[')) {
      attrs.unshift(trimmed);
    } else if (trimmed === '') {
      continue;
    } else {
      break;
    }
  }
  return attrs;
}

function parseRustParams(raw: string): ParameterInfo[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed
    .split(',')
    .map((p) => p.trim())
    .filter((p) => Boolean(p) && p !== 'self' && p !== '&self' && p !== '&mut self')
    .map((part) => {
      const colonIdx = part.indexOf(':');
      if (colonIdx === -1) {
        return { name: part, optional: false };
      }
      const name = part.slice(0, colonIdx).replace(/^mut\s+/, '').trim();
      const type = part.slice(colonIdx + 1).trim();
      return {
        name,
        type,
        optional: type.startsWith('Option<'),
      };
    });
}

function parseRustRouteAttr(attrs: string[]): { method: HttpMethod; path: string } | null {
  for (const attr of attrs) {
    const m = attr.match(/^#\[(get|post|put|patch|delete)\(\s*["']([^"']+)["']/i);
    if (m?.[1] && m[2]) {
      return {
        method: m[1].toUpperCase() as HttpMethod,
        path: m[2],
      };
    }
  }
  return null;
}

export class RustParser implements LanguageParser {
  public readonly language = 'rust' as const;
  public readonly supportedExtensions = ['.rs'] as const;

  canParse(filePath: string): boolean {
    return path.extname(filePath).toLowerCase() === '.rs';
  }

  async parse(filePath: string, content: string): Promise<ParsedFileResult> {
    const lines = content.split(/\r?\n/);
    const functions: FunctionInfo[] = [];
    const classes: ClassInfo[] = [];
    const imports: ImportInfo[] = [];
    const endpoints: EndpointInfo[] = [];
    const implMethods = new Map<string, FunctionInfo[]>();

    let currentImpl: string | undefined;
    let currentImplEndLine = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      const trimmed = line.trim();
      const lineNum = i + 1;

      if (currentImpl && lineNum > currentImplEndLine) {
        currentImpl = undefined;
      }

      const useMatch = trimmed.match(/^(?:pub\s+)?use\s+([^;]+);/);
      if (useMatch?.[1]) {
        const source = useMatch[1].trim();
        imports.push({
          id: `${filePath}:import:${lineNum}`,
          source,
          packageName: source.split('::')[0],
          symbols: [source.split('::').pop() ?? source],
          isRelative: source.startsWith('crate::') || source.startsWith('self::') || source.startsWith('super::'),
          isTypeOnly: false,
          filePath,
          line: lineNum,
          language: 'rust',
        });
        continue;
      }

      const structMatch = trimmed.match(/^(pub\s+)?(struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (structMatch?.[3]) {
        const name = structMatch[3];
        const endLine = trimmed.includes('{') ? findBlockEndLine(lines, i) : lineNum;
        classes.push({
          id: `${filePath}:class:${name}:${lineNum}`,
          name,
          language: 'rust',
          filePath,
          startLine: lineNum,
          endLine,
          properties: [],
          methods: [],
          extends: [],
          implements: [],
          decorators: collectAttributes(lines, i),
          isExported: Boolean(structMatch[1]),
          documentation: extractLeadingRustDoc(lines, i),
        });
        continue;
      }

      const implMatch = trimmed.match(/^impl(?:<[^>]+>)?\s+(?:[A-Za-z0-9_:]+\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/);
      if (implMatch?.[1] && trimmed.includes('{')) {
        currentImpl = implMatch[1];
        currentImplEndLine = findBlockEndLine(lines, i);
        continue;
      }

      const fnMatch = trimmed.match(
        /^(pub(?:\([^)]+\))?\s+)?(async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?\s*\(([^)]*)\)\s*(?:->\s*([^{]+))?/,
      );
      if (fnMatch?.[3]) {
        const isExported = Boolean(fnMatch[1]);
        const isAsync = Boolean(fnMatch[2]);
        const name = fnMatch[3];
        const rawParams = fnMatch[4] ?? '';
        const returnType = fnMatch[5]?.replace(/\{.*$/, '').trim() || undefined;
        const endLine = findBlockEndLine(lines, i);
        const decorators = collectAttributes(lines, i);

        const fn: FunctionInfo = {
          id: `${filePath}:${currentImpl ? `${currentImpl}.` : ''}${name}:${lineNum}`,
          name,
          language: 'rust',
          filePath,
          startLine: lineNum,
          endLine,
          parameters: parseRustParams(rawParams),
          returnType,
          isExported,
          isAsync,
          decorators,
          documentation: extractLeadingRustDoc(lines, i),
          className: currentImpl,
        };
        functions.push(fn);

        if (currentImpl) {
          const list = implMethods.get(currentImpl) ?? [];
          list.push(fn);
          implMethods.set(currentImpl, list);
        }

        const route = parseRustRouteAttr(decorators);
        if (route) {
          endpoints.push({
            id: `${filePath}:endpoint:${lineNum}`,
            method: route.method,
            path: route.path,
            handlerName: name,
            filePath,
            line: lineNum,
            parameters: fn.parameters.map((p) => p.name),
            language: 'rust',
          });
        }
      }
    }

    for (const cls of classes) {
      cls.methods = implMethods.get(cls.name) ?? [];
    }

    return {
      file: {
        id: filePath,
        path: filePath,
        language: 'rust',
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
