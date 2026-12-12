# INFLOURA — Post-Phase 4 Roadmap & Dependency Reconciliation Report

**Task:** Post-Phase 4 Roadmap & Dependency Reconciliation (`STRICT READ-ONLY`)  
**Date:** `2026-11-27`  
**Prior Milestone:** `STEP 5D PHASE4 — CLOSED, PASS WITH NON-BLOCKING CONCERNS`  
**Closure Artifact:** `docs/evaluations/step5d-phase4-closure-001-report.md` (`SHA-256: 242EE000EAAAE0ECBB9A5A87FAEE62E1EB5A2E225FC08C249D2EAD5B3A357226`)

---

## 1. Current Verified Repository Baseline

- **Git Branch & HEAD:** `main` @ `9d2a7c046f4663e25fea8f40c040b3f0656eb964` (`feat(infloura): implement step 69 cors security remediation and fail-closed origin allowlist`), tracking `origin/main`.
- **Pre-Report Working-Tree Counts:** `STAGED=0`, `MODIFIED=87`, `UNTRACKED=99` (preserving the pre-existing multi-step working tree plus closed Step 5D Phase 1–4 deliverables).
- **Verified Step 5D Foundation Chain (`Phase 1`–`Phase 4` Complete):**
  - **Phase 1:** SQLite social relational schemas, composite tenant foreign key `(social_account_id, workspace_id)`, `credential_revocation_reconciliations`, and repositories (`step5d-social-migration.ts` untouched, `SHA-256: E1F408CAA71B8995499145CC2031E398D3FCAAC776ABD441DAC74C69B0D32C00`).
  - **Phase 2:** AES-256-GCM vault with length-prefixed canonical AAD, RFC 7636 PKCE, 5-part AEAD state tokens with dual-key rotation, Fastify `/v1/social/:provider/authorize` & `/callback` routes (`PASS WITH NON-BLOCKING CONCERNS`).
  - **Phase 3:** `YouTubeOAuthClient`, `LinkedInOAuthClient`, `MockOAuthClient`, fail-closed provider factory, strict origin/port/method/header/redirect/timeout-pinned `SocialCredentialResolver`, and Suite 82 (`29/29`), closed after remediation audit (`docs/evaluations/step5d-phase3-remediation-audit-002-report.md`, `PASS WITH NON-BLOCKING CONCERNS`).
  - **Phase 4:** Proactive refresh lease manager/worker, durable revocation worker, `PENDING_REVOCATION` `409` reconnect lockout, `/v1/social/accounts`, `/disconnect`, `/revocation-retry`, `/reconciliations` RBAC routes, additive `migrateSocialIntegrationsPhase4`, dual launcher/worker parity (`apps/api/src/launcher.ts`, `apps/worker/src/index.ts`), Suite 83 (`21/21` cases, `194` assertions), and `15/15` targeted suites (`271/271` cases) verified in `docs/evaluations/step5d-phase4-implementation-audit-001-report.md` (`0B599C5DDD6E836E3129F76FA9AFF6E9BF1E86C5C5F9F09C256EFE9B3C021422`) and closed in `docs/evaluations/step5d-phase4-closure-001-report.md` (`242EE000...`).
- **Preserved Guardrails & Cost Baseline:** `INSTAGRAM_EXECUTION_MODE='MOCK'`, `INSTAGRAM_EXECUTION_ENABLED=false`, `INFLOURA_INSTAFLOW_PROVIDER='mock'`, `docs/evaluations/step25-live-e2e-report.md` unchanged (`SHA-256: 60A8D6418FF0E48F7442439BE03148376784DFE91AF8758BA36747272E886A4A`), zero Phase 4 dependencies added, `₹0` external service cost invariant intact.

---

## 2. Existing Roadmap & Document Evidence

| Document Path | Status on Disk | Relevant Roadmap Evidence |
|---|---|---|
| `docs/PRD.md` | Approved V1 PRD | Core autonomous loop: Trend -> Opportunity -> Content Strategy -> Multi-Format Copy (Reels/Shorts/LinkedIn/X/carousels) -> **HITL Approval** -> Execution -> Analytics -> Marketing Memory; strict `₹0` infrastructure cost. |
| `docs/TRD.md` | Approved V1 TRD | TypeScript NodeNext monorepo (`apps/web`, `apps/api`, `apps/worker`, `packages/*`), SQLite WAL local storage, Fastify v5 + Zod, strict Hermes decoupling. |
| `docs/architecture/step-5d-reconstruction-architecture-plan.md` | Active Architecture Proposal (Rev `2.0`) | Explicitly bounds Step 5D to **4 phases (`Phase 1`–`Phase 4`)** for OAuth & credential vaulting, preserves Instagram M2M via InstaFlow, defers **YouTube & LinkedIn publishing adapters + telemetry** to **Step 6**, and records unresolved owner decisions (`Section 14`: direct Meta OAuth vs InstaFlow, live provider credentials). |
| `docs/architecture/step-5d-phase1-implementation-plan.md` .. `step-5d-phase4-implementation-plan.md` | Implemented (`Phases 1–4` closed) | Explicitly exclude Step 6 publishing adapters (`YouTubeExecutionAdapter`, `LinkedInExecutionAdapter`), OAuth scope changes (`D-04`), direct Meta OAuth, and `apps/web/**` Social Accounts UI (`Phase 4 Plan Section 15`). |
| `docs/architecture/execution-gateway-implementation-plan.md` & `instaflow-integration.md` | Implemented (`Step 15` / `Step 21`) | Defines `IExecutionAdapter`, `AdapterRegistry`, `ExecutionGateway` (human approval hash + deterministic idempotency key), `ExecutionWorker`, and decoupled InstaFlow REST boundary. |
| `docs/operations/step35-deployment-plan.md` & `production-readiness-and-safety-guide.md` | Active Operations Spec | Render Free tier Topology A unified runtime (`512 MB` RAM, ephemeral SQLite `./.infloura/infloura.db` until future Step 68B persistent DB, single-process WAL). |
| **Step 5D Phase 5 / Step 6 Plans** | **ABSENT** | No `step-5d-phase5*`, `step5d-phase5*`, `step-6*`, `step6*`, or publishing/webhook architecture plan exists anywhere in `docs/`. |

---

## 3. Repository Capability Matrix

| Domain / Provider | Current Repository State | Evidence Paths | Status |
|---|---|---|---|
| **Instagram (`INSTAGRAM`) Execution** | `InstaFlowClient` (`publishInstagramPost`, `checkHealth`, `getProductInfo`, `getGrowthMetrics`, `getAttributionMetrics`) & `InstagramExecutionAdapter` (`channelName: 'INSTAGRAM'`, single-image URL domain allowlist, approval binding, kill switches `MOCK`/`false`). | `packages/tools/src/execution/instagram/instagram-adapter.ts`, `packages/tools/src/instaflow/provider.interface.ts` | **Implemented (Offline MOCK verified; Live disabled)** |
| **Direct Meta / Instagram OAuth** | Absent by architectural boundary; Instagram custody lives inside external InstaFlow service. | `docs/architecture/step-5d-reconstruction-architecture-plan.md#L114-L120` | **Missing / Intentionally Excluded** |
| **YouTube (`YOUTUBE`) OAuth & Lifecycle** | PKCE S256, `/authorize` & `/callback`, `UC...` channel resolution (`422` if empty), AES-256-GCM vault + key-rotation AAD, proactive refresh daemon (`COALESCE` omitted token), `/revoke` (`200` / `400 invalid_token`), `SocialCredentialResolver` (`www.googleapis.com`, `upload.googleapis.com`). Scopes: `youtube.readonly`, `youtube.upload`. | `packages/tools/src/social/oauth/youtube-oauth-client.ts`, `packages/tools/src/social/lifecycle/*`, `packages/tools/src/social/credentials/social-credential-resolver.ts` | **Implemented (Offline mock verified; Live Google OAuth unverified)** |
| **YouTube (`YOUTUBE`) Publishing Adapter** | No `YouTubeExecutionAdapter`, no Google Resumable Upload driver, no quota/chunking logic, no Step 6 registration in `AdapterRegistry`. | `packages/tools/src/execution/registry.ts`, `apps/api/src/launcher.ts#L125-L141` | **Missing (Deferred to Step 6)** |
| **LinkedIn (`LINKEDIN`) OAuth & Lifecycle** | PKCE S256, `/v2/userinfo` OIDC identity, AES-256-GCM vault, refresh when present + refreshless `EXPIRED` sweep, `0`-HTTP honest unsupported-revocation disclosure (`providerRevocationSupported: false, remoteRevoked: false, tokenRemainsActiveUntilExpiry: true`), `SocialCredentialResolver` (`api.linkedin.com`). Scopes: `openid`, `profile`, `email`, `w_member_social`. | `packages/tools/src/social/oauth/linkedin-oauth-client.ts`, `packages/tools/src/social/lifecycle/credential-revocation-worker.ts`, `apps/api/src/routes/v1/social.ts` | **Implemented (Offline mock verified; Live LinkedIn OAuth unverified)** |
| **LinkedIn (`LINKEDIN`) Publishing Adapter** | No `LinkedInExecutionAdapter`, no LinkedIn Posts/UGC client, no image asset upload registration, no `AdapterRegistry` binding. | `packages/tools/src/execution/`, `docs/architecture/step-5d-phase4-implementation-plan.md#L515` | **Missing (Deferred to Step 6)** |
| **Human Approval & Outbox Execution Plumbing** | `ApprovalRequest`, `ExecutionGateway` (forbids agent self-approval & payload tampering; requires human `APPROVED` + deterministic idempotency key), `ExecutionWorker` (5 attempts, claim fencing), `POST /v1/outbox` (`403` on direct `EXECUTE_MARKETING_ACTION`). **Gap:** `content_drafts`, `approval_requests`, `EnqueueActionInput`, `ExecutableActionPayload`, and `ExecutionContext` contain **no `workspaceId` or `socialAccountId` target fields**. | `packages/tools/src/execution/gateway.ts`, `packages/tools/src/execution/types.ts#L15-L80`, `packages/database/src/schema/social.ts` (`workspace_id` exists **only** in social tables), `apps/api/src/routes/v1/outbox.ts` | **Implemented for InstaFlow/Mock; Partial for Multi-Account Step 6** |
| **Social Accounts Management API & RBAC** | `GET /v1/social/accounts`, `POST /disconnect`, `POST /revocation-retry`, `GET /reconciliations`, `409` `PENDING_REVOCATION` lockout, strict scopes (`social:read/write`, `worker:read/manage`). Minor NB gaps: `P4-IMP-NB-01` & `P4-IMP-NB-02`. | `apps/api/src/routes/v1/social.ts`, `apps/api/src/security/authenticators/api-key-authenticator.ts` | **Implemented (with accepted NB-01 / NB-02)** |
| **Operator Social Console UI (`apps/web`)** | Zero social API clients, components, routes, or `workspaceId` context in `apps/web/src/`. (`Navbar` tabs: `runs`, `approvals`, `intelligence`, `optimization`, `system`.) **Caveat:** `server.ts#L138` enforces `cors({ credentials: false })`, blocking cross-origin `Set-Cookie` PKCE state cookies on separate dev origins unless proxied/same-origin `/ui/*`. | `apps/web/src/components/layout/Navbar.tsx`, `apps/web/src/App.tsx`, `apps/api/src/server.ts#L134-L140` | **Missing (Explicitly excluded from Phase 4)** |
| **Non-Instagram Telemetry / Webhooks** | `TelemetryObserverWorker` supports `MockTelemetryObserverProvider` and `InstaFlowTelemetryObserverAdapter`. Zero YouTube/LinkedIn metrics adapters; zero inbound webhook endpoints (`apps/api/src/routes/v1/index.ts`). | `packages/tools/src/observer/instaflow-provider.ts`, `apps/api/src/routes/v1/index.ts` | **Missing (Downstream of Step 6)** |
| **Live Production Readiness** | Unverified against real Google/LinkedIn endpoints, Render ephemeral disk behavior during live tokens, or live InstaFlow runtime. Root full runner (`scripts/run-all-tests.ts`) omitted during audit to preserve `step25-live-e2e-report.md`. | `docs/evaluations/step5d-phase4-closure-001-report.md#section-3` | **Unverified** |

---

## 4. "Phase 5" & "Step 6" Status and Dependency Graph

1. **No "Step 5D Phase 5" Exists:** Step 5D was formally bounded to **Phases 1–4** in `step-5d-reconstruction-architecture-plan.md`, all four of which are now implemented and accepted/closed. What Phase 4 explicitly left outside Step 5D falls into **three distinct tracks**:
   - **Track A — Pre-Step-6 Execution Target Binding Contract:** Adding non-secret `{ workspaceId, socialAccountId }` tenancy/target propagation from content drafts & HITL approvals into `ExecutionGateway` and `ExecutionContext` (`packages/tools/src/execution/types.ts`), enforcing `social_accounts.workspace_id` ownership before `IExecutionAdapter` invokes `SocialCredentialResolver.withAuthorizedSession`. *(Currently missing across `content_drafts`, `approval_requests`, and `instaflow_outbox_events`.)*
   - **Track B — Operator Social Console UI (`apps/web`) & Live OAuth Readiness:** UI for workspace selection, `/v1/social/:provider/authorize` initiation (handling `HttpOnly` cookie binding under `cors credentials: false` via `/ui/*` same-origin or dev proxy), account status, disconnect, and revocation retry, plus gated live Google/LinkedIn OAuth staging verification.
   - **Track C — Step 6 Publishing Adapters (`LinkedInExecutionAdapter`, `YouTubeExecutionAdapter`) & Track D (Post-Publishing YouTube/LinkedIn Telemetry Observer):**
     - **Hard Upstream Dependencies:** Track C **cannot** safely execute without Track A (`workspaceId` + `socialAccountId` handoff without placing secrets in outbox payloads) and Owner Decisions `OD-01`–`OD-03`. Track D (telemetry ingestion) strictly depends on Track C producing persisted external post/video IDs.

```
[Step 5D Phases 1–4: CLOSED]
   │
   ├──► [Owner Decisions OD-01..OD-05 + Live OAuth App Credentials]
   │
   ├──► [Track A: Execution Target-Binding Contract (workspaceId + socialAccountId)] ──┐
   │                                                                                  ▼
   └──► [Track B: apps/web Social Console UI & OAuth Cookie Flow] ──────► [Track C: Step 6 Publishing Adapters]
                                                                               │ (LinkedIn posts -> YouTube upload)
                                                                               ▼
                                                                          [Track D: Non-IG Telemetry / Analytics]
```

---

## 5. Unresolved Owner Decisions

1. **`OD-01` — Instagram Execution & OAuth Custody (`step-5d-reconstruction-architecture-plan.md#L576-L578`):** Confirm whether Instagram remains **exclusively** behind the InstaFlow M2M bridge (`InstagramExecutionAdapter`), or whether direct Meta User OAuth inside Infloura will ever be required.
2. **`OD-02` — Provider OAuth Scopes & App Approval Tier (`D-04`, deferred in Phase 4):**
   - **YouTube (`youtube.readonly`, `youtube.upload`):** Confirm intended visibility defaults (`private`/`unlisted`/`public` — unverified Google Cloud apps force uploaded videos private and expire testing refresh tokens after 7 days unless verified by Google) and daily 10,000-unit quota budgeting (`videos.insert` consumes `1,600` quota units/upload).
   - **LinkedIn (`openid`, `profile`, `email`, `w_member_social`):** Confirm whether personal member posting (`w_member_social`) suffices for Step 6 MVP or whether Organization/Company Page posting (`w_organization_social`, requiring Community Management API app review) and LinkedIn Refresh Token program access are required.
3. **`OD-03` — Required Step 6 Publishing Modalities & Ordering:** Confirm exact Step 6 channel priority and media scope (e.g., LinkedIn text/image/URL posts vs. YouTube Shorts video upload consuming `packages/tools/src/media-generation` MP4s on Render's `512 MB` RAM free tier).
4. **`OD-04` — Live Credential Testing & Staging Prerequisites:** Confirm when live Google Cloud & LinkedIn Developer Client IDs/Secrets will be supplied for gated live OAuth testing, and whether operator onboarding uses `apps/web` UI before Step 6 live trials.
5. **`OD-05` — Ephemeral SQLite Token Persistence vs. Persistent DB (`Step 68B`):** Confirm whether Render Free ephemeral disk wipes of SQLite (`oauth_credentials`) are acceptable during early live OAuth testing, or whether durable DB storage (`Turso` / persistent volume) is a prerequisite before storing live operator tokens.

---

## 6. Duplicate-Work and Historical-Workspace Risks

- **Dhiraj's Historical Repository Status:** Verified absent from local Git objects, branches (`main`, `origin/main`), reflog, and local disk (`INFLOURA-STEP5D-CROSS-WORKSPACE-RECONCILIATION-REPORT.md`). Zero file collisions exist; Phases 1–4 cleanly superseded Dhiraj's claimed OAuth/Vault (`5D-1`) and Lifecycle (`5D-3`) units.
- **Concrete Duplication / Regression Risks Going Forward:**
  1. **Outbox / Execution Registry Duplication:** Any future publisher **must** implement `IExecutionAdapter` in `packages/tools/src/execution/`, register in `AdapterRegistry`, and enter strictly via `ExecutionGateway` (`APPROVED` human hash + deterministic idempotency key) -> `ExecutionWorker`. Never build parallel queues, bypass `ExecutionGateway`, or store tokens in `instaflow_outbox_events.payload`.
  2. **InstaFlow Isolation Risk:** Never allow YouTube/LinkedIn publishing or OAuth changes to alter `InstagramExecutionAdapter`, `InstaFlowClient`, `INSTAGRAM_EXECUTION_MODE='MOCK'`, or `INSTAGRAM_EXECUTION_ENABLED=false`.
  3. **OAuth / Vault Duplication in `apps/web`:** Frontend UI must invoke existing Phase 2/4 Fastify endpoints (`/v1/social/*`) rather than handling provider tokens client-side or introducing parallel API endpoints.
  4. **Historical Archive Ingestion Risk:** If any archive from Dhiraj's machine surfaces later, treat it solely as untrusted reference material to avoid overwriting Phase 1–4 security/CAS invariants.

---

## 7. Ranked Candidate Next Tasks

| Rank | Candidate Task | Why Ranked Here | Key Prerequisites | Cost / Risk |
|---:|---|---|---|---|
| **1 (Recommended)** | **Pre-Step-6 Execution Target-Binding & Workspace Tenancy Contract (`/plan`)** | Smallest dependency-safe technical enabler. Resolves the exact verified interface gap (`content_drafts`/`approval_requests`/`ExecutionGateway`/`ExecutionContext` lack `workspaceId` & `socialAccountId`) required for *any* Step 6 adapter (`LinkedIn` or `YouTube`) to call `SocialCredentialResolver.withAuthorizedSession` without token-in-outbox leakage — independent of specific provider post formats (`OD-02`/`OD-03`). | Explicit decision on workspace scoping for drafts/approvals (e.g., canonical default workspace ID vs. explicit tenant assignment) + plan audit before edits. | `₹0`; Low blast radius (strictly additive schema/types preserving Instagram/Mock actions). |
| **2** | **Step 5D Operator Social Account UI (`apps/web`) (`/plan`)** | Unlocks browser onboarding for `/v1/social/*` built in Phases 2 & 4, surfacing dev CORS cookie-binding (`credentials: false` on `localhost:5173` vs `/ui/*` same-origin) and workspace selector UX early. | Requires workspace selector convention, `api-key` auth UX alignment, and `OD-01` decision on whether Instagram displays as InstaFlow-managed status only. | `₹0`; Medium UX scope; does not itself unblock backend execution adapters. |
| **3** | **Gated Live OAuth Staging Smoke & Phase 4 NB Hardening (`P4-IMP-NB-01/02`)** | Proves Phase 2–4 OAuth/refresh/revocation end-to-end against real Google & LinkedIn endpoints and closes `NB-01`/`NB-02`. | Blocked on `OD-02` (`D-04` scopes), `OD-04` (real Google/LinkedIn app credentials), and `OD-05` (ephemeral DB acceptance). | `₹0` (test apps); Blocked externally on live credentials. |
| **4** | **Step 6 LinkedIn Publishing Adapter (`LinkedInExecutionAdapter`) (`/plan` -> Implement)** | Lowest-risk real publishing channel (small JSON REST payload, fits `512 MB` Render RAM, simpler than YouTube resumable video upload). | Blocked by **Rank 1** (`workspaceId`/`socialAccountId` in `ExecutionContext`), `OD-02` (`w_member_social` vs org), and `OD-03`. | `₹0`; High if attempted before Rank 1 target binding exists. |
| **5** | **Step 6 YouTube Video Upload Adapter & Non-IG Telemetry Observer** | Largest complexity: Google Resumable Upload streaming from managed reels store (`upload.googleapis.com`), 1,600-unit quota enforcement, Render `512 MB` RAM streaming constraints, plus downstream telemetry ingestion. | Blocked by **Rank 1**, `OD-02`/`OD-03`, and managed media pipeline verification. | `₹0` (API free tier quota); High memory/timeout risk if rushed. |

---

## 8. Recommended Next Engineering Task

- **Task Title:** **Step 6 Prerequisite Contract: Non-Secret Multi-Account Target Binding & Workspace Propagation (`ExecutionGateway` -> `ExecutionContext` -> `SocialCredentialResolver`)**
- **Precise Scope:**
  1. Lock unresolved owner decisions (`OD-01`–`OD-05`) — specifically confirming workspace scoping semantics across drafts/approvals/outbox and Instagram InstaFlow exclusivity (`OD-01`).
  2. Specify additive, backward-compatible `workspaceId` + optional `socialAccountId` target references across `CreateApprovalRequestInput` / `ApprovalRequest` (`packages/schemas`), `EnqueueActionInput` / `ExecutableActionPayload` / `ExecutionContext` (`packages/tools/src/execution/types.ts`), and `ExecutionGateway.enqueueAction` (including payload hash integrity verification so approved channel & `socialAccountId` cannot be swapped post-approval without invalidating `payloadHash`).
  3. Define `ExecutionGateway` pre-enqueue validation proving `(socialAccountId, workspaceId)` exists and belongs to the expected workspace/channel while keeping `instaflow_outbox_events.payload` 100% secret-free and keeping `InstagramExecutionAdapter` / `MockExecutionAdapter` backward compatible without requiring `socialAccountId`.
  4. Explicitly bundle or defer `P4-IMP-NB-01` / `P4-IMP-NB-02` cleanly as decided by the owner, **without** implementing `LinkedInExecutionAdapter` or `YouTubeExecutionAdapter` in this prerequisite step.

---

## 9. Required Next Workflow Mode

- **Required Mode:** **`/plan`** (strictly architecture & specification planning first, **followed by independent plan audit** before any code implementation).
- **Rationale:** Because adding `workspaceId` / `socialAccountId` touches human approval payload hashing (`computeCanonicalApprovalHash`), `ExecutionGateway` security invariants, and potentially additive Drizzle/SQLite columns on existing pre-Step-5D tables (`content_drafts` / `approval_requests`), jumping directly into implementation without `/plan` and plan-audit review risks breaking Step 14/15/57/70 approval tamper guarantees.

---

## 10. Audit Attestation, Commands Executed & Verification Limitations

- **Files Modified/Created:** Only this single report (`docs/evaluations/post-phase4-roadmap-reconciliation-001-report.md`) was created. Zero source, test, schema, migration, configuration, or prior evaluation files were modified, staged, or deleted.
- **Commands Executed (Strictly Read-Only):**
  1. `Get-FileHash -Algorithm SHA256 docs/evaluations/step5d-phase4-closure-001-report.md` -> `242EE000EAAAE0ECBB9A5A87FAEE62E1EB5A2E225FC08C249D2EAD5B3A357226` (Exit `0`).
  2. `git rev-parse --abbrev-ref HEAD`, `git rev-parse HEAD`, `git branch -a`, `git log -n 10 --oneline`, `git diff/status` checks -> `main @ 9d2a7c046f4663e25fea8f40c040b3f0656eb964`, `STAGED=0`, `MODIFIED=87`, `UNTRACKED=99` pre-report (Exit `0`).
  3. Recursive read-only filesystem discovery across `docs/`, `packages/tools/src/{execution,social,observer}`, `packages/schemas/src/`, `apps/web/src/`, `apps/api/src/routes/`, plus targeted `Select-String` queries for `Step 6`, `Phase 5`, `Dhiraj`, `webhook`, and `workspaceId` (one cancelled verbose grep `task-47947` replaced with scoped queries returning Exit `0`).
- **Verification Limitations:** No tests or builds were re-executed during this read-only roadmap audit; build and test figures cited here (`Exit 0`, Suite 83 `21/21`, `15/15` targeted suites `271/271`) are drawn directly from `docs/evaluations/step5d-phase4-implementation-audit-001-report.md` and `docs/evaluations/step5d-phase4-closure-001-report.md`. External live provider behavior (YouTube Data/Resumable Upload, LinkedIn Share APIs, live Google/LinkedIn OAuth tokens) remains unverified offline.
