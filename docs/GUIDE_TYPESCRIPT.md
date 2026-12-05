# CodeForge Adoption Guide: TypeScript

This walkthrough demonstrates the end-to-end CodeForge workflow on the bundled TypeScript example project (`examples/typescript-project`). All steps below run 100% offline using the built CLI (`apps/cli/dist/index.js`).

## Prerequisites

```bash
pnpm install
pnpm build
```

## 1. Select and Inspect the Example Project

`examples/typescript-project` contains TypeScript source files (`src/math.service.ts` and `src/users.controller.ts`) and `package.json`.

To initialize CodeForge configuration in a fresh project (use `--force` if `.codeforge/config.json` already exists):

```bash
node apps/cli/dist/index.js init --path examples/typescript-project --force
```

Expected output: initializes `.codeforge/config.json` and `.codeforge/metadata.json`.

## 2. Scan the Project

Run the deterministic Phase 1/2 scanner:

```bash
node apps/cli/dist/index.js scan --path examples/typescript-project
```

Expected output:
- Reports detected TypeScript files, frameworks (with evidence), functions, classes, endpoints, and MCP tool candidates.
- Writes `.codeforge/manifest.json` (`schemaVersion: "1.0"`).

## 3. Review Project Information

Inspect the stored metadata and last scan summary:

```bash
node apps/cli/dist/index.js info --path examples/typescript-project
```

Use `--output json` for machine-readable output.

## 4. Run Code Intelligence & AI Enrichment

Run deterministic intelligence + offline mock AI enrichment (no network calls, no API key):

```bash
node apps/cli/dist/index.js analyze --path examples/typescript-project --ai --provider mock
```

To use an external AI provider instead, explicitly opt in with `--allow-network-upload` and set `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`:

```bash
node apps/cli/dist/index.js analyze --path examples/typescript-project --ai --provider openai --allow-network-upload
```

## 5. Generate a Standalone MCP Server

Generate a TypeScript MCP server project into a temporary output directory (high-risk tools are excluded unless `--include-high-risk` is passed):

```bash
node apps/cli/dist/index.js generate --path examples/typescript-project --out .tmp-mcp-ts --ai --provider mock --force
```

Expected output:
- Generates a standalone TypeScript MCP server under `.tmp-mcp-ts/` with `package.json`, `tsconfig.json`, `src/`, tool registrations, and input/output JSON Schemas.
- Reports approved and rejected/excluded tool counts.

## 6. Run Offline Tests

Run CodeForge's offline E2E, Draft 2020-12 schema, and mocked adapter test suite against the source project:

```bash
node apps/cli/dist/index.js test --path examples/typescript-project
```

Or validate an already generated MCP directory directly:

```bash
node apps/cli/dist/index.js test --generated .tmp-mcp-ts
```

## 7. Validate and Serve Locally

First validate local runtime configuration in dry-run mode:

```bash
node apps/cli/dist/index.js serve --mode local --path .tmp-mcp-ts --dry-run
```

Then start the MCP server over `stdio` (connect from any MCP-compatible client):

```bash
node apps/cli/dist/index.js serve --mode local --path .tmp-mcp-ts --transport stdio
```

When finished, remove `.tmp-mcp-ts` if you do not want to keep the temporary generated directory.
