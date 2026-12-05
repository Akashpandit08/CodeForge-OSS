# Security Policy

## Supported Versions

CodeForge is MIT-licensed and local-first. Security fixes are provided for the latest minor release line:

| Version | Supported |
| :--- | :--- |
| `0.1.x` | Yes |
| `< 0.1.0` | No |

## Reporting a Vulnerability

**Do not** disclose unpatched vulnerabilities, exploit payloads, or sensitive credentials in public GitHub issues, pull requests, or discussions.

- **Preferred Channel (GitHub Private Vulnerability Reporting)**: Submit a private advisory via the repository Security tab (`https://github.com/omneaxa/codeforge/security/advisories/new`).
  - *Note*: Whether Private Vulnerability Reporting is currently enabled in GitHub repository settings cannot be verified from the local repository alone (**status: NOT VERIFIED remotely**). Maintainers must ensure **Private vulnerability reporting** is enabled under **Settings → Code security and analysis** before public release.
- **No Unverified Email Address**: No standalone security email address is claimed or active in this repository at this time.

### What to Include in a Report

To help maintainers triage and reproduce the issue quickly, please include:

1. **Affected package(s) and version** (e.g., `@omneaxa/codeforge-cli@0.1.0`, `@omneaxa/core@0.1.0`).
2. **Environment details** (OS, Node.js version, and whether running local CLI, generated MCP server, or self-hosted dashboard/runtime).
3. **Trust boundary affected** (e.g., path/symlink validation, secret redaction, `--allow-network-upload` consent gate, credential storage, auth/RBAC).
4. **Minimal reproduction steps** or proof-of-concept (without live secrets or production data).
5. **Impact assessment** and any suggested mitigation or patch.

### Disclosure Process

Once a private report is received, maintainers will work to validate the issue, develop a fix in a private branch/advisory, release a patched version, and coordinate public disclosure after the fix is available.

## Supported Security Boundaries & Assumptions

CodeForge is designed around explicit trust boundaries:

- **Trusted**: Verified cryptographic credentials (`OidcJwtVerifier` / `ApiKeyVerifier`), server-side `HostingStore` records, and validated `TenantSecurityPolicy` / `TenantResourcePolicy` configurations.
- **Untrusted**: Request headers (`x-codeforge-tenant-id`, `x-codeforge-roles`, `x-codeforge-permissions`), request bodies, user-supplied filesystem paths, and analyzed third-party source code.

## Authentication & Authorization Model

- **OIDC / JWT (`OidcJwtVerifier`)**: Verifies `RS256` and `ES256` signatures against JWKS **before** reading any payload claims; validates `iss`, `aud`, `exp`, and `nbf`; rejects `alg: "none"`; supports `kid` rotation; checks `jti` against `RevocationStore`.
- **RBAC (`packages/hosting/src/security/rbac.ts`)**: Enforces `owner`, `admin`, `operator`, `developer`, and `viewer` roles with organization and team role resolution. Header-supplied roles or permissions are rejected (`403`).
- **Development Verifier**: `StaticTokenVerifier` is restricted to local development and offline testing. `apps/dashboard-api` dev runner refuses to start when `NODE_ENV=production`.

## Tenant Isolation

- Every resource (`HostedProject`, `HostedDeployment`, `HostedRuntime`, `Organization`, `OrganizationMember`, `Team`, `ApiKeyRecord`, `HostingSession`, `SecretMetadata`, `SecurityAuditEvent`) is bound to `tenantId` and checked via `assertTenantOwnership`.
- Tenant identity is never taken from untrusted headers or request bodies; header mismatches return `403`.

## Secret Encryption & Key Handling

- **`EncryptedFileSecretStore`**: Encrypts secret values at rest using **AES-256-GCM** with a random 12-byte IV per write and AAD bound to `${tenantId}:${projectId}:${name}:v${version}`.
- **Master Key**: Supplied via `CODEFORGE_MASTER_KEY` (256-bit key) and never persisted alongside encrypted secrets. In local dev mode, omitting `CODEFORGE_MASTER_KEY` generates an ephemeral in-memory key that cannot decrypt persisted secrets across restarts.
- **Write-Only Ingestion**: `GET /api/secrets` and `POST /api/secrets` return metadata only; plaintext secret values are never returned via HTTP endpoints.

## API Key & Session Revocation

- **`ApiKeyService`**: Generates `cf_live_<keyId>_<secret>` keys using `crypto.randomBytes`, stores only SHA-256 hashes (`keyHash`), verifies with `crypto.timingSafeEqual`, and displays `plaintextKey` once on creation or rotation.
- **`RevocationStore`**: Tracks revoked `jwt_jti`, `api_key`, and `session` IDs and enforces revocation on every request in both `DashboardApiServer` and `HostedGatewayServer`.

## Audit Logging

- **`SecurityAuditLog`**: Append-only log (`InMemorySecurityAuditLog` and JSONL `FileSecurityAuditLog`) recording authentication successes/failures, RBAC denials, API key and session lifecycle events, secret mutations, policy updates, destructive deployment actions, and blocked tools.
- Sensitive metadata keys are replaced with `[REDACTED]`, string values are scrubbed with `redactRuntimeText`, and `FileSecurityAuditLog` refuses to persist secret patterns.

## Docker & Runtime Security Boundaries

- **MCP Tool Gates**: `critical` and `unknown` risk tools are blocked; `high`-risk tools require explicit opt-in (`--include-high-risk` / `approved_high_risk`).
- **Filesystem Safety**: `resolveSafeWorkspacePath` and store path checks block `..` traversal, outside paths, and symlink escapes.
- **Container Hardening**: `DockerHostingProvider` validates reproducible Dockerfiles, safe build contexts, and `RuntimeIsolationPolicy` constraints (non-root user, dropped capabilities, no-new-privileges, read-only rootfs, bounded CPU/memory/PIDs).

## Known Production Deployment Limitations

- File-backed and in-memory stores (`FileHostingStore`, `FileSecurityAuditLog`, `InMemoryRevocationStore`, `EncryptedFileSecretStore`) are single-node implementations; multi-replica production deployments require shared durable databases/caches and a managed KMS/HSM.
- Production deployments must configure an enterprise OIDC Identity Provider (`jwksUri`), TLS termination, rate limiting, and real container orchestration; no security certification is claimed.
