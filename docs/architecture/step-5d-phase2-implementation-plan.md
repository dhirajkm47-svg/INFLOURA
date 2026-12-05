# INFLOURA — STEP 5D PHASE 2 IMPLEMENTATION PLAN

**Plan ID:** `INFLOURA-STEP5D-PHASE2-PLAN-001`  
**Phase:** Phase 2 — Security Vault, PKCE & Fastify OAuth Routes (Unit 5D-1)  
**Mode:** Plan Mode — Planning and Specification Only (Strictly No Code Modified)  
**Architecture Reference:** Step 5D Reconstruction Architecture Plan Revision 2.0  
**Phase 1 Verified Baseline References:**  
- `INFLOURA-STEP5D-PHASE1-PLAN-AUDIT-002` (PASS)  
- `INFLOURA-SOCIAL-INTEGRATIONS-MASTER-AUDIT-001` (Verified Phase 1 21/21 in-memory tests passing; suites 77 & 78)  
**Phase 2 Plan Audit References:**  
- `INFLOURA-STEP5D-PHASE2-PLAN-AUDIT-001` (PASS WITH NON-BLOCKING CONCERNS)  
- `INFLOURA-STEP5D-PHASE2-PLAN-AUDIT-002` (FAIL — Resolved in Rev 2.1)  
- `INFLOURA-STEP5D-PHASE2-PLAN-AUDIT-003` (PASS WITH NON-BLOCKING CONCERNS — Addressed in Rev 2.2)  
- `INFLOURA-STEP5D-PHASE2-PLAN-AUDIT-004` (Targeted Hardening Review — Addressed in Rev 2.3)  
- `INFLOURA-STEP5D-PHASE2-PLAN-AUDIT-005` (PASS WITH NON-BLOCKING CONCERNS — Addressed in Rev 2.4)  
- `INFLOURA-SOCIAL-INTEGRATIONS-MASTER-AUDIT-001` (INCONSISTENT — Addressed in Rev 2.4)  
- `INFLOURA-STEP5D-PHASE2-PLAN-AUDIT-006` (PASS WITH NON-BLOCKING CONCERNS — Addressed in Rev 3.1)  
**Correction Task References:**  
- `INFLOURA-STEP5D-PHASE2-PLAN-CORRECTION-003` (Rev 2.2)  
- `INFLOURA-STEP5D-PHASE2-PLAN-CORRECTION-004` (Rev 2.3)  
- `INFLOURA-STEP5D-PHASE2-PLAN-CORRECTION-005` (Rev 2.4)  
- `INFLOURA-STEP5D-PHASE2-PLAN-CORRECTION-007` (Rev 3.1)  
- `INFLOURA-STEP5D-PHASE2-PLAN-CORRECTION-008` (Rev 3.2)  
**Plan Revision:** 3.2 (Runtime-Immutable Error Classifier, YouTube Channel Isolation, Audit Durability Grounding, State Key Rotation & Reconnect Concurrency Hardening)  
**Status:** READY FOR INDEPENDENT PLAN AUDIT (REVISION 3.2)  
**Date:** 2026-11-24  
**Auditor / Architect:** Antigravity Autonomous Security & Verification Agent  

---

## 1. Verified Working Baseline & Runtime Target

### 1.1 Git Status & Commit Baseline
- **Branch:** `main`
- **Exact HEAD Commit:** `9d2a7c046f4663e25fea8f40c040b3f0656eb964`  
  *Commit Description:* `feat(infloura): implement step 69 cors security remediation and fail-closed origin allowlist (2026-11-08 09:03:22 +0530)`
- **Working Tree Preservation:** Exactly 78 modified tracked files and 46 untracked entries (representing active, passing implementations of Steps 51–57, Step 70 Outbox Fencing & Process Leases, Step 71 Deep Research, Step 72 Knowledge Vault, and completed Step 5D Phase 1). All dirty entries remain completely untouched during this planning process.
- **Node.js Toolchain:** `v24.18.0` with `pnpm 11.16.0`, TypeScript `5.8.2` (strict NodeNext monorepo).
- **Database Engine & SQLite Engine:**  
  - Installed package: `better-sqlite3 13.0.3` (spec: `packages/database/package.json: ^13.0.3`)
  - Active embedded SQLite engine: **`SQLite 3.53.4`**
  - Database mode: SQLite WAL mode (`journal_mode = WAL`, `busy_timeout = 5000`, `synchronous = NORMAL`, `foreign_keys = ON`) with Drizzle ORM v0.39.3.
- **Root Test Harness:** `scripts/run-all-tests.ts` contains exactly **78 test suites**; **1,272 / 1,272 tests passing** (100% verified in Master Audit 001).
- **Evidence Distinction Notice:**  
  - **Phase 1 Status:** **`IMPLEMENTED & RUNTIME-VERIFIED`** (8 new files, 7 modified files on disk, 21/21 in-memory tests passing in Suites 77 & 78).  
  - **Phase 2 Status:** **`PLANNED DESIGN & SPECIFICATION ONLY (NOT IMPLEMENTED)`**. Zero implementation files exist on disk in `packages/tools/src/social/` or `apps/api/src/routes/v1/social.ts`. All Phase 2 tests and behaviors described below represent **planned acceptance requirements and target design specifications**.

### 1.2 Completed & Verified Phase 1 Foundations
Phase 1 established the verified, passing database persistence baseline:
- `social_accounts` (columns: `id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at`; composite unique index on `(workspace_id, provider, provider_account_id)` and `(id, workspace_id)`).
- `oauth_credentials` (composite foreign key `(social_account_id, workspace_id) REFERENCES social_accounts(id, workspace_id) ON DELETE CASCADE`).
- `oauth_states` (ephemeral state records with `nonce UNIQUE`, `is_consumed`, `expires_at`, `encrypted_pkce_verifier`, `pkce_verifier_iv`, `pkce_verifier_tag`).
- `credential_revocation_reconciliations` (permanent audit history without cascading deletion).
- `ISocialAccountRepository` / `SqliteSocialAccountRepository` (tenant-isolated CRUD).
- `ICredentialVaultRepository` / `SqliteCredentialVaultRepository` (optimistic version CAS status update `updateStatus` and permanent audit trail logging).
- Canonical migration wiring: `migrateSocialIntegrations(sqlite)` registered in `initializeSchema(client)` at line 1008 after Step 72.
- **Strict Zero-Migration Invariant (CTR-001 Reconciliation):** Phase 2 requires **zero new database tables, columns, or migration files**. All required persistence targets were established and verified in Phase 1. Specifically, `social_accounts` is queried and written using its exact Phase 1 column set; initiating user attribution is captured via state token cryptographic verification, structured logging, and permanent audit records without altering the relational schema of `social_accounts`.

---

## 2. Existing Reusable Components & Gap Analysis

### 2.1 Existing Reusable Components
1. **Domain Schemas (`@infloura/schemas`):**
   - `SocialPlatformSchema`: `'YOUTUBE' | 'LINKEDIN'`
   - `SocialAccountSchema`, `CreateSocialAccountInputSchema`, `UpdateSocialAccountInputSchema`
   - `OAuthCredentialRecordSchema`, `InsertCredentialInputSchema`, `CredentialStatusSchema`
   - `OAuthStateRecordSchema`, `RevocationReconciliationRecordSchema`
   - API envelopes: `createApiResponseSchema`, `IdSchema`, `IsoDateTimeSchema`
2. **Database Layer (`@infloura/database`):**
   - Repositories: `SqliteSocialAccountRepository`, `SqliteCredentialVaultRepository`
   - Tables: `oauth_states`, `social_accounts`, `oauth_credentials`, `credential_revocation_reconciliations`
   - Client: `createDatabaseClient`, `initializeSchema`, `DatabaseInstance`
   - **Safe Database Error Classification Boundary (CTR-002 Resolution):** `packages/database/src/errors.ts` and `packages/database/src/index.ts` will host and export the prototype-grounded error classification helpers (`mapSafeDatabaseErrorCode`, `mapSafeErrorClassification`), encapsulating SQLite driver classes inside `@infloura/database` so `apps/api` requires zero phantom dependencies on `better-sqlite3`.
3. **Fastify API Foundations (`apps/api`):**
   - Fastify v5 with `fastify-type-provider-zod` validation and serialization compiler.
   - Guard System: `requireAuth`, `attachCorrelationId`, `hasAllScopes`, `hasScope`.
   - Authenticators: `ApiKeyAuthenticator`, `DevAuthenticator`, `CompositeAuthenticator`, `IAuthenticator`.
   - Logging & Redaction: `sanitizeLogUrl` (query parameter masking), Pino serializer with redact paths.
   - CORS Security: `validateOrigin`, `resolveAllowedCorsOrigins`, `DEFAULT_DEVELOPMENT_ORIGINS` (Step 69 fail-closed origin allowlist).
4. **Node.js Native Crypto (`node:crypto`):**
   - `crypto.createCipheriv` / `crypto.createDecipheriv` with `aes-256-gcm`.
   - `crypto.randomBytes` for cryptographically secure random numbers (IVs, nonces, verifiers, browser-binding secrets).
   - `crypto.createHmac` for HMAC-SHA256 signature generation and verification.
   - `crypto.createHash` for SHA-256 hashing (PKCE challenge, browser-binding hashes).
   - `crypto.timingSafeEqual` for constant-time signature and secret comparison.

### 2.2 Exact Gaps to Implement in Phase 2 (5 Core Files)
> [!NOTE]
> **Planned Design Status:** The 5 core implementation files below represent **PLANNED DESIGN SPECIFICATIONS AND IMPLEMENTATION REQUIREMENTS**. Phase 2 has NOT yet been implemented; all planned test assertions are **NOT YET EXECUTED**.

1. **`Aes256GcmVault` (`packages/tools/src/social/crypto/aes-gcm-vault.ts`):** Authenticated encryption engine with 12-byte IV, 16-byte GCM tag, and strict length-prefixed Canonical Additional Authenticated Data (AAD) computed via `Buffer.byteLength(value, 'utf8')`.
2. **Fail-Closed Key Validation (`packages/tools/src/social/crypto/key-validator.ts`):** Strict 32-byte (256-bit) key validation for `INFLOURA_ENCRYPTION_KEY` failing closed in production with zero deterministic fallbacks.
3. **`PkceService` (`packages/tools/src/social/oauth/pkce-service.ts`):** RFC 7636 S256 PKCE code verifier (43 base64url characters) and challenge generation.
4. **`OAuthStateService` (`packages/tools/src/social/oauth/oauth-state-service.ts`):** Runtime manager over `oauth_states` table: high-entropy nonce generation, user identity & browser-binding HMAC state token signing, encrypted PKCE verifier vaulting, atomic single-use conditional CAS consumption (`changes === 1`), and expired state cleanup.
5. **Fastify Social OAuth Routes (`apps/api/src/routes/v1/social.ts`):** Strictly bounded to `GET /v1/social/:provider/authorize` and `GET /v1/social/:provider/callback` with RFC 6265bis-compliant `__Host-` browser-bound cookie setting/verification (`Path=/`), response anti-leakage headers (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`), open redirect defense, and tenant isolation.

---

## 3. Proposed Architecture & Trust Boundaries

> [!NOTE]
> **Evidence Classification Notice:** The architecture, workflows, and trust boundaries described below represent **PLANNED DESIGN SPECIFICATIONS AND IMPLEMENTATION REQUIREMENTS**. Phase 2 has NOT yet been implemented; all planned test assertions are **NOT YET EXECUTED**. Phase 1 database persistence and schema foundations are the sole implemented and runtime-verified components.

### 3.1 End-to-End OAuth, Browser Binding & Vaulting Data Flow

```mermaid
sequenceDiagram
    autonumber
    actor User as Operator / Browser
    participant API as Fastify API (/v1/social)
    participant PKCE as PkceService
    participant State as OAuthStateService
    participant Vault as Aes256GcmVault
    participant DB as SQLite (WAL Mode)
    participant Provider as External Provider (Google/LinkedIn)

    Note over User, API: 1. Authorization Initiation Flow
    User->>API: GET /v1/social/:provider/authorize?workspaceId=ws_1
    API->>API: requireAuth(['social:write']) -> request.identity.subject (userId)
    API->>API: Generate browserBindingSecret (32 random bytes)
    API->>API: Compute browserBindingHash = sha256(browserBindingSecret)
    API->>PKCE: generatePkce()
    PKCE-->>API: { verifier, challenge, method: 'S256' }
    API->>Vault: encrypt(verifier, AAD={provider, workspaceId, nonce})
    Vault-->>API: { encryptedPkceVerifier, iv, tag }
    API->>State: createOAuthState({ userId, browserBindingHash, provider, workspaceId, encryptedPkceVerifier, ... })
    State->>DB: INSERT INTO oauth_states (nonce, encrypted_pkce_verifier, ...)
    State-->>API: { stateToken (HMAC Signed) }
    API-->>User: 200 OK { authorizationUrl, stateToken }<br/>Set-Cookie: __Host-infloura_oauth_bind=browserBindingSecret; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=600

    Note over User, Provider: 2. User Consent at External Provider
    User->>Provider: Browser follows authorizationUrl (Redirect with Challenge & State)
    Provider-->>User: Browser 302 Redirect to Callback: ?code=AUTH_CODE&state=STATE_TOKEN

    Note over User, API: 3. Callback Handling via Direct GET Redirect
    User->>API: GET /v1/social/:provider/callback?code=AUTH_CODE&state=STATE_TOKEN<br/>Cookie: __Host-infloura_oauth_bind=browserBindingSecret
    API->>API: Extract Cookie & Constant-Time Verify sha256(cookie) === stateToken.browserBindingHash
    API->>State: consumeOAuthState(stateToken)
    State->>State: Verify HMAC Signature & Pre-Expiry Check
    State->>DB: UPDATE oauth_states SET is_consumed = 1 WHERE nonce = :nonce AND is_consumed = 0 AND expires_at > now
    DB-->>State: changes (Must be exactly 1)
    alt changes === 0 (Replay Attack or Expired)
        State-->>API: Reject with OAuthStateReplayOrExpiredError (403)
        API-->>User: 403 Forbidden [OAUTH_STATE_REPLAY_OR_EXPIRED]
    else changes === 1 (Success)
        State->>DB: SELECT encrypted_pkce_verifier, iv, tag FROM oauth_states WHERE nonce = :nonce
        DB-->>State: { encryptedPkceVerifier, iv, tag }
        State-->>API: { stateRecord, encryptedVerifier }
        API->>Vault: decrypt(encryptedVerifier, AAD)
        Vault-->>API: plaintext verifier
        Note over API, Provider: 4. Server-to-Server Token Exchange (Outside DB Transaction)
        API->>Provider: POST token exchange (code + verifier) [10s Timeout]
        Provider-->>API: { accessToken, refreshToken, tokenExpiresAt, providerAccountId }
        Note over API, DB: 5. Atomic Local Persistence Transaction
        API->>Vault: encrypt(accessToken, AAD), encrypt(refreshToken, AAD)
        Vault-->>API: { encryptedAccessToken, encryptedRefreshToken, ... }
        API->>DB: BEGIN TRANSACTION (Upsert social_accounts with created_by_user_id & oauth_credentials) -> COMMIT
        API-->>User: 200 OK HTML / Redirect { accountId, provider, status: 'ACTIVE' }<br/>Headers: Cache-Control: no-store, Referrer-Policy: no-referrer<br/>Set-Cookie: __Host-infloura_oauth_bind=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0
    end
```

### 3.2 Trust Boundaries & Security Enclaves
1. **Client / Browser Enclave (Untrusted):**
   - The browser receives the signed `state` token, the redirected authorization URL containing the `code_challenge`, and an RFC 6265bis-compliant `HttpOnly`, `SameSite=Lax`, `Secure`, `Path=/` cookie storing `browserBindingSecret`.
   - The plain `code_verifier`, encryption keys, and internal database record IDs are **never** transmitted to or accessible by the browser or client-side JavaScript.
2. **Fastify API Server Enclave (Trusted Runtime):**
   - Holds `INFLOURA_ENCRYPTION_KEY` and `INFLOURA_OAUTH_STATE_SECRET` in memory.
   - Enforces workspace scoping, bearer token authentication, provider allowlisting, and browser-binding verification.
   - Plaintext credentials and verifiers exist in memory only during the immediate sub-millisecond execution window of encryption or decryption, after which references are released for garbage collection.
3. **Database Storage Enclave (Ciphertext at Rest):**
   - `oauth_credentials` stores only AES-256-GCM ciphertext, IVs, and authentication tags.
   - `oauth_states` stores only encrypted PKCE verifiers, nonces, and metadata.
   - An adversary gaining unauthorized read-only access to SQLite `.db` or WAL files obtains zero plaintext tokens or reusable PKCE verifiers.
4. **External Provider Enclave (Semi-Trusted):**
   - Server-to-server TLS HTTP exchanges for code-for-token swapping.
   - All external network operations are strictly isolated from SQLite transactions to prevent database connection starvation.

---

## 4. Cryptographic Security Vault Specification (`Aes256GcmVault`)

### 4.1 Cipher & Authenticated Encryption Parameters
- **Algorithm:** `aes-256-gcm` (AES with Galois/Counter Mode).
- **Key Length:** Exactly 256 bits (32 bytes).
- **Initialization Vector (IV):** Exactly 96 bits (12 bytes), generated afresh for every single encryption operation using `crypto.randomBytes(12)`.
  - **Zero IV Reuse Invariant:** An IV is never reused under the same key. Reusing a GCM IV completely compromises the authentication key.
- **Authentication Tag:** Exactly 128 bits (16 bytes). Decryption strictly asserts tag verification via `decipher.setAuthTag(tag)`.
  - If ciphertext, IV, tag, or AAD is modified by even one bit, `decipher.final()` throws an exception, aborting decryption and raising `CredentialTamperedError`.

### 4.2 Key Configuration & Fail-Closed Validation (`key-validator.ts`)
- **Dedicated Keys & Separation Invariant:**
  - `INFLOURA_CREDENTIAL_VAULT_KEY`: Primary 32-byte encryption key for persisting long-lived OAuth tokens and PKCE verifiers in SQLite.
  - `INFLOURA_OAUTH_STATE_SECRET`: Dedicated 32-byte secret used exclusively for AES-256-GCM encryption of short-lived OAuth state tokens.
  - `INFLOURA_OAUTH_STATE_KEY_ID`: Optional key identifier string for the active state secret (defaults to `'k1'`).
  - `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS`: Optional 32-byte secret used exclusively to decrypt in-flight state tokens during planned key rotations.
  - `INFLOURA_OAUTH_STATE_PREVIOUS_KEY_ID`: Optional key identifier string for the previous state secret (e.g. `'k0'`).
  - **Zero Silent Fallback Invariant:** If `INFLOURA_OAUTH_STATE_SECRET` is unset, empty, or missing, the server will **NEVER** silently fall back to `INFLOURA_CREDENTIAL_VAULT_KEY` or any default key. The two keys serve different threat models, trust boundaries, and cryptographic lifecycles and must remain strictly isolated.
- **Supported Encodings:**
  - 64-character hex string (`/^[0-9a-fA-F]{64}$/`) -> exactly 32 raw bytes.
  - 44-character standard base64 string (`/^[A-Za-z0-9+/]{43}=$/`) -> exactly 32 raw bytes.
- **Production Startup Rule:**
  - If `NODE_ENV === 'production'`, `validateEncryptionKey()` executes synchronously during server initialization for both `INFLOURA_CREDENTIAL_VAULT_KEY` and `INFLOURA_OAUTH_STATE_SECRET`.
  - If either key is undefined, empty, or fails 32-byte length validation, server startup throws `FatalSecurityConfigurationError` and **aborts process execution immediately (fails closed)**.
  - If `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS` is provided, it must also strictly pass 32-byte validation.
  - **Zero Fallback Invariant:** Production will never fall back to hardcoded, default, or deterministic test keys.
- **Testing Key Provisioning:**
  - In unit and integration test environments (`NODE_ENV === 'test'`), test harnesses instantiate `Aes256GcmVault` and `OAuthStateService` by passing explicitly generated ephemeral keys (`crypto.randomBytes(32)`).

### 4.3 Strict Length-Prefixed Canonical AAD Encoding
To prevent ciphertext transplant attacks (where ciphertext from Workspace A is copied to Workspace B, or an access token is transplanted to a refresh token column), every credential encryption operation binds to Canonical Additional Authenticated Data (AAD).

#### Exact Canonical Encoding & Encoding Formula for Credentials
The canonical AAD string for credential records is strictly defined as:
$$\text{AAD}_{\text{cred}} = \text{"v1|" } + \text{byteLen}(id) + \text{"|" } + id + \text{"|" } + \text{byteLen}(provider) + \text{"|" } + provider + \text{"|" } + \text{byteLen}(workspaceId) + \text{"|" } + workspaceId + \text{"|" } + keyVersion$$

- **Exact Field Order:**
  1. `versionPrefix`: Static version string (`"v1"`).
  2. `id`: Target credential ID (`"crd_..."`).
  3. `provider`: Social provider (`"YOUTUBE"` or `"LINKEDIN"`).
  4. `workspaceId`: Owning tenant workspace ID (`"ws_..."`).
  5. `keyVersion`: Integer key version (`1`).
- **Delimiter:** ASCII vertical bar (`|`).
- **Mandatory Byte-Length Calculation:**
  Every string length prefix **MUST** be calculated using UTF-8 byte length:
  `Buffer.byteLength(value, 'utf8')`
  JavaScript `string.length` **MUST NOT** be used, as `string.length` measures UTF-16 code units and diverges from raw byte lengths whenever multi-byte characters are present.

#### Canonical Implementation Reference:
```typescript
export function buildCanonicalAad(params: {
  id: string;
  provider: string;
  workspaceId: string;
  keyVersion: number;
}): Buffer {
  const idBytes = Buffer.byteLength(params.id, 'utf8');
  const providerBytes = Buffer.byteLength(params.provider, 'utf8');
  const workspaceBytes = Buffer.byteLength(params.workspaceId, 'utf8');

  const aadString = `v1|${idBytes}|${params.id}|${providerBytes}|${params.provider}|${workspaceBytes}|${params.workspaceId}|${params.keyVersion}`;
  return Buffer.from(aadString, 'utf8');
}
```

### 4.4 Defense-in-Depth & Tenant Isolation Boundary
> [!IMPORTANT]
> **Cryptographic Binding vs. Access Authorization:**  
> Length-prefixed Canonical AAD provides **cryptographic integrity binding**—it mathematically guarantees that ciphertext copied into another workspace's database row cannot be decrypted under that other workspace's identity.  
> However, **AAD is NOT the sole tenant-isolation mechanism**. True tenant isolation requires four coordinated layers of defense-in-depth:
> 1. **Transport / Route Authentication & RBAC:** Fastify preHandler guards (`requireAuth`) verify that the calling identity has access to `workspaceId`.
> 2. **Repository-Level Tenancy Scoping:** All database queries strictly enforce `WHERE workspace_id = :workspaceId`.
> 3. **Entity Ownership Checks:** All social account and credential mutations verify that the entity belongs to the requesting workspace before proceeding.
> 4. **Cryptographic AAD Binding:** During decryption, `decipher.setAAD(buildCanonicalAad(...))` guarantees that even an operator or database script cannot transplant ciphertexts across tenant boundaries.

### 4.5 Key Versioning & Secret Rotation Design
- The relational schema `oauth_credentials` already contains `key_version INTEGER NOT NULL DEFAULT 1`.
- `Aes256GcmVault` accepts a primary `keyVersion: number` and an optional `Map<number, Buffer>` of historical decryption keys.
- **OAuth State Secret Rotation Protocol & In-Flight Flow Handling:**
  - **Key Identification:** State tokens embed an explicit key identifier `<kid>` in their header: `v1.<kid>.<iv>.<tag>.<ciphertext>`.
  - **Active Key Configuration:** The primary active key is configured via `INFLOURA_OAUTH_STATE_SECRET` (32 bytes) with active key identifier `INFLOURA_OAUTH_STATE_KEY_ID` (defaults to `'k1'`). All new `/authorize` requests encrypt state tokens under this active key.
  - **Dual-Key Rotation Overlap Window:**
    - To support zero-downtime key rotation without interrupting in-flight authorization handshakes, the application supports an optional previous key: `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS` (32 bytes) with identifier `INFLOURA_OAUTH_STATE_PREVIOUS_KEY_ID` (e.g. `'k0'`).
    - When a callback arrives at `/v1/social/:provider/callback`, `OAuthStateService` inspects `<kid>`. If `<kid>` matches `INFLOURA_OAUTH_STATE_KEY_ID`, it decrypts using `INFLOURA_OAUTH_STATE_SECRET`. If `<kid>` matches `INFLOURA_OAUTH_STATE_PREVIOUS_KEY_ID`, it decrypts using `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS`.
    - Because OAuth state tokens have a strictly enforced 10-minute maximum lifespan (`expiresAt`), keeping `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS` active for a 10-minute transition window guarantees that 100% of legitimate in-flight handshakes initiated prior to deployment complete smoothly. After 10 minutes, `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS` is safely decommissioned.
  - **Behavior When Old Key Is Unavailable (Emergency Rotation):**
    - If a key compromise occurs, the old key is immediately revoked by deploying with `INFLOURA_OAUTH_STATE_SECRET` set to the new key and omitting `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS`.
    - Any pending in-flight callback presented with a token signed/encrypted under the revoked key fails closed immediately during offline GCM tag verification.
    - Fastify rejects the request with HTTP 403 `OAUTH_STATE_INVALID_OR_TAMPERED`.
    - The operator must initiate a fresh authorization flow under the new key.
- **Credential Key Rotation Workflow (Without Paid KMS):**
  1. A new primary key is provisioned with `keyVersion = 2`. The old key is retained as secondary for version 1.
  2. New encryptions automatically use `keyVersion = 2`.
  3. Existing credentials with `key_version = 1` decrypt using the version 1 key.
  4. An offline re-encryption script reads version 1 credentials and updates them to version 2 via optimistic CAS (`version = version + 1 WHERE key_version = 1`).
  5. Once all rows are at version 2, the old key is retired.

### 4.6 Memory Lifecycle, Buffer Zeroing & V8 Garbage Collection Limits
To ensure accurate security claims regarding in-memory secrets:
1. **V8 Runtime Reality:** In the V8 JavaScript engine, `string` primitives are immutable and garbage-collected non-deterministically. Claims of "guaranteed immediate JavaScript memory erasure" for string values are technically inaccurate.
2. **Bounded Plaintext Lifetime:** Plaintext tokens, verifiers, and client secrets are maintained in local function scopes strictly for the sub-millisecond execution window required to perform encryption or HTTP exchange, and are never attached to long-lived objects, cache maps, or module-scoped variables.
3. **Explicit Buffer Zeroing:** Where sensitive values exist as mutable Node.js `Buffer` instances (e.g. raw cryptographic keys, decrypted PKCE verifiers, and decoded secret buffers), they are explicitly scrubbed by calling `buffer.fill(0)` inside `finally` blocks immediately after use.
4. **Residual Heap Limitation:** HTTP response strings returned by `fetch()` (such as external token response bodies) temporarily allocate heap memory managed by the V8 garbage collector; these references are unreferenced immediately after extraction to ensure prompt collection.

---

## 5. OAuth State Lifecycle, Browser Binding & Concurrency Engine (`OAuthStateService`)

### 5.1 Evaluation of State Token Designs: Confidentiality & Integrity
In OAuth 2.0 authorization flows, the `state` query parameter is transmitted through external browser address bars, HTTP referrers, browser history, and third-party provider query logs.

| Design Pattern | Mechanism | Confidentiality | Integrity & Replay Defense | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Option 1: Plaintext Base64url JSON + HMAC** | `base64url(payload).hmac` | **ZERO CONFIDENTIALITY** (`userId`, `workspaceId`, and cookie hashes exposed in plain text in browser URLs). | Tamper-evident via HMAC; atomic CAS replay defense. | **REJECTED** (Information disclosure in browser URLs). |
| **Option 2: Stateless JWT** | Self-contained signed/encrypted JWT. | Ciphertext if encrypted. | Cannot enforce atomic single-use without DB revocation list; replay vulnerable. | **REJECTED** (Replay vulnerability). |
| **Option 3: Hybrid Authenticated Encrypted Token (AEAD) with Atomic DB Binding CAS** | State token is AES-256-GCM ciphertext `v1.<kid>.<iv>.<tag>.<ciphertext>` using dedicated `INFLOURA_OAUTH_STATE_SECRET` and Canonical AAD. Decrypted payload binds to SQLite `oauth_states` via atomic CAS. | **100% CONFIDENTIAL** (Opaque ciphertext; zero tenant, operator, or secret leakage). | **128-bit GCM Auth Tag** verifies integrity offline; atomic SQLite CAS verifies nonce, workspace, provider, and redirect URI simultaneously. | **CHOSEN & RECOMMENDED (REVISION 3.2)** |

### 5.2 State Generation & Encrypted Payload Structure
1. Generate high-entropy nonce: `nonce = crypto.randomBytes(32).toString('base64url')` (256 bits).
2. Generate browser-binding secret: `browserBindingSecret = crypto.randomBytes(32).toString('base64url')` (256 bits).
3. Compute browser-binding hash: `browserBindingHash = crypto.createHash('sha256').update(browserBindingSecret).digest('base64url')`.
4. Construct unencrypted state payload:
   ```json
   {
     "nonce": "...",
     "userId": "usr_operator_123",
     "browserBindingHash": "...",
     "workspaceId": "ws_123",
     "provider": "YOUTUBE",
     "redirectUri": "https://...",
     "expiresAt": "2026-11-24T10:30:00.000Z"
   }
   ```
5. **AES-256-GCM Authenticated Encryption (Confidentiality, Integrity & Key Versioning):**
   - Active Key ID: `kid = process.env.INFLOURA_OAUTH_STATE_KEY_ID || 'k1'`.
   - Generate IV: `iv = crypto.randomBytes(12)`.
   - Build Canonical State AAD: `aad = Buffer.from('v1|infloura_oauth_state|' + provider, 'utf8')`.
   - Cipher: `cipher = crypto.createCipheriv('aes-256-gcm', INFLOURA_OAUTH_STATE_SECRET, iv)`.
   - Set AAD: `cipher.setAAD(aad)`.
   - Encrypt: `ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()])`.
   - Extract Tag: `tag = cipher.getAuthTag()`.
   - Format Token: `stateToken = "v1." + kid + "." + iv.toString('base64url') + "." + tag.toString('base64url') + "." + ciphertext.toString('base64url')`.
6. Store in SQLite table `oauth_states`:
   - `id`: `sta_${crypto.randomUUID()}`
   - `nonce`: `nonce` (UNIQUE)
   - `provider`: `'YOUTUBE' | 'LINKEDIN'`
   - `workspaceId`: `workspaceId`
   - `encryptedPkceVerifier`, `pkceVerifierIv`, `pkceVerifierTag` (encrypted with dedicated PKCE AAD)
   - `redirectUri`: `redirectUri`
   - `isConsumed`: `0`
   - `expiresAt`: ISO 8601 string (lifetime: exactly 10 minutes from creation)
   - `createdAt`: ISO 8601 string

### 5.3 Cryptographic Browser-Bound Cookie Specification (RFC 6265bis Compliant)
To completely eliminate Login CSRF and cross-session account linking without introducing an external session framework or adding new npm packages:

1. **Production Cookie Specification (`__Host-` Prefix):**
   - On `GET /v1/social/:provider/authorize`, Fastify emits:
     ```http
     Set-Cookie: __Host-infloura_oauth_bind=${browserBindingSecret}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600
     ```
   - **Why `Path=/` is Mandatory:** Under **RFC 6265bis Section 5.3**, cookies with the `__Host-` prefix **MUST** have `Path=/` and **MUST NOT** include a `Domain` attribute. Modern browsers (Chromium, WebKit, Gecko) **strictly reject and discard** any `__Host-` cookie whose `Path` is set to a subpath (e.g. `Path=/v1/social`). Using `Path=/` is mandatory for cookie acceptance.
   - **Cookie Attributes:**
     - `HttpOnly`: Client-side JavaScript cannot read the secret, protecting against XSS-based theft.
     - `SameSite=Lax`: Ensures the cookie is sent automatically when the browser follows the top-level 302 GET redirect from Google or LinkedIn back to `/callback`.
     - `Secure`: Ensures transmission exclusively over HTTPS in production.
     - `Max-Age=600`: 10-minute short lifetime matching the state token validity window.
2. **Local Development Cookie Specification (Non-Production Only):**
   - In local development over plain HTTP (`NODE_ENV === 'development'`), browsers reject `Secure` and `__Host-` cookies on non-localhost HTTP. Therefore, local development uses an unprefixed cookie:
     ```http
     Set-Cookie: infloura_oauth_bind=${browserBindingSecret}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600
     ```
   - **Zero Production Fallback:** Production runtime (`NODE_ENV === 'production'`) **never** accepts or emits the unprefixed `infloura_oauth_bind` cookie.
3. **Verification on Callback:**
   - On `GET /v1/social/:provider/callback`, the handler parses the cookie from `request.headers.cookie`.
   - The handler computes:
     `candidateHash = crypto.createHash('sha256').update(cookieSecret).digest('base64url')`
   - Constant-time verification:
     `crypto.timingSafeEqual(Buffer.from(candidateHash), Buffer.from(payload.browserBindingHash))`
4. **Callback Handling of Mismatched / Missing Bindings:**
   - **Missing Cookie:** Returns HTTP 403 `OAUTH_BROWSER_BINDING_MISSING`. Prevents cross-device or non-browser callback injection.
   - **Mismatched Cookie:** Returns HTTP 403 `OAUTH_BROWSER_BINDING_MISMATCH`. Prevents an attacker from injecting an authorization code obtained in their browser into the victim's session.
5. **Immediate Invalidation (Cookie Clearing):**
   - The callback response immediately clears the cookie using the exact matching attributes:
     - Production:
       ```http
       Set-Cookie: __Host-infloura_oauth_bind=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0
       ```
     - Development:
       ```http
       Set-Cookie: infloura_oauth_bind=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0
       ```
6. **Zero Test-Header Bypass Invariant (BLK-002 Resolution):**
   - **No Request Header Fallback:** There is zero request-header fallback in production or test runtime.
   - **How Tests Exercise the Cookie Path:** In Fastify integration tests (`test-step58-oauth-identity.ts`), Fastify's native `app.inject()` supports passing cookies in the request headers:
     ```typescript
     const response = await app.inject({
       method: 'GET',
       url: `/v1/social/YOUTUBE/callback?code=${code}&state=${stateToken}`,
       headers: {
         cookie: `__Host-infloura_oauth_bind=${browserBindingSecret}`,
       },
     });
     ```
   - This exercises the exact production cookie parsing and verification code path without requiring a headless browser or introducing any production security bypass.
7. **Multi-Tab Single-Flight Concurrency Limitation (NB-011 Resolution):**
   - **Static Cookie Scope:** Phase 2 uses a single static cookie name `__Host-infloura_oauth_bind`.
   - **Overwriting Behavior:** If an operator opens Tab 1 (initiating YouTube authorization) and then opens Tab 2 (initiating LinkedIn authorization) in the same browser, Tab 2's cookie will overwrite Tab 1's cookie in the browser's cookie jar.
   - **Fail-Closed Availability Outcome:** When Tab 1 completes and redirects back, the browser transmits Tab 2's secret. Fastify compares `sha256(secret_2)` against Tab 1's state token `hash_1`. The verification fails, and Fastify terminates Tab 1 with **HTTP 403 `OAUTH_BROWSER_BINDING_MISMATCH`**.
   - **Crucial Security Property:** This failure occurs **strictly before** any provider token exchange. The mismatched flow is cleanly rejected without consuming provider authorization codes or writing corrupt credentials.
   - **Recovery:** The operator must restart the earlier authorization flow. Tab 2 completes successfully.
   - **Deferred Future Improvement:** Supporting concurrent parallel multi-tab flows in the same browser via flow-keyed cookie names (e.g. `__Host-infloura_oauth_bind_${nonce.slice(0, 16)}`) is deferred as an operational enhancement outside Phase 2 scope.

### 5.4 Callback User Identity Semantics & Residual Shared-Browser Limitation
Because Infloura's existing API authentication model relies on bearer tokens and API keys rather than an interactive browser session framework:

1. **Initiating User Attribution:**
   - When calling `GET /v1/social/:provider/authorize`, the request is authenticated via `requireAuth(['social:write'])`.
   - The authenticated operator's subject (`request.identity.subject`, e.g. `'usr_operator_123'`) is sealed inside the HMAC-signed `stateToken.userId`.
2. **Callback Transport Identity Reality:**
   - Standard OAuth 2.0 browser redirects from Google or LinkedIn arrive at `GET /v1/social/:provider/callback` directly from the user's browser without bearer tokens.
   - Consequently, on the callback route, `request.identity` is **undefined** at the HTTP transport layer.
   - The system **does not** claim to verify `request.identity.subject === stateToken.userId` at callback time, because no transport-level caller identity exists on direct browser redirects.
3. **Attribution, Audit Durability & Phase 1 Schema Grounding (CTR-001 & Audit Durability Resolution):**
   - **Operational Logs vs. Durable Database Audit Records:**
     - A clear architectural distinction must be maintained between **ephemeral runtime logs** (Pino application stdout) and **durable relational audit records** (persisted in SQLite).
     - **Initial Account Connection (First-Time Link):**
       - The initiating user's subject (`payload.userId`) is sealed inside the AES-256-GCM encrypted state token.
       - On successful callback, user attribution is emitted in structured operational logs:
         `request.log.info({ event: 'SOCIAL_ACCOUNT_CONNECTED', provider, workspaceId, providerAccountId, actorId: payload.userId, correlationId }, 'Social account successfully linked')`.
       - **Durable Database Audit Limitation in Phase 1:** The Phase 1 database schema contains strictly `social_accounts(id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at)`. It does **not** possess a `created_by_user_id` or `actor_id` column, nor does Phase 1 introduce a dedicated connection-audit table.
       - Furthermore, the existing `credential_revocation_reconciliations` table strictly enforces `CHECK(outcome IN ('REVOCATION_COMPLETED', 'REVOCATION_SUPERSEDED_BY_RECONNECT', 'REVOCATION_ALREADY_REVOKED', 'REVOCATION_PROVIDER_ERROR_QUARANTINED'))`. Inserting an initial connection event into this table is structurally prohibited and causes an immediate SQLite constraint error.
       - **Zero-Migration Invariant & Deferral:** In strict adherence to the zero-migration baseline, Phase 2 will **NOT** alter `social_accounts` or add a migration. Therefore, initial connection attribution exists **strictly in operational logs and encrypted in-flight state tokens**, NOT in durable database tables. Introducing a durable initial-connection audit log table (e.g. `social_account_connection_audits`) is explicitly documented as a Phase 1 architectural limitation and deferred to a future approved decision.
     - **Credential Reconnect & Supersession (Durable Audit Coverage):**
       - Unlike initial connection, credential reconnect **DOES** possess durable database audit coverage under the Phase 1 schema.
       - When an account already exists for `(workspace_id, provider, provider_account_id)`, reconnecting supersedes the prior credential.
       - Reconnect executes an atomic SQLite transaction that logs a permanent reconciliation row into `credential_revocation_reconciliations` via `SqliteCredentialVaultRepository.inscribeRevocationReconciliation()`:
         - `credentialId`: Existing superseded credential ID (`existingCred.id`).
         - `workspaceId`: `workspaceId`.
         - `targetVersion`: `existingCred.version`.
         - `actualVersion`: `existingCred.version`.
         - `outcome`: `'REVOCATION_SUPERSEDED_BY_RECONNECT'`.
         - `actorType`: `'HUMAN'`.
         - `actorId`: `payload.userId` (durable operator attribution).
         - `details`: `{ reason: 'Account reconnected via OAuth callback', supersededCredentialId: existingCred.id, initiatingUserId: payload.userId }`.
   - **Multi-Tenant Scoping Boundary:** Tenancy isolation and data access boundaries are strictly enforced via `workspaceId`. The operator's individual identity (`payload.userId`) functions as an audit trail actor rather than a relational tenant partition.
4. **Residual Shared-Browser Limitation:**
   - **Threat Scenario:** If Operator A initiates an OAuth connection on a shared workstation, leaves the browser open at the provider consent screen, and Operator B sits at the same workstation and signs into their personal Google/LinkedIn account, the resulting connection will be bound to Operator A's `userId`.
   - **Boundary Statement:** The cryptographic browser-bound cookie prevents remote CSRF and cross-session attacks across different browsers. Eliminating the shared-workstation scenario would require interactive re-authentication (prompting for credentials) at callback time, which is outside the scope of Phase 2's token/API-key architecture.

### 5.5 Atomic State/Database Binding CAS & Concurrency Defense
On authorization callback, `OAuthStateService.consumeState(stateToken)` executes:
1. **Authenticated Decryption & Integrity Verification:**
   - Decrypts `stateToken` (`v1.<kid>.<iv>.<tag>.<ciphertext>`) using AES-256-GCM. Inspects `<kid>`: decrypts with `INFLOURA_OAUTH_STATE_SECRET` if matching active key ID, or `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS` if matching previous key ID during active rotation window. Binds Canonical AAD `Buffer.from('v1|infloura_oauth_state|' + provider, 'utf8')`.
   - If the token is malformed, uses an incorrect key, or has been tampered with by even 1 bit, GCM authentication tag verification fails immediately, throwing `InvalidOAuthStateError` (HTTP 400).
2. **Pre-Expiry Check:** Rejects if `new Date(payload.expiresAt) <= new Date()` (HTTP 403 `OAUTH_STATE_EXPIRED`).
3. **Atomic Multi-Column Context Binding CAS in SQLite:**
   To mathematically prevent parameter substitution attacks (where an attacker swaps nonces, workspaces, providers, or redirect URIs across requests), the atomic CAS update strictly binds all context fields against the persisted `oauth_states` record:
   ```sql
   UPDATE oauth_states 
   SET is_consumed = 1 
   WHERE nonce = :nonce 
     AND is_consumed = 0 
     AND expires_at > :nowIso
     AND workspace_id = :workspaceId
     AND provider = :provider
     AND redirect_uri = :redirectUri;
   ```
4. **Change Verification & Diagnostics:**
   - If `changes === 1`: State is successfully, exclusively, and atomically claimed.
   - If `changes === 0`: The state update failed. A read-only diagnostic query evaluates the exact reason to log appropriate security metadata:
     - Nonce not found: HTTP 403 `OAUTH_STATE_NOT_FOUND`.
     - State already consumed (`is_consumed === 1`): Replay attack detected -> HTTP 403 `OAUTH_STATE_ALREADY_CONSUMED`.
     - State expired (`expires_at <= nowIso`): HTTP 403 `OAUTH_STATE_EXPIRED`.
     - Workspace, provider, or redirect URI mismatch: Context substitution attack detected -> HTTP 403 `OAUTH_STATE_CONTEXT_MISMATCH`.
   - **Replay Protection Action:** Throws `OAuthStateReplayOrMismatchError`, terminating the request immediately with HTTP 403 strictly before any external provider exchange.
5. **Verifier Retrieval:** Once claimed, selects and returns the associated `encrypted_pkce_verifier`, `pkce_verifier_iv`, and `pkce_verifier_tag`.
6. **Periodic Pruning:** An idempotent maintenance routine `purgeExpiredStates()` safely deletes rows where `expires_at < :oneDayAgo` and `is_consumed = 1`, ensuring nonces remain in the database during their active validity window to prevent replay.

---

## 6. S256 PKCE Engine Specification (`PkceService`)

### 6.1 RFC 7636 Compliance
- **Code Verifier:** Generated via `crypto.randomBytes(32).toString('base64url')`.
  - Length: Exactly 43 characters.
  - Character Set: `[A-Za-z0-9\-_]`.
  - Entropy: 256 bits of cryptographically secure random material.
- **Code Challenge:** Derived via SHA-256:
  $$\text{code\_challenge} = \text{crypto.createHash('sha256')}.\text{update}(\text{code\_verifier}).\text{digest('base64url')}$$
- **Challenge Method:** Strictly `'S256'`. Plaintext challenge method (`'plain'`) is strictly rejected.

### 6.2 Verifier Confidentiality, Dedicated Canonical AAD & Storage
- The plain `code_verifier` is **never returned to the browser** and never included in the state token or authorization redirect URL.
- **Dedicated PKCE Verifier Canonical AAD (Correction 8):**
  Because PKCE verifier encryption occurs during state issuance before an OAuth credential ID (`crd_...`) exists, verifier encryption binds to a dedicated Canonical AAD formula:
  $$\text{AAD}_{\text{pkce}} = \text{"v1|pkce_verifier|" } + \text{byteLen}(nonce) + \text{"|" } + nonce + \text{"|" } + \text{byteLen}(provider) + \text{"|" } + provider + \text{"|" } + \text{byteLen}(workspaceId) + \text{"|" } + workspaceId$$
  ```typescript
  export function buildPkceCanonicalAad(params: {
    nonce: string;
    provider: string;
    workspaceId: string;
  }): Buffer {
    const nonceBytes = Buffer.byteLength(params.nonce, 'utf8');
    const providerBytes = Buffer.byteLength(params.provider, 'utf8');
    const workspaceBytes = Buffer.byteLength(params.workspaceId, 'utf8');
    const aadString = `v1|pkce_verifier|${nonceBytes}|${params.nonce}|${providerBytes}|${params.provider}|${workspaceBytes}|${params.workspaceId}`;
    return Buffer.from(aadString, 'utf8');
  }
  ```
  - This formula mathematically binds the verifier ciphertext to the specific `nonce`, `provider`, and `workspaceId`.
  - It fits directly into Phase 1 schema columns: `oauth_states(encrypted_pkce_verifier, pkce_verifier_iv, pkce_verifier_tag)`.
  - If an attacker attempts to transplant verifier ciphertext across nonces, providers, or workspaces, AES-256-GCM authentication tag verification fails immediately.
- Inside the callback handler, the verifier is decrypted only when executing the backend token exchange. Plaintext verifier buffers are explicitly scrubbed (`buffer.fill(0)`) in a `finally` block immediately after the exchange completes.

---

## 7. Fastify Social OAuth Routes Specification

### 7.1 Strictly Bounded Route Architecture (`apps/api/src/routes/v1/social.ts`)
In accordance with Architecture Plan Revision 2.0 (Unit 5D-1) and standard OAuth 2.0 redirect flows, Phase 2 implements the canonical authorization and callback routes:

```
+---------------------------------------------------------------------------------------------------+
|                            STRICT PHASE 2 FASTIFY OAUTH ENDPOINTS                                 |
+---------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  1. GET /v1/social/:provider/authorize                                                            |
|     ├── Auth: requireAuth(authenticator, ['social:write'])                                        |
|     ├── Params: provider ('YOUTUBE' | 'LINKEDIN')                                                 |
|     ├── Query: workspaceId (UUID/Text), redirectUri (Optional, must match allowlist)              |
|     ├── Cookie Set: __Host-infloura_oauth_bind (HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age=600) |
|     └── Response: 200 OK { authorizationUrl, state, provider, workspaceId, expiresAt }            |
|                                                                                                   |
|  2. GET /v1/social/:provider/callback                                                            |
|     ├── Auth: Hybrid (Browser-Bound Cookie + AES-256-GCM State Token AEAD verification)          |
|     ├── Params: provider ('YOUTUBE' | 'LINKEDIN')                                                 |
|     ├── Query: { code?: string, state?: string, error?: string, error_description?: string }      |
|     ├── Headers Set:                                                                              |
|     │    ├── Cache-Control: no-store, no-cache, must-revalidate                                  |
|     │    ├── Pragma: no-cache                                                                     |
|     │    └── Referrer-Policy: no-referrer                                                         |
|     ├── Cookie Clear: __Host-infloura_oauth_bind (Path=/, Max-Age=0)                              |
|     └── Response: 200 OK HTML / Redirect { accountId, provider, displayName, status: 'ACTIVE' }    |
|                                                                                                   |
+---------------------------------------------------------------------------------------------------+
```

### 7.2 Strict Input Validation & Security Controls
1. **Provider Allowlisting:**
   - Schema: `z.enum(['YOUTUBE', 'LINKEDIN'])`.
   - Any other provider (e.g. `'META'`, `'INSTAGRAM'`, `'TWITTER'`) fails with HTTP 400 `INVALID_PROVIDER`.
2. **Redirect URI Allowlisting (Open Redirect Protection):**
   - The API will maintain an approved redirect URI set configured via `INFLOURA_OAUTH_REDIRECT_ALLOWLIST` (or falling back to the verified origin set from Step 69).
   - If a caller supplies an unknown or unapproved `redirectUri`, the request fails immediately with HTTP 400 `UNAPPROVED_REDIRECT_URI`.
3. **Workspace Authorization & Tenancy:**
   - When calling `/authorize`, the caller's verified `request.identity` must have access to `workspaceId`.
   - `stateToken` cryptographically seals `workspaceId` and `userId` via AES-256-GCM. The callback binds to this sealed workspace, completely preventing account confusion or cross-tenant token attachment.
4. **Secret Redaction in Logs & Canonical URL Sanitization (F-003 Resolution):**
   - Fastify request/response logging serializer in `buildServer` (`apps/api/src/server.ts`) will be enhanced with redact paths:
     `['req.query.code', 'req.query.state', 'req.query.error', 'req.query.error_description', 'req.headers.authorization', 'req.headers["x-api-key"]', 'req.headers.cookie']`.
   - **Canonical `sanitizeLogUrl()` Implementation (`apps/api/src/security/media-ticket.ts`):**
     The central sanitization helper in `apps/api/src/security/media-ticket.ts` is enhanced to guarantee that sensitive OAuth tokens and codes never escape into logs, handling plain, encoded, and malformed query strings:
     ```typescript
     export function sanitizeLogUrl(url: string | undefined): string {
       if (!url || typeof url !== 'string') return '';
       try {
         // 1. Redact standard query parameters
         let sanitized = url
           .replace(/([?&](?:ticket|code|state|access_token|refresh_token|secret)=)[^&]*/gi, '$1[REDACTED]')
           .replace(/([?&](?:ticket|code|state|access_token|refresh_token|secret)(?:%3D|%3d))[^&]*/gi, '$1[REDACTED]');

         // 2. Protect against percent-encoded parameter names (e.g., %63%6f%64%65 = code)
         if (/%[0-9a-fA-F]{2}/.test(sanitized)) {
           try {
             const decoded = decodeURIComponent(sanitized);
             if (/([?&](?:ticket|code|state|access_token|refresh_token|secret)=)[^&]*/i.test(decoded)) {
               sanitized = sanitized.replace(/([?&](?:%63%6f%64%65|%73%74%61%74%65|%74%69%63%6b%65%74)=)[^&]*/gi, '$1[REDACTED]');
             }
           } catch {
             // In case of malformed percent-encoding, aggressively mask key-like tokens
             sanitized = sanitized.replace(/(code|state|ticket)=[^&]*/gi, '$1=[REDACTED]');
           }
         }
         return sanitized;
       } catch {
         return '[MALFORMED_URL_REDACTED]';
       }
     }
     ```
   - **Robustness Invariants Tested in Suite 3:** Handles encoded parameter names, encoded separators (`%26`, `%3d`), mixed-case encodings, double encoding (`%2520`), duplicate parameters (`?code=1&code=2`), empty values (`?code=&state=`), and malformed URLs without throwing unhandled exceptions.
5. **OAuth Callback Leakage Defenses & Upstream Ingress Access Log Risks (NB-010 Resolution):**
   - **Planned Design Status (Fastify v5 Validation):** The Fastify lifecycle hook mechanics (`onSend`, `setErrorHandler`) described below represent **PLANNED DESIGN SPECIFICATIONS / IMPLEMENTATION REQUIREMENTS**. They have been empirically verified against the installed Fastify v5.12.5 engine in an isolated test harness to confirm hook ordering and error encapsulation, and will be verified against the actual API application in Test Suite 3 (`test-step58-oauth-identity.ts`) upon implementation.
   - **Guaranteed Response Anti-Leakage Headers Across All Response Paths:**
     The following three security headers must be present on **every response** generated by the callback route without exception:
     - `Cache-Control: no-store, no-cache, must-revalidate`
     - `Pragma: no-cache`
     - `Referrer-Policy: no-referrer`
     These headers are mandatory across all six possible response scenarios:
     1. Normal callback success (HTTP 200 HTML / redirect payload).
     2. Malformed callback query or schema validation failure (HTTP 400 `VALIDATION_ERROR`).
     3. Browser-binding mismatch or missing cookie (HTTP 403 `OAUTH_BROWSER_BINDING_MISMATCH` / `OAUTH_BROWSER_BINDING_MISSING`).
     4. Expired or replayed state token (HTTP 403 `OAUTH_STATE_REPLAY_OR_EXPIRED`).
     5. Provider token exchange failure (HTTP 502 `PROVIDER_TOKEN_EXCHANGE_FAILED`).
     6. Internal persistence failure or unexpected exception (HTTP 500 `OAUTH_LOCAL_PERSISTENCE_FAILED` / `INTERNAL_SERVER_ERROR`).
   - **Fastify Lifecycle-Level Enforcement:**
     Relying exclusively on handler-level `reply.header(...)` assignment is strictly prohibited because early validation failures (such as missing `state` or malformed query parameters) occur during Fastify's schema validation phase before the route handler executes.
     To guarantee universal application, the social routes module (`apps/api/src/routes/v1/social.ts`) enforces headers through Fastify lifecycle hooks:
     1. **Primary Mechanism — Route-Level `onSend` Hook:**
        The callback route registers a route-level `onSend` hook:
        ```typescript
        onSend: async (request, reply, payload) => {
          reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
          reply.header('Pragma', 'no-cache');
          reply.header('Referrer-Policy', 'no-referrer');
          return payload;
        }
        ```
        In Fastify v5, the `onSend` hook executes unconditionally on every response exiting the application for that route, including schema validation rejections (HTTP 400) generated before route handler execution, custom handled errors, and successful replies.
     2. **Defense-in-Depth — Route-Level `setErrorHandler`:**
        To guarantee header preservation even if an uncaught exception triggers Fastify's error handling pipeline, the social routes scope registers a route-level `setErrorHandler`:
        ```typescript
        fastify.setErrorHandler((error, request, reply) => {
          reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
          reply.header('Pragma', 'no-cache');
          reply.header('Referrer-Policy', 'no-referrer');
          // Delegates to centralized application error mapping...
        });
        ```
   - **Asset & Resource Isolation:** Callback response HTML templates must **never** load external third-party scripts, stylesheets, fonts, tracking pixels, or CDNs that could leak `code` or `state` via `Referer` headers.
   - **URL-Sanitization Robustness:** The internal URL sanitization helper in `sanitizeLogUrl()` will be tested against URL-encoded, double-encoded, and malformed query strings (e.g. `?code=%2520...`) to ensure it fails closed and never allows unredacted authorization codes to escape into logs.
   - **Application vs. Upstream Ingress Access Logs:** Fastify/Pino log redaction and response headers strictly protect application logs, intermediate proxy caches, and browser referrer headers. However, upstream reverse proxies and hosting platforms (e.g. Render edge routing, Cloudflare, Nginx, AWS ALB) log raw HTTP request lines at the network boundary before requests reach Fastify.
   - **Residual Ingress Log Risk:** Short provider authorization code lifetimes (5–10 minutes, single-use CAS) mitigate the exploitation window, but Fastify response headers do **not** eliminate ingress proxy log visibility. Prior to enabling live third-party OAuth, deployment-level review of available reverse-proxy access-log controls must be conducted. Zero paid external logging dependencies are introduced.

### 7.3 Provider Identity Resolution Contracts (Google/YouTube & LinkedIn)
In Phase 2, successful authorization code exchange must be followed immediately by authenticated provider identity resolution before persisting records into `social_accounts` or `oauth_credentials`.

#### 1. Google / YouTube Identity Resolution Contract:
- **Token Exchange:** `POST https://oauth2.googleapis.com/token`
  - Parameters: `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`, `client_secret`, `code_verifier`.
  - Response payload: `{ access_token, expires_in, refresh_token?, scope, token_type, id_token? }`.
- **Required Scopes:** `openid`, `email`, `profile`, `https://www.googleapis.com/auth/youtube.readonly`.
- **YouTube Channel Identity Resolution Endpoint:** `GET https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true`
  - Headers: `Authorization: Bearer <access_token>`, `Accept: application/json`.
- **Strict Identity Separation & Channel Invariant:**
  - **YouTube Channel Identity (`UC...`):** An authorized YouTube account in `social_accounts` represents a specific YouTube channel. The YouTube Channels API returns `{ items: [ { id: string, snippet: { title: string } } ] }`.
  - **Primary Account Identity:** `providerAccountId = items[0].id` (must start with `'UC'`), `displayName = items[0].snippet.title` (e.g. `'Infloura Official'`).
  - **Prohibition of Google `sub` Substitution:** Under **zero circumstances** may Google UserInfo `sub` (or email/user ID) be substituted as a YouTube channel ID. A Google account is an identity container; it is NOT a YouTube channel. Persisting a Google account `sub` in `social_accounts` under provider `'YOUTUBE'` breaks all subsequent YouTube video, playlist, and channel analytics API calls.
  - **Mandatory Channel Requirement:** Successful channel resolution returning at least one valid channel (`items.length >= 1`) is a **mandatory prerequisite** for persisting a YouTube social account.
- **Sanitized Failure Behavior (No Channel Found):**
  - If `items` array is empty (the authorized Google user does not possess an active YouTube channel), authorization **cannot proceed**.
  - The callback state is marked consumed (`is_consumed = 1`) to prevent code reuse.
  - Plaintext tokens in memory are immediately wiped (`buffer.fill(0)`).
  - Fastify halts persistence and returns a clean, sanitized HTTP 422 Unprocessable Entity error:
    ```json
    {
      "success": false,
      "error": {
        "code": "YOUTUBE_CHANNEL_NOT_FOUND",
        "message": "The authorized Google account does not have an active YouTube channel. Please create a YouTube channel on this account and try again."
      },
      "correlationId": "req_123"
    }
    ```
- **Upstream Network / API Failure Conditions:** If the YouTube Channels API returns a non-200 HTTP status (e.g. 401, 403, 500) or encounters a network timeout:
  - State is marked consumed (`is_consumed = 1`), in-memory tokens are released/wiped.
  - Fastify returns HTTP 502 Bad Gateway:
    ```json
    {
      "success": false,
      "error": {
        "code": "PROVIDER_IDENTITY_RESOLUTION_FAILED",
        "message": "Failed to resolve YouTube channel identity from Google/YouTube API. Please retry authorization."
      },
      "correlationId": "req_123"
    }
    ```
- **Separation of Google Account Identity:** If the product in a future phase requires Google account identity (e.g. for Google Drive or Google SSO), that identity must be stored separately under a distinct provider type (e.g. `'GOOGLE'` with `providerAccountId = userInfo.sub`), and NEVER conflated with YouTube channel identity.

#### 2. LinkedIn Identity Resolution Contract:
- **Token Exchange:** `POST https://www.linkedin.com/oauth/v2/accessToken`
  - Content-Type: `application/x-www-form-urlencoded`.
  - Parameters: `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`, `client_secret`.
  - Response payload: `{ access_token, expires_in, refresh_token?, scope }`.
- **Required Scopes:** `openid`, `profile`, `email`.
- **Identity Resolution Endpoint:** `GET https://api.linkedin.com/v2/userinfo`
  - Headers: `Authorization: Bearer <access_token>`, `Accept: application/json`.
- **Identity Parsing & Extraction:**
  - Expects: `{ sub: string, name: string, given_name?: string, family_name?: string, email?: string }`.
  - Identity Extraction: `providerAccountId = payload.sub` (unique member URN or sub string, e.g. `'urn:li:person:abc123'`), `displayName = payload.name || `${payload.given_name} ${payload.family_name}`.trim()`.
- **Failure Conditions:** If LinkedIn UserInfo returns non-200 HTTP status or invalid JSON, state is marked consumed, in-memory tokens are released, and Fastify returns HTTP 502 `PROVIDER_IDENTITY_RESOLUTION_FAILED`.

#### 3. Identity Validation & Context Binding Invariant:
- `providerAccountId`: Must be a non-empty, non-whitespace string, max 255 characters.
- `displayName`: Must be a non-empty string, max 255 characters, with ASCII/UTF-8 control characters stripped.
- **Tenancy Context Binding:** `providerAccountId` is strictly paired with the `workspaceId` established during initiation, preventing account-link confusion across workspaces.

---

## 8. Failure Handling, Concurrency & Recovery

### 8.1 Concurrency Scenarios & Safe Failures
1. **Concurrent Callback Replay Race:**
   - Scenario: Two duplicate callback HTTP requests arrive simultaneously with the exact same valid state token.
   - Defense: SQLite executes `UPDATE oauth_states SET is_consumed = 1 WHERE nonce = :nonce AND is_consumed = 0`.
   - Outcome: SQLite transaction locking guarantees that exactly one query gets `changes = 1` and proceeds to code exchange. The concurrent query gets `changes = 0` and is immediately rejected with HTTP 403 `OAUTH_STATE_ALREADY_CONSUMED`.
2. **Downstream Token Exchange Failure (Provider Error / Timeout):**
   - Scenario: The state is consumed, but the external provider returns HTTP 500 or "invalid authorization code" during token exchange.
   - Defense: The state remains `is_consumed = 1` to prevent code reuse. The encrypted verifier is wiped.
   - Outcome: Fastify returns a sanitized error (HTTP 502 `PROVIDER_TOKEN_EXCHANGE_FAILED`). Zero plaintext credentials or provider error tokens leak to the caller. The operator must initiate a fresh authorization flow.
3. **Provider Exchange Success followed by Local Persistence Failure:**
   - Scenario: The external provider successfully issues access and refresh tokens, but writing to `social_accounts` or `oauth_credentials` in SQLite fails (e.g., unexpected SQLite disk I/O failure, table constraint error, or server crash).
   - **Sequencing Guarantee:**
     - The external HTTP call occurs **strictly outside** the SQLite transaction.
     - The local writes occur inside an isolated SQLite transaction: `db.transaction(() => { ... })`.
   - **Recoverability Boundary:**
     - If the SQLite transaction throws an error, SQLite rolls back the local insert.
     - **Explicit Boundary Statement:** The local SQLite rollback **does NOT and cannot reverse** the external provider token exchange. The grant exists at the provider, but Infloura failed to persist the credentials.
   - **Safe Recovery Behavior:**
     - Plaintext tokens in memory are immediately dropped and released for garbage collection.
     - Plaintext tokens are **never** logged or written to disk.
   - **Deterministic Safe Error-Code & Prototype-Grounded Classification Mapping (NB-012 & CTR-002 Resolution):**
     - **Package Boundary Architecture (CTR-002 Resolution):** In accordance with pnpm strict dependency isolation, `apps/api` must not directly import `better-sqlite3` (which would trigger compile error `TS2307: Cannot find module 'better-sqlite3'`). Instead, `@infloura/database`—which already directly depends on `better-sqlite3` (`^13.0.3`)—encapsulates all SQLite driver classes. The error mapping and classification helpers are implemented in `packages/database/src/errors.ts` and re-exported via `packages/database/src/index.ts`.
     - **Planned Implementation Status:** The helper functions and exports specified below represent **PLANNED IMPLEMENTATION REQUIREMENTS** to be introduced during Phase 2 implementation.
     - **Implementation in `@infloura/database` (`packages/database/src/errors.ts`):**
       To eliminate raw exception message leakage, prevent arbitrary error strings from being logged, and avoid relying on mutable `Error.name` properties (which can be easily modified or spoofed in JavaScript), error mapping uses prototype-grounded `instanceof` checks against installed driver and repository classes alongside an explicit SQLite code allowlist:
       ```typescript
       import Database from 'better-sqlite3';
       import {
         CycleRepositoryError,
         OutboxRepositoryError,
         BrandMemoryRepositoryError,
       } from './repositories/errors.js'; // or internal repository error definitions

       // 1. Private immutable frozen lookup map for approved SQLite error codes
       // Uses a frozen plain-object dictionary to guarantee true runtime immutability (blocking Object.freeze(Set) flaws)
       const APPROVED_SQLITE_ERROR_CODES_MAP: Readonly<Record<string, true>> = Object.freeze({
         SQLITE_BUSY: true,
         SQLITE_BUSY_RECOVERY: true,
         SQLITE_BUSY_SNAPSHOT: true,
         SQLITE_LOCKED: true,
         SQLITE_LOCKED_SHAREDCACHE: true,
         SQLITE_CONSTRAINT: true,
         SQLITE_CONSTRAINT_UNIQUE: true,
         SQLITE_CONSTRAINT_PRIMARYKEY: true,
         SQLITE_CONSTRAINT_FOREIGNKEY: true,
         SQLITE_CORRUPT: true,
         SQLITE_CORRUPT_VTAB: true,
         SQLITE_READONLY: true,
         SQLITE_READONLY_RECOVERY: true,
         SQLITE_CANTOPEN: true,
         SQLITE_IOERR: true,
         SQLITE_FULL: true,
       });

       // 2. Exported immutable frozen array for introspection/testing (mutation blocked by Object.freeze)
       export const APPROVED_SQLITE_ERROR_CODES: readonly string[] = Object.freeze([
         'SQLITE_BUSY',
         'SQLITE_BUSY_RECOVERY',
         'SQLITE_BUSY_SNAPSHOT',
         'SQLITE_LOCKED',
         'SQLITE_LOCKED_SHAREDCACHE',
         'SQLITE_CONSTRAINT',
         'SQLITE_CONSTRAINT_UNIQUE',
         'SQLITE_CONSTRAINT_PRIMARYKEY',
         'SQLITE_CONSTRAINT_FOREIGNKEY',
         'SQLITE_CORRUPT',
         'SQLITE_CORRUPT_VTAB',
         'SQLITE_READONLY',
         'SQLITE_READONLY_RECOVERY',
         'SQLITE_CANTOPEN',
         'SQLITE_IOERR',
         'SQLITE_FULL',
       ]);

       /**
        * Pure immutable membership predicate.
        * Consumers cannot modify the underlying dictionary.
        */
       export function isApprovedSqliteErrorCode(code: string): boolean {
         return Object.prototype.hasOwnProperty.call(APPROVED_SQLITE_ERROR_CODES_MAP, code);
       }

       /**
        * Maps database error codes strictly against the private approved SQLite lookup map.
        * Unknown, missing, or non-string codes map deterministically to 'DATABASE_ERROR'.
        */
       export function mapSafeDatabaseErrorCode(err: unknown): string {
         if (
           err instanceof Database.SqliteError &&
           typeof err.code === 'string' &&
           isApprovedSqliteErrorCode(err.code)
         ) {
           return err.code;
         }
         return 'DATABASE_ERROR';
       }

       /**
        * Deterministically classifies errors using robust prototype instanceof checks
        * against known internal and driver classes, rather than relying on mutable Error.name.
        * 
        * Invariants:
        * 1. Never relies on mutable err.name strings (spoofed { name: 'SqliteError' } maps safely to InternalError).
        * 2. Spoofed, custom, or unrecognized Error subclasses map strictly to 'InternalError'.
        * 3. Non-Error thrown values map strictly to 'UnknownError'.
        * 4. Never leaks raw messages, stack traces, URLs, or payloads into logs.
        */
       export function mapSafeErrorClassification(err: unknown): string {
         // 1. Driver SQLite Error (verified via Database.SqliteError prototype inside @infloura/database)
         if (err instanceof Database.SqliteError) {
           return 'DatabaseError';
         }

         // 2. Known domain / repository errors from @infloura/database
         if (
           err instanceof CycleRepositoryError ||
           err instanceof OutboxRepositoryError ||
           err instanceof BrandMemoryRepositoryError
         ) {
           return 'DomainRepositoryError';
         }

         // 3. Known standard runtime errors verified via prototypes, NOT mutable name strings
         if (err instanceof TypeError) {
           return 'TypeError';
         }
         if (err instanceof RangeError) {
           return 'RangeError';
         }

         // 4. Any other Error instance (unknown, custom, or spoofed Error.name) maps to fixed generic classification
         if (err instanceof Error) {
           return 'InternalError';
         }

         // 5. Non-Error values (strings, numbers, null, plain objects)
         return 'UnknownError';
       }
       ```
     - **Clean Consumption in `apps/api/src/routes/v1/social.ts`:**
       ```typescript
       import {
         mapSafeDatabaseErrorCode,
         mapSafeErrorClassification,
       } from '@infloura/database';
       ```
   - **Sanitized Structured Logging:**
     ```typescript
     request.log.error(
       {
         correlationId: request.correlationId,
         provider,
         workspaceId,
         event: 'OAUTH_LOCAL_PERSISTENCE_FAILED',
         errorClass: mapSafeErrorClassification(err),
         errorCode: mapSafeDatabaseErrorCode(err),
       },
       'OAuth provider exchange succeeded but local database persistence failed'
     );
     ```
     **Zero Message Leakage Invariant:** Raw `err.message`, stack traces, provider response payloads, and unredacted request URLs are strictly excluded from logs.
   - **Sanitized HTTP Response:** Fastify returns sanitized HTTP 500:
     ```json
     {
       "success": false,
       "error": {
         "code": "OAUTH_LOCAL_PERSISTENCE_FAILED",
         "message": "Social account authorization succeeded at provider, but saving credentials locally failed. Please re-initiate authorization."
       },
       "correlationId": "req_123"
     }
     ```
   - **Provider-Specific Reauthorization Behavior (NB-008 Resolution):**
     - **Google OAuth 2.0:** Requires `access_type=offline` and `prompt=consent` during initiation to force Google to re-issue a refresh token if the application was previously authorized.
     - **LinkedIn OAuth 2.0:** Does **NOT** support `access_type=offline` or `prompt=consent`. LinkedIn automatically issues a refresh token (typically 365-day validity) under standard authorization code grant flows if the registered app has approved member scopes. If re-initiated, LinkedIn may return the existing valid refresh token or prompt re-login (`prompt=login`).
     - **No Universal Refresh Token Guarantee:** Reauthorization behavior depends on external provider app capabilities and consent status.
   - **Dead-Letter Queue Evaluation:** Implementing a durable dead-letter staging table for orphaned tokens would require a new database schema migration and background reconciliation worker. To preserve the Phase 1 zero-migration baseline, Phase 2 implements fail-closed memory release with correlation-ID logging and re-authorization recovery.
4. **Social Account Reconnect Concurrency, Version-CAS & Exactly-One-Active-Credential Invariant:**
   - **Scenario:** An operator re-authorizes an already-connected social account (matching `provider` and `providerAccountId` within the same `workspaceId`), or two concurrent reauthorization callbacks race for the same account.
   - **Schema Invariant:** The Phase 1 database schema enforces strict 1:1 active credential binding:
     `oauth_credentials(social_account_id TEXT NOT NULL UNIQUE)`.
     Multiple active credential rows for a single social account are structurally prohibited.
   - **Atomic Supersession Transaction Sequence:** Reconnection executes strictly inside an atomic SQLite write transaction (`db.transaction(() => { ... })` with `BEGIN IMMEDIATE` in WAL mode):
     ```typescript
     db.transaction(() => {
       // Step 1: Re-fetch existing social account within transaction
       const existingAccount = socialAccountRepo.getByProviderAccountId(provider, providerAccountId, workspaceId);
       
       if (existingAccount) {
         // Step 2: Locate existing active credential record
         const existingCred = credentialVaultRepo.getBySocialAccountId(existingAccount.id, workspaceId);
         
         if (existingCred) {
           const currentVersion = existingCred.version;

           // Step 3: Inscribe durable supersession audit record
           // Schema contract: credential_revocation_reconciliations requires credentialId, targetVersion, actualVersion
           credentialVaultRepo.inscribeRevocationReconciliation({
             credentialId: existingCred.id,
             workspaceId,
             targetVersion: currentVersion,
             actualVersion: currentVersion,
             outcome: 'REVOCATION_SUPERSEDED_BY_RECONNECT',
             actorType: 'HUMAN',
             actorId: statePayload.userId,
             details: {
               reason: 'Social account reconnected by operator via OAuth callback',
               supersededCredentialId: existingCred.id,
               supersededVersion: currentVersion,
               initiatingUserId: statePayload.userId,
               timestamp: new Date().toISOString(),
             },
           });

           // Step 4: Optimistic Version-CAS Deletion of superseded credential
           // Guards against race conditions: ensures deletion only succeeds if version has not advanced!
           const deleteStmt = sqlite.prepare(`
             DELETE FROM oauth_credentials 
             WHERE id = ? AND workspace_id = ? AND version = ?
           `);
           const deleteInfo = deleteStmt.run(existingCred.id, workspaceId, currentVersion);
           
           if (deleteInfo.changes === 0) {
             // Credential was concurrently updated or rotated by another worker
             throw new ConcurrentMutationConflictError(
               `Concurrent credential modification detected for credential ${existingCred.id}. Expected version ${currentVersion}.`
             );
           }
         }

         // Step 5: Insert new active credential with version 1
         // Fulfills oauth_credentials(social_account_id UNIQUE) invariant
         credentialVaultRepo.insertCredential({
           id: newCredentialId,
           socialAccountId: existingAccount.id,
           workspaceId,
           keyVersion: 1,
           encryptedAccessToken,
           accessTokenIv,
           accessTokenTag,
           encryptedRefreshToken,
           refreshTokenIv,
           refreshTokenTag,
           tokenExpiresAt,
           status: 'ACTIVE',
         });

         // Step 6: Update social account status to ACTIVE if previously disconnected or suspended
         if (existingAccount.status !== 'ACTIVE') {
           socialAccountRepo.updateAccount(existingAccount.id, workspaceId, {
             status: 'ACTIVE',
           });
         }
       } else {
         // Initial account creation path...
       }
     });
     ```
   - **Winning and Losing Callback Outcomes:**
     1. **Single-Flight Duplicate Callback Race (Identical State Token):**
        - **Winner:** The first request to execute `UPDATE oauth_states SET is_consumed = 1 WHERE nonce = :nonce AND is_consumed = 0` receives `changes = 1`. It proceeds to external token exchange and local persistence.
        - **Loser:** Concurrent request receives `changes = 0`. It fails closed immediately with HTTP 403 `OAUTH_STATE_ALREADY_CONSUMED` strictly before external provider exchange. Zero external calls, zero database writes, and zero supersession rows are emitted.
     2. **Multi-Flight Concurrent Reconnect Race (Different State Tokens for Same Account):**
        - If two distinct authorization flows for the same account are initiated and redirect back simultaneously:
        - Both pass state CAS and exchange tokens with the provider.
        - Both reach the atomic SQLite write transaction (`BEGIN IMMEDIATE`):
          - **Winner (commits first):** Locks existing credential $C_1$ ($V_1$), logs supersession record, deletes $C_1$ via version CAS (`version = V_1`), inserts new credential $C_2$ ($V_1$), and commits.
          - **Second Callback (commits second):** Reads current database state upon acquiring the write lock; finds credential $C_2$ ($V_1$). It logs supersession for $C_2$ ($V_1$), deletes $C_2$ via version CAS (`version = V_1`), and inserts new credential $C_3$ ($V_1$).
          - **Stale Callback Prevention:** If a delayed callback attempts to delete or overwrite an already-superseded or rotated credential using an obsolete version, the version CAS delete query `WHERE id = ? AND version = ?` returns `changes = 0`, throws `ConcurrentMutationConflictError`, and triggers an immediate transaction rollback.
   - **Prevention of Misleading Supersession Records (Atomic Rollback Safety):**
     - Because `inscribeRevocationReconciliation` executes inside the exact same atomic transaction block as the version CAS deletion and credential insertion, any transaction failure (CAS mismatch, SQLite constraint failure, or crash) triggers an automatic SQLite `ROLLBACK`.
     - The supersession record is completely rolled back and erased. Orphaned or misleading supersession rows cannot be committed to disk.
   - **Retry Behavior on Uncertain Transaction Outcomes (SQLite Lock Contention):**
     - If the transaction encounters `SQLITE_BUSY` or `SQLITE_LOCKED` due to SQLite WAL write-lock contention, the repository's configured `busy_timeout: 5000` automatically retries for up to 5 seconds.
     - If lock contention persists, the route handler performs bounded application-level retries with exponential backoff and jitter (up to 3 attempts, 50ms, 100ms, 150ms).
     - If retries are exhausted or if an unrecoverable conflict occurs, the transaction rolls back cleanly, plaintext tokens in memory are actively wiped (`buffer.fill(0)`), and Fastify returns sanitized HTTP 500 `OAUTH_LOCAL_PERSISTENCE_FAILED`.
   - **Zero-Dangling-Credential Guarantee:** Under zero conditions can an account possess more than one active `oauth_credentials` row. Supersession is instantaneous and atomic.
5. **Ciphertext Tampering / Bit-Flips:**
   - Scenario: A database record's `encrypted_access_token` or `access_token_tag` is altered.
   - Defense: GCM authentication tag verification fails during `decipher.final()`.
   - Outcome: Throws `CredentialTamperedError`. Fastify logs a high-severity security alert with correlation ID and fails closed without returning corrupt data.

---

## 9. Critical Unresolved Product Decisions

The Architecture Plan Revision 2.0 defines two fundamental decisions that must be respected:

### Decision 1: Direct Meta/Instagram OAuth Custody vs. InstaFlow M2M Bridge
- **Current Grounding:** Infloura currently executes Instagram operations exclusively through the `InstagramExecutionAdapter` and `InstaFlowClient` machine-to-machine bridge.
- **Phase 2 Scope Boundary:** Direct Meta OAuth user token custody is **strictly excluded** from Phase 2. Supported providers in Phase 2 are strictly **`YOUTUBE`** and **`LINKEDIN`**.
- **User Decision Required:** Does the user authorize Infloura to begin direct Meta User OAuth token custody in a future phase, or should Instagram remain permanently delegated to the InstaFlow M2M client?
- **Safe Default:** Preserve the InstaFlow M2M integration intact with zero changes to Instagram execution.

### Decision 2: Provider Production Credentials vs. Mock-First Staging
- **Current Grounding:** Local development and test runners operate in offline mock mode (`INFLOURA_OAUTH_PROVIDER=mock`) with zero external network access.
- **Phase 2 Scope Boundary:** Phase 2 implementation will provide complete, working cryptographic vaulting, state management, and Fastify routes, with an offline mock provider implementation for tests.
- **User Decision Required:** When deploying to live staging, will real Google Cloud and LinkedIn Developer App Client IDs and Secrets be provided via environment variables, or should staging remain mock-only until formal product launch?
- **Safe Default:** Build with offline mock-first verification for 100% deterministic test execution, supporting production credentials via standard environment variables (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`).

---

## 10. Explicit Phase 2 Exclusions

To maintain strict architectural boundaries, the following are **explicitly excluded** from Phase 2:
1. **Account Listing & Deletion Routes (`GET /v1/social/accounts`, `DELETE /v1/social/accounts/:id`):** Deferred to a later administrative phase to keep Phase 2 bounded to the OAuth authorize/callback handshake.
2. **Credential Refresh Daemons (`CredentialRefreshLeaseManager`):** Proactive token refresh and lease fencing are deferred to Phase 4.
3. **Token Mutation CAS & Rotation Contracts:** Updating token values in the database is deferred to Phase 4.
4. **Durable Revocation Worker Daemon:** Asynchronous provider-side grant revocation and retry loops are deferred to Phase 4.
5. **Live Content Execution Adapters:** YouTube and LinkedIn post/video publishing adapters are deferred to Step 6.
6. **Live Instagram Execution Changes:** `INSTAGRAM_EXECUTION_ENABLED=false` and `INSTAGRAM_EXECUTION_MODE='MOCK'` remain unchanged.
7. **Paid Key Management / Cloud KMS:** No AWS KMS, GCP KMS, or HashiCorp Vault dependencies. The system operates on self-contained Node.js `node:crypto` AES-256-GCM.
8. **New Database Migrations:** Zero schema migrations or DDL modifications are permitted in Phase 2.

---

## 11. Cost & Dependency Analysis

- **Target Incremental Implementation Cost:** **₹0 incremental cost**.
- **New Dependencies:** **Zero (0)** new npm packages or external libraries required.
  - Encryption: Native Node.js `node:crypto` (`aes-256-gcm`).
  - PKCE: Native Node.js `node:crypto` (`sha256`, `randomBytes`).
  - Validation: Existing `zod` (`@infloura/schemas`).
  - Web Framework: Existing `fastify` v5 and `fastify-type-provider-zod`.
  - Database: Existing `better-sqlite3` and `@infloura/database`.
- **Infrastructure & Storage:** Runs entirely within existing SQLite database and Node.js process memory. Zero external database, Redis, or cloud storage requirements.
- **Future Live Operational Clarification:** While Phase 2 code implementation adds ₹0 external cost, future live production deployments will involve external provider costs and procedures (e.g., Google Cloud OAuth app verification, domain registration, production hosting, and compliance review). Automated tests remain 100% offline and cost-free.

---

## 12. Reconciled File Footprint Breakdown for Phase 2

```
+---------------------------------------------------------------------------------------------------+
|                          PHASE 2 RECONCILED FILE FOOTPRINT BREAKDOWN                              |
+---------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  [NEW CORE IMPLEMENTATION FILES] (5 files)                                                        |
|  ├── packages/tools/src/social/crypto/aes-gcm-vault.ts      (AES-256-GCM Vault & Canonical AAD)    |
|  ├── packages/tools/src/social/crypto/key-validator.ts      (Strict 32-Byte Fail-Closed Validator) |
|  ├── packages/tools/src/social/oauth/pkce-service.ts        (RFC 7636 S256 PKCE Generator)         |
|  ├── packages/tools/src/social/oauth/oauth-state-service.ts (State AES-256-GCM & Atomic CAS Engine)|
|  └── apps/api/src/routes/v1/social.ts                       (Fastify Authorize & Callback Routes)  |
|                                                                                                   |
|  [NEW TEST SUITE FILES] (3 files / 42 assertions)                                                 |
|  ├── packages/tools/src/social/test-vault-pkce.ts           (Vault & PKCE Unit Tests: 14 tests)    |
|  ├── packages/tools/src/social/test-oauth-state.ts          (State Concurrency Tests: 12 tests)    |
|  └── apps/api/src/test-step58-oauth-identity.ts             (Route & Security Tests: 16 tests)     |
|                                                                                                   |
|  [EXISTING UNTRACKED FILE TO ADOPT / COMPLETE] (1 file)                                           |
|  └── packages/database/src/errors.ts        -> Safe SQLite error allowlist & prototype classifier  |
|                                                                                                   |
|  [EXISTING TRACKED FILES TO MODIFY / INTEGRATE] (7 files)                                         |
|  ├── packages/tools/src/index.ts            -> Export Aes256GcmVault, PkceService, StateService   |
|  ├── apps/api/src/security/types.ts         -> Add 'social:read' | 'social:write' to ApiScope      |
|  ├── apps/api/src/security/scopes.ts        -> Add 'social:read' | 'social:write' to ALL_SCOPES    |
|  ├── apps/api/src/security/media-ticket.ts  -> Upgrade sanitizeLogUrl() for canonical query redact |
|  ├── apps/api/src/server.ts                 -> Add OAuth secret & cookie redaction paths to Pino  |
|  ├── apps/api/src/routes/v1/index.ts        -> Mount socialRoutes in v1Routes                      |
|  └── scripts/run-all-tests.ts               -> Register 3 Phase 2 test suites                      |
|                                                                                                   |
|  [UNMODIFIED BARREL RE-EXPORT] (0 modifications required)                                         |
|  └── packages/database/src/index.ts         -> Already contains wildcard export * from './errors' |
|                                                                                                   |
|  TOTAL IMPLEMENTATION FOOTPRINT: EXACTLY 16 FILES                                                 |
|  (5 core new + 3 test new + 1 untracked existing + 7 tracked existing modified)                   |
+---------------------------------------------------------------------------------------------------+
```

### Rationale for Package Boundary Encapsulation (CTR-002 Resolution):
In accordance with pnpm's strict package isolation, `apps/api` cannot directly import `better-sqlite3` (`TS2307: Cannot find module 'better-sqlite3'`). `@infloura/database` already depends directly on `better-sqlite3: '^13.0.3'`. Defining `mapSafeDatabaseErrorCode` and `mapSafeErrorClassification` in `packages/database/src/errors.ts` (which is already exported through the wildcard `export * from './errors.js'` in `packages/database/src/index.ts`) encapsulates the SQLite driver types within the database package boundary, providing a clean, type-safe API for `apps/api/src/routes/v1/social.ts` without violating workspace dependency isolation.

### Explanation of Test Suite Naming:
The route test file is named `apps/api/src/test-step58-oauth-identity.ts` because:
1. Step 5D Reconstruction Architecture Plan Revision 2.0 (line 559) explicitly specifies: `Implement Step 58 test suite (test-step58-oauth-identity.ts)`.
2. It maintains strict chronological continuity with historical Step 57 integration test suites in `apps/api/src/` (`test-step57-approval-revocation.ts`, `test-step57-outbox-idempotency.ts`, `test-step57-worker-drain.ts`).

---

## 13. Proposed Test Suites & Verification Plan

> [!IMPORTANT]
> **EVIDENCE CLASSIFICATION NOTICE: ALL 3 TEST SUITES (42 ASSERTIONS) ARE NOT YET EXECUTED — PLANNED DESIGN REQUIREMENTS**
> The test suites, scenarios, and assertions specified below represent planned design requirements and acceptance targets for Phase 2 Revision 3.2. Zero Phase 2 test files exist on disk at the time of this plan revision. None of these tests have been executed. They will be authored and run only after explicit implementation authorization.

Phase 2 will introduce exactly **3 new test suites** totaling **42 test assertions**:

### 13.1 Vault & PKCE Unit Suite (`packages/tools/src/social/test-vault-pkce.ts`)
*Target: 14 tests.*
1. **Roundtrip Encryption/Decryption:** Plaintext matches decrypted output.
2. **Unique IV per Call:** Consecutive encryptions of identical plaintext produce distinct IVs and ciphertexts.
3. **Ciphertext Tampering Detection:** Modifying 1 bit of ciphertext throws `CredentialTamperedError`.
4. **Auth Tag Tampering Detection:** Modifying auth tag throws `AuthenticationTagMismatchError`.
5. **AAD Tenant Substitution Detection:** Decrypting with mismatched `workspaceId` in AAD throws authentication failure.
6. **AAD Provider Substitution Detection:** Decrypting with mismatched `provider` in AAD throws authentication failure.
7. **Canonical AAD UTF-8 Byte-Length Correctness:** Asserts formatted AAD matches `v1|credential|byteLen(id)|...` using `Buffer.byteLength` and verifies multi-byte UTF-8 handling.
8. **Fail-Closed on Missing Key:** Initializing vault in production mode with missing key throws `FatalSecurityConfigurationError`.
9. **Fail-Closed on Invalid Key Length:** Key of 31 bytes or malformed hex/base64 is rejected.
10. **PKCE S256 Verifier Generation:** Verifier is exactly 43 base64url characters with 256-bit entropy.
11. **PKCE Challenge Math:** `code_challenge` matches known RFC 7636 SHA-256 test vectors.
12. **Secret-Free Memory:** Ensures encrypted payload structure contains zero plaintext verifiers.
13. **PKCE Verifier Canonical AAD Substitution Defense:** Encrypting PKCE verifier with Canonical AAD (`v1|pkce_verifier|byteLen(nonce)|...`) fails authentication if decrypted with credential AAD (`v1|credential|...`) or altered `nonce`/`workspaceId`.
14. **Memory Buffer Zeroing & Immutability Test:** (a) Verifies that transient plaintext buffers holding secrets are actively wiped with zeroes upon cipher finalization, asserting buffer contents are zeroed; (b) Asserts that attempted mutation on `APPROVED_SQLITE_ERROR_CODES` array or `APPROVED_SQLITE_ERROR_CODES_MAP` throws `TypeError` in strict mode.

### 13.2 OAuth State Concurrency & Lifecycle Suite (`packages/tools/src/social/test-oauth-state.ts`)
*Target: 12 tests.*
1. **State Token Issuance & AES-256-GCM Confidentiality:** Generates 5-part state token (`v1.<kid>.<iv>.<tag>.<ciphertext>`), ensuring `userId`, `workspaceId`, and `browserBindingHash` are encrypted and zero plaintext metadata leaks into URL parameters.
2. **State Decryption & Authenticated Tag Verification:** Valid encrypted state token decrypts correctly using dedicated `INFLOURA_OAUTH_STATE_SECRET`.
3. **Tampered Ciphertext / Tag Rejection:** State token with 1 bit altered in IV, tag, or ciphertext is rejected cryptographically offline before database query.
4. **Pre-Expiry Check:** State evaluated past `expiresAt` is rejected without database write.
5. **Atomic Multi-Column CAS Single-Use Consumption:** First `consumeState()` call executes CAS matching `(nonce, workspace_id, provider, redirect_uri, is_consumed = 0, expires_at > now)`, succeeding and marking `is_consumed = 1`.
6. **Concurrent Replay Rejection:** Two simultaneous calls on the same state result in exactly 1 success and 1 `OAuthStateReplayOrExpiredError`.
7. **Encrypted Verifier Roundtrip:** State consumption returns the decrypted PKCE verifier matching original input.
8. **Multi-Column Tenant & Redirect URI Binding:** State issued for `(workspace A, REDIRECT_URI_1)` fails closed if consumed with `(workspace B)` or `(REDIRECT_URI_2)`.
9. **Database / State Context Inconsistency Rejection:** State token with tampered payload attempting to swap `workspaceId` fails CAS with `OAuthStateTamperedError`.
10. **State Secret Key Rotation & Isolation Defense:** (a) Encrypting state with `INFLOURA_CREDENTIAL_VAULT_KEY` fails decryption by state service, proving zero cross-key leakage; (b) Dual-key rotation: tokens encrypted under previous key ID decrypt successfully using `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS`; (c) If previous key is omitted/unavailable, tokens under old key ID fail closed with `OAuthStateVerificationFailedError` (HTTP 403).
11. **Safe Maintenance Purge:** Expired and consumed states older than 24 hours are safely pruned without deleting recent nonces.
12. **SQLite Foreign Key & Index Integrity:** Verifies query performance and index hit on `(nonce)` unique index.

### 13.3 Fastify Social OAuth Routes Integration Suite (`apps/api/src/test-step58-oauth-identity.ts`)
*Target: 16 tests.*
1. **`GET /v1/social/:provider/authorize` Success:** Returns 200 with authorization URL, state token, provider, and emits `Set-Cookie: __Host-infloura_oauth_bind=...; Path=/; HttpOnly; Secure; SameSite=Lax`.
2. **Unauthorized Access Rejection:** Calling `/authorize` without bearer token or API key returns HTTP 401.
3. **Scope Enforcement:** Identity lacking `'social:write'` scope returns HTTP 403.
4. **Unsupported Provider Rejection:** `/v1/social/FACEBOOK/authorize` returns HTTP 400.
5. **Open Redirect Defense:** Supplying an unallowlisted `redirectUri` returns HTTP 400 `UNAPPROVED_REDIRECT_URI`.
6. **`GET /v1/social/:provider/callback` Success with Anti-Leakage Headers (Path 1 & Path 2):**
   - **Path 1 (HTTP 200 Success):** Direct browser GET redirect with valid `code` and `state` query parameters and simulated `Cookie: __Host-infloura_oauth_bind=...` creates `social_accounts` record and encrypted `oauth_credentials` record, verifying response headers `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, `Referrer-Policy: no-referrer`, and clearing cookie with `Path=/; Max-Age=0`.
   - **Path 2 (HTTP 400 Schema Validation Failure):** Callback request with missing `code` or missing `state` parameter is rejected by Fastify schema validation; asserts that route-level `onSend` hook guarantees emission of `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, and `Referrer-Policy: no-referrer`.
7. **Browser-Binding Cookie Mismatch Rejection (Path 3 — HTTP 403):** Callback presented with wrong cookie or missing cookie via `app.inject({ headers: { cookie: ... } })` returns HTTP 403 `OAUTH_BROWSER_BINDING_MISMATCH` or `OAUTH_BROWSER_BINDING_MISSING`, asserting response headers strictly emit `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, and `Referrer-Policy: no-referrer`.
8. **Multi-Tab Concurrent Flow Fail-Closed:** Initiating two authorization flows in the same browser session causes the earlier flow to fail closed with HTTP 403 before provider exchange, while the newer flow completes with its matching cookie.
9. **Initiating User Identity Attribution & Audit Durability Grounding:** Verifies state payload cryptographically binds `userId` from initiation, verifies `workspaceId` tenant scoping, asserts that `social_accounts` record is created adhering strictly to Phase 1 schema (`id, workspace_id, provider, provider_account_id, display_name, status`), verifies that initiating `userId` is captured in structured operational event log (`event: 'SOCIAL_ACCOUNT_CONNECTED'`), and confirms that initial connection attribution is maintained in operational logs without claiming unsupported database audit rows.
10. **Replay Callback Rejection (Path 4 — HTTP 403):** Replaying the same callback request returns HTTP 403 `OAUTH_STATE_REPLAY_OR_EXPIRED`, asserting response headers strictly emit `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, and `Referrer-Policy: no-referrer`.
11. **Provider Error & Timeout Handling (Path 5 — HTTP 502 / Sanitized Error):** Callback receiving query `?error=access_denied` or encountering simulated upstream provider network timeout returns sanitized error, marks state consumed, and asserts response headers strictly emit `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, and `Referrer-Policy: no-referrer`.
12. **Persistence Failure Sanitized Error, Allowlist Logging & Prototype-Grounded Classification (Path 6 — HTTP 500 & CTR-002 Reconciled):** Injects failure into local SQLite persistence transaction; asserts HTTP 500 response strictly emits `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, and `Referrer-Policy: no-referrer`. Tests the error helpers exported from `@infloura/database` (`mapSafeDatabaseErrorCode`, `mapSafeErrorClassification`) and verifies logging assertions:
   - **(a) Approved SQLite allowlist:** Every code in the approved allowlist (`SQLITE_BUSY`, `SQLITE_BUSY_RECOVERY`, `SQLITE_BUSY_SNAPSHOT`, `SQLITE_LOCKED`, `SQLITE_LOCKED_SHAREDCACHE`, `SQLITE_CONSTRAINT`, `SQLITE_CONSTRAINT_UNIQUE`, `SQLITE_CONSTRAINT_PRIMARYKEY`, `SQLITE_CONSTRAINT_FOREIGNKEY`, `SQLITE_CORRUPT`, `SQLITE_CORRUPT_VTAB`, `SQLITE_READONLY`, `SQLITE_READONLY_RECOVERY`, `SQLITE_CANTOPEN`, `SQLITE_IOERR`, `SQLITE_FULL`) on SQLite driver error instances maps to its exact code and `'DatabaseError'` classification.
   - **(b) Unlisted SQLite codes:** Unlisted codes (e.g., `SQLITE_SCHEMA`, `SQLITE_NOMEM`, `SQLITE_WARNING`) map deterministically to `'DATABASE_ERROR'`.
   - **(c) Non-Error thrown values:** Thrown strings, numbers, null, or plain objects map to `'UnknownError'` and `'DATABASE_ERROR'`.
   - **(d) Spoofed Error.name defense:** An Error instance with spoofed name property (`const err = new Error('fake'); err.name = 'SqliteError'`) fails prototype check and maps strictly to `'InternalError'` and `'DATABASE_ERROR'` (never `'DatabaseError'`).
   - **(e) Domain repository subclasses:** `CycleRepositoryError`, `OutboxRepositoryError`, and `BrandMemoryRepositoryError` map strictly to `'DomainRepositoryError'` via prototype check.
   - **(f) Runtime built-ins:** `TypeError` and `RangeError` map strictly to `'TypeError'` and `'RangeError'`.
   - **(g) Zero-leakage log verification:** Log output captures only safe structured metadata; zero plaintext tokens, client secrets, PKCE verifiers, raw `err.message`, stack traces, or request query strings/URLs appear in logs.
13. **Social Account Reconnect Concurrency & Exactly-One-Active-Credential Invariant:** Reconnecting an existing social account executes an atomic SQLite write transaction: verifies account status, creates a supersession row in `credential_revocation_reconciliations` (`credentialId: existingCred.id, targetVersion: existingCred.version, actualVersion: existingCred.version, outcome: 'REVOCATION_SUPERSEDED_BY_RECONNECT', actorType: 'HUMAN', actorId: userId`), deletes old credential row via optimistic version CAS (`WHERE id = ? AND version = ?`), inserts new credential row, and asserts that exactly one active credential exists in `oauth_credentials` satisfying `social_account_id UNIQUE`. Verifies that if version CAS delete matches 0 rows (stale callback), transaction rolls back completely and zero misleading supersession records are committed.
14. **YouTube Channel Identity Isolation & Fallback Prohibition:** Verifies that successful code exchange is followed by authenticated identity resolution:
   - For Google/YouTube: Calls YouTube Channels API, extracts channel ID (`UC...`) and snippet title; asserts that if `items` array is empty (user lacks a YouTube channel), authorization halts, state is consumed, in-memory tokens wiped, and Fastify returns HTTP 422 `YOUTUBE_CHANNEL_NOT_FOUND`, strictly prohibiting Google UserInfo `sub` from being substituted as a YouTube channel ID.
   - For LinkedIn: Calls `/v2/userinfo` to extract `sub` and formatted name; fails closed with HTTP 502 on non-200 status or malformed JSON.
15. **Canonical URL Sanitization Robustness (F-003):** Tests `sanitizeLogUrl()` in `apps/api/src/security/media-ticket.ts` against sensitive query parameters (`code`, `state`, `ticket`, `access_token`, `refresh_token`, `secret`), percent-encoded parameter names (`%63%6f%64%65`), double encoding, duplicate parameters, mixed-case parameter names, and malformed URLs, asserting redacting to `[REDACTED]` without throwing exceptions.
16. **Immutable Error Allowlist & Dictionary Guarantee:** Asserts `APPROVED_SQLITE_ERROR_CODES` is an immutable frozen array (`Object.isFrozen(APPROVED_SQLITE_ERROR_CODES) === true`), `isApprovedSqliteErrorCode()` uses private frozen plain-object map, unknown SQLite codes map deterministically to `'DATABASE_ERROR'`, and attempted external mutation throws `TypeError` in strict mode.

### 13.4 Projected Post-Phase 2 Monorepo Totals
- Baseline: **78 test suites**, **1,272 test assertions**.
- Additions: **+3 test suites**, **+42 test assertions**.
- Projected Total: **81 test suites**, **1,314 test assertions** (100% passing).

---

## 14. Exact Acceptance Criteria for Phase 2

> [!NOTE]
> **PLANNED POST-IMPLEMENTATION ACCEPTANCE REQUIREMENTS**
> The acceptance criteria below represent target specifications to be evaluated post-implementation upon Phase 2 authorization. Zero implementation changes or tests have been executed under this planning document revision.

1. **Compilation Cleanliness:** `pnpm -r run build` passes with zero errors across all workspace packages and apps.
2. **Cryptographic Integrity:** All 14 vault and PKCE unit tests pass, confirming AES-256-GCM tamper detection, Canonical AAD byte-length binding, and buffer zeroing (`buffer.fill(0)`).
3. **Replay & Concurrency Defense Verified:** Concurrency tests prove that concurrent callback attempts on the same state token can never result in multiple token exchanges, enforced via atomic multi-column SQLite CAS.
4. **RFC 6265bis Cookie Compliance:** Every production `__Host-` cookie issuance and clearing header strictly uses `Path=/` and `Secure`.
5. **Zero Test Header Bypass:** Zero request-header bypass exists in production runtime; tests exercise real cookie parsing via `app.inject({ headers: { cookie: ... } })`.
6. **Canonical Direct Callback Routing:** Direct browser redirect to `GET /v1/social/:provider/callback` validates query parameters, cookie, and state.
7. **Universal Callback Anti-Leakage Headers (NB-010):** Fastify lifecycle-level enforcement (route-level `onSend` and `setErrorHandler`) strictly guarantees that `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, and `Referrer-Policy: no-referrer` are emitted across all six callback response paths (200 success, 400 validation error, 403 binding mismatch, 403 replay/expired, 502 provider error, and 500 local persistence failure). Callback responses load zero external assets/scripts, preventing Referer leakage.
8. **Multi-Tab Concurrency Fail-Closed:** Two concurrent authorization flows in the same browser session cause the earlier flow to fail closed before provider token exchange while the newer flow completes.
9. **Prototype-Grounded Error Classification & Strict SQLite Allowlist (NB-012 & CTR-002):** Error classification strictly prohibits mutable `err.name` string comparisons, using prototype-grounded `instanceof` checks implemented in `packages/database/src/errors.ts` and exported from `@infloura/database` (`Database.SqliteError`, domain repository classes, `TypeError`, `RangeError`, and generic `InternalError` fallback), completely encapsulating SQLite driver classes away from `apps/api`. SQLite error logging strictly enforces the approved codes lookup map (`APPROVED_SQLITE_ERROR_CODES_MAP: Readonly<Record<string, true>> = Object.freeze(...)`), mapping unlisted codes to `DATABASE_ERROR`, non-Error values to `UnknownError`, spoofed `err.name` to `InternalError`, and completely excluding raw `err.message`, stack traces, and request URLs from logs.
10. **Canonical URL Sanitization & Secret Redaction (F-003):** Verification confirms that `sanitizeLogUrl()` in `apps/api/src/security/media-ticket.ts` redacts `code`, `state`, `ticket`, `access_token`, `refresh_token`, and `secret`, covering percent-encoded names (`%63%6f%64%65`), double-encoding, mixed-case, and duplicate parameters without throwing exceptions. Zero plaintext tokens, client secrets, PKCE verifiers, or authorization codes appear in server logs or API response bodies.
11. **Zero-Migration & Schema Preservation Compliance (CTR-001):** Zero new database migrations, table alterations, or DDL changes introduced; Phase 1's `social_accounts` schema (`id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at`) and `oauth_credentials` schema are preserved strictly as implemented, with user attribution captured via state token binding and structured operational logging (`event: 'SOCIAL_ACCOUNT_CONNECTED'`). Durable audit coverage is documented as limited to operational logs for initial connections and `credential_revocation_reconciliations` for reconnect supersessions.
12. **OAuth Key Separation, Key Versioning & Fail-Closed:** `INFLOURA_OAUTH_STATE_SECRET` is strictly separate from `INFLOURA_CREDENTIAL_VAULT_KEY` with zero silent fallback; state tokens embed `<kid>` header (`v1.<kid>.<iv>.<tag>.<ciphertext>`); dual-key rotation supports `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS` for 10-minute transition overlap; missing key in production triggers immediate fail-closed shutdown (`FatalSecurityConfigurationError`).
13. **YouTube Channel Identity Isolation:** YouTube social accounts strictly require successful channel resolution (`items[0].id` starting with `'UC'`); Google UserInfo `sub` is strictly prohibited as a channel ID fallback; empty channel resolution returns HTTP 422 `YOUTUBE_CHANNEL_NOT_FOUND` and halts persistence.
14. **Social Account Reconnect Concurrency & Version-CAS Rollback Safety:** Reconnecting an existing social account executes an atomic SQLite write transaction that logs supersession into `credential_revocation_reconciliations` (`credentialId: existingCred.id, targetVersion: existingCred.version, actualVersion: existingCred.version, outcome: 'REVOCATION_SUPERSEDED_BY_RECONNECT', actorType: 'HUMAN', actorId: userId`), deletes previous credential via optimistic version CAS (`WHERE id = ? AND version = ?`), and inserts new credential. If version CAS fails, transaction rolls back completely, preventing dangling credentials or misleading supersession rows.
15. **Regression Invariant:** All existing 78 test suites continue to pass without regression; total test assertions advance from 1,272 to **1,314 tests** across **81 test suites**.
16. **Working Tree Preservation:** Pre-existing 78 modified files and untracked files remain intact.

---

## 15. Recommended Implementation Sequence

```
+---------------------------------------------------------------------------------------------------+
|                            PHASE 2 RECOMMENDED IMPLEMENTATION ORDER                               |
+---------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  [STEP 1: CRYPTOGRAPHIC VAULT & PKCE FOUNDATIONS]                                                 |
|  ├── Implement packages/tools/src/social/crypto/aes-gcm-vault.ts                                  |
|  ├── Implement packages/tools/src/social/crypto/key-validator.ts                                  |
|  ├── Implement packages/tools/src/social/oauth/pkce-service.ts                                    |
|  └── Author & execute packages/tools/src/social/test-vault-pkce.ts (14 tests)                     |
|                                                                                                   |
|  [STEP 2: OAUTH STATE SERVICE, BROWSER BINDING & CONCURRENCY CAS]                                 |
|  ├── Implement packages/tools/src/social/oauth/oauth-state-service.ts                             |
|  └── Author & execute packages/tools/src/social/test-oauth-state.ts (12 tests)                    |
|                                                                                                   |
|  [STEP 3: DATABASE CLASSIFIER, FASTIFY API ROUTES, GUARDS & LOG REDACTION]                         |
|  ├── Adopt & complete database error classifier in packages/database/src/errors.ts                 |
|  ├── Re-export classifier from @infloura/database (already covered via index.ts wildcard export)  |
|  ├── Add 'social:read' and 'social:write' to apps/api/src/security/types.ts                       |
|  ├── Add 'social:read' and 'social:write' to apps/api/src/security/scopes.ts                     |
|  ├── Upgrade sanitizeLogUrl() in apps/api/src/security/media-ticket.ts                            |
|  ├── Add OAuth secret & cookie redaction paths to buildServer logger in apps/api/src/server.ts    |
|  ├── Implement apps/api/src/routes/v1/social.ts (Authorize & Callback GET endpoints)             |
|  └── Mount social routes in apps/api/src/routes/v1/index.ts                                       |
|                                                                                                   |
|  [STEP 4: ROUTE INTEGRATION TESTING & REGRESSION VERIFICATION]                                    |
|  ├── Author & execute apps/api/src/test-step58-oauth-identity.ts (16 tests)                       |
|  ├── Register 3 new suites in scripts/run-all-tests.ts                                             |
|  ├── Execute full monorepo build: pnpm -r run build                                               |
|  └── Execute master test runner: pnpm exec tsx scripts/run-all-tests.ts (81 suites / 1,314 tests)  |
|                                                                                                   |
+---------------------------------------------------------------------------------------------------+
```

---

## 16. Plan Status & Final Verification Readiness

- **Plan ID:** `INFLOURA-STEP5D-PHASE2-PLAN-001`
- **Revision:** Revision 3.2 (Runtime-Immutable Error Classifier, YouTube Channel Isolation, Audit Durability Grounding, State Key Rotation & Reconnect Concurrency Hardening)
- **Target Audit Reference:** `INFLOURA-STEP5D-PHASE2-PLAN-AUDIT-006` & `INFLOURA-SOCIAL-INTEGRATIONS-MASTER-AUDIT-001`
- **Correction Lineage:** `INFLOURA-STEP5D-PHASE2-PLAN-CORRECTION-008`
- **Reconciliation Invariants (All Required Corrections Resolved):**
  - **1. Error Classifier Immutability:** Replaced false `Object.freeze(new Set())` claim. Implemented private frozen plain-object dictionary `APPROVED_SQLITE_ERROR_CODES_MAP: Readonly<Record<string, true>>`, public frozen array `APPROVED_SQLITE_ERROR_CODES`, and `isApprovedSqliteErrorCode()` predicate. Attempted mutation throws `TypeError` in strict mode.
  - **2. YouTube Channel Identity Isolation:** Strictly separated Google account `sub` from YouTube channel ID `UC...`. YouTube Channels API resolution is mandatory; Google UserInfo `sub` substitution is strictly prohibited; empty channel results fail closed with HTTP 422 `YOUTUBE_CHANNEL_NOT_FOUND`.
  - **3. Audit Durability Grounding:** Explicitly distinguished operational logs from durable relational audit records. Documented that Phase 1 schema supports durable audit records only for reconnect supersession (`credential_revocation_reconciliations`), while initial connection attribution is captured in operational logs and encrypted in-flight state tokens. Zero-migration invariant strictly preserved.
  - **4. OAuth State Key Rotation & Dual-Key Overlap:** State tokens embed `<kid>` header (`v1.<kid>.<iv>.<tag>.<ciphertext>`). Active key `INFLOURA_OAUTH_STATE_SECRET` paired with optional `INFLOURA_OAUTH_STATE_SECRET_PREVIOUS` for a 10-minute transition window. Emergency rotation with missing old key fails closed immediately with HTTP 403 `OAUTH_STATE_INVALID_OR_TAMPERED`.
  - **5. Reconnect Concurrency & Version-CAS Rollback:** Reconnection executes an atomic SQLite transaction (`BEGIN IMMEDIATE` in WAL mode) that inscribe supersession row into `credential_revocation_reconciliations` with exact schema columns (`credentialId`, `targetVersion`, `actualVersion`, `outcome: 'REVOCATION_SUPERSEDED_BY_RECONNECT'`, `actorType: 'HUMAN'`, `actorId: userId`), executes optimistic version CAS delete (`WHERE id = ? AND version = ?`), and inserts new credential. Version conflicts trigger transaction rollback, preventing dangling credentials or misleading supersession rows.
  - **6. Canonical URL Sanitization (F-003):** `sanitizeLogUrl()` in `apps/api/src/security/media-ticket.ts` redacts sensitive query parameters, percent-encoded names, double encoding, mixed-case, and duplicate parameters without throwing exceptions.
  - **7. V8 Memory Realism:** Documented immutable string garbage collection lifecycle in V8; buffer zeroing (`buffer.fill(0)`) specified for transient cryptographic buffers.
  - **8. PKCE Verifier Canonical AAD:** Dedicated Canonical AAD `v1|pkce_verifier|byteLen(nonce)|...` preventing cross-purpose AAD substitution.
  - **9. Footprint Exactness:** Exactly 16 files (5 new core, 3 new tests, 1 untracked existing, 7 tracked existing modified; `packages/database/src/index.ts` unmodified).
- **Evidence Classification Grounded:** All Phase 2 tests (42 assertions across 3 suites) explicitly classified as **PLANNED DESIGN SPECIFICATIONS / NOT YET EXECUTED**; verified Phase 1 implementation facts kept strictly separate.
- **Scope Compliance:** Bounded strictly to Unit 5D-1 (Vault, PKCE, State, Database Error Classifier, Authorize & Callback Routes). Account management deferred; token refresh daemons deferred to Phase 4; publishing adapters deferred to Step 6.
- **Cost Invariant:** ₹0 incremental implementation cost maintained. Zero external dependencies.
- **Safety Invariant:** Instagram M2M client preserved; direct Meta OAuth custody deferred.
- **Status:** **`READY FOR INDEPENDENT PLAN AUDIT (REVISION 3.2)`**
