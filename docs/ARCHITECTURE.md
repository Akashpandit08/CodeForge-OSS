# CodeForge Architecture

CodeForge is a modular `pnpm` TypeScript monorepo designed around static-only analysis, acyclic package dependencies, deterministic outputs, and strict tenant/security boundaries.

## 1. Overall CodeForge Architecture

```mermaid
flowchart TB
    CLI["apps/cli (@codeforge/cli)"] --> Core["packages/core"]
    CLI --> Testing["packages/testing"]
    CLI --> Runtime["packages/runtime"]

    Core --> Scanner["packages/scanner"]
    Core --> Parsers["packages/parsers/typescript & python"]
    Core --> Detectors["packages/framework-detectors"]
    Core --> Intel["packages/intelligence"]
    Core --> AI["packages/ai-engine"]
    Core --> Gen["packages/mcp-generator"]
    Core --> Manifest["packages/manifest"]

    DashWeb["apps/dashboard-web"] -->|"/api (Vite proxy)"| DashAPI["apps/dashboard-api"]
    DashAPI --> Core
    DashAPI --> Gen
    DashAPI --> Testing
    DashAPI --> Hosting["packages/hosting"]
    Hosting --> Runtime

    All["All Packages"] --> Shared["packages/shared"]
```

The CLI (`apps/cli`) and Dashboard API (`apps/dashboard-api`) both reuse `@codeforge/core`, `@codeforge/mcp-generator`, `@codeforge/testing`, and `@codeforge/runtime` without duplicating business logic, while `@codeforge/hosting` provides the control plane, Docker/gateway execution, and enterprise security services.

## 2. Project Scanning Workflow

```mermaid
flowchart LR
    Dir["Target Project Directory"] --> Scan["@codeforge/scanner (safe traversal)"]
    Scan --> TS["@codeforge/parser-typescript"]
    Scan --> PY["@codeforge/parser-python (WASM)"]
    TS --> Detect["@codeforge/framework-detectors"]
    PY --> Detect
    Detect --> Out[".codeforge/manifest.json"]
```

`@codeforge/scanner` recursively discovers files while skipping symlinks, `node_modules`, and build artifacts; the TypeScript and Python parsers extract AST entities; `@codeforge/framework-detectors` collects framework evidence; and `@codeforge/manifest` writes a deterministic `.codeforge/manifest.json`.

## 3. Code Intelligence Workflow

```mermaid
flowchart LR
    Entities["Parsed Functions, Classes & Routes"] --> Calls["Call Graph Builder"]
    Calls --> Map["Controller-Service-DB Mapping"]
    Map --> Auth["Auth & Side-Effect Detection"]
    Auth --> Risk["Risk Classification (low..critical)"]
```

`@codeforge/intelligence` links functions and endpoints into call graphs, identifies database and authentication boundaries, detects side effects, and assigns each candidate tool a risk level (`low`, `medium`, `high`, `critical`, or `unknown`).

## 4. AI Analysis & Generation Workflow

```mermaid
flowchart LR
    Man["Manifest + Intelligence"] --> Ctx["Bounded & Sanitized Context"]
    Ctx --> Cache{"Local AI Cache Hit?"}
    Cache -->|Yes| Spec["Tool Description & Draft 2020-12 Schema"]
    Cache -->|No| Prov{"AI Provider"}
    Prov -->|"mock (offline)"| Spec
    Prov -->|"openai / anthropic (opt-in)"| Spec
    Spec --> Gen["@codeforge/mcp-generator"]
```

`@codeforge/ai-engine` builds bounded, secret-sanitized snippets, checks `.codeforge/ai-cache.json`, and uses either the offline `mock` provider or an explicitly opted-in external provider (`--allow-network-upload`) to produce tool descriptions and schemas for `@codeforge/mcp-generator`.

## 5. Monorepo Packages & Applications
- **Applications (`apps/`)**: `cli` (`@codeforge/cli`), `dashboard-api` (`@codeforge/dashboard-api`, private), `dashboard-web` (`@codeforge/dashboard-web`, private).
- **Core Libraries (`packages/`)**: `shared`, `scanner`, `parsers/typescript`, `parsers/python`, `framework-detectors`, `intelligence`, `manifest`, `ai-engine`, `mcp-generator`, `testing`, `runtime`, `core`, and `hosting` (private).
- **Design Principles**: Zero user-code execution during scanning, acyclic dependency graph, deterministic sorting/SHA-256 IDs, and Zod schema validation at all boundaries.
