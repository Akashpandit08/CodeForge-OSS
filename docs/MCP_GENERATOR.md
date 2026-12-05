# CodeForge Phase 4 – MCP Generator

`@codeforge/mcp-generator` converts validated Phase 1–3 manifests into deterministic, security-gated MCP `ToolBlueprint` specifications and (in subsequent milestones) runnable MCP server projects.

## Milestone 1: Core & Tool Blueprint Planner

### Components

- **`ToolBlueprintSchema` (`src/types.ts`)**: Strict Zod schema describing each MCP tool candidate (`toolId`, `toolName`, descriptions, Draft 2020-12 `inputSchema`/`outputSchema`, `adapterType`, `endpoint`, `authRequired`, `riskLevel`, `suitable`, `approvalStatus`, `evidenceRefs`, `confidence`, `warnings`).
- **`evaluateToolApproval` (`src/policy/tool-approval-gate.ts`)**:
  - `critical` risk: **permanently blocked** (`rejected`).
  - `isSuitable === false` or missing/unknown Phase 2 risk: **blocked** (`rejected`).
  - `high` risk: excluded by default; requires explicit `allowHighRisk: true` (`approved_high_risk`).
  - Never overridden by Phase 3 AI outputs.
- **`selectAdapterForFunction` (`src/planners/adapter-selector.ts`)**:
  - `http`: Verified HTTP endpoint mapping with method and path.
  - `direct_typescript`: Standalone exported TypeScript function without class/framework coupling.
  - `python_subprocess`: Standalone public Python function without class/framework coupling (note: ordinary subprocesses are not full security sandboxes).
  - `unsupported`: Class methods/framework handlers without verified HTTP mappings or unexported functions.
- **`buildToolBlueprints` (`src/planners/tool-blueprint-builder.ts`)**:
  - Supports manifests with or without `aiAnalysis` (using deterministic fallback schemas when absent).
  - Enforces unique `toolName`s and deterministic ordering without mutating the input manifest.

### Target Runtime SDK

Generated TypeScript MCP servers use the official MCP TypeScript SDK v2 (`@modelcontextprotocol/server` `2.4.0`) with `@modelcontextprotocol/server/stdio` (`serveStdio`) and Ajv `8.20.0` Draft 2020-12 input validation.

## Milestone 2: TypeScript MCP Server & Emitters

### Generated Project Architecture

- `src/server.ts`: `createCodeForgeMcpServer()` + `serveStdio()` entry point (errors routed to `stderr` only).
- `src/tools.ts`: Registers only runtime-approved tools (`isRuntimeApprovedTool`), validates every call with Ajv Draft 2020-12 before adapter execution, and attaches descriptive MCP `annotations`.
- `src/adapters/http-adapter.ts`: Calls verified HTTP endpoints via `fetch` with `CODEFORGE_API_BASE_URL`, optional `CODEFORGE_API_TOKEN`, `AbortSignal.timeout`, and safe non-2xx error handling.
- `src/adapters/direct-typescript-adapter.ts`: Invokes explicitly mapped `directTargetPaths` modules without `eval()` or guessed imports.
- `src/security/input-validator.ts` & `output-sanitizer.ts`: Runtime Ajv 2020-12 validation, payload size bounds (`65,536` bytes input, `32,768` chars output), and best-effort secret redaction (not a guarantee against all sensitive data).

### Unsupported Cases & Limitations

- `unsupported` blueprints are skipped by the TypeScript emitter.
- `direct_typescript` tools without an explicit `directTargetPaths` entry are skipped rather than guessing relative imports.
- `python_subprocess` tools without an explicit `pythonTargetModules` entry are skipped rather than guessing module paths.
- Remote HTTP MCP transport and `codeforge generate` CLI are deferred to Milestone 4.

## Milestone 3: Python Bridge & Runtime Security

### Python Subprocess Bridge

- **Files**: `src/adapters/python-bridge-adapter.ts` + `python/codeforge_bridge.py` (emitted when `python_subprocess` tools are registered).
- **Requirements**: Python 3.10+ (`CODEFORGE_PYTHON_BIN`, default `python3`), controlled `CODEFORGE_PYTHON_WORKDIR`, and customer dependencies already installed in that environment (CodeForge never auto-installs packages).
- **JSON Contract**: Node.js spawns `python3 python/codeforge_bridge.py` with `shell: false` (never shell concatenation), writes `{ functionId, modulePath, functionName, args }` to `stdin`, and reads `{ ok, result | error }` from `stdout`. Diagnostics go to `stderr`.
- **Supported vs Unsupported**: Only standalone public functions (`!className && decorators.length === 0`) with explicit `pythonTargetModules` are eligible; framework-coupled FastAPI/Flask/Django handlers must use `http` adapters.
- **Limits**: `CODEFORGE_PYTHON_TIMEOUT_MS` (default `10000ms`), `1 MB` max stdout, `64 KB` max stderr.
- **Security Boundary**: **An ordinary subprocess is NOT a security sandbox.** It shares host OS/network/filesystem permissions with the MCP server user. Production execution of untrusted or sensitive customer code requires container/VM/OS-level sandboxing and resource quotas.

### Runtime Security Middleware (`src/security/runtime-middleware.ts`)

Every tool call passes through `executeWithSecurityMiddleware`:
1. Runtime approval check (`isRuntimeApprovedTool`: blocks `critical`, `unknown`, `suitable: false`).
2. Optional authorization check (`CODEFORGE_REQUIRE_AUTH=true` / `authRequired` against `CODEFORGE_MCP_AUTH_TOKEN`).
3. Ajv Draft 2020-12 input validation & `65,536`-byte input cap.
4. Execution timeout (`CODEFORGE_TOOL_TIMEOUT_MS`, default `15000ms`).
5. Best-effort output sanitization (`32,768` chars max) and structured JSON audit events on `stderr` (no raw payloads or secrets).

## Milestone 4: `codeforge generate` CLI & Client Setup

### Usage

```bash
# Deterministic generation (no AI key required)
codeforge generate --path examples/python-project --out ./generated-python-mcp

# With Phase 3 AI enrichment (offline mock)
codeforge generate --path examples/typescript-project --out ./generated-ts-mcp --ai --provider mock

# With external AI provider (requires OPENAI_API_KEY and explicit consent)
codeforge generate --path ./my-project --out ./generated-mcp --ai --provider openai --allow-network-upload
```

### Connecting to an MCP Client (Stdio)

After building the generated server (`npm install && npm run build`), configure your MCP client (e.g. Claude Desktop, Cursor, or MCP Inspector):

```json
{
  "mcpServers": {
    "my-codeforge-server": {
      "command": "node",
      "args": ["/absolute/path/to/generated-mcp/dist/server.js"],
      "env": {
        "CODEFORGE_API_BASE_URL": "http://localhost:3000",
        "CODEFORGE_API_TOKEN": ""
      }
    }
  }
}
```

### Build & Run a Generated Local Stdio Server

```bash
cd <generated-server-dir>
npm install
npm run build
npm start
```

### Python Source Projects & Generated Runtime Architecture

- Python source projects (FastAPI, Flask, Django, and Python functions) are analyzed and integrated through CodeForge's generated **TypeScript/Node.js** MCP runtime using `HttpAdapter` (for HTTP endpoints) and `PythonBridgeAdapter` + `python/codeforge_bridge.py` (for subprocess function calls).
- CodeForge does **not** currently emit a native Python MCP SDK server (`*_server.py`); all generated MCP servers run on Node.js 20+ with `@modelcontextprotocol/server` and Ajv Draft 2020-12 validation.
- Every generated `README.md` and `codeforge generate` output includes ready-to-copy JSON snippets for **Claude Desktop** (`claude_desktop_config.json`) and **Cursor** (`.cursor/mcp.json`), distinguishing local `stdio` from hosted HTTP (`codeforge serve --mode hosted`).
