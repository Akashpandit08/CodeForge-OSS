# CodeForge Adoption Guide: Python

This walkthrough demonstrates the end-to-end CodeForge workflow on the bundled Python example project (`examples/python-project`). All steps below run 100% offline using the built CLI (`apps/cli/dist/index.js`) and `web-tree-sitter` Python WASM parsing.

## Prerequisites

```bash
pnpm install
pnpm build
```

## 1. Select and Inspect the Example Project

`examples/python-project` contains Python source files (`app/main.py` and `app/services/orders.py`), `pyproject.toml`, and `requirements.txt`.

To initialize CodeForge configuration (use `--force` if `.codeforge/config.json` already exists):

```bash
node apps/cli/dist/index.js init --path examples/python-project --force
```

Expected output: initializes `.codeforge/config.json` and `.codeforge/metadata.json`.

## 2. Scan the Project

Run the deterministic scanner (optionally filtering to Python with `--language python`):

```bash
node apps/cli/dist/index.js scan --path examples/python-project --language python
```

Expected output:
- Parses Python ASTs via Tree-sitter, detects Python frameworks (e.g., FastAPI/Flask/Django when present in source/dependencies), and writes `.codeforge/manifest.json`.

## 3. Review Project Information

Display the stored project metadata and last scan summary:

```bash
node apps/cli/dist/index.js info --path examples/python-project
```

## 4. Run Code Intelligence & AI Enrichment

Run deterministic intelligence + offline mock AI enrichment (no network calls, no API key):

```bash
node apps/cli/dist/index.js analyze --path examples/python-project --ai --provider mock
```

## 5. Generate an MCP Server (with Python Bridge)

Generate a standalone TypeScript MCP server wrapping the Python project via CodeForge's Python bridge:

```bash
node apps/cli/dist/index.js generate --path examples/python-project --out .tmp-mcp-py --ai --provider mock --force
```

Expected output:
- Generates a standalone TypeScript MCP server under `.tmp-mcp-py/` with Python subprocess bridge adapters and security middleware.
- Critical/unknown-risk tools are blocked and high-risk tools remain excluded unless `--include-high-risk` is explicitly provided.

## 6. Run Offline Tests

Run the offline E2E, schema, and mocked adapter test suite against the Python example project:

```bash
node apps/cli/dist/index.js test --path examples/python-project
```

Or validate the generated MCP directory directly:

```bash
node apps/cli/dist/index.js test --generated .tmp-mcp-py
```

## 7. Validate and Serve Locally

Validate local runtime startup in dry-run mode:

```bash
node apps/cli/dist/index.js serve --mode local --path .tmp-mcp-py --dry-run
```

Or check runtime mode capabilities and offline lifecycle health:

```bash
node apps/cli/dist/index.js runtime info
node apps/cli/dist/index.js runtime health
```

Start the MCP server over `stdio` when ready to connect a local MCP client:

```bash
node apps/cli/dist/index.js serve --mode local --path .tmp-mcp-py --transport stdio
```

> **Note**: Python source projects are analyzed and integrated through CodeForge's generated **TypeScript/Node.js** MCP server runtime (`HttpAdapter` for HTTP endpoints and `PythonBridgeAdapter` + `python/codeforge_bridge.py` for direct Python functions). CodeForge does **not** currently emit a native Python MCP SDK server. Executing Python bridge tools at runtime (outside mocked adapter tests) requires Python 3 available on `PATH`. Remove `.tmp-mcp-py` when done.
