# INFLOURA — Step 5D Phase 4 Targeted Adversarial Plan Audit Report (#001)

- **Task ID:** `INFLOURA-STEP5D-PHASE4-PLAN-AUDIT-001`
- **Audit Mode:** Strict Read-Only Targeted Adversarial Plan Audit
- **Target Plan:** `docs/architecture/step-5d-phase4-implementation-plan.md` (Revision `1.0`)
- **Verified Target Metrics:** `457` lines, `61,208` bytes, `SHA-256: DD3025179DEDFC533EC57CB6F3597EF383F633700B4E455559C93D227BD97878`
- **Audit Date:** `2026-11-26T19:27+05:30`

---

## 1. Executive Audit Verdict

```text
====================================================================================================
VERDICT:                       FAIL (REVISIONS REQUIRED BEFORE IMPLEMENTATION)
BLOCKING FINDINGS:             6 (P4-PLAN-01 through P4-PLAN-06)
NON-BLOCKING CONCERNS:         3 (P4-PLAN-07 through P4-PLAN-09)
PHASE 4 IMPLEMENTATION:        NOT AUTHORIZED UNTIL REVISED PLAN PASSES RE-AUDIT
====================================================================================================
```

Revision `1.0` of the Step 5D Phase 4 implementation plan establishes strong database fencing foundations overall, **but fails targeted adversarial verification on six blocking defects**:
1. It retains the **owner-rejected** `{ forceLocalFinalize: true }` bypass (`D-02`).
2. It unsafely resets post-dispatch OAuth refresh timeouts/transport drops back to `'ACTIVE'` instead of failing closed against Refresh Token Rotation (RTR) ambiguity (`Area C`).
3. Its `markRefreshDesyncQuarantine` predicate (`WHERE status IN ('ACTIVE', 'REFRESHING')`) allows a slow stale worker to **quarantine a successor's newly committed `'ACTIVE'` credential** (`Area B`).
4. Its migration plan assumes modifying `migrateSocialIntegrations` without specifying dedicated transactional `.immediate()` upgrade orchestration, legacy row backfills, and test/fallback guarantees (`Area A` / `D-01`).
5. It omits `ApiKeyAuthenticator` scope gaps (`OPERATOR_SCOPES` / `READONLY_SCOPES` lack `'social:read'` & `'social:write'`) and fails to isolate operator-only worker recovery/audit capabilities from ordinary callers (`Area E`).
6. Its `scheduleRevocationRetryOrExhaust` specification lacks lease-fencing predicates and needs explicit non-remote revocation wording checks (`Area D`).

---

## 2. Verified Repository Baseline and Target Plan Hashes

- **Git Branch & HEAD:** `main` at `9d2a7c046f4663e25fea8f40c040b3f0656eb964`
- **Pre-Audit Porcelain State:** `0` staged, `84` modified tracked files, `89` untracked files (`173` total entries — matching baseline + `docs/architecture/step-5d-phase4-implementation-plan.md`).
- **Preserved `docs/evaluations/step25-live-e2e-report.md`:** `SHA-256: 60A8D6418FF0E48F7442439BE03148376784DFE91AF8758BA36747272E886A4A` (preserved byte-for-byte; full root suite intentionally not executed).
- **Target Plan Verified:** `docs/architecture/step-5d-phase4-implementation-plan.md`, Revision `1.0`, `457` lines, `61,208` bytes, `SHA-256: DD3025179DEDFC533EC57CB6F3597EF383F633700B4E455559C93D227BD97878`.

---

## 3. Phase 3 Prerequisite Verification

- **Artifact Located & Inspected:** `docs/evaluations/step5d-phase3-remediation-audit-002-report.md` (`131` lines, `SHA-256: 2C22FA277D5529CC45953727CE2F13BBAE62C5198B4434BD3A198155A91357D2`).
- **Audit #002 Verdict & Evidence:** `PASS WITH NON-BLOCKING CONCERNS`. All 4 prior Phase 3 blocking defects (`P3-IMP-01`–`P3-IMP-04`) are independently verified resolved with read-only `tsc --noEmit`, `29/29` (`228` assertions) Suite 82 tests, `168/168` targeted regression tests (`Suites 36-Auth, 36-Launcher, 68A, 69, 77–82`), and adversarial runtime probes. *(Full root `scripts/run-all-tests.ts` was withheld in Audit #002 strictly to avoid Suite 21 mutating `step25-live-e2e-report.md`.)*
- **Closure Status:** `step5d-phase3-remediation-audit-002-report.md#L18` recommended Phase 3 for owner sign-off/closure (`READY FOR OWNER SIGN-OFF / CLOSURE`), and the project owner explicitly recorded acceptance in `INFLOURA-STEP5D-PHASE4-PLAN-001` Section 1 (`Phase 3 has been accepted as CLOSED — PASS WITH NON-BLOCKING CONCERNS`). **Prerequisite Status: VERIFIED CLOSED.**

---

## 4. Consolidated Findings (Grouped by Severity)

### 4.1 BLOCKING Findings (`P4-PLAN-01` – `P4-PLAN-06`)

#### `P4-PLAN-01` (`BLOCKING` — Owner Decision `D-02` Violation): Plan Retains Rejected `{ forceLocalFinalize: true }` Lockout Bypass
- **Plan References:** Section 8 item 2 (`#L324`), Section 10 Modified #1 (`#L360` `DisconnectSocialAccountBodySchema`), Section 11.1 `TC-14` (`#L396`), Section 14.3 `D-02` (`#L443`).
- **Affected Files / Symbols:** Proposed `apps/api/src/routes/v1/social.ts` (`POST /v1/social/accounts/:accountId/disconnect`), `packages/schemas/src/social.ts` (`DisconnectSocialAccountBodySchema`).
- **Concrete Failure Scenario:** Revision `1.0` specifies an API option `{ forceLocalFinalize: true }` allowing local transition from exhausted `PENDING_REVOCATION` to `REVOKED`, clearing the reconnect lockout without provider `/revoke` confirmation. If implemented, an operator or caller could clear `PENDING_REVOCATION` while a live Google grant revocation is still pending or failed remotely, creating the exact `Finding B` remote grant collision and violating fixed owner decision `D-02` (*"Do not implement `{ forceLocalFinalize: true }` in Phase 4... Do not introduce a user-accessible bypass"*).
- **Why Current Plan Is Insufficient:** It designs and schedules implementation/tests (`TC-14`) for an explicitly rejected feature.
- **Smallest Required Correction:** Remove `{ forceLocalFinalize: true }` from Sections 8, 10, 11.1 (`TC-14`), and 14.3. Keep `PENDING_REVOCATION` reconnect lockout strictly enforced (`HTTP 409`) until remote revocation completes (`200` / `400 invalid_token` / LinkedIn `PROVIDER_REVOCATION_UNSUPPORTED`). Clarify that any future operator recovery override requires a separate owner-approved specification, while optional retry re-arming (`{ retry: true }`) ONLY resets retry counters (`revocation_attempts = 0`, `revocation_next_attempt_at = nowIso`) to re-attempt remote `/revoke`.

---

#### `P4-PLAN-02` (`BLOCKING` — Audit Area C): Post-Dispatch Timeout / Transport / Parse Failures Treated as Safe Pre-Rotation Retry (`ACTIVE` Reset)
- **Plan References:** Section 4.2 (`#L125`), Section 5.1 #5 (`#L223-L226`), Section 6 #2 (`#L294`), Section 11.1 `TC-07` (`#L389`).
- **Affected Files / Symbols:** `executeOAuthHttpRequest` & `executeTokenEndpointPost` (`packages/tools/src/social/oauth/platform-client.interface.ts#L198-L238, L370-L415`); `OAuthProviderTimeoutError`, `OAuthProviderUnavailableError`, `OAuthResponseValidationError` (`packages/tools/src/social/oauth/errors.ts#L282-L389`).
- **Concrete Failure Scenario:**
  1. Refresh worker acquires lease `L1` and dispatches `POST https://oauth2.googleapis.com/token` (or LinkedIn `/accessToken`).
  2. Provider processes the refresh token under RTR (rotating `R1 -> R2` and invalidating `R1`), then the TCP socket hangs past `10_000ms` (`OAuthProviderTimeoutError`), drops mid-stream (`OAUTH_PROVIDER_NETWORK_ERROR`), returns upstream proxy `502`/`504`, or returns `HTTP 200` with truncated/malformed JSON (`OAuthResponseValidationError`).
  3. Under Plan Section 5.1 #5 (`#L225`), ALL `OAuthProviderTimeoutError` and `OAuthProviderUnavailableError` errors unconditionally release the lease back to `status = 'ACTIVE'` with the old `R1` still stored.
  4. On the next poll tick, the worker re-reads `'ACTIVE'` `R1` and re-sends an **already-consumed RTR token**, risking provider token-family revocation and silent persistent failure (`HTTP 400 invalid_grant`). Similarly, `OAuthResponseValidationError` on HTTP 200 has no explicit handling in Section 5.1 #5 at all!
- **Why Current Plan Is Insufficient:** It conflates pre-dispatch / confirmed-rejection failures with ambiguous post-dispatch outcomes where provider rotation may already have happened.
- **Smallest Required Correction:** Update Section 4.2, Section 5.1 #5, Section 6 #2/#7, Section 8, and `TC-07` to classify refresh errors strictly into the four Audit Area C buckets:
  1. **Pre-dispatch abort/validation failure** (`executeOAuthHttpRequest` `#L173-L179` aborted prior to `fetchImpl`, `OAuthClientValidationError`, `OAuthClientConfigurationError`): safe to release lease to `status = 'ACTIVE'` (`version++`).
  2. **Confirmed provider rejection without rotation:**
     - `HTTP 429` (`OAuthProviderRateLimitError`): confirmed not processed -> safe to release lease to `'ACTIVE'` (`version++`) with retry backoff (`Retry-After`).
     - `HTTP 400 invalid_grant` (`OAuthTokenGrantInvalidError`): transition to `'EXPIRED'` (`requiresReauth: true`).
     - `HTTP 401/403` client auth failure (`OAuthProviderAuthError`): client credentials invalid/rejected -> transition to `'REFRESH_DESYNC_QUARANTINE'` or halt retries cleanly (`quarantine_reason` set), NOT endless `'ACTIVE'` spin.
     - `HTTP 503 Service Unavailable`: confirmed pre-execution rejection vs upstream gateway uncertainty — allow bounded retry ONLY if policy treats explicit `503` as non-rotated, OR fail closed if ambiguous.
  3. **Ambiguous post-dispatch failure** (`OAuthProviderTimeoutError`, `OAUTH_PROVIDER_NETWORK_ERROR`, `HTTP 502`/`504`, or HTTP `200` `OAuthResponseValidationError`): **provider may have rotated the refresh token**. Do NOT silently reset to `'ACTIVE'` and retry `R1`; fail closed immediately to **`REFRESH_DESYNC_QUARANTINE`** (fenced by `WHERE id AND workspace_id AND status = 'REFRESHING' AND lease_token AND lease_epoch AND version`, setting sanitized `quarantine_reason`, requiring operator re-auth).
  4. **Confirmed provider rotation + local CAS failure (`changes === 0`):** handled under `P4-PLAN-03` below.

---

#### `P4-PLAN-03` (`BLOCKING` — Audit Area B): `markRefreshDesyncQuarantine` Lacks Fencing Predicates and Can Quarantine a Successor's Newly Committed `'ACTIVE'` Credential
- **Plan References:** Section 5.1 #4 (`#L207-L221`) and Section 6 #3 (`#L295`).
- **Affected Files / Symbols:** Proposed `CredentialVaultRepository.markRefreshDesyncQuarantine` and `CredentialRefreshLeaseManager.handleRefreshDesync`.
- **Concrete Failure Scenario:**
  1. Worker A acquires `L1` (`epoch = 1`, `version = 2`), enters a 65s pause/slow network call, and receives rotated tokens from Google.
  2. At `T+61s` (`L1` expired), Worker B legitimately acquires `L2` (`epoch = 2`, `version = 3`), refreshes cleanly, and commits via `commitRefreshedTokens` -> row is now `status = 'ACTIVE'`, `version = 4`, `lease_epoch = 2`, `lease_token = NULL`, holding valid new tokens `(A2, R2)`.
  3. At `T+65s`, stale Worker A calls `commitRefreshedTokens(L1, epoch = 1, version = 2)` -> SQLite returns `changes = 0`.
  4. Worker A then executes Plan Section 5.1 #4 (`#L209-L220`):
     `UPDATE oauth_credentials SET status = 'REFRESH_DESYNC_QUARANTINE', ... WHERE id = :credentialId AND workspace_id = :workspaceId AND status IN ('ACTIVE', 'REFRESHING')`!
  5. Because Worker B already committed (`status = 'ACTIVE'`) and `markRefreshDesyncQuarantine` has **no `version`, no `lease_token`, and no `lease_epoch` guard**, stale Worker A **quarantines and invalidates Worker B's valid committed credential** — directly violating Audit Area B: *"A stale worker must never quarantine, overwrite or invalidate a successor's successfully committed credential."* (Worse, Section 6 #3 `#L295` explicitly endorsed `status IN ('ACTIVE', 'REFRESHING')` even while Worker B holds `L2` or already committed!)
- **Why Current Plan Is Insufficient:** Including `'ACTIVE'` without lease/epoch/version fencing in `markRefreshDesyncQuarantine` breaks mutual exclusion after lease takeover.
- **Smallest Required Correction:**
  - Constrain `markRefreshDesyncQuarantine` strictly to rows **still carrying the caller's own expired/held lease**:
    ```sql
    UPDATE oauth_credentials
    SET status = 'REFRESH_DESYNC_QUARANTINE',
        lease_token = NULL,
        lease_expires_at = NULL,
        quarantined_at = :nowIso,
        quarantine_reason = :sanitizedReason,
        version = version + 1,
        updated_at = :nowIso
    WHERE id = :credentialId
      AND workspace_id = :workspaceId
      AND status = 'REFRESHING'
      AND lease_token = :heldLeaseToken
      AND lease_epoch = :expectedLeaseEpoch
      AND version = :expectedVersion;
    ```
  - Note exact race semantics:
    - If `L1` merely expired in place (`lease_epoch === expectedLeaseEpoch`, no successor took over yet), `markRefreshDesyncQuarantine` succeeds (`changes = 1`), safely quarantining the credential before any later worker re-uses an old refresh token!
    - If a successor Worker B already acquired `L2` (`lease_epoch > expectedLeaseEpoch` or committed `'ACTIVE'` with `version >= expectedVersion + 2`), `markRefreshDesyncQuarantine` returns `changes = 0` — stale Worker A logs `REFRESH_STALE_WORKER_FENCED`, zeroes its buffer, and exits cleanly without touching Worker B's lease or committed `'ACTIVE'` credential. (If Google RTR actually invalidated Worker B's token during B's attempt, B itself handles `OAUTH_INVALID_GRANT` -> `'EXPIRED'` deterministically.)
  - Update Section 5.1 #3/#4, Section 6 #3/#4, and `TC-05`/`TC-06` accordingly.

---

#### `P4-PLAN-04` (`BLOCKING` — Audit Area A & Owner Decision `D-01`): Incomplete Migration Strategy & Unaddressed Caller Paths
- **Plan References:** Section 2.1 (`#L58`), Section 10 Modified #3 (`#L362`), Section 12 (`#L408-L419`), Section 14.3 `D-01` (`#L442`).
- **Affected Files / Symbols:** `packages/database/src/client.ts#L276-L286, L1004-L1009`; `packages/database/src/migrations/step5d-social-migration.ts#L7-L109`; `packages/database/src/test-step5d-phase1-migration.ts#L34-L80`; `apps/api/src/routes/v1/social.ts#L134-L138, L770-L826`.
- **Concrete Issues Identified in Code:**
  1. **Actual Migration Registration Not Analyzed (`D-01` requirement):** Infloura has **no `schema_migrations` / `PRAGMA user_version` registry**; `initializeSchema()` (`client.ts#L1004-L1009`) calls `migrateStep70()`, `migrateStep70Unit5(sqlite)`, `migrateHermesUnit2BrandMemory(sqlite)`, `migrateStep72KnowledgeVault(sqlite)`, and `migrateSocialIntegrations(sqlite)` unconditionally on every boot. Crucially, `test-step58-oauth-identity.ts#L50` and `test-step5d-phase1-migration.ts#L34` bypass `initializeSchema()` and call `migrateSocialIntegrations(sqlite)` directly, while `apps/api/src/routes/v1/social.ts#L137` fallback (`createDatabaseClient()`) calls neither!
  2. **Transaction Mode & Legacy Backfill Missing:** `step5d-social-migration.ts#L8` uses deferred `sqlite.transaction(() => ...)()` rather than `.immediate()` (unlike `migrateStep70Unit5` `#L1245`), and Revision `1.0` specifies no idempotent legacy row backfill (`UPDATE oauth_credentials SET revocation_attempts = COALESCE(revocation_attempts, 0) WHERE revocation_attempts IS NULL`) or verification against pre-Phase-4 databases that already ran Phase 1 DDL.
  3. **Phase 1 Migration Test Compatibility Ignored:** Adding columns/index inside `migrateSocialIntegrations()` adds a 12th user index (`oauth_credentials_revocation_due_idx`). While `test-step5d-phase1-migration.ts#L73-L79` asserts `indexNames.includes(exp)` (so it won't fail by subset), Test 1 logs `"11 explicit indexes"` and Test 2 (`#L93-L99`) verifies repeated idempotency — both existing fresh + pre-Phase-4 DB upgrade tests must be explicitly specified cleanly, alongside verifying raw `INSERT INTO oauth_credentials` in `social.ts#L770-L826` (works only because `revocation_attempts DEFAULT 0` and remaining 5 columns are nullable!).
- **Smallest Required Correction:**
  - Define a separate additive idempotent migration function `migrateSocialIntegrationsPhase4(sqlite)` (exported from `packages/database` and using `sqlite.transaction(...).immediate()` with `PRAGMA table_info(oauth_credentials)`, nullable/defaulted `ALTER TABLE` guards, `COALESCE` legacy backfill, and `CREATE INDEX IF NOT EXISTS oauth_credentials_revocation_due_idx`), invoked cleanly in **both** `initializeSchema()` (immediately after `migrateSocialIntegrations(sqlite)` at `client.ts#L1008`) AND at the tail of `migrateSocialIntegrations(sqlite)` (or called in `test-step58` harness), guaranteeing 100% upgrade compatibility for both already-migrated existing DBs and fresh DBs regardless of entry point.
  - Ensure `apps/api/src/routes/v1/social.ts#L137` internal DB fallback runs `initializeSchema` / `migrateSocialIntegrations` if it ever instantiates a fresh DB without `server.ts`.
  - Update `D-01` from "unresolved" to `APPROVED WITH CONDITION`.

---

#### `P4-PLAN-05` (`BLOCKING` — Audit Area E): Missing `social:read`/`social:write` in `ApiKeyAuthenticator`, Mixed Operator Recovery Scopes & Unbounded Diagnostic Strings in DTOs
- **Plan References:** Section 8 #2 (`#L324`), Section 9 #1–#2 (`#L335-L338`), Section 10 Modified #8 (`#L367`).
- **Affected Files / Symbols:** `apps/api/src/security/authenticators/api-key-authenticator.ts#L11-L47`; `apps/api/src/security/scopes.ts#L3-L23`; `apps/api/src/routes/v1/social.ts#L342-L355`.
- **Concrete Failure Scenarios:**
  1. **Authenticator Gap (`api-key-authenticator.ts#L11-L47`):** Verified that `OPERATOR_SCOPES` (`#L11-L33`) and `READONLY_SCOPES` (`#L35-L47`) completely **omit** `'social:read'` and `'social:write'`! Plan Section 10 neither updates `api-key-authenticator.ts` nor documents whether `OPERATOR` / `READONLY` keys are expected to access `/v1/social/*`, leaving real operator keys blocked with `403 FORBIDDEN` on every endpoint (`Suite 81/82` only tested with `adminKey` `'*'` or `DevAuthenticator`).
  2. **Operator-Only Capability Boundary (`Area E` requirement: *"Operator-only capabilities are not accidentally exposed to ordinary users"*):** Plan Revision `1.0` places worker-queue retry recovery (`{ retry: true }` on `/disconnect`) and internal reconciliation audit history (`GET /v1/social/accounts/:accountId/reconciliations`) under the same generic `social:write` / `social:read` scopes as basic connect/disconnect — whereas worker management endpoints in `apps/api/src/routes/v1/worker.ts#L27, L71` require `'worker:read'` / `'worker:manage'`. Additionally, Section 9 omits noting why `/callback` does not use `requireAuth` (browser redirect bound via signed HMAC state + `__Host-` cookie with `statePayload.userId`).
  3. **Unsafe Freeform `quarantineReason` in API DTO (`#L335`):** Exposing raw `quarantine_reason` strings via `GET /v1/social/accounts` risks leaking host/endpoint details to read callers if not constrained to a closed enum/code.
- **Smallest Required Correction:**
  - Define exact RBAC matrix:
    - `READONLY` (`READONLY_SCOPES`): grant `'social:read'` for read-only `GET /v1/social/accounts` (keep audit `/reconciliations` gated on `['social:read', 'worker:read']` or operator/admin!).
    - `OPERATOR` (`OPERATOR_SCOPES`): grant `'social:read'` & `'social:write'` (already holds `'worker:read'`, `'worker:manage'`).
    - Recovery / queue retry (`{ retry: true }`) & audit inspection (`/reconciliations`): require `['social:write', 'worker:manage']` / `['social:read', 'worker:read']` respectively so ordinary `social:read` / `social:write` tokens cannot trigger worker recovery or inspect internal reconciliation logs!
  - Restrict `SocialAccountSummarySchema.quarantineReasonCode` to a **closed Zod enum** (`'OAUTH_INVALID_GRANT_REAUTH_REQUIRED' | 'REFRESH_DESYNC_CONFLICT' | 'REFRESH_AMBIGUOUS_FAILURE' | 'REVOCATION_RETRY_EXHAUSTED' | 'OAUTH_CLIENT_MISCONFIGURED'`), never raw error messages, in HTTP API responses.
  - Add `apps/api/src/security/authenticators/api-key-authenticator.ts` to Section 10 footprint (`19` files total) cleanly.

---

#### `P4-PLAN-06` (`BLOCKING` — Audit Area D): Unfenced `scheduleRevocationRetryOrExhaust` & Missing Explicit LinkedIn Non-Remote Disclosure Invariant
- **Plan References:** Section 5.1 #7 (`#L240-L272`), Section 7 (`#L312`), Section 8 #1 (`#L318-L322`).
- **Affected Files / Symbols:** Proposed `SqliteCredentialVaultRepository.acquireRevocationLease` / `scheduleRevocationRetryOrExhaust`, `apps/api/src/routes/v1/social.ts` (`POST /v1/social/accounts/:accountId/disconnect`).
- **Concrete Failure Scenarios:**
  1. **Unfenced Retry Mutation (`#L270-L272`):** `scheduleRevocationRetryOrExhaust` updates `revocation_attempts`, `revocation_next_attempt_at`, and clears `lease_token` without stating `WHERE id = :credentialId AND workspace_id = :workspaceId AND status = 'PENDING_REVOCATION' AND lease_token = :leaseToken AND lease_epoch = :expectedLeaseEpoch AND version = :expectedVersion`. If a slow revocation worker times out or pauses while a successor acquires a new revocation lease (or already completed revocation to `'REVOKED'`), the unfenced retry update could clobber `revocation_attempts`, overwrite `quarantine_reason`, or wipe the successor's active `lease_token`! *(Additionally, `acquireRevocationLease` should enforce `AND status = 'PENDING_REVOCATION'` and verify pre-flight `status === 'PENDING_REVOCATION'` and `version === expectedVersion` immediately before HTTP `/revoke`.)*
  2. **Non-Retryable Misconfiguration Exhaustion (`#L321`):** Section 8 #1 ambiguously says `"pause/schedule backoff or quarantine"` on `OAuthClientConfigurationError` without picking one deterministic state (`PENDING_REVOCATION` backoff with `quarantineReasonCode = 'OAUTH_CLIENT_MISCONFIGURED'` vs exhaustion).
  3. **False Remote Revocation Disclosure Prevention (`Area D`):** Ensure LinkedIn `disconnect` HTTP responses (`202`), `GET /v1/social/accounts` summaries, and audit JSON explicitly represent `providerRevocationSupported: false` and `remoteRevoked: false` (`tokenRemainsActiveUntilExpiry: true`) so no client/log/UI can report remote LinkedIn revocation succeeded.
- **Smallest Required Correction:** Add exact full fencing predicate (`id`, `workspace_id`, `status = 'PENDING_REVOCATION'`, `lease_token`, `lease_epoch`, `version`) to `scheduleRevocationRetryOrExhaust`; specify deterministic handling for `OAuthClientConfigurationError` (retry backoff / `OAUTH_CLIENT_MISCONFIGURED` diagnostic without losing `PENDING_REVOCATION` lockout); and mandate explicit `providerRevocationSupported` / `remoteRevoked` booleans on API & audit DTOs.

---

### 4.2 NON-BLOCKING Concerns (`P4-PLAN-07` – `P4-PLAN-09`)

1. **`P4-PLAN-07` (`NON-BLOCKING` / `MEDIUM` — Area E Lazy Vault Production Guard):** Plan Section 9 #3 (`#L341`) and Section 14.2 #1 (`#L437`) propose lazy vault/client initialization in `launcher.ts` / `apps/worker/src/index.ts` so `Suites 36, 68A, 69` keep passing in `NODE_ENV=production` without `INFLOURA_CREDENTIAL_VAULT_KEY` (confirmed by grep: none of `test-step36-unified-launcher.ts`, `test-step68a`, or `test-worker-daemon.ts` configure `INFLOURA_CREDENTIAL_VAULT_KEY`). However, the plan must specify explicitly that: (a) `effectiveIsProduction = workerConfig.NODE_ENV === 'production' || process.env.NODE_ENV === 'production'` (never using ephemeral `randomBytes(32)` when `workerConfig.NODE_ENV === 'production'`), and (b) whenever `effectiveIsProduction` is true AND any `oauth_credentials` row is due/present (or `on-boot` check detects non-revoked rows), missing vault key / OAuth secrets fails closed cleanly rather than silently swallowing errors!
2. **`P4-PLAN-08` (`NON-BLOCKING` / `LOW` — Area F Shutdown Drain Abort Timing):** `D-03` sets `SOCIAL_OAUTH_TIMEOUT_MS = 10_000`, which equals `WORKER_SHUTDOWN_TIMEOUT_MS = 10_000` (`apps/api/src/config/worker-config.ts#L37`, `apps/worker/src/config.ts#L14`). If `launcher.ts` / `apps/worker/src/index.ts` wait sequentially on `outboxWorker.drain(10_000)` then lifecycle workers without an immediate shared shutdown `AbortController`, total drain could exceed `10_000ms` or leave `dbInstance` open (`DRAIN_TIMED_OUT`). Recommendation: pass a shutdown `AbortSignal` into active worker ticks when `stop()` / `drain()` begins and drain lifecycle workers concurrently with bounded timeout before `dbInstance.close()`.
3. **`P4-PLAN-09` (`NON-BLOCKING` / `LOW` — Section 14.3 Decision Hygiene):** Section 14.3 still lists `D-01`–`D-04` as "Unresolved / Blocking Decisions", which must be updated in Revision `1.1` to reflect the owner's fixed rulings (`D-01` approved w/ condition, `D-02` rejected, `D-03` accepted, `D-04` deferred to Step 6).

---

### 4.3 INFORMATIONAL Notes (`I-01` – `I-02`)

- **`I-01` (`INFORMATIONAL`):** Verified all `D-03` defaults (`30_000ms` poll, `900_000ms` refresh window, `60_000ms` lease, `10_000ms` HTTP timeout, `5` revocation attempts) are compatible with `OAuthProviderConfigSchema.OAUTH_HTTP_TIMEOUT_MS` (`z.number().finite().positive()` in `provider-factory.ts#L43-L47`) and `WorkerConfigSchema` parity rules (`test-step68a-render-deployment-reconciliation.ts#L98-L117`). Note that an invalid-value check (`expires_in`, `timeoutMs`) works cleanly with positive finite bounds `[1_000..30_000]` or `[1_000..120_000]`.
- **`I-02` (`INFORMATIONAL` — Footprint Calibration):** Revision `1.0`'s proposed `18`-file footprint (`5` new + `13` modified) is proportionate and justified, requiring **1 minor adjustment** (`19` files total: adding `apps/api/src/security/authenticators/api-key-authenticator.ts` under `P4-PLAN-05`, and ensuring `apps/api/src/routes/v1/social.ts#L137` fallback safety under `P4-PLAN-04`). Zero new dependencies and **₹0** cost remain intact.

---

## 5. Fixed Owner Decisions Dispositions (`D-01` – `D-04`)

| Decision | Fixed Owner Ruling | Audit Disposition Against Revision `1.0` |
|---|---|---|
| **`D-01`** | **APPROVED WITH CONDITION** (6 additive columns + backward-compatible migration verified against runner) | **CONDITION UNMET -> `P4-PLAN-04` (`BLOCKING`).** Plan must specify `migrateSocialPhase4(sqlite)` (`TX.immediate()`) wired cleanly in `initializeSchema()` + `migrateSocialIntegrations()`, legacy row backfill, and existing-DB upgrade test cases. |
| **`D-02`** | **REJECTED** (Do NOT implement `{ forceLocalFinalize: true }`; keep `PENDING_REVOCATION` lockout) | **CONFLICT -> `P4-PLAN-01` (`BLOCKING`).** Revision `1.0` still specifies `{ forceLocalFinalize: true }`. Must be excised completely from plan, API schema, and `TC-14`. |
| **`D-03`** | **ACCEPTED** (`30s` poll, `15m` refresh window, `60s` lease, `10s` timeout, `5` revocation retries) | **VERIFIED COMPATIBLE.** `provider-factory.ts#L43-L47` and dual `WorkerConfigSchema` accept bounds cleanly; note `P4-PLAN-08` cooperative abort during `10_000ms` shutdown drain. |
| **`D-04`** | **DEFERRED** (Do NOT change YouTube/LinkedIn OAuth scopes in Phase 4) | **COMPLIANT.** Revision `1.0` Section 15 explicitly excludes scope edits; carry prerequisite note into Step 6 only. |

---

## 6. Footprint Justification Assessment

The **core modular footprint** (domain lifecycle coordinators in `packages/tools/src/social/lifecycle/`, fenced repo methods in `packages/database`, API route integration in `apps/api/src/routes/v1/social.ts`, dual launcher/worker wiring + config parity, and deterministic offline `Suite 83`) is **well-scoped and justified**, avoiding premature abstractions or extra packages. Adjusting the modified list from `13` to **`14`** files (`19` total) solely to align `apps/api/src/security/authenticators/api-key-authenticator.ts` with `social:read`/`social:write` preserves full production RBAC parity without scope creep.

---

## 7. Exact Acceptance Criteria Before Phase 4 Implementation

Phase 4 implementation **MUST NOT begin** until Revision `1.1` of `docs/architecture/step-5d-phase4-implementation-plan.md` is authored and passes re-audit satisfying all items below:

1. **`P4-PLAN-01` Fixed:** Complete removal of `{ forceLocalFinalize: true }` across architecture, schemas, route specs, `TC-14`, and Decision `D-02`.
2. **`P4-PLAN-02` Fixed:** Explicit 4-way refresh failure matrix classifying pre-dispatch failures, confirmed rejections (`429`, `400 invalid_grant`, `401/403`), ambiguous post-dispatch outcomes (`OAuthProviderTimeoutError`, `OAUTH_PROVIDER_NETWORK_ERROR`, `502`/`504`, `HTTP 200` `OAuthResponseValidationError` -> fail closed to `REFRESH_DESYNC_QUARANTINE`), and local CAS failure; `TC-07` updated to verify no unsafe old-token retry after post-dispatch timeout.
3. **`P4-PLAN-03` Fixed:** `markRefreshDesyncQuarantine` restricted strictly to `WHERE id = :credentialId AND workspace_id = :workspaceId AND status = 'REFRESHING' AND lease_token = :heldLeaseToken AND lease_epoch = :expectedLeaseEpoch AND version = :expectedVersion`, with `TC-05`/`TC-06` asserting a stale worker NEVER quarantines a successor's committed `'ACTIVE'` credential.
4. **`P4-PLAN-04` Fixed:** Document `migrateSocialPhase4(sqlite)` (`TX.immediate()`, `PRAGMA table_info`, `COALESCE` backfill, dual call in `initializeSchema` & `migrateSocialIntegrations`, `social.ts#L137` fallback safety), verifying both fresh DB and legacy pre-Phase-4 DB upgrade tests (`test-step5d-phase1-migration.ts` compatibility preserved).
5. **`P4-PLAN-05` Fixed:** Explicit RBAC matrix (`ADMIN`, `OPERATOR`, `READONLY`), `api-key-authenticator.ts` updates (`social:read`/`social:write`), `worker:read`/`worker:manage` separation for recovery retry & audit inspection, `/callback` auth model note, and closed-enum `quarantineReasonCode` API DTOs.
6. **`P4-PLAN-06` Fixed:** Full lease/epoch/version fencing predicate added to `scheduleRevocationRetryOrExhaust`, deterministic handling of `OAuthClientConfigurationError`, and explicit `providerRevocationSupported` / `remoteRevoked` disclosure fields for LinkedIn vs YouTube.
7. **Non-Blocking Improvements Incorporated:** Document `effectiveIsProduction` strict guard on lazy vault/client creation (`P4-PLAN-07`), cooperative `AbortController` drain in `launcher.ts` / `apps/worker/src/index.ts` (`P4-PLAN-08`), and updated `D-01`–`D-04` status (`P4-PLAN-09`).

---

## 8. Files Inspected and Commands Executed During Audit

### Files Inspected (Read-Only)
- Target Plan: `docs/architecture/step-5d-phase4-implementation-plan.md` (Lines `1–457`)
- Phase 3 Audit Prerequisite: `docs/evaluations/step5d-phase3-remediation-audit-002-report.md` (Lines `1–131`)
- Database & Migration Layer: `packages/database/src/client.ts` (`1–120`, `275–335`, `920–1100`, `1150–1248`), `packages/database/src/migrations/step5d-social-migration.ts` (`1–109`), `packages/database/src/schema/social.ts` (`1–118`), `packages/database/src/test-step5d-phase1-migration.ts` (`1–180`), `packages/database/src/repositories/credential-vault.repository.ts` (`1–236`)
- OAuth Clients, Errors & Resolver: `packages/tools/src/social/oauth/platform-client.interface.ts` (`1–415`), `packages/tools/src/social/oauth/errors.ts` (`250–418`), `packages/tools/src/social/credentials/social-credential-resolver.ts` (`1–200`, `550–675`)
- API Routes, Security & Launchers: `apps/api/src/routes/v1/social.ts` (`1–180`, `320–355`, `711–895`), `apps/api/src/security/scopes.ts` (`1–53`), `apps/api/src/security/guards.ts` (`1–92`), `apps/api/src/security/authenticators/api-key-authenticator.ts` (`1–120`), `apps/api/src/security/authenticators/dev-authenticator.ts` (`1–64`), `apps/api/src/plugins/error-handler.ts` (`1–100`), `apps/api/src/server.ts` (`1–256`), `apps/api/src/launcher.ts` (`1–576`), `apps/worker/src/index.ts` (`1–250`), `apps/api/src/config/worker-config.ts` (`1–75`), `apps/worker/src/config.ts` (`1–101`), `apps/api/src/test-step58-oauth-identity.ts` (`1–100`), `apps/api/src/test-step68a-render-deployment-reconciliation.ts` (`1–145`)

### Commands Executed (Read-Only Only)
- `git grep -nE "initializeSchema|migrateSocialIntegrations|schema_migrations|user_version" -- packages/database/ apps/` -> confirmed no migration history table; `initializeSchema` + direct test calls execute `migrateSocialIntegrations`.
- `Get-FileHash docs/evaluations/step5d-phase3-remediation-audit-002-report.md -Algorithm SHA256` -> verified exact prerequisite audit hash.
- `git grep -n "INFLOURA_CREDENTIAL_VAULT_KEY|INFLOURA_ENCRYPTION_KEY" -- apps/` & `git grep -n "createUnifiedLauncher|createStandaloneWorker" -- apps/api/src/test-step36* apps/api/src/test-step68a* apps/worker/src/test-worker*` -> confirmed launcher tests do not set vault keys.
- *(No test suites or builds were re-executed during this audit per Section 5 scope limits; baseline results cited from Revision `1.0` reflect the prior session run earlier on `2026-11-26`.)*

---

## 9. Read-Only Confirmation, Risks & Limitations

- **Read-Only Guarantee:** Zero source files, schemas, migrations, tests, configuration files, `dist/` artifacts, `docs/architecture/step-5d-phase4-implementation-plan.md`, or `docs/evaluations/step25-live-e2e-report.md` were modified or created outside this single audit report at `docs/evaluations/step5d-phase4-plan-audit-001-report.md`.
- **Unresolved Risks & Limitations:** Even after Revision `1.1` fixes `P4-PLAN-01`–`P4-PLAN-06`, real YouTube/LinkedIn live OAuth endpoints (7-day Testing expiration, RTR token invalidation windows, Google `/revoke` propagation latency) remain unverified against live external APIs in offline test harnesses and carry carry-over assumption risk; additionally, suites outside `36, 68A, 69, 77–82` were not re-executed during planning/audit due to the Suite 21 `step25-live-e2e-report.md` mutation guard.
