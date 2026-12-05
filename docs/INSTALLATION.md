# CodeForge Installation Guide

> **Installation Path**: CodeForge packages are **not yet published to the public npm registry**. Installing and building from the source repository is currently the verified installation path.

## Prerequisites

- **Node.js**: `>= 20.0.0` (verified on Node.js `v24.18.0` and CI Node `20`)
- **pnpm**: `>= 9.0.0` (workspace tested with `pnpm` `11.20.0`)
- **Git**: Any recent version
- **Optional**: Python 3 on `PATH` if executing generated Python bridge tools at runtime; Docker daemon if running real container hosting.

## Windows (PowerShell) Installation

```powershell
# 1. Enter the CodeForge repository directory
cd D:\xampp\htdocs\CodeForge

# 2. Install workspace dependencies
pnpm install

# 3. Build all 16 workspace packages and apps
pnpm build
```

## Linux / macOS Installation

```bash
# 1. Enter the CodeForge repository directory
cd /path/to/CodeForge

# 2. Install workspace dependencies
pnpm install

# 3. Build all 16 workspace packages and apps
pnpm build
```

## Verification Commands

Run these commands from the repository root to verify your installation:

```bash
pnpm typecheck
pnpm lint
pnpm test
```

> **Note for Windows**: If `pnpm test` encounters 30-second subprocess timeouts under heavy parallel CPU load, run sequentially with a 60-second timeout:
> ```bash
> pnpm exec vitest run --maxWorkers=1 --testTimeout=60000
> ```

## Running the CLI

After `pnpm build`, invoke the built CLI directly:

```bash
node apps/cli/dist/index.js --help
```

## Starting the Local Dashboard

After `pnpm build`, start the Dashboard API and Web UI in two terminals:

```bash
# Terminal 1: Dashboard API dev runner (http://127.0.0.1:4310)
pnpm --filter @codeforge/dashboard-api dev

# Terminal 2: Dashboard Web UI (http://127.0.0.1:5173)
pnpm --filter @codeforge/dashboard-web dev
```

## Common Installation Problems

1. **`ERR_PNPM_IGNORED_BUILDS` on `tree-sitter-python@0.25.0`**:
   - CodeForge's root `pnpm-workspace.yaml` sets `allowBuilds: { tree-sitter-python: false }` because `web-tree-sitter` WASM parsing does not require native compilation. Keep this setting if installing in a `pnpm` v11 workspace.
2. **`dist/index.js` or `dist/dev-runner.js` not found**:
   - Run `pnpm build` before invoking `node apps/cli/dist/index.js` or `pnpm --filter @codeforge/dashboard-api dev`.
3. **PowerShell `&&` syntax error in Windows PowerShell 5.1**:
   - Windows PowerShell 5.1 does not support `&&`. Run commands on separate lines or use `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`.
