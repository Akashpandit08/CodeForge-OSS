# Development Guide

## Prerequisites

- Node.js 20+
- pnpm 9+

## Workspace Commands

```bash
pnpm install     # Install dependencies
pnpm build       # Build all packages & CLI with tsup
pnpm typecheck   # Run tsc --noEmit across all packages
pnpm lint        # Run ESLint
pnpm format      # Format files with Prettier
pnpm test        # Run Vitest test suite
```

## Adding a New Language Parser

1. Create a new package under `packages/parsers/<language>/`.
2. Implement `LanguageParser` from `@omneaxa/shared`.
3. Add the language ID to `SupportedLanguage` and `SupportedLanguageSchema` in `@omneaxa/shared`.
4. Register the parser in `ParserRegistry` inside `@omneaxa/core`.
5. Add unit and integration tests under `tests/`.
