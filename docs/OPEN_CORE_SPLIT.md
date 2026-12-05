# Open-Core Split Guide (Public CLI vs. Private Enterprise)

CodeForge is structured as an **open-core** monorepo with zero runtime or compile-time dependencies from the public CLI and core libraries to the private enterprise packages.

## 1. Boundary Definition

### Public Open-Source Packages (Apache-2.0)
Everything developers need to scan codebases, generate MCP servers, test them, and run them locally:
- `apps/cli` (`@codeforge/cli`)
- `packages/shared`, `packages/scanner`, `packages/framework-detectors`, `packages/manifest`, `packages/intelligence`, `packages/ai-engine`, `packages/mcp-generator`, `packages/testing`, `packages/runtime`, `packages/core`
- `packages/parsers/*` (`typescript`, `python`, `go`, `java`, `rust`, `csharp`)

### Private Enterprise Packages (`"private": true`)
Control-plane, multi-tenant security, Docker orchestration, and SaaS dashboard UI:
- `packages/hosting` (`@codeforge/hosting`)
- `apps/dashboard-api` (`@codeforge/dashboard-api`)
- `apps/dashboard-web` (`@codeforge/dashboard-web`)

## 2. Exporting the Public Repository

Use `scripts/export-oss.mjs` to generate a clean standalone directory containing **only** the Apache-2.0 open-source packages, public tests, and public docs:

```bash
node scripts/export-oss.mjs --out ../codeforge-oss --force
cd ../codeforge-oss
pnpm install
pnpm build
pnpm test
```

## 3. Recommended GitHub Setup (Two Remotes / Branches)

1. Set the full monorepo (`Akashpandit08/CodeForge`) visibility to **Private** on GitHub so `packages/hosting`, `apps/dashboard-api`, and `apps/dashboard-web` stay private (`origin` remote, `master` branch).
2. Create a separate **Public** GitHub repository (e.g., `codeforge-oss` or `codeforge-cli`) and add it as a `public` remote:
   ```bash
   git remote add public https://github.com/<your-org>/<public-repo>.git
   ```
3. Run the sync script to update a clean `public-oss` branch containing **only** public packages, tests, and docs (with zero private files):
   ```bash
   pnpm sync:public-branch
   git push public public-oss:main
   ```
4. Publish only the public `@codeforge/*` packages to npm from the public repository.
