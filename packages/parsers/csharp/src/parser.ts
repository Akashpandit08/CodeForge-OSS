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

function extractLeadingXmlDoc(lines: string[], index: number): string | undefined {
  let i = index - 1;
  while (i >= 0 && (lines[i] ?? '').trim().startsWith('[')) {
    i -= 1;
  }
  const docs: string[] = [];
  for (; i >= 0; i -= 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.startsWith('///')) {
      const cleaned = trimmed
        .replace(/^\/\/\/\s?/, '')
        .replace(/<\/?summary>/g, '')
        .trim();
      if (cleaned) docs.unshift(cleaned);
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
    if (trimmed.startsWith('[')) {
      attrs.unshift(trimmed);
    } else if (trimmed === '') {
      continue;
    } else {
      break;
    }
  }
  return attrs;
}

function parseCSharpParams(raw: string): ParameterInfo[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((part) => {
      const [lhs, defaultValue] = part.split('=').map((s) => s.trim());
      const cleaned = (lhs ?? part).replace(/\[[^\]]+\]\s*/g, '').trim();
      const tokens = cleaned.split(/\s+/);
      const name = tokens.pop() ?? cleaned;
      const type = tokens.join(' ') || undefined;
      return {
        name,
        type,
        optional: defaultValue !== undefined || Boolean(type?.endsWith('?')),
        defaultValue,
      };
    });
}

function parseAspNetAttribute(attrs: string[]): { method: HttpMethod; path: string } | null {
  for (const attr of attrs) {
    const m = attr.match(/^\[Http(Get|Post|Put|Patch|Delete)\s*(?:\(\s*["']([^"']+)["'])?/i);
    if (m?.[1]) {
      return {
        method: m[1].toUpperCase() as HttpMethod,
        path: m[2] ?? '/',
      };
    }
  }
  return null;
}

export class CSharpParser implements LanguageParser {
  public readonly language = 'csharp' as const;
  public readonly supportedExtensions = ['.cs'] as const;

  canParse(filePath: string): boolean {
    return path.extname(filePath).toLowerCase() === '.cs';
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

      const usingMatch = trimmed.match(/^using\s+(?:static\s+)?([A-Za-z0-9_.]+)\s*;/);
      if (usingMatch?.[1]) {
        const source = usingMatch[1];
        imports.push({
          id: `${filePath}:import:${lineNum}`,
          source,
          packageName: source.split('.')[0],
          symbols: [source.split('.').pop() ?? source],
          isRelative: false,
          isTypeOnly: false,
          filePath,
          line: lineNum,
          language: 'csharp',
        });
        continue;
      }

      const classMatch = trimmed.match(
        /^(?:(public|internal|private|protected)\s+)?(?:(?:abstract|sealed|static|partial)\s+)*(class|interface|record|struct)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (classMatch?.[3]) {
        const name = classMatch[3];
        const endLine = findBlockEndLine(lines, i);
        const cls: ClassInfo = {
          id: `${filePath}:class:${name}:${lineNum}`,
          name,
          language: 'csharp',
          filePath,
          startLine: lineNum,
          endLine,
          properties: [],
          methods: [],
          extends: [],
          implements: [],
          decorators: collectAttributes(lines, i),
          isExported: classMatch[1] === 'public' || classMatch[1] === undefined,
          documentation: extractLeadingXmlDoc(lines, i),
        };
        classes.push(cls);
        currentClass = cls;
        currentClassEndLine = endLine;
        continue;
      }

      const methodMatch = trimmed.match(
        /^(?:(public|internal|private|protected)\s+)?(?:(?:static|virtual|override|abstract|sealed)\s+)*(async\s+)?([A-Za-z_][A-Za-z0-9_<>[\]?.,\s]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/,
      );
      if (
        methodMatch?.[4] &&
        !['if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'lock'].includes(
          methodMatch[4],
        ) &&
        (trimmed.includes('{') || trimmed.includes('=>') || (lines[i + 1] ?? '').trim() === '{')
      ) {
        const visibility = methodMatch[1];
        const isAsync = Boolean(methodMatch[2]);
        const returnType = methodMatch[3]?.trim();
        const name = methodMatch[4];
        const rawParams = methodMatch[5] ?? '';
        const endLine = trimmed.includes('=>') ? lineNum : findBlockEndLine(lines, i);
        const decorators = collectAttributes(lines, i);

        const fn: FunctionInfo = {
          id: `${filePath}:${currentClass ? `${currentClass.name}.` : ''}${name}:${lineNum}`,
          name,
          language: 'csharp',
          filePath,
          startLine: lineNum,
          endLine,
          parameters: parseCSharpParams(rawParams),
          returnType,
          isExported: visibility === 'public',
          isAsync,
          decorators,
          documentation: extractLeadingXmlDoc(lines, i),
          className: currentClass?.name,
        };
        functions.push(fn);
        if (currentClass) {
          currentClass.methods.push(fn);
        }

        const route = parseAspNetAttribute(decorators);
        if (route) {
          endpoints.push({
            id: `${filePath}:endpoint:${lineNum}`,
            method: route.method,
            path: route.path,
            controllerName: currentClass?.name,
            handlerName: name,
            filePath,
            line: lineNum,
            parameters: fn.parameters.map((p) => p.name),
            language: 'csharp',
          });
        }
      }
    }

    return {
      file: {
        id: filePath,
        path: filePath,
        language: 'csharp',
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
