# CodeForge Features

This document explains every major CodeForge feature, how it works, how to use it, and its current implementation status (distinguishing **Working Locally**, **Mocked in Offline Mode**, and **Requires External Infrastructure**).

---

## 1. CLI (`@codeforge/cli`)
- **What it is**: The `codeforge` command-line interface built with Commander.js (`init`, `scan`, `info`, `analyze`, `generate`, `test`, `serve`, `runtime`).
- **Problem it solves**: Provides a single terminal workflow to scan codebases, generate MCP servers, run offline tests, and serve runtimes.
- **How to use**:
  ```bash
  node apps/cli/dist/index.js --help
  ```
- **Expected output**: Lists all 8 commands and exits `0`. Errors redact secret patterns via `redactRuntimeText` and exit `1`.
- **Status**: **Working Locally**.

## 2. Project Scanner (`@codeforge/scanner`)
- **What it is**: Deterministic recursive source file discovery and filtering engine.
- **Problem it solves**: Safely locates TypeScript and Python source files while ignoring `node_modules`, `.git`, build outputs, symlinks, and oversized files.
- **Example**: `node apps/cli/dist/index.js scan --path examples/typescript-project`
- **Expected output**: File counts, skipped files/warnings, and `.codeforge/manifest.json`.
- **Status**: **Working Locally**.

## 3. TypeScript Parser (`@codeforge/parser-typescript`)
- **What it is**: AST-based static parser powered by the TypeScript Compiler API (`typescript`).
- **Problem it solves**: Extracts functions, classes, parameters, return types, imports, decorators, and HTTP routes without executing user code.
- **Example**: `node apps/cli/dist/index.js scan --path examples/typescript-project --language typescript`
- **Expected output**: Parsed TypeScript entities recorded in `.codeforge/manifest.json`.
- **Status**: **Working Locally**.

## 4. Python Parser (`@codeforge/parser-python`)
- **What it is**: AST-based static parser powered by `web-tree-sitter` WASM and `tree-sitter-python`.
- **Problem it solves**: Extracts Python functions, classes, decorators, imports, and FastAPI/Flask/Django routes without running a Python interpreter during scanning.
- **Example**: `node apps/cli/dist/index.js scan --path examples/python-project --language python`
- **Expected output**: Parsed Python entities recorded in `.codeforge/manifest.json`.
- **Status**: **Working Locally**.

## 5. Framework Detection (`@codeforge/framework-detectors`)
- **What it is**: Evidence-based detector for NestJS, Express, Fastify, FastAPI, Flask, and Django.
- **Problem it solves**: Identifies web frameworks with confidence scores and file/package evidence so downstream MCP adapters know how endpoints are exposed.
- **Example**: Included automatically in `scan` and `info`.
- **Expected output**: Framework list with confidence percentages (e.g., `NestJS (100%)`, `FastAPI (100%)`).
- **Status**: **Working Locally**.

## 6. Code Intelligence (`@codeforge/intelligence`)
- **What it is**: Static call-graph, controller-service-database mapping, authentication detection, side-effect analysis, and risk classification engine (`low`, `medium`, `high`, `critical`, `unknown`).
- **Problem it solves**: Prevents unsafe or destructive functions from being exposed blindly as AI tools.
- **Example**: `node apps/cli/dist/index.js analyze --path examples/typescript-project`
- **Expected output**: Relationships, DB interactions, suitable vs. unsafe tool counts.
- **Status**: **Working Locally**.

## 7. AI Engine (`@codeforge/ai-engine`)
- **What it is**: Bounded, secret-sanitized semantic analyzer and tool description / Draft 2020-12 JSON Schema generator with local caching (`.codeforge/ai-cache.json`).
- **Problem it solves**: Produces clear AI-ready tool descriptions and schemas without leaking secrets or uploading entire repositories.
- **Example**:
  ```bash
  # Offline deterministic mock provider (no network calls)
  node apps/cli/dist/index.js analyze --path examples/typescript-project --ai --provider mock

  # External OpenAI/Anthropic provider (requires explicit opt-in + API key env var)
  node apps/cli/dist/index.js analyze --path examples/typescript-project --ai --provider openai --allow-network-upload
  ```
- **Expected output**: Enriched tool specs persisted in `.codeforge/manifest.json`.
- **Status**: **Working Locally (`mock`)**; **External API (`openai` / `anthropic`) requires `--allow-network-upload` and provider API key**.

## 8. MCP Manifest (`.codeforge/manifest.json`, `@codeforge/manifest`)
- **What it is**: Zod-validated JSON artifact (`schemaVersion: "1.0"`) storing project metadata, entities, relationships, frameworks, intelligence, and AI enrichments.
- **Problem it solves**: Decouples static analysis from MCP generation and testing.
- **Status**: **Working Locally**.

## 9. MCP Generator (`@codeforge/mcp-generator`)
- **What it is**: Policy-gated blueprint planner and standalone TypeScript MCP server emitter (including Python subprocess bridge generation).
- **Problem it solves**: Emits ready-to-compile MCP servers while blocking `critical`/`unknown` risk tools and excluding `high`-risk tools unless `--include-high-risk` is passed.
- **Example**: `node apps/cli/dist/index.js generate --path examples/typescript-project --out .tmp-mcp --force`
- **Expected output**: Standalone MCP project files (`package.json`, `tsconfig.json`, `src/`), approved/rejected counts, and validation report.
- **Status**: **Working Locally**.

## 10. Testing Engine (`@codeforge/testing`)
- **What it is**: Offline Draft 2020-12 input/output schema tester, mocked adapter tester (`http`, `direct_typescript`, `python_subprocess`), and E2E orchestrator.
- **Problem it solves**: Verifies generated MCP tools without requiring live databases or external APIs.
- **Example**: `node apps/cli/dist/index.js test --path examples/typescript-project`
- **Expected output**: Pass/fail summary by category (`adapter`, `schema`, `input_validation`, `output_validation`, `permissions`, `runtime`, `security`, `end_to_end`).
- **Status**: **Working Locally (with mocked adapters)**.

```mermaid
flowchart LR
    Src["Source or Generated Project"] --> Orch["E2ETestOrchestrator"]
    Orch --> Schema["Draft 2020-12 Schema Tests"]
    Orch --> Adapter["Mocked Adapter Tests"]
    Orch --> Sec["Permission & Risk Checks"]
    Schema --> Report["Consolidated Test Report"]
    Adapter --> Report
    Sec --> Report
```

The testing workflow runs schema validation, mocked adapter execution, and permission/risk checks in parallel or sequence inside `E2ETestOrchestrator`, then aggregates results into a single pass/fail report.

## 11. Local Runtime (`@codeforge/runtime`)
- **What it is**: Local `stdio` MCP runtime interface with Ajv input validation, timeout/concurrency bounds, and secret redaction.
- **Example**: `node apps/cli/dist/index.js serve --mode local --path .tmp-mcp --dry-run`
- **Status**: **Working Locally**.

```mermaid
flowchart LR
    Client["MCP Client (stdio)"] <-->|JSON-RPC| Runtime["LocalRuntimeInterface"]
    Runtime --> Policy["Approval & Risk Gate"]
    Policy --> Exec["BoundedRuntimeExecutor"]
    Exec --> Redact["redactRuntimeText"]
```

In local runtime mode, JSON-RPC messages arrive over `stdio`, pass through approval/risk checks and bounded execution limits, and have outputs scrubbed by `redactRuntimeText` before returning to the client.

## 12. Hosted Runtime (`@codeforge/runtime`, `@codeforge/hosting`)
- **What it is**: HTTPS `streamable_http` runtime client and `HostedGatewayServer` supporting tenant-scoped sessions and `HostedTokenVerifier` authentication.
- **Example**: `node apps/cli/dist/index.js runtime info --mode hosted`
- **Status**: **Tested Locally against local HTTP `HostedGatewayServer` (`MockHostingProvider`)**; **Production deployment requires TLS, ingress, and real IdP**.

```mermaid
flowchart LR
    Client["MCP Client / CLI"] -->|HTTPS + Bearer Token| Gateway["HostedGatewayServer"]
    Gateway --> Verify["HostedTokenVerifier & RevocationStore"]
    Verify --> Policy["Tenant & Tool Policy Check"]
    Policy --> Exec["BoundedRuntimeExecutor"]
```

In hosted runtime mode, clients send authenticated requests to `HostedGatewayServer`, which verifies credentials and revocation status, checks tenant/project ownership and tool policies, and executes tools within bounded concurrency and timeouts.

## 13. Docker Execution (`@codeforge/hosting`)
- **What it is**: `DockerHostingProvider` enforcing reproducible Dockerfiles, safe build contexts (no symlinks, missing lockfiles, or embedded secrets), and `RuntimeIsolationPolicy` (non-root user, dropped capabilities, `no-new-privileges`, read-only rootfs, bounded CPU/memory/PIDs).
- **Status**: **Validated via Mocked Unit Tests**; **Real container execution requires a running Docker daemon** (not active in the current verification environment).

## 14. Dashboard (`@codeforge/dashboard-api`, `@codeforge/dashboard-web`)
- **What it is**: Tenant-isolated REST API and light-themed React + Vite UI (orange accent) for projects, intelligence, blueprints, testing, deployments, runtimes, RBAC, API keys, secrets, policies, and audit logs.
- **Example**: `pnpm --filter @codeforge/dashboard-api dev` and `pnpm --filter @codeforge/dashboard-web dev`
- **Status**: **Working Locally (dev runner + Vite proxy)**; **Production requires OIDC IdP, KMS, and shared durable storage**.

## 15–21. Enterprise Security Features (`@codeforge/hosting`)
- **Organizations & Teams**: Tenant-scoped organizations and team role inheritance (**Working Locally** with `FileHostingStore`).
- **RBAC**: Five roles (`owner`, `admin`, `operator`, `developer`, `viewer`) and 24 fine-grained permissions (**Working Locally**).
- **API Keys**: `cf_live_` prefixed keys stored as SHA-256 hashes, verified via `timingSafeEqual`, rotated/revoked with one-time secret display (**Working Locally**).
- **Session Revocation**: `RevocationStore` for `jwt_jti`, `api_key`, and `session` IDs enforced on `DashboardApiServer` and `HostedGatewayServer` (**Working Locally**; `InMemoryRevocationStore` is single-node).
- **Secrets Management**: `EncryptedFileSecretStore` using AES-256-GCM, `CODEFORGE_MASTER_KEY`, versioning, and write-only HTTP API (**Working Locally**; production requires KMS/HSM).
- **Tenant Security Policies**: `TenantSecurityPolicy` enforcing `maxApiKeyTtlDays`, `allowedAuthMethods`, `requireHighRiskApproval`, and `allowedEgressHosts` (**Working Locally**).
- **Audit Logging**: Append-only `SecurityAuditLog` (`InMemorySecurityAuditLog`, `FileSecurityAuditLog`) with secret redaction and `GET /api/audit/events` filtering/pagination (**Working Locally**).
