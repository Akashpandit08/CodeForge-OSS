# Project Manifest

The CodeForge project manifest is stored at `.codeforge/manifest.json` and validated against `ProjectManifestSchema` in `@codeforge/manifest`.

## Top-Level Structure

- `schemaVersion`: `"1.0"`
- `project`: `{ name, root, languages, frameworks[] }` (each framework includes `confidence` and `evidence[]`)
- `statistics`: `{ filesScanned, filesFailed, linesOfCode, functionsFound, classesFound, endpointsFound, importsFound, mcpCandidatesFound }`
- `files`: Scanned file records with size, LOC, and parse status
- `functions`: Extracted functions and class methods
- `classes`: Extracted classes with properties, methods, heritage, and decorators
- `endpoints`: Extracted HTTP routes with method, path, framework, handler, and route parameters
- `imports`: Extracted package and relative imports
- `mcpCandidates`: Ranked list of functions suitable for future MCP tool wrapping
- `scanMetadata`: `{ startedAt, completedAt, durationMs, codeforgeVersion }`
