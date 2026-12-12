# INFLOURA — Step 5D Phase 4 Implementation Plan: Credential Lifecycle, Proactive Refresh & Durable Revocation

- **Task ID:** `INFLOURA-STEP5D-PHASE4-PLAN-001` (Revised via `INFLOURA-STEP5D-PHASE4-PLAN-REVISION-001`)
- **Plan Revision:** `1.1`
- **Status:** `REVISION 1.1 — READY FOR INDEPENDENT RE-AUDIT (P4-PLAN-01 through P4-PLAN-09 Addressed)`
- **Authoring Mode:** `/plan` (Strict Document-Only Revision; zero code, schema, migration, test, or dependency changes performed)
- **Prerequisite Closure Status:** Phase 1 (`CLOSED — PASS`), Phase 2 (`CLOSED — PASS WITH NON-BLOCKING CONCERNS`), Phase 3 (`CLOSED — PASS WITH NON-BLOCKING CONCERNS` per owner acceptance of `docs/evaluations/step5d-phase3-remediation-audit-002-report.md`)
- **Parent Plan Hash (Rev 1.0):** `DD3025179DEDFC533EC57CB6F3597EF383F633700B4E455559C93D227BD97878`
- **Parent Audit:** `docs/evaluations/step5d-phase4-plan-audit-001-report.md` (`FAIL` -> Remediated in Revision `1.1`)
- **Date:** `2026-11-26`

---

## Revision 1.1 Summary of Audit Corrections (`P4-PLAN-01` – `P4-PLAN-09`)

| Finding ID | Correction Incorporated in Revision 1.1 | Target Plan Sections |
|---|---|---|
| **`P4-PLAN-01`** | Completely removed rejected `{ forceLocalFinalize: true }` bypass; `PENDING_REVOCATION` maintains strict `409` reconnect lockout until remote revocation completes (`D-02`). | Sections 4.2, 5.1, 8, 11, 14.3 |
| **`P4-PLAN-02`** | Split refresh failures into 3 strict classes (pre-dispatch, confirmed provider rejection without rotation, and ambiguous post-dispatch outcomes failing closed directly into `REFRESH_DESYNC_QUARANTINE`). | Sections 4.2, 5.1, 6, 8, 11 |
| **`P4-PLAN-03`** | Tightened `markRefreshDesyncQuarantine` SQL predicate strictly to `status = 'REFRESHING' AND lease_token AND lease_epoch AND version`; added zero-row CAS stale-worker abort semantics protecting successor `'ACTIVE'` credentials. | Sections 5.1, 6, 11 |
| **`P4-PLAN-04`** | Replaced Phase 1 migration modification with standalone additive `migrateSocialIntegrationsPhase4(sqlite)` (`TX.immediate()`, `PRAGMA table_info`, `COALESCE` backfill) in `packages/database/src/client.ts`; preserved `step5d-social-migration.ts` intact; analyzed `initializeSchema`, direct `migrateSocialIntegrations`, `autoInitSchema: false`, and `social.ts#L137` fallback. | Sections 2.1, 10, 11, 12, 14.3 |
| **`P4-PLAN-05`** | Verified actual path `apps/api/src/security/authenticators/api-key-authenticator.ts` (added to footprint -> `19` files total); separated `social:read`/`social:write` vs `worker:read`/`worker:manage` operator recovery/audit controls; enforced closed-enum `quarantineReasonCode` DTOs; clarified `/callback` auth continuity. | Sections 2.1, 8, 9, 10, 11 |
| **`P4-PLAN-06`** | Added full 6-predicate ownership fencing to `scheduleRevocationRetryOrExhaust` + monotonic `version` & `lease_epoch` bump on `acquireRevocationLease` + zero-row CAS handling + deterministic `OAuthClientConfigurationError` handling + explicit `providerRevocationSupported` / `remoteRevoked` disclosure fields. | Sections 5.1, 7, 8, 11 |
| **`P4-PLAN-07`** | Added explicit `effectiveIsProduction = workerConfig.NODE_ENV === 'production' || process.env.NODE_ENV === 'production'` invariant on lazy vault/client initialization and test seams, preserving `Suites 36, 68A, 69`. | Sections 9, 14.2 |
| **`P4-PLAN-08`** | Specified cooperative `AbortController` shutdown drain within `WORKER_SHUTDOWN_TIMEOUT_MS = 10_000` before `dbInstance.close()`, honestly noting OS socket teardown limits and `DRAIN_TIMED_OUT` lease retention. | Sections 6, 9, 11 |
| **`P4-PLAN-09`** | Reconciled Section 14.3 with fixed owner rulings (`D-01` Approved w/ Condition, `D-02` Rejected, `D-03` Accepted, `D-04` Deferred to Step 6). | Section 14.3 |

---

## Epistemic Labeling Convention

Every claim in this plan is categorized using explicit epistemic labels:
- **`VERIFIED FACTS`**: Directly observed in repository files, tool outputs, hashes, and test executions during inspection.
- **`ASSUMPTIONS`**: Explicit engineering assumptions inferred from repository conventions or external OAuth provider behavior where no live OAuth call was run offline.
- **`UNVERIFIED CLAIMS`**: Items not independently executed or proved (explicitly called out rather than guessed).
- **`RISKS`**: Technical, concurrency, operational, or security hazards identified during inspection.
- **`RECOMMENDATIONS`**: Concrete design choices and Step 6 handoff prerequisites.

---

## 1. Verified Baseline and Repository State

### 1.1 Git & Workspace Baseline (`VERIFIED FACTS`)
- **Active Branch:** `main`
- **HEAD Commit:** `9d2a7c046f4663e25fea8f40c040b3f0656eb964`
- **Porcelain Working-Tree State (`git status --porcelain=v1 -uall`):** Recorded prior to planning (`0` staged, `84` modified tracked files, `88` untracked pre-Revision entries; updated with Plan Audit #001 report to `90` untracked prior to Revision `1.1`).
- **Preserved Evaluation Baseline:** `docs/evaluations/step25-live-e2e-report.md` (`SHA-256: 60A8D6418FF0E48F7442439BE03148376784DFE91AF8758BA36747272E886A4A`).

### 1.2 Baseline Tests & Type-Checks Executed Prior to Audit #001 (`VERIFIED FACTS`)
Executed read-only before Revision `1.0` without mutating `dist/` artifacts or evaluation files (not re-run during document-only Revision `1.1`):
1. **TypeScript Static Verification (`tsc --noEmit`):**
   - `@infloura/schemas`, `@infloura/database`, `@infloura/tools`, `@infloura/api`, `@infloura/worker` -> **Exit `0`** across all 5 packages (`0` compile errors).
2. **Targeted Regression & Social Suites (`168/168` test cases passing, Exit `0`):**
   - `Suite 36-Auth` (`runStep36ProductionAuthTests`): `7/7`
   - `Suite 36-Launcher` (`runStep36UnifiedLauncherTests`): `12/12`
   - `Suite 68A` (`runStep68aRenderDeploymentReconciliationTests`): `32/32`
   - `Suite 69` (`runStep69CorsSecurityTests`): `24/24`
   - `Suite 77` (`runStep5dPhase1MigrationTests`): `9/9`
   - `Suite 78` (`runStep5dPhase1RepositoryTests`): `12/12`
   - `Suite 79` (`runVaultPkceTests`): `15/15`
   - `Suite 80` (`runOAuthStateTests`): `12/12`
   - `Suite 81` (`runStep58OAuthIdentityTests`): `16/16`
   - `Suite 82` (`runStep59PlatformClientTests`): `29/29` (`228` assertions)
3. **Unverified Scope Note (`UNVERIFIED CLAIMS`):**
   - Full root `scripts/run-all-tests.ts` (`82/82` suites) was **deliberately withheld** so Suite 21 would not mutate `docs/evaluations/step25-live-e2e-report.md`. Suites outside `36, 68A, 69, 77–82` were not re-executed in this session.

---

## 2. Existing Capabilities vs. Missing Phase 4 Functionality

### 2.1 Capability Matrix (`VERIFIED FACTS`)

| Component / Capability | Current Repository State | Missing for Phase 4 |
|---|---|---|
| **Domain Schemas (`packages/schemas/src/social.ts`)** | Defines `SocialPlatformSchema`, `SocialAccountStatusSchema`, `CredentialStatusSchema` (`6` statuses), `RevocationOutcomeSchema`, `OAuthCredentialRecordSchema`. | Closed `QuarantineReasonCodeSchema` enum, safe non-secret `SocialAccountSummarySchema` (with explicit `providerRevocationSupported` / `remoteRevoked` metadata), and additive optional retry/quarantine fields. |
| **SQLite Schema & Migration Runner (`client.ts`, `step5d-social-migration.ts`, `schema/social.ts`)** | Infloura uses idempotent startup functions inside `initializeSchema()` (`client.ts#L1004-L1009`) with **no `schema_migrations` table**. Existing tests call `migrateSocialIntegrations(sqlite)` directly (`autoInitSchema: false`). | Additive backward-compatible `migrateSocialIntegrationsPhase4(sqlite)` (`TX.immediate()`, `PRAGMA table_info(oauth_credentials)`) in `client.ts`, without editing Phase 1's `step5d-social-migration.ts`. |
| **Repositories (`credential-vault.repository.ts`, `social-account.repository.ts`)** | `SqliteCredentialVaultRepository` implements `insertCredential`, `getBySocialAccountId`, `getById`, `updateStatus` (version-CAS only), `deleteCredential`, `inscribeRevocationReconciliation`, `listRevocationReconciliations`. | **Zero** lease-fenced refresh/revocation repository queries (`listDueForRefresh`, `acquireRefreshLease`, `commitRefreshedTokens`, `markRefreshDesyncQuarantine`, `releaseRefreshLeaseOnPreDispatchOrRateLimit`, `markCredentialExpired`, `initiateRevocation`, `acquireRevocationLease`, `completeRevocationCAS`, `scheduleRevocationRetryOrExhaust`, `rearmRevocationRetry`). |
| **Crypto Vault (`aes-gcm-vault.ts`)** | `Aes256GcmVault` encrypt/decrypt with 12B CSPRNG IV, `buildCanonicalAad({ id, provider, workspaceId, keyVersion })`, and temporary plaintext zeroing. | Key-rotation re-encryption handling on token refresh when `vault.primaryKeyVersion !== row.keyVersion` and Google omits replacement `refresh_token`. |
| **Provider OAuth Clients (`youtube-oauth-client.ts`, `linkedin-oauth-client.ts`, `mock-oauth-client.ts`, `provider-factory.ts`)** | `refreshAccessToken` and `revokeToken` already exist and enforce bounded timeouts (`executeOAuthHttpRequest`) and error scrubbing. | Background worker callers consuming `refreshAccessToken` & `revokeToken`. |
| **Credential Resolver (`social-credential-resolver.ts`)** | Read-only decrypt + origin-pinned `authorizedFetch`. Fails closed (`401`) on `status !== 'ACTIVE'` or expiry inside skew window (`60s`). | Preserved strictly read-only on request path (async daemon maintains freshness). |
| **OAuth, Management Routes & Authenticator (`social.ts`, `api-key-authenticator.ts`)** | `social.ts` mounts `/social/:provider/authorize` (`social:write`) & `/social/:provider/callback` (unconditionally overwrites prior credential on reconnect). `ApiKeyAuthenticator` `OPERATOR_SCOPES` & `READONLY_SCOPES` omit `'social:read'` & `'social:write'` (`api-key-authenticator.ts#L11-L47`). | Strict `PENDING_REVOCATION` `409 Conflict` lockout in `/callback` (and optional `/authorize`), `GET /social/accounts`, `POST /social/accounts/:accountId/disconnect`, `POST /social/accounts/:accountId/revocation-retry`, `GET /social/accounts/:accountId/reconciliations`, plus RBAC updates in `api-key-authenticator.ts`. |
| **Background Workers & Launchers (`launcher.ts`, `apps/worker/src/index.ts`)** | Dual launchers manage `DatabaseProcessLeaseManager` (`EXECUTION_WORKER`), `IntervalScheduler`, `ExecutionWorker`, `TelemetryObserverWorker`, `MediaMaintenanceService`, and `WorkerHeartbeatService`. | Credential refresh and durable revocation daemons + shared shutdown `AbortController` drain + dual `WorkerConfigSchema` social parameters. |

### 2.2 Accounting for Inherited Phase 3 Concerns (`VERIFIED FACTS` + `RECOMMENDATIONS`)
1. **OAuth Error Normalization Trust Model (`errors.ts#L14-L144`):** `OAUTH_PLATFORM_ERROR_BRAND` uses `Symbol.for` + `APPROVED_OAUTH_ERROR_REGISTRY` + `rawProvider === expectedProvider` for dual-realm (`src`/`dist`) compatibility. Phase 4 daemons only consume trusted factory-resolved `IOAuthPlatformClient` instances, inspect typed `OAuthPlatformError` fields cleanly, and never persist arbitrary `.code` values or unvalidated strings into logs or audit rows.
2. **Custom `fetchImpl` Signal-Ignoring Edge Case (`social-credential-resolver.ts#L715-L763`):** Phase 4 refresh/revocation calls traverse `executeOAuthHttpRequest` (`platform-client.interface.ts#L173-L179`), which already checks `if (abortSignal?.aborted)` pre-dispatch; `authorizedFetch` remains unchanged.
3. **Provider Scopes (`P3-IMP-07` / `D-04`):** `DEFAULT_YOUTUBE_SCOPES` (`youtube.readonly`, `youtube.upload`) and `DEFAULT_LINKEDIN_SCOPES` (`openid`, `profile`, `email`, `w_member_social`) are **frozen out of Phase 4** (`D-04`). Product-owner scope approval remains a separate prerequisite before Step 6.
4. **YouTube Channel Selection (`youtube-oauth-client.ts#L238-L261`):** Phase 4 operates solely by `social_accounts.id` + `oauth_credentials.id`, preserving existing `UC...` channel selection (`items[0]`).
5. **Proxy & `SecretSanitizer` Confidentiality Limits:** Because `packages/shared/src/secret-sanitizer.ts` misses `refresh_token`, `refreshToken`, `code_verifier`, and `id_token`, all Phase 4 diagnostic scrubbing MUST run `sanitizeOAuthErrorText` with `knownSecrets` (`accessToken`, `refreshToken`, `clientSecret`), pass tokens only in POST form bodies (never URL query strings), and store zero secrets in logs, DTOs, heartbeats, or audit `details`.

---

## 3. Inspected Source Files, Symbols and Verified Hashes (`VERIFIED FACTS`)

| File | Verified Lines / Key Symbols | SHA-256 |
|---|---|---|
| `packages/schemas/src/social.ts` | `1–132` (`SocialPlatformSchema`, `CredentialStatusSchema`, `RevocationOutcomeSchema`, `OAuthCredentialRecordSchema`) | `5A04480701F0A43E8141E77D05A5CD0EB3F7199BD80CAC65DA35385E4D` |
| `packages/database/src/schema/social.ts` | `1–118` (4 Drizzle tables + composite FK `oauth_credentials_social_account_workspace_fk`) | `EB27CE4797609D58CF020401A832E05011509025D8C304D22A2B4B429FAEAB2A` |
| `packages/database/src/migrations/step5d-social-migration.ts` | `1–109` (`migrateSocialIntegrations` — Phase 1 DDL kept unmodified in Phase 4) | `E1F408CAA71B8995499145CC2031E398D3FCAAC776ABD441DAC74C69B0D32C00` |
| `packages/database/src/client.ts` | `32–64` (`DEFAULT_BUSY_TIMEOUT = 5000`, `WAL`, `foreign_keys = ON`), `276–286` & `1004–1248` (`initializeSchema`, `migrateStep70Unit5`, `migrateSocialIntegrations`, `migrateHermesUnit2BrandMemory`) | *(inspected in place)* |
| `packages/database/src/test-step5d-phase1-migration.ts` | `1–180` (`indexNames.includes(exp)` on 11 Phase 1 indexes, direct `migrateSocialIntegrations` invocation) | *(inspected in place)* |
| `packages/database/src/interfaces/social.interface.ts` | `1–62` (`ISocialAccountRepository`, `ICredentialVaultRepository`) | `5A5F20FDAC5B428DC64AE6FC4BC6087766D24C320855D7EF7F74C195D75142F9` |
| `packages/database/src/repositories/credential-vault.repository.ts` | `1–236` (`SqliteCredentialVaultRepository`, `updateStatus`, `inscribeRevocationReconciliation`) | `E1FCC0B5F9C5B92F28E780E2D045220328512D8B4833E7656C92350CE84B69BF` |
| `packages/database/src/repositories/social-account.repository.ts` | `1–159` (`SqliteSocialAccountRepository`) | `D5F966C61AD965CEE723FD0627B8651578C2E7314C6333FA83741A12B619CEB6` |
| `packages/tools/src/social/crypto/aes-gcm-vault.ts` | `29–220` (`buildCanonicalAad`, `Aes256GcmVault.encrypt/decrypt`) | `E014A9B02D7CD4724428AE37A26906FB129A51D4D16465DA8A4857C471D703B7` |
| `packages/tools/src/social/credentials/social-credential-resolver.ts` | `569–865` (`withAuthorizedSession`, `authorizedFetch`, status/expiry checks) | `BECB1953B4ED10188BB1E90A0D088EE5E1BE316CF24C82B49A2D21FBEC5BC878` |
| `packages/tools/src/social/oauth/platform-client.interface.ts` | `161–415` (`executeOAuthHttpRequest`, `throwMappedOAuthHttpError`, `parseValidatedJson`, `executeTokenEndpointPost`) | *(inspected in place)* |
| `packages/tools/src/social/oauth/errors.ts` | `14–418` (`OAuthPlatformError` subclasses, `normalizeOAuthErrorForRoute`, `sanitizeOAuthErrorText`) | `4A11794D02D719719466735D82350F3DC55DFBF6E041AA36170F9898B48EB4CB` |
| `packages/tools/src/social/oauth/youtube-oauth-client.ts` | `28–345` (`refreshAccessToken`, `revokeToken`, `400 invalid_token` check) | `FB93D97F75012A2BF65ED25E32FB98A26BA2BE9B3BA59EB74E947894DF360A50` |
| `packages/tools/src/social/oauth/linkedin-oauth-client.ts` | `25–270` (`refreshAccessToken`, `revokeToken` -> `PROVIDER_REVOCATION_UNSUPPORTED`) | `DC0D66D5BDAB99BD771EFCFC94846335FE152FBFE195A8F3DC48EE81D68A1E45` |
| `packages/tools/src/social/oauth/provider-factory.ts` | `43–293` (`createOAuthPlatformClient`, fail-closed prod guards) | `1AAF89827F7F5D006F97FD202CEE66032CE0C2F3400A7F73E267A96D678323AF` |
| `apps/api/src/routes/v1/social.ts` | `1–895` (`socialRoutes`, `/authorize`, `/callback`, reconnect TX `#L711-L799`) | `A5DC3C90F3314D8E090A520EB5432160D9050DA71A75F09A8B621357C0B5429D` |
| `apps/api/src/security/authenticators/api-key-authenticator.ts` | `1–120` (`OPERATOR_SCOPES`, `READONLY_SCOPES` missing `social:read`/`social:write`) | *(inspected in place)* |
| `apps/api/src/security/scopes.ts` & `apps/api/src/security/guards.ts` | `ALL_SCOPES` (includes `social:read`, `social:write`, `worker:read`, `worker:manage`), `requireAuth` | *(inspected in place)* |
| `apps/api/src/launcher.ts`, `apps/worker/src/index.ts`, & both `config/worker-config.ts` / `config.ts` | Dual runtime loops, `processLeaseManager`, `heartbeatService`, bounded `stop()` / `drain()`, `WorkerConfigSchema` parity | *(inspected in place)* |

---

## 4. Proposed Architecture and Complete State Transitions

### 4.1 Subsystem Topology (`RECOMMENDATIONS`)

```text
+-----------------------+     +------------------------------------------+
|  Fastify v1 Routes    |     | Background Daemons (Topology A & B)      |
|  apps/api/routes/v1/  |     |  - CredentialRefreshWorker (tick loop)   |
|  social.ts            |     |  - CredentialRevocationWorker (tick loop)|
|   • GET  /accounts    |     |  (Cooperative AbortSignal on shutdown)   |
|   • POST /disconnect  |     +-----+------------------------+-----------+
|   • POST /revocation- |           |                        |
|          retry (adm)  |           v                        v
|   • GET  /reconcil... |   +---------------+      +-------------------+
|   • GET  /callback    |   | Vault + Repo  |      | IOAuthPlatform-   |
|     (409 PENDING_REV) |   | (TX.immediate)|      | Client            |
+-----------+-----------+   | CAS + Fencing |      | (External HTTP,   |
            |               +---------------+      |  10s AbortSignal, |
            v                                      |  outside SQLiteTX)|
+-------------------------------------------+      +-------------------+
| SQLite (better-sqlite3 WAL, busy_timeout) |
+-------------------------------------------+
```

### 4.2 Credential Status Finite State Machine (`oauth_credentials.status`)
The existing 6-state `CHECK` constraint (`ACTIVE`, `REFRESHING`, `PENDING_REVOCATION`, `REVOKED`, `EXPIRED`, `REFRESH_DESYNC_QUARANTINE`) is preserved cleanly without modifying the Phase 1 constraint:

| Status | Operational Meaning & Allowed Transitions |
|---|---|
| **`ACTIVE`** | Usable by `SocialCredentialResolver` (`token_expires_at > now + skew`). Eligible for **Refresh Lease Acquisition** if `encrypted_refresh_token IS NOT NULL` AND `token_expires_at <= now + refreshWindowMs` (including an `ACTIVE` row whose access token lapsed while the daemon was stopped). Transient HTTP `429` (`Retry-After`) / explicit pre-processing `503` cooldowns are tracked via an in-memory per-credential cooldown map inside `CredentialRefreshWorker`, keeping additive DB schema columns strictly to the 6 approved `D-01` fields. |
| **`REFRESHING`** | Exclusive refresh lease held (`lease_token != NULL`, `lease_expires_at > now`). `SocialCredentialResolver` fails closed (`401` retryable). Transitions:<br>• -> **`ACTIVE`**: successful `commitRefreshedTokens`, OR **Class 1** pre-dispatch abort/validation failure, OR **Class 2** confirmed non-rotated HTTP `429` / explicit pre-processing `503`.<br>• -> **`REFRESHING`**: expired-lease takeover (`lease_expires_at <= now`) advancing `lease_epoch + 1` and `version + 1`.<br>• -> **`EXPIRED`**: **Class 2** permanent `OAUTH_INVALID_GRANT`.<br>• -> **`REFRESH_DESYNC_QUARANTINE`**: **Class 3** ambiguous post-dispatch failure (`OAuthProviderTimeoutError`, `OAUTH_PROVIDER_NETWORK_ERROR`, `502`/`504`, `HTTP 200` `OAuthResponseValidationError`) OR `HTTP 401/403` client rejection OR **Class 4** local CAS failure while still owning expired `L1` (`lease_epoch === expectedLeaseEpoch`).<br>• -> **`PENDING_REVOCATION`**: operator `/disconnect`. |
| **`PENDING_REVOCATION`** | Operator disconnect initiated (`social_accounts.status = 'DISCONNECTED'`). **Strict Reconnect Lockout** active on `/callback` (`HTTP 409`). Refresh workers **never** read or mutate this state. No user bypass (`D-02`). Transitions:<br>• -> **`REVOKED`**: provider `/revoke` confirms `REVOKED_AT_PROVIDER` / `ALREADY_INVALID_OR_REVOKED`, or LinkedIn `PROVIDER_REVOCATION_UNSUPPORTED`, + local fenced CAS + cryptographic erasure + same-TX permanent audit row.<br>• Remains **`PENDING_REVOCATION`**: transient revocation failure increments `revocation_attempts` + sets `revocation_next_attempt_at`; on retry exhaustion (`>= 5`) or client misconfiguration, stops auto-retry (`revocation_next_attempt_at = NULL`), sets sanitized `quarantine_reason` (`'REVOCATION_RETRY_EXHAUSTED'` / `'OAUTH_CLIENT_MISCONFIGURED'`), writes `'REVOCATION_PROVIDER_ERROR_QUARANTINED'` audit row, and retains reconnect lockout until operator repairs config & calls `worker:manage` retry recovery. |
| **`REVOKED`** | Terminal state (`revoked_at != NULL`, encrypted tokens scrubbed to non-secret sentinels). Permanent `credential_revocation_reconciliations` row committed. Reconnect lockout is cleared; operator OAuth reconnect creates a fresh `credId`. |
| **`EXPIRED`** | Terminal unrefreshable state (`requiresReauth = true`). Reached on `OAUTH_INVALID_GRANT` or lapsed refreshless LinkedIn access token. Operator must reconnect via OAuth (allowed). |
| **`REFRESH_DESYNC_QUARANTINE`** | Fail-closed safety quarantine (`requiresReauth = true`). Entered when post-dispatch ambiguity (`Timeout`/`Network`/`502`/`504`/malformed `200`) or local CAS rejection occurs while this worker still holds `(lease_token, lease_epoch, version)`. Never entered by an out-of-epoch stale worker over a successor's active or `'ACTIVE'` row. Operator must reconnect via OAuth (allowed). |

---

## 5. Database Transaction and Compare-and-Swap (CAS) Design

All SQLite writes execute inside synchronous `sqlite.transaction(() => ...).immediate()` (`BEGIN IMMEDIATE`), with **zero network/async work inside transactions** and transaction-local `nowIso = new Date().toISOString()`. Bounded transient `SQLITE_BUSY` retry (up to `3` attempts, `25ms..150ms` jittered backoff) wraps pre-commit transaction entry on contention.

### 5.1 Repository Interface & Fenced SQL Specifications (`packages/database`)

1. **`listDueForRefresh({ refreshBeforeIso, nowIso, limit })`:**
   ```sql
   SELECT c.* FROM oauth_credentials c
   JOIN social_accounts a ON a.id = c.social_account_id AND a.workspace_id = c.workspace_id
   WHERE a.status = 'ACTIVE'
     AND c.encrypted_refresh_token IS NOT NULL
     AND (
       (c.status = 'ACTIVE' AND c.token_expires_at <= :refreshBeforeIso)
       OR (c.status = 'REFRESHING' AND c.lease_expires_at <= :nowIso)
     )
   ORDER BY c.token_expires_at ASC
   LIMIT :limit;
   ```
2. **`acquireRefreshLease({ credentialId, workspaceId, leaseDurationMs })` (`TX.immediate`):**
   - Generates `leaseToken = 'rfl_' + crypto.randomUUID()`, `nowMs = Date.now()`, `nowIso`, `leaseExpiresAt = nowMs + leaseDurationMs`.
   ```sql
   UPDATE oauth_credentials
   SET status = 'REFRESHING',
       lease_token = :leaseToken,
       lease_epoch = lease_epoch + 1,
       lease_expires_at = :leaseExpiresAt,
       version = version + 1,
       updated_at = :nowIso
   WHERE id = :credentialId
     AND workspace_id = :workspaceId
     AND encrypted_refresh_token IS NOT NULL
     AND (
       status = 'ACTIVE'
       OR (status = 'REFRESHING' AND lease_expires_at <= :nowIso)
     );
   ```
   - `changes === 1`: reads updated record inside same TX, returning `{ acquired: true, credential, leaseToken, leaseEpoch, version, leaseExpiresAt }`. `changes === 0` -> `{ acquired: false }`.

3. **`commitRefreshedTokens(input)` (`TX.immediate`):**
   ```sql
   UPDATE oauth_credentials
   SET key_version = :keyVersion,
       encrypted_access_token = :encryptedAccessToken,
       access_token_iv = :accessTokenIv,
       access_token_tag = :accessTokenTag,
       encrypted_refresh_token = COALESCE(:encryptedRefreshToken, encrypted_refresh_token),
       refresh_token_iv = COALESCE(:refreshTokenIv, refresh_token_iv),
       refresh_token_tag = COALESCE(:refreshTokenTag, refresh_token_tag),
       token_expires_at = :tokenExpiresAt,
       status = 'ACTIVE',
       version = version + 1,
       lease_token = NULL,
       lease_expires_at = NULL,
       quarantined_at = NULL,
       quarantine_reason = NULL,
       updated_at = :nowIso
   WHERE id = :credentialId
     AND workspace_id = :workspaceId
     AND status = 'REFRESHING'
     AND lease_token = :leaseToken
     AND lease_epoch = :expectedLeaseEpoch
     AND version = :expectedVersion
     AND lease_expires_at > :nowIso;
   ```
   - **Canonical AAD Key-Rotation Rule:** `buildCanonicalAad` binds `keyVersion` (`aes-gcm-vault.ts#L29-L41`). If Google omits replacement `refreshToken` AND `vault.primaryKeyVersion !== leasedCredential.keyVersion`, the worker **MUST re-encrypt the decrypted `refreshTokenBuffer` under `vault.primaryKeyVersion`** before calling `commitRefreshedTokens`, guaranteeing all ciphertext columns match `key_version`.
   - **Zero-Row Classification (`changes === 0` inside same TX):**
     - Row `id` deleted (replaced by reconnect new `credId`) -> returns `{ committed: false, reason: 'SUPERSEDED_BY_RECONNECT' }` (**never** queries/touches replacement row!).
     - Row `status` is `'PENDING_REVOCATION'` or `'REVOKED'` -> returns `{ committed: false, reason: 'SUPERSEDED_BY_REVOCATION' }`.
     - Row `lease_epoch > expectedLeaseEpoch` or `status === 'ACTIVE'` (successor took over and/or committed) -> returns `{ committed: false, reason: 'STALE_WORKER_SUPERSEDED_BY_SUCCESSOR' }`.
     - Row still carries caller's own expired lease (`lease_token === heldLeaseToken && lease_epoch === expectedLeaseEpoch && version === expectedVersion && lease_expires_at <= nowIso`) -> returns `{ committed: false, reason: 'LEASE_EXPIRED_UNCLAIMED' }`.

4. **`markRefreshDesyncQuarantine({ credentialId, workspaceId, heldLeaseToken, expectedLeaseEpoch, expectedVersion, quarantineReason })` (`TX.immediate`) — `P4-PLAN-03` Hardened Fence:**
   ```sql
   UPDATE oauth_credentials
   SET status = 'REFRESH_DESYNC_QUARANTINE',
       lease_token = NULL,
       lease_expires_at = NULL,
       quarantined_at = :nowIso,
       quarantine_reason = :quarantineReason,
       version = version + 1,
       updated_at = :nowIso
   WHERE id = :credentialId
     AND workspace_id = :workspaceId
     AND status = 'REFRESHING'
     AND lease_token = :heldLeaseToken
     AND lease_epoch = :expectedLeaseEpoch
     AND version = :expectedVersion;
   ```
   - **Invariant (`P4-PLAN-03`):** **Zero `'ACTIVE'` fallback!** If Worker B already took over (`lease_epoch > expectedLeaseEpoch`) or already committed (`status = 'ACTIVE'`, `version > expectedVersion`), OR `/disconnect` flipped `PENDING_REVOCATION`, OR `/callback` deleted the old row, `changes === 0` is returned and **Worker B's credential is 100% untouched**. The stale worker logs `REFRESH_STALE_WORKER_FENCED`, zeroes buffers, and exits cleanly. Only when **no successor took over** (expired in place OR **Class 3** ambiguous post-dispatch failure while Worker A still holds its lease) does `markRefreshDesyncQuarantine` transition to `'REFRESH_DESYNC_QUARANTINE'` (`changes === 1`).

5. **3-Class Refresh Failure Transitions (`TX.immediate`) — `P4-PLAN-02` Explicit Handling:**
   All methods require exact 6-field fence (`WHERE id = :credentialId AND workspace_id = :workspaceId AND status = 'REFRESHING' AND lease_token = :heldLeaseToken AND lease_epoch = :expectedLeaseEpoch AND version = :expectedVersion`). `changes === 0` -> zero-side-effect stale exit.
   - **Class 1 (Pre-Dispatch Failure: `abortSignal` pre-aborted before `fetchImpl`, `OAuthClientValidationError`, `OAuthClientConfigurationError`):** Call `releaseRefreshLeaseToActive(...)` -> resets `status = 'ACTIVE'`, `lease_token = NULL`, `lease_expires_at = NULL`, `version = version + 1` (if `OAuthClientConfigurationError` in prod, worker also records sanitized alert and skips rapid tight-loop polling).
   - **Class 2 (Confirmed Provider Rejection Without Rotation):**
     - `HTTP 429` (`OAuthProviderRateLimitError`) / explicit `HTTP 503 Service Unavailable`: `releaseRefreshLeaseToActive(...)` + apply jittered cooldown / `Retry-After` in-memory guard in `CredentialRefreshWorker` so worker does not spin.
     - `HTTP 400 invalid_grant` (`OAuthTokenGrantInvalidError`): `markCredentialExpiredOnInvalidGrant(...)` -> sets `status = 'EXPIRED'`, `lease_token = NULL`, `lease_expires_at = NULL`, `quarantined_at = :nowIso`, `quarantine_reason = 'OAUTH_INVALID_GRANT_REAUTH_REQUIRED'`, `version = version + 1`.
     - `HTTP 401/403` (`OAuthProviderAuthError` — e.g., bad client secret): `markRefreshDesyncQuarantine(..., 'OAUTH_CLIENT_MISCONFIGURED')` to halt automated retries and alert operator.
   - **Class 3 (Ambiguous Post-Dispatch Outcome: `OAuthProviderTimeoutError`, `'OAUTH_PROVIDER_NETWORK_ERROR'`, `HTTP 502`/`504`, `HTTP 200` `OAuthResponseValidationError`):** Call `markRefreshDesyncQuarantine(..., 'REFRESH_AMBIGUOUS_FAILURE')` immediately! Never release back to `'ACTIVE'` and never retry an old potentially rotated RTR refresh token.

6. **`initiateRevocation` (`POST /v1/social/accounts/:accountId/disconnect`) & `rearmRevocationRetry` (`POST /v1/social/accounts/:accountId/revocation-retry`) (`TX.immediate`):**
   - `initiateRevocation({ accountId, workspaceId, actorId })`:
     - Account missing -> `SocialAccountNotFoundError` (`404`).
     - Credential missing -> updates `social_accounts.status = 'DISCONNECTED'`, returns `{ state: 'NO_CREDENTIAL', provider: account.provider }`.
     - `cred.status === 'REVOKED'` -> updates `social_accounts.status = 'DISCONNECTED'`, returns `{ state: 'ALREADY_REVOKED', credentialId: cred.id, provider: account.provider }` (HTTP `200`).
     - `cred.status === 'PENDING_REVOCATION'` -> idempotent **no-op** returning `{ state: 'PENDING_REVOCATION', credentialId: cred.id, provider: account.provider }` (HTTP `202`). *(Zero `{ forceLocalFinalize }`; zero retry reset via `social:write`.)*
     - `cred.status IN ('ACTIVE', 'REFRESHING', 'EXPIRED', 'REFRESH_DESYNC_QUARANTINE')`: transitions `oauth_credentials` to `status = 'PENDING_REVOCATION'`, clears `lease_token = NULL`, `lease_expires_at = NULL`, sets `revocation_requested_at = :nowIso`, `revocation_requested_by = :actorId`, `revocation_attempts = 0`, `revocation_next_attempt_at = :nowIso`, clears `quarantined_at`/`quarantine_reason`, increments `version = version + 1`; sets `social_accounts.status = 'DISCONNECTED'` -> returns `{ state: 'INITIATED', credentialId: cred.id, provider: account.provider }` (HTTP `202`).
   - `rearmRevocationRetry({ accountId, workspaceId })` (**strictly `['social:write', 'worker:manage']`**):
     - Only valid when `cred.status === 'PENDING_REVOCATION'`: resets `revocation_attempts = 0`, `revocation_next_attempt_at = :nowIso`, `quarantined_at = NULL`, `quarantine_reason = NULL`, `lease_token = NULL`, `lease_expires_at = NULL`, `version = version + 1` so the durable daemon re-attempts **remote provider `/revoke`** cleanly (never bypasses provider revocation!).

7. **Durable Revocation Worker Transactions (`acquireRevocationLease`, `completeRevocationCAS`, `scheduleRevocationRetryOrExhaust`) — `P4-PLAN-06` Hardened:**
   - **`acquireRevocationLease({ credentialId, workspaceId, leaseDurationMs, maxAttempts })` (`TX.immediate`):**
     ```sql
     UPDATE oauth_credentials
     SET lease_token = :leaseToken,
         lease_epoch = lease_epoch + 1,
         lease_expires_at = :leaseExpiresAt,
         version = version + 1,
         updated_at = :nowIso
     WHERE id = :credentialId
       AND workspace_id = :workspaceId
       AND status = 'PENDING_REVOCATION'
       AND revocation_attempts < :maxAttempts
       AND (revocation_next_attempt_at IS NULL OR revocation_next_attempt_at <= :nowIso)
       AND (lease_token IS NULL OR lease_expires_at <= :nowIso);
     ```
     Notice: `acquireRevocationLease` increments **both `lease_epoch` AND `version`** atomically, capturing the post-claim `(leaseToken, leaseEpoch, version)` and decrypting token material before closing the TX.
   - **Pre-Flight Check before External HTTP `/revoke`:** Worker asserts retrieved row `status === 'PENDING_REVOCATION'`.
   - **`completeRevocationCAS` (`TX.immediate`, post provider call):**
     ```sql
     UPDATE oauth_credentials
     SET status = 'REVOKED',
         revoked_at = :nowIso,
         encrypted_access_token = 'REVOKED',
         access_token_iv = 'REVOKED',
         access_token_tag = 'REVOKED',
         encrypted_refresh_token = NULL,
         refresh_token_iv = NULL,
         refresh_token_tag = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         quarantined_at = NULL,
         quarantine_reason = NULL,
         version = version + 1,
         updated_at = :nowIso
     WHERE id = :credentialId
       AND workspace_id = :workspaceId
       AND status = 'PENDING_REVOCATION'
       AND lease_token = :heldLeaseToken
       AND lease_epoch = :expectedLeaseEpoch
       AND version = :expectedVersion
       AND lease_expires_at > :nowIso;
     ```
     - If `changes === 1`: inserts permanent `credential_revocation_reconciliations` row **inside the exact same TX** (`target_version = :expectedVersion`, `actual_version = :expectedVersion + 1`, `outcome = providerStatus === 'ALREADY_INVALID_OR_REVOKED' ? 'REVOCATION_ALREADY_REVOKED' : 'REVOCATION_COMPLETED'`, `actor_type = 'SYSTEM'`, `actor_id = 'SYSTEM:worker:revocation_daemon'`, `details = JSON.stringify({ providerRevocationSupported, remoteRevoked, tokenRemainsActiveUntilExpiry, status: providerStatus, requestedBy, attempts })`).
     - If `changes === 0`: another revocation lease / completion won; logs `REVOCATION_STALE_WORKER_FENCED`, discards decrypted buffer, exits cleanly without duplicate audit row.
   - **`scheduleRevocationRetryOrExhaust` (`TX.immediate`) — Full Ownership Fence Added (`P4-PLAN-06`):**
     ```sql
     UPDATE oauth_credentials
     SET revocation_attempts = revocation_attempts + 1,
         revocation_next_attempt_at = :nextAttemptAtOrNull,
         quarantined_at = :quarantinedAtOrNull,
         quarantine_reason = :quarantineReasonCodeOrNull,
         lease_token = NULL,
         lease_expires_at = NULL,
         version = version + 1,
         updated_at = :nowIso
     WHERE id = :credentialId
       AND workspace_id = :workspaceId
       AND status = 'PENDING_REVOCATION'
       AND lease_token = :heldLeaseToken
       AND lease_epoch = :expectedLeaseEpoch
       AND version = :expectedVersion;
     ```
     - If `changes === 0`: stale worker or superseded revocation -> logs `REVOCATION_STALE_WORKER_FENCED` and exits cleanly with zero audit write!
     - If `changes === 1` AND retry exhausted (`nextAttemptAt === null`) inside **same TX**: inscribes `credential_revocation_reconciliations` row (`outcome = 'REVOCATION_PROVIDER_ERROR_QUARANTINED'`, `actor_type = 'SYSTEM'`, `actor_id = 'SYSTEM:worker:revocation_daemon'`, secret-free `details` with `providerRevocationSupported`, `remoteRevoked: false`, `reasonCode`).
     - If `OAuthClientConfigurationError`: sets `quarantine_reason = 'OAUTH_CLIENT_MISCONFIGURED'`, schedules bounded retry backoff (or quarantines once attempts exhaust) without clearing `PENDING_REVOCATION` lockout.

8. **Strict Reconnect Lockout in `/v1/social/:provider/callback` (`apps/api/src/routes/v1/social.ts#L716-L765`):**
   - Reads `SELECT id, version, status FROM oauth_credentials WHERE social_account_id = ? AND workspace_id = ?` inside `persistTx.immediate()`:
   - If `existingCred && existingCred.status === 'PENDING_REVOCATION'` -> throws `OAuthRevocationInProgressError` -> rolls back TX cleanly (no delete, no audit write) -> returns **HTTP `409 Conflict` (`OAUTH_REVOCATION_IN_PROGRESS`)**.
   - Optional `socialAccountId` query hint on `/authorize` (`social:write`) checks matching `(socialAccountId, workspaceId)` and fails fast with `409` prior to PKCE/state minting if `PENDING_REVOCATION`.

---

## 6. Lease Fencing and Concurrency Strategy (9-Scenario Proof Matrix)

Asymmetric timeouts enforce `SOCIAL_OAUTH_TIMEOUT_MS = 10_000` << `SOCIAL_REFRESH_LEASE_DURATION_MS = 60_000` (`50s` safety buffer).

| # | Concurrent / Failure Scenario | Exact Fenced Behavior & Outcome |
|---|---|---|
| 1 | **Two workers refresh the same credential** | `acquireRefreshLease` in `BEGIN IMMEDIATE` gives Winner `changes = 1` (`status = 'REFRESHING'`, `L1`, `epoch = 1`, `v = 2`); Loser sees `changes = 0` -> zero duplicate HTTP refresh calls. |
| 2 | **Lease expiration / slow HTTP timeout (`10s` AbortController vs `60s` lease)** | If `executeOAuthHttpRequest` hits `10s` (`OAuthProviderTimeoutError`), **Class 3** ambiguous post-dispatch handler calls strictly-fenced `markRefreshDesyncQuarantine(L1, epoch=1, v=2)` -> `REFRESH_DESYNC_QUARANTINE`. If GC pause delays JS past `60s` after HTTP `200`, `commitRefreshedTokens` fails `lease_expires_at > :nowIso` (`changes = 0`). |
| 3 | **Stale worker returns after successor takes over / commits (`P4-PLAN-03`)** | Worker B takes over expired `L1` with `L2` (`epoch = 2`, `v = 3`) and/or commits `'ACTIVE'` (`v = 4`). Stale Worker A fails `commitRefreshedTokens(L1, epoch=1, v=2)` (`changes = 0`) -> calls `markRefreshDesyncQuarantine(L1, epoch=1, v=2)` -> **ALSO returns `changes = 0`** because `status`, `lease_token`, `lease_epoch`, and `version` no longer match `L1`! **Worker B's credential is never touched.** |
| 4 | **Provider RTR succeeds, local CAS fails (`changes === 0` unclaimed expiry)** | When `L1` expired in place with no successor (`lease_epoch === expectedLeaseEpoch`), `markRefreshDesyncQuarantine(L1, epoch=1, v=2)` transitions (`changes = 1`) to `'REFRESH_DESYNC_QUARANTINE'`. |
| 5 | **Simultaneous refresh and `/disconnect`** | `/disconnect` sets `PENDING_REVOCATION`, `lease_token = NULL`, `version++`. Returning refresh fails `commitRefreshedTokens` AND `markRefreshDesyncQuarantine` (`status !== 'REFRESHING'`), never overwriting `PENDING_REVOCATION`. Revocation daemon then revokes full provider grant cleanly. |
| 6 | **Reconnect via `/callback` during `PENDING_REVOCATION`** | `persistTx.immediate()` detects `existingCred.status === 'PENDING_REVOCATION'`, rolls back without deleting credential or writing audit row, returns `409 OAUTH_REVOCATION_IN_PROGRESS`. Reconnect succeeds only after daemon commits `'REVOKED'`. |
| 7 | **Process crash / `SIGKILL` at every transition** | • Pre-HTTP crash: expired `REFRESHING` lease recovered via `lease_epoch + 1` takeover.<br>• Crash during HTTP refresh: on restart after `60s` lease expiry, takeover runs refresh (or gets `invalid_grant` -> `'EXPIRED'`).<br>• Crash during `PENDING_REVOCATION` after Google `/revoke` `200`: restarted daemon re-runs `/revoke` -> Google returns `400 invalid_token` -> `'ALREADY_INVALID_OR_REVOKED'` -> `'REVOKED'` + `'REVOCATION_ALREADY_REVOKED'` audit row (`100%` crash-idempotent). |
| 8 | **Duplicate scheduler execution / shutdown drain (`P4-PLAN-08`)** | Cross-process `DatabaseProcessLeaseManager` + per-worker `isTicking` mutex prevent duplicate sweeps; cooperative `AbortController` propagates shutdown immediately into active ticks during bounded `WORKER_SHUTDOWN_TIMEOUT_MS = 10_000` drain prior to `dbInstance.close()`. |
| 9 | **`SQLITE_BUSY` lock contention** | `WAL` + `busy_timeout = 5000`, zero network inside SQLite TXs, plus 3-attempt jittered retry (`25ms..150ms`) around pre-commit transaction entry. |

---

## 7. Provider-Specific Refresh and Revocation Differences (`VERIFIED FACTS`)

| Concern | YouTube (`YOUTUBE`) | LinkedIn (`LINKEDIN`) |
|---|---|---|
| **Refresh Token Flow** | `POST oauth2.googleapis.com/token`. Often omits `refreshToken` on refresh -> `COALESCE` preserves stored token (re-encrypted under `vault.primaryKeyVersion` if keyVersion changed). `invalid_grant` -> `EXPIRED`. | `POST linkedin.com/oauth/v2/accessToken`. Refreshless standard OIDC accounts (`encrypted_refresh_token IS NULL`) are skipped by `listDueForRefresh` and marked `EXPIRED` when `token_expires_at <= now`. |
| **Revocation Flow & Disclosure (`P4-PLAN-06`)** | `POST oauth2.googleapis.com/revoke` (form body `token=`, preferring `refreshToken` else `accessToken`). `200` -> `providerRevocationSupported: true, remoteRevoked: true`; `400 invalid_token` -> `providerRevocationSupported: true, remoteRevoked: true (ALREADY_INVALID_OR_REVOKED)`. | **No RFC 7009 endpoint.** `LinkedInOAuthClient.revokeToken` runs 0 HTTP calls returning `PROVIDER_REVOCATION_UNSUPPORTED`. Commits local `'REVOKED'` + cryptographic erasure, and explicitly sets **`providerRevocationSupported: false, remoteRevoked: false, tokenRemainsActiveUntilExpiry: true`** in API & audit payloads. |

---

## 8. Failure Recovery and Reconciliation

1. **Revocation Bounded Retry (`maxAttempts = 5`):**
   - `OAuthProviderRateLimitError` (`429`) respects `Retry-After` `[1s..300s]`; transient `OAuthProviderTimeoutError` / `OAuthProviderUnavailableError` uses jittered backoff (`5s, 15s, 45s, 120s`).
   - `OAuthClientConfigurationError`: deterministic retry backoff with `quarantineReasonCode = 'OAUTH_CLIENT_MISCONFIGURED'` once exhausted (retaining `PENDING_REVOCATION` lockout).
   - Retry Exhaustion (`attempts >= 5`): sets `revocation_next_attempt_at = NULL` (halts polling churn), sets `quarantine_reason = 'REVOCATION_RETRY_EXHAUSTED'`, writes `'REVOCATION_PROVIDER_ERROR_QUARANTINED'` audit row (`actor_type = 'SYSTEM'`), keeps `status = 'PENDING_REVOCATION'` lockout (`D-02`).
2. **Operator Recovery Paths:**
   - **Exhausted `PENDING_REVOCATION`:** After fixing config/network/provider issues, operator (`['social:write', 'worker:manage']`) calls `POST /v1/social/accounts/:accountId/revocation-retry` to re-arm automatic **remote `/revoke`** execution cleanly. No `{ forceLocalFinalize }` shortcut exists (`D-02`).
   - **`EXPIRED` / `REFRESH_DESYNC_QUARANTINE`:** Operator re-authorizes via `/authorize` -> `/callback`.

---

## 9. Security, RBAC, Production Parity & Shutdown Drain Analysis

### 9.1 RBAC & Workspace Permission Matrix (`P4-PLAN-05`)

Verified from `apps/api/src/security/scopes.ts` & `apps/api/src/security/authenticators/api-key-authenticator.ts`:
- **`ApiKeyAuthenticator` Update:** Add `'social:read'` to `READONLY_SCOPES` and `'social:read'`, `'social:write'` to `OPERATOR_SCOPES` (while `ADMIN` holds `['*']`).

| Endpoint / Action | Required Scope(s) | Ordinary User (`social:*`) Access | Operator Recovery (`worker:*`) Isolation & DTO Contract |
|---|---|---|---|
| `GET /v1/social/accounts?workspaceId=...` | `['social:read']` | Allowed (`READONLY`, `OPERATOR`, `ADMIN`) | Workspace-scoped; returns **zero secrets**, **zero ciphertexts/IV/tags**, explicit `providerRevocationSupported` / `remoteRevoked` status, and closed enum `quarantineReasonCode` (`'OAUTH_INVALID_GRANT_REAUTH_REQUIRED' \| 'REFRESH_DESYNC_CONFLICT' \| 'REFRESH_AMBIGUOUS_FAILURE' \| 'REVOCATION_RETRY_EXHAUSTED' \| 'OAUTH_CLIENT_MISCONFIGURED' \| null`). |
| `GET /v1/social/:provider/authorize` | `['social:write']` | Allowed (`OPERATOR`, `ADMIN`) | Optional `socialAccountId` query fails fast `409` if `PENDING_REVOCATION`. |
| `GET /v1/social/:provider/callback` | Browser Session Cookie + Signed HMAC State (`statePayload.userId`) | N/A (Google/LinkedIn redirect) | Preserves Phase 2/3 cookie+HMAC binding (no `x-api-key` header sent by browser redirect); rejects `PENDING_REVOCATION` inside `persistTx.immediate()` with `409 OAUTH_REVOCATION_IN_PROGRESS`. |
| `POST /v1/social/accounts/:accountId/disconnect` | `['social:write']` | Allowed (`OPERATOR`, `ADMIN`) | Body `{ workspaceId }` ONLY (no `{ forceLocalFinalize }` or `{ retry }` flags!). Initiates `PENDING_REVOCATION` idempotently; returns `{ success, state, credentialId, provider, providerRevocationSupported, remoteRevoked }`. |
| `POST /v1/social/accounts/:accountId/revocation-retry` | `['social:write', 'worker:manage']` | **403 FORBIDDEN** if key lacks `worker:manage` | Operator-only endpoint re-arming `revocation_attempts = 0` on retry-exhausted `PENDING_REVOCATION` rows so daemon retries remote `/revoke`. |
| `GET /v1/social/accounts/:accountId/reconciliations?workspaceId=...` | `['social:read', 'worker:read']` | **403 FORBIDDEN** if key lacks `worker:read` | Operator-only audit inspection of `credential_revocation_reconciliations` (secret-free sanitized JSON `details`). |

### 9.2 Production Environment Parity (`P4-PLAN-07`)
- Both `apps/api/src/launcher.ts` and `apps/worker/src/index.ts` compute:
  `const effectiveIsProduction = workerConfig.NODE_ENV === 'production' || process.env.NODE_ENV === 'production';`
- **Lazy Vault & Provider Client Resolution:** To preserve `Suites 36, 68A, 69` (which boot `createUnifiedLauncher` / `createStandaloneWorker` without `INFLOURA_CREDENTIAL_VAULT_KEY`), lifecycle ticks resolve `Aes256GcmVault` and `createOAuthPlatformClient(provider, { config: { nodeEnv: effectiveIsProduction ? 'production' : workerConfig.NODE_ENV } })` **lazily when non-zero due rows exist**, never minting `crypto.randomBytes(32)` or accepting test seams/mocks whenever `effectiveIsProduction` is true. If `effectiveIsProduction` is true and an active/pending social row exists without a valid vault key or provider credentials, the worker fails closed explicitly and logs sanitized configuration diagnostics.

### 9.3 Cooperative Bounded Shutdown Drain (`P4-PLAN-08`)
- Both `apps/api/src/launcher.ts` and `apps/worker/src/index.ts` maintain a shared lifecycle shutdown `AbortController`. When `stop()` starts, timers clear, `shutdownController.abort()` signals active `refreshWorker` and `revocationWorker` HTTP calls (`executeOAuthHttpRequest` abort listener), and `Promise.allSettled([outboxWorker.drain(ms), refreshWorker.drain(ms), revocationWorker.drain(ms)])` runs within **`WORKER_SHUTDOWN_TIMEOUT_MS = 10_000`** prior to releasing `DatabaseProcessLeaseManager` and closing `dbInstance`.
- **Honest Cancellation Caveat:** Arbitrary OS TCP/socket I/O or a custom test `fetchImpl` that ignores `AbortSignal` cannot always be forcibly terminated instantaneously; therefore `drain()` enforces bounded timeout (`WORKER_SHUTDOWN_TIMEOUT_MS`) and if any worker remains un-drained, retains the SQLite process lease, sets `DRAIN_TIMED_OUT`, and refuses `dbInstance.close()` (matching `launcher.ts#L492-L505`).

---

## 10. Exact Proposed Implementation Footprint (`19` Files Total)

### New Files (`5`)
1. `packages/tools/src/social/lifecycle/types.ts` — Lifecycle config bounds, `QuarantineReasonCode`, safe DTO & result contracts.
2. `packages/tools/src/social/lifecycle/credential-refresh-lease-manager.ts` — Fenced `refreshCredentialById` with 3-class failure routing & canonical AAD key-rotation re-encryption.
3. `packages/tools/src/social/lifecycle/credential-refresh-worker.ts` — Polling daemon (`start`, `stop`, `tick`, `drain` w/ shutdown `AbortSignal`, `isStalled`, `getLastPollAt`) + 429 cooldown + refreshless expired sweep.
4. `packages/tools/src/social/lifecycle/credential-revocation-worker.ts` — Polling daemon enforcing `acquireRevocationLease` -> pre-flight check -> `/revoke` -> `completeRevocationCAS` / fenced `scheduleRevocationRetryOrExhaust`.
5. `packages/tools/test/social/test-step60-credential-lifecycle.ts` — Offline deterministic **Suite 83** (`21` test cases `TC-01`–`TC-21`).

### Modified Files (`14`)
*(Phase 1 `packages/database/src/migrations/step5d-social-migration.ts` is **NOT modified**.)*
1. `packages/schemas/src/social.ts` — `QuarantineReasonCodeSchema`, `SocialAccountSummarySchema`, strict `{ workspaceId }` `DisconnectSocialAccountBodySchema`, additive optional fields on `OAuthCredentialRecordSchema`.
2. `packages/database/src/schema/social.ts` — Reflect 6 additive nullable/defaulted columns on Drizzle `oauthCredentials`.
3. `packages/database/src/client.ts` — Implement & export `migrateSocialIntegrationsPhase4(sqlite)` (`export * from './client.js'` already re-exports it in `packages/database/src/index.ts#L5`), invoke immediately after `migrateSocialIntegrations(sqlite)` inside `initializeSchema()` (`client.ts#L1008`).
4. `packages/database/src/interfaces/social.interface.ts` — Extend `ICredentialVaultRepository` with fenced Phase 4 methods.
5. `packages/database/src/repositories/credential-vault.repository.ts` — Implement synchronous `TX.immediate()` CAS + lease/epoch/version fencing + `SQLITE_BUSY` retry wrapper + cryptographic erasure.
6. `packages/tools/src/social/oauth/errors.ts` — Add `OAuthRevocationInProgressError` (`409`), `OAuthCredentialLeaseConflictError`, `OAuthRefreshDesyncQuarantineError`, and register Phase 4 route error codes in `APPROVED_OAUTH_ERROR_REGISTRY`.
7. `packages/tools/src/index.ts` — Export Phase 4 lifecycle managers/workers, types, and errors.
8. `apps/api/src/security/authenticators/api-key-authenticator.ts` — Grant `'social:read'` in `READONLY_SCOPES` and `'social:read'`, `'social:write'` in `OPERATOR_SCOPES` (exact repository path verified; `apps/api/src/auth/` does not exist).
9. `apps/api/src/routes/v1/social.ts` — Ensure internal fallback DB (`#L137`) runs `initializeSchema(dbInstance)`, enforce `PENDING_REVOCATION` `409` lockout in `/callback` (and optional `/authorize`), and mount `/social/accounts`, `/social/accounts/:accountId/disconnect`, `/social/accounts/:accountId/revocation-retry`, `/social/accounts/:accountId/reconciliations` with exact RBAC.
10. `apps/api/src/config/worker-config.ts` — Add `D-03` social lifecycle defaults (`SOCIAL_LIFECYCLE_POLL_INTERVAL_MS = 30_000`, `SOCIAL_REFRESH_WINDOW_MS = 900_000`, `SOCIAL_REFRESH_LEASE_DURATION_MS = 60_000`, `SOCIAL_OAUTH_TIMEOUT_MS = 10_000`, `SOCIAL_REVOCATION_MAX_ATTEMPTS = 5`).
11. `apps/worker/src/config.ts` — Mirror **identical** `WorkerConfigSchema` social lifecycle fields & bounds to preserve Step 68A TC-3 dual-worker schema parity.
12. `apps/api/src/launcher.ts` — Wire `CredentialRefreshWorker` + `CredentialRevocationWorker` with `effectiveIsProduction`, `heartbeatService`, `processLeaseManager.onFenced`, startup rollback, and bounded concurrent `drain(10_000)` via `AbortController`.
13. `apps/worker/src/index.ts` — Mirror Topology B standalone daemon wiring identically.
14. `scripts/run-all-tests.ts` — Register **Suite 83**.

---

## 11. Test Plan and Acceptance Criteria

### 11.1 Planned Suite 83 Test Cases (`test-step60-credential-lifecycle.ts`, Distinct from Assertion Counts)
1. **TC-01 — Proactive Refresh Eligibility & Commit:** `< 15m` token triggers refresh lease -> external mock -> `commitRefreshedTokens` -> `ACTIVE` & new token usable by `SocialCredentialResolver`.
2. **TC-02 — Refresh Eligibility Boundaries & LinkedIn Skip:** `> 15m` token skipped (`0` HTTP); LinkedIn `encrypted_refresh_token = NULL` skipped for refresh and lapsed timestamp marks `EXPIRED`.
3. **TC-03 — Concurrent Refresh Mutual Exclusion:** Simultaneous `acquireRefreshLease` calls yield `1` winner, `0` duplicate HTTP calls.
4. **TC-04 — Lease Expiration & Unclaimed Expiry Desync Quarantine:** Worker A hangs past lease expiry while no successor claims lease -> `commitRefreshedTokens` fails `lease_expires_at > nowIso` -> `markRefreshDesyncQuarantine` succeeds (`changes = 1`) -> `REFRESH_DESYNC_QUARANTINE`.
5. **TC-05 — Stale Worker Blocked After Successor Takeover (`P4-PLAN-03`):** Worker B takes over expired `L1` (`L2, epoch = 2`) and commits `'ACTIVE'` `(A2, R2)` -> stale Worker A returning with `L1` fails `commitRefreshedTokens` AND `markRefreshDesyncQuarantine` (`changes = 0`) -> **Worker B's `'ACTIVE'` `(A2, R2)` stays intact & usable by `SocialCredentialResolver`!**
6. **TC-06 — Stale Worker Blocked While Successor Lease Active (`P4-PLAN-03`):** Worker B holds active `L2` (`epoch = 2`, `'REFRESHING'`) -> stale Worker A fails both CAS updates (`changes = 0`), never corrupting `L2`.
7. **TC-07 — 3-Class Refresh Failure Matrix (`P4-PLAN-02`):** Pre-dispatch abort/validation cleanly releases lease to `'ACTIVE'`; `HTTP 429` releases lease to `'ACTIVE'` with cooldown backoff; `OAuthTokenGrantInvalidError` -> `'EXPIRED'`; **ambiguous post-dispatch `OAuthProviderTimeoutError` / `OAUTH_PROVIDER_NETWORK_ERROR` / `HTTP 502` / `HTTP 200` `OAuthResponseValidationError` fail closed immediately to `'REFRESH_DESYNC_QUARANTINE'` with zero retries of old refresh token!**
8. **TC-08 — Google Omitted Refresh Token & Vault Key-Rotation AAD Parity:** Preserves `refreshToken` on omission; re-encrypts preserved `refreshToken` when `keyVersion: 1 -> 2` so subsequent decryptions pass GCM AAD verification.
9. **TC-09 — `HTTP 401/403` Client Rejection (`OAuthProviderAuthError`):** Quarantines cleanly with `quarantineReasonCode = 'OAUTH_CLIENT_MISCONFIGURED'`.
10. **TC-10 — YouTube Revocation & Crash Replay Idempotency:** `/disconnect` -> `PENDING_REVOCATION` (`202`) -> Google `200` OR crash replay `400 invalid_token` -> cryptographic erasure -> `REVOKED` + same-TX permanent audit row (`REVOCATION_COMPLETED` / `REVOCATION_ALREADY_REVOKED`, `providerRevocationSupported: true, remoteRevoked: true`).
11. **TC-11 — LinkedIn Revocation & Non-Remote Disclosure (`P4-PLAN-06`):** Zero HTTP calls -> `REVOKED` + cryptographic erasure + API/audit payloads assert **`providerRevocationSupported: false, remoteRevoked: false, tokenRemainsActiveUntilExpiry: true`**.
12. **TC-12 — Simultaneous Refresh & Revocation Race Guard:** Refresh in flight when `/disconnect` marks `PENDING_REVOCATION` -> returning refresh returns `SUPERSEDED_BY_REVOCATION` cleanly (`0` quarantine overwrite).
13. **TC-13 — Strict Reconnect Lockout & Zero Bypass (`P4-PLAN-01`):** `/callback` while `PENDING_REVOCATION` returns `409 OAUTH_REVOCATION_IN_PROGRESS`; rejects unknown `{ forceLocalFinalize: true }` fields; allows reconnect only once `REVOKED`.
14. **TC-14 — Fenced Revocation Retry Exhaustion & Stale-Worker Safety (`P4-PLAN-06`):** `5` transient `503` failures exhaust `maxAttempts`, stop polling (`revocation_next_attempt_at = NULL`), retain `PENDING_REVOCATION` lockout, write `'REVOCATION_PROVIDER_ERROR_QUARANTINED'` audit row surviving `social_accounts` deletion; stale revocation worker failing `scheduleRevocationRetryOrExhaust` sees `changes = 0`.
15. **TC-15 — Operator `revocation-retry` Recovery & Restart Survival:** After repair, `POST /social/accounts/:id/revocation-retry` (`['social:write', 'worker:manage']`) resets counters cleanly and restarted daemon completes remote `/revoke` -> `REVOKED`.
16. **TC-16 — Multi-Tenant Isolation & Secret Scrubbing:** Cross-workspace mutations fail (`404`); injected secrets inside provider 503 bodies never appear in logs, API JSON, DB columns, or audit `details`.
17. **TC-17 — Migration Test: Fresh DB Initialization (`P4-PLAN-04`):** `initializeSchema` initializes Phase 1 tables/indexes + all 6 Phase 4 columns & index cleanly.
18. **TC-18 — Migration Test: Existing Pre-Phase-4 DB Upgrade (`P4-PLAN-04`):** DB populated using legacy `migrateSocialIntegrations` + pre-Phase-4 rows upgrades via `migrateSocialIntegrationsPhase4` with `revocation_attempts = 0` (`COALESCE`), `NULL` timestamps, Phase 1 FKs intact, and raw `social.ts` `INSERT` compatibility preserved.
19. **TC-19 — Migration Test: Repeated Idempotency, `autoInitSchema: false` Direct Path & Failure Rollback (`P4-PLAN-04`):** Running `migrateSocialIntegrationsPhase4` multiple times is a safe no-op; `TX.immediate()` rolls back atomically on injected failure without half-migrated columns/indexes.
20. **TC-20 — Cooperative Shutdown Drain & `effectiveIsProduction` Lazy Vault Guard (`P4-PLAN-07`, `P4-PLAN-08`):** Shutdown `AbortController` drains active workers within `10_000ms` before closing DB; signal-ignoring fetch timeout retains process lease & leaves DB unclosed (`DRAIN_TIMED_OUT`); `workerConfig.NODE_ENV = 'production'` fails closed cleanly on lazy vault initialization when social rows exist without vault key, while `Suites 36, 68A, 69` compatibility holds when no social rows/keys are active.
21. **TC-21 — Strict RBAC Matrix & DTO Hygiene (`P4-PLAN-05`):** Enforces `READONLY` (`social:read` allowed on `/accounts`, `403` on `/disconnect`, `/revocation-retry`, `/reconciliations`), `OPERATOR` (`social:read/write` + `worker:read/manage`), custom `social:write`-only key (`403` on `/revocation-retry`), `social:read`-only key (`403` on `/reconciliations`), closed-enum `quarantineReasonCode`, and zero ciphertexts in API DTOs.

### 11.2 Pre-Closure Verification Criteria
- `tsc --noEmit` exits `0` across `schemas`, `database`, `tools`, `api`, `worker`; `pnpm -r run build` succeeds cleanly.
- `Suite 83` (`21/21` cases) + `Suites 77–82` + `Suites 36, 68A, 69` pass `100%`, and full `scripts/run-all-tests.ts` passes (`83/83` suites) when executed for implementation sign-off.

---

## 12. Migration and Backward-Compatibility Analysis (`P4-PLAN-04`)

1. **Why Phase 1 `step5d-social-migration.ts` Must Not Be Modified:** `migrateSocialIntegrations(sqlite)` is an already-applied Phase 1 DDL baseline verified by `packages/database/src/test-step5d-phase1-migration.ts`. Adding Phase 4 schema evolution directly inside Phase 1 DDL risks conflating Phase 1 vs Phase 4 migration expectations.
2. **Additive Idempotent Function `migrateSocialIntegrationsPhase4(sqlite)`:**
   - Defined in `packages/database/src/client.ts` (automatically exported by `packages/database/src/index.ts#L5` via `export * from './client.js'`) matching existing `migrateStep70Unit5` (`client.ts#L1014-L1050`) and `migrateHermesUnit2BrandMemory` (`client.ts#L1140`).
   - Wrapped in `sqlite.transaction(() => ...).immediate()` (deterministic `BEGIN IMMEDIATE` write lock + transactional rollback on error).
   - Guards execution if `oauth_credentials` exists; checks `PRAGMA table_info(oauth_credentials)` for each missing column:
     - `revocation_attempts INTEGER NOT NULL DEFAULT 0`
     - `revocation_next_attempt_at TEXT`
     - `revocation_requested_at TEXT`
     - `revocation_requested_by TEXT`
     - `quarantined_at TEXT`
     - `quarantine_reason TEXT`
   - Executes safe idempotent legacy backfill: `UPDATE oauth_credentials SET revocation_attempts = COALESCE(revocation_attempts, 0) WHERE revocation_attempts IS NULL;`
   - Creates `CREATE INDEX IF NOT EXISTS oauth_credentials_revocation_due_idx ON oauth_credentials(status, revocation_next_attempt_at);`
3. **Initialization Path Registration:**
   - **Path 1 (`initializeSchema` in `client.ts#L1008`):** Calls `migrateSocialIntegrations(sqlite);` immediately followed by `migrateSocialIntegrationsPhase4(sqlite);` — covering `server.ts#L155`, `launcher.ts#L107`, `apps/worker/src/index.ts#L73`, and `social.ts#L137` fallback (updated to call `initializeSchema(dbInstance)` on internal fallback DB creation).
   - **Path 2 (Direct `migrateSocialIntegrations` + `autoInitSchema: false` callers):** Existing Phase 1/2/3 tests (`test-step5d-phase1-migration.ts`, `test-step58-oauth-identity.ts`) remain 100% compatible because all Phase 4 columns have safe SQL defaults (`DEFAULT 0` / `NULL`) and `social.ts` raw `INSERT INTO oauth_credentials` works unchanged; any `autoInitSchema: false` test/harness exercising Phase 4 columns invokes `migrateSocialIntegrationsPhase4(sqlite)` alongside `migrateSocialIntegrations(sqlite)`.

---

## 13. Cost and Dependency Analysis (`VERIFIED FACTS`)

- **Incremental External Service Cost:** **₹0** (local SQLite WAL, Node v24 native `fetch`/`AbortController`/`node:crypto`).
- **New NPM / Workspace Dependencies:** **0**.

---

## 14. Risks, Assumptions and Reconciled Owner Decisions

### 14.1 Assumptions (`ASSUMPTIONS`)
- Google `/revoke` accepts either `refresh_token` or active `access_token` for grant revocation and responds deterministically (`200` / `400 invalid_token`).
- Process-level `DatabaseProcessLeaseManager` plus row-level `(lease_token, lease_epoch, version)` CAS handles overlapping deployments safely.

### 14.2 Risks (`RISKS`)
1. **Lazy Vault `effectiveIsProduction` (`MEDIUM`):** Mitigated cleanly per `P4-PLAN-07`; non-social suites without keys keep passing while social credential operations in production fail closed unconditionally.
2. **Replacement Credential Collision (`LOW`):** `markRefreshDesyncQuarantine` targets strict `WHERE id = :credentialId ... AND status = 'REFRESHING' AND lease_token AND lease_epoch AND version` — never matching a successor's `'ACTIVE'` row or a new reconnected `credId`.
3. **Socket Stall Beyond AbortSignal (`LOW`):** Bounded `WORKER_SHUTDOWN_TIMEOUT_MS = 10_000` drain retains process lease and prevents `dbInstance.close()` on un-drained sockets (`P4-PLAN-08`).

### 14.3 Fixed Owner Decisions (`P4-PLAN-09` Reconciled)
1. **`D-01` — APPROVED WITH CONDITION:** Six additive durable columns (`revocation_attempts`, `revocation_next_attempt_at`, `revocation_requested_at`, `revocation_requested_by`, `quarantined_at`, `quarantine_reason`) added via `migrateSocialIntegrationsPhase4(sqlite)` (`TX.immediate()`, `PRAGMA table_info`, `COALESCE` backfill, dual path registration in Section 12).
2. **`D-02` — REJECTED:** `{ forceLocalFinalize: true }` is completely removed. `PENDING_REVOCATION` reconnect lockout (`409`) holds until remote provider revocation completes. Only `['social:write', 'worker:manage']` `/revocation-retry` re-arms automated remote retries.
3. **`D-03` — ACCEPTED:** `SOCIAL_LIFECYCLE_POLL_INTERVAL_MS = 30_000`, `SOCIAL_REFRESH_WINDOW_MS = 900_000`, `SOCIAL_REFRESH_LEASE_DURATION_MS = 60_000`, `SOCIAL_OAUTH_TIMEOUT_MS = 10_000`, `SOCIAL_REVOCATION_MAX_ATTEMPTS = 5`, verified against `provider-factory.ts` and `WorkerConfigSchema` parity bounds.
4. **`D-04` — DEFERRED:** YouTube/LinkedIn OAuth scopes unchanged in Phase 4; product-owner sign-off recorded as prerequisite before Step 6.

---

## 15. Explicit Exclusions (Not Part of Phase 4)

1. Step 6 publishing adapters (`YouTubeExecutionAdapter`, `LinkedInExecutionAdapter`, uploaders).
2. Changing YouTube/LinkedIn OAuth scopes (`D-04`).
3. Direct Meta/Instagram OAuth or changes to `InstaFlowClient`/`InstagramExecutionAdapter` (`INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK` preserved).
4. Frontend UI pages (`apps/web/**`).
5. Redis, external KMS, paid queues, or new dependencies.
6. Modifying Phase 1–3 contracts (`SocialCredentialResolver` remains read-only per-session).
