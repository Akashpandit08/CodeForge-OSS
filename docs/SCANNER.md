# Project Scanner Engine

`@codeforge/scanner` implements `ProjectScanner`, responsible for safe, deterministic file discovery.

## Capabilities

- **Default Ignored Directories**: `node_modules`, `.git`, `dist`, `build`, `coverage`, `.next`, `.venv`, `venv`, `__pycache__`, `.pytest_cache`, `vendor`, `.codeforge`.
- **Custom Ignored Directories**: Configurable via `.codeforge/config.json` (`ignoredDirs`).
- **Config File Discovery**: Collects `package.json`, `tsconfig.json`, `requirements.txt`, `pyproject.toml`, `setup.py`, and `Pipfile` for framework detection.
- **Safety Guards**:
  - Path traversal prevention (`isPathInsideRoot`)
  - Symlink cycle & root-escape protection (`fs.lstat` + `fs.realpath`)
  - Sensitive file exclusion (`.env`, `.env.*`, `*.pem`, `*.key`, `credentials.json`, etc.)
  - Binary file detection (null-byte / non-printable ratio check)
  - Max file-size limit (`maxFileSizeBytes`, default 1 MB)
  - Graceful `EACCES`/`EPERM` permission-error handling
  - `AbortSignal` cancellation support
