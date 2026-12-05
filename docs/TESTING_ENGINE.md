# CodeForge Phase 5 – Testing Engine (`@codeforge/testing`)

`@codeforge/testing` provides a deterministic, extensible validation and test execution framework for CodeForge MCP servers.

## Architecture (Milestone 1)

- **`types.ts`**: Defines `TestCategory` (`schema`, `input_validation`, `output_validation`, `adapter`, `runtime`, `security`, `permissions`, `integration`, `end_to_end`), `TestStatus` (`passed`, `failed`, `skipped`, `error`), `TestSeverity` (`info`, `low`, `medium`, `high`, `critical`), and strict Zod schemas (`TestResultSchema`, `TestSummarySchema`, `TestReportSchema`).
- **`test-registry.ts`**: `TestRegistry` registers named test handlers, rejects duplicate IDs, and filters by category and enabled status.
- **`test-config.ts`**: `TestEngineConfigSchema` validates `maxConcurrency` (default `4`), `defaultTimeoutMs` (default `5000`), `perTestTimeouts`, `enabledCategories`, `severityThreshold` (default `low`), `failOnWarning` (default `false`), and `AbortSignal`.
- **`test-context.ts`**: `createTestExecutionContext` provides per-test `AbortSignal`, silent/structured logger, and secret redaction (`redact`).
- **`test-runner.ts`**: `TestRunner` executes test cases with bounded concurrency, per-test timeouts, `AbortSignal` cancellation, and failure isolation.
- **`test-result-collector.ts`**: `TestResultCollector` redacts secrets from `message` and `errorDetails`, validates each result with `TestResultSchema`, and sorts deterministically by `id`.
- **`test-report.ts`**: `buildTestReport` computes `TestSummary` (`total`, `passed`, `failed`, `skipped`, `errors`, `passPercentage`, `overallStatus`, `totalDurationMs`).
- **`test-orchestrator.ts`**: `TestOrchestrator` coordinates registry, config, runner, collector, and reporting.

## Security Boundaries & Execution Limits

- Never executes arbitrary customer source code or auto-installs customer dependencies in Milestone 1.
- Never uploads source code or exposes credentials in test reports.
- Successful compilation is never treated as proof of runtime safety; Phase 2 approval gates remain immutable.

## Planned Future Milestones

- **Milestone 3**: Mocked Adapter, Runtime & Security Penetration Test Suites.
- **Milestone 4**: Full `codeforge test` CLI Workflow & Reporting Integration.

## Milestone 2: Schema Testing Engine

- **`SchemaTestRunner` (`src/schema/schema-test-runner.ts`)**: Strict Ajv `8.20.0` Draft 2020-12 compiler & validator with bounded schema/payload sizes (`65,536` bytes default) and format checks (`email`, `uuid`, `uri`, `date-time`).
- **`generateInputSchemaCases` & `generateOutputSchemaCases` (`src/schema/input-schema-tests.ts`, `output-schema-tests.ts`)**: Deterministically generate compilation, valid representative, missing required, invalid type, null/nullable, `additionalProperties: false`, enum, string/numeric/array boundary, format, and nested object tests.
- **`registerSchemaTests` (`src/schema/schema-test-generator.ts`)**: Registers `schema`, `input_validation`, and `output_validation` tests into `TestRegistry` without executing customer code.
- **Skipped Conditions & Limitations**: When a required field has no static type annotation or a tool has no `outputSchema`, tests are marked `skipped` rather than guessing business values; schema validation does not prove business logic correctness or runtime security.

## Milestone 3: Adapter Testing Engine

- **Adapter Modules (`packages/testing/src/adapter/`)**:
  - `adapter-test-types.ts`: Defines `AdapterTargetInput`, `AdapterTestCaseSpec`, mock HTTP/Direct/Python configs, and `RuntimePolicyExecutionInput`.
  - `adapter-test-runner.ts`: Implements `TestableHttpAdapter`, `TestableDirectTypeScriptAdapter`, `TestablePythonBridgeAdapter`, `executeWithTestableSecurityGate`, and `sanitizeAdapterText`.
  - `http-adapter-tests.ts`, `direct-adapter-tests.ts`, `python-adapter-tests.ts`: Deterministic offline test generators per adapter type.
  - `adapter-test-generator.ts`: `blueprintsToAdapterTargets`, `generateAdapterTestsForTarget`, and `registerAdapterTests` integrating with `TestRegistry` and `TestOrchestrator` under `adapter`, `runtime`, `permissions`, and `integration`.
- **HTTP Adapter Coverage (Mocked `fetchFn`)**: HTTP method & URL construction, `:param`/`{param}` path substitution, GET/HEAD query serialization, POST JSON body & `Accept`/`Content-Type` headers, Bearer auth header injection without secret leakage, JSON/empty/non-JSON responses, 4xx/5xx error handling, network failures, `AbortSignal` timeout & cancellation, response-size limits, and error redaction.
- **Direct TypeScript Adapter Coverage (Isolated Fixtures & Handlers)**: Explicit module/export resolution, ordered argument mapping, return value serialization, synchronous exceptions, rejected promises, missing exports, invalid target metadata, timeouts, output size truncation, and secret redaction.
- **Python Subprocess Bridge Coverage (Mocked `spawnFn`)**: Explicit `modulePath`/`functionName` validation, `shell: false` with argument arrays, JSON stdin/stdout contract, invalid JSON & empty stdout rejection, non-zero exit codes, signal crashes, `SIGTERM` timeout termination, stdout/stderr byte limits, stderr secret redaction, shell-injection identifier blocking, and `ENOENT` missing Python binary handling.
- **Runtime & Permission Checks**: Verifies rejected tools, `critical`/`unknown` risk tools, and unauthorized calls are blocked before adapter invocation; high-risk tools require `approved_high_risk`; Ajv Draft 2020-12 input validation runs prior to adapter execution; timeouts and output redaction are enforced. MCP annotations are never treated as security enforcement.
- **Mocking Strategy & Known Limitations**: All adapter tests run 100% offline using injected `fetchFn`, isolated fixture module maps/handlers, and mocked `spawnFn` (`PassThrough` + `EventEmitter`). Mocked adapter tests verify adapter contract logic, validation ordering, and redaction behavior—they do **not** make real external requests, execute customer source files, auto-install dependencies, or prove production OS-level sandbox isolation (ordinary Node.js/Python subprocesses are not security sandboxes).


## Milestone 4: End-to-End Testing Engine

- **E2E Modules (`packages/testing/src/e2e/`)**:
  - `e2e-test-types.ts`: Defines `E2ERunOptions`, `E2EToolSummary`, `E2EGeneratedProjectValidation`, and `E2EConsolidatedReport`.
  - `e2e-test-runner.ts`: Implements `validateGeneratedProjectDirectory`, `snapshotSourceTreeHashes`, `compareTreeHashes`, and `extractRegisteredToolNamesFromToolsTs`.
  - `e2e-test-generator.ts`: Registers `end_to_end`, `security`, `schema`, `input_validation`, `output_validation`, `adapter`, `runtime`, `permissions`, and `integration` tests into `TestRegistry`.
  - `e2e-test-report.ts`: `buildConsolidatedE2EReport` and `formatE2EReportText` aggregate results by category, adapter type, tool approval/risk status, and severity thresholds.
  - `e2e-test-orchestrator.ts`: `E2ETestOrchestrator` runs either the full Phase 1–5 offline pipeline (`projectPath` -> temp output dir) or validates an existing generated MCP project (`generatedProjectPath`).
- **CLI Usage (`codeforge test`)**:
  - `codeforge test --path ./project` — runs full offline E2E pipeline (scan -> intelligence -> mock AI -> blueprints -> temp MCP generation -> validation -> schema & mocked adapter tests).
  - `codeforge test --generated ./generated-mcp` — validates an existing generated MCP project directory.
  - Supports `--output text|json`, `--concurrency <n>`, `--timeout <ms>`, `--fail-on <severity>`, `--include-high-risk`, `--fail-on-warning`, and `SIGINT`/`SIGTERM` `AbortSignal` cancellation.
- **Safety Boundaries & Known Limitations**:
  - Never calls external AI APIs (`provider: 'mock'`, `allowNetworkUpload: false`), never executes arbitrary customer business logic, and never auto-installs dependencies.
  - Generated projects are written only to isolated temporary directories and cleaned up automatically.
  - Source files are verified unchanged via SHA-256 tree snapshots before and after execution.
  - Passing offline E2E tests verifies pipeline determinism, schema compilation, mocked adapter behavior, and structural/approval invariants—it does **not** guarantee production security or runtime behavior against live customer environments.