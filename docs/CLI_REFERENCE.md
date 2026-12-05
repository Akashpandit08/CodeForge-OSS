# CodeForge CLI Reference

All commands are invoked via `node apps/cli/dist/index.js <command>` (after `pnpm build`), or `codeforge <command>` when installed from a packed CLI binary.

Global options:
- `-V, --version` — Output the CLI version.
- `-h, --help` — Display help for the root command or any subcommand.

---

## 1. `codeforge init`
- **Syntax**: `codeforge init [-p, --path <dir>] [-n, --name <name>] [-f, --force]`
- **Purpose**: Initialize `.codeforge/config.json` and `.codeforge/metadata.json` in a project directory.
- **Options**:
  - `-p, --path <dir>`: Project root directory (default: `"."`).
  - `-n, --name <name>`: Override detected project name.
  - `-f, --force`: Overwrite existing CodeForge configuration (default: `false`).
- **Example**: `node apps/cli/dist/index.js init --path examples/typescript-project --force`
- **Expected output**: Prints `Initialized CodeForge for "<name>"` with `Config` and `Metadata` paths.
- **Common errors**: Refuses to overwrite existing `.codeforge/config.json` unless `--force` is passed (exit `1`).

## 2. `codeforge scan`
- **Syntax**: `codeforge scan [-p, --path <dir>] [-l, --language <lang>] [-v, --verbose] [-o, --output text|json]`
- **Purpose**: Scan a TypeScript or Python project deterministically and write `.codeforge/manifest.json`.
- **Options**:
  - `-p, --path <dir>`: Project root directory (default: `"."`).
  - `-l, --language <lang>`: Filter language(s): `typescript`, `python`, `go`, `java`, `rust`, `csharp`.
  - `--discover`: Incremental discovery scan using `.codeforge/surface-cache.json`.
  - `--resume`: Resume an interrupted or partial scan from `.codeforge/surface-cache.json`.
  - `--max-time <duration>`: Maximum scan duration (e.g., `500ms`, `10s`, `5m`) before saving checkpoint and exiting non-zero.
  - `-v, --verbose`: Enable verbose output and warnings (default: `false`).
  - `-o, --output <format>`: Output format: `text` | `json` (default: `"text"`).
- **Example**: `node apps/cli/dist/index.js scan --path examples/python-project --language python`
- **Expected output**: Prints scan summary (languages, frameworks, functions, endpoints, MCP candidates) and saves `.codeforge/manifest.json`.
- **Common errors**: Non-existent `--path` or invalid `--language` exits `1`.

## 3. `codeforge info`
- **Syntax**: `codeforge info [-p, --path <dir>] [-o, --output text|json]`
- **Purpose**: Display CodeForge project metadata and last scan summary.
- **Options**:
  - `-p, --path <dir>`: Project root directory (default: `"."`).
  - `-o, --output <format>`: Output format: `text` | `json` (default: `"text"`).
- **Example**: `node apps/cli/dist/index.js info --path examples/typescript-project`
- **Expected output**: Prints initialization status, detected languages/frameworks, entity counts, and last scan status.

## 4. `codeforge analyze`
- **Syntax**: `codeforge analyze [-p, --path <dir>] [--ai] [--provider mock|openai|anthropic] [--model <name>] [--max-candidates <n>] [--concurrency <n>] [--cache|--no-cache] [--allow-network-upload] [-o, --output text|json]`
- **Purpose**: Run Phase 1/2 static analysis and optional Phase 3 AI semantic enrichment.
- **Options**:
  - `-p, --path <dir>`: Project root directory (default: `"."`).
  - `--ai`: Enable AI semantic analysis and tool description/schema generation (default: `false`).
  - `--provider <name>`: AI provider: `mock` | `openai` | `anthropic` (default: `"mock"`).
  - `--model <name>`: Override AI model name.
  - `--max-candidates <n>`: Maximum candidates to analyze with AI.
  - `--concurrency <n>`: Concurrent AI requests (default: `"3"`).
  - `--cache` / `--no-cache`: Enable or disable local AI analysis cache (default: `true`).
  - `--discover`: Run incremental discovery scan, persist `.codeforge/surface-cache.json` and `.codeforge/manifest.json` without generating MCP files.
  - `--resume`: Resume an interrupted or partial scan from `.codeforge/surface-cache.json`.
  - `--max-time <duration>`: Maximum scan duration (e.g. `500ms`, `10s`, `5m`) before saving a resumable checkpoint and exiting non-zero.
  - `--allow-network-upload`: Explicitly authorize sending bounded code snippets to an external AI provider (default: `false`).
  - `-o, --output <format>`: Output format: `text` | `json` (default: `"text"`).
- **Example**: `node apps/cli/dist/index.js analyze --path examples/typescript-project --ai --provider mock`
- **Common errors**: Using `--provider openai|anthropic` without `--allow-network-upload` or without `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` exits `1`.

## 5. `codeforge generate`
- **Syntax**: `codeforge generate [-p, --path <dir>] --out <dir> [--transport stdio] [--auto | --endpoints <list> | --all-endpoints | --custom --query <request>] [--yes] [--include-high-risk] [--ai] [--provider <name>] [--model <name>] [--base-url <url>] [--region <r>] [--project <id>] [--aws-profile <name>] [--allow-network-upload] [-f, --force] [-o, --output text|json]`
- **Purpose**: Generate a standalone TypeScript MCP server project from a scanned project, with automatic ranking, endpoint selection, or natural-language query matching.
- **Options**:
  - `-p, --path <dir>`: Source project root directory (default: `"."`).
  - `--out <dir>`: Output directory for generated MCP server.
  - `--auto`: Discover and rank suitable tools automatically, preview them, and require confirmation (`--yes` in CI).
  - `--endpoints <list>`: Comma-separated endpoints (`"METHOD /path"`, `"/path"`, or tool/handler names) to include.
  - `--all-endpoints`: Generate tools for all eligible discovered HTTP endpoints.
  - `--custom --query <request>`: Map a natural-language description to discovered functions/endpoints without inventing unverified tools (requires confirmation or `--yes`).
  - `--yes`: Confirm generation without interactive prompt.
  - `--transport <type>`: MCP transport: `stdio` (default: `"stdio"`).
  - `--include-high-risk`: Explicitly include high-risk tools (excluded by default: `false`).
  - `--ai`, `--provider`, `--model`, `--base-url`, `--region`, `--project`, `--aws-profile`, `--allow-network-upload`: Same as `analyze`.
  - `-f, --force`: Overwrite existing output directory (default: `false`).
  - `-o, --output <format>`: Output format: `text` | `json` (default: `"text"`).
- **Examples**:
  - `node apps/cli/dist/index.js generate --path examples/typescript-project --out .tmp-mcp-ts --auto --yes`
  - `node apps/cli/dist/index.js generate --path examples/typescript-project --out .tmp-mcp-ts --all-endpoints`
  - `node apps/cli/dist/index.js generate --path examples/typescript-project --out .tmp-mcp-ts --custom --query "Retrieve users and orders" --yes`
- **Common errors**: Missing `--out`, conflicting mode flags, invalid endpoint identifiers, unmatched `--custom --query`, or missing `--yes` in non-interactive `--auto`/`--custom` mode exits `1`.

## 6. `codeforge test`
- **Syntax**: `codeforge test [-p, --path <dir>] [--generated <dir>] [-o, --output text|json] [--concurrency <n>] [--timeout <ms>] [--fail-on info|low|medium|high|critical] [--include-high-risk] [--fail-on-warning]`
- **Purpose**: Run offline end-to-end, Draft 2020-12 schema, and mocked adapter tests for a source project or generated MCP directory.
- **Options**:
  - `-p, --path <dir>`: Source project root directory to test end-to-end (default: `"."`).
  - `--generated <dir>`: Existing generated MCP project directory to validate.
  - `-o, --output <format>`: Output format: `text` | `json` (default: `"text"`).
  - `--concurrency <n>`: Maximum concurrent test workers (default: `"4"`).
  - `--timeout <ms>`: Per-test timeout in milliseconds (default: `"5000"`).
  - `--fail-on <severity>`: Fail when defects meet or exceed severity (`info|low|medium|high|critical`, default: `"low"`).
  - `--include-high-risk`: Include high-risk tools in source-project E2E generation (default: `false`).
  - `--fail-on-warning`: Fail if warnings are emitted (default: `false`).
- **Example**: `node apps/cli/dist/index.js test --path examples/typescript-project`

## 7. `codeforge serve`
- **Syntax**: `codeforge serve [-m, --mode local|hosted] [-p, --path <dir>] [--transport stdio] [-c, --config <file>] [--timeout <ms>] [--concurrency <n>] [-v, --verbose] [--project-id <id>] [--endpoint <url>] [--tenant-id <id>] [--tenant <id>] [--token-env <var>] [-o, --output text|json] [--dry-run]`
- **Purpose**: Serve a generated MCP server in `local` (`stdio`) or `hosted` (`streamable_http`) runtime mode.
- **Key Options**:
  - `-m, --mode <mode>`: `local` | `hosted` (default: `"local"`).
  - `-p, --path <dir>`: Generated MCP project directory in local mode (default: `"."`).
  - `--transport <type>`: MCP transport (`stdio` for local mode, default: `"stdio"`).
  - `-c, --config <file>`, `--timeout <ms>`, `--concurrency <n>`, `-v, --verbose`.
  - `--project-id <id>`, `--endpoint <url>`, `--tenant-id <id>` / `--tenant <id>`, `--token-env <var>` (hosted mode).
  - `--dry-run`: Validate configuration without starting the server (default: `false`).
- **Common errors**: Unsupported transport (e.g., `--mode local --transport sse`), literal secret tokens on CLI, or missing hosted HTTPS endpoint exit `1`.

## 8. `codeforge runtime`
- **Subcommands**:
  - `codeforge runtime info [-m, --mode local|hosted] [-p, --path <dir>] [--project-id <id>] [--endpoint <url>] [--tenant-id <id>] [--tenant <id>] [--token-env <var>] [-o, --output text|json]` — Display runtime mode capabilities and security boundaries.
  - `codeforge runtime health [...same options...]` — Run offline runtime configuration and lifecycle health check.

## 9. `codeforge model`
- **Purpose**: Inspect, configure, health-check, and reset local or cloud AI provider settings with configuration precedence (**CLI flags → project `.codeforge/config.json` → global `~/.codeforge/config.json` → provider defaults**).
- **Subcommands**:
  - `codeforge model [-p, --path <dir>] [-o, --output text|json]` — Display effective resolved provider, per-stage models (`triage`, `generate`, `verify`), and credential source without revealing secrets.
  - `codeforge model list [-o, --output text|json]` — List all 10 supported providers (`mock`, `ollama`, `openai`, `anthropic`, `groq`, `xai`, `openrouter`, `openai-compatible`, `bedrock`, `vertex`), default models, and credential status.
  - `codeforge model set --provider <name> [--model <id>] [--triage <id>] [--generate <id>] [--verify <id>] [--base-url <url>] [--region <r>] [--project <id>] [--aws-profile <name>] [--global] [--save-key <key>] [--yes] [-p, --path <dir>]` — Save project or global AI config. `--save-key` stores API keys in the OS credential store (Windows Credential Manager, macOS Keychain, Linux Secret Service) via `@napi-rs/keyring` and never writes raw keys to JSON. If OS keyring storage is unavailable, it fails clearly and recommends environment variables rather than falling back to plaintext.
  - `codeforge model check [--provider <name>] [--stage triage|generate|verify] [--base-url <url>] [--region <r>] [--project <id>] [--aws-profile <name>] [-p, --path <dir>]` — Verify credentials and endpoint reachability/health.
  - `codeforge model reset [--global] [--yes] [-p, --path <dir>]` — Reset project or global `ai` configuration to defaults (requires interactive confirmation or `--yes`; preserves unrelated settings and OS credentials).

## 10. `codeforge config` & `codeforge config keys`
- **Purpose**: Inspect, validate, and update project/global JSON configuration (with secrets redacted and forbidden from JSON) and manage OS-backed provider API keys.
- **Subcommands**:
  - `codeforge config show [-p, --path <dir>] [--global] [-o, --output text|json]` — Show precedence order (`CLI -> Project -> Global -> Defaults`) and redacted configuration.
  - `codeforge config get <key> [-p, --path <dir>] [--global] [-o, --output text|json]` — Read a configuration value by dot-path.
  - `codeforge config set <key> <value> [-p, --path <dir>] [--global]` — Set and schema-validate a configuration value (rejects secret keys).
  - `codeforge config reset [-p, --path <dir>] [--global] [--yes]` — Reset project or global config to defaults (requires confirmation or `--yes`; preserves OS keyring credentials).
  - `codeforge config keys list [-p, --path <dir>] [-o, --output text|json]` — List provider credential status without exposing raw keys.
  - `codeforge config keys check --provider <name> [-p, --path <dir>]` — Check whether a credential exists in env or OS keyring.
  - `codeforge config keys set --provider <name> --key <secret> [--global] [--yes] [-p, --path <dir>]` — Save or replace an API key in the OS credential store.
  - `codeforge config keys remove --provider <name> [--global] [--yes] [-p, --path <dir>]` — Remove a saved API key from the OS credential store.

## 11. `codeforge update` & `codeforge uninstall`
- **Update**:
  - `codeforge update --check [-o, --output text|json]` — Detect installation method (`source-workspace`, `npm-global`, `pnpm-global`) and check registry version cleanly (handles offline/unpublished states).
  - `codeforge update [--yes]` — Updates supported global `npm`/`pnpm` installations after confirmation; refuses unsafe self-update for source checkouts and prints `git pull && pnpm install && pnpm build`.
- **Uninstall**:
  - `codeforge uninstall [--dry-run] [--yes] [--clean-global-config] [--clean-credentials] [-o, --output text|json]` — Safely uninstalls global CLI packages while preserving user projects, source checkouts, unrelated packages, and other apps' credentials.
