# Troubleshooting

## Installation & Build Issues
- **`ERR_PNPM_IGNORED_BUILDS` for `tree-sitter-python@0.25.0`**:
  CodeForge uses `web-tree-sitter` WASM for Python parsing and does not need `tree-sitter-python`'s native build script. Ensure `allowBuilds: { tree-sitter-python: false }` is present in `pnpm-workspace.yaml` (already configured in the repository root).
- **`Cannot find module .../dist/index.js` or `dist/dev-runner.js`**:
  Run `pnpm build` from the repository root before running CLI commands or `pnpm --filter @codeforge/dashboard-api dev`.
- **PowerShell `&&` parser error**:
  Windows PowerShell 5.1 does not support `&&`. Run commands on separate lines or use `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`.

## CLI & MCP Generation Issues
- **`--out` directory already exists**:
  Pass `--force` to `codeforge generate` (or `codeforge init`) to overwrite existing generated files.
- **High-risk tool excluded from generated MCP server**:
  CodeForge excludes `high`-risk tools by default. Pass `--include-high-risk` only after reviewing the tool's risk classification. `critical` and `unknown` risk tools are always blocked.
- **External AI provider fails (`--provider openai|anthropic`)**:
  External AI calls require both `--allow-network-upload` and `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. Use `--provider mock` for offline testing.

## Testing & Docker Issues
- **30s test timeout under parallel CPU load on Windows**:
  Run `pnpm exec vitest run --maxWorkers=1 --testTimeout=60000`.
- **Docker daemon unavailable**:
  Start Docker Desktop / Docker Engine if testing real containers. Offline mocked Docker tests (`tests/docker-execution.test.ts`) do not require a running daemon.

## Dashboard & Authentication Issues
- **`NODE_ENV=production` refuses dev runner**:
  Expected behavior—`apps/dashboard-api/src/dev-runner.ts` is development-only.
- **Cannot decrypt persisted dev secrets after restart**:
  If `CODEFORGE_MASTER_KEY` was omitted, an ephemeral key was used. Set a persistent 32-byte `CODEFORGE_MASTER_KEY` before starting the dev runner.
- **`401 Unauthorized` or `403 Forbidden` in Dashboard**:
  Ensure you pasted the `cf_dev_...` token printed by `dashboard-api dev`, check that your role has the required RBAC permission, and check `TenantSecurityPolicy.allowedAuthMethods`.
