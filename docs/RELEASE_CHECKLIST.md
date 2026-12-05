# CodeForge Release Readiness Checklist

This checklist separates capabilities that have been **verified locally** in this workspace from requirements that **depend on external infrastructure** before a public or production release.

## 1. Verified Locally

### Build, Typecheck, Lint & Automated Tests
- [x] `pnpm install` across all 17 workspace projects (`pnpm` `11.20.0`, Node.js `>=20.0.0`).
- [x] `pnpm build` across all 16 buildable packages and apps (`apps/*`, `packages/*`, `packages/parsers/*`).
- [x] `pnpm typecheck` (`tsc --noEmit`) across all 16 packages and apps.
- [x] `pnpm lint` (`eslint .`) with 0 errors and 0 warnings.
- [x] `pnpm test` across all 35 test files (132 tests).

### TypeScript & Python End-to-End Workflows
- [x] TypeScript workflow (`examples/typescript-project`): `init`, `scan`, `info`, `analyze --ai --provider mock`, `generate --ai --provider mock`, `test --path`, `test --generated`, `serve --mode local --dry-run`, and live `stdio` MCP server execution (`tests/local-runtime.test.ts`, `tests/mcp-emitter.test.ts`).
- [x] Python workflow (`examples/python-project`): `init`, `scan --language python`, `info`, `analyze --ai --provider mock`, `generate --ai --provider mock`, `test --path`, `test --generated`, `serve --mode local --dry-run`, and Python bridge compilation/testing (`tests/mcp-python-bridge.test.ts`).
- [x] Negative CLI failure scenarios: non-existent `--path` (exit `1`), unsupported local `--transport` (exit `1`), external AI provider without `--allow-network-upload` (exit `1`), and secret pattern redaction in CLI error output.

### Packaging & Isolated CLI Verification
- [x] Public/private package boundaries: 13 publishable packages (`"private": false`, `license: "MIT"`, `engines: { "node": ">=20.0.0" }`, `files: ["dist"]`); `codeforge` root, `@omneaxa/dashboard-api`, `@omneaxa/dashboard-web`, and `@omneaxa/hosting` kept `"private": true`.
- [x] `pnpm pack` verified on all 13 publishable packages (4 files per tarball, `"workspace:*"` rewritten to `"0.1.0"`, zero `src/`, `tests/`, `examples/`, or `.env*`).
- [x] Genuine offline `pnpm install` of `@omneaxa/codeforge-cli` + 12 internal tarballs into an isolated temporary project (using `D:\.pnpm-store\v11` and `allowBuilds: { tree-sitter-python: false }`), followed by `codeforge --help`, TypeScript `scan`, and Python `scan`.
- [x] ESM `import()` verification of all 12 library `dist/index.js` entry points.

### Dashboard, Enterprise Security & Hosted Gateway (Local/Mocked)
- [x] Local Dashboard API dev runner (`pnpm --filter @omneaxa/dashboard-api dev`) + Vite Web dev server `/api` proxy smoke test (`apps/dashboard-web/tests/dashboard-web.test.ts`), including `NODE_ENV=production` refusal and loopback-only binding.
- [x] RBAC (`owner`, `admin`, `operator`, `developer`, `viewer`), organizations, teams, and header-spoofing rejection (`tests/rbac-access-control.test.ts`).
- [x] OIDC/JWT (`RS256`/`ES256`, `iss`/`aud`/`exp`/`nbf`, JWKS `kid` rotation), `cf_live_` API key creation/rotation/revocation, and `RevocationStore` enforcement across `DashboardApiServer` and `HostedGatewayServer` (`tests/enterprise-auth-revocation.test.ts`).
- [x] AES-256-GCM `EncryptedFileSecretStore` (write-only API, metadata-only retrieval, tampering rejection, versioning) and `TenantSecurityPolicy` enforcement (`tests/secrets-security-policy.test.ts`).
- [x] Append-only `SecurityAuditLog`, `GET /api/audit/events` filtering/pagination, secret redaction, and full enterprise E2E workflow (`tests/enterprise-e2e-audit.test.ts`).
- [x] Mocked Docker build-context/isolation validation (`tests/docker-execution.test.ts`) and hosted control-plane/recovery (`tests/hosting-control-plane.test.ts`, `tests/hosting-e2e-verification.test.ts`).

### Workspace & Documentation Hygiene
- [x] Zero `.env*` files or secrets committed; `.gitignore` verified; `examples/` unmodified.
- [x] Internal markdown links verified across `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `docs/GUIDE_TYPESCRIPT.md`, `docs/GUIDE_PYTHON.md`, `docs/DASHBOARD.md`, `docs/ENTERPRISE_SECURITY.md`, and `docs/PUBLISHING_READINESS.md`.
- [x] Phase 9 checkpoint intact (`8a57ca0954042211c850d13c0cc6fd5e14172c16`, tag `phase-9-enterprise-security-complete`).

## 2. Requires External Infrastructure (Not Yet Verified)

- [ ] **Public npm Registry Installation**: Publishing to npm and running `npm install -g @omneaxa/codeforge-cli` / `npx @omneaxa/codeforge-cli` against a live online registry (blocked in this offline environment).
- [ ] **Real Container Execution (Docker Daemon)**: Live container startup, non-root execution, read-only rootfs, dropped capabilities, and resource/network enforcement against a running Docker daemon (Docker daemon was not running in this environment).
- [ ] **Real OIDC Identity Provider**: Live JWKS fetching and token issuance from an enterprise OIDC IdP (`jwksUri`) rather than injectable test JWKS.
- [ ] **TLS & Production Ingress**: HTTPS termination, reverse proxy, rate limiting, and CSRF/CORS hardening at the edge.
- [ ] **Durable Shared Databases & Revocation Stores**: Replacing single-node `FileHostingStore`, `FileSecurityAuditLog`, and `InMemoryRevocationStore` for multi-replica deployments.
- [ ] **Managed KMS / HSM**: External envelope key wrapping and automated key rotation for `CODEFORGE_MASTER_KEY`.
- [ ] **Private Security & COC Reporting Channels**: Configuring dedicated private reporting emails/portals in `SECURITY.md` and `CODE_OF_CONDUCT.md`.
- [ ] **Public Repository & npm Scope Configuration**: Setting canonical `repository`/`homepage`/`bugs` URLs, claiming the `@codeforge` npm scope, and configuring 2FA / trusted publishing.
