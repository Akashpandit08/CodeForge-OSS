# CodeForge Publishing Readiness

This document defines the package publishing boundaries, metadata conventions, dependency graph, tarball verification results, and remaining pre-publication requirements for CodeForge.

> **Status**: Packages are prepared for future publishing (`pnpm pack` verified locally), but **no packages have been published to npm or any registry**.

## 1. Public vs. Private Package Decisions

### Publishable Public Packages (13)

| Package | Directory | Entry / Bin | Purpose |
| :--- | :--- | :--- | :--- |
| `@codeforge/shared` | `packages/shared` | `./dist/index.js` | Shared config, errors, logger, path/security helpers |
| `@codeforge/scanner` | `packages/scanner` | `./dist/index.js` | Recursive file discovery and filtering |
| `@codeforge/parser-typescript` | `packages/parsers/typescript` | `./dist/index.js` | TypeScript Compiler API AST parser |
| `@codeforge/parser-python` | `packages/parsers/python` | `./dist/index.js` | Tree-sitter WASM Python AST parser |
| `@codeforge/framework-detectors` | `packages/framework-detectors` | `./dist/index.js` | Evidence-based framework detection |
| `@codeforge/intelligence` | `packages/intelligence` | `./dist/index.js` | Call-graph, DB, auth, side-effect, and risk intelligence |
| `@codeforge/manifest` | `packages/manifest` | `./dist/index.js` | Zod-validated manifest schema and I/O |
| `@codeforge/ai-engine` | `packages/ai-engine` | `./dist/index.js` | Semantic AI analysis, descriptions, and Draft 2020-12 schemas |
| `@codeforge/mcp-generator` | `packages/mcp-generator` | `./dist/index.js` | Approval-gated MCP blueprints and TS/Python emitters |
| `@codeforge/core` | `packages/core` | `./dist/index.js` | Orchestration for `init`, `scan`, `analyze`, `generate`, `info` |
| `@codeforge/testing` | `packages/testing` | `./dist/index.js` | Offline schema, mocked adapter, and E2E testing engine |
| `@codeforge/runtime` | `packages/runtime` | `./dist/index.js` | Local `stdio` and hosted `streamable_http` runtimes |
| `@codeforge/cli` | `apps/cli` | `bin: codeforge` | Flagship CLI binary |

### Private Packages & Applications (3 + Root)

| Package | Directory | Reason Kept Private |
| :--- | :--- | :--- |
| `codeforge` | `.` | Monorepo root workspace container |
| `@codeforge/dashboard-api` | `apps/dashboard-api` | HTTP server application & local dev runner |
| `@codeforge/dashboard-web` | `apps/dashboard-web` | Vite-bundled React SPA |
| `@codeforge/hosting` | `packages/hosting` | Internal control-plane, gateway, RBAC, secrets, and audit engine tightly coupled to CodeForge's hosting architecture |

## 2. Package Dependency Graph

```text
@codeforge/shared
 ├── @codeforge/scanner
 ├── @codeforge/parser-typescript
 ├── @codeforge/parser-python
 ├── @codeforge/framework-detectors
 ├── @codeforge/intelligence ──▶ @codeforge/manifest ──▶ @codeforge/ai-engine ──▶ @codeforge/mcp-generator
 └── @codeforge/runtime

@codeforge/core
 ├── @codeforge/shared, scanner, parser-typescript, parser-python
 └── framework-detectors, intelligence, manifest, ai-engine, mcp-generator

@codeforge/testing ──▶ @codeforge/core, ai-engine, manifest, mcp-generator, shared
@codeforge/cli     ──▶ @codeforge/core, manifest, runtime, shared, testing
```

## 3. Metadata & Workspace Dependency Conventions

- All 13 publishable packages set:
  - `"private": false`
  - `"license": "MIT"` (matching root `LICENSE`)
  - `"engines": { "node": ">=20.0.0" }`
  - `"files": ["dist"]` (excludes `src/`, `tests/`, `examples/`, `.env*`, `.codeforge/`, and `tsconfig.json`)
  - `"type": "module"`, plus `description` and `keywords`
- Internal dependencies remain `"workspace:*"` in source `package.json` files so local monorepo development works unchanged. `pnpm pack` and `pnpm publish` automatically rewrite `"workspace:*"` to the resolved package version (`"0.1.0"`) inside generated tarballs.

## 4. Tarball & Isolated CLI Verification

- **`pnpm pack` on all 13 publishable packages**: Every tarball contained **4 files** (`dist/index.js`, `dist/index.d.ts`, `LICENSE`, `package.json`) with zero source, test, fixture, or `.env` files.
- **Rewritten Dependencies**: Inspected `package/package.json` inside `codeforge-cli-0.1.0.tgz` and confirmed all `@codeforge/*` `workspace:*` dependencies were rewritten to `"0.1.0"`.
- **Isolated Execution**: Extracted all 13 tarballs into an isolated temporary `node_modules` directory outside the monorepo (linking only third-party runtime dependencies) and verified `codeforge --help` and `codeforge scan` succeeded against a standalone TypeScript project.

## 5. License Review

- CodeForge is licensed under **MIT** (`LICENSE`).
- Production third-party dependencies (`pnpm licenses list --prod`):
  - **MIT**: `ajv`, `commander`, `fast-deep-equal`, `json-schema-traverse`, `react`, `react-dom`, `require-from-string`, `tree-sitter-python`, `web-tree-sitter`, `zod` (and transitive MIT helpers).
  - **Apache-2.0**: `@modelcontextprotocol/server`, `@modelcontextprotocol/core`, `typescript`.
  - **BSD-3-Clause**: `fast-uri`.
- All production dependencies use permissive licenses compatible with MIT; `Apache-2.0` attribution/NOTICE requirements should be preserved when redistributing binaries or bundles.

## 6. Remaining Blockers Before Actual Public Release

1. **Canonical Repository Metadata**: Add `"repository"`, `"homepage"`, and `"bugs"` URLs once the canonical public Git host URL is established.
2. **npm Organization / Scope Ownership**: Claim `@codeforge` on npm (or rename scope if unavailable) and configure 2FA / trusted publishing (OIDC) in CI.
3. **Online Registry Install Test**: Because this environment is offline (`ENOTFOUND registry.npmjs.org`), run a clean `npm install @codeforge/cli` test against a real or staging npm registry (e.g., Verdaccio) before publishing.
4. **Private Security Contact**: Configure a private vulnerability reporting channel in `SECURITY.md` and `CODE_OF_CONDUCT.md`.
