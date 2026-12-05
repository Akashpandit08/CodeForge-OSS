# Changelog

All notable changes to CodeForge are documented in this file.

> **Note**: CodeForge has not yet published a tagged public npm or production release. All entries below reflect **Unreleased** development milestones completed in this repository.

## [Unreleased]

### Phase 10 – Launch & Ecosystem (In Progress)
- **Milestone 1 (Developer Experience, Local Dashboard Runner & CLI Polish)**:
  - Added standalone local development runner for `@codeforge/dashboard-api` (`pnpm --filter @codeforge/dashboard-api dev`) bound to `127.0.0.1:4310`, integrating `FileHostingStore`, `EncryptedFileSecretStore`, and `FileSecurityAuditLog`, and refusing `NODE_ENV=production`.
  - Added secret redaction (`redactRuntimeText`) in CLI warning/error output and `cf_dev_` token pattern detection.
  - Aligned `.github/workflows/ci.yml` to `pnpm` `11.20.0` and `[main, master]` branches.
- **Milestone 2 (Documentation Overhaul & Adoption Guides)**:
  - Rewrote `README.md` for Phases 1–10 capabilities and all 8 CLI commands.
  - Added `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `docs/GUIDE_TYPESCRIPT.md`, and `docs/GUIDE_PYTHON.md`.

### Phase 9 – Enterprise Security & Access Control
- Formal RBAC (`owner`, `admin`, `operator`, `developer`, `viewer`), organizations, teams, and header-spoofing rejection.
- `OidcJwtVerifier` (`RS256` / `ES256`, JWKS `kid` rotation, `jti` revocation), `cf_live_` API key lifecycle (`ApiKeyService`), and `RevocationStore` enforced across `DashboardApiServer` and `HostedGatewayServer`.
- AES-256-GCM `EncryptedFileSecretStore` (write-only API, metadata-only retrieval, versioning) and `TenantSecurityPolicy` enforcement.
- Append-only `SecurityAuditLog` (`InMemorySecurityAuditLog` / `FileSecurityAuditLog`), `GET /api/audit/events`, Dashboard UI Security Audit Trail, and `docs/ENTERPRISE_SECURITY.md`.

### Phase 8 – SaaS Dashboard
- Added `@codeforge/dashboard-api` REST server with tenant isolation, path-traversal guards, and destructive-action confirmations.
- Added `@codeforge/dashboard-web` light-themed React + Vite UI (orange accent) covering Overview, Projects, Intelligence, Blueprints, Testing, Deployments & Runtimes, and Security & Policies, plus `docs/DASHBOARD.md`.

### Phase 7 – Hosting Control Plane & Containerized Execution
- Added `@codeforge/hosting` with `HostingControlPlaneService`, `MockHostingProvider`, `DockerHostingProvider` (hardened Dockerfile/build-context validation and `RuntimeIsolationPolicy`), `HostedGatewayServer`, `FileHostingStore`, and `HostingRecoveryCoordinator`.

### Phase 6 – Runtime Architecture
- Added `@codeforge/runtime` supporting local `stdio` (`codeforge serve --mode local`) and hosted `streamable_http` (`codeforge serve --mode hosted`) execution, plus `codeforge runtime info` and `codeforge runtime health`.

### Phase 5 – Testing Engine
- Added `@codeforge/testing` with Draft 2020-12 schema validation, mocked adapter execution, offline E2E orchestration, and `codeforge test`.

### Phase 4 – MCP Generator
- Added `@codeforge/mcp-generator` with approval gates, blueprint planning, standalone TypeScript MCP server emitters, Python bridge support, and `codeforge generate`.

### Phase 3 – AI Engine
- Added `@codeforge/ai-engine` with bounded/sanitized code context, local caching, `MockProvider`, opt-in `OpenAIProvider` / `AnthropicProvider` (`--allow-network-upload`), and `codeforge analyze`.

### Phase 2 – Code Intelligence Engine
- Added `@codeforge/intelligence` for call-graph extraction, controller-service-DB mapping, auth/side-effect detection, and risk classification.

### Phase 1 – Foundation & Code Scanner
- Initialized `pnpm` monorepo with `@codeforge/cli`, `@codeforge/core`, `@codeforge/scanner`, `@codeforge/parser-typescript`, `@codeforge/parser-python`, `@codeforge/framework-detectors`, `@codeforge/manifest`, and `@codeforge/shared`.
