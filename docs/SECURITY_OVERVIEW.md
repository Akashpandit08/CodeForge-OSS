# CodeForge Security Overview

This document summarizes CodeForge's implemented security controls and production limitations. No third-party security certification is claimed.

## Authentication and RBAC Workflow

```mermaid
flowchart TD
    Req["Incoming Request + Authorization Header"] --> Verifier{"CompositeTokenVerifier"}
    Verifier -->|"cf_live_*"| ApiKey["ApiKeyVerifier (SHA-256 + timingSafeEqual)"]
    Verifier -->|"3-part JWT"| OIDC["OidcJwtVerifier (RS256/ES256 + JWKS + exp/nbf/iss/aud)"]
    ApiKey --> Rev{"RevocationStore Check"}
    OIDC --> Rev
    Rev -->|Revoked| Deny401["401 Unauthorized + audit auth.failure"]
    Rev -->|Active| RBAC["Resolve Org & Team Roles from HostingStore"]
    RBAC --> Perm{"requirePermission"}
    Perm -->|Denied| Deny403["403 Forbidden + audit rbac.denied"]
    Perm -->|Allowed| Allow["Execute Tenant-Scoped Handler"]
```

Every request is cryptographically verified before any claims are read, checked against `RevocationStore`, resolved against server-side organization and team memberships in `HostingStore`, and gated by `requirePermission`.

## Secrets Management and Audit Workflow

```mermaid
flowchart LR
    Write["POST /api/secrets (plaintextValue)"] --> Own["Verify Project & Tenant Ownership"]
    Own --> Enc["AES-256-GCM Encrypt (CODEFORGE_MASTER_KEY + AAD)"]
    Enc --> Store["EncryptedFileSecretStore (Ciphertext + Metadata)"]
    Store --> Meta["Return SecretMetadata Only (No Plaintext)"]
    Own --> Audit["SecurityAuditLog (Redacted Metadata)"]
```

Write-only secret ingestion verifies project and tenant ownership, encrypts the value with AES-256-GCM bound to tenant/project/name/version AAD, stores only ciphertext and metadata on disk, returns metadata without plaintext, and records a redacted event in `SecurityAuditLog`.

## Key Controls
- **Tenant Isolation**: `assertTenantOwnership` enforces `tenantId` boundaries across all resources; `x-codeforge-tenant-id`, `x-codeforge-roles`, and `x-codeforge-permissions` header spoofing is rejected (`403`).
- **Session & Token Revocation**: `RevocationStore` revokes `jwt_jti`, `api_key`, and `session` IDs across both `DashboardApiServer` and `HostedGatewayServer`.
- **Tenant Security Policies**: Enforces `maxApiKeyTtlDays`, `allowedAuthMethods`, `requireHighRiskApproval`, and `allowedEgressHosts`.
- **Redaction & Filesystem Safety**: `redactRuntimeText` and `containsSecretPattern` scrub `sk-`, `cf_live_`, `cf_dev_`, `AKIA`, `Bearer`, and PEM keys; `resolveSafeWorkspacePath` blocks `..` traversal and symlink escapes.
- **Container Isolation (`DockerHostingProvider`)**: Validates non-root user, read-only rootfs, dropped capabilities, `no-new-privileges`, and bounded CPU/memory/PIDs.

## Production Security Limitations
- Single-node `FileHostingStore`, `FileSecurityAuditLog`, and `InMemoryRevocationStore` must be replaced with shared durable databases/caches for multi-replica production deployments.
- `EncryptedFileSecretStore` relies on a static environment-supplied `CODEFORGE_MASTER_KEY`; production deployments should use a managed KMS/HSM.
- Real Docker container execution and live enterprise OIDC IdP integration require external infrastructure not active in offline CI.
