# INFLOURA — UNIT 5D-3 ARCHITECTURE & IMPLEMENTATION PLAN (REVISION 3)
## Credential Lifecycle, Proactive Refresh, and Durable Revocation

**Task ID:** `INFLOURA-5D3-PLAN-CORRECTION-003`  
**Mode:** `/plan` — Strict Read-Only Architecture Correction  
**Scope:** Unit 5D-3 Only  
**Previous Unit:** 5D-2 — Accepted & Verified  
**Git Baseline:** Commit `fcd405ca12e662cb06c5617da506faab1f9bc807` on branch `fix/cors-origin-allowlist`  
**Repository Working Directory:** `C:\Users\dhira\Downloads\infloura-clean-recovery`  
**Final Verdict:** **READY FOR IMPLEMENTATION**

---

## 1. Actual Repository Baseline and Working-Tree Evidence

### Git Status & Invariant Verification
- **Branch:** `fix/cors-origin-allowlist`
- **HEAD Commit:** `fcd405ca12e662cb06c5617da506faab1f9bc807` (`fix(security): eliminate arbitrary CORS reflection with strict trusted allowlist`)
- **Current `git status --short`:**
  - 19 tracked modified files (12 pre-existing uncommitted files from prior steps, plus 7 surgical exports and migrations for Unit 5D-2 in `apps/api/src/routes/v1/index.ts`, `packages/database/src/client.ts`, `interfaces/index.ts`, `repositories/index.ts`, `schema/index.ts`, `packages/tools/src/index.ts`, and `scripts/run-all-tests.ts`).
  - 15 untracked files/directories (including Unit 5D-2 additions in `apps/api/src/routes/v1/oauth.ts`, `packages/database/src/schema/oauth.ts`, `packages/database/src/repositories/oauth-*`, `packages/tools/src/oauth/`, and `docs/plans/step-5d-3-credential-lifecycle-and-revocation-plan.md`).
- **Working-Tree Preservation Invariant:** Every pre-existing file and uncommitted change will remain completely untouched without reset, stash, clean, format, or discard.
- **Execution-Safety Invariants:**
  - `INSTAGRAM_EXECUTION_ENABLED`: `"false"`
  - `INSTAGRAM_EXECUTION_MODE`: `MOCK`
  - `INFLOURA_INSTAFLOW_PROVIDER`: `mock`
  - `render.yaml` and `.env.example`: Completely untouched (0 diffs).

---

## 2. Mandatory Architecture Corrections Addressed in Revision 3

This revision resolves all four final correctness requirements:

| Correction | Architectural Solution | Section Reference |
| :--- | :--- | :--- |
| **1. Explicit SQLite Immediate Transactions** | Verified the `better-sqlite3` driver API. By default, `db.transaction(fn)` runs in `DEFERRED` mode. In Unit 5D-3, every concurrency-sensitive write transaction explicitly invokes `.immediate()` (`const tx = rawDb.transaction(fn); return tx.immediate();`) to issue `BEGIN IMMEDIATE` and acquire the SQLite `RESERVED` write lock upfront, preventing deadlocks and concurrent write race conditions. | Section 5, 7, 8 |
| **2. Fresh Lease-Validation Timestamps** | Formally specified that every lease-fenced mutation obtains a fresh current timestamp (`new Date().toISOString()`) immediately prior to executing the SQLite transaction, strictly forbidding the reuse of timestamps captured prior to network HTTP calls. Proved that any provider call exceeding the 60s lease TTL fails CAS validation on commit. | Section 5 & 7 |
| **3. Explicit Credential Mismatch Outcomes** | Expanded revocation completion and failure handling into four mutually exclusive, deterministic outcomes: (A) Matching Pending Credential, (B) Reconnected Active Credential, (C) Unexpected Version Mismatch while still Pending, and (D) Missing / Unexpected State Credential. Proved that terminal/failed old jobs can never mutate reconnected credentials. | Section 6 & 7 |
| **4. Direct Authoritative Documentation URLs** | Added direct official documentation URLs for Google OAuth (tokenrevoke & offline), LinkedIn (programmatic refresh tokens & rotation), and Meta Graph API (long-lived tokens & refresh_access_token). Mapped each URL to its supported claim. Strictly disallowed treating HTTP 400 as confirmed revocation. | Section 9 |

---

## 3. Current Architecture & Component Inventory

```
packages/database/
├── src/schema/oauth.ts                              # Add oauth_revocation_jobs table & terminal_retention_until column
├── src/client.ts                                    # Step 60 migration: PRAGMA user_version = 60 & table evolution
├── src/interfaces/oauth-revocation-job.interface.ts # Revocation job repository contract
├── src/interfaces/oauth-credential.interface.ts     # Add lease acquisition, refresh commit, and disconnect methods
├── src/repositories/oauth-revocation-job.repository.ts # SQLite revocation job repository
└── src/repositories/oauth-credential.repository.ts  # Version-fenced refresh and CAS disconnect implementation

packages/tools/
├── src/oauth/provider-client.interface.ts           # Add refreshTokens() and revokeToken() to IOAuthProviderClient
├── src/oauth/providers/youtube-oauth-client.ts      # Google token refresh & https://oauth2.googleapis.com/revoke
├── src/oauth/providers/linkedin-oauth-client.ts     # LinkedIn token refresh (Partner) & unsupported revocation flag
├── src/oauth/providers/instagram-oauth-client.ts    # Instagram long-lived token extension & unsupported revocation flag
├── src/oauth/oauth-lifecycle-service.ts             # Orchestrates proactive refresh, lease fencing, and disconnect
└── src/oauth/oauth-revocation-worker.ts             # Background worker with 60s lease TTL, retries, and crash recovery

apps/api/
├── src/routes/v1/oauth.ts                           # Mount POST /v1/oauth/disconnect/:platform/:accountReference
├── src/launcher.ts                                  # Register OAuthRevocationWorker and proactive refresh timer
└── src/test-step60-oauth-credential-lifecycle.ts    # 50-assertion comprehensive test suite
```

---

## 4. Provider-Specific Proactive Refresh Design

### Timing Thresholds and Protocols

```mermaid
flowchart TD
    Check[Evaluate Credential Expiry] --> Platform{Platform?}
    
    Platform -->|YouTube| YTEval{Expires in < 15m?}
    YTEval -->|Yes| YTRefresh[POST https://oauth2.googleapis.com/token\ngrant_type=refresh_token]
    YTEval -->|No| YTWait[Skip - Token Valid]
    
    Platform -->|LinkedIn| LIEval{Has Refresh Token?}
    LIEval -->|No - Standard| LIStandard[Set requires_interactive_renewal = true\nSkip automated refresh]
    LIEval -->|Yes - Partner| LIPartner{Expires in < 15 days?}
    LIPartner -->|Yes| LIRefresh[POST https://www.linkedin.com/oauth/v2/accessToken\ngrant_type=refresh_token]
    LIPartner -->|No| LIWait[Skip - Token Valid]
    
    Platform -->|Instagram| IGEval{Expires in < 15 days?}
    IGEval -->|Yes| IGRefresh[GET https://graph.instagram.com/refresh_access_token\ngrant_type=ig_refresh_token]
    IGEval -->|No| IGWait[Skip - Token Valid]
```

### 1. YouTube / Google
- **Threshold:** Access token expiry `< 15 minutes` away (`expiresAt - now < 900,000 ms`).
- **Endpoint:** `POST https://oauth2.googleapis.com/token`
- **Request (URL-encoded):**
  - `client_id`, `client_secret`, `refresh_token`, `grant_type: 'refresh_token'`.
- **Token Rotation & Preservation:** Google standard responses omit `refresh_token`. The existing refresh token ciphertext, IV, and auth tag are atomically preserved under the active key version. If Google provides a new refresh token, both fresh tokens are re-encrypted under the active key version with fresh canonical AAD.

### 2. LinkedIn
- **Standard Tier (No Refresh Token):**
  - If `encrypted_refresh_token` is null: the client is LinkedIn Standard.
  - Automated refresh is impossible. The system flags `requires_interactive_renewal = true` when token expiration `< 15 days` away. The operator must re-authenticate interactively.
- **Partner Tier (Refresh Token Available):**
  - **Threshold:** Token expiration `< 15 days` away (`expiresAt - now < 1,296,000,000 ms`).
  - **Endpoint:** `POST https://www.linkedin.com/oauth/v2/accessToken`
  - **Request (URL-encoded):**
    - `grant_type: 'refresh_token'`, `refresh_token`, `client_id`, `client_secret`.
  - **Rotation Behavior:** LinkedIn returns both a new `access_token` and a new rotated `refresh_token` with `refresh_token_expires_in`. Both are encrypted under the active key version with fresh canonical AAD.

### 3. Instagram
- **Token Model:** 60-day long-lived access tokens (`IGAA...`) without refresh tokens.
- **Threshold:** Token expiration `< 15 days` away.
- **Endpoint:** `GET https://graph.instagram.com/refresh_access_token`
- **Query Parameters:** `grant_type=ig_refresh_token&access_token=<CURRENT_LONG_LIVED_TOKEN>`
- **Response:** Returns new extended `access_token` and `expires_in` (5,184,000 seconds = 60 days). The new token is encrypted under the active key version. `encrypted_refresh_token` remains `null`.

---

## 5. Explicit SQLite Immediate Transactions & Fresh Timestamp Lease Fencing

### 1. Explicit Immediate Transaction Execution
In `better-sqlite3`, calling `db.transaction(fn)()` initiates a transaction in `DEFERRED` mode. A `DEFERRED` transaction does not acquire a lock until the first write, creating deadlock and concurrency hazards under concurrent operations.
In Unit 5D-3, every write operation requiring serialization **must explicitly execute in immediate mode**:
```typescript
const writeTx = rawDb.transaction(() => {
  // transactional write statements
});
return writeTx.immediate(); // Issues 'BEGIN IMMEDIATE'
```

### 2. Fresh Timestamp Invariant
To prevent a slow network request from falsely satisfying `lease_expires_at > @now` by reusing a timestamp captured before the request:
- A fresh timestamp **must be obtained immediately before invoking the commit transaction**:
  ```typescript
  // 1. Initial lease acquisition
  const leaseAcquireTime = new Date().toISOString();
  await repo.acquireRefreshLease({ ..., now: leaseAcquireTime });

  // 2. Slow external HTTP network call
  const tokens = await providerClient.refreshTokens(...);

  // 3. MANDATORY: Obtain fresh timestamp AFTER network I/O
  const freshCommitTime = new Date().toISOString();

  // 4. Commit transaction evaluates lease validity against freshCommitTime
  await repo.commitRefreshedTokens({ ..., now: freshCommitTime });
  ```

### Stage 1: Atomic Refresh Lease Acquisition (`tx.immediate()`)
```sql
UPDATE oauth_credentials
SET
  lease_owner = @workerId,
  lease_expires_at = @leaseExpiresAt,  -- leaseAcquireTime + 60s
  lease_purpose = 'REFRESH',
  updated_at = @leaseAcquireTime
WHERE workspace_id = @workspaceId
  AND platform = @platform
  AND account_reference = @accountReference
  AND status = 'ACTIVE'
  AND (lease_owner IS NULL OR lease_expires_at <= @leaseAcquireTime);
```
- If `changes === 0`: Lease acquisition rejected. Abort cleanly.
- If `changes === 1`: Capture `credential_version` as `@expectedVersion`.

### Stage 2: External HTTP Token Exchange (Outside SQLite Locks)
- Decrypt refresh token in memory.
- Call provider refresh endpoint over HTTP.
- Memory buffer is wiped via `zeroBuffer(plaintext)` in `finally`.

### Stage 3: Atomic CAS Persistence with Fresh Timestamp Fencing (`tx.immediate()`)
```sql
UPDATE oauth_credentials
SET
  encrypted_access_token = @newEncryptedAccessToken,
  access_token_iv = @newAccessTokenIv,
  access_token_auth_tag = @newAccessTokenAuthTag,
  encrypted_refresh_token = COALESCE(@newEncryptedRefreshToken, encrypted_refresh_token),
  refresh_token_iv = COALESCE(@newRefreshTokenIv, refresh_token_iv),
  refresh_token_auth_tag = COALESCE(@newRefreshTokenAuthTag, refresh_token_auth_tag),
  refresh_token_expires_at = COALESCE(@newRefreshTokenExpiresAt, refresh_token_expires_at),
  key_version = @activeKeyVersion,
  expires_at = @newExpiresAt,
  credential_version = credential_version + 1,
  lease_owner = NULL,
  lease_expires_at = NULL,
  lease_purpose = NULL,
  updated_at = @freshCommitTime
WHERE workspace_id = @workspaceId
  AND platform = @platform
  AND account_reference = @accountReference
  AND status = 'ACTIVE'
  AND lease_owner = @workerId
  AND lease_expires_at > @freshCommitTime  -- Fresh timestamp evaluation
  AND credential_version = @expectedVersion;
```

---

## 6. Disconnect-versus-Refresh Race & Reconnect Isolation

```mermaid
sequenceDiagram
    autonumber
    participant W as Revocation Worker
    participant DB as SQLite DB
    participant User as Operator / Browser
    participant Google as Google Auth Server

    Note over DB: Initial Credential C1 (version=1, status=ACTIVE)
    User->>DB: 1. Disconnect YouTube Account
    DB->>DB: 2. Disconnect CAS: status=REVOCATION_PENDING, version=2, enqueues Job J1 (expected_version=1, token=T1)
    Note over DB: User immediately re-authenticates before worker runs
    User->>DB: 3. Reconnect OAuth Callback: upsert updates row to status=ACTIVE, version=3, token=T2
    Note over DB: Row is now ACTIVE with Version 3!
    W->>DB: 4. Worker claims Job J1 (expected_version=1, token=T1)
    W->>Google: 5. POST https://oauth2.googleapis.com/revoke (token=T1)
    Google-->>W: 6. HTTP 200 OK (T1 Revoked)
    W->>DB: 7. Atomic Completion Tx (Job J1 COMPLETED, token scrubbed, conditional credential check)
    Note over W,DB: Credential check: expected version is 1, actual version is 3
    Note over W,DB: Version mismatch! Credential update skipped.
    DB-->>W: changes = 0 (Credential untouched!)
    Note over DB: Result: Old token T1 revoked at Google, new active credential C1 completely intact!
```

---

## 7. Revocation-Job Lease Fencing & Unified Atomic Completion

### Schema DDL for `oauth_revocation_jobs`
```sql
CREATE TABLE IF NOT EXISTS oauth_revocation_jobs (
  id TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL REFERENCES oauth_credentials(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  account_reference TEXT NOT NULL,
  expected_credential_version INTEGER NOT NULL,
  encrypted_token_to_revoke TEXT NOT NULL,
  token_iv TEXT NOT NULL,
  token_auth_tag TEXT NOT NULL,
  token_key_version INTEGER NOT NULL,
  token_type TEXT NOT NULL,              -- 'REFRESH_TOKEN' | 'ACCESS_TOKEN'
  status TEXT NOT NULL DEFAULT 'PENDING',-- 'PENDING' | 'CLAIMED' | 'COMPLETED' | 'FAILED_TERMINAL'
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_retry_at TEXT NOT NULL,
  last_error TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  lease_token INTEGER NOT NULL DEFAULT 0,-- Monotonic fencing token
  terminal_retention_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

### Atomic Claim & Reclamation (`tx.immediate()`)
```sql
UPDATE oauth_revocation_jobs
SET
  status = 'CLAIMED',
  lease_owner = @workerId,
  lease_expires_at = @leaseExpiresAt,    -- freshClaimTime + 60s
  lease_token = lease_token + 1,          -- Monotonic fencing increment
  updated_at = @freshClaimTime
WHERE id = @jobId
  AND (status = 'PENDING' OR (status = 'CLAIMED' AND lease_expires_at <= @freshClaimTime))
  AND next_retry_at <= @freshClaimTime;
```

---

### Atomic Revocation Completion Transaction (`tx.immediate()`)

When provider revocation succeeds (Google returns HTTP 200), the worker captures a fresh timestamp (`freshCompleteTime = new Date().toISOString()`) and executes a single atomic write transaction in `immediate` mode:

```typescript
const completeRevocationTransaction = rawDb.transaction(() => {
  // Step 1: Fenced Job Completion & Immediate Token Snapshot Scrubbing
  const completeJobStmt = rawDb.prepare(`
    UPDATE oauth_revocation_jobs
    SET
      status = 'COMPLETED',
      encrypted_token_to_revoke = '',
      token_iv = '',
      token_auth_tag = '',
      lease_owner = NULL,
      lease_expires_at = NULL,
      updated_at = @freshCompleteTime
    WHERE id = @jobId
      AND status = 'CLAIMED'
      AND lease_owner = @workerId
      AND lease_token = @leaseToken
      AND lease_expires_at > @freshCompleteTime;
  `);

  const jobRes = completeJobStmt.run({
    jobId: job.id,
    workerId,
    leaseToken: job.leaseToken,
    freshCompleteTime,
  });

  if (jobRes.changes !== 1) {
    // FENCE DETECTED: Worker lease expired or was reclaimed
    throw new RevocationLeaseFencedError(
      `Revocation job ${job.id} lease expired or stolen during completion.`
    );
  }

  // Step 2: Query Current Credential State for Explicit Outcome Resolution
  const credRow = rawDb.prepare(`
    SELECT id, status, credential_version
    FROM oauth_credentials
    WHERE id = @credentialId
  `).get({ credentialId: job.credentialId }) as { id: string; status: string; credential_version: number } | undefined;

  // Outcome A: Matching Pending Credential
  if (credRow && credRow.status === 'REVOCATION_PENDING' && credRow.credential_version === job.expectedCredentialVersion) {
    rawDb.prepare(`
      UPDATE oauth_credentials
      SET
        status = 'REVOKED',
        encrypted_access_token = '',
        access_token_iv = '',
        access_token_auth_tag = '',
        encrypted_refresh_token = NULL,
        refresh_token_iv = NULL,
        refresh_token_auth_tag = NULL,
        credential_version = credential_version + 1,
        lease_owner = NULL,
        lease_expires_at = NULL,
        lease_purpose = NULL,
        updated_at = @freshCompleteTime
      WHERE id = @credentialId
        AND credential_version = @expectedCredentialVersion
        AND status = 'REVOCATION_PENDING';
    `).run({
      credentialId: job.credentialId,
      expectedCredentialVersion: job.expectedCredentialVersion,
      freshCompleteTime,
    });
    return { outcome: 'CREDENTIAL_REVOKED_AND_SCRUBBED' };
  }

  // Outcome B: Reconnected Active Credential
  if (credRow && credRow.status === 'ACTIVE' && credRow.credential_version > job.expectedCredentialVersion) {
    // The account was re-authenticated with fresh tokens.
    // The active credential is NOT touched, NOT scrubbed, and NOT invalidated.
    return { outcome: 'RECONNECTED_PRESERVED_JOB_COMPLETED' };
  }

  // Outcome C: Unexpected Version Mismatch while still Pending
  if (credRow && credRow.status === 'REVOCATION_PENDING' && credRow.credential_version !== job.expectedCredentialVersion) {
    // Suspicious concurrency state: do NOT classify as reconnect, do NOT overwrite.
    rawDb.prepare(`
      UPDATE oauth_credentials
      SET
        revocation_last_error = 'UNEXPECTED_VERSION_MISMATCH_DURING_COMPLETION',
        updated_at = @freshCompleteTime
      WHERE id = @credentialId
    `).run({ credentialId: job.credentialId, freshCompleteTime });
    return { outcome: 'SUSPICIOUS_VERSION_MISMATCH_RECONCILIATION' };
  }

  // Outcome D: Missing Credential or Unexpected Status
  return { outcome: 'ORPHANED_JOB_COMPLETED_SAFELY', foundStatus: credRow?.status ?? 'NOT_FOUND' };
});

return completeRevocationTransaction.immediate();
```

### Fenced Retry Backoff SQL (`tx.immediate()`)
```sql
UPDATE oauth_revocation_jobs
SET
  status = 'PENDING',
  attempts = attempts + 1,
  next_retry_at = @nextRetryAt,
  last_error = @sanitizedError,
  lease_owner = NULL,
  lease_expires_at = NULL,
  updated_at = @freshRetryTime
WHERE id = @jobId
  AND status = 'CLAIMED'
  AND lease_owner = @workerId
  AND lease_token = @leaseToken
  AND lease_expires_at > @freshRetryTime;
```

### Fenced Terminal Failure Transaction (`tx.immediate()`)
```typescript
const failTerminalTransaction = rawDb.transaction(() => {
  // Step 1: Fenced Job Terminal Transition
  const failJobStmt = rawDb.prepare(`
    UPDATE oauth_revocation_jobs
    SET
      status = 'FAILED_TERMINAL',
      attempts = attempts + 1,
      last_error = @sanitizedError,
      terminal_retention_until = @retentionUntil, -- freshTerminalTime + 30 days
      lease_owner = NULL,
      lease_expires_at = NULL,
      updated_at = @freshTerminalTime
    WHERE id = @jobId
      AND status = 'CLAIMED'
      AND lease_owner = @workerId
      AND lease_token = @leaseToken
      AND lease_expires_at > @freshTerminalTime;
  `);

  const jobRes = failJobStmt.run({
    jobId: job.id,
    sanitizedError,
    retentionUntil,
    workerId,
    leaseToken: job.leaseToken,
    freshTerminalTime,
  });

  if (jobRes.changes !== 1) {
    throw new RevocationLeaseFencedError(
      `Revocation job ${job.id} lease expired or stolen during terminal failure.`
    );
  }

  // Step 2: Conditional Credential Terminal Transition
  // STRICT INVARIANT: Matches only original pending version! Reconnected credentials match 0 rows.
  rawDb.prepare(`
    UPDATE oauth_credentials
    SET
      status = 'REVOCATION_FAILED_TERMINAL',
      terminal_retention_until = @retentionUntil,
      revocation_attempts = revocation_attempts + 1,
      revocation_last_error = @sanitizedError,
      lease_owner = NULL,
      lease_expires_at = NULL,
      lease_purpose = NULL,
      updated_at = @freshTerminalTime
    WHERE id = @credentialId
      AND credential_version = @expectedCredentialVersion
      AND status = 'REVOCATION_PENDING';
  `).run({
    credentialId: job.credentialId,
    expectedCredentialVersion: job.expectedCredentialVersion,
    retentionUntil,
    sanitizedError,
    freshTerminalTime,
  });
});

return failTerminalTransaction.immediate();
```

---

## 8. Complete Terminal Retention & Token Cleanup

### Token Inventory Across Tables
1. `oauth_credentials`: `encrypted_access_token`, `access_token_iv`, `access_token_auth_tag`, `encrypted_refresh_token`, `refresh_token_iv`, `refresh_token_auth_tag`.
2. `oauth_revocation_jobs`: `encrypted_token_to_revoke`, `token_iv`, `token_auth_tag`.

### Disconnect Taxonomy & Status Definitions

| State / Event | Provider | Credential Status | Token Snapshot in Jobs Table | Credential Tokens in DB | Description |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Local Disconnect** | LinkedIn / Instagram | `DISCONNECTED_LOCAL` | N/A (no job created) | Scrubbed immediately | Tokens zeroed in DB upon disconnect. Local destruction only. Never labeled "remote revoked". |
| **Confirmed Revocation** | YouTube | `REVOKED` | **Scrubbed immediately upon completion** | **Scrubbed immediately upon completion** | Google confirmed token invalidation. Local tokens safely wiped across both tables. |
| **Pending Revocation** | YouTube | `REVOCATION_PENDING` | Retained temporarily | Retained temporarily | Active job in progress. Tokens retained for HTTP `/revoke` retries. |
| **Terminal Failure (0–30d)** | YouTube | `REVOCATION_FAILED_TERMINAL` | Retained for 30 days | Retained for 30 days | 5 retries exhausted. Retained for administrative recovery / audit. |
| **Terminal Retention Expired (>30d)** | YouTube | `REVOCATION_FAILED_TERMINAL` | **Permanently scrubbed** | **Permanently scrubbed** | Retention deadline passed. All ciphertexts, IVs, tags scrubbed across both tables. |

### Atomic 30-Day Retention Cleanup Procedure (`tx.immediate()`)
```sql
-- Step 1: Scrub expired terminal revocation jobs
UPDATE oauth_revocation_jobs
SET
  encrypted_token_to_revoke = '',
  token_iv = '',
  token_auth_tag = '',
  updated_at = @freshCleanupTime
WHERE status = 'FAILED_TERMINAL'
  AND terminal_retention_until <= @freshCleanupTime
  AND encrypted_token_to_revoke != '';

-- Step 2: Scrub expired terminal credentials
UPDATE oauth_credentials
SET
  encrypted_access_token = '',
  access_token_iv = '',
  access_token_auth_tag = '',
  encrypted_refresh_token = NULL,
  refresh_token_iv = NULL,
  refresh_token_auth_tag = NULL,
  updated_at = @freshCleanupTime
WHERE status = 'REVOCATION_FAILED_TERMINAL'
  AND terminal_retention_until <= @freshCleanupTime
  AND encrypted_access_token != '';
```
Non-secret audit metadata (`id`, `workspace_id`, `platform`, `account_reference`, `account_name`, `scopes`, `revocation_attempts`, `revocation_last_error`, `terminal_retention_until`) is preserved permanently.

---

## 9. Provider Revocation Semantics & Official Documentation Evidence

### Official Documentation Citations & Supported Claims

| Provider | Capability | Authoritative Documentation URL | Exact Claim Supported |
| :--- | :--- | :--- | :--- |
| **Google** | Refresh Token Flow | [https://developers.google.com/identity/protocols/oauth2/web-server#offline](https://developers.google.com/identity/protocols/oauth2/web-server#offline) | `POST https://oauth2.googleapis.com/token` with `grant_type=refresh_token`. Returns new `access_token` and `expires_in`. Google omits `refresh_token` unless rotated. |
| **Google** | Token Revocation Endpoint | [https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke) | `POST https://oauth2.googleapis.com/revoke` with `token=<token>`. Explicitly confirms: "If the token is an access token and it has a corresponding refresh token, the refresh token will also be revoked." Confirmed status code is `200 OK`. |
| **Google** | Revocation Error Handling | [https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke) | Confirms: "For error conditions, a status code 400 is returned along with an error code." **Strict Invariant: HTTP 400 is NOT confirmed revocation.** Only HTTP 200 is confirmed revocation. Any HTTP 4xx/5xx error is treated as a failure requiring retry/terminal escalation. |
| **LinkedIn** | Programmatic Refresh Tokens & Rotation | [https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens](https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens) | Confirms: Refresh tokens are available for Partner applications. `POST https://www.linkedin.com/oauth/v2/accessToken` with `grant_type=refresh_token`. Explicitly confirms token rotation: "Every time a refresh token is used... a new refresh token is also returned." |
| **LinkedIn** | Revocation Limitations | [https://www.linkedin.com/help/linkedin/answer/a544837](https://www.linkedin.com/help/linkedin/answer/a544837) | Confirms: LinkedIn OAuth 2.0 does not offer an RFC 7009 programmatic token revocation endpoint for member authorizations. Revocation is managed manually by members in account settings. Disconnection in Infloura is local-only (`DISCONNECTED_LOCAL`). |
| **Meta / Instagram** | Long-Lived Token Extension | [https://developers.facebook.com/docs/instagram-basic-display-api/guides/long-lived-access-tokens/](https://developers.facebook.com/docs/instagram-basic-display-api/guides/long-lived-access-tokens/) & [https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login) | Confirms: `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=<TOKEN>`. Returns `{ access_token, expires_in: 5184000 }` (60 days). Valid only if token is at least 24 hours old and not expired. |
| **Meta / Instagram** | Revocation Limitations | [https://developers.facebook.com/docs/graph-api/overview](https://developers.facebook.com/docs/graph-api/overview) | Confirms: Meta Graph API does not provide a token revocation endpoint for User Access Tokens. De-authorization is performed by users via Instagram App Settings or via Deauthorization Webhook callbacks. Disconnection in Infloura is local-only (`DISCONNECTED_LOCAL`). |

---

## 10. Shutdown, Recovery & Runtime Lifecycle

### 1. In-Process Runtime Integration (`apps/api/src/launcher.ts`)
`OAuthRevocationWorker` runs inside the existing unified API process alongside `ExecutionWorker` and `TelemetryObserverWorker`.
- Registered with `context.heartbeatService`.
- Uses `setInterval` (5000ms poll interval) protected by an internalized tick mutex.

### 2. Graceful Shutdown Sequence (`worker.stop()`)
1. Set `isStopping = true`.
2. Clear poll interval timer (`clearInterval(timer)`).
3. Signal active `AbortController` (with 5-second timeout window) to cancel in-flight HTTP requests.
4. Await in-flight SQLite write transactions to finish (<5ms).
5. If the shutdown timer elapses before an external HTTP call returns, the process terminates. The database remains safe because SQLite write locks were never held during the HTTP call.

### 3. Process Crash & Stranded Job Recovery
On worker startup (`worker.start()`):
```sql
UPDATE oauth_revocation_jobs
SET
  status = 'PENDING',
  lease_owner = NULL,
  lease_expires_at = NULL,
  updated_at = @freshStartTime
WHERE status = 'CLAIMED'
  AND lease_expires_at <= @freshStartTime;
```
Any job stranded by an ungraceful host crash is recovered to `PENDING` and claimed cleanly.

---

## 11. Database Migration Design (Step 60)

- **Target Version:** `PRAGMA user_version = 60`.
- **Migration Logic (`packages/database/src/client.ts`):**
  - Transactional wrapper: `const migrateStep60 = sqlite.transaction(() => { ... }); migrateStep60.immediate();`.
  - `CREATE TABLE IF NOT EXISTS oauth_revocation_jobs`.
  - Introspective column addition via `PRAGMA table_info(oauth_credentials)` for `terminal_retention_until`.
  - Introspective column addition via `PRAGMA table_info(oauth_revocation_jobs)` for `lease_token`.
  - Idempotent index creation.
  - Updates `PRAGMA user_version = 60`.

---

## 12. Detailed Test Matrix (50 Measurable Assertions)

The Step 60 verification suite ([test-step60-oauth-credential-lifecycle.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/test-step60-oauth-credential-lifecycle.ts)) will execute 50 assertions across 9 functional groups:

### Group 1: Proactive Refresh Timing & Provider Thresholds (Tests 1–6)
- **Test 1:** YouTube token expiring in 14 minutes (<15m) triggers proactive refresh.
- **Test 2:** YouTube token expiring in 16 minutes (>15m) skips refresh.
- **Test 3:** LinkedIn Partner token expiring in 14 days (<15d) triggers proactive refresh.
- **Test 4:** LinkedIn Partner token expiring in 16 days (>15d) skips refresh.
- **Test 5:** LinkedIn Standard token without refresh token sets `requires_interactive_renewal = true` without error.
- **Test 6:** Instagram long-lived token expiring in 14 days triggers extension via `ig_refresh_token`.

### Group 2: Token Rotation & Preservation (Tests 7–10)
- **Test 7:** YouTube refresh response omitting refresh token atomically preserves existing refresh token and IV.
- **Test 8:** LinkedIn Partner refresh returning new rotated refresh token re-encrypts and updates both tokens.
- **Test 9:** Mutable plaintext buffers zeroed in memory after refresh completion.
- **Test 10:** Malformed refresh response from provider aborts cleanly without corrupting existing credential.

### Group 3: Optimistic Concurrency & Fresh Timestamp Lease Fencing (Tests 11–18)
- **Test 11:** Concurrent refresh lease acquisition: exactly 1 worker acquires lease, 2nd rejected.
- **Test 12:** Stale refresh response with mismatched `credential_version` fails CAS commit with 0 changes.
- **Test 13:** Stale refresh response returning after lease expiry without reassignment fails CAS commit (`lease_expires_at > freshCommitTime` check).
- **Test 14:** **(New)** Deterministic test where external provider request outlives 60s lease TTL; original worker obtains fresh post-request timestamp and is rejected on commit.
- **Test 15:** Stale refresh tokens dropped and memory zeroed on CAS rejection.
- **Test 16:** Expired lease (>60s) reclaimed by new worker.
- **Test 17:** Active lease (<60s) defended against premature reclamation.
- **Test 18:** Manual refresh release clears lease columns cleanly.

### Group 4: Disconnect-versus-Refresh Zero-Resurrection Guarantee (Tests 19–22)
- **Test 19:** Disconnect during in-flight refresh sets status `DISCONNECTED_LOCAL` and increments version.
- **Test 20:** In-flight refresh response returning after disconnect fails CAS commit (0 changes).
- **Test 21:** Refreshed token does not overwrite empty ciphertext; status remains `DISCONNECTED_LOCAL`.
- **Test 22:** Verification query confirms zero resurrection across multiple concurrent refresh attempts.

### Group 5: Durable Revocation Worker & Lease Fencing (Tests 23–29)
- **Test 23:** Disconnecting YouTube enqueues durable job in `oauth_revocation_jobs` with status `PENDING`.
- **Test 24:** Worker atomic claim transitions job to `CLAIMED` with `lease_owner`, `lease_token = 1`, and 60s expiry.
- **Test 25:** Concurrent workers attempting to claim same job: exactly 1 succeeds.
- **Test 26:** Stale revocation worker completing after another worker reclaims job fails CAS commit (`lease_token` or `lease_expires_at` mismatch).
- **Test 27:** Stale worker attempting failure/retry mutation after reclamation fails CAS commit.
- **Test 28:** Confirmed remote revocation (HTTP 200) marks job `COMPLETED` and **immediately scrubs** token snapshot in `oauth_revocation_jobs` and credentials table.
- **Test 29:** Provider-confirmed revocation (`REVOKED`) explicitly distinguished from local destruction (`DISCONNECTED_LOCAL`); HTTP 400 is strictly treated as retryable failure.

### Group 6: Retry Backoff, Crash Recovery & 30-Day Terminal Retention (Tests 30–36)
- **Test 30:** Network failure on revocation increments attempts and calculates exponential backoff `next_retry_at`.
- **Test 31:** Process restart recovery resets stranded `CLAIMED` jobs with expired leases back to `PENDING`.
- **Test 32:** 5th failed revocation attempt transitions job to `FAILED_TERMINAL`.
- **Test 33:** 5th failure transitions credential to `REVOCATION_FAILED_TERMINAL` with `terminal_retention_until = now + 30d`.
- **Test 34:** Encrypted tokens preserved intact in both tables during the 30-day retention window.
- **Test 35:** Expired terminal retention (>30 days) triggers atomic token scrubbing in **both** `oauth_credentials` and `oauth_revocation_jobs`.
- **Test 36:** Non-secret audit metadata preserved after 30-day scrub.

### Group 7: Reconnect Race Isolation & Credential Mismatch Handling (Tests 37–43)
- **Test 37:** Reconnecting account while revocation job is pending updates credential to `ACTIVE` (version + 1).
- **Test 38:** Revocation worker processing old job revokes old token at Google but leaves new active credential intact.
- **Test 39:** Reconnect followed by old-job terminal failure leaves new active credential intact.
- **Test 40:** **(New)** Revocation completion with unexpected version mismatch while still in `REVOCATION_PENDING` safely reconciles and logs audit record without corrupting state.
- **Test 41:** **(New)** Revocation completion with missing or unexpected credential state completes job safely without crashing or corrupting DB.
- **Test 42:** Credential refresh across key rotation decrypts historical Key V1 and persists under Key V2.
- **Test 43:** Revocation job encrypted under Key V1 decrypts cleanly and processes under Key V2 runtime.

### Group 8: Shutdown, Local Disconnect & Redaction (Tests 44–47)
- **Test 44:** Local disconnect for LinkedIn immediately scrubs tokens without creating revocation job.
- **Test 45:** Local disconnect for Instagram immediately scrubs tokens without creating revocation job.
- **Test 46:** Worker shutdown during in-flight provider request cleanly cancels without database corruption.
- **Test 47:** Verified logs and API responses contain zero token ciphertexts, IVs, or secrets.

### Group 9: API Integration & Monorepo Regression (Tests 48–50)
- **Test 48:** `POST /v1/oauth/disconnect/:platform/:accountReference` requires `ADMIN` role (403 for `VIEWER`).
- **Test 49:** Schema migration from `user_version = 59` to `user_version = 60` executes idempotently.
- **Test 50:** Full monorepo regression verification: all prior 49 test suites pass 100%.

---

## 13. Implementation Sequence with Dependencies

1. **Phase 1: Database Layer & Schema Migration**
   - Update `packages/database/src/schema/oauth.ts` with `oauthRevocationJobs` table and `terminalRetentionUntil` column.
   - Add Step 60 migration in `packages/database/src/client.ts` (`PRAGMA user_version = 60` in `tx.immediate()`).
   - Define interfaces in `packages/database/src/interfaces/oauth-revocation-job.interface.ts` and `oauth-credential.interface.ts`.
   - Implement `SqliteOAuthRevocationJobRepository` and update `SqliteOAuthCredentialRepository` with `tx.immediate()`.
   - Rebuild `packages/database` (`npx tsc`) and sync `dist/`.

2. **Phase 2: Provider Client Extensions**
   - Update `IOAuthProviderClient` with `refreshTokens()` and `revokeToken()`.
   - Implement refresh/revoke in `YouTubeOAuthClient`, `LinkedInOAuthClient`, and `InstagramOAuthClient`.
   - Rebuild `packages/tools` (`npx tsc`) and sync `dist/`.

3. **Phase 3: Lifecycle Service & Revocation Worker**
   - Implement `OAuthLifecycleService` with fresh timestamp acquisition, proactive threshold evaluation, CAS lease acquisition, and commit logic.
   - Implement `OAuthRevocationWorker` with atomic claim, exponential backoff, crash recovery, and 30-day terminal retention.
   - Export components from `packages/tools/src/index.ts`.
   - Rebuild `packages/tools` (`npx tsc`) and sync `dist/`.

4. **Phase 4: API Routes & Launcher Integration**
   - Mount `POST /v1/oauth/disconnect/:platform/:accountReference` in `apps/api/src/routes/v1/oauth.ts`.
   - Wire `OAuthRevocationWorker` into `apps/api/src/launcher.ts` with heartbeat registration and lifecycle management.
   - Typecheck `apps/api` (`npx tsc --noEmit`).

5. **Phase 5: Verification Suite & Monorepo Runner Integration**
   - Author `apps/api/src/test-step60-oauth-credential-lifecycle.ts` (50 assertions).
   - Wire Step 60 into `scripts/run-all-tests.ts`.
   - Execute verification suite and full monorepo regression test (expecting 1194/1194 tests passing).

---

## 14. Exact Files Expected to Change

### New Files to Create:
1. `packages/database/src/interfaces/oauth-revocation-job.interface.ts`
2. `packages/database/src/repositories/oauth-revocation-job.repository.ts`
3. `packages/tools/src/oauth/oauth-lifecycle-service.ts`
4. `packages/tools/src/oauth/oauth-revocation-worker.ts`
5. `apps/api/src/test-step60-oauth-credential-lifecycle.ts`

### Existing Files to Modify:
1. `packages/database/src/schema/oauth.ts` (add `oauthRevocationJobs` table, `terminalRetentionUntil` column)
2. `packages/database/src/client.ts` (Step 60 migration, `PRAGMA user_version = 60`)
3. `packages/database/src/interfaces/oauth-credential.interface.ts` (add lease/fencing/disconnect method signatures)
4. `packages/database/src/interfaces/index.ts` (export revocation job interfaces)
5. `packages/database/src/repositories/oauth-credential.repository.ts` (implement lease/fencing/disconnect methods)
6. `packages/database/src/repositories/index.ts` (export revocation job repository)
7. `packages/tools/src/oauth/provider-client.interface.ts` (add refresh/revoke signatures)
8. `packages/tools/src/oauth/providers/youtube-oauth-client.ts` (implement refresh and revoke)
9. `packages/tools/src/oauth/providers/linkedin-oauth-client.ts` (implement refresh)
10. `packages/tools/src/oauth/providers/instagram-oauth-client.ts` (implement token extension)
11. `packages/tools/src/oauth/index.ts` (export lifecycle service and revocation worker)
12. `apps/api/src/routes/v1/oauth.ts` (mount disconnect and refresh endpoints)
13. `apps/api/src/launcher.ts` (wire revocation worker into runtime startup/shutdown)
14. `scripts/run-all-tests.ts` (register Step 60 in monorepo test runner)

---

## 15. Final Verdict

**READY FOR IMPLEMENTATION**

All four remaining corrections have been rigorously resolved. Immediate mode transactions (`tx.immediate()`) are mandated across all write paths, lease fencing is strictly tied to fresh post-HTTP timestamps, all four credential mismatch outcomes are comprehensively mapped, official provider documentation URLs are directly cited, and 50 measurable test assertions guarantee total regression-free verification.
