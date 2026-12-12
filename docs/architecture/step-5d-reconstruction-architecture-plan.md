# INFLOURA — STEP 5D SOCIAL INTEGRATIONS RECONSTRUCTION ARCHITECTURE PLAN

**Document ID:** `INFLOURA-STEP5D-ARCHITECTURE-PLAN-001`  
**Target Architecture:** Social Integrations Foundation (Units 5D-1, 5D-2, 5D-3)  
**Status:** PROPOSED ARCHITECTURE FOR INDEPENDENT REVIEW  
**Revision:** 2.0  
**Date:** 2026-11-23  
**Auditor / Architect:** Antigravity Autonomous Security & Verification Agent  

---

## Document Revision History

| Revision | Date | Author | Status | Summary of Changes |
| :---: | :---: | :---: | :---: | :--- |
| **1.0** | 2026-11-23 | Antigravity | Superseded | Initial architecture plan submitted for review. Identified baseline, schemas, and CAS fencing. |
| **2.0** | 2026-11-23 | Antigravity | **Active Proposal** | **Major Revision addressing Independent Review findings:**<br>1. **Scope Bounded:** Removed YouTube & LinkedIn content-publishing adapter implementations from Step 5D; deferred to Step 6.<br>2. **Instagram M2M Preserved:** Retained existing Instagram-to-InstaFlow M2M boundary; labeled direct Meta OAuth ownership as an explicit unresolved decision.<br>3. **Finding A Corrected:** Distinguished SQLite CAS database fencing from external provider-side refresh token rotation (RTR) races and desync quarantine.<br>4. **Finding B Corrected:** Distinguished local anti-downgrade CAS from provider-side authorization grant revocation races; introduced strict reconnect serialization.<br>5. **Secret-Free Credential Handoff:** Defined `ISocialCredentialResolver` contract for Step 6 without leaking tokens into outbox payloads, logs, or APIs.<br>6. **Enforceable Relational Integrity:** Enforced `workspace_id` consistency between `social_accounts` and `oauth_credentials` via composite foreign key.<br>7. **Permanent Audit Trail:** Removed cascade deletion from `credential_revocation_reconciliations` so audit history survives credential purges; defined worker actor identities.<br>8. **Cryptographic Hardening:** Separated encryption key (`INFLOURA_ENCRYPTION_KEY`) from OAuth state signing secret (`INFLOURA_OAUTH_STATE_SECRET`); introduced length-prefixed Canonical AAD.<br>9. **Reconciled Runtime Baseline:** Grounded exact versions (`better-sqlite3 v13.0.3`, SQLite `3.53.4`, 76 test suites in root runner). |

---

## 1. Verified Architecture & Runtime Baseline

### 1.1 Verified Repository Environment
The architecture is strictly grounded in the verified local repository baseline:
- **Git Branch:** `main`
- **Exact HEAD Commit:** `9d2a7c046f4663e25fea8f40c040b3f0656eb964`  
  *Commit Description:* `feat(infloura): implement step 69 cors security remediation and fail-closed origin allowlist (2026-11-08 09:03:22 +0530)`
- **Remote Tracking Status:** Tracking `origin/main` (ahead of origin by 1 commit; zero remote divergence).
- **Working Tree Preservation:** Exactly 78 modified tracked files and 36 untracked files (representing active, passing implementations of Steps 51–57, Step 70 Outbox Fencing & Process Leases, Step 71 Deep Research, and Step 72 Knowledge Vault). All 114 dirty entries must remain untouched during planning.
- **Node.js Toolchain:** `v24.18.0` with `pnpm 11.16.0`, TypeScript `5.8.2` (strict NodeNext monorepo).
- **Database Engine & Lockfile Verification:**  
  - `packages/database/package.json` specification: `better-sqlite3: ^13.0.3`
  - Installed package version: `better-sqlite3 13.0.3`
  - Active runtime SQLite engine version: **`SQLite 3.53.4`** (verified via `SELECT sqlite_version()`)
  - Database mode: SQLite WAL mode (`journal_mode = WAL`, `busy_timeout = 5000`, `synchronous = NORMAL`, `foreign_keys = ON`) with Drizzle ORM v0.39.3.

### 1.2 Verified Test Harness Baseline
Inspection of `scripts/run-all-tests.ts` confirms exactly 76 test suites registered across the monorepo. Existing verified social execution tests execute deterministically offline:
- `Execution Gateway` ([packages/tools/src/execution/test-execution-gateway.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/execution/test-execution-gateway.ts)): 20 tests.
- `InstaFlow Integration & API Boundary` ([packages/tools/src/instaflow/test-instaflow.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/instaflow/test-instaflow.ts)): 26 tests.
- `Live Instagram Execution Integration` ([packages/tools/src/execution/test-step28-execution.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/execution/test-step28-execution.ts)): 32 tests.
- `Execution Approval Revocation Protection` ([apps/api/src/test-step57-approval-revocation.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step57-approval-revocation.ts)): 2 integration tests.
- `Outbox Execution Recovery & Atomic Claim Safety` ([apps/api/src/test-step57-outbox-recovery-and-atomic-claim-safety.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step57-outbox-recovery-and-atomic-claim-safety.ts)): 2 integration tests.
- `Outbox Repository Claim & Mutation Hardening` ([packages/database/src/test-step70-unit5-outbox-repository.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/test-step70-unit5-outbox-repository.ts)): 15 tests.
- `Marketing Cycle Concurrency & Takeover Alignment` ([packages/tools/src/worker/test-step70-unit6-concurrency.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/worker/test-step70-unit6-concurrency.ts)): 12 tests.
- **Historical Unit 5D Suites (Step 58, 59, 60):** **0 tests present in repository.**

### 1.3 Execution Safety Defaults
The plan strictly preserves all existing operational safety defaults:
- `INSTAGRAM_EXECUTION_ENABLED=false` (Kill switch active; throws operational safety violation if set to `LIVE` without explicit opt-in).
- `INSTAGRAM_EXECUTION_MODE='MOCK'`
- `INFLOURA_INSTAFLOW_PROVIDER='mock'`
- `INFLOURA_SEARCH_PROVIDER='mock'`
- `INFLOURA_CONTENT_PROVIDER='mock'`
- ₹0 incremental external service cost: zero paid KMS, Redis, PostgreSQL, or cloud secret stores.

---

## 2. Historical Requirements Reconciliation & Classification

Under strict evidentiary governance, all historical Unit 5D deliverables from Dhiraj's reported work are formally classified as:
> **Historically reported, unverified; absent from the current accessible main repository.**

Dhiraj's physical laptop was inaccessible, and commit `fcd405ca12e662cb06c5617da506faab1f9bc807` was never pushed to GitHub `origin`. We neither claim that Dhiraj did not do the work, nor assume the files exist. We utilize the historical requirements and defect reports solely as functional requirements and engineering failure-mode warnings.

### 2.1 Reconciliation & Anti-Duplication Matrix

| Historical Claimed Capability | Current Repository Evidence | Source Recoverability | Existing Equivalent Component | Planned Action | Duplicate-Prevention Guardrail | Collision Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **Unit 5D-1: OAuth, PKCE, Identity** | Absent from `main` | None on this node | `apps/api/src/security/` (Operator API Auth only) | Reconstruct Unit 5D-1 | Build on top of Fastify v5 without replacing operator API auth | Low |
| **Unit 5D-1: AES-256-GCM Vault** | Absent from `main` | None on this node | *None* | Reconstruct Unit 5D-1 | Centralize in `@infloura/tools/social/crypto` | None |
| **Unit 5D-2: Adapter Architecture** | `IExecutionAdapter` & `AdapterRegistry` present | Present in `main` | `packages/tools/src/execution/` | **Reuse existing registry & interfaces** | Do NOT create duplicate adapter registries or execution gateways | None |
| **Unit 5D-2: Instagram Execution** | Present & passing | Present in `main` | `InstagramExecutionAdapter` & `InstaFlowClient` | **Reuse as-is** | Preserve existing M2M boundary without modifying execution contract | **HIGH (Protect)** |
| **Unit 5D-2: YouTube/LinkedIn Publishing** | Absent from `main` | None on this node | *None* | **DEFERRED TO STEP 6** | Keep Step 5D strictly focused on OAuth & credential vaulting | None |
| **Unit 5D-3: Lease Fencing (Finding A)** | Absent for credentials | Pattern in Step 70 | Step 70 Outbox Claim Fencing | **Adapt Step 70 CAS Pattern** | Adapt proven Step 70 CAS; do not invent a new concurrency model | Low |
| **Unit 5D-3: Revocation Race (Finding B)** | Absent for credentials | Pattern in Step 70 | `outboxQuarantineReconciliations` | **Adapt Step 70 Reconciliation Pattern** | Permanent reconciliation table; prevent cascading deletion | Low |

---

## 3. Strict Architecture Boundaries: Step 5D vs. Step 6

A critical finding of the independent review was the premature coupling of content publishing with credential vaulting. Step 5D is strictly the **Social Integrations Foundation**. Content publishing belongs to **Step 6 (Social Publishing & Campaign Execution)**.

```
+---------------------------------------------------------------------------------------------------+
|                              STRICT ARCHITECTURAL BOUNDARY DIVISION                               |
+---------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  [STEP 5D: SOCIAL INTEGRATIONS FOUNDATION]  <-- THIS PLAN'S SOLE FOCUS                            |
|  ├── Social Account Identity & Multi-Tenant Workspace Tenancy                                     |
|  ├── OAuth 2.0 Authorization Initiation, Callback Handling, CSRF Defense & PKCE                   |
|  ├── Authenticated AES-256-GCM Envelope Encryption with Length-Prefixed Canonical AAD            |
|  ├── Provider Lifecycle Clients (IOAuthPlatformClient: Auth URLs, Code Exchange, Refresh, Revoke) |
|  ├── Secret-Free Credential Handoff Contract (ISocialCredentialResolver for future execution)     |
|  ├── Proactive Credential Refresh Daemon with Finding A Fencing & Rotation Recovery               |
|  └── Durable Credential Revocation Daemon with Finding B Version Fencing & Reconnect Locks        |
|                                                                                                   |
|  -----------------------------------------------------------------------------------------------  |
|                                                                                                   |
|  [STEP 6: SOCIAL PUBLISHING & CAMPAIGN EXECUTION]  <-- DEFERRED (SEPARATE WORKSTREAM)             |
|  ├── YouTube Execution Adapter (Video upload, multipart chunking, YouTube Content API)            |
|  ├── LinkedIn Execution Adapter (UGC share creation, image asset registration, Community API)    |
|  ├── Multi-Channel Campaign Orchestration & Media Asset Formatting                                |
|  └── Post-Publishing Telemetry Ingestion for Non-Instagram Channels                               |
|                                                                                                   |
+---------------------------------------------------------------------------------------------------+
```

### 3.1 Execution Adapter Isolation
`IExecutionAdapter` in [packages/tools/src/execution/adapter.interface.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/execution/adapter.interface.ts) remains strictly dedicated to executing content actions. It is **never** overloaded with OAuth redirect URLs, PKCE code verifiers, token refresh routines, or account revocation calls.

---

## 4. Instagram Ownership Clarification: Preserving the InstaFlow M2M Boundary

### 4.1 Preserving Existing Instagram Execution
Infloura currently publishes Instagram content through `InstagramExecutionAdapter` ([packages/tools/src/execution/instagram/instagram-adapter.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/execution/instagram/instagram-adapter.ts)), which communicates with InstaFlow via an internal machine-to-machine (M2M) API key ([packages/tools/src/instaflow/instaflow-client.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/instaflow/instaflow-client.ts)).
- InstaFlow owns the Instagram connection, Meta application registration, and Graph API user tokens.
- Infloura acts as an authorized marketing client holding an `INFLOURA_INSTAFLOW_API_KEY`.
- This architecture has 32 passing execution tests and is fully validated.

### 4.2 Explicit Unresolved Instagram Ownership Decision
**Decision:** Step 5D will **NOT** create a second, parallel Meta OAuth custody path inside Infloura by assumption.
- Direct Meta User OAuth custody in Infloura is labeled **UNRESOLVED PENDING PRODUCT APPROVAL**.
- In Step 5D, the OAuth authorization routes, PKCE handlers, credential vault, proactive refresh workers, and durable revocation daemons are built and activated exclusively for **`YOUTUBE`** and **`LINKEDIN`**.
- Instagram execution continues over the verified InstaFlow M2M bridge without modification.
- If product leadership later approves direct Meta OAuth custody in Infloura, `INSTAGRAM` will be enabled in `SocialPlatform` enum without altering the established schema or encryption engine.

---

## 5. OAuth, PKCE & State Security Design

```
Operator Browser                    Infloura API Gateway                       OAuth Provider (Google/LinkedIn)
      |                                       |                                                |
      |-- 1. GET /social/:provider/authorize->|                                                |
      |                                       |-- 2. Generate PKCE verifier & S256 challenge   |
      |                                       |-- 3. Inscribe oauth_states (encrypted verifier)|
      |                                       |-- 4. Sign HMAC-SHA256 compact state token      |
      |<-- 5. HTTP 302 Redirect (State, PKCE)-|                                                |
      |                                                                                        |
      |-- 6. User Consents & Authorizes ------------------------------------------------------>|
      |<-- 7. Redirect to Callback (code, state) ----------------------------------------------|
      |                                       |                                                |
      |-- 8. GET /social/:provider/callback ->|                                                |
      |   (code, state)                       |-- 9. Verify state signature & expiry           |
      |                                       |-- 10. Atomic CAS burn nonce (is_consumed=1)    |
      |                                       |-- 11. Fetch & decrypt PKCE verifier from DB    |
      |                                       |-- 12. External POST /token (code, verifier) --->|
      |                                       |<-- 13. Return Tokens (access, refresh, exp) ----|
      |                                       |-- 14. Encrypt tokens with AES-256-GCM & AAD    |
      |                                       |-- 15. Inscribe social_accounts & credentials   |
      |                                       |-- 16. Purge plaintext tokens & verifier from mem
      |<-- 17. HTTP 302 to UI (Success) ------|                                                |
```

### 5.1 Cryptographic Key Separation
To eliminate cross-protocol key compromise, Step 5D enforces strict separation between data encryption and state signing:
1. **`INFLOURA_ENCRYPTION_KEY`:** 256-bit symmetric key (64 hex characters) used **exclusively** for AES-256-GCM envelope encryption of OAuth tokens at rest.
2. **`INFLOURA_OAUTH_STATE_SECRET`:** 256-bit secret string used **exclusively** for HMAC-SHA256 signing of OAuth `state` parameters.
- **Fail-Closed Startup Rule:** In `production` mode, if either secret is missing, empty, or fails to meet the 256-bit minimum length requirement, the application **terminates startup immediately with a fatal configuration error**.
- In `NODE_ENV === 'test'`, explicit isolated mock secrets (`TEST_ONLY_MOCK_ENCRYPTION_KEY` and `TEST_ONLY_MOCK_STATE_SECRET`) may be used by offline test runners, but production launchers refuse them.

### 5.2 PKCE Generation, Confidentiality & Ephemeral Storage (RFC 7636)
- **High-Entropy Verifier:** Generated via `crypto.randomBytes(32).toString('base64url')` (43 characters / 256 bits of entropy).
- **S256 Challenge:** `crypto.createHash('sha256').update(verifier).digest('base64url')`.
- **Verifier Confidentiality Invariant:** The plain `code_verifier` is **never** transmitted in client-visible URLs, query parameters, cookies, or signed state tokens.
- **Storage:** The plain verifier is encrypted using `Aes256GcmVault` and stored in the SQLite `oauth_states` table along with the state nonce. It is retrieved and decrypted inside the callback handler only when performing code exchange, and purged immediately upon completion.

### 5.3 Single-Use State Nonce & Callback Failure Recovery
- **State Token:** Signed HMAC-SHA256 compact string:
  $$\text{payload} = \text{base64url}(\text{JSON.stringify}(\{ \text{nonce}, \text{workspaceId}, \text{provider}, \text{expiresAt} \}))$$
  $$\text{signature} = \text{crypto.createHmac('sha256', INFLOURA\_OAUTH\_STATE\_SECRET)}.\text{update}(\text{payload}).\text{digest('base64url')}$$
  $$\text{state} = \text{payload} + '.' + \text{signature}$$
- **Atomic Single-Use Consumption:**
  ```sql
  UPDATE oauth_states 
  SET is_consumed = 1 
  WHERE nonce = :nonce 
    AND is_consumed = 0 
    AND expires_at > :nowIso;
  ```
- **Replay Protection:** If `changes === 0`, the callback immediately rejects with HTTP 403 (`OAuthStateReplayOrExpiredError`).
- **Downstream Exchange Failure Recovery:** If the state nonce is successfully consumed, but the subsequent external token exchange with the provider fails (e.g. provider network timeout or invalid code):
  - The state nonce remains consumed (`is_consumed = 1`) to prevent replay.
  - The encrypted verifier is purged.
  - The user is redirected to the management UI with an informative error code (`OAUTH_EXCHANGE_FAILED`). The user must initiate a fresh authorization flow.

---

## 6. Credential Encryption, Key Management & AAD Encoding

### 6.1 AES-256-GCM Specification
- **Cipher:** `aes-256-gcm` authenticated envelope encryption.
- **IV Generation:** Fresh, cryptographically secure 12-byte IV (`crypto.randomBytes(12)`) per encryption operation. Zero IV reuse.
- **Authentication Tag:** Exactly 16 bytes (128 bits), verified during decryption.

### 6.2 Unambiguous Length-Prefixed Canonical AAD Encoding
To guarantee that the Additional Authenticated Data cannot suffer delimiter collision or length-extension ambiguity across variable-length fields, the Canonical AAD uses strict length-prefixed encoding:
$$\text{AAD} = \text{"v1|" } + \text{len}(id) + \text{"|" } + id + \text{"|" } + \text{len}(provider) + \text{"|" } + provider + \text{"|" } + \text{len}(workspaceId) + \text{"|" } + workspaceId + \text{"|" } + keyVersion$$
- *Example:* For `id="crd_123"`, `provider="YOUTUBE"`, `workspaceId="ws_main"`, and `keyVersion=1`:
  $$\text{AAD} = \text{"v1\|7\|crd\_123\|7\|YOUTUBE\|7\|ws\_main\|1"}$$
- If an encrypted token record is copied or transplanted to a different workspace, account ID, or provider, GCM authentication tag verification fails, aborting decryption with `CredentialTamperedError`.

### 6.3 Refresh-Token Preservation vs. Rotation Semantics
- **Google OAuth 2.0:** Google typically returns a new `access_token` on refresh, but omits `refresh_token` unless explicit consent prompt was triggered. If `newRefreshToken` is undefined, the repository **must preserve the existing encrypted refresh token**:
  ```sql
  encrypted_refresh_token = coalesce(:newEncryptedRefreshToken, encrypted_refresh_token),
  refresh_token_iv = coalesce(:newRefreshTokenIv, refresh_token_iv),
  refresh_token_tag = coalesce(:newRefreshTokenTag, refresh_token_tag)
  ```
- **LinkedIn OAuth 2.0:** LinkedIn returns a rotated refresh token upon refresh. If present, the new refresh token is encrypted and replaces the previous value.

---

## 7. Database Schema, Relational Constraints & Permanent Audit Design

```
+---------------------------------------------------------------------------------------------------+
|                            STEP 5D RELATIONAL SCHEMA & INTEGRITY MODEL                            |
+---------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  +------------------------------------------------+                                               |
|  |                social_accounts                 |                                               |
|  +------------------------------------------------+                                               |
|  | id TEXT PRIMARY KEY                            |<-------------------+                          |
|  | workspace_id TEXT NOT NULL                     |<---------------+   |                          |
|  | provider TEXT NOT NULL                         |                |   |                          |
|  | provider_account_id TEXT NOT NULL              |                |   |                          |
|  | display_name TEXT NOT NULL                     |                |   |                          |
|  | status TEXT NOT NULL DEFAULT 'ACTIVE'          |                |   |                          |
|  | created_at TEXT / updated_at TEXT              |                |   |                          |
|  | UNIQUE (id, workspace_id)                      |                |   |                          |
|  +------------------------------------------------+                |   |                          |
|                                                                    |   |                          |
|  +------------------------------------------------+                |   |                          |
|  |               oauth_credentials                |                |   |                          |
|  +------------------------------------------------+                |   |                          |
|  | id TEXT PRIMARY KEY                            |<-----------+   |   |                          |
|  | social_account_id TEXT NOT NULL UNIQUE         |------------+---|---+                          |
|  | workspace_id TEXT NOT NULL                     |------------+---|                              |
|  | key_version INTEGER NOT NULL DEFAULT 1         | Composite FK:  |                              |
|  | encrypted_access_token / iv / tag              | (social_account_id, workspace_id)             |
|  | encrypted_refresh_token / iv / tag             | REFERENCES social_accounts(id, workspace_id)  |
|  | token_expires_at TEXT NOT NULL                 | ON DELETE CASCADE                             |
|  | status TEXT NOT NULL DEFAULT 'ACTIVE'          |                                               |
|  | version INTEGER NOT NULL DEFAULT 1             |                                               |
|  | lease_token TEXT / lease_epoch INTEGER         |                                               |
|  | lease_expires_at TEXT                          |                                               |
|  | created_at TEXT / updated_at TEXT / revoked_at |                                               |
|  +------------------------------------------------+                                               |
|                                                                                                   |
|  +------------------------------------------------+                                               |
|  |      credential_revocation_reconciliations     |                                               |
|  +------------------------------------------------+                                               |
|  | id TEXT PRIMARY KEY                            |                                               |
|  | credential_id TEXT NOT NULL                    | NO CASCADE DELETION! Permanent immutable audit|
|  | workspace_id TEXT NOT NULL                     | Survives credential purges and account unlinks|
|  | target_version INTEGER NOT NULL                |                                               |
|  | actual_version INTEGER NOT NULL                |                                               |
|  | outcome TEXT NOT NULL                          |                                               |
|  | actor_type TEXT NOT NULL (HUMAN / SYSTEM)      |                                               |
|  | actor_id TEXT NOT NULL                         | (e.g. 'SYSTEM:worker:revocation_daemon')       |
|  | details TEXT NOT NULL (Secret-free JSON)       |                                               |
|  | reconciled_at TEXT NOT NULL                    |                                               |
|  +------------------------------------------------+                                               |
|                                                                                                   |
|  +------------------------------------------------+                                               |
|  |                  oauth_states                  |                                               |
|  +------------------------------------------------+                                               |
|  | id TEXT PRIMARY KEY                            |                                               |
|  | nonce TEXT NOT NULL UNIQUE                     | Atomic single-use CSRF defense                |
|  | provider TEXT NOT NULL                         | Ephemeral encrypted PKCE verifier             |
|  | workspace_id TEXT NOT NULL                     | Auto-cleaned upon expiration                  |
|  | encrypted_pkce_verifier / iv / tag             |                                               |
|  | redirect_uri TEXT NOT NULL                     |                                               |
|  | is_consumed INTEGER NOT NULL DEFAULT 0         |                                               |
|  | expires_at TEXT NOT NULL                       |                                               |
|  +------------------------------------------------+                                               |
|                                                                                                   |
+---------------------------------------------------------------------------------------------------+
```

### 7.1 Enforceable Relational Workspace Consistency
To eliminate any possibility of tenant desynchronization between `social_accounts` and `oauth_credentials`, the schema defines a composite unique index on `social_accounts(id, workspace_id)` and enforces it through a composite foreign key on `oauth_credentials(social_account_id, workspace_id)`:
```sql
-- Enforce composite foreign key
FOREIGN KEY (social_account_id, workspace_id) 
  REFERENCES social_accounts(id, workspace_id) 
  ON DELETE CASCADE
```
This guarantees that an `oauth_credentials` record **can never be bound to a workspace different from its parent social account**, enforced directly by the SQLite engine (`PRAGMA foreign_keys = ON`).

### 7.2 Permanent Revocation Audit Retention
The audit history must not disappear if an account is unlinked or its credentials are purged. `credential_revocation_reconciliations` intentionally **does not cascade delete**:
```sql
CREATE TABLE IF NOT EXISTS credential_revocation_reconciliations (
  id TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL, -- Logical ID reference; permanent retention
  workspace_id TEXT NOT NULL,
  target_version INTEGER NOT NULL,
  actual_version INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN (
    'REVOCATION_COMPLETED',
    'REVOCATION_SUPERSEDED_BY_RECONNECT',
    'REVOCATION_ALREADY_REVOKED',
    'REVOCATION_PROVIDER_ERROR_QUARANTINED'
  )),
  actor_type TEXT NOT NULL CHECK(actor_type IN ('HUMAN', 'SYSTEM')),
  actor_id TEXT NOT NULL, -- Operator ID or system daemon name
  details TEXT NOT NULL, -- Secret-free JSON diagnostics
  reconciled_at TEXT NOT NULL
);
```

---

## 8. Finding A Corrected Protocol: Refresh Lease Fencing & Provider-Side Rotation Races

### 8.1 The Dual-Failure Model
The independent review correctly identified that database CAS alone does **not** protect against provider-side Refresh Token Rotation (RTR) races:
1. **Local Database Hazard:** Slow HTTP calls committing stale tokens over fresh ones.
2. **Provider-Side Hazard:** When a refresh token is used, providers (Auth0/OAuth BCP) issue Token $B$ and invalidate Refresh Token $A$. If a second request uses $A$, the provider detects reuse and **revokes the entire token family**. Furthermore, if Worker A's HTTP call succeeds at Google/LinkedIn, but local CAS rejects the commit, the provider rotated the token, but the database discarded it—leaving the database with a dead refresh token!

### 8.2 Corrected 6-Step Invariant Protocol

```
Worker A                                SQLite DB                                Provider (Google/LinkedIn)
   |                                        |                                                |
   |-- 1. Acquire Excl Lease (TX) --------->|                                                |
   |   (lease_token='L1', epoch=1, exp=now+60s)                                              |
   |<-- Grant Lease (changes=1) ------------|                                                |
   |                                        |                                                |
   |-- 2. Async HTTP Refresh (Timeout 10s)->|------------------------------------------------>|
   |                                        |                                                |
   |   [CASE A: FAST SUCCESS (< 10s)]       |                                                |
   |<-- Return Tokens (R2, Access2) --------|-------------------------------------------------|
   |-- 3. Atomic CAS Commit (TX) ---------->|                                                |
   |   WHERE lease_token='L1' AND exp > now |                                                |
   |<-- Commit OK: version increments ----->|                                                |
   |                                        |                                                |
   |   [CASE B: HTTP HANGS & LEASE EXPIRES] |                                                |
   |   Worker A HTTP call hangs > 60s...    |                                                |
   |   Lease expires at second 60.          |                                                |
   |   Worker A HTTP completes at sec 65:   |                                                |
   |<-- Returns R2 from Provider -----------|-------------------------------------------------|
   |-- 4. Attempt CAS Commit -------------->|                                                |
   |   WHERE lease_token='L1' AND exp > now |                                                |
   |<-- REJECTED: changes === 0 ------------|                                                |
   |                                        |                                                |
   |-- 5. ENTER DESYNC QUARANTINE --------->|                                                |
   |   Mark status='REFRESH_DESYNC_QUARANTINE'                                               |
   |   Inscribe audit log with diagnostic   |                                                |
   |   (Prevents silent token death;        |                                                |
   |    alerts operator for re-auth)        |                                                |
```

1. **Strict Single-Worker Mutual Exclusion:**  
   Leases are strictly exclusive per credential. No worker may attempt a refresh without holding `lease_token`.
2. **Asymmetric Timeouts (HTTP $\ll$ Lease Duration):**  
   The external HTTP timeout is strictly capped at **10 seconds** with an `AbortController`. The database lease is granted for **60 seconds**. This 50-second buffer guarantees that under normal operation, HTTP calls resolve long before the lease expires.
3. **No Network Calls in SQLite Transactions:**  
   All HTTP requests execute outside SQLite write transactions.
4. **Authoritative Transaction Clock:**  
   SQLite write lock captures `nowIso = new Date().toISOString()` inside the transaction.
5. **Atomic CAS Mutation:**  
   ```sql
   UPDATE oauth_credentials
   SET encrypted_access_token = :newEncryptedAccessToken,
       access_token_iv = :accessIv,
       access_token_tag = :accessTag,
       encrypted_refresh_token = coalesce(:newEncryptedRefreshToken, encrypted_refresh_token),
       refresh_token_iv = coalesce(:newRefreshIv, refresh_token_iv),
       refresh_token_tag = coalesce(:newRefreshTag, refresh_token_tag),
       token_expires_at = :newTokenExpiresAt,
       version = version + 1,
       lease_token = NULL,
       lease_expires_at = NULL,
       updated_at = :nowIso
   WHERE id = :credentialId
     AND lease_token = :heldLeaseToken
     AND lease_epoch = :expectedEpoch
     AND version = :expectedVersion
     AND lease_expires_at > :nowIso;
   ```
6. **Recovery from Desynchronization (`REFRESH_DESYNC_QUARANTINE`):**  
   If the HTTP call succeeded at the provider, but local CAS rejected the write (`changes === 0`), the worker must **not** silently discard the error. It triggers `handleRefreshDesync()`, transitioning the credential to `status = 'REFRESH_DESYNC_QUARANTINE'`. This prevents silent authorization failure during execution and triggers an administrative re-auth prompt.

---

## 9. Finding B Corrected Protocol: Revocation Concurrency & Provider-Side Grant Revocation Races

### 9.1 The Provider-Side Grant Revocation Hazard
The review correctly noted that in Google OAuth2 and LinkedIn, calling the provider's token revocation endpoint revokes the **entire authorization grant** for the user account. If an asynchronous revocation worker calls the provider while a user is reconnecting:
1. The user re-authorizes at $T_1$, receiving a fresh grant and tokens.
2. The delayed revocation worker executes at $T_2$, passing the *old* token to `https://oauth2.googleapis.com/revoke`.
3. **Hazard:** The provider revokes the user's entire authorization grant! The user's newly reconnected session is instantly invalidated at Google/LinkedIn, even if SQLite CAS refuses to downgrade the local database record!

### 9.2 Corrected 5-Step Invariant Protocol

```
User Action                             Infloura Database                    Revocation Daemon
    |                                           |                                    |
    |-- 1. Request Revocation (T0) ------------>|                                    |
    |   SET status='PENDING_REVOCATION'         |                                    |
    |   Capture targetVersion = 3               |                                    |
    |<-- Revocation Initiated ------------------|                                    |
    |                                           |                                    |
    |   [LOCKOUT RULE ENFORCED]                 |                                    |
    |   If User tries to Reconnect at T1:       |                                    |
    |-- Reconnect Attempt (T1) ---------------->|                                    |
    |   Detects status='PENDING_REVOCATION'     |                                    |
    |<-- REJECT: "Revocation in progress" ------|                                    |
    |                                           |-- 2. Dequeue Revocation Job (v=3)->|
    |                                           |                                    |
    |                                           |-- 3. Pre-Flight Version Check ---->|
    |                                           |<-- Status still PENDING_REVOCATION-|
    |                                           |                                    |
    |                                           |-- 4. External Provider Revoke ----> Provider Endpoint
    |                                           |<-- Provider Confirms Revoked ------|
    |                                           |                                    |
    |                                           |-- 5. Commit CAS Mutation (TX) ---->|
    |                                           |   SET status='REVOKED', v=4        |
    |                                           |<-- Changes === 1 (Success) --------|
    |                                           |                                    |
    |-- 6. User Reconnects (T2 > Revocation) -->|                                    |
    |   Status is now REVOKED (Lock cleared!)   |                                    |
    |   Clean OAuth Consent & Fresh Tokens      |                                    |
    |<-- Reconnect Success (v=5, ACTIVE) -------|                                    |
```

1. **Strict Reconnect Lockout during `PENDING_REVOCATION`:**  
   While an account is in `PENDING_REVOCATION`, the OAuth callback handler **refuses reconnection for that provider account**, returning HTTP 409 Conflict: `"Account revocation is currently in progress. Please wait a few seconds for revocation to complete before reconnecting."` This eliminates concurrent in-flight grant collision at the provider!
2. **Pre-Flight CAS Assertion before External Call:**  
   Before calling the provider's remote revocation URL, the worker reads the row. If `version !== expectedVersion` or `status !== 'PENDING_REVOCATION'`, the worker **aborts immediately without contacting the provider**.
3. **External Provider Revocation Outside Transactions:**  
   The HTTP POST to Google/LinkedIn revocation endpoints runs outside SQLite transactions with a 10s timeout.
4. **Local Atomic CAS Anti-Downgrade Mutation:**  
   ```sql
   UPDATE oauth_credentials
   SET status = 'REVOKED',
       revoked_at = :nowIso,
       version = version + 1,
       updated_at = :nowIso
   WHERE id = :credentialId
     AND version = :expectedVersion
     AND status = 'PENDING_REVOCATION';
   ```
5. **Reconciliation Audit Inscription:**  
   The worker logs the outcome in `credential_revocation_reconciliations` with `actor_type = 'SYSTEM'` and `actor_id = 'SYSTEM:worker:revocation_daemon'`.

---

## 10. Credential Handoff Contract: Secret-Free Resolution for Future Step 6 Execution

To satisfy security governance without implementing publishing adapters, Step 5D defines the abstract **`ISocialCredentialResolver`** contract:

```typescript
export interface ResolvedSocialCredential {
  readonly socialAccountId: string;
  readonly workspaceId: string;
  readonly provider: 'YOUTUBE' | 'LINKEDIN';
  readonly providerAccountId: string;
  readonly decryptedAccessToken: string;
  readonly tokenExpiresAt: string;
}

export interface ISocialCredentialResolver {
  /**
   * Resolves an active, decrypted credential for a workspace and account.
   * Enforces tenant boundaries, active status checks, and just-in-time refresh.
   * Ephemeral: Access token is returned in volatile memory only for immediate dispatch.
   */
  resolveActiveCredential(params: {
    workspaceId: string;
    socialAccountId: string;
  }): Promise<ResolvedSocialCredential>;
}
```

### 10.1 Five Secret-Free Handoff Invariants
1. **Zero Tokens in Outbox Payloads:** Ordinary outbox event payloads ([packages/database/src/schema/outbox.ts](file:///C:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/schema/outbox.ts)) contain only `socialAccountId`, `workspaceId`, and `channel`. Tokens are **never** placed in outbox queues.
2. **Just-In-Time In-Memory Decryption:** The execution worker in Step 6 will call `resolveActiveCredential()` immediately before HTTP dispatch. Decryption occurs strictly in transient memory.
3. **No Secret Serialization:** Decrypted tokens are never logged, serialized into JSON diagnostics, or returned in public API responses.
4. **Tenant Isolation Verification:** The resolver asserts `social_accounts.workspace_id === params.workspaceId`. Any mismatch throws `WorkspaceAccessDeniedError`.
5. **Existing Instagram Execution Unaffected:** `InstagramExecutionAdapter` continues to use `InstaFlowClient` with its M2M key. It does not invoke `ISocialCredentialResolver`.

---

## 11. Test, Failure-Injection & Concurrency Verification Strategy

Step 5D will be verified through three dedicated, offline-first deterministic test suites registered in `scripts/run-all-tests.ts`:

### 11.1 Step 58 Suite: OAuth Identity, PKCE & Vault Security
- **File:** `packages/tools/src/execution/test-step58-oauth-identity.ts`
- **Tests:**
  1. PKCE verifier entropy $\ge 43$ chars; valid S256 challenge.
  2. HMAC-SHA256 state token signature verification; tampering rejection (HTTP 403).
  3. Single-use state nonce consumption; replay attempt rejected (HTTP 403).
  4. AES-256-GCM encryption/decryption with fresh 12-byte IV per call.
  5. Length-prefixed Canonical AAD tampering test (workspace transplant throws GCM tag error).
  6. Startup fail-closed test: missing `INFLOURA_ENCRYPTION_KEY` or `INFLOURA_OAUTH_STATE_SECRET` terminates process.
  7. Composite relational FK test: attempting to insert credential with mismatched `workspace_id` throws SQLite foreign key violation.

### 11.2 Step 59 Suite: Provider Clients & Account Lifecycle
- **File:** `packages/tools/src/execution/test-step59-adapter-resolution.ts`
- **Tests:**
  1. `IOAuthPlatformClient` builds valid authorization URLs for YouTube and LinkedIn with required scopes.
  2. Mock code exchange parses token pair and social account profile.
  3. `ISocialCredentialResolver` resolves active credentials for valid workspace.
  4. Cross-workspace resolution attempt rejected with `WorkspaceAccessDeniedError`.
  5. Backward compatibility test: `InstagramExecutionAdapter` executes unchanged over `InstaFlowClient`.

### 11.3 Step 60 Suite: Finding A & B Concurrency Invariant Inoculation
- **File:** `packages/tools/src/execution/test-step60-credential-lifecycle.ts`
- **Tests:**
  1. **Finding A Invariant:** Refresh call exceeding lease duration rejected by CAS (`changes === 0`).
  2. **Finding A Recovery:** CAS rejection marks credential `REFRESH_DESYNC_QUARANTINE` and discards stale token.
  3. **Finding A Preservation:** When provider omits refresh token (Google), existing refresh token is preserved.
  4. **Finding B Invariant:** Reconnect during `PENDING_REVOCATION` blocked by lockout rule.
  5. **Finding B Anti-Downgrade:** Revocation worker with obsolete version rejected by CAS; `ACTIVE` credential preserved.
  6. **Finding B Permanent Audit:** Reconnect conflict inscribed in `credential_revocation_reconciliations` with `actor_type = 'SYSTEM'`; verified that audit log survives credential deletion.
  7. Proactive refresh sweep identifies tokens expiring in $< 15$ minutes and triggers lease acquisition.

---

## 12. Backward-Compatibility & Cost Constraints

1. **Monorepo Architecture Preserved:** Full TypeScript NodeNext monorepo, Fastify v5, and Drizzle conventions preserved.
2. **Existing Instagram Execution Intact:** Zero changes to `InstagramExecutionAdapter`, `InstaFlowClient`, or existing approval gates.
3. **Step 70 Leases & Fencing Intact:** `workerProcessLeases` and `instaflowOutboxEvents` schemas are untouched.
4. **₹0 Incremental External Cost:** Local SQLite WAL (`better-sqlite3 v13.0.3` / `SQLite 3.53.4`) and local symmetric AES-256-GCM. Zero cloud KMS, Redis, or PostgreSQL.
5. **Deterministic Offline Execution:** All tests run without external network calls (`INFLOURA_OAUTH_PROVIDER=mock`).

---

## 13. Dependency-Aware 4-Phase Implementation Sequence

Reconstruction will execute in four focused, sequential phases. Each phase is independently testable and commits zero breaking changes:

```mermaid
flowchart TD
    P1["Phase 1: Schemas & Relational Foundations\n• packages/schemas/src/social.ts\n• packages/database/src/schema/social.ts\n• Composite FK & permanent audit tables\n• Migration & repository CAS queries"] --> P2["Phase 2: Security, Vault & OAuth Engine (Unit 5D-1)\n• Aes256GcmVault with Length-Prefixed AAD\n• PkceService & OAuthStateService\n• Fastify OAuth routes in apps/api\n• Step 58 Test Suite"]
    P2 --> P3["Phase 3: Provider Clients & Credential Resolver (Unit 5D-2)\n• IOAuthPlatformClient & mock provider clients\n• ISocialCredentialResolver contract\n• Step 59 Test Suite"]
    P3 --> P4["Phase 4: Credential Lifecycle Daemons (Unit 5D-3)\n• Finding A Proactive Refresh Daemon\n• Finding B Durable Revocation Daemon\n• Step 60 Test Suite\n• Full 76+ test suite regression validation"]
```

### Phase 1: Schemas & Relational Foundations
- Add `packages/schemas/src/social.ts`. Append export to `packages/schemas/src/index.ts`.
- Add `packages/database/src/schema/social.ts` with composite FK `(social_account_id, workspace_id)`. Append export to `packages/database/src/schema/index.ts`.
- Implement `SqliteSocialAccountRepository` and `SqliteCredentialVaultRepository`.
- Implement migration `migrateSocialIntegrations` and DDL tests in `packages/database`.

### Phase 2: Security Vault, PKCE & Fastify Routes (Unit 5D-1)
- Implement `Aes256GcmVault` with length-prefixed AAD and fail-closed key validation.
- Implement `PkceService` and `OAuthStateService`.
- Mount `/v1/social/:provider/authorize` and `/callback` in `apps/api/src/routes/v1/social.ts`.
- Implement Step 58 test suite (`test-step58-oauth-identity.ts`).

### Phase 3: Provider Clients & Credential Resolver (Unit 5D-2)
- Implement `IOAuthPlatformClient` for YouTube, LinkedIn, and Mock.
- Implement `ISocialCredentialResolver` for secret-free credential handoff.
- Implement Step 59 test suite (`test-step59-adapter-resolution.ts`).

### Phase 4: Lifecycle Daemons & Concurrency Inoculation (Unit 5D-3)
- Implement `CredentialRefreshLeaseManager` with Finding A CAS and desync quarantine.
- Implement `DurableCredentialRevocationWorker` with Finding B lockout and permanent reconciliation logging.
- Mount daemons in `apps/worker/src/index.ts`.
- Implement Step 60 test suite (`test-step60-credential-lifecycle.ts`).
- Execute full 76-suite root test runner (`scripts/run-all-tests.ts`).

---

## 14. Unresolved Assumptions & Decisions Requiring User Approval

1. **Instagram Meta OAuth Custody Decision:**  
   *Current Architecture:* Preserves the existing InstaFlow M2M client. Direct Meta OAuth token custody in Infloura is deferred.  
   *Question for User:* Should Infloura continue relying exclusively on InstaFlow for all Instagram execution and credentials, or is direct Meta User OAuth custody in Infloura required for V1?
2. **Provider Production Client Credentials:**  
   *Current Architecture:* Tests and local development run in offline mock mode (`INFLOURA_OAUTH_PROVIDER=mock`).  
   *Question for User:* When moving to live testing, will Google Cloud and LinkedIn Developer App Client IDs and Secrets be provided via environment variables, or will development remain mock-first until staging deployment?

---

*Architecture Plan Revision 2.0 authored in strict planning mode. Zero source code, schemas, migrations, dependencies, or runtime configurations were modified in the repository.*
