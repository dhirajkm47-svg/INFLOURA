# INFLOURA — Master Prototype Integration & Readiness Evidence Pack

**Task ID:** `INFLOURA-PROTOTYPE-INTEGRATION-READINESS-001`  
**Date:** 2026-12-07  
**Target Scope:** Local Demonstrable Prototype Readiness (Backend + UI Integration Assessment)  
**Verdict:** **PASS WITH CONCERNS** *(Backend runtime, CampaignBrief P1–P4.1 workflow, workspace RBAC/isolation, approval/hash integrity, `DRY_RUN_EXPORT` fencing, and SQLite reload persistence are verified complete over real TCP HTTP and isolated SQLite; Kunal's CampaignBrief UI work on reported commit `fdbb84eed26a031bb455064704dc11ea3da1e742` is absent locally, blocking live UI-to-backend browser verification.)*

---

## 1. Verified Repository Baseline (`VERIFIED FACT`)

| Metric | Value Observed |
|---|---|
| **Repository Path** | `C:\Users\dhira\Downloads\infloura-clean-recovery` |
| **Checked-Out Branch** | `fix/cors-origin-allowlist` |
| **HEAD Commit** | `fcd405ca12e662cb06c5617da506faab1f9bc807` (`fix(security): eliminate arbitrary CORS reflection...`) |
| **Local `main` Branch Commit** | `ecbd317` (`fix(web): prepare frontend for Vercel deployment`; ancestor of `fcd405c`) |
| **Reported Kunal UI Commit (`fdbb84eed...`)** | **NOT PRESENT** locally (`git cat-file -t` failed; inaccessible) |
| **Git Worktrees** | Single worktree (`C:/Users/dhira/Downloads/infloura-clean-recovery`) |
| **Pre-Task Dirty State** | `214` entries (`0` staged, `78` modified tracked, `175` untracked entries) |
| **Files Added/Modified by This Task** | Created [test-prototype-e2e-readiness.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/test-prototype-e2e-readiness.ts) and [prototype-master-integration-readiness.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/evaluations/prototype-master-integration-readiness.md); updated `POST /v1/cycles` Stage 5 failure note & added `2.7`/`2.8` in [prototype-api-contract.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/architecture/prototype-api-contract.md). All pre-existing dirty/untracked files preserved untouched. |
| **Older Reference Folder** | `C:\Users\dhira\Downloads\INFLOURA-main` confirmed older pre-M13/pre-P1 workspace; not used. |

---

## 2. Branch & Frontend/Backend Compatibility Matrix (`VERIFIED FACT` / `BLOCKED`)

Comparison between current backend (`fix/cors-origin-allowlist` + P0–P4.1 working tree) and the existing read-only `apps/web/src/` code present on `fix/cors-origin-allowlist` (`ecbd317` + Video Studio), noting that Kunal's external UI commit `fdbb84eed26a031bb455064704dc11ea3da1e742` could not be inspected locally (**BLOCKED**):

| Component | Backend Baseline (`fix/cors-origin-allowlist` + P0–P4.1) | Current Local `apps/web/src/` Baseline (`ecbd317`) | Compatible? | Evidence |
|---|---|---|---|---|
| **Authentication** | `Bearer` / `x-api-key` in prod; `x-dev-subject` + `x-dev-scopes` in dev/test | `client.ts` sends `Bearer` + `x-api-key` with key, dev headers in `import.meta.env.DEV` | **Compatible** | [client.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/web/src/api/client.ts#L134-L158) |
| **Workspace context** | `x-workspace-id` enforced across all 14 cycle/draft/approval routes (`VIEWER` / `OPERATOR`) | Sent only in `video-studio.ts`; omitted by `cycles.ts`, `drafts.ts`, `approvals.ts` | **Incompatible (multi-tenant)** | `cycles.ts`, `drafts.ts`, `approvals.ts` in `apps/web/src/api/` |
| **Campaign creation** | `POST /v1/cycles` accepts `brief` (`CampaignBriefSchema`), forces `DRY_RUN_EXPORT`, rejects `LIVE_OUTBOX` | `cyclesApi.createCycle` lacks `brief`/`campaignExecutionMode`; `CycleLauncherModal` sends `'TWITTER'`/`'YOUTUBE'` channels | **Missing / Incompatible** | [CycleLauncherModal.tsx](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/web/src/components/cycles/CycleLauncherModal.tsx#L18-L96) |
| **Cycle status** | `GET /v1/cycles/:id/status` returns full bundle (`brief`, `intelligence`, `strategy`, `drafts`, `approvals`, `approvalAuditHistory`, `dryRunResult`) | Only calls `/cycles/:id` and `/cycles/:id/stages` | **Missing in UI** | [cycles.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/web/src/api/cycles.ts#L47-L53) |
| **Content drafts** | `GET /v1/content-drafts` filters by `cycleId`, `strategyId`, `status`, `platform`, `format`, `workspaceId` | `draftsApi` only implements `getDraft(id)` & `renderReel(id)` | **Missing list client** | [drafts.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/web/src/api/drafts.ts#L4-L14) |
| **Draft editing** | `PATCH /v1/content-drafts/:id` atomic SQLite `SAVEPOINT` + hash refresh + safety checks | Not present in `draftsApi` | **Missing in UI** | [drafts.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/web/src/api/drafts.ts#L1-L14) |
| **Approval** | `POST /v1/approvals/:id/approve` requires matching `expectedPayloadHash` + `x-workspace-id` | `approvalsApi.approve()` calls endpoint cleanly without `x-workspace-id` forwarding | **Partial (missing workspace header)** | [approvals.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/web/src/api/approvals.ts#L44-L49) |
| **Rejection / revision** | `POST /v1/approvals/:id/reject` & `/request-revision` + edit-to-reopen flow | `reject()` exists; `requestRevision()` missing | **Partial (missing `requestRevision` & header)** | [approvals.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/web/src/api/approvals.ts#L51-L56) |
| **Audit history** | `GET /v1/approvals/:id/audit` & `GET /v1/cycles/:id/status` (`approvalAuditHistory`) | `getApprovalAudit()` exists without `x-workspace-id` forwarding | **Partial (missing workspace header)** | [approvals.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/web/src/api/approvals.ts#L40-L42) |
| **Dry-run result** | Strict `DryRunExportArtifactSchema` on Stage 8 & `GET /v1/cycles/:id/status` (`dryRunResult`) | Not consumed or rendered in `apps/web/src/` | **Missing in UI** | Verified by search across `apps/web/src/` |

### Recommended Safe Branch Integration Sequence (`RECOMMENDATION`)
1. Commit or bundle the clean backend P0–P4.1 changes on `fix/cors-origin-allowlist` only when authorized (`dirty entries = 216` including the new P4 deliverables must remain preserved until review/commit).
2. Fetch Kunal's UI commit (`fdbb84eed...` once pushed to `origin` or shared cleanly) into a dedicated integration branch off the backend commit rather than copying uncommitted files across branches.
3. Have Kunal add `x-workspace-id` header support to `api/client.ts` (or prototype API wrappers), wire [prototype-api-contract.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/architecture/prototype-api-contract.md), and run Vite + browser smoke against `http://127.0.0.1:4000`.

---

## 3. Kunal Frontend Handoff (`VERIFIED FACT`)

The verified, implementation-accurate contract for all **8 endpoints** is maintained in [prototype-api-contract.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/architecture/prototype-api-contract.md), covering:
- `POST /v1/cycles`, `GET /v1/cycles/:id/status`, `GET /v1/content-drafts`, `PATCH /v1/content-drafts/:id`, `POST /v1/approvals/:id/approve`, `POST /v1/approvals/:id/reject`, `POST /v1/approvals/:id/request-revision`, `GET /v1/approvals/:id/audit`.
- Verified **7 supported combinations**: `INSTAGRAM` + (`SHORT_VIDEO_SCRIPT` | `CAROUSEL_OUTLINE`), `LINKEDIN` + (`POST` | `CAROUSEL_OUTLINE`), `YOUTUBE_SHORTS` + `SHORT_VIDEO_SCRIPT`, `BLOG` + `ARTICLE`, `NEWSLETTER` + `ARTICLE`.
- Documented synchronous Stages 1–7 behavior (`POST /v1/cycles` may return `201` with `state: 'WAITING_FOR_APPROVAL'`, `'COMPLETED'`, or `'FAILED'` when all pairs are unsupported at Stage 5) and strict `LIVE_RESEARCH` vs `MOCK_RESEARCH` vs `BRIEF_ONLY_ASSUMPTION` separation.

---

## 4. Verified Local Backend Startup & Shutdown Procedure (`VERIFIED FACT`)

Verified via [test-prototype-e2e-readiness.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/test-prototype-e2e-readiness.ts) over real TCP `fetch()` + [worker-config.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/config/worker-config.ts) + [server.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/server.ts) + [test-video-editing-v1-m18b-r1.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/test-video-editing-v1-m18b-r1.ts):

- **Compile once:**
  ```powershell
  .\node_modules\.bin\tsc.cmd -b
  ```
- **Recommended Safe Local Standalone API Launch (disposable demo DB, zero workers active):**
  ```powershell
  $env:NODE_ENV="development"
  $env:HOST="127.0.0.1"
  $env:PORT="4000"
  $env:INFLOURA_DB_PATH="./.infloura/demo-prototype.db"
  $env:INFLOURA_INSTAFLOW_PROVIDER="mock"
  .\node_modules\.bin\tsx.cmd -e "import { startStandaloneApiServer } from './apps/api/src/server.js'; await startStandaloneApiServer();"
  ```
  - **Shutdown:** `Ctrl+C` triggers `SIGINT` -> `await server.close()` -> internal SQLite `dbInstance.close()` (registered in `server.ts` lines 338–347 & 383–396).
- **Verified Defaults (`loadWorkerConfig` & `.env.example`):**
  - `INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE='MOCK'`, `INFLOURA_INSTAFLOW_PROVIDER='mock'`
  - `VIDEO_EDITING_WORKER_ENABLED=false`, `AI_SCENE_PLANNING_WORKER_ENABLED=false`, `WORKER_MEDIA_MAINTENANCE_ENABLED=false`, `BACKUP_SCHEDULER_ENABLED=false`
- **Verified Probes:** `GET /health` -> `200 { status: 'ok' }`; `GET /health/readiness` (`health:read`) -> `200 READY` (`walEnabled: true`, `orchestrator: OK`, `instaflow.provider: 'mock-instaflow-client-v1'`, all background workers `enabled: false`).

---

## 5. CampaignBrief End-to-End, Security & Persistence Evidence (`VERIFIED FACT`)

Executed against real Fastify TCP HTTP (`app.listen({ port: 0, host: '127.0.0.1' })`) + isolated SQLite DB in [test-prototype-e2e-readiness.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/test-prototype-e2e-readiness.ts) (`7/7` cases passed) alongside P1 (`10/10` + `4/4`), P2 (`10/10` + `6/6`), and P3/P4.1 (`11/11` + `16/16`):

- **19-Step CampaignBrief Workflow:** Covered `LIVE_OUTBOX` rejection (`400 UNSUPPORTED_EXECUTION_MODE`), omitted default to `DRY_RUN_EXPORT`, idempotent duplicate `POST /v1/cycles`, `MOCK_RESEARCH` provenance & generated assumptions, all **7 supported platform×format pairs** (`5` in primary `ws_demo` campaign + `2` `ARTICLE` pairs in secondary check) plus unsupported `X_TWITTER + THREAD` fail-closed Stage 5 `FAILED` without substitution, `PATCH` edit + hash refresh, `request-revision` -> `REVISION_REQUESTED` -> `PATCH` -> re-opened `PENDING`, `reject` -> `PAUSED` -> `PATCH` -> re-opened `PENDING` -> `approve`, strict `DryRunExportArtifactSchema` (`publishedCount: 0`, `outboxEnqueuedCount: 0`, `externalPublishingDisabled: true`, `outboxDispatched: false`), and `0` rows in `instaflow_outbox_events`.
- **Security:** `NODE_ENV=production` rejected `x-dev-subject` dev bypass with `401` and accepted configured `Bearer` API key (`200`); `VIEWER` denied mutation (`403`); `ws_other` denied cross-workspace reads (`403`); legacy `workspaceId: null` remains isolated from workspace callers.
- **SQLite Restart/Reopen:** Closed Fastify HTTP listener + SQLite DB handle, reopened fresh `createDatabaseClient` + `buildServer` + TCP listener, and retrieved identical `COMPLETED` cycle, 5 drafts, >= 6 audit entries, and `dryRunResult`.

---

## 6. Repeatable Synthetic Demo Scenario & Safe Reset Procedure (`VERIFIED FACT`)

1. **Automated Reproducible E2E Demo Verification (isolated disposable DB, leaves user DB untouched):**
   ```powershell
   .\node_modules\.bin\tsx.cmd apps/api/src/test-prototype-e2e-readiness.ts
   ```
   Seeds synthetic workspaces (`ws_demo`, `ws_other`) and `NorthStar Roasters` / `HarvestRoast Coffee` briefs into `./.infloura/test-api-db/prototype-e2e-readiness-<ts>.db`, runs all 19 workflow steps + restart persistence, and leaves `.infloura/infloura.db` untouched.
2. **Manual Demo Cleanup (disposable demo DB only):** Remove only `./.infloura/demo-prototype.db*` (`-wal`, `-shm`) when resetting manual API demos; never reset `.infloura/infloura.db`.

---

## 7. Fresh Test Commands & Exact Observed Results

| Test | Command | Result | Evidence |
|---|---|---|---|
| **Monorepo TypeScript Build** | `.\node_modules\.bin\tsc.cmd -b` | Exit `0` | Clean compilation across all workspaces |
| **Frontend TypeScript Check (Read-Only)** | `.\node_modules\.bin\tsc.cmd -p apps/web/tsconfig.json --noEmit` | Exit `0` | Existing `apps/web` compiles cleanly |
| **Web Client Auth Tests (Read-Only)** | `.\node_modules\.bin\tsx.cmd apps/web/src/test-web-client-auth.ts` | Exit `0` (`Passed`) | Auth header & prod dev-bypass checks pass |
| **Web Review Player Tests (Read-Only)** | `.\node_modules\.bin\tsx.cmd apps/web/src/test-web-review-player.ts` | Exit `0` (`11/11`) | Existing frontend media player client passes |
| **Prototype Real-HTTP E2E Readiness** | `.\node_modules\.bin\tsx.cmd apps/api/src/test-prototype-e2e-readiness.ts` | Exit `0` (`7/7`) | Live TCP listener, prod auth, 7 pairs, revision/reject/dry-run, reload |
| **CampaignBrief P1 Domain & API** | `test-p1-campaign-brief.ts` + `test-p1-campaign-brief-api.ts` | Exit `0` (`10/10`, `4/4`) | Brief validation, provenance separation, strategy fallback |
| **Multi-Format P2 Domain & API** | `test-p2-multiformat-generation.ts` + `test-p2-content-drafts-api.ts` | Exit `0` (`10/10`, `6/6`) | 7-pair eligibility, SQLite draft columns, `GET /v1/content-drafts` |
| **Approval / Dry-Run P3 & P4.1 Suites** | `test-p3-dryrun-orchestrator.ts` + `test-p3-approval-workflow-api.ts` | Exit `0` (`11/11`, `16/16`) | `enqueueAction` spy = 0, SAVEPOINT rollback, `LIVE_OUTBOX` reject, 8 legacy workspace guards |
| **API Auth RBAC Regression** | `.\node_modules\.bin\tsx.cmd apps/api/src/test-step52-api-auth.ts` | Exit `0` (`Passed`) | Bearer/dev auth & RBAC scopes |
| **Worker Shutdown / Drain Safety** | `.\node_modules\.bin\tsx.cmd apps/api/src/test-video-editing-v1-m18b-r1.ts` | Exit `0` (`12/12`) | Timeout & unsuccessful drain fail-closed semantics |
| **Full Monorepo Test Runner** | `.\node_modules\.bin\tsx.cmd scripts/run-all-tests.ts` | Exit `0` (`120` suites passed, `1,716/1,716` assertions, `0` failed, `2` suites skipped + `1` M7.1 binary smoke skip) | **Skipped:** `Step 56.4` & `Step 57.1` & M7.1 binary smoke skipped due to missing `ffmpeg`/`ffprobe` binaries on Windows host |

---

## 8. Unverified Areas & Known Blockers

- **BLOCKED:** Kunal's CampaignBrief frontend integration & live browser verification — reported commit `fdbb84eed26a031bb455064704dc11ea3da1e742` is not in the local git repo, and local `apps/web/src/` lacks CampaignBrief prototype clients/views.
- **NOT VERIFIED:** Live external LLM (`Ollama`/`OmniRoute`), live search (`Tavily`/`SearXNG`), real `ffmpeg`/`ffprobe` rendering, Cloudflare R2 live network storage, and Docker/Render container execution.
