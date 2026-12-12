# INFLOURA — STEP 5D PHASE 3 PLAN REVISION 1.1 INDEPENDENT AUDIT

**Task ID:** `INFLOURA-STEP5D-PHASE3-PLAN-AUDIT-002`  
**Audit Mode:** STRICT READ-ONLY INDEPENDENT PLAN AUDIT  
**Target Plan:** `docs/architecture/step-5d-phase3-implementation-plan.md`  
**Target Revision:** `1.1` (`648` lines)  
**Verified Plan SHA-256:** `2DE24E4688C4BA67C4F8723425D24F94C92902BB510CB21711CD4D55775A923F`  
**Parent Audit:** `docs/evaluations/step5d-phase3-plan-audit-001-report.md` (`PASS/FAIL` prior: `FAIL`, verified unmodified SHA-256: `3B5C7A72373D52D46B90363A46DD368CA0F5C0AAEB93A20F871DA80E657E992A`)  
**Date:** 2026-11-26  
**Verdict:** **`PASS WITH NON-BLOCKING CONCERNS`**  
**Implementation Authorization Status:** **`NOT GRANTED`** *(Read-only plan audit only; establishes readiness for a separate implementation authorization decision.)*

---

## 1. Verified Baseline & Source Files Inspected

### 1.1 Cryptographic & Repository Baseline Verification

| Artifact | Verification Method | Verified Value | Match Status |
|---|---|---|---|
| **Target Plan (`docs/architecture/step-5d-phase3-implementation-plan.md`)** | `Get-FileHash -Algorithm SHA256`, `ReadAllLines().Count`, full read L1–L648 | SHA-256: `2DE24E4688C4BA67C4F8723425D24F94C92902BB510CB21711CD4D55775A923F`<br>Lines: `648`, Revision: `1.1` | **EXACT MATCH** |
| **Parent Audit (`docs/evaluations/step5d-phase3-plan-audit-001-report.md`)** | `Get-FileHash -Algorithm SHA256` | SHA-256: `3B5C7A72373D52D46B90363A46DD368CA0F5C0AAEB93A20F871DA80E657E992A` | **UNMODIFIED** |
| **Phase 2 Social Files On Disk** | `Get-ChildItem packages/tools/src/social, packages/tools/test/social` | Exact 6 existing Phase 2 files (`aes-gcm-vault.ts`, `key-validator.ts`, `oauth-state-service.ts`, `pkce-service.ts`, `test-oauth-state.ts`, `test-vault-pkce.ts`). Zero Phase 3 files exist. | **VERIFIED** |

*Baseline Scope Note:* Per audit boundary rules, the full monorepo test suite was not re-executed, and `git` CLI is unavailable on default PowerShell `PATH` in this environment. Accordingly, the 81-suite / 1,315-test-case baseline and working-tree counts (`main`, HEAD `9d2a7c0...`, dirty working tree) remain **supplied baseline context** rather than locally re-executed facts.

### 1.2 Source & Architecture Artifacts Inspected

- [`docs/architecture/step-5d-phase3-implementation-plan.md`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/docs/architecture/step-5d-phase3-implementation-plan.md#L1-L648) (complete read, all 648 lines)
- [`docs/evaluations/step5d-phase3-plan-audit-001-report.md`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/docs/evaluations/step5d-phase3-plan-audit-001-report.md#L1-L251)
- [`apps/api/src/server.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/server.ts#L45-L255)
- [`apps/api/src/routes/v1/index.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/index.ts#L1-L99)
- [`apps/api/src/routes/v1/social.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/social.ts#L1-L906)
- [`apps/api/src/test-step58-oauth-identity.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step58-oauth-identity.ts#L1-L803)
- [`apps/api/src/test-step36-production-auth.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step36-production-auth.ts#L1-L90)
- [`apps/api/src/test-step69-cors-security.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step69-cors-security.ts#L300-L550)
- [`packages/tools/src/web-research/deep-research/safe-fetcher.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/safe-fetcher.ts#L1-L400,L1390-L1450,L1645-L1665)
- [`packages/tools/src/app-container.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/app-container.ts#L1-L381)
- [`packages/shared/src/secret-sanitizer.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/shared/src/secret-sanitizer.ts#L1-L139)
- [`packages/tools/tsconfig.json`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/tsconfig.json#L1-L13)
- [`scripts/run-all-tests.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/scripts/run-all-tests.ts#L1-L110,L380-L455)

---

## 2. F-01 through F-05 Resolution Matrix

| Finding ID | Prior Severity | Resolution Status in Rev 1.1 | Exact Revision 1.1 References | Independent Verification Summary |
|---|---|---|---|---|
| **F-01** | `HIGH` | **RESOLVED** *(2 low non-blocking cautions noted: NBC-01, NBC-02)* | Section 2.3.B (`#L184-L249`)<br>Section 5.2 (`#L381-L433`)<br>Section 7.2 Tests 13–14, 18–20 (`#L555-L562`) | Enforces `typeof url === 'string' \|\| url instanceof URL` (rejecting `Request` and `{ toString() }`), single `new URL()` parse forwarding `parsed.href`, `https:` + `parsed.port === ''` + empty userinfo + exact `parsed.origin` matching (`YOUTUBE`: `https://www.googleapis.com`, `https://upload.googleapis.com`; `LINKEDIN`: `https://api.linkedin.com`), uppercase method allowlist (`GET/POST/PUT/PATCH/DELETE`), RFC 9110 header/CRLF validation, prohibition of `authorization`, `proxy-authorization`, `cookie`, `cookie2`, `host`, forced `redirect: 'error'` + runtime `300..399` status block, bounded per-request `timeoutMs` chained with `init?.signal`, sync/async transport error scrubbing, guaranteed `disposed = true` & `tokenBuf.fill(0)` on all exit paths, and `INTERNAL_TEST_SEAM_TOKEN`-gated non-prod test seams. |
| **F-02** | `HIGH` | **RESOLVED** *(1 low test-execution note: NBC-03)* | Section 2.2 (`#L99`)<br>Section 3 (`#L255, L286-L290`)<br>Section 6.2–6.3 (`#L460-L526`)<br>Section 7.2 Tests 21–22 (`#L563-L564`) | Eliminated unresolved draft `(options as any)` note; cleanly adds typed `platformNodeEnv` forwarding from [`server.ts#L197-L200`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/server.ts#L197-L200) into `SocialRoutesOptions` while keeping Phase 2's `vault`/`OAuthStateService` startup on `process.env.NODE_ENV` so Suites 36, 68A, 69 do not crash on boot; enforces production rejection of `client.isMock` and `options.mockProvider` across all 4 DI paths (`mockProvider`, `platformClients`, `platformClientFactory`, `createOAuthPlatformClient`); places `resolvePlatformClient()` before state creation in `/authorize` and strictly before `stateService.consumeState()` in `/callback`, mapping config/mock errors to sanitized HTTP `500 OAUTH_PROVIDER_NOT_CONFIGURED` (preventing burned state nonces and false `502 PROVIDER_TOKEN_EXCHANGE_FAILED`). Verified backward-compatible with all 16 tests in [`test-step58-oauth-identity.ts`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/test-step58-oauth-identity.ts) including Test 7 (`mockProvider` omitted in `NODE_ENV=test`) and Test 11 (`?error=access_denied`). |
| **F-03** | `MEDIUM` | **RESOLVED** | Section 2.3.A (`#L136-L148`)<br>Section 4.1–4.2 (`#L314-L364`)<br>Section 7.2 Tests 3–4, 10 (`#L545-L552`) | Replaced `z.coerce.number()` with `StrictPositiveFiniteNumberSchema = z.number().finite().positive()`, rejecting booleans (`true`/`false`), strings, `null`, `NaN`, `0`, negatives, `Infinity`, and arrays; added mandatory pre-dispatch validation for `code`, `redirectUri`, `codeVerifier` (YouTube), `refreshToken`, and `token` (revocation) preventing HTTP 400 `invalid_token` empty-string false positives; renamed LinkedIn status from `'UNSUPPORTED_LOCAL_DISCARD_ONLY'` to `'PROVIDER_REVOCATION_UNSUPPORTED'` with `tokenRemainsActiveUntilExpiry: true` and an explicit 3-layer boundary distinguishing provider revocation, local deletion, and Phase 4 reconciliation. |
| **F-04** | `MEDIUM` | **RESOLVED** *(Test-count terminology clarified in NBC-04)* | Section 7.1–7.3 (`#L530-L577`) | Expanded Suite 82 from 18 to **24 deterministic offline test cases** covering alternate ports, `TRACE`/unsafe verbs, prohibited headers/CRLF, `Request`/`toString()` URL smuggling, custom-fetch 302 defense, sync/async/timeout buffer disposal & post-exit races, `authorizedFetch` error scrubbing, production `buildServer()` mock rejection across all DI paths, pre-state error ordering (`/authorize` and `/callback`), strict `expires_in`, empty verifier/revoke token, and LinkedIn unsupported revocation semantics while preserving Suite 81. |
| **F-05** | `LOW` | **RESOLVED** | Section 2.3.A (`#L178-L182`)<br>Section 2.3.B (`#L248-L249`)<br>Section 5.2 (`#L429`)<br>Section 6.3 (`#L505`) | Narrows `YouTubeOAuthClient` (`'YOUTUBE' as const`, `isMock: false as const`), `LinkedInOAuthClient` (`'LINKEDIN' as const`, `isMock: false as const`), `MockOAuthClient` (`isMock: true as const`), defines `LiveOAuthPlatformClient` union, enforces runtime `client.provider === provider`, and explicitly documents V8 immutable string garbage-collection behavior vs `tokenBuf.fill(0)` across both Section 2.3.B (`#L249`) and Section 5.2 (`#L429`). |

---

## 3. Detailed Security, Wiring & Consistency Verification

### 3.1 Verification of `authorizedFetch` Safeguards (F-01)
Inspection of [`safe-fetcher.ts#L191-L215,L1419-L1429,L1653-L1665`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/safe-fetcher.ts#L191-L215) confirms Revision 1.1 aligns directly with Infloura's existing RFC 9110 regex, CRLF header rejection, sensitive header set, and `INTERNAL_TEST_SEAM_TOKEN` patterns without inventing extraneous HTTP abstractions:
- **Exact Origin & Port Defense (`#L394-L405`):** Checking `parsed.protocol === 'https:'`, `parsed.port === ''`, empty credentials, and `parsed.origin` against immutable per-provider sets closes `:8443` / alternate-port bypasses left open by `hostname`-only checks.
- **TOCTOU & `Request` Smuggling Defense (`#L396-L397`):** Restricting `url` strictly to `typeof url === 'string' || url instanceof URL` and forwarding strictly `parsed.href` defeats mutating `{ toString() }` wrappers and `Request` objects.
- **Method, Header & Redirect Hardening (`#L406-L420`):** Rejecting methods outside `GET/POST/PUT/PATCH/DELETE`, checking CRLF/NUL and forbidden headers (`authorization`, `proxy-authorization`, `cookie`, `cookie2`, `host`) before cloning into fresh `Headers`, forcing `redirect: 'error'` last alongside `credentials: 'omit'` / `referrerPolicy: 'no-referrer'`, and checking `response.status >= 300 && response.status < 400` closes redirect/override bypasses even under mock transports.

### 3.2 Verification of Server Wiring & Callback Behavior (`server.ts` & `social.ts`)
Direct cross-check against [`apps/api/src/server.ts#L193-L203`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/server.ts#L193-L203), [`apps/api/src/routes/v1/index.ts#L96-L98`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/index.ts#L96-L98), and [`apps/api/src/routes/v1/social.ts#L109-L552`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/apps/api/src/routes/v1/social.ts#L109-L552):
- `server.ts#L197-L200` already builds `socialOptions: { ...options?.socialOptions, dbInstance: ... }`. Adding `platformNodeEnv: options?.socialOptions?.platformNodeEnv ?? config.NODE_ENV` fits seamlessly without modifying `v1/index.ts` or breaking Suites 36 & 69 (whose `buildServer({ config: { NODE_ENV: 'production' } })` calls keep vault startup gated on `process.env.NODE_ENV` while protecting `/v1/social/*` with `platformNodeEnv: 'production'`).
- Moving `resolvePlatformClient(provider)` strictly before PKCE/state minting (`social.ts#L239`) on `/authorize` and right after cookie-presence verification (`social.ts#L375`) and strictly before `consumeState()` (`social.ts#L381`) on `/callback` cleanly prevents burning state nonces or misreporting configuration errors as `502 PROVIDER_TOKEN_EXCHANGE_FAILED`, while leaving Test 7 and Test 11 of Suite 81 intact.

### 3.3 Whole-Plan Consistency & Footprint Check
- **Footprint Consistency Verified (`12 Files`):** Section 3 (`#L253-L302`), Revision History (`#L22`), Section 6.2 (`#L483-L491`), Section 8 (`#L596`), and Section 10.3 (`#L637`) all consistently reflect `server.ts` modification (`7` new core + `1` new test + `4` modified = `12` files). Zero stale `11-file` references remain in active specification sections (the single `11` $\rightarrow$ `12` note accurately references Revision 1.0 in Revision History and Section 3's summary).
- **Phase Boundaries, Dependencies & Costs Verified:** Phase 4 workers/CAS, Step 6 publishing adapters, Direct Meta OAuth, InstaFlow edits, DB migrations, and paid external dependencies remain strictly out of scope (`#L607-L616`). Cost section (`#L641-L644`) strictly claims `₹0` **incremental external service cost** and `0` new npm packages.

---

## 4. Test Coverage Mapping & Accurate Test/Assertion Accounting

### 4.1 Invariant-to-Test Coverage Check

| Security / Contract Invariant | Suite 82 Coverage | Offline & Real Path Verification |
|---|---|---|
| Alternate-port SSRF & URL type TOCTOU | **Test 18** (`:8443`, `:1234`, `http://`, `user:pass@`, `Request`, `{ toString }`) | Offline mocked `fetchFn` exercising `SocialCredentialResolver`; verifies rejection prior to `fetchImpl`. |
| `TRACE`, unsafe verbs, forbidden headers, CRLF | **Test 19** (`TRACE`, `CONNECT`, `GET\r\n`, `Authorization`, `authorization`, `Proxy-Authorization`, `Cookie`, `Cookie2`, `Host`, bad RFC 9110 names, `\r\n\0`) | Offline exercising `SocialCredentialResolver`; verifies rejection before `fetchImpl`. |
| Redirect rejection (incl. custom `fetchFn` 302) & error scrubbing | **Test 20** (`redirect: 'error'`, forced `302` response, `fetchImpl` error with bearer token, production `testSeams` lock) | Offline exercising `SocialCredentialResolver`; catches misbehaving custom fetch & transport secret leaks. |
| Sync/async/timeout buffer cleanup & concurrent post-exit use | **Test 13 & Test 14** (normal completion, sync throw, async rejection, fetch timeout, post-exit/concurrent call) | Uses real SQLite `:memory:` + `Aes256GcmVault` + observable `Buffer`; verifies `disposed === true` & `tokenBuf` zeroing. |
| Production `buildServer()` mock rejection across DI & provider mismatch | **Test 21** (`platformClients`, `mockProvider`, `platformClientFactory`, `{ LINKEDIN: youtubeClient }`) | Exercises real `buildServer()` -> `v1Routes` -> `socialRoutes` injection path. |
| Missing provider config & pre-state ordering | **Test 22** (`/authorize` 0 rows in `oauth_states`; `/callback` `is_consumed === 0` + `500` not `502`) | Exercises real `buildServer()` + SQLite `:memory:` state inspection. |
| Strict `expires_in` schema & empty pre-dispatch verifier/token | **Test 3 & Test 4** (`true`, `"3600"`, `null`, `NaN`, `0`, `-1`, `Infinity`; empty `codeVerifier`/`refreshToken`/`token`) | Exercises real `YouTubeOAuthClient`/`LinkedInOAuthClient` Zod parser & input guards (`fetchCallCount === 0`). |
| LinkedIn `PROVIDER_REVOCATION_UNSUPPORTED` semantics | **Test 10** (`fetchCallCount === 0`, `supportedAtProvider: false`, `tokenRemainsActiveUntilExpiry: true`) | Exercises real `LinkedInOAuthClient.revokeToken` vs `YouTubeOAuthClient.revokeToken`. |
| Suite 81 regression & zero inline `fetch` duplication | **Test 23 & Test 24** (+ full Suite 81 regression on implementation) | Exercises `buildServer()` with real clients (`fetchFn`) + `mockProvider` shim + static inspection of `social.ts`. |

### 4.2 Precise Test & Assertion Accounting

- **Distinction Between Test Cases and Individual Assertions:** In [`scripts/run-all-tests.ts#L385-L450`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/scripts/run-all-tests.ts#L385-L450), each registered suite returns `{ passed, total }`, counting **discrete test cases** (not individual `assert.*` statements; each test case executes multiple `assert.*` checks).
- **Suite 82 Count:** Defines **24 discrete test cases** (covering $\ge 60$ individual behavioral `assert.*` invariants across Tests 1–24).
- **Baseline & Projected Totals (Clearly Marked as Projection):**
  - *Supplied Baseline Context (Not Re-Executed Here):* `81` suites, `1,315` counted test cases across `scripts/run-all-tests.ts`.
  - *Suite 82 Addition (Planned):* `+1` suite, `+24` counted test cases (`test-step59-platform-clients.ts`).
  - *Projected Monorepo Total Post-Implementation:* **`82` suites / `1,339` counted test cases** (`1315 + 24`, projection subject to implementation verification).

---

## 5. Remaining Non-Blocking Concerns (Tracked for Implementation Phase)

Zero blocking defects remain in Revision 1.1. The following four non-blocking implementation cautions are recorded cleanly:

1. **NBC-01 (`LOW` — Unused `inFlightCount` Variable in Section 5.2 `#L426-L428`):**
   - `withAuthorizedSession` increments/decrements `inFlightCount` inside `authorizedFetch`, but the `finally` block at line 428 specifies setting `disposed = true` and zeroing `tokenBuf` without explicitly checking or throwing/logging if `inFlightCount > 0` on exit (i.e., if an illegal caller left an unawaited background `authorizedFetch` pending). During implementation, either assert `inFlightCount === 0` (throwing `CredentialSessionDetachedAsyncError` after zeroing) or omit the unused counter.
2. **NBC-02 (`LOW` — Defensive OR Condition on `testSeams` Production Lock in Section 5.2 `#L432`):**
   - Line 432 writes `(options?.nodeEnv ?? process.env.NODE_ENV) === 'production'`. During implementation, prefer `options?.nodeEnv === 'production' || process.env.NODE_ENV === 'production'` (matching [`safe-fetcher.ts#L1661`](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/safe-fetcher.ts#L1661)) so no caller can pass `nodeEnv: 'test'` to bypass `process.env.NODE_ENV === 'production'` even when holding `INTERNAL_TEST_SEAM_TOKEN`.
3. **NBC-03 (`LOW` — Test Execution Hygiene for Suite 82 Tests 4, 20, 21, 22):**
   - In **Tests 21 & 22 (`#L563-L564`)**, when testing `/v1/social/YOUTUBE/authorize` on `buildServer({ config: { NODE_ENV: 'production' } })`, the test must provide valid API-key credentials (or test `ApiKeyAuthenticator`) because `requireAuth(['social:write'])` executes prior to Step 3 `resolvePlatformClient()`, whereas `/callback` reaches Step 5 directly without API headers.
   - Enforce `.trim().length > 0` on pre-dispatch checks (**Test 4**) and construct `OAuthTransportError` without attaching unredacted raw `cause` objects (**Test 20**).
4. **NBC-04 (`LOW` — Test-Case vs Assertion Terminology):**
   - Revision 1.1 refers to Suite 82's 24 items interchangeably as "24 tests" and "24 assertions" to mirror Phase 2's `run-all-tests.ts` counter naming. Post-implementation verification reports should cite `24 test cases` (distinct from internal `assert.*` counts).

---

## 6. Official Audit Verdict & Authorization Status

```
========================================================================================
VERDICT: PASS WITH NON-BLOCKING CONCERNS
IMPLEMENTATION AUTHORIZATION: NOT GRANTED (REQUIRES SEPARATE AUTHORIZATION)
========================================================================================
```

**Readiness Conclusion:** `docs/architecture/step-5d-phase3-implementation-plan.md` (Revision `1.1`, SHA-256 `2DE24E4688C4BA67C4F8723425D24F94C92902BB510CB21711CD4D55775A923F`) completely resolves Audit #001 findings **F-01 through F-05**, aligns accurately with the repository's actual `server.ts` / `social.ts` / `safe-fetcher.ts` / `packages/tools/tsconfig.json` architecture, and is **ready for separate Phase 3 implementation authorization**, subject to tracking non-blocking cautions NBC-01 through NBC-04.

---

## 7. Repository Cleanliness & Read-Only Confirmation

Strict read-only compliance verified: **zero** edits occurred to `docs/architecture/step-5d-phase3-implementation-plan.md`, `docs/evaluations/step5d-phase3-plan-audit-001-report.md`, source files, tests, schemas, migrations, `package.json`, or configuration files. Only this independent evaluation report was created at `docs/evaluations/step5d-phase3-plan-audit-002-report.md`.
