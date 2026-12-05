import { createRequire } from 'node:module';
import { Language, Parser, type Node as SyntaxNode } from 'web-tree-sitter';
import type {
  CallSiteInfo,
  ClassInfo,
  CodeSignalInfo,
  EndpointInfo,
  FrameworkId,
  FunctionInfo,
  HttpMethod,
  ImportInfo,
  LanguageParser,
  McpCandidateHint,
  ParameterInfo,
  ParsedFileResult,
  PropertyInfo,
} from '@codeforge/shared';
import {
  classifyCallExpression,
  classifyDecorator,
  createStableId,
  normalizePath,
} from '@codeforge/shared';

const PY_EXTENSIONS = ['.py'] as const;

const HTTP_METHOD_NAMES = new Set<string>([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'options',
  'head',
]);

function nonNullNamedChildren(node: SyntaxNode): SyntaxNode[] {
  return node.namedChildren.filter((c): c is SyntaxNode => c !== null);
}

function nonNullChildren(node: SyntaxNode): SyntaxNode[] {
  return node.children.filter((c): c is SyntaxNode => c !== null);
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"""') && trimmed.endsWith('"""')) ||
    (trimmed.startsWith("'''") && trimmed.endsWith("'''"))
  ) {
    return trimmed.slice(3, -3).trim();
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function extractDocstring(bodyNode: SyntaxNode | null): string | undefined {
  if (!bodyNode) return undefined;
  const firstStmt = nonNullNamedChildren(bodyNode)[0];
  if (!firstStmt || firstStmt.type !== 'expression_statement') return undefined;
  const strNode = nonNullNamedChildren(firstStmt)[0];
  if (!strNode || strNode.type !== 'string') return undefined;
  const cleaned = stripQuotes(strNode.text);
  return cleaned.length > 0 ? cleaned : undefined;
}

function extractPythonParams(paramsNode: SyntaxNode | null, isMethod: boolean): ParameterInfo[] {
  if (!paramsNode) return [];
  const params: ParameterInfo[] = [];

  for (const child of nonNullNamedChildren(paramsNode)) {
    if (child.type === 'identifier') {
      const name = child.text;
      if (isMethod && (name === 'self' || name === 'cls')) continue;
      params.push({ name, optional: false });
    } else if (child.type === 'typed_parameter') {
      const nameNode = nonNullNamedChildren(child).find((c) => c.type === 'identifier');
      const typeNode = child.childForFieldName('type');
      const name = nameNode?.text ?? child.text;
      if (isMethod && (name === 'self' || name === 'cls')) continue;
      params.push({
        name,
        type: typeNode?.text,
        optional: false,
      });
    } else if (child.type === 'default_parameter') {
      const nameNode = child.childForFieldName('name');
      const valueNode = child.childForFieldName('value');
      const name = nameNode?.text ?? 'arg';
      params.push({
        name,
        optional: true,
        defaultValue: valueNode?.text,
      });
    } else if (child.type === 'typed_default_parameter') {
      const nameNode = child.childForFieldName('name');
      const typeNode = child.childForFieldName('type');
      const valueNode = child.childForFieldName('value');
      const name = nameNode?.text ?? 'arg';
      params.push({
        name,
        type: typeNode?.text,
        optional: true,
        defaultValue: valueNode?.text,
      });
    } else if (
      child.type === 'list_splat_parameter' ||
      child.type === 'dictionary_splat_parameter'
    ) {
      params.push({
        name: child.text,
        optional: true,
      });
    }
  }

  return params;
}

function extractRouteParams(routePath: string): string[] {
  const params: string[] = [];
  // FastAPI style: /items/{item_id}
  for (const match of routePath.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
    if (match[1]) params.push(match[1]);
  }
  // Flask style: /items/<int:item_id> or /items/<item_id>
  for (const match of routePath.matchAll(/<(?:[a-zA-Z0-9_]+:)?([a-zA-Z0-9_]+)>/g)) {
    if (match[1]) params.push(match[1]);
  }
  return params;
}

function evaluateMcpCandidate(fn: {
  name: string;
  isExported: boolean;
  parameters: ParameterInfo[];
  returnType?: string;
  documentation?: string;
  className?: string;
}): McpCandidateHint | undefined {
  if (!fn.isExported || fn.name.startsWith('_')) return undefined;

  let score = 0.3;
  const reasons: string[] = [];

  if (fn.isExported) {
    score += 0.2;
    reasons.push('public symbol');
  }
  if (fn.documentation) {
    score += 0.25;
    reasons.push('has docstring');
  }
  if (fn.parameters.every((p) => Boolean(p.type))) {
    score += 0.15;
    reasons.push('type-annotated parameters');
  }
  if (fn.returnType) {
    score += 0.1;
    reasons.push('return type annotation');
  }

  const confidence = Math.min(1, Number(score.toFixed(2)));
  if (confidence < 0.5) return undefined;

  const baseName = fn.className ? `${fn.className}_${fn.name}` : fn.name;
  const suggestedToolName = baseName
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();

  return {
    isCandidate: true,
    confidence,
    reason: reasons.join(', '),
    suggestedToolName,
  };
}

function parseRouteDecorators(
  decoratorNodes: SyntaxNode[],
  handlerName: string,
  filePath: string,
): EndpointInfo[] {
  const endpoints: EndpointInfo[] = [];

  for (const dec of decoratorNodes) {
    const callNode = nonNullNamedChildren(dec).find((c) => c.type === 'call');
    if (!callNode) continue;

    const funcNode = callNode.childForFieldName('function');
    if (!funcNode || funcNode.type !== 'attribute') continue;

    const attrNode = funcNode.childForFieldName('attribute');
    const objNode = funcNode.childForFieldName('object');
    if (!attrNode) continue;

    const methodAttr = attrNode.text.toLowerCase();
    const argsNode = callNode.childForFieldName('arguments');
    if (!argsNode) continue;

    const firstArg = nonNullNamedChildren(argsNode)[0];
    if (!firstArg || firstArg.type !== 'string') continue;
    const routePath = stripQuotes(firstArg.text);
    const line = dec.startPosition.row + 1;

    if (HTTP_METHOD_NAMES.has(methodAttr)) {
      const httpMethod = methodAttr.toUpperCase() as HttpMethod;
      const objName = objNode?.text.toLowerCase() ?? '';
      const inferredFramework: FrameworkId =
        routePath.includes('<') && routePath.includes('>')
          ? 'flask'
          : objName.includes('router') || objName.includes('api')
            ? 'fastapi'
            : 'fastapi';

      endpoints.push({
        id: createStableId('ep', filePath, httpMethod, routePath, String(line)),
        method: httpMethod,
        path: routePath,
        framework: inferredFramework,
        handlerName,
        filePath,
        line,
        parameters: extractRouteParams(routePath),
        language: 'python',
      });
    } else if (methodAttr === 'route') {
      // Flask @app.route("/path", methods=["GET", "POST"])
      const methodsList: HttpMethod[] = [];
      for (const arg of nonNullNamedChildren(argsNode)) {
        if (arg.type === 'keyword_argument') {
          const kwName = arg.childForFieldName('name')?.text;
          const kwVal = arg.childForFieldName('value');
          if (kwName === 'methods' && kwVal && kwVal.type === 'list') {
            for (const item of nonNullNamedChildren(kwVal)) {
              if (item.type === 'string') {
                const upper = stripQuotes(item.text).toUpperCase() as HttpMethod;
                methodsList.push(upper);
              }
            }
          }
        }
      }
      if (methodsList.length === 0) {
        methodsList.push('GET');
      }
      for (const httpMethod of methodsList) {
        endpoints.push({
          id: createStableId('ep', filePath, httpMethod, routePath, String(line)),
          method: httpMethod,
          path: routePath,
          framework: 'flask',
          handlerName,
          filePath,
          line,
          parameters: extractRouteParams(routePath),
          language: 'python',
        });
      }
    }
  }

  return endpoints;
}

export class PythonParser implements LanguageParser {
  public readonly language = 'python' as const;
  public readonly supportedExtensions = PY_EXTENSIONS;
  private pythonLanguage: Language | null = null;
  private initPromise: Promise<Language> | null = null;

  canParse(filePath: string): boolean {
    return filePath.toLowerCase().endsWith('.py');
  }

  private async ensureLanguage(): Promise<Language> {
    if (this.pythonLanguage) return this.pythonLanguage;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        await Parser.init();
        const require = createRequire(import.meta.url);
        const wasmPath = require.resolve('tree-sitter-python/tree-sitter-python.wasm');
        const lang = await Language.load(wasmPath);
        this.pythonLanguage = lang;
        return lang;
      })();
    }
    return this.initPromise;
  }

  async parse(filePath: string, content: string): Promise<ParsedFileResult> {
    const normPath = normalizePath(filePath);
    const linesOfCode = content === '' ? 0 : content.split(/\r?\n/).length;
    const fileId = createStableId('file', normPath);

    const lang = await this.ensureLanguage();
    const parser = new Parser();
    parser.setLanguage(lang);
    const tree = parser.parse(content);

    if (!tree) {
      return {
        file: {
          id: fileId,
          path: normPath,
          language: 'python',
          sizeBytes: Buffer.byteLength(content, 'utf8'),
          linesOfCode,
          parseStatus: 'error',
          parseError: 'Tree-sitter failed to produce syntax tree',
        },
        functions: [],
        classes: [],
        endpoints: [],
        imports: [],
        warnings: ['Tree-sitter failed to produce syntax tree'],
      };
    }

    const warnings: string[] = [];
    const collectErrors = (node: SyntaxNode): void => {
      if (node.type === 'ERROR' || node.isMissing) {
        warnings.push(
          `Syntax error at line ${node.startPosition.row + 1}, column ${node.startPosition.column + 1}`,
        );
        return;
      }
      for (const child of nonNullChildren(node)) {
        collectErrors(child);
      }
    };
    if (tree.rootNode.hasError) {
      collectErrors(tree.rootNode);
    }

    const functions: FunctionInfo[] = [];
    const classes: ClassInfo[] = [];
    const endpoints: EndpointInfo[] = [];
    const imports: ImportInfo[] = [];
    const callSites: CallSiteInfo[] = [];
    const signals: CodeSignalInfo[] = [];

    const collectBodyCalls = (
      node: SyntaxNode,
      callerName: string,
      callerClassName?: string,
    ): void => {
      if (node.type === 'function_definition' || node.type === 'class_definition') {
        return;
      }
      if (node.type === 'call') {
        const fnNode = node.childForFieldName('function');
        const line = node.startPosition.row + 1;
        let calleeName: string | undefined;
        let receiver: string | undefined;
        if (fnNode?.type === 'identifier') {
          calleeName = fnNode.text;
        } else if (fnNode?.type === 'attribute') {
          calleeName = fnNode.childForFieldName('attribute')?.text;
          receiver = fnNode.childForFieldName('object')?.text;
        }
        if (calleeName) {
          callSites.push({
            callerName,
            callerClassName,
            calleeName,
            receiver,
            filePath: normPath,
            line,
          });
          for (const sig of classifyCallExpression(calleeName, receiver)) {
            signals.push({
              ...sig,
              functionName: callerName,
              className: callerClassName,
              filePath: normPath,
              line,
            });
          }
        }
      }
      for (const child of nonNullChildren(node)) {
        collectBodyCalls(child, callerName, callerClassName);
      }
    };

    const processFunctionNode = (
      fnNode: SyntaxNode,
      decoratorNodes: SyntaxNode[],
      className?: string,
    ): FunctionInfo => {
      const nameNode = fnNode.childForFieldName('name');
      const name = nameNode?.text ?? 'anonymous';
      const startLine = fnNode.startPosition.row + 1;
      const endLine = fnNode.endPosition.row + 1;
      const isAsync = fnNode.text.trimStart().startsWith('async ');
      const parameters = extractPythonParams(
        fnNode.childForFieldName('parameters'),
        Boolean(className),
      );
      const returnTypeNode = fnNode.childForFieldName('return_type');
      const returnType = returnTypeNode?.text;
      const bodyNode = fnNode.childForFieldName('body');
      const documentation = extractDocstring(bodyNode);
      const isExported = !name.startsWith('_');
      const decorators = decoratorNodes.map((d) => d.text.trim());

      const fnInfo: FunctionInfo = {
        id: createStableId(
          'fn',
          normPath,
          className ? `${className}.${name}` : name,
          String(startLine),
        ),
        name,
        language: 'python',
        filePath: normPath,
        startLine,
        endLine,
        parameters,
        returnType,
        isExported,
        isAsync,
        decorators,
        documentation,
        className,
        mcpCandidate: evaluateMcpCandidate({
          name,
          isExported,
          parameters,
          returnType,
          documentation,
          className,
        }),
      };

      if (!className && decoratorNodes.length > 0) {
        endpoints.push(...parseRouteDecorators(decoratorNodes, name, normPath));
      }

      for (const dec of decorators) {
        for (const sig of classifyDecorator(dec)) {
          signals.push({
            ...sig,
            functionName: name,
            className,
            filePath: normPath,
            line: startLine,
          });
        }
      }

      if (bodyNode) {
        for (const stmt of nonNullChildren(bodyNode)) {
          collectBodyCalls(stmt, name, className);
        }
      }

      return fnInfo;
    };

    const processClassNode = (clsNode: SyntaxNode, decoratorNodes: SyntaxNode[]): void => {
      const nameNode = clsNode.childForFieldName('name');
      const className = nameNode?.text ?? 'AnonymousClass';
      const startLine = clsNode.startPosition.row + 1;
      const endLine = clsNode.endPosition.row + 1;
      const decorators = decoratorNodes.map((d) => d.text.trim());
      const isExported = !className.startsWith('_');

      const extendsList: string[] = [];
      const superclassesNode = clsNode.childForFieldName('superclasses');
      if (superclassesNode) {
        for (const arg of nonNullNamedChildren(superclassesNode)) {
          extendsList.push(arg.text);
        }
      }

      const bodyNode = clsNode.childForFieldName('body');
      const documentation = extractDocstring(bodyNode);
      const properties: PropertyInfo[] = [];
      const methods: FunctionInfo[] = [];

      if (bodyNode) {
        for (const member of nonNullNamedChildren(bodyNode)) {
          if (member.type === 'function_definition') {
            const methodInfo = processFunctionNode(member, [], className);
            methods.push(methodInfo);
            functions.push(methodInfo);
          } else if (member.type === 'decorated_definition') {
            const mDecorators = nonNullNamedChildren(member).filter((c) => c.type === 'decorator');
            const mFn = nonNullNamedChildren(member).find((c) => c.type === 'function_definition');
            if (mFn) {
              const methodInfo = processFunctionNode(mFn, mDecorators, className);
              methods.push(methodInfo);
              functions.push(methodInfo);
            }
          } else if (member.type === 'expression_statement') {
            const assign = nonNullNamedChildren(member).find((c) => c.type === 'assignment');
            if (assign) {
              const left = assign.childForFieldName('left');
              const typeNode = assign.childForFieldName('type');
              if (left && left.type === 'identifier') {
                properties.push({
                  name: left.text,
                  type: typeNode?.text,
                  visibility: left.text.startsWith('__')
                    ? 'private'
                    : left.text.startsWith('_')
                      ? 'protected'
                      : 'public',
                });
              }
            }
          }
        }
      }

      classes.push({
        id: createStableId('cls', normPath, className, String(startLine)),
        name: className,
        language: 'python',
        filePath: normPath,
        startLine,
        endLine,
        properties,
        methods,
        extends: extendsList,
        implements: [],
        decorators,
        isExported,
        documentation,
      });
    };

    for (const child of nonNullNamedChildren(tree.rootNode)) {
      if (child.type === 'import_statement') {
        const line = child.startPosition.row + 1;
        for (const nameChild of nonNullNamedChildren(child)) {
          const modName =
            nameChild.type === 'aliased_import'
              ? (nameChild.childForFieldName('name')?.text ?? nameChild.text)
              : nameChild.text;
          imports.push({
            id: createStableId('imp', normPath, String(line), modName),
            source: modName,
            packageName: modName.split('.')[0],
            symbols: [modName],
            isRelative: false,
            isTypeOnly: false,
            filePath: normPath,
            line,
            language: 'python',
          });
        }
      } else if (child.type === 'import_from_statement') {
        const line = child.startPosition.row + 1;
        const modNode = child.childForFieldName('module_name');
        const source = modNode?.text ?? '';
        const isRelative = source.startsWith('.');
        const symbols: string[] = [];
        for (const n of nonNullNamedChildren(child)) {
          if (modNode && n.id === modNode.id) continue;
          if (n.type === 'dotted_name') {
            symbols.push(n.text);
          } else if (n.type === 'aliased_import') {
            symbols.push(n.childForFieldName('name')?.text ?? n.text);
          } else if (n.type === 'wildcard_import') {
            symbols.push('*');
          }
        }
        const cleanSource = source || '.';
        imports.push({
          id: createStableId('imp', normPath, String(line), cleanSource),
          source: cleanSource,
          packageName: isRelative ? undefined : cleanSource.split('.')[0],
          symbols,
          isRelative,
          isTypeOnly: false,
          filePath: normPath,
          line,
          language: 'python',
        });
      } else if (child.type === 'function_definition') {
        functions.push(processFunctionNode(child, []));
      } else if (child.type === 'class_definition') {
        processClassNode(child, []);
      } else if (child.type === 'decorated_definition') {
        const decs = nonNullNamedChildren(child).filter((c) => c.type === 'decorator');
        const fnDef = nonNullNamedChildren(child).find((c) => c.type === 'function_definition');
        const clsDef = nonNullNamedChildren(child).find((c) => c.type === 'class_definition');
        if (fnDef) {
          functions.push(processFunctionNode(fnDef, decs));
        } else if (clsDef) {
          processClassNode(clsDef, decs);
        }
      }
    }

    const hasError = tree.rootNode.hasError;
    tree.delete();
    parser.delete();

    return {
      file: {
        id: fileId,
        path: normPath,
        language: 'python',
        sizeBytes: Buffer.byteLength(content, 'utf8'),
        linesOfCode,
        parseStatus: hasError ? 'error' : 'success',
        parseError: hasError ? warnings[0] : undefined,
      },
      functions,
      classes,
      endpoints,
      imports,
      warnings,
      callSites,
      signals,
    };
  }
}
