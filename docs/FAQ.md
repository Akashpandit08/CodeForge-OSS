# Frequently Asked Questions (FAQ)

### Does CodeForge execute my source code when scanning?
No. Scanning and code intelligence (`scan`, `analyze`) are strictly static AST-based analyses using the TypeScript Compiler API and `web-tree-sitter` WASM.

### Does `--provider mock` call OpenAI or Anthropic?
No. `--provider mock` runs 100% locally and deterministically without network access or API keys.

### Are CodeForge packages published on npm?
Not yet. Install and build from the source repository (`pnpm install && pnpm build`). See [Publishing Readiness](PUBLISHING_READINESS.md).

### Why are some tools excluded when I run `codeforge generate`?
CodeForge's approval gate blocks `critical` and `unknown` risk tools and excludes `high`-risk tools by default unless you explicitly pass `--include-high-risk`.

### Why does `pnpm build` say `16 of 17 workspace projects`?
There are 16 buildable packages/apps plus 1 private root workspace container (`codeforge`), which has no package-level build target.

### Can I use CodeForge's dev runner (`dashboard-api dev`) in production?
No. The dev runner uses `StaticTokenVerifier` and refuses to start when `NODE_ENV=production` or on non-loopback hosts.

### Where are my secrets stored in the Dashboard?
In `EncryptedFileSecretStore` using AES-256-GCM encryption keyed by `CODEFORGE_MASTER_KEY`. Secret values are write-only and are never returned by `GET /api/secrets`.
