# Security Model

CodeForge is designed to analyze untrusted local repositories safely:

1. **Static Analysis Only**: No `eval`, `vm`, `import()`, or subprocess execution of scanned source files.
2. **Local-Only Processing**: Zero network calls or source code uploads.
3. **Secret & Credential Exclusion**: `.env`, `.env.*` (except `.env.example`/`.env.template`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.crt`, `id_rsa`, `id_ed25519`, `credentials.json`, and files containing `secret` or `credential` in their filename are skipped before reading.
4. **Log Sanitization**: Structured logger redacts sensitive metadata keys (`apiKey`, `token`, `secret`, `password`, `credential`, `privateKey`).
5. **Path & Symlink Containment**: `scanDirs` and symlinks are resolved via `fs.realpath` and rejected if they escape the project root.
6. **Resource Bounds**: Files exceeding `maxFileSizeBytes` and binary files are skipped cleanly.
