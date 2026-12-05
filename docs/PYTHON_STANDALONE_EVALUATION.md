# Python Standalone MCP Generation — Evaluation & Architecture Proposal

## 1. Current Implementation Audit

CodeForge currently supports Python targets through a **TypeScript-to-Python stdio bridge** (`packages/mcp-generator/src/emitters/python-emitter.ts`):
- `emitPythonBridgeAdapter()` emits `src/adapters/python-bridge-adapter.ts` (`PythonBridgeAdapter`), which spawns `python3` (`CODEFORGE_PYTHON_BIN`) running `python/codeforge_bridge.py` (`emitPythonBridgeScript()`).
- The generated MCP server itself is TypeScript (`@modelcontextprotocol/server`), which handles:
  - `ToolApprovalGate` (`critical`/`unknown` blocked, `high` gated by `allowHighRisk`)
  - Draft 2020-12 JSON Schema input validation (`Ajv`)
  - Runtime security middleware (`executeWithSecurityMiddleware`)
  - Output sanitization (`sanitizeOutputText`)
  - Subprocess timeouts (`CODEFORGE_PYTHON_TIMEOUT_MS`) and stdout/stderr size caps (`1 MiB` / `64 KiB`).

## 2. Feasibility Assessment & Verified Blocker

- **Local Environment Check**:
  - `python --version`: `Python 3.14.6`
  - `python -c "import mcp; print('mcp_ok')"`: **Failed** (`ModuleNotFoundError: No module named 'mcp'`)
- **Blocker**:
  - The official MCP Python SDK (`mcp`) is **not installed** in the local environment, and CodeForge's offline test suite cannot depend on network `pip install` calls or unverified runtime packages.
  - Therefore, standalone Python MCP server generation is **NOT implemented** in Milestone 3, and existing Python bridge generation remains the supported path.

## 3. Architecture Proposal (Future Milestone)

When an optional Python-native emitter (`emitPythonStandaloneMcpProject`) is added in a future milestone:
1. **Shared Blueprint & Approval Reuse**: Consume the exact same `ToolBlueprintBuildResult` from `buildToolBlueprints()` and enforce `ToolApprovalGate` before emitting any tool.
2. **Official SDK**: Emit `pyproject.toml` depending on `mcp>=1.0.0`, `pydantic>=2.0`, and `jsonschema>=4.0` (Draft 2020-12), with `server.py` using `mcp.server.fastmcp.FastMCP`.
3. **Security Parity**:
   - Port `InputValidator` (JSON Schema Draft 2020-12 check), `output_sanitizer.py` (secret redaction + truncation), and `runtime_middleware.py` (approval check + optional bearer token check).
   - Reuse `.env.example` placeholders (`CODEFORGE_API_BASE_URL`, `CODEFORGE_API_TOKEN`, `CODEFORGE_HTTP_TIMEOUT_MS`).
4. **Testing Gate**: Validate with an offline Python `venv` containing cached `mcp` wheels for installation, `stdio` startup, and `tools/call` invocation tests.
