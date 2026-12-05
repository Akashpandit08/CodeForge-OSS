<div align="center">

# CodeForge by Omneaxa

**Turn existing codebases into tested, policy-gated Model Context Protocol (MCP) servers and structured code intelligence — without executing your source code.**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-orange.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933.svg)](https://nodejs.org)
[![Languages](https://img.shields.io/badge/Languages-TS%20%7C%20Python%20%7C%20Go%20%7C%20Java%20%7C%20Rust%20%7C%20C%23-blue.svg)](#supported-languages--frameworks)
[![AI Providers](https://img.shields.io/badge/AI-Mock%20%7C%20Ollama%20%7C%20OpenAI%20%7C%20Anthropic%20%7C%20Groq%20%7C%20xAI%20%7C%20OpenRouter-black.svg)](#how-to-use-codeforge)

[Installation](docs/INSTALLATION.md) • [Getting Started](docs/GETTING_STARTED.md) • [CLI Reference](docs/CLI_REFERENCE.md) • [Architecture](docs/ARCHITECTURE.md) • [Dashboard Guide](docs/DASHBOARD_GUIDE.md) • [Security](docs/SECURITY_OVERVIEW.md)

</div>

---

## What CodeForge Is & Why Developers Use It

**CodeForge** (built by **Omneaxa**) automates the entire pipeline of turning backend APIs and services into safe, AI-ready MCP servers:

- **Static-Only Multi-Language Analysis**: Scans **TypeScript** (`NestJS`, `Express`, `Fastify`), **Python** (`FastAPI`, `Flask`, `Django`), **Go**, **Java**, **Rust**, and **C#** projects using static parsers without importing or running your code.
- **Risk & Approval Gates**: Automatically classifies function/endpoint risk (`low`, `medium`, `high`, `critical`, `unknown`), blocks `critical`/`unknown` tools, and excludes `high`-risk tools unless you explicitly opt in (`--include-high-risk`).
- **Offline-First & Multi-Provider AI**: Works 100% locally with `--provider mock` or local **Ollama** / `openai-compatible` endpoints; external cloud AI providers (`openai`, `anthropic`, `groq`, `xai`, `openrouter`) require explicit `--allow-network-upload` consent. Manage providers anytime with `codeforge model list|set|check`.
- **Full Control Plane & Security**: Includes a local/hosted MCP runtime, a light-themed React + Vite Dashboard, RBAC, OIDC/JWT (`RS256`/`ES256`), hashed `cf_live_` API keys, revocation, AES-256-GCM encrypted secrets, tenant security policies, and an append-only audit log.

---

## Why We Built CodeForge & What We Use (Tech Stack)

### Why We Use CodeForge
- **Problem**: Exposing existing backend APIs and business functions to AI agents manually is slow, error-prone, and risky—one missing input check or unguarded destructive endpoint can cause data loss or secret leaks.
- **Solution**: CodeForge inspects your codebase **without executing it**, classifies risk before generating any tool, validates inputs/outputs with Draft 2020-12 JSON Schemas, and enforces RBAC, secret encryption, and audit logging across local and hosted runtimes.

### What We Use & Why (Tech Stack Diagram)

```mermaid
flowchart TB
    Mono["Monorepo: pnpm Workspaces + TypeScript + tsup"] --> Parse["Parsing: TS Compiler API + web-tree-sitter Python WASM"]
    Mono --> CLI["CLI & Validation: Commander.js + Zod + Ajv Draft 2020-12"]
    Mono --> MCP["MCP Protocol: @modelcontextprotocol/server (JSON-RPC 2.0)"]
    Mono --> UI["Dashboard UI: React 18 + Vite (Light Theme + Orange Accent)"]
    Mono --> Sec["Security: Node.js node:crypto (AES-256-GCM, RS256/ES256, SHA-256)"]
    Mono --> QA["Testing & Quality: Vitest + ESLint + Prettier"]
```

CodeForge is built as a modular `pnpm` TypeScript monorepo using `tsup` for ESM bundling, the TypeScript Compiler API and `web-tree-sitter` WASM for safe static parsing, `Commander.js`, `Zod`, and `Ajv` for CLI and schema validation, `@modelcontextprotocol/server` for MCP generation, `React 18` + `Vite` for the Dashboard UI, Node.js `node:crypto` for encryption and JWT/API key verification, and `Vitest` + `ESLint` for verification.

| Layer | Technology Used | Why We Use It |
| :--- | :--- | :--- |
| **Language & Monorepo** | TypeScript, Node.js 20+, `pnpm` workspaces, `tsup` | Strict type safety, fast ESM + `.d.ts` builds, clean package boundaries |
| **AST Parsers** | TypeScript Compiler API, `web-tree-sitter` + `tree-sitter-python` | Deterministic static parsing without executing user code or needing native Python builds |
| **Validation & Schemas** | `Zod`, `Ajv` (Draft 2020-12) | Runtime schema validation for manifests, policies, API payloads, and MCP tool inputs |
| **CLI & MCP** | `Commander.js`, `@modelcontextprotocol/server` | Standard CLI ergonomics and compliant MCP `stdio` / JSON-RPC 2.0 server generation |
| **Dashboard Frontend** | `React 18`, `Vite` | Fast, lightweight light-themed SaaS UI with in-memory auth and `/api` dev proxy |
| **Security & Crypto** | Node.js `node:crypto` (`AES-256-GCM`, `RS256`, `ES256`, `SHA-256`, `timingSafeEqual`) | Zero unnecessary crypto dependencies; standard authenticated encryption and signature verification |
| **Testing & Linting** | `Vitest`, `ESLint`, `Prettier` | Fast offline unit, integration, security, and E2E verification |

---

## Architecture & Workflow Diagrams

### 1. Overall CodeForge Architecture

```mermaid
flowchart LR
    Code["Your TS / Python Project"] --> Scan["Scanner & AST Parsers"]
    Scan --> Intel["Code Intelligence & Risk Engine"]
    Intel --> AI["AI Engine (mock or opt-in)"]
    AI --> Gen["MCP Server Generator"]
    Gen --> Test["Offline Testing Engine"]
    Test --> Run["Local stdio / Hosted Gateway"]
    Dash["Dashboard Web (5173) & API (4310)"] --> Run
```

CodeForge scans source files statically into `.codeforge/manifest.json`, computes call graphs and risk classifications, optionally enriches tool specs, generates a standalone MCP server, validates it offline, and serves it locally or through the Dashboard and Hosted Gateway.

### 2. End-to-End Developer Workflow

```mermaid
flowchart TD
    S1["1. Install & Build (pnpm install && pnpm build)"] --> S2["2. Initialize & Scan (init + scan)"]
    S2 --> S3["3. Inspect & Analyze (info + analyze --ai --provider mock)"]
    S3 --> S4["4. Generate MCP Server (generate --out .tmp-mcp)"]
    S4 --> S5["5. Run Offline Tests (test --path / --generated)"]
    S5 --> S6["6. Serve Locally (serve --mode local) or Open Dashboard"]
```

You start by building the monorepo, then run `init` and `scan` on your project, inspect and analyze it, generate a standalone MCP server, verify it with `test`, and finally run `serve` or manage it in the Dashboard.

### 3. Local Dashboard & Security Flow

```mermaid
flowchart LR
    UI["Dashboard Web UI (127.0.0.1:5173)"] -->|"/api proxy + Bearer Token"| API["Dashboard API (127.0.0.1:4310)"]
    API --> Auth["CompositeTokenVerifier + RevocationStore"]
    Auth --> RBAC["RBAC & FileHostingStore"]
    API --> Sec["EncryptedFileSecretStore (AES-256-GCM)"]
    API --> Aud["FileSecurityAuditLog (JSONL)"]
```

The Dashboard UI keeps bearer tokens strictly in memory and sends `/api/*` requests through Vite's proxy to `DashboardApiServer`, which verifies credentials, checks revocation and RBAC permissions, encrypts secrets with AES-256-GCM, and logs security events.

---

## How to Install

> **Note**: CodeForge packages are **not yet published to npm**. Installing and building from the source repository is currently the verified installation path.

### Prerequisites
- **Node.js**: `>= 20.0.0`
- **pnpm**: `>= 9.0.0` (tested with `pnpm` `11.20.0`)
- **Git**
- **Optional**: Python 3 on `PATH` (only needed when executing generated Python bridge tools at runtime) and Docker Engine (only needed for live container execution).

### Windows (PowerShell)

```powershell
cd D:\xampp\htdocs\CodeForge
pnpm install
pnpm build
node apps/cli/dist/index.js --help
```

### Linux / macOS

```bash
cd /path/to/CodeForge
pnpm install
pnpm build
node apps/cli/dist/index.js --help
```

### Verify Your Installation

```bash
pnpm typecheck
pnpm lint
pnpm test
```

> On Windows under heavy parallel CPU load, if `vitest` hits 30-second subprocess timeouts, run sequentially:
> `pnpm exec vitest run --maxWorkers=1 --testTimeout=60000`

See [Installation Guide](docs/INSTALLATION.md) for troubleshooting.

---

## How to Use CodeForge

### Option A: CLI Workflow (TypeScript & Python)

Run every step offline with `--provider mock` (zero network calls, zero API keys):

#### TypeScript Example (`examples/typescript-project`)

```bash
# 1. Initialize CodeForge in the project
node apps/cli/dist/index.js init --path examples/typescript-project --force

# 2. Scan files and generate .codeforge/manifest.json
node apps/cli/dist/index.js scan --path examples/typescript-project

# 3. View detected languages, frameworks, and scan summary
node apps/cli/dist/index.js info --path examples/typescript-project

# 4. Run intelligence + offline mock AI enrichment
node apps/cli/dist/index.js analyze --path examples/typescript-project --ai --provider mock

# 5. Generate a standalone MCP server
node apps/cli/dist/index.js generate --path examples/typescript-project --out .tmp-mcp-ts --ai --provider mock --force

# 6. Run offline tests on both the source project and generated MCP server
node apps/cli/dist/index.js test --path examples/typescript-project
node apps/cli/dist/index.js test --generated .tmp-mcp-ts

# 7. Validate local runtime config (omit --dry-run to serve over stdio)
node apps/cli/dist/index.js serve --mode local --path .tmp-mcp-ts --dry-run
```

#### Python Example (`examples/python-project`)

```bash
node apps/cli/dist/index.js scan --path examples/python-project --language python
node apps/cli/dist/index.js analyze --path examples/python-project --ai --provider mock
node apps/cli/dist/index.js generate --path examples/python-project --out .tmp-mcp-py --ai --provider mock --force
node apps/cli/dist/index.js test --path examples/python-project
node apps/cli/dist/index.js serve --mode local --path .tmp-mcp-py --dry-run
```

#### All 8 CLI Commands

| Command | Purpose |
| :--- | :--- |
| `codeforge init` | Initialize `.codeforge/config.json` and `.codeforge/metadata.json` |
| `codeforge scan` | Scan TypeScript/Python source files and write `.codeforge/manifest.json` |
| `codeforge info` | Display stored project metadata and last scan summary |
| `codeforge analyze` | Run intelligence analysis and optional AI enrichment (`mock`, `openai`, `anthropic`) |
| `codeforge generate` | Generate a standalone TypeScript MCP server (with Python bridge for Python projects) |
| `codeforge test` | Run offline schema, mocked adapter, and E2E tests (`--path` or `--generated`) |
| `codeforge serve` | Serve a generated MCP server in `local` (`stdio`) or `hosted` (`streamable_http`) mode |
| `codeforge runtime <info\|health>` | Inspect runtime capabilities and run offline lifecycle health checks |

See [CLI Reference](docs/CLI_REFERENCE.md) for all flags and options.

### Option B: Local SaaS Dashboard

Start the Dashboard API and React/Vite Web UI in two terminals (requires `pnpm build` first):

```bash
# Terminal 1: Dashboard API dev runner (http://127.0.0.1:4310)
pnpm --filter @codeforge/dashboard-api dev

# Terminal 2: Dashboard Web UI (http://127.0.0.1:5173)
pnpm --filter @codeforge/dashboard-web dev
```

1. Copy the `cf_dev_...` bearer token printed once in Terminal 1.
2. Open `http://127.0.0.1:5173` in your browser and paste the token into the sidebar sign-in box.
3. Explore **Overview**, **Projects**, **Code Intelligence**, **MCP Blueprints**, **Testing & Validation**, **Deployments & Runtimes**, and **Security & Policies** (RBAC, API Keys, Sessions, Encrypted Secrets, Security Policies, Audit Trail).

See [Dashboard Guide](docs/DASHBOARD_GUIDE.md) for details.

---

## How to Uninstall / Clean Up

Because CodeForge runs from a local `pnpm` workspace without global system installers:

1. **Remove generated MCP server output directories** (e.g., `.tmp-mcp-ts`, `.tmp-mcp-py`):
   - **Windows PowerShell**: `Remove-Item -Recurse -Force .tmp-mcp-ts, .tmp-mcp-py -ErrorAction SilentlyContinue`
   - **Linux / macOS**: `rm -rf .tmp-mcp-ts .tmp-mcp-py`
2. **Remove CodeForge metadata from a scanned target project** (optional):
   - Delete `<your-project>/.codeforge/` (`config.json`, `metadata.json`, `manifest.json`, `ai-cache.json`).
3. **Remove local Dashboard dev data** (if you ran `dashboard-api dev`):
   - Delete `.codeforge/dashboard-dev/` (`hosting-store.json`, `secrets.enc.json`, `security-audit.jsonl`).
4. **Clean workspace build outputs or uninstall CodeForge completely**:
   - Clean build outputs only: `pnpm clean`
   - Remove dependencies and repository completely: delete `node_modules/` and the cloned `CodeForge` folder.

---

## Supported Languages & Frameworks

| Language | Extensions | Frameworks / Patterns Detected | Parser Engine |
| :--- | :--- | :--- | :--- |
| TypeScript | `.ts`, `.tsx`, `.mts`, `.cts` | NestJS, Express, Fastify | TypeScript Compiler API (`typescript`) |
| Python | `.py` | FastAPI, Flask, Django | Tree-sitter Python (`web-tree-sitter` WASM) |
| Go | `.go` | `net/http`, Gin/Echo/Chi routes | `@codeforge/parser-go` |
| Java | `.java` | Spring `@GetMapping` / `@RequestMapping` | `@codeforge/parser-java` |
| Rust | `.rs` | Actix / Rocket route attributes | `@codeforge/parser-rust` |
| C# | `.cs` | ASP.NET `[HttpGet]` / `[HttpPost]` | `@codeforge/parser-csharp` |

---

## Security & Current Limitations

- **Security**: Static-only AST scanning, approval gates blocking `critical`/`unknown` tools, `RS256`/`ES256` OIDC/JWT, hashed `cf_live_` API keys, RBAC, `RevocationStore`, AES-256-GCM write-only secrets, `TenantSecurityPolicy`, append-only `SecurityAuditLog`, secret redaction, and path-traversal/symlink guards.
- **Limitations**:
  - Static analysis does not execute user code or resolve dynamically constructed cross-file routes.
  - Packages are prepared for publishing locally (`pnpm pack` verified) but are **not yet published to npm**.
  - Multi-replica production deployments require external shared databases/caches, a real OIDC IdP, KMS/HSM, TLS ingress, and a running Docker daemon.
  - No billing, subscriptions, payments, or monetization exist.

---

## Documentation Index

- **Start Here**: [Installation](docs/INSTALLATION.md) • [Getting Started](docs/GETTING_STARTED.md) • [MCP Explained](docs/MCP_EXPLAINED.md) • [FAQ](docs/FAQ.md) • [Troubleshooting](docs/TROUBLESHOOTING.md)
- **Guides & Reference**: [Features](docs/FEATURES.md) • [CLI Reference](docs/CLI_REFERENCE.md) • [TypeScript Guide](docs/GUIDE_TYPESCRIPT.md) • [Python Guide](docs/GUIDE_PYTHON.md) • [Dashboard Guide](docs/DASHBOARD_GUIDE.md)
- **Architecture & Modules**: [Architecture](docs/ARCHITECTURE.md) • [Scanner](docs/SCANNER.md) • [Parsers](docs/PARSER.md) • [Manifest](docs/MANIFEST.md) • [Intelligence](docs/INTELLIGENCE.md) • [AI Engine](docs/AI_ENGINE.md) • [MCP Generator](docs/MCP_GENERATOR.md) • [Testing Engine](docs/TESTING_ENGINE.md) • [Runtime](docs/RUNTIME_ARCHITECTURE.md) • [Hosting](docs/HOSTING_ARCHITECTURE.md) • [Docker Execution](docs/DOCKER_EXECUTION.md) • [Dashboard API/Web](docs/DASHBOARD.md)
- **Security & Release**: [Security Overview](docs/SECURITY_OVERVIEW.md) • [Enterprise Security](docs/ENTERPRISE_SECURITY.md) • [Static Analysis Security](docs/SECURITY.md) • [Security Policy](SECURITY.md) • [Publishing Readiness](docs/PUBLISHING_READINESS.md) • [Release Checklist](docs/RELEASE_CHECKLIST.md)

## Contributing

Contributions are welcome. Please read [Contributing Guidelines](CONTRIBUTING.md), [Code of Conduct](CODE_OF_CONDUCT.md), [Security Policy](SECURITY.md), [Apache-2.0 License](LICENSE), [Development Guide](docs/DEVELOPMENT.md), and [Changelog](CHANGELOG.md).

---

<div align="center">

Built by **Omneaxa** • Licensed under the [Apache-2.0 License](LICENSE)

</div>
