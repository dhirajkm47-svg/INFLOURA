# M12 Production Durability & Deployment Readiness Architecture Audit

**Task ID:** `INFLOURA-VIDEO-EDITING-V1-M12-DURABILITY-AUDIT-001`  
**Audit Mode:** Read-only architecture audit, feasibility analysis, and implementation roadmap (zero code/config/runtime mutations)  
**Target Repository:** `C:\Users\dhira\Downloads\infloura-clean-recovery`  
**Verified Git Baseline:** Branch `fix/cors-origin-allowlist` · `HEAD = fcd405ca12e662cb06c5617da506faab1f9bc807` · `Node v26.13.1` · SQLite `PRAGMA user_version = 69` · 151 pre-existing dirty/untracked entries preserved

---

## 1. Executive Summary & Audit Verdict

**VERDICT: `READY WITH BLOCKERS` (Architectural Foundations Exist; Production Durability Has Hard Blockers)**

Infloura's M1–M11 software architecture has clean provider-neutral boundaries for **media object storage** (`IReconcilableMediaObjectStore`, `LocalScratchWorkspace`, `R2MediaObjectStore`), fail-closed **R2 credential validation**, single-owner **SQLite process leasing** (`DatabaseProcessLeaseManager`), and strict **social-execution safety kill switches** (`INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, disabled video/AI workers).

However, **none of the M1–M11 milestones solve metadata database durability, multi-process scratch coordination, automated SQLite backup/restore, or live FFmpeg/R2 production verification**:

1. **Metadata DB Loss on Render Free:** All 46 SQLite tables (`packages/database/src/client.ts`) across 28 synchronous repositories (`better-sqlite3`) target `./.infloura/infloura.db` (`render.yaml:16-17`), which lives on Render Free's ephemeral container filesystem. Every 15-minute inactivity spin-down, restart, or redeploy wipes the database completely.
2. **Untested Live R2 & Partial Durability Hardening:** `R2MediaObjectStore` passed M11 tests strictly against mocked `fetchFn` HTTP transport. Live R2 credentials, TLS endpoints, 429/5xx transient retry behavior, conditional overwrite guards (`If-None-Match`), and >1-object non-atomic copy/delete reconciliation under real failure have not been live-tested.
3. **Host Binary Absence & Process Coupling:** FFmpeg/FFprobe binaries were absent on the audited Windows host and are not provisioned by `render.yaml`'s `buildCommand`. `VideoEditingWorker` (`enabled: false`) and `AiScenePlanningWorker` (`enabled: false`) only enforce concurrency safely inside a single OS process sharing one SQLite database and one `LocalScratchWorkspace`.
4. **Zero Database Backup / Recovery Tooling:** A repository-wide search across `packages/` and `apps/` found zero `.backup()`, `VACUUM`, or `wal_checkpoint` implementations.
5. **Health Probe & Test Determinism Gaps:** `/health/readiness` hardcodes `walEnabled: true` (`apps/api/src/routes/v1/health.ts:264`) and omits R2 reachability, FFmpeg/FFprobe checks, and video/AI worker status. Two test suites contain wall-clock timing coupling (`test-web-research.ts` hardcoded `2026-09-10` dates vs `Date.now()`, and `test-video-editing-v1-m5-2.ts` `20ms` abort race).

Deploying today with `INFLOURA_MEDIA_STORAGE_PROVIDER=r2` on Render Free would **not** provide durable user state: media blobs in R2 would become unreachable orphans as soon as Render Free wipes `./.infloura/infloura.db`.

---

## 2. Reconciled Repository & Runtime Baseline

Verified directly via read-only commands and source inspection during M12:

| Verification Check | Observed Result | Source / Reference |
| --- | --- | --- |
| Git Branch / HEAD | `fix/cors-origin-allowlist` / `fcd405ca12e662cb06c5617da506faab1f9bc807` | Read-only `git` check |
| Node Runtime | `v26.13.1` | `node -v` |
| SQLite Schema Version | `PRAGMA user_version = 69` | `packages/database/src/client.ts:2347-2350` |
| SQLite Table Count | 46 static tables + dynamic archive table | `packages/database/src/client.ts` |
| Repository Count | 28 repository files (`Sqlite*Repository`) | `packages/database/src/repositories/` |
| Pre-existing Working Tree | 151 modified/untracked entries (`render.yaml`, `.env.example` clean) | `git status --short`, `git diff` |
| Default Storage Provider | `local` (`LocalFilesystemMediaObjectStore`) | `storage-provider-factory.ts:43` |
| Render Staging Spec | `plan: free`, `numInstances: 1`, ephemeral `./.infloura/*` | `render.yaml:1-37` |
| Safety Switches | Execution `MOCK` / `false`, workers `enabled: false` | `render.yaml`, `launcher.ts:238` |

---

## 3. Workstream A — SQLite & Metadata Durability Audit

### 3.1 Observed Database Architecture
- **Driver & Execution Model:** `packages/database/src/client.ts` uses `better-sqlite3` (`drizzle-orm/better-sqlite3`) opening a local filesystem path (`DEFAULT_DB_PATH = './.infloura/infloura.db'`).
- **PRAGMA Configuration (`client.ts:49-58`):**
  - `journal_mode = WAL` (unless `:memory:` or `options.wal === false`)
  - `busy_timeout = 5000` (`DEFAULT_BUSY_TIMEOUT`)
  - `synchronous = NORMAL`
  - `foreign_keys = ON`
  - Schema migrations 1–69 run synchronously at startup (`PRAGMA user_version = 69`).
- **Synchronous Coupling:** All 28 repository classes under `packages/database/src/repositories/` (including `SqliteVideoEditingJobRepository`, `SqliteMediaAssetRepository`, `SqliteVideoProjectRepository`, `SqliteVideoAiPlanningJobRepository`, `SqliteVideoIntelligentWorkflowRepository`) depend synchronously on `dbInstance.sqlite.prepare(...)` and `sqlite.transaction(...)` calls returning synchronous results wrapped or consumed without async SQL drivers.
- **Backup / Checkpoint Surface:** Zero hits for `.backup(`, `VACUUM`, or `wal_checkpoint` across `packages/` and `apps/`. WAL segments (`-wal`, `-shm`) are managed implicitly by SQLite only while open on a single local POSIX filesystem.

### 3.2 Critical Durability Findings
1. **Complete Data Loss on Ephemeral Compute:** On `render.yaml` (`plan: free`), `./.infloura/infloura.db` is wiped on every 15-minute inactivity spin-down, container restart, deploy, or OOM kill.
2. **WAL Filesystem Locality Constraint:** SQLite WAL + `-shm` relies on shared memory (`mmap`) and advisory file locking on one local block device. Placing `infloura.db` on NFS, SMB, EFS, or multi-host shared network mounts causes silent database corruption.
3. **High Rewrite Cost for Immediate Postgres Migration:** Migrating 46 tables, triggers, M1–M69 DDL, and 28 synchronous `better-sqlite3` repositories to async `pg` / `drizzle-orm/node-postgres` requires modifying nearly every DB transaction boundary across `packages/database`, `packages/tools`, `apps/api`, and `apps/worker`.
4. **R2 Does Not Store Metadata:** `R2MediaObjectStore` stores media objects only (`docs/architecture/cloudflare-r2-storage.md:32`). Storing R2 keys without durable `media_assets`, `video_projects`, `video_editing_jobs`, and `workspace_memberships` rows turns all R2 uploads into unreachable orphan objects.

---

## 4. Workstream B — Media & Cloudflare R2 Durability Audit

### 4.1 Verified M11 R2 Implementation (`packages/tools/src/media-generation/storage/r2-object-store.ts`)
- **Signing & Protocol:** Native Node `node:crypto` AWS Signature V4 (`AWS4-HMAC-SHA256`, `region = 'auto'`, `service = 's3'`), strict HTTPS endpoint validation (SSRF loopback/private host rejection in non-test mode), `redirect: 'manual'`, secret/signature redaction via `SecretSanitizer`.
- **Upload & Commit Flow:**
  - `put`: In-memory buffer with computed SHA-256 payload digest.
  - `putStreamToStaging`: Direct Web-stream PUT with `UNSIGNED-PAYLOAD` and `Content-Length` when `expectedBytes` is provided; falls back to bounded local scratch spool (`spool_*` in `scratchWorkspace`) to compute length + SHA-256 when `expectedBytes` is omitted (`r2-object-store.ts:787-837`).
  - `commitStagedObject`: `HEAD stagingKey` -> `HEAD storageKey` -> `PutObject` with `x-amz-copy-source` -> `HEAD storageKey` -> best-effort `DELETE stagingKey` (`r2-object-store.ts:839-900`).
  - `getStream`: Byte-range support (`Range: bytes=start-end`), RFC 9110 validation (`http-range.ts`), abort signal propagation.
- **Scratch Management (`scratch-workspace.ts`):** In-process semaphore (limit 4), byte reservation counter (`reservedScratchBytes`), unique per-operation temp directories, 200ms abort/timeout grace before deferred cleanup if callback remains busy, stale scratch directory cleanup (`reconcileStaleScratchDirs`).

### 4.2 Identified R2 & Media Gaps
1. **No Live R2 Verification:** M11 passed purely against in-memory mocked `fetchFn` transports (`r2-object-store.ts:332,364`). Real Cloudflare R2 responses (ETag quoting, `CopyObject` error payloads, TLS handshakes, 429/503 throttling, multipart thresholds) are unverified.
2. **No Transient HTTP Retry / Backoff Layer:** `executeSignedRequest` throws `MediaStorageTransientError` immediately on 429, 5xx, or socket reset (`r2-object-store.ts:579-594`). Read/range playback streams or one-shot reconciliation operations lack jittered exponential backoff for transient edge errors.
3. **Non-Atomic Commit & Race Conditions:** `commitStagedObject` relies on application `HEAD` checks before `CopyObject` rather than S3 conditional headers (`If-None-Match: *`). Under split-brain or concurrent workers, two promoters could overwrite or race before `HEAD` reflects concurrent writes. Best-effort `DELETE stagingKey` after `CopyObject` assumes `MediaAssetReconciler` runs regularly to purge stale staging keys.
4. **Unsigned Optional Headers & Clock Drift Sensitivity:** `content-length`, `content-type`, and `range` are passed as unsigned `extraHeaders` (valid per S3 SigV4, though sensitive if custom S3 proxies alter signing expectations). Host clock skew >15 minutes rejects all SigV4 requests with `403 RequestTimeTooSkewed`—not surfaced in `/health/readiness`.
5. **Single-PUT 5 GiB Ceiling:** `putStreamToStaging` uses single `PutObject` rather than S3 Multipart Upload (`CreateMultipartUpload` / `UploadPart`). Safe today only because `RENDER_FREE_STAGING_VALIDATION_LIMITS` caps video at 25 MiB (`limits.ts:39`), `image` at 10 MiB, and `audio` at 15 MiB; will block future >5 GiB studio assets or high-bitrate uploads.
6. **Single-Process Scratch Reservation:** `LocalScratchWorkspace` semaphores and byte caps exist in heap memory only (`cloudflare-r2-storage.md:30`). Running API + standalone worker on the same host doubles effective scratch disk peak without shared coordination.

---

## 5. Workstream C — Render Engine, FFmpeg/FFprobe & Worker Architecture Audit

### 5.1 Binary & Compute Findings
- **FFmpeg / FFprobe Availability:** Absent on the audited Windows host; `render.yaml` (`pnpm install --frozen-lockfile && pnpm build`) neither installs system `ffmpeg`/`ffprobe` nor bundles static binaries. On Render native Node runtime (non-Docker), `ffmpeg` is not guaranteed pre-installed in base Node containers.
- **Render Compute Budget:** `VideoProjectRenderService` sets `ffmpegThreads = limitsProfile === 'render_free' ? 1 : 2` (`apps/api/src/media-runtime.ts:148`). On Render Free (shared CPU / 512 MB RAM), concurrent validation + transcoding (`libx264`/decode buffers + Fastify heap + `LocalScratchWorkspace` scratch files) risks OOM kills unless `maxValidationConcurrency = 1` and `VideoEditingWorker.concurrencyLimit = 1` are strictly serialized on a single host.

### 5.2 Worker Wiring & Lease Fencing Audit
1. **Default Disabled Posture (Preserved):**
   - `VideoEditingWorker` in `apps/api/src/launcher.ts:235-241` is explicitly constructed with `enabled: false`, `concurrencyLimit: 1`.
   - `AiScenePlanningWorker` is **not even wired** into `apps/api/src/launcher.ts` or `apps/worker/src/index.ts` (exists only in library exports and test harnesses).
2. **Standalone Worker Parity Gap (`apps/worker/src/index.ts`):**
   - `apps/worker/src/index.ts` manages `ExecutionWorker`, `TelemetryObserverWorker`, and `MediaMaintenanceService`, acquiring `EXECUTION_WORKER` lease via `DatabaseProcessLeaseManager`.
   - It omits `VideoEditingWorker` and `AiScenePlanningWorker`, hardcodes `assetStoreDir: path.resolve('./.infloura/assets/reels')` (`index.ts:159`), and `apps/worker/src/config.ts` forbids `WORKER_MEDIA_MAINTENANCE_ENABLED=true` in production.
3. **Lease Renewal Asymmetry:**
   - `AiScenePlanningWorker` runs an automatic `setInterval` lease renewal timer at `leaseDurationMs / 3` (`ai-scene-planning-worker.ts:132-142`) and invokes `workflowRepo.recoverStaleLeases()`.
   - `VideoEditingWorker` delegates renewal solely via callback `{ renewLease }` to `IVideoEditingJobProcessor.process(...)` (`video-editing-worker.ts:160-163`), without an automatic worker-level heartbeat interval. Long FFmpeg encodes exceeding `leaseDurationMs` (60s default) risk lease expiration and duplicate claiming if a processor does not call `renewLease()` periodically.
4. **Process Lease Scope:** `worker_process_leases` (`packages/database/src/schema/leases.ts`) currently only guards `EXECUTION_WORKER` (`launcher.ts`, `worker/index.ts`). Separate `VIDEO_EDITING_WORKER` and `AI_PLANNING_WORKER` process-level leases are not acquired, meaning multi-container activation against a shared DB requires careful job-row + scratch-host isolation.

---

## 6. Workstream D — Deployment Topology & Operational Readiness

### 6.1 `render.yaml` & Process Entrypoints
- `render.yaml` defines a single web service (`infloura-staging`, `plan: free`, `numInstances: 1`, `startCommand: node apps/api/dist/index.js`, `healthCheckPath: /health/readiness`).
- `apps/api/src/index.ts` invokes `startUnifiedProductionDaemon()` (`launcher.ts`), which starts Fastify + `ExecutionWorker` + `TelemetryObserverWorker` + `MediaMaintenanceService` + `scheduler` + `cycleWorker` in **Topology A (Unified Single-Process Daemon)**.
- Coordinated shutdown (`launcher.ts:402-520`) drains `outboxWorker` cleanly before releasing `EXECUTION_WORKER` SQLite lease, stopping `videoEditingWorker.stop()`, and closing HTTP/DB.

### 6.2 Readiness & Observability Gaps (`apps/api/src/routes/v1/health.ts`)
- **Hardcoded DB Mode Claim (`health.ts:264`):** Authenticated `/health/readiness` returns `driver: 'better-sqlite3', walEnabled: true` as hardcoded constants rather than querying `PRAGMA journal_mode` and schema version.
- **Missing Subsystem Checks:** `/health/readiness` verifies DB `listCycles({ limit: 1 })`, orchestrator presence, heartbeat freshness, and InstaFlow mock health, but **does not check**:
  - Configured storage provider (`r2` `HEAD`/bucket reachability when `INFLOURA_MEDIA_STORAGE_PROVIDER=r2`, or local dir writability),
  - `FfmpegBinaryResolver` readiness (when rendering/validation features are active),
  - Scratch workspace available disk capacity,
  - `VideoEditingWorker` / `AiScenePlanningWorker` heartbeat or queue backlog status.
- **Unbounded Reconciler Scheduling:** `MediaAssetReconciler` is instantiated in `apps/api/src/media-runtime.ts:134-140`, but needs bounded periodic execution + safe-age windows when R2 staging keys accumulate after client/process aborts.

---

## 7. Workstream E — Test Suite Determinism & CI Reliability

Inspected wall-clock and timing sensitivities blocking deterministic CI across years and loaded runners:

1. **Hardcoded Publication Dates vs Live `Date.now()` (`packages/tools/src/web-research/test-web-research.ts`):**
   - Fixture `tavilyRes20` hardcodes `'2026-09-10T10:00:00Z'` and `'2026-08-25T14:00:00Z'` (`lines 439, 446`) and feeds `new TrendIntelligenceEngine().analyze({ minConfidenceThreshold: 0.25 })` (`lines 676-688`).
   - `calculateRecencyScore` (`packages/tools/src/trend-intelligence/scoring.ts:121-156`) defaults `referenceTimeMs = Date.now()` with a 30-day half-life (`DECAY_LAMBDA = 0.0231`) and assigns `UNDATED_SIGNAL_RECENCY_SCORE = 0.35` if timestamps are >60s in the future (`diffMs < -CLOCK_SKEW_TOLERANCE_MS`) or exponentially decays old fixtures toward `0`.
   - **Impact:** Tests silently become flaky or fail purely due to calendar progression unless `referenceTimeMs` / injected clock or relative timestamps (`Date.now() - delta`) are used.
2. **20ms Process Spawn / Abort Timing Race (`packages/tools/src/media-generation/test-video-editing-v1-m5-2.ts:425-475`):**
   - Schedules `setTimeout(() => ac.abort(), 20)` against `VideoProjectRenderService.renderJob(...)` and asserts `killed === true`.
   - **Impact:** Under Windows process-spawn overhead or loaded CI runners, abort can fire before child `ffmpeg`/mock-binary spawn registers or while cleanup unwinds, introducing non-deterministic timing failures.

---

## 8. Workstream F — `₹0` Recurring-Cost Feasibility & Platform Comparison

Verified vendor free-tier characteristics (note: hosting terms and credit-card verification policies can change over time; verify live vendor consoles prior to signup):

| Platform / Component | Current Free-Tier Terms (Verified) | Persistence & Constraints | Verdict for Infloura `₹0` |
| --- | --- | --- | --- |
| **Render Free Web Service** | Free tier web compute (`plan: free`) | **Ephemeral disk** (wiped on spin-down/restart/redeploy); **15-min inactivity spin-down** (~1 min cold start); **no persistent disk allowed** on free tier | Compute usable for staging demos ONLY if zero stateful files reside on local disk |
| **Cloudflare R2 (Free Tier)** | **10 GB-month** Standard storage; **1M Class A ops/mo**; **10M Class B ops/mo**; **\$0 egress** | Object storage only (no SQLite WAL support); overage billed pay-as-you-go if exceeded (requires payment method / account cap awareness) | **Viable `₹0` durable media store** within 10 GB / 1M Class A ops limits |
| **Turso (libSQL / SQLite)** | Up to 100 DBs; **5 GB total storage**; **500M rows read / 10M rows written/mo**; 1-day PITR | SQLite dialect compatible, **requires migrating sync `better-sqlite3` calls to async `@libsql/client`** (or embedded-replica mode) | **Strongest `₹0` cloud SQLite option**, but requires async repo adapter refactor |
| **Neon (Postgres)** | **1 GB/project**; **100 CU-hours/mo**; scales to zero after 5 min; 5 GB transfer/mo | PostgreSQL dialect; **requires full schema + repo rewrite** (46 tables + 28 sync repos) | High refactor cost; keep only as long-term scale option |
| **Supabase (Postgres)** | **500 MB DB/project**; **1 GB storage** (50 MB max/file); **pauses after 7 days inactivity**; no free backups | PostgreSQL dialect + 7-day auto-pause breaks unattended scheduled workers | Unsuitable without keeping active + full Postgres rewrite |
| **Render Free Postgres** | 1 GB database | **Expires after 30 days** on free tier | **Not viable** for permanent `₹0` durability |
| **Self-Hosted Docker / Local Persistent Disk + R2** | User's own machine / local VM / existing server (`₹0` cloud compute) | Persistent POSIX disk for SQLite WAL + FFmpeg + scratch; R2 for media durability; single-machine availability bound | **Immediately viable `₹0` production/alpha topology** with R2 + SQLite backup |

### Key `₹0` Feasibility Conclusion
- **`₹0` + Stateless Render Free + Durable DB + Durable Media is NOT possible using unmodified `better-sqlite3` on local disk**, because Render Free forbids persistent disks and wipes `./.infloura/infloura.db`.
- **Two viable `₹0` paths exist:**
  1. **Zero-Refactor Persistent Host Hybrid (`₹0` immediate):** Run unified Infloura container (Node + static FFmpeg/FFprobe + persistent local volume for SQLite WAL + bounded scratch) on a user-owned/always-on persistent host (e.g., dedicated Linux box / WSL2 / Docker volume / free-tier permanent VPS), backed by **Cloudflare R2** for media objects and scheduled **SQLite `.backup()` snapshots uploaded to R2**.
  2. **Stateless Render Free + Remote DB (`₹0` PaaS staging, requires DB adapter milestone):** Keep Render Free compute + Docker image (bundling `ffmpeg`/`ffprobe`) + **Cloudflare R2** media + **Turso (`@libsql/client`)** remote database (refactoring repository boundary to async/libSQL) + client/R2 limits enforced under `10 GB` / `512 MB RAM`.

---

## 9. Recommended Target Architectures

### Option 1 (Recommended Near-Term `₹0`): Persistent Single-Node Docker + Cloudflare R2 + R2 SQLite Backups
- **Compute:** Docker container (`node:22-slim` or `node:24-slim` + apt `ffmpeg`) running **Topology A (`apps/api` unified daemon)** on a persistent POSIX volume (`/data/infloura.db` + `/data/scratch`).
- **Metadata:** Local `better-sqlite3` WAL on persistent volume, zero repository rewrite needed, plus scheduled `.backup()` -> gzip -> checksum -> encrypted/scoped upload to R2 backup prefix (`.backups/sqlite/...`) on shutdown and interval.
- **Media:** `INFLOURA_MEDIA_STORAGE_PROVIDER=r2` storing canonical assets and rendered outputs in Cloudflare R2 (within 10 GB free allowance, capped by `RENDER_FREE_STAGING_VALIDATION_LIMITS` / workspace quotas).
- **FFmpeg & Workers:** Pre-installed in container; `VideoEditingWorker` enabled selectively via explicit feature flag once backup + R2 live checks pass, `concurrencyLimit: 1`.

### Option 2 (PaaS Free-Tier Staging): Stateless Render Docker Web Service + Turso libSQL + Cloudflare R2
- **Compute:** Render Free switched from bare Node runtime to `runtime: docker` (installing `ffmpeg`/`ffprobe`, enforcing `512 MB RAM` limits profile, single-concurrency lock).
- **Metadata:** Async repository interface abstraction migrating `packages/database` from sync `better-sqlite3` to `@libsql/client` (Turso cloud DB with `5 GB` free tier) so Render Free spin-downs lose zero DB state.
- **Caveats:** Render Free spins down after 15 minutes of HTTP inactivity—background workers (`scheduler`, `VideoEditingWorker`, `AiScenePlanningWorker`) **cannot run reliably on spin-down compute** unless external traffic wakes the service or heavy rendering moves to a persistent worker host.

### Option 3 (Future Paid Multi-Instance Production)
- **Compute:** Separate always-on API instances + dedicated persistent Worker pool (Topology B).
- **Metadata:** Managed PostgreSQL (RDS / Neon Paid / Render Postgres Paid).
- **Media & Scratch:** Cloudflare R2 with Multipart Upload + per-container isolated scratch + distributed Redis/DB lease fencing.

---

## 10. Dependency-Aware Implementation Roadmap (M13–M18)

Execute strictly in dependency order. Do not skip gates.

### Phase 1 — M13: Database Durability & Backup Foundation
- **Scope:**
  - Decide between Option 1 (Persistent Disk + SQLite Backup to R2) vs Option 2 (Turso/libSQL async adapter).
  - Implement SQLite maintenance tooling (`DatabaseBackupService` using `better-sqlite3`'s online `.backup()` API + SHA-256 verification + `PRAGMA integrity_check` + retention rotation, plus restore CLI verification test).
  - Run `PRAGMA wal_checkpoint(TRUNCATE)` safely on controlled shutdown after worker drain (`launcher.ts:520+`).
  - Fix `/health/readiness` (`apps/api/src/routes/v1/health.ts`) to inspect real `PRAGMA journal_mode` and schema `user_version` rather than hardcoding `walEnabled: true`.
- **Verification Gate:** Simulate sudden process restart / restore from `.backup()` snapshot into fresh directory; verify schema v69 integrity, row parity, and immutable event triggers.

### Phase 2 — M14: Media & Cloudflare R2 Durability Hardening
- **Scope:**
  - Add bounded jittered exponential retry to `R2MediaObjectStore.executeSignedRequest` for idempotent methods (`HEAD`, `GET`) and transient 429/5xx transport errors (never blindly retrying non-idempotent bodies unless rewindable buffer/stream).
  - Harden `commitStagedObject` with S3 conditional header `If-None-Match: *` where supported (verify live Cloudflare R2 behavior!) and verify reconciler orphan-staging purge path.
  - Add startup/readiness clock-skew awareness and non-destructive R2 connectivity probe (`HeadBucket` / scoped `ListObjectsV2 max-keys=1`) for `/health/readiness` when `provider=r2`.
  - Run **one controlled live integration test** against a dedicated non-production test R2 bucket (explicit user approval required) verifying upload, Range 206 streaming, `CopyObject`, `withLocalScratchCopy`, and deletion.
- **Verification Gate:** Live R2 E2E test passes + fault-injected retry/404/Range-416 mocked suite passes.

### Phase 3 — M15: Worker, Binary & Process Coordination Hardening
- **Scope:**
  - Add automatic periodic lease-renewal interval (`leaseDurationMs / 3`) and stale-lease recovery parity to `VideoEditingWorker` matching `AiScenePlanningWorker`.
  - Wire opt-in env flags (`VIDEO_EDITING_WORKER_ENABLED`, `AI_SCENE_PLANNING_WORKER_ENABLED`, **both strictly `false` by default**) cleanly into `launcher.ts` and `apps/worker/src/index.ts`, acquiring dedicated `worker_process_leases` roles.
  - Remove hardcoded `./.infloura/assets/reels` in `apps/worker/src/index.ts:159` and wire `createMediaRuntimeServices`.
  - Add Docker runtime packaging (`Dockerfile` with pinned `node` + `ffmpeg` + `ffprobe` + non-root user + scratch `/tmp` limits) for repeatable host portability.
- **Verification Gate:** Docker smoke test confirms `ffmpeg -version`, `ffprobe -version`, real `VideoProjectRenderService` MP4 render, and bounded worker lease fencing under simulated crash.

### Phase 4 — M16: Observability & Automated Backup-to-R2 Scheduler
- **Scope:**
  - Extend authenticated `/health/readiness` diagnostics with storage provider status, FFmpeg/FFprobe availability, scratch free-space check, and video/AI worker status.
  - Schedule `DatabaseBackupService` snapshots to R2 (or persistent target) with `MediaAssetReconciler` periodic cleanup under bounded safe-age thresholds.
- **Verification Gate:** Readiness endpoint distinguishes degraded storage / missing FFmpeg / DB failure accurately with proper `200`/`503` codes and sanitized public output.

### Phase 5 — M17: Test Suite Determinism & CI Stabilization
- **Scope:**
  - Decouple `packages/tools/src/web-research/test-web-research.ts` (`tavilyRes20`) from live wall-clock drift by injecting deterministic `referenceTimeMs` or using relative fixture timestamps (`now - N days`) rather than fixed `'2026-09-10T10:00:00Z'`.
  - Replace the brittle `setTimeout(() => ac.abort(), 20)` race in `packages/tools/src/media-generation/test-video-editing-v1-m5-2.ts` with deterministic process-spawn synchronization (abort triggered cleanly after child launch / mock checkpoint event).
- **Verification Gate:** Full test suite + root `tsc -b` + workspace typechecks + Vite build pass repeatedly with simulated future clocks (e.g., 2027/2028) and CPU contention.

### Phase 6 — M18: Controlled Deployment Activation
- **Scope:**
  - Update deployment configuration (`render.yaml` or Docker Compose / target host manifest) only after M13–M17 gates pass and user signs off on target platform.
  - Keep **all social publishing kill switches (`INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, `INFLOURA_INSTAFLOW_PROVIDER=mock`) locked** until explicit business go-live authorization.
- **Verification Gate:** Clean staging smoke run: upload -> validate (`ffprobe`) -> AI scene plan -> EDL render -> HTTP 206 playback -> restart -> full DB & media persistence verified.

---

## 11. Risks, Trade-offs & Non-Negotiable Safety Invariants

| Decision / Trade-off | Upside | Risk / Cost | Mitigation |
| --- | --- | --- | --- |
| Keep `better-sqlite3` on persistent Docker volume vs immediate Turso/Postgres rewrite | Zero schema/repo churn across 46 tables & 28 repos | Single-writer / single-node host constraint | Enforce Topology A (`numInstances: 1`), `DatabaseProcessLeaseManager`, and automated R2 SQLite backups |
| Bundle `ffmpeg` in Docker image vs Render bare Node buildpack | Guaranteed `ffmpeg`/`ffprobe` binary presence & version parity | Slightly larger container image (~150–250 MB) | Use multi-stage slim Dockerfile + keep `RENDER_FREE_STAGING_VALIDATION_LIMITS` memory/size caps |
| Single-PUT streaming to R2 vs S3 Multipart Upload | Simple zero-SDK implementation already complete | 5 GiB single-object S3 cap & unknown-length spooling uses local disk | Enforce strict `maxVideoBytes` (`25 MiB` free profile), enforce `Content-Length` on upload endpoints |

**Preserved Safety Invariants (Verified Unchanged):**
- `INSTAGRAM_EXECUTION_ENABLED=false`
- `INSTAGRAM_EXECUTION_MODE=MOCK`
- `INFLOURA_INSTAFLOW_PROVIDER=mock`
- `INFLOURA_MEDIA_STORAGE_PROVIDER` defaults to `local` (R2 fail-closed if misconfigured)
- `VideoEditingWorker` and `AiScenePlanningWorker` disabled by default (`enabled: false`)

---

## 12. Required User Decisions Before Starting M13

1. **Target `₹0` Hosting Model:** Choose between:
   - **(A) Persistent Single-Node Docker Host** (user-owned machine/WSL2/Docker host/always-on Linux node + persistent disk + Cloudflare R2 media + SQLite `.backup()` to R2 — **zero DB rewrite**), or
   - **(B) Stateless Render Free Docker + Turso (`@libsql/client`) + Cloudflare R2** (survives Render Free ephemeral resets, **requires M13 async database adapter refactor** and accepts Render 15-min inactivity spin-down stopping background workers).
2. **Test Cloudflare R2 Bucket Authorization:** Confirm when you wish to provision a dedicated **staging/test-only R2 bucket** with scoped Object Read/Write credentials for M14 live verification (while staying strictly within Cloudflare R2's 10 GB / 1M Class A / 10M Class B free tier limits).
3. **Host FFmpeg Provisioning Strategy:** Confirm Docker containerization (`node` + apt `ffmpeg`) as the standard deployment artifact for staging/production.
