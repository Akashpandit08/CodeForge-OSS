<div align="center">

# CodeForge-OSS by Omneaxa

**Open-source CLI and code-intelligence toolkit to turn existing codebases into tested, policy-gated Model Context Protocol (MCP) servers — without executing your source code.**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-orange.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933.svg)](https://nodejs.org)
[![pnpm 9+](https://img.shields.io/badge/pnpm-9%2B-f69220.svg)](https://pnpm.io)
[![Languages](https://img.shields.io/badge/Languages-TS%20%7C%20Python%20%7C%20Go%20%7C%20Java%20%7C%20Rust%20%7C%20C%23-blue.svg)](#supported-languages--frameworks)

[Installation](#installation) • [Quick Start](#quick-start) • [CLI Commands](#cli-commands) • [Architecture](#architecture) • [Packages](#packages) • [License](#license)

</div>

---

## Overview

**CodeForge-OSS** scans backend repositories statically, extracts routes, functions, and schemas into a structured manifest, classifies risk before emitting tools, generates standalone TypeScript MCP servers (`stdio` and Streamable HTTP), and validates them with Draft 2020-12 JSON Schema checks and protocol handshake tests.

### Key Capabilities
- **Static-Only Multi-Language Scanning:** Supports TypeScript/JavaScript (`NestJS`, `Express`, `Fastify`), Python (`FastAPI`, `Flask`, `Django`), Go, Java, Rust, and C# without importing or executing your application code.
- **One-Command MCP Generation:** Run `codeforge build ./my-app` (or `scan` → `generate` → `test` → `serve`) to create a complete, runnable TypeScript MCP server project.
- **Deterministic Risk & Approval Gates:** Classifies tools (`low`, `medium`, `high`, `critical`, `unknown`), blocks `critical`/`unknown` operations, and keeps `high`-risk tools disabled unless explicitly opted in (`--include-high-risk`).
- **Offline-First & Multi-Provider AI:** Works 100% locally with `--provider mock` or local **Ollama**; optional external providers (`openai`, `anthropic`, `groq`, `xai`, `openrouter`) require explicit `--allow-network-upload`.
- **Automated Verification:** Validates generated projects (`tsc`, input/output JSON Schemas, adapter behavior, and MCP protocol handshake) before serving.

---

## Prerequisites

- **Node.js** `>= 20.0.0`
- **pnpm** `>= 9.0.0` (`corepack enable` or `npm install -g pnpm`)
- **Git**

---

## Installation

### Install from Source (Recommended)

```bash
# 1. Clone the open-source repository
git clone https://github.com/Akashpandit08/CodeForge-OSS.git
cd CodeForge-OSS

# 2. Install workspace dependencies
pnpm install

# 3. Build all public packages and the CLI
pnpm build

# 4. Verify the CLI works
node apps/cli/dist/index.js --help
```

### Link `codeforge` Globally (use `codeforge` from any folder)

```bash
# From inside CodeForge-OSS
pnpm --filter @codeforge/cli link --global

# Verify global command
codeforge --help
```

---

## Quick Start

### Option A — Generate an MCP Server in One Command

```bash
codeforge build ./path/to/your-backend-project
```

### Option B — Step-by-Step Workflow

```bash
# 1. Initialize .codeforge config in your project
codeforge init ./my-backend

# 2. Scan source files into .codeforge/manifest.json
codeforge scan ./my-backend

# 3. Run code intelligence and risk classification
codeforge analyze ./my-backend

# 4. Generate a standalone TypeScript MCP server
codeforge generate ./my-backend --all-endpoints --yes

# 5. Validate schemas, compilation, and MCP handshake
codeforge test ./my-backend

# 6. Serve over stdio for Claude Desktop / Cursor / MCP clients
codeforge serve ./my-backend
```

---

## Connect to Claude Desktop or Cursor

Add the generated server entrypoint (`dist/server.js`) to your MCP client configuration (`claude_desktop_config.json` or `.cursor/mcp.json`):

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

## CLI Commands

| Command | Description |
| :--- | :--- |
| `codeforge init` | Initialize CodeForge configuration in a project directory |
| `codeforge scan` | Scan a software project and generate `.codeforge/manifest.json` |
| `codeforge info` | Display CodeForge project configuration and last scan summary |
| `codeforge analyze` | Run code intelligence and optional AI semantic analysis on a project |
| `codeforge generate` | Generate a standalone TypeScript MCP server from a scanned project |
| `codeforge build` | Scan a codebase and generate an MCP server in one step |
| `codeforge test` | Validate and test a generated MCP server project |
| `codeforge serve` | Serve a generated MCP server over stdio |
| `codeforge runtime` | Inspect or manage local MCP runtime health and configuration |
| `codeforge model` | Inspect and configure AI providers and per-stage model settings |
| `codeforge config` | Inspect, update, or reset CodeForge configuration and credentials |
| `codeforge logs` | Display append-only scan and build session logs from `.codeforge/ledger.jsonl` |
| `codeforge update` | Update the CodeForge CLI installation |
| `codeforge uninstall` | Uninstall CodeForge CLI global configuration |

See [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md) for all flags and examples.

---

## Architecture

```mermaid
flowchart LR
    Code["Source Repository (TS / Python / Go / Java / Rust / C#)"] --> Scan["@codeforge/scanner + @codeforge/parsers/*"]
    Scan --> Manifest["@codeforge/manifest (.codeforge/manifest.json)"]
    Manifest --> Intel["@codeforge/intelligence (Risk & Call Graph)"]
    Intel --> AI["@codeforge/ai-engine (Mock / Ollama / Opt-in Cloud)"]
    AI --> Gen["@codeforge/mcp-generator (MCP Server Emitter)"]
    Gen --> Test["@codeforge/testing (Schema + Protocol Validation)"]
    Test --> Run["@codeforge/runtime & @codeforge/mcp-client (stdio / HTTP)"]
```

---

## Supported Languages & Frameworks

- **TypeScript / JavaScript:** Express, NestJS, Fastify, standalone functions
- **Python:** FastAPI, Flask, Django, standalone functions
- **Go, Java, Rust, C#:** Static AST extraction via `@codeforge/parsers/*`

---

## Packages

| Package | Purpose |
| :--- | :--- |
| `apps/cli` (`@codeforge/cli`) | Developer CLI (`codeforge` binary) |
| `packages/core` | Orchestration (`analyze`, `scan`, `generate` pipeline) |
| `packages/scanner` | File discovery and incremental AST scanning |
| `packages/parsers/*` | Language parsers (`typescript`, `python`, `go`, `java`, `rust`, `csharp`) |
| `packages/framework-detectors` | Framework detection (`Express`, `NestJS`, `FastAPI`, etc.) |
| `packages/manifest` | Zod schemas for `.codeforge/manifest.json` |
| `packages/intelligence` | Call-graph, side-effect, and risk classification |
| `packages/ai-engine` | Multi-provider AI enrichment and Draft 2020-12 schema suggestion |
| `packages/mcp-generator` | Standalone TypeScript MCP server emitter & validators |
| `packages/mcp-client` | Reusable MCP client (`stdio` + Streamable HTTP) |
| `packages/runtime` | Local MCP runtime and secret redaction |
| `packages/testing` | Automated schema, adapter, and E2E MCP testing |
| `packages/shared` | Shared types, error classes, and utilities |

---

## Documentation

- [Getting Started](docs/GETTING_STARTED.md)
- [Installation Guide](docs/INSTALLATION.md)
- [CLI Reference](docs/CLI_REFERENCE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [MCP Generator](docs/MCP_GENERATOR.md)
- [Testing Engine](docs/TESTING_ENGINE.md)
- [Security](SECURITY.md)

---

## License

Licensed under the **Apache License 2.0** — see [LICENSE](LICENSE) for full terms.
