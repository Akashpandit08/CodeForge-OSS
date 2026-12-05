import path from 'node:path';
import ts from 'typescript';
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

const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'] as const;

const NEST_HTTP_DECORATORS: Record<string, HttpMethod> = {
  Get: 'GET',
  Post: 'POST',
  Put: 'PUT',
  Patch: 'PATCH',
  Delete: 'DELETE',
  Options: 'OPTIONS',
  Head: 'HEAD',
  All: 'ALL',
};

const EXPRESS_FASTIFY_METHODS: Record<string, HttpMethod> = {
  get: 'GET',
  post: 'POST',
  put: 'PUT',
  patch: 'PATCH',
  delete: 'DELETE',
  options: 'OPTIONS',
  head: 'HEAD',
  all: 'ALL',
};

function getScriptKind(filePath: string): ts.ScriptKind {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  return ts.ScriptKind.TS;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === kind));
}

function getDecorators(node: ts.Node): ts.Decorator[] {
  if (!ts.canHaveDecorators(node)) return [];
  return [...(ts.getDecorators(node) ?? [])];
}

function formatDecorator(decorator: ts.Decorator, sourceFile: ts.SourceFile): string {
  return `@${decorator.expression.getText(sourceFile)}`;
}

function getDecoratorNameAndArgs(
  decorator: ts.Decorator,
  sourceFile: ts.SourceFile,
): { name: string; firstStringArg?: string } {
  const expr = decorator.expression;
  if (ts.isCallExpression(expr)) {
    const name = expr.expression.getText(sourceFile);
    const firstArg = expr.arguments[0];
    const firstStringArg =
      firstArg && ts.isStringLiteralLike(firstArg) ? firstArg.text : undefined;
    return { name, firstStringArg };
  }
  return { name: expr.getText(sourceFile) };
}

function getJSDocText(node: ts.Node, sourceFile: ts.SourceFile): string | undefined {
  const jsDocs = ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc);
  if (jsDocs.length === 0) return undefined;
  const parts = jsDocs
    .map((doc) => {
      if (typeof doc.comment === 'string') return doc.comment.trim();
      if (Array.isArray(doc.comment)) {
        return doc.comment
          .map((part) => part.getText(sourceFile))
          .join('')
          .trim();
      }
      return '';
    })
    .filter(Boolean);
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function extractParameters(
  params: ts.NodeArray<ts.ParameterDeclaration>,
  sourceFile: ts.SourceFile,
): ParameterInfo[] {
  return params.map((param) => ({
    name: param.name.getText(sourceFile),
    type: param.type ? param.type.getText(sourceFile) : undefined,
    optional: Boolean(param.questionToken || param.initializer),
    defaultValue: param.initializer ? param.initializer.getText(sourceFile) : undefined,
  }));
}

function extractRouteParams(routePath: string): string[] {
  const matches = routePath.matchAll(/:([a-zA-Z0-9_]+)/g);
  return [...matches].map((m) => m[1]!).filter(Boolean);
}

function normalizeRoutePath(prefix: string, subPath: string): string {
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '');
  const cleanSub = subPath.replace(/^\/+|\/+$/g, '');
  const combined = [cleanPrefix, cleanSub].filter(Boolean).join('/');
  return `/${combined}`;
}

function extractPackageName(source: string): string | undefined {
  if (source.startsWith('.') || source.startsWith('/')) return undefined;
  if (source.startsWith('@')) {
    const parts = source.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : source;
  }
  return source.split('/')[0];
}

function evaluateMcpCandidate(fn: {
  name: string;
  isExported: boolean;
  parameters: ParameterInfo[];
  returnType?: string;
  documentation?: string;
  className?: string;
}): McpCandidateHint | undefined {
  if (!fn.isExported && !fn.className) return undefined;
  if (fn.name === 'constructor' || fn.name.startsWith('_')) return undefined;

  let score = 0.3;
  const reasons: string[] = [];

  if (fn.isExported) {
    score += 0.2;
    reasons.push('exported symbol');
  }
  if (fn.documentation) {
    score += 0.25;
    reasons.push('has JSDoc documentation');
  }
  if (fn.parameters.every((p) => Boolean(p.type))) {
    score += 0.15;
    reasons.push('typed parameters');
  }
  if (fn.returnType) {
    score += 0.1;
    reasons.push('explicit return type');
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

export class TypeScriptParser implements LanguageParser {
  public readonly language = 'typescript' as const;
  public readonly supportedExtensions = TS_EXTENSIONS;

  canParse(filePath: string): boolean {
    const lower = filePath.toLowerCase();
    if (lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts')) {
      return false;
    }
    return TS_EXTENSIONS.some((ext) => lower.endsWith(ext));
  }

  async parse(filePath: string, content: string): Promise<ParsedFileResult> {
    const normPath = normalizePath(filePath);
    const linesOfCode = content === '' ? 0 : content.split(/\r?\n/).length;
    const fileId = createStableId('file', normPath);

    const sourceFile = ts.createSourceFile(
      normPath,
      content,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(normPath),
    );

    // TypeScript exposes parseDiagnostics internally on SourceFile
    const parseDiagnostics =
      (sourceFile as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];

    const warnings: string[] = parseDiagnostics.map((diag) => {
      const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
      const pos = diag.start !== undefined ? sourceFile.getLineAndCharacterOfPosition(diag.start) : null;
      const loc = pos ? `line ${pos.line + 1}` : 'unknown location';
      return `Syntax diagnostic at ${loc}: ${msg}`;
    });

    const functions: FunctionInfo[] = [];
    const classes: ClassInfo[] = [];
    const endpoints: EndpointInfo[] = [];
    const imports: ImportInfo[] = [];
    const callSites: CallSiteInfo[] = [];
    const signals: CodeSignalInfo[] = [];

    const getLine = (pos: number): number =>
      sourceFile.getLineAndCharacterOfPosition(pos).line + 1;

    interface ScopeContext {
      functionName?: string;
      className?: string;
    }

    const visit = (node: ts.Node, scope: ScopeContext): void => {
      let nextScope = scope;
      // 1. Imports
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const source = node.moduleSpecifier.text;
        const symbols: string[] = [];
        const clause = node.importClause;
        if (clause) {
          if (clause.name) symbols.push(clause.name.text);
          if (clause.namedBindings) {
            if (ts.isNamespaceImport(clause.namedBindings)) {
              symbols.push(`* as ${clause.namedBindings.name.text}`);
            } else if (ts.isNamedImports(clause.namedBindings)) {
              for (const el of clause.namedBindings.elements) {
                symbols.push(el.name.text);
              }
            }
          }
        }
        const line = getLine(node.getStart(sourceFile));
        imports.push({
          id: createStableId('imp', normPath, String(line), source),
          source,
          packageName: extractPackageName(source),
          symbols,
          isRelative: source.startsWith('.'),
          isTypeOnly: Boolean(clause?.isTypeOnly),
          filePath: normPath,
          line,
          language: 'typescript',
        });
      }

      // 2. Top-level Function Declarations
      if (ts.isFunctionDeclaration(node) && node.name) {
        const name = node.name.text;
        nextScope = { functionName: name, className: scope.className };
        const startLine = getLine(node.getStart(sourceFile));
        const endLine = getLine(node.getEnd());
        const parameters = extractParameters(node.parameters, sourceFile);
        const returnType = node.type ? node.type.getText(sourceFile) : undefined;
        const isExported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        const isAsync = hasModifier(node, ts.SyntaxKind.AsyncKeyword);
        const documentation = getJSDocText(node, sourceFile);

        functions.push({
          id: createStableId('fn', normPath, name, String(startLine)),
          name,
          language: 'typescript',
          filePath: normPath,
          startLine,
          endLine,
          parameters,
          returnType,
          isExported,
          isAsync,
          decorators: getDecorators(node).map((d) => formatDecorator(d, sourceFile)),
          documentation,
          mcpCandidate: evaluateMcpCandidate({
            name,
            isExported,
            parameters,
            returnType,
            documentation,
          }),
        });
      }

      // 3. Arrow functions / Function expressions assigned to variables
      if (ts.isVariableStatement(node)) {
        const isExported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        const statementDoc = getJSDocText(node, sourceFile);
        for (const decl of node.declarationList.declarations) {
          if (
            ts.isIdentifier(decl.name) &&
            decl.initializer &&
            (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
          ) {
            const fnExpr = decl.initializer;
            const name = decl.name.text;
            nextScope = { functionName: name, className: scope.className };
            const startLine = getLine(decl.getStart(sourceFile));
            const endLine = getLine(decl.getEnd());
            const parameters = extractParameters(fnExpr.parameters, sourceFile);
            const returnType = fnExpr.type ? fnExpr.type.getText(sourceFile) : undefined;
            const isAsync = hasModifier(fnExpr, ts.SyntaxKind.AsyncKeyword);

            functions.push({
              id: createStableId('fn', normPath, name, String(startLine)),
              name,
              language: 'typescript',
              filePath: normPath,
              startLine,
              endLine,
              parameters,
              returnType,
              isExported,
              isAsync,
              decorators: [],
              documentation: statementDoc,
              mcpCandidate: evaluateMcpCandidate({
                name,
                isExported,
                parameters,
                returnType,
                documentation: statementDoc,
              }),
            });
          }
        }
      }

      // 4. Classes (and NestJS Controller routes)
      if (ts.isClassDeclaration(node) && node.name) {
        const className = node.name.text;
        nextScope = { functionName: scope.functionName, className };
        const startLine = getLine(node.getStart(sourceFile));
        const endLine = getLine(node.getEnd());
        const isExported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        const classDecorators = getDecorators(node);
        const decoratorStrings = classDecorators.map((d) => formatDecorator(d, sourceFile));
        for (const decStr of decoratorStrings) {
          for (const sig of classifyDecorator(decStr)) {
            signals.push({
              ...sig,
              className,
              filePath: normPath,
              line: startLine,
            });
          }
        }
        const documentation = getJSDocText(node, sourceFile);

        let controllerPrefix: string | undefined;
        for (const dec of classDecorators) {
          const { name, firstStringArg } = getDecoratorNameAndArgs(dec, sourceFile);
          if (name === 'Controller') {
            controllerPrefix = firstStringArg ?? '';
          }
        }

        const extendsList: string[] = [];
        const implementsList: string[] = [];
        for (const clause of node.heritageClauses ?? []) {
          const typeNames = clause.types.map((t) => t.expression.getText(sourceFile));
          if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
            extendsList.push(...typeNames);
          } else if (clause.token === ts.SyntaxKind.ImplementsKeyword) {
            implementsList.push(...typeNames);
          }
        }

        const properties: PropertyInfo[] = [];
        const methods: FunctionInfo[] = [];

        for (const member of node.members) {
          if (ts.isPropertyDeclaration(member) && member.name) {
            const visibility = hasModifier(member, ts.SyntaxKind.PrivateKeyword)
              ? 'private'
              : hasModifier(member, ts.SyntaxKind.ProtectedKeyword)
                ? 'protected'
                : 'public';
            properties.push({
              name: member.name.getText(sourceFile),
              type: member.type ? member.type.getText(sourceFile) : undefined,
              visibility,
              isStatic: hasModifier(member, ts.SyntaxKind.StaticKeyword),
              isReadonly: hasModifier(member, ts.SyntaxKind.ReadonlyKeyword),
            });
          } else if (ts.isMethodDeclaration(member) && member.name) {
            const methodName = member.name.getText(sourceFile);
            const mStart = getLine(member.getStart(sourceFile));
            const mEnd = getLine(member.getEnd());
            const mParams = extractParameters(member.parameters, sourceFile);
            const mReturn = member.type ? member.type.getText(sourceFile) : undefined;
            const mAsync = hasModifier(member, ts.SyntaxKind.AsyncKeyword);
            const mDecorators = getDecorators(member);
            const mDoc = getJSDocText(member, sourceFile);

            const methodInfo: FunctionInfo = {
              id: createStableId('fn', normPath, `${className}.${methodName}`, String(mStart)),
              name: methodName,
              language: 'typescript',
              filePath: normPath,
              startLine: mStart,
              endLine: mEnd,
              parameters: mParams,
              returnType: mReturn,
              isExported,
              isAsync: mAsync,
              decorators: mDecorators.map((d) => formatDecorator(d, sourceFile)),
              documentation: mDoc,
              className,
              mcpCandidate: evaluateMcpCandidate({
                name: methodName,
                isExported,
                parameters: mParams,
                returnType: mReturn,
                documentation: mDoc,
                className,
              }),
            };

            methods.push(methodInfo);
            functions.push(methodInfo);

            for (const decStr of methodInfo.decorators) {
              for (const sig of classifyDecorator(decStr)) {
                signals.push({
                  ...sig,
                  functionName: methodName,
                  className,
                  filePath: normPath,
                  line: mStart,
                });
              }
            }

            // NestJS route decorators on methods
            if (controllerPrefix !== undefined) {
              for (const dec of mDecorators) {
                const { name: decName, firstStringArg } = getDecoratorNameAndArgs(dec, sourceFile);
                const httpMethod = NEST_HTTP_DECORATORS[decName];
                if (httpMethod) {
                  const fullPath = normalizeRoutePath(controllerPrefix, firstStringArg ?? '');
                  endpoints.push({
                    id: createStableId('ep', normPath, httpMethod, fullPath, String(mStart)),
                    method: httpMethod,
                    path: fullPath,
                    framework: 'nestjs',
                    controllerName: className,
                    handlerName: methodName,
                    filePath: normPath,
                    line: mStart,
                    parameters: extractRouteParams(fullPath),
                    language: 'typescript',
                  });
                }
              }
            }
          }
        }

        classes.push({
          id: createStableId('cls', normPath, className, String(startLine)),
          name: className,
          language: 'typescript',
          filePath: normPath,
          startLine,
          endLine,
          properties,
          methods,
          extends: extendsList,
          implements: implementsList,
          decorators: decoratorStrings,
          isExported,
          documentation,
        });
      }

      // 5. Method scope tracking for class methods
      if (ts.isMethodDeclaration(node) && node.name) {
        nextScope = {
          functionName: node.name.getText(sourceFile),
          className: scope.className,
        };
      }

      // 6. Call sites & static signals
      if (ts.isCallExpression(node)) {
        const callLine = getLine(node.getStart(sourceFile));
        let calleeName: string | undefined;
        let receiver: string | undefined;

        if (ts.isIdentifier(node.expression)) {
          calleeName = node.expression.text;
        } else if (ts.isPropertyAccessExpression(node.expression)) {
          calleeName = node.expression.name.text;
          receiver = node.expression.expression.getText(sourceFile);
        }

        if (calleeName) {
          callSites.push({
            callerName: scope.functionName,
            callerClassName: scope.className,
            calleeName,
            receiver,
            filePath: normPath,
            line: callLine,
          });
          for (const sig of classifyCallExpression(calleeName, receiver)) {
            signals.push({
              ...sig,
              functionName: scope.functionName,
              className: scope.className,
              filePath: normPath,
              line: callLine,
            });
          }
        }
      } else if (ts.isNewExpression(node) && node.expression.getText(sourceFile) === 'Function') {
        const callLine = getLine(node.getStart(sourceFile));
        signals.push({
          kind: 'unsafe',
          pattern: 'new Function',
          detail: 'Dynamic code execution via new Function()',
          functionName: scope.functionName,
          className: scope.className,
          filePath: normPath,
          line: callLine,
        });
      }

      // 7. Express / Fastify route call expressions: app.get('/path', handler)
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const receiver = node.expression.expression.getText(sourceFile).toLowerCase();
        const methodName = node.expression.name.text.toLowerCase();
        const line = getLine(node.getStart(sourceFile));

        const httpMethod = EXPRESS_FASTIFY_METHODS[methodName];
        if (httpMethod && node.arguments.length >= 2) {
          const firstArg = node.arguments[0];
          if (firstArg && ts.isStringLiteralLike(firstArg)) {
            const routePath = firstArg.text;
            const lastArg = node.arguments[node.arguments.length - 1];
            const handlerName =
              lastArg && ts.isIdentifier(lastArg)
                ? lastArg.text
                : lastArg && ts.isPropertyAccessExpression(lastArg)
                  ? lastArg.getText(sourceFile)
                  : 'anonymous';
            const inferredFramework: FrameworkId | undefined = receiver.includes('fastify')
              ? 'fastify'
              : receiver.includes('app') || receiver.includes('router')
                ? 'express'
                : undefined;

            endpoints.push({
              id: createStableId('ep', normPath, httpMethod, routePath, String(line)),
              method: httpMethod,
              path: routePath,
              framework: inferredFramework,
              handlerName,
              filePath: normPath,
              line,
              parameters: extractRouteParams(routePath),
              language: 'typescript',
            });
          }
        } else if (methodName === 'route' && node.arguments.length === 1) {
          const arg0 = node.arguments[0];
          if (arg0 && ts.isObjectLiteralExpression(arg0)) {
            let methodVal: HttpMethod | undefined;
            let urlVal: string | undefined;
            let handlerVal = 'anonymous';
            for (const prop of arg0.properties) {
              if (!ts.isPropertyAssignment(prop)) continue;
              const propName = prop.name.getText(sourceFile);
              if (propName === 'method' && ts.isStringLiteralLike(prop.initializer)) {
                const upper = prop.initializer.text.toUpperCase() as HttpMethod;
                methodVal = upper;
              } else if (
                (propName === 'url' || propName === 'path') &&
                ts.isStringLiteralLike(prop.initializer)
              ) {
                urlVal = prop.initializer.text;
              } else if (propName === 'handler') {
                handlerVal = ts.isIdentifier(prop.initializer)
                  ? prop.initializer.text
                  : 'anonymous';
              }
            }
            if (methodVal && urlVal) {
              endpoints.push({
                id: createStableId('ep', normPath, methodVal, urlVal, String(line)),
                method: methodVal,
                path: urlVal,
                framework: 'fastify',
                handlerName: handlerVal,
                filePath: normPath,
                line,
                parameters: extractRouteParams(urlVal),
                language: 'typescript',
              });
            }
          }
        }
      }

      ts.forEachChild(node, (child) => visit(child, nextScope));
    };

    visit(sourceFile, {});

    return {
      file: {
        id: fileId,
        path: normPath,
        language: 'typescript',
        sizeBytes: Buffer.byteLength(content, 'utf8'),
        linesOfCode,
        parseStatus: parseDiagnostics.length > 0 ? 'error' : 'success',
        parseError: parseDiagnostics.length > 0 ? warnings[0] : undefined,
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
