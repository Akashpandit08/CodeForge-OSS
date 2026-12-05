# CodeForge Phase 3 – AI Engine

`@codeforge/ai-engine` provides a provider-independent, security-first foundation for optional AI semantic enrichment.

## Milestone 1: Provider Foundation

- **`AIProvider` (`src/providers/provider.interface.ts`)**: Common interface with `completeStructured(request)`, normalized `AIProviderError` codes (`MISSING_API_KEY`, `AUTH_ERROR`, `INVALID_REQUEST`, `RATE_LIMIT`, `TIMEOUT`, `SERVER_ERROR`, `INVALID_RESPONSE`, `NETWORK_ERROR`), timeout handling via `AbortSignal`, bounded exponential-backoff retries on transient errors only, and automatic secret redaction.
- **`MockProvider` (`src/providers/mock.provider.ts`)**: Deterministic offline provider for testing and local dry runs.
- **`OpenAIProvider` / `AnthropicProvider`**: Native `fetch` adapters reading credentials exclusively from environment variables (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`).

## Milestone 2: Context, Sanitization & Cache

### Context Builder (`src/context/context-builder.ts`)

- Consumes Phase 1 `ProjectManifest` + Phase 2 `CodeIntelligenceReport` + bounded line-range snippets (`startLine..endLine`).
- Separates `verifiedMetadata`, immutable `phase2Assessment`, `sourceEvidence`, and `inferredContext`.
- Enforces `maxCandidates` (default `25`), `maxSnippetChars` (default `4000`), `maxTotalContextChars` (default `50000`), and `maxRelationshipDepth` (default `1`).

### Prompt Sanitization & Security Policy (`src/security/`)

- **`sanitizeUntrustedText`**: Redacts common secret/credential patterns (`sk-*`, `sk-ant-*`, `AKIA*`, `ghp_*`, `Bearer *`, private keys, assigned passwords/tokens), neutralizes `<untrusted_source_code>` delimiter escapes, and flags suspicious prompt-injection patterns in `injectionWarnings`.
- **Security Limitation**: Prompt sanitization is defense-in-depth and does **not** guarantee immunity against prompt injection. All AI outputs must be validated deterministically and cannot override Phase 2 `riskLevel` or `isSuitable` classifications.
- **`SecurityPolicyConfig`**: `allowNetworkUpload` defaults to `false` (blocking external uploads unless explicitly opted in) and `excludeCriticalRisk` defaults to `true`.

### Analysis Cache (`src/cache/analysis-cache.ts`)

- Uses deterministic SHA-256 keys (`computeCacheKey`) over `sourceHash`, `contextVersion`, `provider`, `model`, and canonicalized `analysisConfig`.
- Supports `ttlMs` (default 24h), `maxEntries` (default 500, LRU eviction), `get`/`set`/`clear`/`getStats`, and safe `loadFromFile`/`saveToFile` that quarantines/skips corrupted entries without storing API keys or raw source code.

## Milestone 3: Semantic AI Analysis

- **`analyzeSemantics` (`src/analysis/semantic-analyzer.ts`)**: Orchestrates bounded context building, upfront network-upload consent enforcement (`assertProviderUploadAllowed`), configurable concurrency, caching, and business capability aggregation.
- **`analyzeFunctionContext` (`src/analysis/function-analyzer.ts`)**: Evaluates individual TypeScript and Python functions, validates strict Zod schemas (`SemanticFunctionOutputSchema`), grounds `evidenceRefs` against known file paths and line bounds, grounds `parameterMeanings` against Phase 1 parameters, and downgrades unverified business operation claims.
- **`aggregateBusinessLogic` (`src/analysis/business-logic-analyzer.ts`)**: Summarizes business operations across 11 domain categories (`authentication_authorization`, `user_account_management`, `crud_operations`, `payment_billing`, `data_validation`, `calculations`, `workflow_automation`, `messaging_notifications`, `reporting_analytics`, `file_operations`, `external_service_integration`, plus `unknown`), keeping `verified` and `inferred` counts distinct.

### Example Semantic Analysis Output

```json
{
  "purpose": "Fetches a customer record from the database.",
  "businessOperations": [
    {
      "category": "crud_operations",
      "certainty": "verified",
      "rationale": "Performs a database read lookup on customer records",
      "evidenceRefs": [{ "filePath": "src/customers.ts", "startLine": 5, "note": "Calls prisma.customer.findUnique" }]
    }
  ],
  "confidence": 88,
  "unknowns": ["Exact error retry behavior in caller"]
}
```

### Known Limitations

- Semantic accuracy depends on available source snippets and type/docstring quality; missing snippets cap confidence at `60`.
- Phase 2 `riskLevel` and `isSuitable` classifications are immutable and preserved separately in `preservedPhase2Assessment`.
- CLI `analyze` integration is deferred to Milestone 5.

## Milestone 4: Description Generator & Schema Suggester

- **JSON Schema Dialect**: **JSON Schema Draft 2020-12** (`https://json-schema.org/draft/2020-12/schema`).
  - Nullable types use Draft 2020-12 type arrays (e.g. `type: ["string", "null"]`).
  - Unknown/unannotated types omit `type` conservatively (`{ description: "..." }`) rather than emitting invalid `{ "type": "unknown" }`.
- **`generateToolDescription` & `generateToolSpecsBatch` (`src/generation/description-generator.ts`)**: Generates structured, grounded tool descriptions, enforces `^[a-z][a-z0-9_]{1,63}$` naming, rejects duplicate tool names, and blocks `critical`-risk or rejected candidates by default.
- **`suggestSchemasForFunction` (`src/generation/schema-suggester.ts`)**: Deterministically maps TypeScript and Python types into strict Draft 2020-12 JSON Schema (`additionalProperties: false`, max depth `5`, `required` consistency validated).

## Milestone 5: CLI & Manifest Integration

- **`codeforge analyze`** runs the full pipeline: Phase 1 Scanner → Phase 2 Intelligence → Context Builder → Semantic Analysis → Description Generator → Schema Suggester → `.codeforge/manifest.json` (`aiAnalysis` `version: "3.0"`).
- **Local vs External Execution**:
  - `codeforge analyze --ai --provider mock --path examples/typescript-project` (100% local, offline)
  - `codeforge analyze --ai --provider mock --path examples/python-project` (100% local, offline)
  - `codeforge analyze --ai --provider openai --allow-network-upload --path ./my-project` (requires `OPENAI_API_KEY` and explicit `--allow-network-upload` consent)

### Example Generated Tool Description & Input Schema

```json
{
  "toolName": "search_orders",
  "shortDescription": "Searches orders filtered by status and pagination cursor.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "status": { "type": "string", "enum": ["open", "closed"] },
      "limit": { "type": "number" },
      "cursor": { "type": "string", "nullable": true }
    },
    "required": ["status"],
    "additionalProperties": false
  }
}
```

### Confidence & Limitations

- Deterministic schema confidence is `95` when all fields are `verified`, `75` when `inferred` (e.g., named DTOs not expanded inline), and `45` when any field type is `unknown`.
- Named DTO interfaces/classes (e.g., `CreateUserDto`) are mapped as `{ type: "object", additionalProperties: false }` with an explicit assumption noting that cross-file type expansion is not performed in Phase 3.

---

## Cloud AI Providers (Amazon Bedrock & Google Vertex AI)

Both `bedrock` and `vertex` are remote cloud providers and require `--allow-network-upload` on `codeforge analyze --ai`.

### Amazon Bedrock (`--provider bedrock`)

- **SDK & Auth**: Uses `@aws-sdk/client-bedrock-runtime` (`ConverseCommand`, `ConverseStreamCommand`), `@aws-sdk/client-bedrock` (`ListFoundationModelsCommand`), and `@aws-sdk/credential-providers` (`fromNodeProviderChain`) with official SigV4 signing.
- **Configuration**:
  - Region: `region` config option, `AWS_REGION`, or `AWS_DEFAULT_REGION` (defaults to `us-east-1`).
  - Credentials: Any standard AWS SDK v3 source (environment variables `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`AWS_SESSION_TOKEN`, `AWS_PROFILE`, `aws sso login`, IAM roles, EKS/IRSA web identity, or `AWS_BEARER_TOKEN_BEDROCK`).
  - Default model: `us.anthropic.claude-3-5-sonnet-20241022-v2:0`.
- **Required IAM Permissions**: `bedrock:InvokeModel`, `bedrock:InvokeModelWithResponseStream`, and `bedrock:ListFoundationModels` (for discovery/health checks), plus model access enabled in the AWS Bedrock console for the target region.
- **Example**:
  ```bash
  aws sso login --profile work
  AWS_PROFILE=work AWS_REGION=us-east-1 codeforge analyze --ai --provider bedrock --allow-network-upload --path ./my-project
  ```

### Google Vertex AI (`--provider vertex`)

- **SDK & Auth**: Uses Google's official `google-auth-library` (`GoogleAuth` with `https://www.googleapis.com/auth/cloud-platform` scope) for Application Default Credentials (ADC), service-account JSON (`GOOGLE_APPLICATION_CREDENTIALS`), `gcloud auth application-default login`, and automatic token refresh.
- **Configuration**:
  - Project ID: `project` config option, `GOOGLE_CLOUD_PROJECT`, `GCLOUD_PROJECT`, or ADC default project.
  - Region: `region` config option, `GOOGLE_CLOUD_LOCATION`, or `GOOGLE_CLOUD_REGION` (defaults to `us-central1`).
  - Model routing: `gemini-*` models route to `:generateContent` / `:streamGenerateContent?alt=sse`; `claude-*` models route to Vertex Anthropic `:rawPredict` / `:streamRawPredict`.
  - Default model: `gemini-2.5-flash`.
- **Required IAM Permissions**: `roles/aiplatform.user` (`aiplatform.endpoints.predict`) on the target GCP project.
- **Example**:
  ```bash
  gcloud auth application-default login
  GOOGLE_CLOUD_PROJECT=my-gcp-project GOOGLE_CLOUD_LOCATION=us-central1 codeforge analyze --ai --provider vertex --allow-network-upload --path ./my-project
  ```

### Troubleshooting & Test Scope

- **Mocked vs. Live Tests**: `tests/providers-cloud.test.ts`, `tests/providers-extended.test.ts`, and `tests/ai-provider.test.ts` use mocked SDK clients, `GoogleAuth`, and `fetch` boundaries so ordinary test runs never incur paid cloud API calls. Live end-to-end Bedrock/Vertex inference requires real AWS/GCP credentials and enabled model access in your cloud account.
- **Common Errors**:
  - `AI_MISSING_API_KEY`: AWS credentials or GCP ADC project/token could not be resolved.
  - `AI_AUTH_ERROR`: Missing IAM/Model Garden permissions or expired SSO/ADC session.
  - `AI_INVALID_REQUEST`: Model ID not enabled or unsupported in the selected region.
