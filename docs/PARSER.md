# Language Parsers

All parsers implement the `LanguageParser` interface from `@codeforge/shared`:

```ts
export interface LanguageParser {
  readonly language: SupportedLanguage;
  readonly supportedExtensions: readonly string[];
  canParse(filePath: string): boolean;
  parse(filePath: string, content: string): Promise<ParsedFileResult>;
}
```

## TypeScript Parser (`@codeforge/parser-typescript`)

- Uses the official `typescript` Compiler API (`ts.createSourceFile`).
- Supports `.ts`, `.tsx`, `.mts`, `.cts` (skips `.d.ts` ambient declarations).
- Extracts functions, arrow functions, classes, properties, methods, `extends`/`implements`, JSDoc comments, imports, and NestJS/Express/Fastify routes.
- Evaluates `mcpCandidate` hints based on export status, JSDoc presence, typed parameters, and explicit return types.

## Python Parser (`@codeforge/parser-python`)

- Uses `web-tree-sitter` with the `tree-sitter-python` WebAssembly grammar.
- Supports `.py` files with zero native C++ addon compilation.
- Extracts `def`/`async def` functions, parameters, type/return annotations, decorators, docstrings, classes, inheritance, properties, imports, and FastAPI/Flask routes.
