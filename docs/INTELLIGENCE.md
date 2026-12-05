# CodeForge Phase 2 – Code Intelligence Engine

`@codeforge/intelligence` transforms Phase 1 AST extractions (`ParsedFileResult`) into an interconnected, deterministic `CodeIntelligenceReport` (`version: "2.0"`).

## Architecture

1. **AST Signal & Call-Site Extraction** (`@codeforge/parser-typescript`, `@codeforge/parser-python`, `@codeforge/shared/signals.ts`):
   - Captures `CallSiteInfo` (caller, callee, receiver, file, line) and `CodeSignalInfo` (`database`, `auth`, `side_effect`, `unsafe`, `business_logic`) during the existing AST walk without executing code.
2. **Function Relationship Analyzer** (`function-relationships.ts`):
   - Resolves direct, method (`this`/`self`), cross-file imported, and recursive calls into `FunctionRelationship` edges.
3. **Dependency Analyzer** (`dependency-analyzer.ts`):
   - Resolves relative TypeScript and Python imports to internal module graphs, aggregates external packages, and detects circular dependencies via deterministic DFS cycle canonicalization.
4. **API Relationship Mapper** (`api-relationships.ts`):
   - Connects HTTP endpoints -> controller/handler functions -> downstream service calls (up to depth 3) -> database interactions and auth requirements.
5. **Database & Business Logic Detector** (`pattern-detector.ts`):
   - Classifies TypeScript (Prisma, TypeORM, Knex, Mongoose, Sequelize, SQL pools) and Python (SQLAlchemy, Django ORM, PyMongo, sqlite3/psycopg2/asyncpg) database operations (`read` / `write` / `unknown`) and business logic patterns (`validation`, `calculation`).
6. **Tool Candidate Analyzer & Scoring** (`candidate-analyzer.ts`):
   - Evaluates each function deterministically on a 0–100 scale (`confidence = score / 100`).

## Scoring Methodology

- **Base**: 20 points
- **Positive Signals**:
  - Exported / public symbol: `+15`
  - Descriptive documentation (8+ chars): `+15`
  - Clear, descriptive function name: `+5`
  - All parameters typed (or zero-arg): `+15`
  - Explicit return type: `+10`
  - Mapped to API endpoint(s): `+10`
  - Database interaction: `+5`
  - Clean module dependency graph (no circularity): `+5`
- **Penalties & Rejections**:
  - Internal/private (`_name` or non-exported): `-25` and rejected
  - Missing parameter types: `-10` and warning
  - External side effects (HTTP, FS write): `-5` and `riskLevel: "medium"`
  - Circular dependency participation: `-5` and warning
  - Unsafe execution (`eval`, `new Function`, `exec`, `spawn`, `os.system`, `subprocess.*`, `pickle.loads`, `vm.runIn*`): capped at `<= 15`, `riskLevel: "critical"`, `isSuitable: false`, and recorded in `unsafeFunctions[]`.

## Security Rules

- Zero code execution (`eval`, `vm`, `child_process`, or Python subprocesses are never invoked on scanned code).
- Zero network transmission; all analysis runs locally.
- Unsafe patterns in scanned code are flagged as `critical` risk and excluded from suitable MCP tool candidates.

## Known Limitations

- Dynamic dispatch / higher-order callbacks and monkey-patched methods are not resolved in static call graphs.
- Cross-file call resolution relies on exported symbol names and relative imports; identically named functions in unlinked files are not guessed.
- Inline SQL strings without a recognized DB receiver (`db.query`, `session.execute`, `cursor.execute`, etc.) are not classified as database interactions.
