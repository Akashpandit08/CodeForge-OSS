# Contributing to CodeForge

Thank you for your interest in contributing to CodeForge.

## Repository Structure

CodeForge is a `pnpm` workspace monorepo (`pnpm-workspace.yaml`):

- `apps/` — End-user and server applications (`cli`, `dashboard-api`, `dashboard-web`)
- `packages/` — Core libraries (`shared`, `scanner`, `framework-detectors`, `manifest`, `intelligence`, `ai-engine`, `mcp-generator`, `testing`, `runtime`, `hosting`, `core`)
- `packages/parsers/` — Language AST parsers (`typescript`, `python`)
- `tests/` — Workspace-level integration, security, and end-to-end tests
- `examples/` — Sample TypeScript and Python projects used in walkthroughs and tests
- `docs/` — Architecture and usage documentation

## Prerequisites & Development Setup

- **Node.js**: `>= 20.0.0`
- **pnpm**: `>= 9.0.0` (`11.20.0` in CI)

```bash
pnpm install
pnpm build
```

## Build, Typecheck, Lint, and Test

Run the full verification pipeline before opening a pull request:

```bash
pnpm build       # Build all 16 workspace packages and apps
pnpm typecheck   # Run TypeScript typechecking across all packages
pnpm lint        # Run ESLint across the repository
pnpm test        # Run all Vitest suites
pnpm format:check
```

## Workspace Package Conventions

- Packages use ESM (`"type": "module"`) and `tsup` for bundling JS + `.d.ts` declarations (`apps/dashboard-web` uses Vite).
- Cross-package imports use `@codeforge/<package>` workspace dependencies (`"workspace:*"`).
- Runtime validation uses `zod`.
- Avoid duplicating logic across packages; place shared helpers in `@codeforge/shared`, `@codeforge/runtime`, or `@codeforge/hosting` as appropriate.
- Preserve existing comments and docstrings unless your change directly updates that behavior.

## Adding or Modifying a Package

1. Create or update the package under `packages/<name>` or `apps/<name>` matching existing `package.json` (`build`, `typecheck`, `lint` scripts) and `tsconfig.json` (extending `../../tsconfig.base.json`).
2. Export public APIs from `src/index.ts`.
3. Run `pnpm install`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test` to verify cross-package types and downstream consumers.

## Testing Expectations

- Add unit, integration, and security regression tests in `tests/` (or `apps/dashboard-web/tests/` for UI/client tests).
- Use temporary directories (`createTempProject` from `@codeforge/testing`) and clean them up in `finally` blocks.
- Keep tests offline and deterministic; use `MockProvider` / `MockHostingProvider` / injectable JWKS fetchers instead of requiring live external APIs or cloud accounts.

## Pull Request Expectations

- Keep changes focused and well-scoped.
- Ensure `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test` all pass with zero errors.
- Update relevant documentation in `docs/` or `README.md` when changing CLI flags, APIs, or security behavior.

## Security & Secret-Handling Rules

- **Never commit secrets**: Do not commit API keys, tokens, private keys, `.env` files, or `.codeforge/` runtime artifacts.
- **No hardcoded credentials**: Never hardcode fallback tokens or master encryption keys in source code or tests outside clearly isolated dummy test fixtures.
- **Redaction & validation**: All error messages, logs, and audit metadata must pass through `redactRuntimeText` / `containsSecretPattern` checks, and filesystem paths must be validated against traversal and symlink escapes.
- **Approval & confirmation gates**: Never auto-approve high-risk MCP tools or bypass destructive-action confirmation (`{ confirm: true }`).
