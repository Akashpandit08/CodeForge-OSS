<div align="center">

# CodeForge-OSS by Omneaxa

**Turn any codebase into a tested, policy-gated [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) server — from your terminal, without executing your source code.**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-orange.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933.svg)](https://nodejs.org)
[![pnpm 9+](https://img.shields.io/badge/pnpm-9%2B-f69220.svg)](https://pnpm.io)
[![Languages](https://img.shields.io/badge/Languages-TS%20%7C%20Python%20%7C%20Go%20%7C%20Java%20%7C%20Rust%20%7C%20C%23-blue.svg)](#language-support)

[Installation](#installation) • [Quick Start](#quick-start) • [Build Modes](#build-modes-auto-and-custom) • [AI Providers](#run-with-your-own-model) • [CLI Reference](#commands) • [Security](#what-leaves-your-machine) • [License](#license)

</div>

---

## What is CodeForge-OSS?

**CodeForge-OSS** is the open-source CLI and code-intelligence engine by **Omneaxa**. It statically scans backend repositories, builds a structured manifest and risk profile, generates standalone **TypeScript MCP servers** (`stdio`), validates schemas and protocol handshakes, and outputs copy-pasteable configs for **Claude Desktop**, **Cursor**, or any MCP-compatible client.

Everything runs **client-side on your machine** using static AST parsers (`TypeScript Compiler API` and `web-tree-sitter` WASM) — your source code is never imported or executed during scanning. Works 100% offline with `--provider mock` or local **Ollama**, or with your own API keys / cloud credentials (`Anthropic`, `OpenAI`, `Groq`, `xAI`, `OpenRouter`, `Amazon Bedrock`, `Google Vertex AI`, or any `openai-compatible` endpoint).

> Looking for the hosted multi-tenant SaaS control plane & web dashboard? That lives separately from this open-source CLI repository.

---

## Installation

Requires **Node.js 20+** (`pnpm 9+` when building from source).

```bash
npm install -g @omneaxa/codeforge-cli
```

Or build and link from source:

```bash
git clone https://github.com/Akashpandit08/CodeForge-OSS.git
cd CodeForge-OSS
pnpm install
pnpm build
pnpm --filter @omneaxa/codeforge-cli link --global
```

Verify installation:

```bash
codeforge --version
codeforge --help
```

*(Or run directly without global linking: `node apps/cli/dist/index.js --help`.)*

---

## Quick Start

```bash
cd my-project
codeforge init -p .
codeforge build -p . --auto --all-endpoints --yes
```

`codeforge build` scans your codebase, generates a standalone TypeScript MCP server (`src/server.ts`, `src/tools.ts`, `src/adapters/*`, `src/security/*`, `README.md`), and prints ready-to-paste **Claude Desktop** and **Cursor** JSON configs.

Prefer to compose tools from a natural-language description (**Custom mode**):

```bash
codeforge build -p . --custom --query "Expose user auth and profile lookup as MCP tools" --yes
```

Then validate and serve over `stdio`:

```bash
codeforge test -p .
codeforge serve -p .
```

---

## Build Modes: Auto and Custom

`codeforge build` (and `codeforge generate`) supports two discovery/generation modes:

| Feature | Auto (`--auto`) | Custom (`--custom`) |
| :--- | :--- | :--- |
| **What it does** | Discovers HTTP routes and exposes selected endpoints as MCP tools | Matches functions and routes from your natural-language `--query` |
| **Endpoint selection** | `--all-endpoints` or `--endpoints "GET /patients,POST /patients"` | `-q, --query "<description>"` |
| **Languages scanned** | TypeScript, Python, Go, Java, Rust, C# | TypeScript, Python, Go, Java, Rust, C# |
| **Generated output** | Standalone TypeScript MCP server (`@modelcontextprotocol/server`) | Standalone TypeScript MCP server (`@modelcontextprotocol/server`) |
| **Smart naming** | Add `--smart-names` (uses configured AI provider) | Uses configured AI provider (`--provider mock` offline by default) |

### Incremental Discovery & Resuming

CodeForge caches discovered surfaces in `.codeforge/surface-cache.json` and manifests in `.codeforge/manifest.json`:

- `--discover`: Run an incremental discovery scan using the surface cache (re-parses only modified files).
- `--max-time <duration>`: Cap scan duration (e.g. `500ms`, `10s`, `5m`) and save a checkpoint.
- `--resume`: Resume an interrupted or partial scan from the saved checkpoint.

### Non-Interactive / CI Usage

```bash
# Expose all eligible discovered HTTP endpoints
codeforge build -p . --auto --all-endpoints --yes

# Expose specific endpoints by method + path, path, or tool name
codeforge build -p . --auto --endpoints "GET /patients,POST /patients" --yes
codeforge build -p . --auto --endpoints "/patients,get_patient_by_id" --yes
```

---

## Run With Your Own Model

By default, CodeForge runs **100% offline** with `--provider mock` (deterministic schema & tool generation without network calls). You can switch providers per project or globally with `codeforge model`:

```bash
codeforge model show          # Show effective resolved provider, models, and credential source
codeforge model list          # List all supported providers, default models, and key status
codeforge model set groq      # Switch provider for the current project
codeforge model check         # Verify provider config, credentials, and endpoint health
codeforge model reset         # Reset back to default provider
```

### Supported AI Providers

| Provider | `set` ID | API / Endpoint | Env Var(s) |
| :--- | :--- | :--- | :--- |
| **Mock (default)** | `mock` | Local deterministic fallback (offline) | None |
| **Ollama** | `ollama` | `http://localhost:11434/v1` | `OLLAMA_API_KEY` *(optional)* |
| **OpenAI** | `openai` | `https://api.openai.com/v1` | `OPENAI_API_KEY` |
| **Anthropic** | `anthropic` | Anthropic Messages API | `ANTHROPIC_API_KEY` |
| **Groq** | `groq` | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` |
| **xAI (Grok)** | `grok` | `https://api.x.ai/v1` | `XAI_API_KEY` / `GROK_API_KEY` |
| **OpenRouter** | `openrouter` | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` |
| **OpenAI-Compatible** | `openai-compatible` | Custom `--base-url` (vLLM, LM Studio, TGI, etc.) | `CODEFORGE_LLM_API_KEY` *(optional)* |
| **Amazon Bedrock** | `bedrock` | AWS Converse API (`--region`, `--aws-profile`) | Standard AWS credential chain |
| **Google Vertex AI** | `vertex` | GCP (`--project`, `--region`) | Google Application Default Credentials |

### Managing Provider Keys Safely

CodeForge **never writes raw API keys into `config.json`**. Keys are read from environment variables or stored in your OS-backed credential store via `codeforge config keys`:

```bash
# Option 1: Environment variable (recommended)
export OPENAI_API_KEY=sk-...
codeforge build -p . --ai --provider openai --allow-network-upload --yes

# Option 2: Local Ollama (no key or network upload required)
ollama pull qwen3-coder:30b
codeforge model set ollama --model qwen3-coder:30b
codeforge build -p . --ai --local --yes

# Option 3: Custom OpenAI-compatible endpoint
codeforge model set openai-compatible --base-url http://localhost:8000/v1 --model qwen3-coder:30b
```

---

## Security & What Leaves Your Machine

- **Static Analysis Only:** CodeForge parses ASTs locally without importing or running your code.
- **Explicit Network Upload Consent:** External AI providers (`openai`, `anthropic`, `groq`, `xai`, `openrouter`, `bedrock`, `vertex`) are blocked unless you explicitly pass `--allow-network-upload`.
- **High-Risk Tool Gating:** `critical` and `unknown` risk tools are blocked; `high`-risk tools (such as destructive operations) are excluded by default unless you pass `--include-high-risk`.
- **Input & Output Protection:** Generated servers validate all arguments with **Ajv (JSON Schema Draft 2020-12)** and redact secrets from errors and tool outputs.
- **No Telemetry:** CodeForge-OSS sends **no** background telemetry, analytics, or line-count quotas.

---

## Connect to Claude Desktop or Cursor

Paste the generated server entrypoint into `claude_desktop_config.json` or `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "my-mcp-server": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/generated-mcp-server/dist/server.js"],
      "env": {
        "CODEFORGE_API_BASE_URL": "http://localhost:3000",
        "CODEFORGE_API_TOKEN": "${CODEFORGE_API_TOKEN}"
      }
    }
  }
}
```

---

## Commands

| Command | Purpose |
| :--- | :--- |
| `codeforge init` | Initialize `.codeforge` configuration in a project directory |
| `codeforge scan` | Scan source files statically and generate `.codeforge/manifest.json` |
| `codeforge info` | Display CodeForge configuration and last scan summary |
| `codeforge analyze` | Run code intelligence, risk classification, and optional AI semantic analysis |
| `codeforge generate` | Generate a standalone TypeScript MCP server from a scanned project |
| `codeforge build` | Scan a codebase and generate an MCP server in one step |
| `codeforge test` | Validate schemas, adapters, compilation, and MCP handshake on a generated server |
| `codeforge serve` | Serve a generated MCP server over `stdio` |
| `codeforge runtime` | Inspect or manage local MCP runtime health and configuration |
| `codeforge model` | `show`, `list`, `set`, `check`, and `reset` AI providers and per-stage models |
| `codeforge config` | `show`, `get`, `set`, `reset`, and `keys` management |
| `codeforge logs` | Display append-only scan and build session logs from `.codeforge/ledger.jsonl` |
| `codeforge update` | Check for or update the CodeForge CLI installation |
| `codeforge uninstall` | Remove CodeForge CLI global configuration safely |

---

## Language Support

| Language | Static Scan | Frameworks Detected | Generated Server |
| :--- | :---: | :--- | :--- |
| **TypeScript / JS** | ✅ | Express, NestJS, Fastify | TypeScript MCP (`stdio`) |
| **Python** | ✅ | FastAPI, Flask, Django | TypeScript MCP (`stdio` + Python bridge / HTTP) |
| **Go** | ✅ | net/http, Gin, Fiber, Echo | TypeScript MCP (`stdio` + HTTP) |
| **Java** | ✅ | Spring Boot | TypeScript MCP (`stdio` + HTTP) |
| **Rust** | ✅ | Actix, Axum, Rocket | TypeScript MCP (`stdio` + HTTP) |
| **C#** | ✅ | ASP.NET Core | TypeScript MCP (`stdio` + HTTP) |

---

## Architecture & Packages

```mermaid
flowchart LR
    Code["Source Code (TS / Python / Go / Java / Rust / C#)"] --> Scan["@omneaxa/scanner + @omneaxa/parsers/*"]
    Scan --> Manifest["@omneaxa/manifest (.codeforge/manifest.json)"]
    Manifest --> Intel["@omneaxa/intelligence (Risk & Call Graph)"]
    Intel --> AI["@omneaxa/ai-engine (Mock / Ollama / Opt-in Providers)"]
    AI --> Gen["@omneaxa/mcp-generator (TypeScript MCP Server)"]
    Gen --> Test["@omneaxa/testing (Draft 2020-12 + Protocol Tests)"]
    Test --> Run["@omneaxa/runtime & @omneaxa/mcp-client (stdio / HTTP)"]
```

| Package | Description |
| :--- | :--- |
| `apps/cli` (`@omneaxa/codeforge-cli`) | Developer CLI (`codeforge` binary) |
| `packages/core` | Orchestration (`scan`, `analyze`, `generate`) |
| `packages/scanner` | Incremental file discovery and AST extraction |
| `packages/parsers/*` | `typescript`, `python`, `go`, `java`, `rust`, `csharp` parsers |
| `packages/framework-detectors` | HTTP framework route & handler detection |
| `packages/manifest` | Zod schemas for `.codeforge/manifest.json` |
| `packages/intelligence` | Call graph, side-effect, and risk classification |
| `packages/ai-engine` | Multi-provider AI enrichment & schema suggestion |
| `packages/mcp-generator` | Standalone TypeScript MCP server emitter & validators |
| `packages/mcp-client` | Reusable MCP client (`stdio` + Streamable HTTP) |
| `packages/runtime` | Local MCP runtime and secret redaction |
| `packages/testing` | Schema, adapter, and E2E MCP protocol test orchestrator |
| `packages/shared` | Shared types, errors, and utilities |

---

## Development

```bash
git clone https://github.com/Akashpandit08/CodeForge-OSS.git
cd CodeForge-OSS
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

## Contributing & Security

- Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- To report a security issue, see [SECURITY.md](SECURITY.md).

## License

Licensed under the **[Apache License, Version 2.0](LICENSE)**.
