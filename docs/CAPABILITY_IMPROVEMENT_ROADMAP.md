# CodeForge — Capability Improvement Audit & Implementation Plan

> **Scope & Design Principles**: This audit is grounded in direct inspection of the CodeForge repository and empirical local benchmarks. CodeForge remains **local-first, offline-capable, MIT-licensed, and free of mandatory cloud dependencies, billing, or telemetry**.

---

## 1. Verified Feature Classification

Every capability from the gap analysis was verified against the actual CodeForge source tree.

| Area | Feature | Status | Verified Evidence in Codebase |
| :--- | :--- | :--- | :--- |
| **A. AI Provider** | Provider-specific capability flags | **Fully implemented** | `AIProviderCapabilities` (`supportsToolChoice`, `maxTokensField`, `supportsTemperature`, `defaultHeaders`) in `packages/ai-engine/src/types.ts` and `packages/ai-engine/src/providers/provider.registry.ts` |
| **A. AI Provider** | Forced tool calling (`tool_choice`) | **Fully implemented** | `OpenAIProvider` (`tools` + `tool_choice`) and `AnthropicProvider` (`tools` + `tool_choice: { type: 'tool' }`) |
| **A. AI Provider** | JSON fallback (`json_object` + tolerant parser) | **Fully implemented** | `OpenAIProvider` falls back to `response_format: { type: 'json_object' }` with schema in system prompt and accepts either `tool_calls` or `content` |
| **A. AI Provider** | `max_tokens` vs `max_completion_tokens` | **Fully implemented** | `maxTokensField` preset (`'max_completion_tokens'` for `openai`) + `--max-completion-tokens` in `apps/cli/src/commands/model.ts` |
| **A. AI Provider** | Reasoning model compatibility | **Fully implemented** | `isOpenAIReasoningModel()` in `openai.provider.ts` omits `temperature` for `gpt-5` / `o1` / `o3` / `o4`; `--no-temperature` flag supported |
| **A. AI Provider** | Anthropic native `tool_use` | **Fully implemented** | `AnthropicProvider.completeStructured` sends `tools` + `tool_choice` and extracts `tool_use` blocks with `text` fallback |
| **A. AI Provider** | Prompt caching (`cache_control: ephemeral`) | **Missing** | Neither `anthropic.provider.ts` nor `vertex.provider.ts` sets `cache_control` on system prompt blocks |
| **A. AI Provider** | `fallback_generate` stage | **Partially implemented** | `AIStageNameSchema`, `resolveEffectiveAIConfig`, and `resolveStageModelConfig` support `fallback_generate`, but `packages/core/src/engine.ts` only resolves `triage`, `generate`, and `verify` (no runtime overload fallback) |
| **A. AI Provider** | Custom headers (`--header`, OpenRouter headers) | **Fully implemented** | `headers` in `AIConfigSchema`, `defaultHeaders` in `provider.registry.ts`, `--header` in `model.ts`, merged in `openai.provider.ts` |
| **A. AI Provider** | Universal env var configuration | **Fully implemented** | `CODEFORGE_LLM_PROVIDER`, `CODEFORGE_LLM_MODEL`, `CODEFORGE_LLM_BASE_URL`, `CODEFORGE_LLM_API_KEY`, `CODEFORGE_LLM_TIMEOUT_MS`, plus `GROK_API_KEY` fallback |
| **B. CLI** | Lazy command loading | **Missing** | `apps/cli/src/index.ts` statically imports all 13 command modules on startup |
| **B. CLI** | Safe `.env` loading | **Fully implemented** | `loadDotEnv()` in `apps/cli/src/config/env-loader.ts` loads CWD `.env` at startup without overwriting existing `process.env` values |
| **B. CLI** | Interactive endpoint picker | **Missing** | `apps/cli/src/commands/generate.ts` prints a candidate preview and prompts `[y/N]`, without interactive per-endpoint multi-select |
| **B. CLI** | Smart tool naming (`--smart-names`) | **Partially implemented** | `--smart-names` exists on `generate` and `build` and enables AI enrichment, but does not read `README` / `docs/` + handler source in a dedicated Auto-mode naming pass |
| **B. CLI** | Unified `build` command | **Fully implemented** | `apps/cli/src/commands/build.ts` chains `scanProject` + `runGenerateCommand` |
| **B. CLI** | `logs` command | **Fully implemented** | `apps/cli/src/commands/logs.ts` reads `.codeforge/ledger.jsonl` with `--limit`, `--session`, and `--output json` |
| **C. Scanner** | Worker-thread parsing | **Requires benchmarking** | `ProjectScanner` and `engine.ts` parse on the main thread; see Section 4 benchmarks |
| **C. Scanner** | File prefiltering | **Partially implemented** | 64 KB head-sniff binary prefilter (`PREFILTER_HEAD_BYTES = 65_536`) + extension/sensitive-file filtering in `packages/scanner/src/scanner.ts`; no stat-first skip before reading cached files |
| **C. Scanner** | Incremental scan | **Fully implemented** | `.codeforge/surface-cache.json` with SHA-256 hashing and config fingerprinting in `packages/core/src/surface-cache.ts` |
| **C. Scanner** | Resumable scan | **Fully implemented** | `--resume` and `--max-time` (`ScanInterruptedError`) in `scan.ts`, `build.ts`, and `surface-cache.ts` |
| **C. Scanner** | JSONL session ledger | **Fully implemented** | `packages/shared/src/session-ledger.ts` (`appendLedgerEntry`, `readLedgerEntries`) wired into `scan`, `generate`, and `build` |
| **D. MCP Gen** | TypeScript output | **Fully implemented** | `packages/mcp-generator/src/emitters/typescript-emitter.ts` emits standalone TypeScript MCP projects |
| **D. MCP Gen** | Python output | **Partially implemented** | `python-emitter.ts` emits a TypeScript-to-Python `stdio` bridge (`PythonBridgeAdapter` + `codeforge_bridge.py`), not standalone Python MCP server files |
| **D. MCP Gen** | HTTP adapters | **Fully implemented** | `http-adapter-emitter.ts` generates typed `HttpAdapter` with path/query/body mapping and bearer auth |
| **D. MCP Gen** | Direct function adapters | **Fully implemented** | `direct-adapter-emitter.ts` generates `DirectTypeScriptAdapter` for exported non-class functions |
| **D. MCP Gen** | Generated project portability | **Partially implemented** | Generated TypeScript servers require `npm install && npm run build` and rely on `CODEFORGE_API_BASE_URL` / `CODEFORGE_PYTHON_WORKDIR` / module paths; no bundled single-file or `.env.example` emitter |
| **Other** | SaaS gRPC client / billing / mandatory telemetry | **Not applicable** | Intentionally excluded per CodeForge local-first, zero-telemetry architecture |

---

## 2. Empirical Scanner Benchmarks

Benchmarked against the compiled `@codeforge/core` (`scanProject`) on Windows (Node.js v24.18.0) using synthetic mixed TypeScript + Python projects (50% `.ts`, 50% `.py`, 15 functions/file):

| Project Tier | Files | Cold Scan (ms) | Discovery / Parse / Detect / Build (ms) | Incremental Unchanged (ms) | Incremental 5% Changed (ms) | Heap Delta (MB) | Peak RSS (MB) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Small** | 20 | 198 | 17 / 141 / 1 / 15 | 24 (20 reused) | 26 (1 reparsed) | +0.98 | 114.64 |
| **Medium** | 200 | 361 | 67 / 256 / 0 / 33 | 108 (200 reused) | 95 (5 reparsed) | -0.89 | 135.29 |
| **Large** | 1,000 | 1,712 | 407 / 1,188 / 0 / 114 | 408 (1,000 reused) | 390 (25 reparsed) | +12.06 | 257.91 |

### Identified Bottlenecks
1. **Incremental scans re-read every file into memory**: On 1,000 unchanged files, `discovering` took ~407 ms because `ProjectScanner.discover()` reads every file's full `content` before `surface-cache.ts` hashes it and discards it.
2. **Parsing dominates cold scans (~70%)**: `1,188 ms` of `1,712 ms` on 1,000 files (~1.19 ms/file).
3. **Worker-thread verdict**: At ~1.2 ms/file on 1,000 files, spawning worker threads + initializing `web-tree-sitter` WASM per worker adds startup/IPC overhead that is not justified for typical repositories (<2,000 files). **Stat-first discovery (`mtimeMs` + `size` fast-path)** is a much higher-ROI optimization first; worker threads should remain **optional** for very large repos (2,000+ files).

---

## 3. Open-Source Readiness Evaluation

- **Package Boundaries & Public APIs**: Clean `pnpm` monorepo (`packages/*`, `packages/parsers/*`, `apps/*`). All 17 publishable library packages specify `"license": "MIT"`, `"private": false`, and explicit `"exports"` maps. `apps/cli` has `"private": false` and `"license": "MIT"`. `hosting`, `dashboard-api`, and `dashboard-web` are `"private": true`.
- **License Compatibility**: Root `LICENSE` is **MIT**. `pnpm licenses list --json` confirms all third-party dependencies use permissive licenses (`0BSD`, `Apache-2.0`, `BlueOak-1.0.0`, `BSD-2-Clause`, `BSD-3-Clause`, `CC-BY-4.0`, `ISC`, `MIT`, `Python-2.0`) with **zero copyleft dependencies**.
- **Documentation & Governance**: `README.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, and 30+ docs in `docs/` are present.
- **Security & Secret Handling**:
  - Local credentials use OS keyring (`@napi-rs/keyring` via `OsCredentialStore`) with no plaintext fallback; cloud providers (`bedrock`, `vertex`) use native AWS/GCP credential chains.
  - External AI uploads are blocked by default unless `--allow-network-upload` is passed.
  - **Gap in `SECURITY.md`**: Line 5 notes that no private security contact email or GitHub Private Vulnerability Reporting channel is configured yet; this must be set before public launch.
- **Offline Functionality**: 100% offline-capable via `mock` provider, local `ollama`, or `openai-compatible` endpoints, with zero mandatory cloud dependencies or telemetry.

---

## 4. Capability Improvement Roadmap

### Essential Improvements

#### E1. Runtime Overload Fallback (`fallback_generate` Stage Execution)
- **Current implementation**: `fallback_generate` is in `AIStageNameSchema`, `resolveEffectiveAIConfig`, and `resolveStageModelConfig`, but `packages/core/src/engine.ts` only invokes `triage`, `generate`, and `verify`.
- **Actual gap**: Repeated `RATE_LIMIT` (429) or `SERVER_ERROR` (5xx) responses on `generate` fail after retries instead of falling back to `fallback_generate`.
- **User benefit**: Resilient AI-assisted generation under provider rate limits or transient outages.
- **Technical complexity**: Low — wrap `generateProvider` calls in a fallback helper in `packages/core/src/engine.ts` or `packages/ai-engine`.
- **Dependencies**: None.
- **Security implications**: Must re-run `assertProviderUploadAllowed` on `fallback_generate.provider` before sending code snippets.
- **Recommended milestone**: Milestone 1 (AI Reliability).
- **Tests required**: Unit test simulating 429/503 on `generate` and verifying automatic switch to `fallback_generate` + upload-policy check.

#### E2. Stat-First Incremental Discovery (`mtimeMs` + `size` Fast-Path)
- **Current implementation**: `ProjectScanner.discover()` reads full file contents for all matching files even during `--discover` / `--resume`.
- **Actual gap**: Unchanged files on 1,000-file repos still incur ~407 ms of disk reads and memory allocation.
- **User benefit**: Near-instant incremental scans and lower peak RSS on medium/large repositories.
- **Technical complexity**: Medium — store `mtimeMs` alongside `sha256` and `sizeBytes` in `SurfaceCacheEntry` (`packages/core/src/surface-cache.ts`) and allow `ProjectScanner.discover()` to skip `readFile` when `mtimeMs` and `sizeBytes` match.
- **Dependencies**: None.
- **Security implications**: Preserve symlink-escape and `isSensitiveFile` checks before any stat/cache lookup.
- **Recommended milestone**: Milestone 1 (Scanner Performance).
- **Tests required**: Incremental scan tests verifying cache hit on unchanged `mtimeMs`+`sizeBytes`, cache invalidation on content edit with same size, and symlink safety.

#### E3. Lazy Command Loading in CLI Entrypoint
- **Current implementation**: `apps/cli/src/index.ts` statically imports all 13 command modules (`scan`, `generate`, `build`, `hosting`, `runtime`, `ai-engine`, etc.).
- **Actual gap**: Running `codeforge --help` or `codeforge --version` eagerly loads all parser, AI, and runtime modules.
- **User benefit**: Faster CLI startup time for every command.
- **Technical complexity**: Low — register lightweight command definitions in `index.ts` and dynamically `await import(...)` each command handler inside `.action()`.
- **Dependencies**: None.
- **Security implications**: None.
- **Recommended milestone**: Milestone 2 (CLI Polish).
- **Tests required**: CLI startup smoke tests verifying `--help`, `--version`, and subcommand execution across all commands.

#### E4. Pre-Release Security Contact & Package Metadata Polish
- **Current implementation**: `SECURITY.md` states no private vulnerability contact is configured; `apps/cli/package.json` lacks an explicit `exports` map.
- **Actual gap**: Public OSS launch requires a private reporting channel (e.g., GitHub Private Vulnerability Reporting + security email).
- **User benefit**: Safe vulnerability disclosure path for external users.
- **Technical complexity**: Low (documentation + repository settings).
- **Dependencies**: None.
- **Security implications**: Prevents public disclosure of zero-day issues in issue trackers.
- **Recommended milestone**: Milestone 2 (OSS Release Gate).
- **Tests required**: Markdown link and package metadata verification (`npm pack --dry-run` / `pnpm pack`).

---

### Optional Features

#### O1. Ephemeral Prompt Caching for Anthropic & Vertex Claude
- **Current implementation**: `AnthropicProvider` and `VertexProvider` send plain string `system` prompts.
- **Actual gap**: Repeated triage/generation calls do not attach `cache_control: { type: 'ephemeral' }` to static system prefixes.
- **User benefit**: Lower token costs and faster latency on multi-file AI enrichment runs.
- **Technical complexity**: Low — add optional `enablePromptCaching` flag in `AICompletionRequest` / provider config.
- **Dependencies**: None.
- **Security implications**: None (ephemeral provider-side cache only).
- **Recommended milestone**: Milestone 3 (AI Optimization).
- **Tests required**: Mocked `fetch` tests verifying `system` array format with `cache_control: { type: 'ephemeral' }`.

#### O2. Interactive Endpoint Multi-Select Picker & Dedicated `--smart-names` Pass
- **Current implementation**: `generate` / `build` previews selected tools and asks `[y/N]`; `--smart-names` enables general AI enrichment.
- **Actual gap**: No interactive checkbox picker for selecting a subset of endpoints in TTY mode, and no dedicated Auto-mode naming pass reading `README` / `docs/` + handler bodies.
- **User benefit**: Better ergonomics for large APIs without manually typing `--endpoints` lists, and cleaner tool names in Auto mode.
- **Technical complexity**: Medium (TTY multi-select prompt + bounded README/handler snippet collector).
- **Dependencies**: None (can use Node `readline` raw mode or a lightweight MIT prompt helper).
- **Security implications**: `--smart-names` must respect `--allow-network-upload` and redact secrets before sending handler/README snippets.
- **Recommended milestone**: Milestone 3 (CLI DX).
- **Tests required**: Non-TTY fallback tests (`--all-endpoints` / `--endpoints`), mocked AI naming tests, and secret redaction tests.

#### O3. Generated Project `.env.example` & Standalone Portability Polish
- **Current implementation**: `typescript-emitter.ts` generates `package.json`, `tsconfig.json`, and `mcp-client-config.json`, but no `.env.example`.
- **Actual gap**: Users must manually discover required env vars (`CODEFORGE_API_BASE_URL`, `CODEFORGE_API_TOKEN`, `CODEFORGE_PYTHON_BIN`).
- **User benefit**: Faster local setup for generated MCP servers.
- **Technical complexity**: Low — emit `.env.example` with placeholder keys only (never real secrets) in `typescript-emitter.ts`.
- **Dependencies**: None.
- **Security implications**: Ensure only placeholder values (`${CODEFORGE_API_TOKEN}`) are written.
- **Recommended milestone**: Milestone 3 (MCP Portability).
- **Tests required**: Generator output test asserting `.env.example` contains expected placeholders and no real secrets.

#### O4. Optional Worker-Thread Parsing Pool (2,000+ File Repositories)
- **Current implementation**: Single-threaded parsing (~1.19 ms/file).
- **Actual gap**: Very large monorepos (5,000+ files) could benefit from parallel AST parsing once stat-first discovery is in place.
- **User benefit**: Faster cold scans on multi-thousand-file repositories.
- **Technical complexity**: High — requires `tsup` multi-entry worker bundle, `web-tree-sitter` WASM initialization per worker, and main-thread fallback.
- **Dependencies**: Node `worker_threads`.
- **Security implications**: Workers must inherit the same path-traversal and size limits.
- **Recommended milestone**: Milestone 4 (Scale, only after benchmarking 2,000–5,000+ file repos).
- **Tests required**: Worker pool + fallback tests and comparative benchmarks.
