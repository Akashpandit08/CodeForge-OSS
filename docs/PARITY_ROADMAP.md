# CodeForge by Omneaxa — Synapse Feature Parity & Product Completion Roadmap

This document is the source-of-truth audit comparing **CodeForge by Omneaxa** against the target feature scope in the Synapse CLI comparison and the 9-milestone completion plan.

Status definitions:
- **Complete and verified**: Implemented, integrated, and passing automated tests in this repository.
- **Partially implemented**: Core foundation exists, but specific parity capabilities or UX workflows remain incomplete.
- **Not implemented**: Not yet built in the repository.
- **External infrastructure required**: Code/CI hooks exist locally, but execution requires external accounts, credentials, or live cloud infrastructure.
- **Not applicable**: Explicitly excluded by product architecture or engineering rules, with explanation.

---

## 1. Repository & Capability Audit

### 1.1 Codebase Scanning, Language Parsers & Caching

| Feature | Status | Current Implementation & Notes |
| :--- | :--- | :--- |
| TypeScript AST Parser | Complete and verified | `@codeforge/parser-typescript` using TypeScript Compiler API (`ts`, `tsx`, `mts`, `cts`). |
| Python AST Parser | Complete and verified | `@codeforge/parser-python` using `web-tree-sitter` + `tree-sitter-python` WASM. |
| Go, Java, Rust, C# Parsers | Complete and verified | `@codeforge/parser-go`, `@codeforge/parser-java`, `@codeforge/parser-rust`, `@codeforge/parser-csharp` registered in `ParserRegistry` and `ProjectScanner`. |
| Framework Detection | Complete and verified | `@codeforge/framework-detectors` (NestJS, Express, Fastify, FastAPI, Flask, Django). |
| Path Traversal & Symlink Safety | Complete and verified | `ProjectScanner` enforces `realpath` containment, ignores `.git`/`node_modules`/sensitive files, and enforces file size limits. |
| Incremental Scan (`--discover`, `--resume`, `--max-time`, surface cache) | Not implemented | `ProjectScanner` performs full discovery per run; AI analysis has `AnalysisCache`, but file-level incremental surface caching, `--discover`, `--resume`, and `--max-time` are not yet implemented (Milestone 4). |

### 1.2 AI Providers & Model Management

| Feature | Status | Current Implementation & Notes |
| :--- | :--- | :--- |
| `mock`, `openai`, `anthropic` Providers | Complete and verified | Implemented in `@codeforge/ai-engine` with retries, timeouts, secret redaction, and unit tests. |
| `ollama`, `groq`, `xai`, `openrouter`, `openai-compatible` Providers | Complete and verified | Implemented via `OpenAIProvider` + `provider.registry.ts`; local `ollama` / local `openai-compatible` allowed without `--allow-network-upload`. Tested with unit tests; live endpoints are not called in offline tests. |
| Amazon Bedrock Provider | Not implemented | AWS Converse API, AWS credential chain, region resolution, and normalized error/retry/streaming handling planned for Milestone 1. |
| Google Vertex AI Provider | Not implemented | Vertex AI REST/Anthropic-on-Vertex/Gemini endpoint, GCP ADC/service-account auth, project/region config planned for Milestone 1. |
| Provider Discovery, Capability Flags & Health Checks | Partially implemented | `provider.registry.ts` provides static presets and `codeforge model check` probes local `/models`; standardized capability flags, model discovery, and Bedrock/Vertex health checks planned in Milestone 1. |
| `codeforge model` (`list`, `set`, `check`, `reset`) | Partially implemented | `list`, `set`, and `check` exist in `apps/cli/src/commands/model.ts`. Missing `reset`, `--global` config, per-stage models (`triage`, `generate`, `verify`), precedence rules, and OS-backed `--save-key` credential storage (Milestone 2). |

### 1.3 MCP Server Generation, Interactive UX & Testing

| Feature | Status | Current Implementation & Notes |
| :--- | :--- | :--- |
| TypeScript MCP Server Generation | Complete and verified | `@codeforge/mcp-generator` emits runnable TypeScript MCP servers (`stdio` and Streamable HTTP), Zod/Ajv schemas, HTTP & direct TS/Python adapters, and security gates. |
| Risk Assessment & Approval Gates | Complete and verified | `@codeforge/intelligence` + `tool-approval-gate.ts` block `critical`/`unknown` tools and gate `high`-risk tools behind `--include-high-risk`. |
| Interactive Endpoint Selection (`--auto`, `--endpoints`, `--all-endpoints`) | Not implemented | `codeforge generate` currently runs non-interactively over all eligible candidates; interactive picker and endpoint filters planned for Milestone 3. |
| Natural-Language Tool Composition (`--custom --query`) | Not implemented | Planned for Milestone 3 with security/approval gates preserved. |
| Python MCP Server Generation | Partially implemented | `python-emitter.ts` generates Python adapter bridge helpers for TS MCP servers, not standalone Python MCP servers (`*_server.py`). Evaluation & optional standalone Python server generation planned in Milestone 6. |
| Automated Schema & Adapter Testing | Complete and verified | `@codeforge/testing` runs Draft 2020-12 Ajv schema tests and HTTP/TS/Python adapter E2E tests via `codeforge test`. |

### 1.4 Configuration, Key Lifecycle & CLI Utilities

| Feature | Status | Current Implementation & Notes |
| :--- | :--- | :--- |
| Project Initialization (`codeforge init`) | Complete and verified | Creates `.codeforge/config.json` and project metadata. |
| `codeforge config` (`show`, `set`, `get`, `reset`, `validate`, `keys`) | Not implemented | Planned for Milestone 5. |
| `codeforge update` & `codeforge uninstall` | Not implemented | Planned for Milestone 5 (source-install guidance, dry-run, confirmation, offline handling). |
| Billing / Subscriptions / Usage Quotas | Not applicable | Excluded by Global Engineering Rule 1: CodeForge has no billing, subscriptions, payments, or usage-based monetization. |

### 1.5 Runtime, Hosting, Dashboard & Enterprise Security

| Feature | Status | Current Implementation & Notes |
| :--- | :--- | :--- |
| Local & Hosted MCP Runtime | Complete and verified | `@codeforge/runtime` supports `stdio` and HTTP transports, timeout/concurrency limits, and secret redaction. |
| Dashboard Web UI & Control Plane API | Complete and verified | `apps/dashboard-web` (React + Vite, CodeForge by Omneaxa light theme) and `apps/dashboard-api` verified with E2E tests. |
| Enterprise Security (OIDC/JWT, RBAC, `cf_live_` Keys, Revocation, AES-256-GCM Secrets, Audit Log) | Complete and verified | Implemented and regression-tested in `@codeforge/hosting` and `tests/enterprise-e2e-audit.test.ts`. |
| Production Cloud Deployment (DB, Redis, Live IdP, KMS/HSM, TLS, Live Docker) | External infrastructure required | Code and Docker builder abstractions are verified locally; live cloud deployment requires external infrastructure. |

### 1.6 Distribution & Release Readiness

| Feature | Status | Current Implementation & Notes |
| :--- | :--- | :--- |
| Package Boundaries, Metadata & Tarball Verification | Complete and verified | All 13 core/parser/runtime/CLI packages verified via `pnpm pack` and isolated consumer tests (note: 4 new parser packages `@codeforge/parser-{go,java,rust,csharp}` will be included in Milestone 7 tarball verification). |
| CI & `release-please` + Provenance Publish Workflow | Complete and verified | `.github/workflows/ci.yml` and `.github/workflows/release-please.yml` configured. |
| npm Registry Publish & GitHub Push | External infrastructure required | Requires user-owned GitHub remote (`omneaxa/codeforge`) and `NPM_TOKEN` / trusted publishing setup. |

---

## 2. Milestone Execution Plan

1. **Milestone 1**: AI Provider Completion (Amazon Bedrock, Google Vertex AI, unified provider capabilities, discovery, health checks, standardized errors, mocked + offline tests)
2. **Milestone 2**: Advanced Model Management CLI (`model list|set|check|reset`, `--global`, per-stage `triage`/`generate`/`verify`, OS credential store `--save-key`, precedence & redaction)
3. **Milestone 3**: Interactive MCP Generation Experience (`--auto`, `--endpoints`, `--all-endpoints`, `--custom`, `--query`, interactive prompts + CI non-interactive mode)
4. **Milestone 4**: Incremental Scan, Cache & Resume (`--discover`, `--resume`, `--max-time`, surface cache in `.codeforge/`)
5. **Milestone 5**: Configuration, Key Lifecycle & CLI Utilities (`codeforge config`, `codeforge update`, `codeforge uninstall`)
6. **Milestone 6**: MCP Generator Capability Comparison & Python Server Evaluation
7. **Milestone 7**: Release and Distribution Readiness (17 publishable packages including new parsers, `update` compatibility, checklist)
8. **Milestone 8**: Final Product Integration & Regression
9. **Milestone 9**: Complete Documentation Upgrade
