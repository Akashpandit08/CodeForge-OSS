# Getting Started with CodeForge

This beginner-friendly tutorial walks you through the complete CodeForge workflow—from installing dependencies to scanning a project, generating MCP tools with the offline `mock` AI provider, running tests, validating local runtime execution, and starting the Dashboard.

> **Offline Guarantee**: Every command in this tutorial runs 100% locally. Using `--provider mock` performs deterministic offline enrichment and **never** makes external AI network calls.

```mermaid
flowchart LR
    Install["1. Install & Build"] --> Init["2. Init & Scan"]
    Init --> Info["3. Info & Analyze"]
    Info --> Gen["4. Generate MCP Server"]
    Gen --> Test["5. Run Offline Tests"]
    Test --> Serve["6. Serve Locally / Dashboard"]
```

A new developer moves linearly through six stages: building the workspace, scanning a project to produce a manifest, analyzing code intelligence, generating a standalone MCP server, verifying it offline, and finally serving it locally or inspecting it in the Dashboard.

---

## Step 1: Install and Build CodeForge

```bash
pnpm install
pnpm build
```

- **Expected result**: All 16 workspace packages and apps build into `dist/` directories.
- **Next**: Verify the CLI runs with `node apps/cli/dist/index.js --help`.

## Step 2: Select an Example Project

CodeForge ships with two example projects:
- `examples/typescript-project` (NestJS / Express TypeScript API)
- `examples/python-project` (FastAPI Python API)

We will use `examples/typescript-project` in the steps below (see [Python Walkthrough](GUIDE_PYTHON.md) for Python).

## Step 3: Initialize CodeForge

```bash
node apps/cli/dist/index.js init --path examples/typescript-project --force
```

- **Simple explanation**: Creates `.codeforge/config.json` and `.codeforge/metadata.json` (`--force` refreshes existing configuration).
- **Expected result**: Prints initialization paths for `example-ts-api`.

## Step 4: Scan the Project

```bash
node apps/cli/dist/index.js scan --path examples/typescript-project
```

- **Simple explanation**: Discovers source files, parses ASTs, detects frameworks, and writes `.codeforge/manifest.json`.
- **Expected result**: Reports detected languages (`typescript`), frameworks (`NestJS`, `Express`), functions, endpoints, and MCP candidates.

## Step 5: Inspect Project Information

```bash
node apps/cli/dist/index.js info --path examples/typescript-project
```

- **Simple explanation**: Reads `.codeforge/metadata.json` and `.codeforge/manifest.json` without re-scanning.
- **Expected result**: Displays a formatted summary of the last scan.

## Step 6: Analyze the Code (with Offline Mock AI)

```bash
node apps/cli/dist/index.js analyze --path examples/typescript-project --ai --provider mock
```

- **Simple explanation**: Runs Phase 1/2 code intelligence plus deterministic offline mock AI enrichment (`--provider mock` makes zero network calls).
- **Expected result**: Reports enriched tool specs and updates `.codeforge/manifest.json` and `.codeforge/ai-cache.json`.

## Step 7: Generate MCP Tools

```bash
node apps/cli/dist/index.js generate --path examples/typescript-project --out .tmp-mcp-ts --ai --provider mock --force
```

- **Simple explanation**: Generates a standalone TypeScript MCP server project in `.tmp-mcp-ts/` while excluding high-risk and critical tools by default.
- **Expected result**: Prints approved/rejected tool counts and writes 11 files into `.tmp-mcp-ts/`.

## Step 8: Understand Generated Files

Inside `.tmp-mcp-ts/`, CodeForge creates:
- `package.json` and `tsconfig.json` — Standalone TypeScript MCP server configuration.
- `src/` — Tool handlers, Draft 2020-12 Ajv input validation schemas, security middleware, and `stdio` MCP server entrypoint.

## Step 9: Run Project Tests

```bash
node apps/cli/dist/index.js test --path examples/typescript-project
```

- **Simple explanation**: Runs offline E2E, Draft 2020-12 schema, and mocked adapter tests on the source project.
- **Expected result**: Prints `Overall Status: PASSED` with category counts (`adapter`, `schema`, `security`, `end_to_end`, etc.).

## Step 10: Run Generated-Tool Tests

```bash
node apps/cli/dist/index.js test --generated .tmp-mcp-ts
```

- **Simple explanation**: Validates the generated MCP project directory directly.
- **Expected result**: Prints `Overall Status: PASSED` and `Project Valid: yes`.

## Step 11: Validate Local Runtime Configuration

```bash
node apps/cli/dist/index.js serve --mode local --path .tmp-mcp-ts --dry-run
```

- **Simple explanation**: Validates local `stdio` runtime configuration without starting a blocking server loop. To actually serve over `stdio`, omit `--dry-run`.
- **Expected result**: Prints `Validated "local" runtime configuration (--dry-run).`

## Step 12: Start the Dashboard

Open two terminals in the repository root:

```bash
# Terminal 1: Dashboard API dev runner (http://127.0.0.1:4310)
pnpm --filter @codeforge/dashboard-api dev

# Terminal 2: Dashboard Web UI (http://127.0.0.1:5173)
pnpm --filter @codeforge/dashboard-web dev
```

- **Expected result**: Copy the `cf_dev_...` bearer token printed in Terminal 1, open `http://127.0.0.1:5173`, and sign in. See [Dashboard Guide](DASHBOARD_GUIDE.md) for a full walkthrough.
