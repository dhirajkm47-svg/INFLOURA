# INFLOURA — STEP 5D PHASE 3 IMPLEMENTATION PLAN INDEPENDENT AUDIT

**Task ID:** `INFLOURA-STEP5D-PHASE3-PLAN-AUDIT-001`  
**Audit Mode:** STRICT READ-ONLY INDEPENDENT PLAN AUDIT  
**Target Plan:** `docs/architecture/step-5d-phase3-implementation-plan.md` (Revision 1.0)  
**Audit Report Path:** `docs/evaluations/step5d-phase3-plan-audit-001-report.md`  
**Date:** 2026-11-25  
**Verdict:** **`FAIL — CORRECTIONS REQUIRED BEFORE IMPLEMENTATION.`**  

---

## 1. Baseline & Plan Document Hash Verification

### 1.1 Plan Document Cryptographic Verification
Computed independently via PowerShell (`Get-FileHash -Algorithm SHA256` and `[System.IO.File]::ReadAllLines`):

| Property | Supplied Claim | Independent Verification Result | Match |
|---|---|---|---|
| **File Path** | `docs/architecture/step-5d-phase3-implementation-plan.md` | Exists at exact workspace path | **EXACT MATCH** |
| **Line Count** | `567` lines | `567` lines | **EXACT MATCH** |
| **SHA-256** | `634566A8489566E975186F7FE77888516DB677633326B6004501974FFC3F3DED` | `634566A8489566E975186F7FE77888516DB677633326B6004501974FFC3F3DED` | **EXACT MATCH** |
| **Implementation Files on Disk** | Zero implemented (plan only) | Verified `packages/tools/src/social/` contains only 4 Phase 2 source files; `packages/tools/test/social/` contains only 2 Phase 2 test files; neither `credentials/` nor `oauth/errors.ts` exist | **EXACT MATCH** |

### 1.2 Toolchain & Working-Tree Context
- **Verified Toolchain:** Node.js `v24.18.0`, `pnpm 11.16.0`.
- **Git & Root Test Harness Limitation (Explicit Scope Boundary):** `git` CLI is not available on the default PowerShell `PATH` in this session, and the root test suite was intentionally not executed per strict audit rules. Therefore, branch (`main`), HEAD (`9d2a7c046f4663e25fea8f40c040b3f0656eb964`), dirty working-tree file counts, and the 81-suite / 1,315-assertion baseline are treated strictly as **supplied baseline context** rather than re-verified via Git/test execution in this turn.
- **No Modification Guarantee:** Target plan `docs/architecture/step-5d-phase3-implementation-plan.md` and all repository source/test/schema/config files remain untouched.

---

## 2. Files Inspected

- **Target Document Under Audit:**
  - [`docs/architecture/step-5d-phase3-implementation-plan.md`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/docs/architecture/step-5d-phase3-implementation-plan.md#L1-L567)
- **Repository Source & Configuration Cross-Checked:**
  - [`apps/api/src/routes/v1/social.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/social.ts) (complete inspection, lines 1–906)
  - [`apps/api/src/routes/v1/index.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/index.ts)
  - [`apps/api/src/server.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/server.ts)
  - [`apps/api/src/config/env.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/config/env.ts)
  - [`apps/api/src/security/media-ticket.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/security/media-ticket.ts)
  - [`apps/api/src/test-step58-oauth-identity.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step58-oauth-identity.ts)
  - [`apps/api/src/test-step36-production-auth.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step36-production-auth.ts)
  - [`apps/api/src/test-step69-cors-security.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step69-cors-security.ts)
  - [`packages/schemas/src/social.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/schemas/src/social.ts)
  - [`packages/database/src/schema/social.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/schema/social.ts)
  - [`packages/database/src/migrations/step5d-social-migration.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/migrations/step5d-social-migration.ts)
  - [`packages/database/src/interfaces/social.interface.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/interfaces/social.interface.ts)
  - [`packages/database/src/repositories/social-account.repository.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/repositories/social-account.repository.ts)
  - [`packages/database/src/repositories/credential-vault.repository.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/repositories/credential-vault.repository.ts)
  - [`packages/database/src/errors.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/database/src/errors.ts)
  - [`packages/shared/src/secret-sanitizer.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/shared/src/secret-sanitizer.ts)
  - [`packages/tools/package.json`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/package.json), [`packages/tools/tsconfig.json`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/tsconfig.json), [`packages/tools/src/index.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/index.ts), [`packages/tools/src/app-container.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/app-container.ts)
  - [`packages/tools/src/social/crypto/aes-gcm-vault.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/social/crypto/aes-gcm-vault.ts), [`packages/tools/src/social/crypto/key-validator.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/social/crypto/key-validator.ts), [`packages/tools/src/social/oauth/pkce-service.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/social/oauth/pkce-service.ts), [`packages/tools/src/social/oauth/oauth-state-service.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/social/oauth/oauth-state-service.ts)
  - [`packages/tools/src/web-research/config.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/config.ts), [`packages/tools/src/web-research/index.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/index.ts), [`packages/tools/src/web-research/provider-factory.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/provider-factory.ts), [`packages/tools/src/web-research/retry.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/retry.ts), [`packages/tools/src/web-research/deep-research/safe-fetcher.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/safe-fetcher.ts)
  - [`packages/tools/src/instaflow/http-client.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/instaflow/http-client.ts), [`packages/tools/src/instaflow/provider-factory.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/instaflow/provider-factory.ts), [`packages/tools/src/execution/instagram/instagram-adapter.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/execution/instagram/instagram-adapter.ts)
  - [`packages/tools/test/social/test-vault-pkce.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/test/social/test-vault-pkce.ts), [`packages/tools/test/social/test-oauth-state.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/test/social/test-oauth-state.ts)
  - [`scripts/run-all-tests.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/scripts/run-all-tests.ts), [`render.yaml`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/render.yaml), [`docs/architecture/step-5d-reconstruction-architecture-plan.md`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/docs/architecture/step-5d-phase3-implementation-plan.md)

---

## 3. Verified Facts vs. Assumptions

| Claim / Area | Classification | Verified Reality |
|---|---|---|
| Plan path, 567 lines, SHA-256 `634566...3DED` | **Verified Fact** | Matches filesystem and `Get-FileHash` output byte-for-byte. |
| `packages/tools/tsconfig.json` excludes `test/` from `dist/` | **Verified Fact** | `include: ["src/**/*"]`, `rootDir: "./src"`. Putting Suite 82 in `packages/tools/test/social/test-step59-platform-clients.ts` accurately matches Suites 79 & 80. |
| Phase 1 schemas/repos support `SocialCredentialResolver` without migrations | **Verified Fact** | `ISocialAccountRepository.getById(id, workspaceId)` and `ICredentialVaultRepository.getBySocialAccountId(socialAccountId, workspaceId)` exist; `Aes256GcmVault.decrypt({..., keyVersion}, aad)` exists. |
| `SecretSanitizer` misses `refresh_token`, `refreshToken`, `code_verifier` | **Verified Fact** | Verified in `packages/shared/src/secret-sanitizer.ts#L27,L115-L124`. Plan's finding is factual. |
| Google OAuth revocation supports `/revoke` & returns HTTP 400 `invalid_token`; LinkedIn lacks public `/revoke` endpoint | **Verified Fact** | Cross-checked against official Google Identity & Microsoft Learn OAuth 2.0 documentation. |
| `Secret` & `NODE_ENV` consistency across `server.ts` and `social.ts` | **Unresolved Plan Defect** | Plan Section 6.2 contains a raw draft `*(Wait: ...)*` comment suggesting `(options as any)?.oauthNodeEnv` on `server.ts` while Section 3 marks `server.ts` unmodified, and fails to guard injected mocks in production. |
| `authorizedFetch` "origin-pinned" prevents SSRF/header bypasses | **Defective Claim** | Plan checks `parsed.hostname` rather than exact `parsed.origin` / empty `port`, leaves methods unconstrained, misses forbidden headers (`Proxy-Authorization`, `Cookie`, `Host`), and omits input type/TOCTOU & error scrubbing rules. |
| Baseline Git HEAD & 81-suite test pass count | **Supplied Context (Assumed Unchanged)** | Not re-verified via Git CLI (`git` not on PATH) or test execution (prohibited by audit instructions). |

---

## 4. Plan-to-Source Consistency Assessment

### 4.1 What Matches Repository Reality Accurately
1. **File Layout & Build Boundaries:** `packages/tools/src/social/oauth/*`, `packages/tools/src/social/credentials/*`, and `packages/tools/test/social/test-step59-platform-clients.ts` fit cleanly into existing `@infloura/tools` conventions (`packages/tools/tsconfig.json` compiles `src/` only; `scripts/run-all-tests.ts` runs `test/` via `tsx`).
2. **Reuse of Existing Components:** Correctly avoids inventing duplicate adapters (`IExecutionAdapter` / `AdapterRegistry`), duplicate database migrations, or duplicating `StrictBooleanEnvSchema` (`packages/tools/src/web-research/config.ts#L7`, exported via `packages/tools/src/web-research/index.ts#L6`).
3. **Preservation of Suite 81 & Production Boot:** Correctly diagnoses why `Test 1` of Suite 81 expects Google URL shapes on `/authorize` even in test mode, why `options.mockProvider` compatibility matters for Tests 6, 8, 9, 10, 13, 14 of Suite 81, and why `Suites 36 & 69` (`buildServer({ config: { NODE_ENV: 'production' } })` without social secrets) require non-crashing plugin startup.

### 4.2 Consistency Inconsistencies Found
- **Contradiction in `apps/api/src/server.ts` Status:** Section 3 (`#L251`) claims `server.ts` is `"UNMODIFIED BY DESIGN"`, whereas Section 6.2 (`#L436`) contains an unedited author TODO note proposing `server.ts` pass `(options as any)?.oauthNodeEnv`.
- **Error Code Claim vs Actual `social.ts` Error Handler:** Section 6.2 (`#L435`) states misconfigured production routes fail closed with `HTTP 500 OAUTH_PROVIDER_NOT_CONFIGURED / INTERNAL_SERVER_ERROR`, whereas [`social.ts#L196`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/social.ts#L196) hardcodes `INTERNAL_SERVER_ERROR` and `/callback` lines 471–552 would catch anything inside exchange as HTTP 502 `PROVIDER_TOKEN_EXCHANGE_FAILED` unless explicitly separated before `consumeState()`.
- **Database Error Classifier Mapping:** Plan Section 4.2 (`#L317`) notes `OAuthPlatformError` is caught by `instanceof` check in `social.ts`, which works for `/callback`, **but `/authorize` (`social.ts#L217-L297`) currently has zero `try/catch` around URL generation** — meaning any thrown `OAuthClientConfigurationError` / `OAuthMockForbiddenInProductionError` on `/authorize` hits `fastify.setErrorHandler` directly (`#L168-L201`).

---

## 5. Security & Adversarial Findings (All Findings)

### Finding F-01 — HIGH (BLOCKS IMPLEMENTATION): `authorizedFetch` Origin-Pinning, Method, Header & Input-Normalization Bypasses

- **Severity:** `HIGH`
- **Blocks Implementation:** **YES**
- **Location:** Plan Section 5.2 ([`step-5d-phase3-implementation-plan.md#L365-L373`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/docs/architecture/step-5d-phase3-implementation-plan.md#L365-L373)) & Section 2.3.B (`#L192`); compared against existing repository SSRF defenses in [`packages/tools/src/web-research/deep-research/safe-fetcher.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/safe-fetcher.ts) and [`apps/api/src/config/env.ts#L19-L55`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/config/env.ts#L19-L55).
- **Verified Evidence:**
  1. **Alternate Port Bypass (`hostname` vs `origin`):** Line 369 validates `parsed.hostname` against `['www.googleapis.com', 'upload.googleapis.com']` / `['api.linkedin.com']` rather than asserting `parsed.port === ''` or exact `parsed.origin` match (`https://www.googleapis.com`). In WHATWG URL parsing, `new URL('https://www.googleapis.com:8443/youtube/v3/channels').hostname` is `'www.googleapis.com'`.
  2. **URL Object TOCTOU / `Request` Input Ambiguity:** Line 366 executes `new URL(url.toString())` without strictly restricting input to `typeof url === 'string' || url instanceof URL` or specifying that ONLY `parsed.href` is passed to `fetchImpl`. Passing a `{ toString() }` object that returns an approved URL on the first call and an attacker URL on the second call, or passing a `Request` object at runtime, creates a bypass surface.
  3. **Missing HTTP Method Restrictions:** Section 5.1 line 335 allows arbitrary `RequestInit`, and Section 5.2 defines **no** method allowlist (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`), leaving `TRACE`, `CONNECT`, or malformed/control-character verbs unrestricted.
  4. **Incomplete Header & Redirect Hardening:** Line 372 checks only caller `'authorization'` override. It omits blocking ambient/smuggling headers (`proxy-authorization`, `cookie`, `host`), ignores CRLF/control character checks on custom header keys/values (which `safe-fetcher.ts#L69` explicitly guards), does not restrict spreading arbitrary `init` keys (`integrity`? no, specifically `redirect` precedence if mis-ordered), and lacks a defense-in-depth `if (res.status >= 300 && res.status < 400)` abort check when a custom/mock `fetchFn` returns 3xx rather than throwing on `redirect: 'error'`.
  5. **Missing Transport Exception Scrubbing & Timeout/Buffer-Reuse Guard:** Section 5.2 specifies zero timeout or `AbortSignal` ceiling inside `authorizedFetch`, does not scrub `Authorization: Bearer ...` from errors thrown by `fetchImpl` (e.g. if a proxy/network wrapper embeds headers in error properties), and does not guard against an un-awaited concurrent `authorizedFetch` executing mid-flight after `withAuthorizedSession` exits `finally` (or fail closed if `tokenBuf` length/disposal checks fail).
  6. **Unbounded Test Origin Override Risk:** Line 367 allows constructor-injected `allowedOrigins` gated only by `NODE_ENV !== 'production'`, without enforcing an explicit internal test seam or `https:`/`127.0.0.1` loopback-only constraint.
- **Concrete Failure Scenario:** A future Step 6 caller (or template injection into an upload endpoint URL) passes `https://www.googleapis.com:9443/upload` or an HTTP `TRACE` request with `Proxy-Authorization` or an unawaited `authorizedFetch` call whose `fetch` error embeds headers, bypassing `hostname` pinning or leaking secrets in unhandled rejections.
- **Required Correction:**
  1. Require `typeof url === 'string' || url instanceof URL` (reject `Request` and arbitrary objects); normalize via `new URL(...)`, require `parsed.protocol === 'https:'`, `parsed.port === ''`, `parsed.username === ''`, `parsed.password === ''`, exact `parsed.origin` match in `['https://www.googleapis.com', 'https://upload.googleapis.com']` or `['https://api.linkedin.com']`, and pass strictly `parsed.href` to `fetchImpl`.
  2. Enforce uppercase method allowlist `['GET', 'POST', 'PUT', 'PATCH', 'DELETE']` (default `'GET'`).
  3. Reject caller headers containing `authorization`, `proxy-authorization`, `cookie`, `cookie2`, or `host` (case-insensitive via normalized `Headers`), validate non-control characters, set `redirect: 'error'` **after** cloning options, and also reject any `300 <= response.status < 400` returned by `fetchImpl`.
  4. Enforce bounded per-request `timeoutMs` chained with `init?.signal`, catch/scrub any thrown error via `SecretSanitizer` + exact bearer token removal before rethrowing, and track active in-flight calls inside `withAuthorizedSession` (rejecting post-disposal or concurrent post-exit dispatch; failing closed if active `fetch` attempts outlive session disposal).
  5. Restrict any `testAllowedOrigins` test seam using an explicit test token/config check that fails closed in production (`nodeEnv === 'production' || process.env.NODE_ENV === 'production'`).

---

### Finding F-02 — HIGH (BLOCKS IMPLEMENTATION): Missing Production Mock Guards on `socialRoutes` Injection Paths, Unresolved Draft Note & Route Failure Semantics

- **Severity:** `HIGH`
- **Blocks Implementation:** **YES**
- **Location:** Plan Section 6.2 (`#L429-L436`) vs [`apps/api/src/routes/v1/social.ts#L115,L168-L201,L471-L552`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/social.ts#L115), [`apps/api/src/server.ts#L193-L203`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/server.ts#L193-L203), and [`packages/tools/src/app-container.ts#L256-L267`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/app-container.ts#L256-L267).
- **Verified Evidence:**
  1. **Production Mock Bypass via DI Paths #1–#3:** Plan Section 6.2 lines 431–435 checks `options.mockProvider`, `options.platformClients`, and `options.platformClientFactory` **before** calling `createOAuthPlatformClient`. Unlike `packages/tools/src/app-container.ts#L256-L267` (which enforces `if (isProduction && !allowMock && isMock(injected)) throw`), the plan contains **zero guard** preventing an injected `MockOAuthClient` or `mockProvider` from running in production.
  2. **Unresolved Draft Specification & Self-Contradiction:** Line 436 embeds a raw planning note (`*(Wait: Also verify how config.NODE_ENV interacts ... via (options as any)?.oauthNodeEnv...)*`) proposing an untyped `as any` escape hatch in `server.ts`, directly contradicting Section 3 (`#L251`, `"server.ts: UNMODIFIED BY DESIGN"`). Moreover, using only `process.env.NODE_ENV` (line 435) leaves `buildServer({ config: { NODE_ENV: 'production' } })` inconsistent with `ApiKeyAuthenticator` and CORS in `server.ts#L124,L182`.
  3. **Callback State-Burn & Wrong 502 Status Ordering:** Line 431 does not specify executing `resolvePlatformClient(provider)` *before* `stateService.consumeState(...)` (`social.ts#L381`) or *outside* the `try { ... } catch` token-exchange block (`social.ts#L471-L552`). Calling `resolvePlatformClient` at line 471 causes missing production OAuth credentials (`OAuthClientConfigurationError`) to burn the single-use state nonce and return HTTP `502 PROVIDER_TOKEN_EXCHANGE_FAILED` instead of HTTP `500` pre-flight config rejection; and on `/authorize`, line 196 returns hardcoded `INTERNAL_SERVER_ERROR` rather than the claimed `OAUTH_PROVIDER_NOT_CONFIGURED`.
- **Concrete Failure Scenario:** In production (`config.NODE_ENV === 'production'`), if `server.ts` is initialized via config object (or `mockProvider`/`MockOAuthClient` is inadvertently wired in staging config), `/v1/social/*` executes mock tokens with zero error; conversely, when Google client credentials are missing in production, `/v1/social/YOUTUBE/callback` consumes the user's state token and returns a misleading `502 PROVIDER_TOKEN_EXCHANGE_FAILED`.
- **Required Correction:**
  1. Remove the raw draft note in line 436. Make a clean, single architectural choice for `nodeEnv` in `SocialRoutesOptions` (`oauthNodeEnv?: EnvConfig['NODE_ENV']` forwarded cleanly by `server.ts` from `config.NODE_ENV` alongside `socialOptions` ONLY for provider client selection — NOT changing Phase 2's vault/state startup guard so Suites 36 & 69 remain 100% intact, OR document explicitly if `socialRoutes` relies on `process.env.NODE_ENV` everywhere and explain the exact trade-off; forwarding a typed `platformNodeEnv` cleanly eliminates `as any` and fixes `config.NODE_ENV` parity).
  2. Add an explicit runtime fail-closed check across ALL resolution paths (#1–#4) in `social.ts`: if `effectiveNodeEnv === 'production'` and `!allowMockOAuth` and (`client.isMock === true` or `options?.mockProvider` is active), throw `OAuthMockForbiddenInProductionError`.
  3. Resolve `client = resolvePlatformClient(provider)` **before** state creation in `/authorize` and **before** `stateService.consumeState()` in `/callback`, and explicitly handle `OAuthClientConfigurationError` / `OAuthMockForbiddenInProductionError` in `social.ts` returning sanitized HTTP `500 OAUTH_PROVIDER_NOT_CONFIGURED` (with security headers, zero secret leakage).

---

### Finding F-03 — MEDIUM (CORRECTION NEEDED): Provider Contract Precision (`UNSUPPORTED_LOCAL_DISCARD_ONLY`, Boolean Coercion in `expires_in`, Missing Edge Guards)

- **Severity:** `MEDIUM`
- **Blocks Implementation:** **YES (Bundled with pre-implementation revision)**
- **Location:** Plan Section 2.3.A (`#L104-L135`), Section 4.1 (`#L270-L273`), Section 4.2 (`#L305-L311`).
- **Verified Evidence:**
  1. **LinkedIn Revocation Guarantees Misrepresented:** Calling `LinkedInOAuthClient.revokeToken()`'s result `UNSUPPORTED_LOCAL_DISCARD_ONLY` (lines 128, 273) asserts two things a stateless Phase 3 HTTP client cannot guarantee: (a) Phase 3 does **not** perform local credential deletion (Phase 4 owns persistence), and (b) local deletion does **not** invalidate active LinkedIn bearer/refresh tokens on LinkedIn's servers (they remain valid until expiry — 60 days access / 365 days refresh — or manual user revocation in LinkedIn Privacy Settings).
  2. **`z.coerce.number()` Boolean/Truthy Smuggling:** Section 4.2 line 307 validates token responses with `expires_in: z.coerce.number().finite().positive().optional().default(3600)`. In JavaScript/Zod, `Number(true) === 1`, so `{ "access_token": "abc", "expires_in": true }` silently passes validation as 1-second TTL instead of triggering `OAuthResponseValidationError`!
  3. **Missing Input Guards on Mandatory Provider Params:** `YouTubeOAuthClient.exchangeAuthorizationCode` accepts `ExchangeAuthorizationCodeInput` where `codeVerifier?: string` (optional for shared interface compatibility with LinkedIn confidential clients), yet Section 4.1 omits specifying fail-closed rejection when `codeVerifier` is empty/missing on `YOUTUBE` (before hitting Google). Similarly, `YouTubeOAuthClient.revokeToken` must fail locally on empty `token` rather than sending `token=` to Google (which returns HTTP 400 `invalid_token` and would falsely resolve `ALREADY_INVALID_OR_REVOKED`).
- **Concrete Failure Scenario:** Phase 4 or logs treat `UNSUPPORTED_LOCAL_DISCARD_ONLY` as confirmation that local cleanup already happened or LinkedIn session access ceased; malformed token responses with `expires_in: true` persist invalid 1-second expiry records; empty revoke tokens return `ALREADY_INVALID_OR_REVOKED`.
- **Required Correction:**
  1. Rename `OAuthRevocationStatus` value to `'PROVIDER_REVOCATION_UNSUPPORTED'` (documented explicitly that remote revocation does not exist on LinkedIn's public OAuth API and tokens remain active at LinkedIn until TTL expiry or user privacy revoke; Phase 4 owns local DB revocation state).
  2. Replace `z.coerce.number()` in `ProviderTokenResponseSchema` with strict numeric validation (`z.number().finite().positive()`, or rejecting booleans/objects explicitly) and add `refresh_token_expires_in: z.number().finite().positive().optional()` if inspecting LinkedIn refresh lifetimes.
  3. Explicitly require non-empty `code`, `redirectUri`, and (for `YouTubeOAuthClient`) non-empty `codeVerifier` on `exchangeAuthorizationCode`, and non-empty `refreshToken` / `token` on refresh & revoke before HTTP dispatch.

---

### Finding F-04 — MEDIUM (CORRECTION NEEDED): Missing Security & Lifecycle Test Vectors in Suite 82

- **Severity:** `MEDIUM`
- **Blocks Implementation:** **YES (Bundled with pre-implementation revision)**
- **Location:** Plan Section 7.2 ([`step-5d-phase3-implementation-plan.md#L459-L478`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/docs/architecture/step-5d-phase3-implementation-plan.md#L459-L478), Tests 10, 11, 12, 16, 18).
- **Verified Evidence:**
  Compare the 18 proposed tests against Audit Scope Requirement #5:
  1. **Test 16 misses key SSRF & header vectors:** Does not test port bypass (`https://www.googleapis.com:8443`), mutating `toString()` URL objects / `Request` object rejection, disallowed HTTP methods (`TRACE`, `CONNECT`), ambient smuggling headers (`Proxy-Authorization`, `Cookie`, `Host`), lowercase `authorization` header override, or runtime HTTP 302 defense if a custom `fetchFn` returns 302.
  2. **Buffer cleanup on failure/rejection/timeout untested:** Test 12 verifies disposal only on normal completion; **no test** verifies `tokenBuf.fill(0)` + `CredentialSessionDisposedError` when `operation(session)` throws synchronously, rejects asynchronously, or encounters an `AbortSignal` / request timeout.
  3. **`authorizedFetch` transport exception hygiene untested:** Test 11 only covers `IOAuthPlatformClient` errors; **no test** verifies bearer token non-leakage when `fetchImpl` throws an error containing header strings inside `authorizedFetch`.
  4. **Route-level production mock rejection untested:** Test 10 tests `createOAuthPlatformClient` directly, missing a `buildServer` integration test proving `/v1/social/*` rejects `MockOAuthClient` or `mockProvider` when production mode is active.
  5. **`options.mockProvider` shim compatibility untested in Suite 82:** Relies implicitly on Suite 81 rather than testing the unified shim in Suite 82 cleanly (or cross-verifying with Suite 81).
- **Concrete Failure Scenario:** Port bypass, `TRACE` verb, or leaked token buffer on `operation` rejection ships undetected because all 18 planned Suite 82 tests still pass.
- **Required Correction:** Expand Suite 82 (e.g., expanding Tests 10, 11, 12, 16 or splitting into 20–22 focused assertions) so every failure path listed above has a deterministic failing-before-fix assertion. Also include checking `credential.status = 'EXPIRED'` alongside timestamp expiration in Test 14, and test `provider` key-mismatch rejection (e.g., passing `YouTubeOAuthClient` under `'LINKEDIN'` key).

---

### Finding F-05 — LOW (NON-BLOCKING POLISH): Concrete Type Narrowing (`LiveOAuthPlatformClient` & Literal `provider`) + V8 String Caveat

- **Severity:** `LOW`
- **Blocks Implementation:** **NO**
- **Location:** Plan Section 2.3.A (`#L137-L162`), Section 5.2 (`#L363`), Section 6.2 (`#L420`).
- **Verified Evidence:**
  - `YouTubeOAuthClient` and `LinkedInOAuthClient` should narrow `readonly provider = 'YOUTUBE' as const` / `'LINKEDIN' as const` and `readonly isMock = false as const`, while `MockOAuthClient` narrows `readonly isMock = true as const`, defining `export type LiveOAuthPlatformClient = YouTubeOAuthClient | LinkedInOAuthClient` and enforcing `client.provider === requestedProvider` at runtime in `social.ts` so a YouTube client cannot be mapped to LinkedIn accidentally.
  - Section 5.2 line 363 mentions `tokenBuf.fill(0)` cleanly, and should explicitly note (matching Phase 2 Plan Rev 3.2) that while the `Buffer` is explicitly zeroed, the transient V8 string converted during `Headers.set()` remains subject to V8 garbage collection and cannot be deterministically overwritten in memory.
- **Concrete Failure Scenario:** Mis-wiring `{ LINKEDIN: youtubeClient }` via `SocialRoutesOptions.platformClients` compiles or runs without an immediate mismatch error.
- **Required Correction:** Add type narrowing + runtime `client.provider === provider` check in `resolvePlatformClient`, and clarify the V8 immutable string note in Section 5.2.

---

## 6. Provider Contract Assessment

### 6.1 Google / YouTube (`YouTubeOAuthClient`)
- **Verified Correct:**
  - `https://accounts.google.com/o/oauth2/v2/auth` with PKCE `S256`, `access_type=offline`, `prompt=consent`, `youtube.readonly` preserves existing `/authorize` output ([`social.ts#L262-L275`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/social.ts#L262-L275)) and Suite 81 Test 1 assertions.
  - `https://oauth2.googleapis.com/token` code exchange with `code_verifier` and refresh without expecting `refresh_token` in response match Google OAuth 2.0 semantics.
  - `https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true` strictly checks `items.length === 0` (`YouTubeChannelNotFoundError` -> HTTP 422), `UC...` ID prefix, and multi-channel count (NB-013), prohibiting Google `sub` fallback.
  - `https://oauth2.googleapis.com/revoke` (`POST` `x-www-form-urlencoded`, `token=...`) handling `200` and HTTP `400 { error: "invalid_token" }` matches official Google documentation.
- **Required Refinement (per F-03):** Reject empty `codeVerifier` on exchange and empty `token` on revoke before network I/O; enforce strict `z.number()` instead of `z.coerce.number()` for `expires_in`.

### 6.2 LinkedIn (`LinkedInOAuthClient`)
- **Verified Correct:**
  - `https://www.linkedin.com/oauth/v2/authorization` (`openid profile email`), confidential exchange at `https://www.linkedin.com/oauth/v2/accessToken` without sending unsolicited `code_verifier`, and identity resolution via `https://api.linkedin.com/v2/userinfo` (`sub`, `name` / `given_name` + `family_name`) match both [`social.ts#L278-L287,L512-L533,L659-L679`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/social.ts#L278-L287) and official Microsoft Learn documentation.
  - Correctly recognizes LinkedIn's lack of a public programmatic `/revoke` endpoint and avoids fabricating non-existent URLs; accurately notes programmatic refresh tokens are partner-gated.
- **Required Refinement (per F-03):** Replace `'UNSUPPORTED_LOCAL_DISCARD_ONLY'` with `'PROVIDER_REVOCATION_UNSUPPORTED'` so Phase 3 HTTP capability accurately states what it can and cannot guarantee.

---

## 7. Mock & Production Isolation Assessment

- **`MockOAuthClient` Provider Typing:** Keeping `provider: 'YOUTUBE' | 'LINKEDIN'` paired with `isMock: true` avoids polluting persisted `SocialPlatform` database enums with a fake `'MOCK'` platform while still supporting deterministic Google/LinkedIn auth URL shapes for Suite 81 Test 1.
- **Factory Isolation:** `createOAuthPlatformClient` cleanly models fail-closed production rejection (reusing `StrictBooleanEnvSchema`, rejecting disallowed mock in `production`, and throwing on missing `CLIENT_ID`/`CLIENT_SECRET`).
- **Route Isolation Gap (Blocking — F-02):** `social.ts` currently leaves injected `options.mockProvider`, `options.platformClients`, and `options.platformClientFactory` **unguarded** against accidental mock injection in `production`, and embeds an unresolved draft comment on forwarding `config.NODE_ENV` vs `process.env.NODE_ENV` without modifying `server.ts`. Fixing F-02 resolves all mock-bypass vectors while keeping `Suites 36, 68A, 69` and `render.yaml` startup non-crashing.

---

## 8. Test Coverage Assessment

- **Architecture & Harness Fit:** Suite 82 placement at `packages/tools/test/social/test-step59-platform-clients.ts` cleanly aligns with Suites 79 & 80 (`test-vault-pkce.ts`, `test-oauth-state.ts`) and respects `packages/tools/tsconfig.json`'s `src/`-only build scope. Real `buildServer()` E2E route verification (Test 17) and static anti-duplication guard (Test 18) are strong additions.
- **Identified Deficiencies (Blocking — F-04):** Missing failure-path buffer cleanup tests (throw/reject/timeout), port/method/header/redirect SSRF test vectors, `authorizedFetch` exception secret scrubbing test, and route-level production mock rejection test. Zero redundant tests identified across Tests 1–18; Tests 1–18 only need targeted additions/hardening.

---

## 9. Scope Boundaries, Cost & Dependency Review

- **Phase Boundaries Verified:** Plan cleanly excludes Phase 4 lease fencing (`acquireRefreshLease`, `commitRefreshedTokens`, `REFRESH_DESYNC_QUARANTINE`, workers), Step 6 publishing adapters (`YouTubeExecutionAdapter`, `LinkedInExecutionAdapter`), social REST CRUD endpoints, DB migrations, and Meta/Instagram OAuth changes (`InstaFlowClient` / `InstagramExecutionAdapter` / `INSTAGRAM_EXECUTION_ENABLED=false` untouched).
- **Cost & Dependencies Verified:** **₹0 incremental cost** and **0 new npm dependencies** (relies strictly on Node 24 native `fetch`/`AbortController`/`URL`, existing `zod`, and existing workspace packages).
- **Operational Caveats Accurately Identified:** Notes Google Testing consent 7-day expiry, 100-refresh-token limit, YouTube Data API quota considerations (from reconciliation), and future `youtube.upload` scope upgrade before Step 6. *(Note: Rate-limit quota consumption on `/channels?part=snippet&mine=true` is minimal — 1 unit per callback — and `isRetryable` on 429 prepares cleanly for Phase 4 backoff.)*

---

## 10. Official Verdict & Required Corrections Summary

```
========================================================================================
VERDICT: FAIL — CORRECTIONS REQUIRED BEFORE IMPLEMENTATION.
========================================================================================
```

Before requesting Phase 3 implementation authorization, revise [`docs/architecture/step-5d-phase3-implementation-plan.md`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/docs/architecture/step-5d-phase3-implementation-plan.md) to resolve **F-01 through F-04** (and optionally include F-05):

1. **Resolve F-01 (`authorizedFetch` Security Boundary):**
   - Reject non-string / non-`URL` targets (no `Request` or `{ toString() }`), validate `parsed.protocol === 'https:'`, `parsed.port === ''`, empty username/password, exact `parsed.origin` allowlist match, and forward canonical `parsed.href`.
   - Enforce HTTP method allowlist (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`).
   - Block caller `authorization`, `proxy-authorization`, `cookie`, `cookie2`, and `host` headers; check CRLF/control chars; place `redirect: 'error'` last and fail closed on any returned 3xx status.
   - Add bounded timeout/deadline handling, transport error scrubbing before rethrow, active call/post-disposal safety, and strictly production-locked `testAllowedOrigins` test seam.
2. **Resolve F-02 (Mock Isolation, `nodeEnv` Contract & Callback Ordering in `social.ts`):**
   - Remove the unresolved draft `*(Wait: ...)*` `(options as any)` comment in Section 6.2; decide cleanly and type-safely how `config.NODE_ENV` reaches provider client resolution (`server.ts` passing typed `platformNodeEnv` or clean contract without touching Phase 2 vault boot).
   - Enforce `isProduction && !allowMockOAuth && (client.isMock || options?.mockProvider)` rejection across ALL DI paths (#1–#4).
   - Resolve `client` before `/authorize` state minting and before `/callback` `consumeState()`, with explicit HTTP `500` configuration error handling (`OAUTH_PROVIDER_NOT_CONFIGURED`).
3. **Resolve F-03 (Provider Schema & Capability Honesty):**
   - Rename LinkedIn revocation result status from `'UNSUPPORTED_LOCAL_DISCARD_ONLY'` to `'PROVIDER_REVOCATION_UNSUPPORTED'`.
   - Use strict `z.number().finite().positive()` instead of `z.coerce.number()` for `expires_in`.
   - Require non-empty `codeVerifier` for `YouTubeOAuthClient.exchangeAuthorizationCode` and non-empty `token` for `revokeToken`.
4. **Resolve F-04 (Suite 82 Test Expansion):**
   - Add deterministic assertions for port bypass, invalid URL object/Request, disallowed method (`TRACE`), smuggling headers (`Proxy-Authorization`, `Cookie`), lowercase `authorization`, custom-fetch 302 defense, failure/rejection/timeout buffer cleanup, `authorizedFetch` thrown error scrubbing, and route-level production mock rejection.
5. **Apply F-05 (Non-Blocking Polish):**
   - Narrow `LiveOAuthPlatformClient` literal types + runtime `client.provider === requestedProvider` verification, and document the V8 string immutability caveat in Section 5.2.

---

## 11. Repository Cleanliness Confirmation

Strict read-only compliance verified: **zero** source files, tests, schemas, migrations, `package.json` dependencies, runtime configs, or existing documentation files (including the target plan `docs/architecture/step-5d-phase3-implementation-plan.md`) were modified or created during this audit, apart from inscribing this audit report at `docs/evaluations/step5d-phase3-plan-audit-001-report.md`.
