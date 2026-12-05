# INFLOURA — STEP 5D PHASE 3 IMPLEMENTATION PLAN

**Task ID:** `INFLOURA-STEP5D-PHASE3-PLAN-001`  
**Correction Task ID:** `INFLOURA-STEP5D-PHASE3-PLAN-REVISION-001`  
**Plan ID:** `INFLOURA-STEP5D-PHASE3-PLAN-001`  
**Phase:** Step 5D Phase 3 — OAuth Platform Clients & Step 6 Credential Resolution Boundary  
**Mode:** `/plan` — Strictly Planning & Specification Only (Zero Code Implemented)  
**Target Document:** `docs/architecture/step-5d-phase3-implementation-plan.md`  
**Baseline Architecture:** `docs/architecture/step-5d-reconstruction-architecture-plan.md` (Revision 2.0)  
**Prerequisite Phases:** Step 5D Phase 1 (CLOSED — PASS) & Step 5D Phase 2 (IMPLEMENTED & AUDITED — PASS WITH NON-BLOCKING CONCERNS)  
**Parent Audit Reference:** `docs/evaluations/step5d-phase3-plan-audit-001-report.md` (Findings F-01 through F-05 Resolved)  
**Date:** 2026-11-25  
**Revision:** 1.1  

---

## Document Revision History

| Revision | Date | Status | Summary of Changes |
| :---: | :---: | :--- | :--- |
| **1.0** | 2026-11-25 | Superseded | Initial Phase 3 implementation plan (`SHA-256: 634566...3DED`, 567 lines). Audited in `step5d-phase3-plan-audit-001-report.md` with findings F-01 through F-05. |
| **1.1** | 2026-11-25 | **Active Revision** | **Resolves all audit findings (F-01 through F-05):**<br>1. **F-01 (`authorizedFetch` Security):** Enforces exact normalized `parsed.origin` + empty `port` matching, strict `string \| URL` input (`parsed.href`), HTTP method allowlist, RFC 9110 header/CRLF validation, sensitive header prohibition (`authorization`, `proxy-authorization`, `cookie`, `cookie2`, `host`), forced `redirect: 'error'` + runtime 3xx check, per-request timeout, transport error scrubbing, active-call/post-disposal buffer cleanup across all failure paths, and `INTERNAL_TEST_SEAM_TOKEN`-gated non-production test seams.<br>2. **F-02 (Mock Isolation & Route Ordering):** Removes draft note, adds typed `platformNodeEnv` forwarding from `apps/api/src/server.ts` (updating footprint transparently to 12 files), enforces `client.isMock` / `options.mockProvider` production rejection across all 4 DI paths, and moves `resolvePlatformClient()` before state minting (`/authorize`) and before `consumeState()` (`/callback`) with explicit sanitized `500 OAUTH_PROVIDER_NOT_CONFIGURED` mapping.<br>3. **F-03 (Provider Schemas & Revocation Honesty):** Replaces `z.coerce.number()` with strict `z.number().finite().positive()` (blocking booleans/strings/`null`/`NaN`), requires non-empty `codeVerifier` on YouTube exchange & non-empty `token` on revoke, and renames LinkedIn status to `'PROVIDER_REVOCATION_UNSUPPORTED'` with clear distinction between provider revocation, local deletion, and Phase 4 reconciliation.<br>4. **F-04 (Suite 82 Expansion):** Expands Suite 82 from 18 to **24 deterministic offline tests** (projected monorepo total: **82 suites / 1,339 assertions**).<br>5. **F-05 (Type Narrowing & V8 String Realism):** Narrows concrete `LiveOAuthPlatformClient` literal types, checks `client.provider === provider` at runtime, and explicitly documents V8 immutable string GC lifetime limitations. |

---

## 1. Verified Current Baseline & Relevant Source References

### 1.1 Environment & Working Tree Baseline (Facts vs. Supplied Context)

1. **Directly Verified Toolchain:**
   - Node.js: `v24.18.0`
   - Package Manager: `pnpm@11.16.0` (declared in [`package.json#L6`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/package.json#L6))
   - TypeScript workspace configuration: `tsc -b` ([`package.json#L8-L9`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/package.json#L8-L9), [`packages/tools/tsconfig.json`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/tsconfig.json), [`apps/api/tsconfig.json`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/tsconfig.json))
   - Environment note: `git` CLI is not available on the default PowerShell `PATH` in this verification session, and the root test suite was intentionally not re-run during planning.

2. **Supplied & Prior-Audit Baseline (Preserved Unmodified):**
   - Active Branch: `main`
   - Reported HEAD Commit: `9d2a7c046f4663e25fea8f40c040b3f0656eb964`
   - Working Tree State: Not clean — reported at **84 tracked modified files** and **49 porcelain untracked entries (73 individual files with `-uall`)**, preserving all existing user workstreams and Phase 1/2 implementations.
   - Root Test Baseline ([`scripts/run-all-tests.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/scripts/run-all-tests.ts)): **81 suites**, **1,315 assertions passing**.

### 1.2 Directly Inspected Source Baseline

| Component / Layer | Inspected File Path | Key Verified Facts & Contracts |
|---|---|---|
| **Domain Schemas** | [`packages/schemas/src/social.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/schemas/src/social.ts#L1-L132) | `SocialPlatformSchema` (`'YOUTUBE' \| 'LINKEDIN'`), `SocialAccountSchema`, `CredentialStatusSchema` (`'ACTIVE' \| 'REFRESHING' \| 'PENDING_REVOCATION' \| 'REVOKED' \| 'EXPIRED' \| 'REFRESH_DESYNC_QUARANTINE'`), `OAuthCredentialRecordSchema`. |
| **Database Schema & Migration** | [`packages/database/src/schema/social.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/schema/social.ts#L1-L118)<br>[`packages/database/src/migrations/step5d-social-migration.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/migrations/step5d-social-migration.ts#L1-L109) | All 4 tables exist (`social_accounts`, `oauth_credentials`, `oauth_states`, `credential_revocation_reconciliations`). `oauth_credentials` enforces composite FK `(social_account_id, workspace_id)` to `social_accounts(id, workspace_id)` plus `key_version`, `version`, `lease_token`, `lease_epoch`, `lease_expires_at`. |
| **Database Repositories & Errors** | [`packages/database/src/interfaces/social.interface.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/interfaces/social.interface.ts#L1-L62)<br>[`packages/database/src/repositories/social-account.repository.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/repositories/social-account.repository.ts#L1-L159)<br>[`packages/database/src/repositories/credential-vault.repository.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/repositories/credential-vault.repository.ts#L1-L236)<br>[`packages/database/src/errors.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/errors.ts#L1-L271) | `ISocialAccountRepository.getById(id, workspaceId)` and `ICredentialVaultRepository.getBySocialAccountId(socialAccountId, workspaceId)` enforce tenant scoping. Only `updateStatus(..., expectedVersion)` CAS exists; Phase 4 lease-fencing CAS methods remain absent. Prototype-grounded `mapSafeDatabaseErrorCode` & `mapSafeErrorClassification` are exported via [`packages/database/src/index.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/index.ts). |
| **Vault, Key Validator, PKCE & State** | [`packages/tools/src/social/crypto/aes-gcm-vault.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/social/crypto/aes-gcm-vault.ts#L1-L220)<br>[`packages/tools/src/social/crypto/key-validator.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/social/crypto/key-validator.ts#L1-L148)<br>[`packages/tools/src/social/oauth/pkce-service.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/social/oauth/pkce-service.ts#L1-L58)<br>[`packages/tools/src/social/oauth/oauth-state-service.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/social/oauth/oauth-state-service.ts#L1-L459) | `Aes256GcmVault.decrypt(input, aad)` returns a raw `Buffer` and honors `input.keyVersion`; `buildCanonicalAad({ id, provider, workspaceId, keyVersion })` builds length-prefixed AAD. `OAuthStateService` consumes states atomically via multi-column SQLite CAS. Exported from [`packages/tools/src/index.ts#L29-L32`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/index.ts#L29-L32). |
| **Package Build & Test Conventions** | [`packages/tools/package.json`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/package.json#L1-L26)<br>[`packages/tools/tsconfig.json`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/tsconfig.json#L1-L13)<br>[`packages/tools/test/social/test-vault-pkce.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/test/social/test-vault-pkce.ts#L1-L45)<br>[`packages/tools/test/social/test-oauth-state.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/test/social/test-oauth-state.ts#L1-L45)<br>[`scripts/run-all-tests.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/scripts/run-all-tests.ts#L77-L82) | [`packages/tools/tsconfig.json`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/tsconfig.json) compiles strictly `"rootDir": "./src"`, `"include": ["src/**/*"]`. Suites 79 & 80 reside in `packages/tools/test/social/` outside `src/` and run via `tsx` from `scripts/run-all-tests.ts`. |
| **Existing Security, Adapter & Mock Patterns** | [`packages/tools/src/web-research/provider-factory.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/provider-factory.ts#L1-L78)<br>[`packages/tools/src/web-research/deep-research/safe-fetcher.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/safe-fetcher.ts#L191-L215,L1419-L1429,L1653-L1665)<br>[`packages/tools/src/app-container.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/app-container.ts#L256-L267)<br>[`packages/tools/src/instaflow/http-client.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/instaflow/http-client.ts#L1-L290)<br>[`packages/tools/src/execution/instagram/instagram-adapter.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/execution/instagram/instagram-adapter.ts#L1-L120)<br>[`packages/shared/src/secret-sanitizer.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/shared/src/secret-sanitizer.ts#L1-L139) | Establishes exact codebase idioms: `INTERNAL_TEST_SEAM_TOKEN` symbol gating test seams, RFC 9110 token regex (`/^[a-zA-Z0-9!#$%&'*+\-.^_`|~]+$/`) + CRLF rejection, `DEFAULT_SENSITIVE_HEADERS` (`authorization`, `cookie`, `cookie2`, `proxy-authorization`), fail-closed rejection of injected mock providers in `app-container.ts`, and `InstagramExecutionAdapter` isolation over `IInstaFlowClient`. Note: `SecretSanitizer` omits `refresh_token` and `code_verifier` patterns. |
| **Fastify OAuth Route Chain & App Config** | [`apps/api/src/server.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/server.ts#L193-L203)<br>[`apps/api/src/routes/v1/index.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/index.ts#L96-L98)<br>[`apps/api/src/routes/v1/social.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/social.ts#L1-L906)<br>[`apps/api/src/config/env.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/config/env.ts#L19-L137)<br>[`apps/api/src/test-step58-oauth-identity.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step58-oauth-identity.ts#L1-L803) | `server.ts#L193` mounts `v1Routes` under `{ prefix: '/v1' }`; `v1Routes#L97` mounts `socialRoutes` directly; final routes are `GET /v1/social/:provider/authorize` and `GET /v1/social/:provider/callback`. `server.ts#L197-L200` already builds the `socialOptions` forwarding object, enabling typed forwarding of `config.NODE_ENV` via `platformNodeEnv` without `any` casts. `social.ts` currently contains inline provider auth URLs (L261–287), token exchange `fetch` (L472–534), and identity resolution `fetch` (L561–680). |
| **Production Startup & Deployment Tests** | [`apps/api/src/test-step36-production-auth.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step36-production-auth.ts#L44-L55)<br>[`apps/api/src/test-step69-cors-security.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step69-cors-security.ts#L324-L340)<br>[`render.yaml`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/render.yaml#L1-L37) | Suites 36 & 69 invoke `buildServer({ config: { NODE_ENV: 'production', ... } })` while `process.env.NODE_ENV` is `'test'`, without `INFLOURA_CREDENTIAL_VAULT_KEY` or `GOOGLE_CLIENT_ID`/`LINKEDIN_CLIENT_ID`. `render.yaml` (`NODE_ENV=production`) likewise omits social OAuth client secrets. Lazy per-request client validation in `/authorize` & `/callback` protects startup availability while failing closed per request in production. |

---

## 2. Proposed Interfaces & Responsibility Boundaries

### 2.1 Clear Separation of Phase 2, Phase 3, Phase 4, and Step 6

```
+---------------------------------------------------------------------------------------------------+
|                           STEP 5D PHASE 3 BOUNDARY & DATA FLOW                                    |
+---------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  [PHASE 2: Fastify /v1/social/* Routes & State/PKCE/Crypto]  (Existing — Refactor DI & Ordering)   |
|  ├── Handles HTTP request/response, requireAuth(['social:write']), redirectAllowlist              |
|  ├── Resolves & validates IOAuthPlatformClient BEFORE state minting or state CAS consumption      |
|  ├── Mints/consumes AEAD state tokens & __Host-infloura_oauth_bind cookies                        |
|  ├── Runs BEGIN IMMEDIATE persistence & reconnect supersession transaction                        |
|  └── Delegates ALL provider URL & HTTP operations to IOAuthPlatformClient                         |
|                                                                                                   |
|  [PHASE 3: Provider Clients & Step 6 Credential Boundary]  <-- THIS PLAN                         |
|  ├── IOAuthPlatformClient (YouTubeOAuthClient, LinkedInOAuthClient, MockOAuthClient)              |
|  │   ├── buildAuthorizationUrl(...)      (Extracts apps/api/src/routes/v1/social.ts#L261-287)     |
|  │   ├── exchangeAuthorizationCode(...)  (Extracts social.ts#L472-534; strict pre-dispatch checks)|
|  │   ├── resolveIdentity(...)            (Extracts social.ts#L561-680)                            |
|  │   ├── refreshAccessToken(...)         (Provider HTTP capability only; no DB/lease state)       |
|  │   └── revokeToken(...)                (Provider HTTP capability; honors LinkedIn limitation)   |
|  └── ISocialCredentialResolver (SocialCredentialResolver)                                         |
|      └── Enforces tenant isolation, ACTIVE checks, expiry check, vault AAD decryption (access     |
|          token Buffer only), and provides hardened origin/port/method/header-checked              |
|          authorizedFetch capability for Step 6                                                    |
|                                                                                                   |
|  [EXPLICITLY EXCLUDED DEFERRED LAYERS]                                                            |
|  ├── Phase 4: Lease acquisition, CAS token rotation commit, DESYNC quarantine, background workers |
|  ├── Step 6: YouTube video upload adapter, LinkedIn post publishing adapter                       |
|  └── Instagram: Preserved untouched via InstagramExecutionAdapter & IInstaFlowClient M2M          |
+---------------------------------------------------------------------------------------------------+
```

### 2.2 Conflict Check Against Existing Phase 1 & Phase 2 Contracts

1. **Database Schemas & Migrations (`@infloura/database`):** Zero conflicts and **zero migrations**. `ISocialAccountRepository.getById(id, workspaceId)` and `ICredentialVaultRepository.getBySocialAccountId(socialAccountId, workspaceId)` already enforce workspace scoping.
2. **Crypto Vault & State Services (`@infloura/tools`):** Zero conflicts. `Aes256GcmVault.decrypt({ ciphertext, iv, tag, keyVersion }, aad)` reads rotated key versions, and `buildCanonicalAad({ id, provider, workspaceId, keyVersion })` enforces tenant/provider AAD integrity.
3. **Fastify Route & Startup Compatibility (`apps/api/src/routes/v1/social.ts`, `server.ts`, Suites 36, 69, 81):**
   - Test 1 of Suite 81 ([`test-step58-oauth-identity.ts#L95-L125`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step58-oauth-identity.ts#L95-L125)) expects Google URL output (`accounts.google.com`, `code_challenge=`, `code_challenge_method=S256`) on `/v1/social/YOUTUBE/authorize` without passing `mockProvider`; `MockOAuthClient.buildAuthorizationUrl` preserves these deterministic provider URL shapes in non-production.
   - Tests 6, 8, 9, 10, 13, 14 of Suite 81 inject `options.mockProvider`; a deprecated test-compatibility wrapper in `social.ts` routes `options.mockProvider` through `IOAuthPlatformClient` (strictly forbidden in production per F-02), preserving 100% Suite 81 pass compatibility without duplicating HTTP logic.
   - `server.ts#L197-L200` already forwards `socialOptions`; adding one typed field (`platformNodeEnv: options?.socialOptions?.platformNodeEnv ?? config.NODE_ENV`) propagates `config.NODE_ENV` cleanly into provider selection while keeping Phase 2's `vault`/`stateService` startup check unchanged so `Suites 36, 68A, 69` never break.
4. **Execution Registry (`packages/tools/src/execution/`):** Zero conflicts; `IExecutionAdapter` and `AdapterRegistry` remain untouched.

### 2.3 Proposed Core TypeScript Contracts

#### A. Provider Client Abstraction (`packages/tools/src/social/oauth/platform-client.interface.ts`)

```typescript
import type { SocialPlatform } from '@infloura/schemas';

export interface BuildAuthorizationUrlInput {
  redirectUri: string;
  state: string;
  codeChallenge?: string | undefined;
  codeChallengeMethod?: 'S256' | undefined;
}

export interface ExchangeAuthorizationCodeInput {
  code: string;
  redirectUri: string;
  codeVerifier?: string | undefined;
}

export interface OAuthTokenResult {
  accessToken: string;
  refreshToken?: string | undefined;
  tokenExpiresAt: string; // ISO 8601 UTC computed from numeric expires_in
  scope?: string | undefined;
  tokenType?: string | undefined;
}

export interface SocialAccountIdentity {
  providerAccountId: string;
  displayName: string;
  channelCount?: number | undefined; // For YouTube NB-013 logging
}

export type OAuthRevocationStatus =
  | 'REVOKED_AT_PROVIDER'
  | 'ALREADY_INVALID_OR_REVOKED'
  | 'PROVIDER_REVOCATION_UNSUPPORTED';

export interface OAuthRevocationResult {
  supportedAtProvider: boolean;
  providerRevoked: boolean;
  status: OAuthRevocationStatus;
  /** True when tokens cannot be invalidated remotely and stay valid at the provider until expiry or manual user action. */
  tokenRemainsActiveUntilExpiry: boolean;
  detail: string;
}

export interface IOAuthPlatformClient {
  readonly provider: SocialPlatform;
  readonly isMock: boolean;

  buildAuthorizationUrl(input: BuildAuthorizationUrlInput): string;

  exchangeAuthorizationCode(
    input: ExchangeAuthorizationCodeInput,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult>;

  resolveIdentity(
    accessToken: string,
    abortSignal?: AbortSignal
  ): Promise<SocialAccountIdentity>;

  refreshAccessToken(
    refreshToken: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult>;

  revokeToken(
    token: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthRevocationResult>;
}
```

**Concrete Type Narrowing (F-05):**
- `YouTubeOAuthClient`: `public readonly provider = 'YOUTUBE' as const; public readonly isMock = false as const;`
- `LinkedInOAuthClient`: `public readonly provider = 'LINKEDIN' as const; public readonly isMock = false as const;`
- `MockOAuthClient`: `public readonly provider: SocialPlatform; public readonly isMock = true as const;`
- Discriminated Live Union: `export type LiveOAuthPlatformClient = YouTubeOAuthClient | LinkedInOAuthClient;` (enables compile-time verification where only live providers are permitted).

#### B. Step 6 Credential Resolution Boundary (`packages/tools/src/social/credentials/social-credential-resolver.ts`)

```typescript
import type { SocialPlatform } from '@infloura/schemas';

export const ALLOWED_AUTHORIZED_FETCH_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
] as const;

export interface ResolveAuthorizedSessionInput {
  workspaceId: string;
  socialAccountId: string;
  expectedProvider?: SocialPlatform | undefined;
  /** Minimum remaining token lifetime in ms required before dispatch. Default: 60_000 (60s). */
  minValidityMs?: number | undefined;
}

export interface AuthorizedSocialSession {
  readonly socialAccountId: string;
  readonly workspaceId: string;
  readonly provider: SocialPlatform;
  readonly providerAccountId: string;
  readonly credentialId: string;
  readonly credentialVersion: number;
  readonly tokenExpiresAt: string;

  /**
   * Executes an HTTPS request against an exact allowlisted provider API origin (default HTTPS port only),
   * enforcing URL type/normalization checks, method allowlisting, sensitive/CRLF header validation,
   * zero caller Authorization overrides, redirect rejection, bounded timeout, and error scrubbing.
   */
  authorizedFetch(url: string | URL, init?: RequestInit): Promise<Response>;
}

export interface SocialCredentialResolverTestSeams {
  /** Gated strictly by INTERNAL_TEST_SEAM_TOKEN in non-production environments only. */
  readonly testSeamToken?: symbol | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly testAllowedOrigins?: readonly string[] | undefined;
}

export interface SocialCredentialResolverOptions {
  readonly timeoutMs?: number | undefined; // Default 30_000ms (bounded 1_000..120_000ms)
  readonly nodeEnv?: 'development' | 'test' | 'production' | undefined;
  readonly testSeams?: SocialCredentialResolverTestSeams | undefined;
}

export interface ISocialCredentialResolver {
  /**
   * Resolves a tenant-scoped AuthorizedSocialSession for the callback duration,
   * immediately setting disposed=true and zero-filling the decrypted token Buffer
   * in a guaranteed finally block on normal completion, thrown errors, rejections, or timeouts.
   */
  withAuthorizedSession<T>(
    input: ResolveAuthorizedSessionInput,
    operation: (session: AuthorizedSocialSession) => Promise<T>
  ): Promise<T>;
}
```

> [!IMPORTANT]
> **Precision Security Labeling & Memory Realism (F-05):** `ISocialCredentialResolver` is **NOT** claimed to be "secret-free in memory." An OAuth access token is an active bearer secret that must transiently enter process memory to populate the `Authorization` header. Furthermore, while `tokenBuf.fill(0)` reliably overwrites the transient `Buffer` allocated by `Aes256GcmVault.decrypt()`, JavaScript/V8 strings created transiently via `tokenBuf.toString('utf8')` when assigning `Headers` are immutable and remain subject to V8 garbage collection rather than deterministic zeroing. What this contract enforces is **vault-key isolation, refresh-token non-decryption, zero bearer fields exposed in DTOs/logs/errors, origin/port/method/header pinning, and minimal Buffer lifetime**.

---

## 3. Exact Implementation File Footprint (12 Files, 0 Migrations)

Updated explicitly from 11 to **12 files** to account transparently for forwarding typed `platformNodeEnv` in [`apps/api/src/server.ts#L197-L200`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/server.ts#L197-L200) (eliminating `as any` and fixing `config.NODE_ENV` consistency per F-02):

```
+---------------------------------------------------------------------------------------------------+
|                        PHASE 3 REVISED FILE FOOTPRINT (12 FILES TOTAL)                            |
+---------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  [NEW CORE IMPLEMENTATION FILES IN @infloura/tools] (7 files)                                     |
|  ├── packages/tools/src/social/oauth/errors.ts                                                    |
|  │     (Typed OAuthPlatformError hierarchy, OAuthClientValidationError, YouTubeChannelNotFound,   |
|  │      sanitized secret-scrubbing formatter covering refresh_token & code_verifier)              |
|  ├── packages/tools/src/social/oauth/platform-client.interface.ts                                 |
|  │     (IOAuthPlatformClient, DTO interfaces, strict numeric Zod response & abort/timeout helper) |
|  ├── packages/tools/src/social/oauth/youtube-oauth-client.ts                                      |
|  │     (YouTubeOAuthClient: Google auth/exchange/refresh/revoke + YouTube Channels identity)      |
|  ├── packages/tools/src/social/oauth/linkedin-oauth-client.ts                                     |
|  │     (LinkedInOAuthClient: LinkedIn auth/exchange/refresh + OIDC userinfo + honest unsupported  |
|  │      revocation capability PROVIDER_REVOCATION_UNSUPPORTED)                                    |
|  ├── packages/tools/src/social/oauth/mock-oauth-client.ts                                         |
|  │     (MockOAuthClient with isMock: true literal, deterministic fixtures & failure injection)    |
|  ├── packages/tools/src/social/oauth/provider-factory.ts                                          |
|  │     (OAuthProviderConfigSchema reusing StrictBooleanEnvSchema, fail-closed factory)            |
|  └── packages/tools/src/social/credentials/social-credential-resolver.ts                          |
|        (ISocialCredentialResolver, SocialCredentialResolver, hardened authorizedFetch & errors)   |
|                                                                                                   |
|  [NEW TEST SUITE FILE] (1 file — Suite 82)                                                        |
|  └── packages/tools/test/social/test-step59-platform-clients.ts                                   |
|        (runStep59PlatformClientTests: 24 deterministic offline assertions covering F-01..F-05)    |
|                                                                                                   |
|  [EXISTING TRACKED FILES TO MODIFY] (4 files)                                                     |
|  ├── packages/tools/src/index.ts            -> Export Phase 3 interfaces, clients, resolver, err  |
|  ├── apps/api/src/server.ts                 -> Forward typed `platformNodeEnv: config.NODE_ENV`   |
|  │                                             inside existing `socialOptions` block (L197-200)   |
|  ├── apps/api/src/routes/v1/social.ts       -> Enforce all-path mock prohibition, pre-state client |
|  │                                             validation, delegate URL/exchange/identity via       |
|  │                                             IOAuthPlatformClient, preserve mockProvider shim   |
|  └── scripts/run-all-tests.ts               -> Register Suite 82 (runStep59PlatformClientTests)   |
|                                                                                                   |
|  [UNMODIFIED BY DESIGN]                                                                           |
|  ├── packages/schemas/src/social.ts         (Zero schema changes)                                 |
|  ├── packages/database/**                   (Zero migrations, zero repo changes)                  |
|  ├── packages/shared/**                     (Zero shared-package edits; social scrubber local)    |
|  ├── apps/api/src/routes/v1/index.ts        (Already forwards V1RoutesOptions.socialOptions)      |
|  ├── packages/tools/src/execution/**        (Zero changes to IExecutionAdapter or InstaFlow M2M)  |
|  └── packages/tools/src/app-container.ts    (Left untouched; no new global startup dependencies)  |
|                                                                                                   |
|  TOTAL PHASE 3 FOOTPRINT: 12 FILES (7 new core + 1 new test suite + 4 existing modified)          |
+---------------------------------------------------------------------------------------------------+
```

---

## 4. Provider-Specific Behavior, Official Endpoints & Error Handling

### 4.1 Provider Endpoint, Capability & Revocation Semantics Matrix

| Capability | `YouTubeOAuthClient` (`'YOUTUBE'`, `isMock: false`) | `LinkedInOAuthClient` (`'LINKEDIN'`, `isMock: false`) | `MockOAuthClient` (`SocialPlatform`, `isMock: true`) |
|---|---|---|---|
| **Authorization Endpoint** | `https://accounts.google.com/o/oauth2/v2/auth`<br>Params: `client_id`, `redirect_uri`, `response_type=code`, `scope=openid email profile https://www.googleapis.com/auth/youtube.readonly`, `access_type=offline`, `prompt=consent`, `code_challenge`, `code_challenge_method=S256`, `state`. | `https://www.linkedin.com/oauth/v2/authorization`<br>Params: `client_id`, `redirect_uri`, `response_type=code`, `scope=openid profile email`, `state`. *(Confidential server flow matching `social.ts#L278-287`).* | Generates deterministic Google or LinkedIn auth URL shaped to its configured `provider`, preserving Suite 81 Test 1 without external credentials. |
| **Token Exchange (`POST`)** | `https://oauth2.googleapis.com/token`<br>**Pre-dispatch guard (F-03):** Requires non-empty `code`, `redirectUri`, AND `codeVerifier` (else throws `OAuthClientValidationError` before `fetch`).<br>Sends `x-www-form-urlencoded` with `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`, `client_secret`, `code_verifier`. | `https://www.linkedin.com/oauth/v2/accessToken`<br>**Pre-dispatch guard:** Requires non-empty `code` & `redirectUri`. *(Omits unsolicited `code_verifier` matching confidential web flow `social.ts#L515-521`).*<br>Sends `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`, `client_secret`. | Validates non-empty inputs similarly (enforcing `codeVerifier` for `'YOUTUBE'` parity); returns synthetic tokens. |
| **Identity Resolution (`GET`)** | `https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true`<br>Requires non-empty `accessToken`. 0 items throws `YouTubeChannelNotFoundError` (HTTP **422** in route); validates `items[0].id.startsWith('UC')`; returns `channelCount: items.length` for NB-013 warning. Never falls back to Google UserInfo `sub`. | `https://api.linkedin.com/v2/userinfo` (OIDC)<br>Requires non-empty `accessToken`. Validates non-empty `sub`; resolves `displayName` from `name` or `given_name + family_name` or `'LinkedIn Member'`. | Returns synthetic `UC_mock_infloura_channel_01` (`'YOUTUBE'`) or `urn:li:person:mock_infloura_user` (`'LINKEDIN'`), overridable in tests. |
| **Token Refresh (`POST`)** *(HTTP client only; Phase 4 owns orchestration)* | `https://oauth2.googleapis.com/token`<br>Requires non-empty `refreshToken` before `fetch`. Sends `grant_type=refresh_token`, `refresh_token`, `client_id`, `client_secret`. Google omits `refresh_token` in response (`refreshToken: undefined`). | `https://www.linkedin.com/oauth/v2/accessToken`<br>Requires non-empty `refreshToken` before `fetch`. Sends `grant_type=refresh_token`, `refresh_token`, `client_id`, `client_secret`. *(Available only for approved LinkedIn apps with programmatic refresh tokens; non-approved apps fail `invalid_grant`/`unauthorized_client`).* | Returns rotated synthetic access token and future expiry; omits `refreshToken` on `'YOUTUBE'` and optionally rotates on `'LINKEDIN'`. |
| **Token Revocation (`POST`)** *(HTTP client only; Phase 4 owns orchestration)* | `https://oauth2.googleapis.com/revoke`<br>**Pre-dispatch guard (F-03):** Requires non-empty `token` BEFORE `fetch` (prevents sending empty `token=` -> HTTP 400 `invalid_token` false positive).<br>HTTP `200 OK` -> `{ supportedAtProvider: true, providerRevoked: true, status: 'REVOKED_AT_PROVIDER', tokenRemainsActiveUntilExpiry: false }`.<br>HTTP `400` with `error === 'invalid_token'` -> `{ supportedAtProvider: true, providerRevoked: true, status: 'ALREADY_INVALID_OR_REVOKED', tokenRemainsActiveUntilExpiry: false }`. Non-`invalid_token` 400 throws `OAuthProviderAuthError`. | **Not Supported by LinkedIn Public OAuth 2.0 API (F-03).**<br>Requires non-empty `token` input validation, makes **zero HTTP calls**, and returns:<br>`{ supportedAtProvider: false, providerRevoked: false, status: 'PROVIDER_REVOCATION_UNSUPPORTED', tokenRemainsActiveUntilExpiry: true, detail: '...' }`. | Requires non-empty `token`. Simulates `'REVOKED_AT_PROVIDER'` for `'YOUTUBE'` and `'PROVIDER_REVOCATION_UNSUPPORTED'` (`tokenRemainsActiveUntilExpiry: true`) for `'LINKEDIN'`. |

#### Three-Layer Revocation Responsibility Distinction (F-03)

Phase 3 explicitly separates three distinct concepts so LinkedIn capabilities are never overstated:
1. **Provider-Side Revocation (Phase 3 HTTP Capability):** Executing remote token invalidation at the OAuth authorization server (`oauth2.googleapis.com/revoke` on Google; unavailable on LinkedIn's public OAuth 2.0 API, where issued tokens stay valid at LinkedIn until natural expiry — 60 days access / 365 days refresh — or manual member revocation in LinkedIn Privacy Settings). `LinkedInOAuthClient` returns `'PROVIDER_REVOCATION_UNSUPPORTED'` and never pretends tokens were remotely revoked.
2. **Local Credential Deletion / Invalidation (Phase 4 Persistence):** Mutating or deleting local rows in `oauth_credentials` / marking `status = 'REVOKED'` via version-CAS SQLite queries. `LinkedInOAuthClient` has no database dependency and does not delete local records.
3. **Durable Lifecycle Reconciliation (Phase 4 Worker Orchestration):** Enforcing `PENDING_REVOCATION` reconnect locks, running background revocation jobs, checking provider support, discarding local credentials, and writing permanent `credential_revocation_reconciliations` audit rows.

### 4.2 Timeout, Strict Schema Validation, No-Blind-Retry & Error Scrubbing

1. **Strict Timeout & No Blind Mutation Retries:**
   - All live client calls use bounded `timeoutMs` (default `10_000ms`) via `AbortController` + `setTimeout`, chained cleanly with optional caller `abortSignal` and `clearTimeout` in `finally`.
   - Zero internal retry loops on `exchangeAuthorizationCode` or `refreshAccessToken` (respecting single-use authorization codes and Finding A Refresh Token Rotation safety). Errors expose `isRetryable` and `requiresReauth` for callers / Phase 4 daemons.

2. **Strict Numeric `expires_in` Schema Validation (F-03):**
   - **Never use `z.coerce.number()`** (because `Number(true) === 1`, `Number("") === 0`, `Number([]) === 0`).
   - Exact schema:
     ```typescript
     const StrictPositiveFiniteNumberSchema = z.number().finite().positive();

     const ProviderTokenResponseSchema = z.object({
       access_token: z.string().min(1),
       expires_in: StrictPositiveFiniteNumberSchema.optional().default(3600),
       refresh_token: z.string().min(1).optional(),
       refresh_token_expires_in: StrictPositiveFiniteNumberSchema.optional(),
       scope: z.string().optional(),
       token_type: z.string().optional(),
     });
     ```
   - Booleans (`true`/`false`), strings (`"3600"`, `"abc"`, `""`), `null`, `NaN`, `0`, negatives, `Infinity`, and arrays **all fail strictly** with `OAuthResponseValidationError` (`isRetryable: false`).

3. **Complete Typed Error Hierarchy (`packages/tools/src/social/oauth/errors.ts`):**

| Condition | Thrown Typed Error Class | `code` | `isRetryable` | `requiresReauth` |
|---|---|---|---|---|
| Empty/invalid caller arguments pre-dispatch | `OAuthClientValidationError` | `OAUTH_CLIENT_VALIDATION_FAILED` | `false` | `false` |
| Missing client secrets or provider mismatch | `OAuthClientConfigurationError` | `OAUTH_CLIENT_MISCONFIGURED` | `false` | `false` |
| Mock client invoked/supplied illegally in prod | `OAuthMockForbiddenInProductionError` | `OAUTH_MOCK_FORBIDDEN_IN_PROD` | `false` | `false` |
| `timeoutMs` elapsed (`AbortController`) | `OAuthProviderTimeoutError` | `OAUTH_PROVIDER_TIMEOUT` | `true` | `false` |
| Socket/DNS/fetch network error | `OAuthProviderUnavailableError` | `OAUTH_PROVIDER_NETWORK_ERROR` | `true` | `false` |
| HTTP `429` Too Many Requests | `OAuthProviderRateLimitError` | `OAUTH_PROVIDER_RATE_LIMITED` | `true` | `false` |
| HTTP `500`, `502`, `503`, `504` | `OAuthProviderUnavailableError` | `OAUTH_PROVIDER_UNAVAILABLE` | `true` | `false` |
| HTTP `400` `error === 'invalid_grant'` | `OAuthTokenGrantInvalidError` | `OAUTH_INVALID_GRANT` | `false` | `true` |
| HTTP `400` other / `401` / `403` | `OAuthProviderAuthError` | `OAUTH_PROVIDER_REJECTED` | `false` | `false` |
| Non-JSON response or strict Zod failure | `OAuthResponseValidationError` | `OAUTH_RESPONSE_INVALID` | `false` | `false` |
| YouTube `items.length === 0` | `YouTubeChannelNotFoundError` | `YOUTUBE_CHANNEL_NOT_FOUND` | `false` | `false` |
| Missing `sub` or non-`UC` YouTube channel ID | `OAuthIdentityValidationError` | `OAUTH_IDENTITY_INVALID` | `false` | `false` |

4. **Secret Redaction on Outbound & Inbound Errors:**
   - Error formatter extracts safe RFC 6749 `error` code if present, runs [`SecretSanitizer.sanitizeString`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/shared/src/secret-sanitizer.ts#L82) PLUS explicit regex & exact-substring scrubbing of `refresh_token`, `refreshToken`, `code_verifier`, `id_token`, and any exact outgoing secret (`clientSecret`, `code`, `codeVerifier`, `accessToken`, `refreshToken`) passed during the failed call. Raw HTTP bodies are truncated cleanly after sanitization and never attached unredacted to errors or logs.

---

## 5. Hardened Credential-Resolution Security Design (Step 6 Boundary)

### 5.1 Contract Selection Justification

Evaluated two patterns for Step 6 publishing adapters:
- **Selected — Option 1 (`ISocialCredentialResolver.withAuthorizedSession`):** Yields an ephemeral `AuthorizedSocialSession` scoped inside a callback exposing `authorizedFetch(url, init)`. Zero bearer token properties (`accessToken`) appear anywhere in DTOs, return objects, serialized JSON, or `AdapterExecutionOutput.safeMetadata`; encryption keys and `encryptedRefreshToken` never leave `@infloura/tools`; and every outbound request passes mandatory origin/port/method/header/redirect checks at one central boundary (mirroring [`InstagramExecutionAdapter`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/execution/instagram/instagram-adapter.ts) $\rightarrow$ `IInstaFlowClient`).
- **Rejected — Option 2 (Returning Plaintext `accessToken` DTO):** Leaks live bearer credentials directly into Step 6 variables, logs, and metadata objects while requiring every future Step 6 adapter to duplicate SSRF, header-hygiene, and redirect safeguards.

### 5.2 Complete Security Invariants (Incorporating All F-01 & F-05 Requirements)

1. **Workspace Tenant Isolation & Relational Consistency:**
   - Queries `account = await socialAccountRepo.getById(socialAccountId, workspaceId)` and `credential = await credentialVaultRepo.getBySocialAccountId(socialAccountId, workspaceId)`. Missing either throws `SocialCredentialNotFoundError` (never leaks existence across tenants).
   - Builds Canonical AAD from persisted `credential.id`, `account.provider`, `account.workspaceId`, and `credential.keyVersion`.

2. **Account, Provider & Credential Status + Expiry Gating:**
   - Rejects `account.status !== 'ACTIVE'` (`SocialAccountInactiveError`).
   - Rejects `input.expectedProvider && account.provider !== input.expectedProvider` (`SocialProviderMismatchError`).
   - Enforces `credential.status === 'ACTIVE'`: `'REFRESHING'` throws retryable `CredentialUnavailableError`; `'PENDING_REVOCATION'`, `'REVOKED'`, `'EXPIRED'`, `'REFRESH_DESYNC_QUARANTINE'` throw non-retryable `CredentialStateInvalidError` (`requiresReauth: true` when `'REVOKED' | 'EXPIRED' | 'REFRESH_DESYNC_QUARANTINE'`).
   - **Fail-Closed Phase 3 Expiry Check:** Rejects unparseable or expired timestamps (`expiresMs <= Date.now() + (input.minValidityMs ?? 60_000)`) with `CredentialExpiredError`. Phase 3 never refreshes or writes to `oauth_credentials`.

3. **Vault Decryption & Key/Refresh-Token Isolation:**
   - Decrypts strictly `encryptedAccessToken` using `vault.decrypt({ ..., keyVersion: credential.keyVersion }, aad)` into a transient `tokenBuf: Buffer`. **Never decrypts `encryptedRefreshToken`.**

4. **Strict URL Input, Exact Normalized Origin & Alternate-Port Rejection (F-01):**
   - **No hostname-only check:** Hostname matching alone does **not** protect against alternate-port SSRF (`https://www.googleapis.com:8443` has `hostname === 'www.googleapis.com'`).
   - **Strict Input Type & Single Parse:** Accepts **ONLY** `typeof url === 'string' || url instanceof URL`. Explicitly rejects `Request` instances and arbitrary objects (eliminating mutating `{ toString() }` TOCTOU).
   - Calls `const parsed = new URL(typeof url === 'string' ? url : url.href)` **once** and passes strictly `parsed.href` downstream (never original caller input).
   - Rejects any non-empty `parsed.username` or `parsed.password`.
   - Unless non-production `INTERNAL_TEST_SEAM_TOKEN` test origins apply, enforces:
     - `parsed.protocol === 'https:'`
     - `parsed.port === ''` (explicitly rejecting non-default ports such as `:8443`, `:8080`, `:1234`, `:80`!)
     - Exact `parsed.origin` match in immutable allowlists:
       - `'YOUTUBE'`: `['https://www.googleapis.com', 'https://upload.googleapis.com']`
       - `'LINKEDIN'`: `['https://api.linkedin.com']`

5. **HTTP Method Allowlist (F-01):**
   - Normalizes method: `(init?.method ?? 'GET').toUpperCase()` (rejecting non-string or CRLF/whitespace-containing values).
   - Requires membership in `ALLOWED_AUTHORIZED_FETCH_METHODS` (`['GET', 'POST', 'PUT', 'PATCH', 'DELETE']`). Rejects `TRACE`, `CONNECT`, `HEAD` (unless explicitly added later), or arbitrary methods with `DisallowedHttpMethodError`.

6. **Header Name/Value Validation, CRLF Rejection & Sensitive Header Prohibition (F-01):**
   - Validates caller `init?.headers` BEFORE `new Headers()` silently accepts/coerces quirks:
     - Supports `Headers`, `[string, string][]`, or `Record<string, string>`.
     - Validates every header name against `RFC_9110_TOKEN_REGEX` (`/^[a-zA-Z0-9!#$%&'*+\-.^_`|~]+$/`, matching [`safe-fetcher.ts#L214`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/safe-fetcher.ts#L214)) and rejects any `\r`, `\n`, or `\0` characters in names or values (`DisallowedHeaderError`).
     - Prohibits sensitive caller-controlled headers case-insensitively: **`authorization`**, **`proxy-authorization`**, **`cookie`**, **`cookie2`**, and **`host`** (throwing `DisallowedAuthorizationOverrideError` / `DisallowedHeaderError`).
   - Clones sanitized headers into a fresh `Headers` instance and injects `headers.set('Authorization', 'Bearer ' + tokenStr)` internally.

7. **Redirect Prohibition & Custom-Fetch Defense-in-Depth (F-01):**
   - Copies explicitly supported safe `RequestInit` properties (`body`, `cache`, `credentials` forced `'omit'` or forbidden caller cookies, `integrity`, `keepalive`, `mode`, `referrerPolicy: 'no-referrer'`), and forces **`redirect: 'error'` last** so caller `init.redirect` cannot override it.
   - Wraps `response = await fetchImpl(parsed.href, safeInit)` and ALSO checks `if (response.status >= 300 && response.status < 400)` — throwing `OAuthRedirectProhibitedError` even if a custom/mock `fetchImpl` returns a 3xx response directly instead of throwing!

8. **Bounded Request Timeout & Transport Error Scrubbing (F-01):**
   - Chains caller `init?.signal` with an internal `AbortController` bounded by configured `timeoutMs` (default `30_000ms`), clearing the timer in `finally`. Timeout throws `OAuthProviderTimeoutError`.
   - Wraps `fetchImpl` in `try/catch`; any thrown synchronous or asynchronous error is scrubbed via `SecretSanitizer.sanitizeString` + exact `tokenStr` replacement into a clean sanitized `OAuthTransportError` before rethrowing, preventing bearer exposure in error telemetry or stack/cause chains.

9. **Guaranteed Buffer Disposal & Concurrent Post-Disposal Safety (F-01, F-05):**
   - Closure tracks `let disposed = false` and `let inFlightCount = 0`.
   - Inside `authorizedFetch`: checks `if (disposed || tokenBuf.length === 0)` both at function entry AND right before invoking `fetchImpl`. Increments `inFlightCount` in `try`, decrements in `finally`, and clears `headers.delete('authorization')` after `fetchImpl` settles.
   - Inside `withAuthorizedSession` `finally` block (guaranteed across normal return, synchronous callback throw, async rejection, and request timeout): immediately sets `disposed = true` and executes `tokenBuf.fill(0)`. Any subsequent or concurrent delayed post-exit call throws `CredentialSessionDisposedError`.
   - **Realism Disclosure (F-05):** `tokenBuf.fill(0)` guarantees zeroing of the Buffer, while transient V8 strings created for `Headers.set()` remain subject to V8 GC rather than manual overwrite.

10. **Strict Production Guard on Test Seams (F-01):**
    - In `SocialCredentialResolver` constructor, passing `testSeams` (`fetchFn` or `testAllowedOrigins`) when `(options?.nodeEnv ?? process.env.NODE_ENV) === 'production'` OR without `testSeams.testSeamToken === INTERNAL_TEST_SEAM_TOKEN` **throws immediately** (`OAuthClientConfigurationError` / `OAuthMockForbiddenInProductionError`).
    - Even in non-production with `INTERNAL_TEST_SEAM_TOKEN`, `testAllowedOrigins` entries must be exact WHATWG origins (`new URL(o).origin === o`, `http:` or `https:`, no trailing slash/path).

---

## 6. Dependency Injection, Route Integration & Lifecycle Ordering (F-02)

### 6.1 Fail-Closed Provider Configuration & Factory (`packages/tools/src/social/oauth/provider-factory.ts`)

```typescript
export const OAuthProviderConfigSchema = z.object({
  mode: z.enum(['live', 'mock']).default('live'),
  allowMockOAuth: StrictBooleanEnvSchema, // Reuses exact StrictBooleanEnvSchema from web-research/config.ts
  nodeEnv: z.enum(['development', 'test', 'production']).default('development'),
  timeoutMs: z.coerce.number().int().min(1000).max(30000).default(10000),
  googleClientId: z.string().optional(),
  googleClientSecret: z.string().optional(),
  linkedinClientId: z.string().optional(),
  linkedinClientSecret: z.string().optional(),
});
```

- When `nodeEnv === 'production'`:
  - `mode` defaults strictly to `'live'`.
  - If `mode === 'mock'` and `allowMockOAuth !== true`: **immediately throws `OAuthMockForbiddenInProductionError`**.
  - If `mode === 'live'` and required provider `clientId` or `clientSecret` is missing/blank: **immediately throws `OAuthClientConfigurationError`** (never falls back to `'mock_google_client_id'` or mock tokens).
- In `development` / `test`: omitted `INFLOURA_OAUTH_PROVIDER` resolves `'mock'` to preserve zero-config dev/test ergonomics unless `'live'` is explicitly selected.

### 6.2 Typed Forwarding in `server.ts` & Clean `SocialRoutesOptions` (F-02 Resolution)

1. **`apps/api/src/routes/v1/social.ts` Option Contract:**
   ```typescript
   export interface SocialRoutesOptions {
     dbInstance?: DatabaseInstance | undefined;
     vault?: Aes256GcmVault | undefined;
     stateService?: OAuthStateService | undefined;
     socialAccountRepo?: SqliteSocialAccountRepository | undefined;
     credentialVaultRepo?: SqliteCredentialVaultRepository | undefined;
     redirectAllowlist?: string[] | undefined;
     /** Authoritative runtime environment forwarded from Fastify EnvConfig for provider fail-closed enforcement. */
     platformNodeEnv?: 'development' | 'test' | 'production' | undefined;
     /** Explicit production mock opt-in override (default: reads INFLOURA_ALLOW_MOCK_OAUTH, strictly false). */
     allowMockOAuth?: boolean | undefined;
     /** Primary Phase 3 DI seam for provider clients (per provider). */
     platformClients?: Partial<Record<SocialPlatform, IOAuthPlatformClient>> | undefined;
     /** Optional per-request provider client factory seam. */
     platformClientFactory?: ((provider: SocialPlatform) => IOAuthPlatformClient) | undefined;
     /** @deprecated Backward-compatibility shim for Suite 81 (forbidden in production unless allowMockOAuth=true). */
     mockProvider?: { ... } | undefined;
   }
   ```
2. **`apps/api/src/server.ts#L197-L200` Typed Forwarding:**
   Updates the existing `socialOptions` forwarding object cleanly without untyped casts:
   ```typescript
   socialOptions: {
     ...options?.socialOptions,
     dbInstance: options?.socialOptions?.dbInstance ?? dbInstance,
     platformNodeEnv: options?.socialOptions?.platformNodeEnv ?? config.NODE_ENV,
   },
   ```
   *Compatibility Guarantee:* Vault & `OAuthStateService` registration at `social.ts#L115-L155` preserves Phase 2's `process.env.NODE_ENV` startup check so `Suites 36, 68A, 69` (`buildServer({ config: { NODE_ENV: 'production' } })` without vault secrets) continue booting and passing cleanly, while `/v1/social/*` request handlers enforce `effectiveNodeEnv = options?.platformNodeEnv ?? process.env.NODE_ENV`.

### 6.3 Mandatory Runtime Validation Guard & Exact Execution Order in `social.ts` (F-02, F-05)

Inside `resolvePlatformClient(provider: SocialPlatform): IOAuthPlatformClient`:
1. Resolve candidate client in deterministic precedence:
   - Path 1: `options?.mockProvider` compatibility adapter (tagged `isMock: true`, `provider`).
   - Path 2: `options?.platformClients?.[provider]`.
   - Path 3: `options?.platformClientFactory?.(provider)`.
   - Path 4: `createOAuthPlatformClient({ provider, nodeEnv: effectiveNodeEnv, allowMockOAuth: effectiveAllowMock })`.
2. **Mandatory Guard Across ALL 4 Paths:**
   - Resolve `allowMock = options?.allowMockOAuth ?? (process.env.INFLOURA_ALLOW_MOCK_OAUTH === 'true')`.
   - If `effectiveNodeEnv === 'production' && !allowMock && client.isMock`: **throw `OAuthMockForbiddenInProductionError`** (blocks injected `MockOAuthClient` or `mockProvider` in production just like `app-container.ts#L256-L267`!).
   - Verify **provider identity parity (F-05):** `if (client.provider !== provider) throw new OAuthClientConfigurationError(...)`.

#### Exact Execution Sequence in Fastify Routes (Preventing Premature State Minting / Burning)

1. **`GET /v1/social/:provider/authorize` Execution Order:**
   - Step 1: `preValidation: requireAuth(authenticator, ['social:write'])` + schema check (`provider`, `workspaceId`, `redirectUri`).
   - Step 2: Validate `redirectUri` against `redirectAllowlist` (400 `UNAPPROVED_REDIRECT_URI`).
   - Step 3 **(Pre-State Client Validation):** Call `const client = resolvePlatformClient(provider)` inside explicit `try/catch` **BEFORE** PKCE generation or `stateService.createState()`. If `OAuthClientConfigurationError` or `OAuthMockForbiddenInProductionError` is thrown -> log safely (`mapSafeErrorClassification`) and return sanitized HTTP `500` `{ success: false, error: { code: 'OAUTH_PROVIDER_NOT_CONFIGURED', message: 'OAuth provider configuration is invalid or unavailable.' }, correlationId }` with anti-leakage headers. **Zero `oauth_states` rows created on misconfiguration.**
   - Step 4: Generate PKCE pair -> `stateService.createState(...)` -> `Set-Cookie` (`__Host-infloura_oauth_bind` in prod) -> `client.buildAuthorizationUrl(...)` -> `200 OK`.

2. **`GET /v1/social/:provider/callback` Execution Order:**
   - Step 1: `applySecurityHeaders(reply)` + clear browser-binding cookie (`Max-Age=0`).
   - Step 2: Provider `?error=...` check (`403 PROVIDER_ACCESS_DENIED` / `502 PROVIDER_ERROR`).
   - Step 3: Mandatory `code` & `state` presence (`400 VALIDATION_ERROR`).
   - Step 4: Browser-binding cookie extraction (`403 OAUTH_BROWSER_BINDING_MISSING`).
   - Step 5 **(Pre-CAS Client Validation):** Call `const client = resolvePlatformClient(provider)` **STRICTLY BEFORE** `stateService.consumeState(...)` inside its own configuration `try/catch`! If `OAuthClientConfigurationError` or `OAuthMockForbiddenInProductionError` occurs -> return sanitized HTTP `500 OAUTH_PROVIDER_NOT_CONFIGURED` (never burning the single-use state nonce and never returning false `502 PROVIDER_TOKEN_EXCHANGE_FAILED`!).
   - Step 6: `stateService.consumeState(...)` (AEAD decryption, browser-binding verification, atomic SQLite CAS, PKCE decryption -> `403` variants on replay/tamper/mismatch).
   - Step 7: `await client.exchangeAuthorizationCode(...)` (outside SQLite TX -> errors map to `502 PROVIDER_TOKEN_EXCHANGE_FAILED` with scrubbed logs).
   - Step 8: `await client.resolveIdentity(tokenData.accessToken)` (outside SQLite TX -> `YouTubeChannelNotFoundError` returns `422 YOUTUBE_CHANNEL_NOT_FOUND`; `channelCount > 1` emits NB-013 warning; other errors map to `502 PROVIDER_IDENTITY_RESOLUTION_FAILED`).
   - Step 9: Atomic `BEGIN IMMEDIATE` persistence / reconnect supersession transaction + `200 OK`.

3. **Zero Duplicate Provider HTTP Logic:** Removes inline auth URL builders (`social.ts#L261-L287`), inline token exchange (`social.ts#L472-L534`), and inline identity resolution (`social.ts#L561-L680`) completely.

---

## 7. Expanded Test Suite 82 Design & Measurable Acceptance Criteria

### 7.1 Suite 82 Placement & Registration

- **File Path:** `packages/tools/test/social/test-step59-platform-clients.ts` (outside `packages/tools/tsconfig.json` `rootDir: "./src"`, matching Suites 79 & 80).
- **Export Signature:** `export async function runStep59PlatformClientTests(): Promise<{ success: boolean; passed: number; total: number; testsPassed: number; totalTests: number; details: string[] }>`
- **Runner Registration:** Suite #82 in [`scripts/run-all-tests.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/scripts/run-all-tests.ts).
- **Network Guarantee:** 100% offline deterministic execution using mocked `fetchFn`, Fastify `buildServer().inject()`, and SQLite `:memory:`.

### 7.2 Comprehensive Test Matrix — 24 Deterministic Assertions (F-04 Expansion)

| Test # | Title | Concrete Inputs & Expected Result | Security / Functional Invariant Protected |
|---|---|---|---|
| **1** | YouTube Auth URL & PKCE Code Exchange | Valid code, `codeVerifier`, `redirectUri`; asserts exact `accounts.google.com` auth URL params (`S256`, `offline`, `consent`, `youtube.readonly`) and `POST https://oauth2.googleapis.com/token` form body including `code_verifier`, returning valid `OAuthTokenResult`. | Preserves PKCE S256 & Google `/authorize` + `/token` parity. |
| **2** | LinkedIn Auth URL & Confidential Exchange | Valid code & `redirectUri`; asserts `linkedin.com/oauth/v2/authorization` params (`openid profile email`) and `POST https://www.linkedin.com/oauth/v2/accessToken` form body omitting unsolicited `code_verifier`, returning 60-day `OAuthTokenResult`. | Preserves LinkedIn confidential OAuth parity without PKCE mismatch. |
| **3** | Strict Token Schema Validation (F-03) | Tests HTML `502` / malformed JSON and invalid `expires_in` payloads: `true`, `false`, `"3600"`, `"abc"`, `null`, `NaN`, `0`, `-1`, `Infinity`; asserts **all reject** with `OAuthResponseValidationError` (`isRetryable: false`). | Prevents boolean/string coercion smuggling in `expires_in` & catches corrupt upstream payloads. |
| **4** | Pre-Dispatch Parameter Validation (F-03) | Calls `YouTubeOAuthClient.exchangeAuthorizationCode` with missing/empty `codeVerifier`, `refreshAccessToken('')`, and `YouTubeOAuthClient.revokeToken('')` / `LinkedInOAuthClient.revokeToken('')`; asserts `OAuthClientValidationError` with `fetchCallCount === 0`. | Prevents sending empty verifier or empty revoke token (eliminating false 400 `invalid_token` revoke success). |
| **5** | Provider HTTP Error Classification | Returns `400 invalid_grant`, `400 invalid_request`, `401`, `403`, `429` (with `Retry-After: 30`), `500`, `502`, `503`, `504`; verifies exact error subclasses, `requiresReauth: true` strictly on `invalid_grant`, `retryAfterSeconds: 30`, and `isRetryable` flags. | Accurate downstream retry vs re-auth separation without silent failures. |
| **6** | Per-Request Timeout & Caller Abort | Injects hanging `fetchFn` respecting `AbortSignal` with `timeoutMs: 50` and tests pre-aborted caller `AbortSignal`; asserts deterministic `OAuthProviderTimeoutError` (`isRetryable: true`) and timer cleanup with zero network leak. | Prevents worker/API hangs under Finding A bounded HTTP constraints. |
| **7** | YouTube Identity Resolution & Isolation | Tests `channels?part=snippet&mine=true` with: (a) 1 `UC...` item -> succeeds (`channelCount: 1`); (b) `items: []` -> `YouTubeChannelNotFoundError`; (c) invalid ID lacking `UC` prefix -> `OAuthIdentityValidationError`; (d) 2 items -> selects first & returns `channelCount: 2`. | Enforces strict YouTube channel ownership & NB-013 observability (no Google `sub` fallback). |
| **8** | LinkedIn OIDC Userinfo Resolution | Tests `GET https://api.linkedin.com/v2/userinfo` with `name`, `given_name`/`family_name` fallback, and missing `sub`; asserts valid identity extraction and `OAuthIdentityValidationError` on missing `sub`. | Verifies OIDC identity contract and fail-closed profile validation. |
| **9** | Refresh Token Client Semantics | Verifies `grant_type=refresh_token` request; Google response omitting `refresh_token` returns `refreshToken: undefined`; LinkedIn rotated `refresh_token` parsed cleanly; `invalid_grant` sets `requiresReauth: true`. | Prevents wiping existing refresh tokens on Google refresh responses (Finding A prerequisite). |
| **10** | Revocation Capability Distinction (F-03) | Tests `YouTubeOAuthClient.revokeToken` sending `POST /revoke` (`200` -> `REVOKED_AT_PROVIDER`, `400 invalid_token` -> `ALREADY_INVALID_OR_REVOKED`, `503` -> retryable error); tests `LinkedInOAuthClient.revokeToken` making **0 HTTP calls** and returning `PROVIDER_REVOCATION_UNSUPPORTED` (`supportedAtProvider: false`, `providerRevoked: false`, `tokenRemainsActiveUntilExpiry: true`). | Prevents fabricated LinkedIn revocation endpoints and states remote revocation truth honestly. |
| **11** | Mock Client & Factory Fail-Closed Isolation | Tests `MockOAuthClient` (`isMock: true`); tests `createOAuthPlatformClient` throws `OAuthMockForbiddenInProductionError` when `mode: 'mock'` in `production` (unless `allowMockOAuth: true`) and `OAuthClientConfigurationError` when `live` lacks secrets; tests `LiveOAuthPlatformClient` literal `provider` checks. | Blocks accidental production mock activation or empty-secret live client creation. |
| **12** | Provider Client Error Secret Redaction | Simulates HTTP error responses echoing fake `access_token`, `refresh_token`, `client_secret`, `code_verifier`, `id_token`, and raw secret values; asserts zero substrings leak in `err.message`, JSON serialization, or logs. | Prevents OAuth secret exfiltration into operational logs/telemetry. |
| **13** | Credential Resolver: Encapsulation & Normal Disposal | Uses `:memory:` DB + `Aes256GcmVault`; runs `withAuthorizedSession(...)`; asserts `authorizedFetch` sends `Authorization: Bearer ...` to `https://www.googleapis.com/youtube/v3/...`, `Object.keys(session)` / `JSON.stringify(session)` reveal zero secrets/keys, `encryptedRefreshToken` untouched (encrypted with corrupt dummy tag to prove untouched), and post-return `authorizedFetch()` throws `CredentialSessionDisposedError` while internal `tokenBuf` is zero-filled. | Enforces key isolation, refresh-token non-access, bearer encapsulation, and Buffer disposal on happy path. |
| **14** | Credential Resolver: Failure/Reject/Timeout Buffer Cleanup (F-04) | Tests `withAuthorizedSession` when callback (a) throws synchronously, (b) rejects asynchronously, (c) encounters `authorizedFetch` timeout; captures exposed session handle and inspects underlying decrypted `Buffer` spy/behavior -> asserts `disposed === true`, `tokenBuf` zero-filled in all 3 cases, and subsequent calls throw `CredentialSessionDisposedError`. Also simulates concurrent un-awaited delayed call failing cleanly. | Guarantees deterministic cleanup of secret Buffers on every error, rejection, timeout, and race path. |
| **15** | Credential Resolver: Tenant, Provider & AAD Isolation | Calls resolver with workspace B for workspace A account -> `SocialCredentialNotFoundError`; passes mismatched `expectedProvider` -> `SocialProviderMismatchError`; corrupts ciphertext/workspace AAD -> `CredentialTamperedError`. | Enforces multi-tenant isolation and cryptographic AAD binding. |
| **16** | Credential Resolver: Status & Fail-Closed Expiry | Tests `account.status = 'DISCONNECTED'`, `credential.status` in `['REFRESHING', 'PENDING_REVOCATION', 'REVOKED', 'EXPIRED', 'REFRESH_DESYNC_QUARANTINE']`, plus expired timestamp & inside-60s skew -> asserts fail-closed rejection with zero HTTP refresh calls and zero DB updates. | Respects Phase 4 lifecycle states and prevents unsafe un-fenced refresh mutations in Phase 3. |
| **17** | Credential Resolver: Key Rotation Compatibility | Stores credential encrypted under `keyVersion: 1`, resolves with primary v2 vault carrying `secondaryKeys: Map([[1, keyV1]])` -> asserts decryption succeeds seamlessly. | Preserves key-rotation compatibility across vaults. |
| **18** | Authorized Fetch: SSRF Origin, Port & URL Input Guards (F-01) | Attempts: `http://www.googleapis.com/x`, `https://www.googleapis.com:8443/x`, `https://api.linkedin.com:1234/x`, `https://evil.example.com/x`, `https://user:pass@www.googleapis.com/x`, `new Request('https://www.googleapis.com/x')`, `{ toString: () => 'https://www.googleapis.com/x' }`; asserts ALL reject before `fetchImpl` is called, and asserts valid `URL` forwards canonical `parsed.href`. | Eliminates alternate-port SSRF, credentialed URLs, non-HTTPS, `Request` & `toString()` TOCTOU bypasses. |
| **19** | Authorized Fetch: Method, Header & CRLF Guards (F-01) | Allows `GET/POST/PUT/PATCH/DELETE`; rejects `TRACE`, `CONNECT`, `"GET\r\n"`; rejects caller `Authorization`, `authorization`, `Proxy-Authorization`, `Cookie`, `Cookie2`, `Host`, invalid RFC 9110 header names, and `\r`/`\n`/`\0` header values before `fetchImpl` invocation. | Prevents HTTP verb smuggling, auth override, proxy/cookie leakage, and CRLF injection. |
| **20** | Authorized Fetch: Redirect, Error Scrubbing & Test-Seam Isolation (F-01) | Verifies `RequestInit.redirect === 'error'`; injects misbehaving custom `fetchFn` returning HTTP `302` -> rejects with `OAuthRedirectProhibitedError`; simulates `fetchImpl` throwing error containing `'Bearer ya29.SECRET'` -> rethrown error scrubs secret completely; verifies constructor throws in `NODE_ENV=production` if `testSeams` or missing `INTERNAL_TEST_SEAM_TOKEN`. | Prevents redirect bearer leakage even with mock transport, ensures transport error hygiene, and locks down test seams in production. |
| **21** | Route Security: Production Mock Rejection & Provider Mismatch (F-02) | Calls `buildServer({ config: { NODE_ENV: 'production', ... }, socialOptions: { platformClients: { YOUTUBE: new MockOAuthClient(...) } } })` AND separately with `mockProvider` / `platformClientFactory` returning mock / `{ LINKEDIN: youtubeClient }`; verifies routes fail closed (`500 OAUTH_PROVIDER_NOT_CONFIGURED`) with zero `oauth_states` created or consumed. | Closes production mock bypass via all route DI paths (`options.mockProvider`, `platformClients`, `platformClientFactory`). |
| **22** | Route Pre-State Config Ordering Verification (F-02) | Calls `buildServer({ config: { NODE_ENV: 'production', ... } })` without `GOOGLE_CLIENT_ID`/`SECRET`: (a) `GET /v1/social/YOUTUBE/authorize` returns `500 OAUTH_PROVIDER_NOT_CONFIGURED` with security headers and 0 rows in `oauth_states`; (b) inserts valid unconsumed state row (`is_consumed = 0`) + matching cookie and invokes `GET /v1/social/YOUTUBE/callback` -> returns `500 OAUTH_PROVIDER_NOT_CONFIGURED` (NOT `502`) and verifies `is_consumed` **remains `0`**. | Proves missing production configuration fails cleanly before state minting or consumption. |
| **23** | Full `buildServer()` E2E Client Integration & Suite 81 Compat | Boots `buildServer` injecting `YouTubeOAuthClient` & `LinkedInOAuthClient` with deterministic `fetchFn` -> executes authorize -> callback -> encrypted persistence, HTTP 422 0-channel, HTTP 502 error, anti-leakage headers; also runs one E2E flow using deprecated `mockProvider` shim cleanly. | Verifies complete runtime integration through Fastify application factory and Suite 81 backward compatibility. |
| **24** | Static Source Inspection (Zero Inline Provider `fetch`) | Reads `apps/api/src/routes/v1/social.ts` and asserts zero inline occurrences of `oauth2.googleapis.com`, `linkedin.com/oauth/v2`, `googleapis.com/youtube/v3/channels`, `api.linkedin.com/v2/userinfo`, or `await fetch(` calls. | Guarantees zero duplicate provider HTTP logic remains in Fastify routes. |

### 7.3 Measurable Phase 3 Acceptance Criteria

1. `pnpm -r run build` (`tsc -b && vite build`) compiles cleanly with zero errors across `@infloura/tools`, `@infloura/api`, and all workspace packages.
2. Zero new npm dependencies added; ₹0 incremental external cost maintained.
3. Zero database migrations, zero table/column changes, and zero edits to `packages/database` schemas or repositories.
4. Suite 82 (`packages/tools/test/social/test-step59-platform-clients.ts`) passes **24/24** deterministic offline assertions in `scripts/run-all-tests.ts`.
5. Full root test suite (`pnpm test` / `tsx scripts/run-all-tests.ts`) passes 100%, advancing from 81 suites / 1,315 assertions to **82 suites / 1,339 assertions** with zero regressions across existing suites (explicitly including Suites 36, 68A, 69, 77, 78, 79, 80, and 81).
6. Static verification confirms zero inline provider `fetch` calls remain in `apps/api/src/routes/v1/social.ts`.
7. `InstagramExecutionAdapter`, `InstaFlowClient`, `INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE='MOCK'`, human approval gates, and outbox invariants remain 100% untouched.

---

## 8. Implementation Sequence (Post-Authorization Only)

```
Step 1: Provider Client Layer (@infloura/tools)
  ├── packages/tools/src/social/oauth/errors.ts
  ├── packages/tools/src/social/oauth/platform-client.interface.ts
  ├── packages/tools/src/social/oauth/youtube-oauth-client.ts
  ├── packages/tools/src/social/oauth/linkedin-oauth-client.ts
  ├── packages/tools/src/social/oauth/mock-oauth-client.ts
  └── packages/tools/src/social/oauth/provider-factory.ts

Step 2: Hardened Credential Resolution Boundary (@infloura/tools)
  ├── packages/tools/src/social/credentials/social-credential-resolver.ts
  └── packages/tools/src/index.ts (export Phase 3 contracts, clients & resolver)

Step 3: Typed App Env Forwarding & Route Delegation (@infloura/api)
  ├── apps/api/src/server.ts (forward typed platformNodeEnv: config.NODE_ENV at L197-200)
  └── apps/api/src/routes/v1/social.ts (pre-state client checks, all-DI mock guard, delegate via IOAuthPlatformClient)

Step 4: Deterministic Test Suite & Full Verification
  ├── packages/tools/test/social/test-step59-platform-clients.ts (24 assertions)
  ├── scripts/run-all-tests.ts (register Suite 82)
  └── Execute `pnpm -r run build` and `pnpm test` (82 suites / 1,339 assertions)
```

---

## 9. Explicit Phase 4 & Step 6 Exclusions

Phase 3 authorization strictly excludes:
1. Phase 4 refresh workers, `acquireRefreshLease`, `commitRefreshedTokens`, `REFRESH_DESYNC_QUARANTINE` mutations, or DB credential updates.
2. Phase 4 durable revocation workers, `PENDING_REVOCATION` reconnect locks, or system-actor audit log writes.
3. Step 6 publishing adapters (`YouTubeExecutionAdapter`, `LinkedInExecutionAdapter`, upload chunkers, UGC share builders).
4. Direct Meta/Instagram OAuth or edits to `InstaFlowClient` / `InstagramExecutionAdapter`.
5. Account management CRUD REST endpoints in `apps/api`.
6. Database schema or migration edits.
7. External KMS, Redis, queues, or paid dependencies.

---

## 10. Risks, Unresolved Decisions & Rollback Considerations

### 10.1 Technical & Security Risks Mapped to Mitigations

1. **Google Refresh Token Expiry ("Testing" Status) & Grant Caps:** External Testing OAuth apps expire refresh tokens in 7 days; repeated `prompt=consent` connects rotate out oldest grants past Google's 100-token limit. Phase 3 surfaces `invalid_grant` deterministically (`requiresReauth: true`) for Phase 4 handling.
2. **LinkedIn Programmatic Refresh Gating & Absent Public `/revoke`:** Standard OIDC LinkedIn apps do not emit refresh tokens, and LinkedIn exposes no public revocation endpoint. Mitigated cleanly with `'PROVIDER_REVOCATION_UNSUPPORTED'` (`tokenRemainsActiveUntilExpiry: true`) so clients never fabricate HTTP endpoints or falsely report remote invalidation.
3. **`SecretSanitizer` Gap ([`packages/shared/src/secret-sanitizer.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/shared/src/secret-sanitizer.ts)):** Existing sanitizer misses `refresh_token`, `refreshToken`, `code_verifier`, and `id_token`; mitigated locally inside `packages/tools/src/social/oauth/errors.ts` and `social-credential-resolver.ts` without modifying shared dependencies.
4. **Startup Parity Between `config.NODE_ENV` & `process.env.NODE_ENV`:** Preserves Phase 2 vault/state startup semantics for Suites 36 & 69 while forwarding typed `platformNodeEnv` from `server.ts` into `socialRoutes` for strict production mock/credential enforcement on `/v1/social/*`.

### 10.2 Unresolved Product Decisions Carried Forward

1. **Direct Meta/Instagram OAuth vs. InstaFlow M2M:** Deferred; InstaFlow M2M untouched.
2. **YouTube Upload Scope Upgrade Before Step 6:** Deciding between expanding `/authorize` scope (`youtube.upload`) or incremental consent prior to Step 6 execution.
3. **Live OAuth App Credentials Provisioning (`GOOGLE_CLIENT_ID`/`SECRET`, `LINKEDIN_CLIENT_ID`/`SECRET`):** Required before live staging OAuth execution on Render; mock-first remains default offline.

### 10.3 Rollback Considerations

Zero database migrations mean Phase 3 is completely code-reversible: reverting `server.ts`, `social.ts`, `index.ts`, and `run-all-tests.ts` and removing the new Phase 3 files under `packages/tools/src/social/` and `packages/tools/test/social/` restores exact Phase 2 runtime state with zero database impact.

---

## 11. Expected Incremental Cost & Dependency Impact

- **Incremental External Service Cost:** **₹0**.
- **New NPM / Workspace Dependencies:** **Zero (0)** (Node.js v24 native `fetch`, `AbortController`, `URL`, `node:crypto`, plus existing `zod`, `@infloura/shared`, `@infloura/schemas`, `@infloura/database`).

---

*Plan Revision 1.1 authored strictly in `/plan` mode. Zero source code, test files, schemas, migrations, dependencies, or runtime configurations were created or modified outside `docs/architecture/step-5d-phase3-implementation-plan.md`.*
