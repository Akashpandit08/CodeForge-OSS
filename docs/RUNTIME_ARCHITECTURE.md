# CodeForge Phase 6 – Runtime Architecture (`@codeforge/runtime`)

`@codeforge/runtime` establishes the execution mode and lifecycle foundation for running CodeForge-generated MCP servers in **Local Mode** and **Hosted Mode** (Milestone 1 foundation).

## 1. Local vs. Hosted Execution Modes

### Local Mode (`mode: "local"`)
- Executes on the customer's own machine against a local `generatedProjectDir`.
- Does **not** upload source code or require a CodeForge cloud account.
- Uses local environment variable references and `stdio` MCP transport.

### Hosted Mode (`mode: "hosted"`)
- Targets a future CodeForge-managed runtime over authenticated `https://` endpoints (or explicit `http://localhost` / `http://127.0.0.1` for local development).
- Requires `auth.type` (`bearer_env` or `api_key_env`), `auth.tokenEnvVar`, and `auth.tenantId` for tenant isolation.
- Source code upload is disabled by default (`allowSourceUpload: false`).
- **No Silent Fallback**: Unsupported modes or invalid hosted configurations throw explicit errors (`UnsupportedRuntimeModeError`, `RuntimeConfigError`) and never fall back silently to local mode.

## 2. Runtime Abstraction (`packages/runtime/src/`)

- `runtime-types.ts`: `RuntimeMode`, `RuntimeTransport`, `RuntimeLifecycleState`, `RuntimeHealthReport`, `RuntimeInfoSummary`, `RuntimeStartResult`.
- `runtime-mode.ts`: `parseRuntimeMode`, `isLocalMode`, `isHostedMode`, `getModeCapabilities`.
- `runtime-config.ts`: `RuntimeConfigSchema`, `parseRuntimeConfig`, `redactRuntimeText`, `formatSafeRuntimeConfigSummary`.
- `runtime-interface.ts`: `CodeForgeRuntime` interface and `BaseCodeForgeRuntime` shared lifecycle state machine.
- `local-runtime-interface.ts`: `LocalRuntimeInterface` (local foundation checks).
- `hosted-runtime-interface.ts`: `HostedRuntimeInterface` (hosted foundation checks without live cloud calls).
- `runtime-factory.ts`: `createRuntime(config, logger)`.
- `runtime-errors.ts`: `RuntimeError`, `UnsupportedRuntimeModeError`, `RuntimeConfigError`, `RuntimeLifecycleError`, `RuntimeAuthError`.

## 3. Lifecycle Contract

All runtimes share a deterministic state machine:

```
created -> initialize() -> initialized -> validate() -> validated -> start() -> running
   ^                                                                              |
   +------------------------- stop() / dispose() <--------------------------------+
```

- Invalid transitions (such as `start()` before `validate()` or operations after `dispose()`) throw `RuntimeLifecycleError`.
- `initialize(signal)` and `start(signal)` honor `AbortSignal` cancellation.
- `stop()` and `dispose()` support graceful shutdown and idempotent cleanup.

## 4. Configuration & Secret Handling

- Configuration is validated with strict Zod schemas (`RuntimeConfigSchema`).
- Only environment variable **names** (e.g. `CODEFORGE_RUNTIME_TOKEN`) may be stored in `auth.tokenEnvVar` and `envVarRefs`. Literal secret patterns (`sk-...`, `sk-ant-...`, `AKIA...`, `ghp_...`, `Bearer ...`, private keys) are rejected at parse time.
- `.env` files must never be committed; `.env.example` files must contain placeholders only.
- `redactRuntimeText` scrubs sensitive tokens from error messages and logs.

## 5. Security Boundaries

- **Local Filesystem**: `generatedProjectDir` rejects `..` traversal, symlink directories, and `.env*` targets.
- **Approval & Risk Gates**: Existing Phase 2 risk assessment and Phase 4 approval gates remain immutable and are never weakened by runtime configuration.
- **Process Isolation**: Ordinary Node.js and Python subprocesses are **not** security sandboxes; OS/container isolation is out of scope for Milestone 1.
- **Concurrency & Timeouts**: Bounded by `maxConcurrentExecutions` (1–64, default `4`) and `timeoutMs` (up to `300_000` ms, default `15_000`).

## 6. CLI Architecture (Milestone 1 Foundation)

- `codeforge serve [--mode local|hosted] [--path <dir>] [--endpoint <url>] [--tenant <id>] [--token-env <var>]`
- `codeforge runtime info [--mode local|hosted] ...`
- `codeforge runtime health [--mode local|hosted] ...`

## 7. Known Limitations (Milestone 1)

- Milestone 1 provides the abstraction, configuration validation, lifecycle state machine, and CLI architecture only.
- Full local MCP server process supervision, hosted cloud transport/orchestration, containerization, and billing are not implemented in this milestone.

## 8. Milestone 2: Local Runtime Implementation

- **Installation & Pre-requisites**: Generated MCP projects must be built (`dist/server.js`) and have their dependencies (`@modelcontextprotocol/server`, `ajv`) installed in `node_modules` beforehand. CodeForge never runs `npm install` or `pnpm install` automatically.
- **Startup & Transports**:
  - `codeforge serve --mode local --path <generated-project> [--config <file>] [--timeout <ms>] [--concurrency <n>] [--verbose]`
  - **Supported Transport**: `stdio` (exclusively for MCP JSON-RPC protocol on `stdin`/`stdout`; diagnostics and redacted errors go to `stderr` only).
- **Path & Process Safety**:
  - Rejects symlink directories, symlink entry points, `..` traversal, `.env*` targets, and missing/invalid `package.json` or `dist/server.js`.
  - Spawns `node` with `shell: false` and explicit argument arrays.
- **Security & Resource Controls**:
  - `assertLocalToolPolicy` blocks `rejected`, `unsuitable`, `critical`, and `unknown` risk tools, requires explicit approval for `high` risk, and never treats MCP annotations as authorization.
  - `BoundedRuntimeExecutor` enforces `maxConcurrentExecutions`, `timeoutMs`, `AbortSignal` cancellation, and secret redaction.
- **Troubleshooting & Limitations**:
  - If `dist/server.js` or `node_modules` is missing, run `npm install && npm run build` manually in the generated MCP directory.
  - Local child processes are **not** OS-level security sandboxes; hosted cloud execution remains inactive in Milestone 2.

## 9. Milestone 3: Hosted Runtime Client & Connection Layer

- **Hosted Client Modules (`packages/runtime/src/hosted-auth.ts`, `hosted-client.ts`, `hosted-runtime-interface.ts`)**:
  - `HostedCredentialResolver`: Resolves Bearer or ApiKey credentials from environment variables or a `tokenProvider` callback (supporting token rotation), rejects missing/malformed tokens with `RuntimeAuthError`, and never logs or stores raw secrets.
  - `HostedRuntimeClient`: Communicates over **HTTPS-only** Streamable HTTP (`POST` JSON-RPC 2.0 `initialize`/`ping` + `Mcp-Session-Id` + `DELETE` on disconnect). Pins request origin, sets `redirect: 'error'` to prevent credential forwarding, enforces `maxResponseBytes` (`1,048,576` bytes default), and never logs `Authorization` headers.
- **Tenant Context**: Propagates `X-CodeForge-Tenant-Id`, `X-CodeForge-Project-Id`, `X-CodeForge-Runtime-Id`, and optional `X-CodeForge-User-Id`. Actual tenant authorization must be enforced by the future hosted server.
- **Reliability & Retries**:
  - Bounded retries (`maxRetries` default `2`) with exponential backoff + jitter for transient errors (`429`, `502`, `503`, `504`, network failures).
  - **Never** retries `401` (authentication) or `403` (authorization) failures.
  - Supports per-request timeouts, `AbortSignal` cancellation, and graceful `disconnect()`.
  - **No Local Fallback**: Hosted failures return explicit connection errors and never fall back to local mode.
- **CLI Usage**:
  - `codeforge serve --mode hosted --endpoint https://... --token-env VAR_NAME --tenant-id <id> --project-id <id> [--timeout <ms>] [--verbose]`
- **Required Future Server-Side Components & Limitations**:
  - Hosted server infrastructure, multi-tenant database, server-side token verification, and cloud deployment are not implemented in Milestone 3.


## 10. Milestone 4: Runtime Parity & Shared Security Policy

- **Lifecycle & Contract Parity**: Both `LocalRuntimeInterface` (`stdio`) and `HostedRuntimeInterface` (`streamable_http` over `https://`) extend `BaseCodeForgeRuntime` and implement identical state transitions (`created -> initialized -> validated -> running -> stopped -> disposed`), idempotent `stop()`/`dispose()`, `AbortSignal` cancellation, bounded timeouts, and structured `RuntimeHealthReport` / `RuntimeInfoSummary` contracts.
- **Shared Security Policy (`packages/runtime/src/runtime-security.ts`)**: `assertRuntimeToolPolicy` and `executeWithRuntimePolicy` enforce identical approval, risk (`critical`/`unknown` blocked, `high` requires `approved_high_risk` + `allowHighRisk`), input schema validation, bounded concurrency (`BoundedRuntimeExecutor`), timeout, and secret redaction across both modes. MCP annotations are never used as authorization.
- **Hosted Server-Side Responsibilities**: The hosted client supplies `Authorization` credentials and `X-CodeForge-Tenant-Id` / `X-CodeForge-Project-Id` / `X-CodeForge-Runtime-Id` context headers, but **never** treats client-supplied tenant IDs as authorization proof. Future hosted servers must independently verify bearer/API-key signatures, bind authenticated principals to authorized tenant/project scopes, and enforce tenant isolation at the server and storage layers.
