# INFLOURA — M18B Readiness Preflight Audit

**Task ID:** `INFLOURA-M18B-PREFLIGHT-001`  
**Audit Date:** 2026-12-05  
**Scope:** Strictly read-only architecture, durability, concurrency, R2, and Docker deployment preflight prior to M18B controlled staging verification.  
**Decision Status:** Preflight decision record only; does **not** authorize live R2 execution, worker activation, staging deployment, or production deployment.

---

## 1. Executive Verdict

### **READY WITH BLOCKERS**

**VERIFIED FACTS:** Infloura's M13–M18A-DOC durability foundation is present in the repository and technically sound in local and mocked verification: `R2MediaObjectStore` implements native AWS SigV4 (`AWS4-HMAC-SHA256`), conditional writes (`If-None-Match: *`), streaming I/O with `LocalScratchWorkspace` isolation, and system backup uploads; `DatabaseBackupService` and `ScheduledBackupService` enforce online `.backup()` snapshots with SHA-256, `integrity_check`, and `foreign_key_check`; `DatabaseProcessLeaseManager` and `VideoEditingWorker` enforce lease fencing and bounded drains; and M18A-R1 fixed the FFmpeg 5.1.9 output-duration overshoot.

**BLOCKERS:** Controlled M18B staging verification (enabling live R2, background video/AI workers, or scheduled backups) cannot safely proceed without resolving concrete code, operational, and provisioning blockers:
1. **Live Cloudflare R2 wire protocol remains unverified** against a real bucket (especially `If-None-Match: *` on `PutObject` and `CopyObject`, `UNSIGNED-PAYLOAD` streaming `PutObject`, clock-skew XML errors, and TLS/endpoint compatibility).
2. **`launcher.ts` shutdown omits drain-result gating for `videoEditingWorker`, `aiScenePlanningWorker`, and `backupScheduler`**, and `AiScenePlanningWorker.stop()` lacks timeout abort cancellation—creating an SQLite close race (`Step 10`) when long jobs exceed `WORKER_SHUTDOWN_TIMEOUT_MS` (`10,000 ms`).
3. **No operator restore CLI or R2 backup download/list mechanism exists:** `_system/db-backups/{namespace}/...` can be uploaded via `putSystemBackupArtifact()`, but `R2MediaObjectStore.validateR2ObjectKey` / `validateR2ListPrefix` block `_system/` reads, and `restoreBackupExplicit()` / `verifyAndStageRestore()` have no CLI/script or runbook.
4. **Provisioning & env parity gaps:** No staging R2 bucket/credentials, real web-search key, or AI/Vision/STT credentials exist, and [docker-deployment.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/operations/docker-deployment.md) does not yet document M16 backup/readiness/worker flags or the `WORKER_MEDIA_MAINTENANCE_ENABLED` difference between unified API and standalone worker runtimes.

---

## 2. Verified Repository Baseline

**VERIFIED FACTS:**
- **Repository Path:** `C:\Users\dhira\Downloads\infloura-clean-recovery`
- **Branch / HEAD:** `fix/cors-origin-allowlist` / `fcd405ca12e662cb06c5617da506faab1f9bc807` (matches reported baseline; zero new commits/pushes/resets).
- **Working Tree Counts (`git status --short`):** `174` total entries (`52` modified tracked, `0` staged, `122` untracked).
  - Pre-existing M13–M18A-DOC files preserved intact (`Dockerfile`, `.dockerignore`, `docs/operations/docker-deployment.md`, `packages/tools/src/media-generation/storage/r2-object-store.ts`, `packages/database/src/durability.ts`, `packages/tools/src/execution/process-lease.ts`, `packages/tools/src/media-generation/worker/video-editing-worker.ts`, `packages/tools/src/media-generation/worker/ai-scene-planning-worker.ts`).
  - Changes present after M18A (`172 -> 174`) correspond solely to M18A-R1 (`packages/tools/src/media-generation/ffmpeg/filtergraph.ts`, `packages/tools/src/media-generation/test-media-generation.ts`) and M18A-DOC (`docs/operations/docker-deployment.md`).
- **Docker Compose Manifest:** None (`*compose*` absent in repository root).
- **Target Report Non-Existence:** Verified `docs/architecture/m18b-readiness-preflight.md` did not exist prior to authoring this report.

**REPORTED CLAIMS:**
- Previous M13–M17 (`PASS WITH CONCERNS`), M18A Docker (`PASS WITH CONCERNS`), M18A-R1 FFmpeg duration fix (`1637/1637` host tests + `1.5s`/`10s`/`30s` Docker renders with FFmpeg 5.1.9 = `PASS`), and M18A-DOC (`PASS`) were reported in prior milestone runs.

---

## 3. Cloudflare R2 Readiness Findings

### VERIFIED FACTS
- **SigV4 Signing & Endpoint Validation (`packages/tools/src/media-generation/storage/r2-object-store.ts`):**
  - `validateAndResolveEndpoint` enforces `https:` (except `allowInsecureHttpForTests`), forbids embedded URL credentials, query strings, fragments, loopback (`127.0.0.1`, `localhost`, `::1`), link-local (`169.254.*`), and private CIDRs (`10.*`, `192.168.*`), deriving `https://{accountId}.r2.cloudflarestorage.com` when `endpoint` is omitted.
  - `buildSignedHeaders` computes path-style `AWS4-HMAC-SHA256` signatures (`/{bucket}/{keyPrefix?}/{key}`, `region='auto'` default, `service='s3'`, sorted query parameters and canonical headers).
- **Credential Handling & Secret Redaction:** `sanitizeProviderText()` applies `SecretSanitizer.sanitizeString()` and strips `this.accessKeyId`, `this.secretAccessKey`, `Credential=...`, and `Signature=...` from errors and readiness details.
- **Upload / Download Streaming & Scratch Bounds:**
  - `putStreamToStaging` streams known-length streams directly (`UNSIGNED-PAYLOAD`, `Transform` byte counter enforcing `maxBytes`, `SHA-256` digest calculation) and spools unknown-length streams via `spoolUnknownLengthStreamAndUpload()` (`flags: 'wx'`, `mode: 0o600`) to `scratchRootDir` so `Content-Length` is known prior to S3 `PUT`.
  - `withLocalScratchCopy` delegates to `LocalScratchWorkspace.withStreamedScratchFile()`, enforcing disk capacity/reservation limits, bounded concurrency (`ScratchSemaphore`), `.owner.pid` liveness markers, and cooperative cancellation grace before cleanup (`scratch-workspace.ts`).
- **Range Requests:** `getStream` validates non-negative integer `start`/`end`, forwards `Range: bytes=start-end?`, handles HTTP `206` (`parseContentRangeHeader`), rejects `416` with `MediaStorageRangeError`, and maps `404` to `null`. `readHeaderSlice` reads bounded prefixes (`maxBytes` capped to 1 MiB) cleanly.
- **Staging-to-Final Promotion & Overwrite Defense:**
  - `commitStagedObject` verifies same-workspace ownership (`stagingSegs[1] === storageSegs[1]`), validates `stagingKey` exists and matches `expectedSizeBytes`, rejects existing destination via preflight `HEAD`, performs server-side `PUT` with `x-amz-copy-source`, `x-amz-metadata-directive: REPLACE`, and conditional `if-none-match: *`, verifies destination with post-copy `HEAD`, and best-effort deletes `stagingKey`.
  - HTTP `412` / `PreconditionFailed` / `ConditionalRequestConflict` throw non-retryable `MediaObjectAlreadyExistsError`; HTTP `501` / `NotImplemented` / header-rejection `400` fail closed as `R2ConditionalUnsupportedError`.
- **Retry Limits, Backoff & Clock Skew:** `R2_OPERATION_RETRY_POLICY` forbids retrying `PUT_STAGED_STREAM` (single-pass unbuffered `ReadableStream`) and `READINESS_PROBE`; rewindable `PUT_BUFFER`, `PUT_STAGED_SPOOL`, `COPY_COMMIT`, `LIST`, `HEAD`, `GET`, `GET_STREAM`, and `DELETE` retry transient `408`/`429`/`5xx`/transport timeouts up to `retryMaxAttempts` (default `3`, capped `6`) within `retryTotalBudgetMs` (`15,000 ms` default), honoring `Retry-After` or jittered exponential backoff. `RequestTimeTooSkewed` fails immediately with `R2ClockSkewError`.
- **Pagination & Workspace Isolation:** `listByPrefix` enforces `workspaces` / `.tmp` prefixes (workspace-pinned if `.forWorkspace()` is used), uses `list-type=2` (`max-keys=1000`), strips `keyPrefix`, tracks seen continuation tokens against loops, and caps XML response size at `2 MiB` and `MAX_LIST_PAGES = 1000`.
- **Failure Recovery & Cleanup:** Failed staging uploads (`except MediaObjectAlreadyExistsError`) call best-effort `delete(stagingKey)`, spool files unlink in `finally`, and `LocalScratchWorkspace.reconcileStaleScratchDirs` skips active `activeOpDirs` and live `.owner.pid` owners before pruning `>= thresholdMs` (`>= 60,000 ms`, default `300,000 ms`).

### UNVERIFIED ASSUMPTIONS & GAPS
- **Live R2 Behavioral Assumptions (Unverified against Cloudflare R2):**
  - Cloudflare R2 compatibility with `PUT` + `x-amz-copy-source` + `x-amz-metadata-directive: REPLACE` + `if-none-match: *` on all account tiers has only been simulated in `test-video-editing-v1-m14.ts` via mock `fetchFn`.
  - Streaming `PUT` with `payloadSha256: 'UNSIGNED-PAYLOAD'` and Node `Readable.toWeb(meter)` (`duplex: 'half'`) has not been exercised against live R2 TLS sockets under throttling (`429`) or large objects.
  - `validateAndResolveEndpoint` private-IP guard checks literal `localhost`, `127.0.0.1`, `::1`, `169.254.*`, `10.*`, `192.168.*` only (does not block `172.16.0.0/12`, CGNAT `100.64.*`, or DNS rebinding; minor risk since endpoint comes from trusted operator env).
- **Multipart Limitation (`MAX_R2_SINGLE_PUT_BYTES`):** No S3 Multipart Upload (`CreateMultipartUpload`/`UploadPart`) exists; single-PutObject is capped at `5 GiB`, and unknown-size uploads spool fully to local scratch disk before upload (`requires sufficient /data/scratch capacity`).
- **`listByPrefix` Silent Page Cap:** Loop exits silently at `MAX_LIST_PAGES = 1000` (`1,000,000` keys) instead of throwing if `isTruncated` remains `true`.
- **No R2 Backup Download/List Method:** `putSystemBackupArtifact()` writes `_system/db-backups/{namespace}/...`, but `validateR2ObjectKey` (`segments[0] !== 'workspaces' && segments[0] !== '.tmp'`) and `validateR2ListPrefix` block reading or listing `_system/` via `R2MediaObjectStore` (`r2-object-store.ts:296, 332`).

---

## 4. Worker & Concurrency Findings

### VERIFIED FACTS (Behavior by Verification Tier)
1. **Unit-Tested Behavior:**
   - `DatabaseProcessLeaseManager` (`process-lease.ts`): Acquires row lock for `EXECUTION_WORKER` in `worker_process_leases` via atomic SQLite `INSERT ... ON CONFLICT DO UPDATE ... WHERE lease_expires_at <= now OR owner_instance_id = self`; renews every `5,000 ms` (`15,000 ms` default `leaseDurationMs`); sets `isFenced=true`, clears heartbeat, aborts registered `AbortController`s, and triggers `onFenced()` if `renew()` updates 0 rows; conditionally deletes lease on `release()`. Verified in M15/launcher tests (`test-video-editing-v1-m15.ts`, `test-step37-worker-readiness.ts`).
   - `VideoEditingWorker` (`video-editing-worker.ts`): Disabled by default (`enabled=false`); fails closed with `VideoEditingWorkerConfigError` if enabled without processor; `concurrencyLimit` defaults to `1`; renews `leaseEpoch`-fenced jobs every `leaseDurationMs / 3` (`20,000 ms` default) with single-flight `activeRenewPromise` deduplication; aborts `activeControllers` on `VideoEditingLeaseFencedError` or `stop()` drain timeout; uses exponential backoff on retryable errors. Verified in `test-video-editing-v1-m2.ts` (`24/24`) and `test-video-editing-v1-m15.ts` (`6/6`).
   - `LocalScratchWorkspace` (`scratch-workspace.ts`): Bounded reservation semaphore (`maxConcurrency`), `.owner.pid` markers, `fs.lstat` symlink protection, deferred cleanup if uncooperative callback continues after timeout, stale sweep skipping live PIDs. Verified in M10/M15 tests (`test-video-editing-v1-m10.ts`, `test-video-editing-v1-m15.ts`).
2. **Integration-Tested Behavior:**
   - Unified API (`apps/api/src/launcher.ts`) & standalone worker (`apps/worker/src/index.ts`) share `createMediaRuntimeCore()`, keeping workers/schedulers/Instagram execution `false`/`MOCK` by default (`test-video-editing-v1-m15.ts`, `test-worker-m15.ts` `3/3`, `test-video-editing-v1-m16.ts` `6/6`).
   - DB repositories (`video-editing.repository.ts`, `video-edl.repository.ts`) enforce transactional (`tx.immediate()`) `lease_owner`, `lease_epoch`, and `lease_expires_at > now` checks on renewal, staging render output commit, completion, and failure recovery (`test-video-editing-v1-m2.ts`, `test-video-editing-v1-m5-2.ts`, `test-video-editing-v1-m5-hardening.ts`).
3. **Docker-Tested Behavior (Reported M18A / M18A-R1 Baseline):**
   - Verified container runs single process (`tini` PID 1 + `node apps/api/dist/index.js` as `uid=1000(node)`), holds `EXECUTION_WORKER` process lease cleanly, runs `VideoEditingWorker`/`AiScenePlanningWorker`/`ScheduledBackupService` in `DISABLED` state, renders MP4 via FFmpeg 5.1.9 (`1.5s`/`10s`/`30s`), and cleans WAL on `SIGTERM` (`ExitCode=0`).
4. **Untested Production Assumptions:**
   - **Active worker execution inside Docker (`VIDEO_EDITING_WORKER_ENABLED=true`, `AI_SCENE_PLANNING_WORKER_ENABLED=true`) has NEVER been tested.**
   - Standalone multi-container concurrency (`API` + `apps/worker` sharing one host POSIX volume with real concurrent SQLite writes, FFmpeg scratch pressure, and process failover) has never been run in Docker.

### BLOCKERS & CONCURRENCY GAPS FOUND IN SOURCE
- **Blocker C1 — `launcher.ts` ignores `videoEditingWorker.stop()`, `aiScenePlanningWorker.stop()`, and `backupScheduler.stop()` drain outcomes (`apps/api/src/launcher.ts:571-586, 640-664`):**
  - `launcher.ts` checks `outboxWorker.drain()`, `server.close()`, and `draftMediaMutex.drain()` before setting `drainClean = false` and skipping SQLite close (`Step 10`).
  - However, `await videoEditingWorker.stop()`, `await aiScenePlanningWorker.stop()`, and `await backupScheduler.stop()` discard their `{ drained }` return values. Worse, `WORKER_SHUTDOWN_TIMEOUT_MS` defaults to `10,000 ms` (`apps/api/src/config/worker-config.ts:14`) while FFmpeg renders allow up to `60,000 ms`. If an active render or backup exceeds `10,000 ms`, `launcher.stop()` proceeds to `checkpointDatabaseSafely()` + `dbInstance.close()`, risking in-flight SQLite writes or unclosed DB errors if tasks don't abort instantaneously. (Note: `draftMediaMutex` only tracks legacy `ContentDraft` renders, not `VideoEditingWorker` / `AiScenePlanningWorker`!)
- **Blocker C2 — `AiScenePlanningWorker.stop()` lacks `AbortController` cancellation on drain timeout (`packages/tools/src/media-generation/worker/ai-scene-planning-worker.ts:144-278`):**
  - Unlike `VideoEditingWorker`, `AiScenePlanningWorker` does not retain `AbortController` instances per active task and does not abort them when `stop()` times out.
  - Also, `AiScenePlanningWorker` captures `job.leaseEpoch` / `wf.leaseEpoch` without updating a mutable `currentEpoch` variable from `renewLease()`. (Safe today because `renewLease()` in both repositories preserves `lease_epoch` rather than incrementing it, but diverges from `VideoEditingWorker`'s safer `currentEpoch = renewed.leaseEpoch` pattern.)
- **Non-Blocking Concern C3 — Redundant lease renewal timers during active video renders:**
  - Both `VideoEditingWorker.executeJob()` (`video-editing-worker.ts:197-204`) and `VideoEditingRenderProcessor.process()` (`video-editing-render-processor.ts:56-68`) start `20,000 ms` `renewLease()` intervals for the same job. Single-flight `activeRenewPromise` prevents concurrent SQLite writes, so this is non-fatal, though redundant.
- **Non-Blocking Concern C4 — Single-node constraint with `apps/worker`:**
  - `Dockerfile` defaults `CMD ["node", "apps/api/dist/index.js"]`. Running a separate `apps/worker` container alongside the API container against `/data/infloura.db` is unsafe unless both containers strictly share the same local POSIX host filesystem (never Docker volume drivers over NFS/SMB), share scratch space cleanly (`INFLOURA_R2_SCRATCH_DIR`), and hold distinct `DatabaseProcessLeaseManager` roles (`apps/worker` uses `EXECUTION_WORKER` just like `apps/api/launcher.ts`, meaning two `EXECUTION_WORKER` processes against the same DB will collide with `DatabaseProcessConflictError`!). Thus **only single-container unified mode (`apps/api/dist/index.js`) works cleanly with current lease roles.**

---

## 5. SQLite Durability & Recovery Findings

### VERIFIED FACTS
- **WAL & Pragma Configuration (`packages/database/src/client.ts:49-58`):** File-backed DBs enable `journal_mode = WAL`, `busy_timeout = 5000`, `synchronous = NORMAL`, and `foreign_keys = ON`. Schema version `69` confirmed (`minExpectedSchemaVersion: 69` in `launcher.ts:216`).
- **Online Backup & Overwrite Safety (`packages/database/src/durability.ts:467-607`):**
  - `DatabaseBackupService.createBackup()` uses `better-sqlite3` online `sqlite.backup(tmpBackupPath)` (`remainingPages === 0` asserted, bounded `defaultTimeoutMs = 30,000`), runs `inspectSnapshotIntegrity()` (`PRAGMA integrity_check === 'ok'`, `PRAGMA foreign_key_check` count `0`, `minExpectedSchemaVersion`), computes SHA-256 + byte size, writes `.meta.json.tmp` (`flag: 'wx', mode: 0o600`), promotes exclusively via `fs.link()` (never overwriting existing snapshots, throwing `BACKUP_EXISTS`), and cleans `.tmp` files on any failure.
- **Isolated Verification & Restore Safeguards (`durability.ts:645-797`):**
  - `verifyAndStageRestore()` validates `.meta.json` existence/schema, file size, and SHA-256, copies to an isolated temp directory (`infloura-restore-verify-*`), and re-runs `inspectSnapshotIntegrity()` including `DEFAULT_REQUIRED_CORE_TABLES`.
  - `restoreBackupExplicit()` fails closed unless `confirmTargetStopped === true`, refuses if `this.sqlite` is currently open on `targetDbPath` (`UNSAFE_RESTORE_TARGET`), refuses overwrite without `allowOverwriteExisting === true`, runs `verifyAndStageRestore()` first, preserves existing DB as `.pre-restore-{stamp}.bak` + removes stale `-wal`/`-shm`, and stages via `copyFile` + atomic `rename`.
- **Checkpointing & Scheduled Backups (`durability.ts:206-309`, `scheduled-backup-service.ts`):**
  - `checkpointDatabaseSafely(..., { mode: 'TRUNCATE' })` skips cleanly when closed, `:memory:`, `readonly`, inside an active transaction, or non-WAL; reports `busyCount`, `logFrames`, `checkpointedFrames`, `truncated`.
  - `ScheduledBackupService` defaults `enabled = false`, requires active `DatabaseProcessLeaseManager` ownership before running, verifies restore before optional `_system/db-backups/{namespace}/...` R2 upload (strictly forbidding tenant-pinned R2 stores), and prunes old local backups (`>= retentionCount`, default `7`) only after verification and upload both succeed (`test-video-editing-v1-m16.ts`).
- **Docker Volume Persistence & Shutdown Recovery:** M18A verified `/data/infloura.db` + `-wal` + `-shm` creation inside named Docker volume, clean `SIGTERM` shutdown (`ExitCode=0`), WAL flush (`infloura.db` grew from `4,096` to `1,019,904` bytes), persisted `video_projects` row survival across container replacement, `PRAGMA integrity_check === 'ok'`, and `foreign_key_check === []`.

### BLOCKERS & RECOVERY GAPS
- **Blocker D1 — No operator restore CLI/entrypoint & no R2 backup download/list API:** `restoreBackupExplicit()` and `verifyAndStageRestore()` exist only as library methods exercised in `test-durability-m13.ts`. Operators have no CLI script in `package.json` or `scripts/`, and cannot retrieve `_system/db-backups/{namespace}/...` snapshots via `R2MediaObjectStore` because `validateR2ObjectKey`/`validateR2ListPrefix` block `_system/` keys.
- **Non-Blocking Concern D2 — Unverified interrupted-kill recovery (`SIGKILL` / power loss) in Docker:** Clean `SIGTERM` shutdown recovery is verified, whereas crash recovery under `SIGKILL` (`docker kill`) during active SQLite WAL writes (`synchronous = NORMAL`) + `ScheduledBackupService` execution has not been tested in Docker. (Wait: under SQLite WAL + `synchronous = NORMAL`, committed WAL frames survive process crash on POSIX local disk, though uncheckpointed WAL frames must remain readable on restart and stale `lease_expires_at` must expire before job re-claim.)
- **Non-Blocking Concern D3 — No backup/restore runbook:** [docker-deployment.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/operations/docker-deployment.md) defines `/data/backups` and R2 key namespaces conceptually, but lacks reproducible operator restore commands.

---

## 6. Docker Deployment Findings

### VERIFIED FACTS
- **Container Security & User (`Dockerfile`):** Multi-stage `node:22.14.0-bookworm-slim`; runtime stage runs strictly as non-root `USER node` (`uid=1000`); owns `/app` and `/data/{media,scratch,backups}`; uses `ENTRYPOINT ["/usr/bin/tini", "--"]` with `STOPSIGNAL SIGTERM` and `HEALTHCHECK` (`GET /health`).
- **Paths & Binaries:** Sets `PORT=4000`, `HOST=0.0.0.0`, `NODE_ENV=production`, `INFLOURA_DB_PATH=/data/infloura.db`, `INFLOURA_MANAGED_MEDIA_DIR=/data/media`, `INFLOURA_R2_SCRATCH_DIR=/data/scratch`, `INFLOURA_DB_BACKUP_DIR=/data/backups`, `FFMPEG_PATH=/usr/bin/ffmpeg`, `FFPROBE_PATH=/usr/bin/ffprobe` (`ffmpeg`/`ffprobe 5.1.9-0+deb12u1` installed cleanly).
- **Production Auth, CORS, Secrets & Readiness (`apps/api/src/`):**
  - `INFLOURA_MEDIA_TICKET_SECRET` (>= 32 chars) enforced at startup in `production`.
  - `DevAuthenticator` disabled in `production` (`ApiKeyAuthenticator` only: `INFLOURA_API_KEY` / `INFLOURA_ADMIN_API_KEY`, `INFLOURA_OPERATOR_KEY`, `INFLOURA_READONLY_KEY`).
  - `CORS_ALLOWED_ORIGINS` rejects `*`, paths, queries, trailing `/`; omits `DEFAULT_DEV_CORS_ORIGINS` in `production`.
  - `/health/readiness` returns redacted `READY` summary publicly and full DB/WAL/FFmpeg/worker/lease/backup/R2 status with `health:read` auth without leaking secrets; `INFLOURA_R2_READINESS_PROBE` defaults to disabled (`NOT_CHECKED`, zero outbound calls).
  - [docker-deployment.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/operations/docker-deployment.md) Section 5 documents startup variables, secret generation, CORS rules, research provider rules, pre-start checklist, and readiness commands cleanly.

### DOC-TO-CODE & DEPLOYMENT GAPS
- **Non-Blocking Concern E1 — `WORKER_MEDIA_MAINTENANCE_ENABLED=false` parity difference:** `Dockerfile` sets `WORKER_MEDIA_MAINTENANCE_ENABLED=false`, which `apps/worker/src/config.ts` honors when running the standalone worker binary. However, the container's default unified API entrypoint (`apps/api/dist/launcher.ts:351`) does **not** read `WORKER_MEDIA_MAINTENANCE_ENABLED` and starts `MediaMaintenanceService` (`24h` interval) unconditionally.
- **Non-Blocking Concern E2 — Missing M16/Worker/R2 operator reference in `docker-deployment.md`:** [cloudflare-r2-storage.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/architecture/cloudflare-r2-storage.md) covers `INFLOURA_R2_*` and `INFLOURA_MEDIA_STORAGE_PROVIDER`, and `docker-deployment.md` covers M18A startup vars, but neither documents `INFLOURA_R2_READINESS_PROBE`, `INFLOURA_BACKUP_SCHEDULER_ENABLED` (or `BACKUP_SCHEDULER_ENABLED`), `INFLOURA_BACKUP_R2_UPLOAD_ENABLED`, `INFLOURA_BACKUP_NAMESPACE`, `INFLOURA_BACKUP_INTERVAL_MS`, `INFLOURA_BACKUP_RETENTION_COUNT`, `VIDEO_EDITING_WORKER_ENABLED`, `AI_SCENE_PLANNING_WORKER_ENABLED`, or `WORKER_SHUTDOWN_TIMEOUT_MS`.
- **Non-Blocking Concern E3 — No `docker-compose.yml`:** Operators must pass `docker run` flags/env-file manually until a staging Compose file or documented run template is provided.

---

## 7. Verification Matrix

| Category | Status | Evidence & Prerequisite Notes |
|---|---|---|
| Existing automated tests | **Verified** | Reported and executed in workspace: `scripts/run-all-tests.ts` (`1637/1637` passing, mocked providers/in-memory/temp SQLite), `tsc -b` pass. |
| Local Docker tests | **Verified** | M18A (`infloura-m18a-fix:verify`) + M18A-R1 (`infloura-m18a-r1:verify`): image build, non-root `node` runtime, `/health` + `/health/readiness`, `1.5s`/`10s`/`30s` FFmpeg `5.1.9` renders (`0 ms` delta), `runRealRenderSmokeTest`, `Step 56` E2E (`14/14`), `M5.2`/`M5 Hardening` (`12/12`), and `/data` SQLite WAL persistence across container restart. |
| Mock R2 tests | **Verified** | `test-video-editing-v1-m11.ts` (`8/8`), `test-video-editing-v1-m14.ts` (`7/7`), `test-video-editing-v1-m16.ts` (`6/6`), `test-worker-m15.ts` (`3/3`) verified via mocked `fetchFn` seams (zero real Cloudflare HTTP requests). |
| Live R2 staging tests | **Requires separate authorization** | Needs dedicated staging R2 bucket, bucket-scoped read/write API token, explicit operator opt-in, and real network execution testing `put`, `putStreamToStaging` (`if-none-match: *`), `commitStagedObject`, `getStream` Range `206`, `listByPrefix`, `checkReadiness(probeNetwork=true)`, and `putSystemBackupArtifact`. |
| Worker concurrency tests | **Verified** | Unit/integration concurrency, lease fencing, epoch checks, bounded drain, and scratch `.owner.pid` tests pass in M2 (`24/24`), M10 (`8/8`), M15 (`6/6`), and M15 Worker (`3/3`). |
| Production-like worker tests | **Not verified** | Workers have never been executed live (`enabled=true`) inside the Docker container against real FFmpeg jobs, real R2 I/O, slow-job timeout/drain, or `SIGKILL` recovery (`requires enabling workers + fixing Blockers C1/C2 first`). |
| Backup/restore tests | **Verified** | `DatabaseBackupService` (`test-durability-m13.ts` `7/7`), `ScheduledBackupService` (`test-video-editing-v1-m16.ts`), and clean `SIGTERM` WAL recovery in Docker verified. Offline R2-backed restore & operator CLI restore path remain unimplemented/untested. |
| Actual deployment | **Not authorized** | Prohibited by policy and preflight scope; requires passing M18B staging gates and explicit authorization. |

---

## 8. Critical Blockers and Non-Blocking Concerns

### Critical Blockers (Must Resolve Before / During Controlled M18B Gates)
1. **[B1] Live Cloudflare R2 Protocol Unverified:** Real Cloudflare R2 compatibility for `If-None-Match: *` on `PutObject`/`CopyObject` (`x-amz-copy-source`), `UNSIGNED-PAYLOAD` streaming, and `checkReadiness(probeNetwork=true)` is unproven outside mocks.
2. **[B2] `launcher.stop()` Shutdown Drain Race (`apps/api/src/launcher.ts:571-586, 640-664`) + `AiScenePlanningWorker` Cancellation (`ai-scene-planning-worker.ts:259-278`):** `launcher.stop()` does not gate SQLite closure on `videoEditingWorker.stop().drained`, `aiScenePlanningWorker.stop().drained`, or `backupScheduler.stop().drained`, and `AiScenePlanningWorker.stop()` does not abort timed-out tasks via `AbortController`. Also default `WORKER_SHUTDOWN_TIMEOUT_MS` (`10s`) is shorter than default `60s` FFmpeg render timeout.
3. **[B3] Missing Operator Restore Entrypoint & R2 `_system/` Download Path:** No CLI/script exposes `verifyAndStageRestore()` / `restoreBackupExplicit()`, and `R2MediaObjectStore` forbids `_system/` keys in `get()`/`listByPrefix()`, blocking recovery directly from R2 cloud backups.
4. **[B4] Staging Infrastructure & Provider Credentials Absent:** No staging R2 bucket/API token, Tavily/SearXNG search key (if testing live search), or Vision/STT/AI planner keys are provisioned yet.

### Non-Blocking Concerns
1. **[N1] `WORKER_MEDIA_MAINTENANCE_ENABLED` Runtime Divergence:** Honored by `apps/worker`, ignored by `apps/api/src/launcher.ts` (always starts `MediaMaintenanceService` cleanly inside unified container).
2. **[N2] Missing Operator Runbook & M16 Env Docs:** [docker-deployment.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/operations/docker-deployment.md) lacks restore commands and M16 backup/readiness/worker env documentation; no `docker-compose.yml` exists.
3. **[N3] Interrupted `SIGKILL` Crash Recovery in Docker:** Clean `SIGTERM` verified; sudden `docker kill` mid-render/mid-WAL-write + restart recovery not yet exercised in Docker.
4. **[N4] Redundant `20s` Lease Renewals & Single-Node Lease Collision Risk:** `VideoEditingWorker` and `VideoEditingRenderProcessor` both call single-flight `renewLease()`; running standalone `apps/worker` concurrently with `apps/api` collides on the `EXECUTION_WORKER` lease role (`single unified container topology required`).
5. **[N5] Minor Edge Limits:** `MAX_R2_SINGLE_PUT_BYTES = 5 GiB` (no multipart upload), `listByPrefix` exits silently at `1000` pages (`1M` objects), and `validateAndResolveEndpoint` private-CIDR check omits `172.16.0.0/12`.

---

## 9. Required Staging Infrastructure and Configuration

For an eventual authorized **M18B controlled staging verification** under Option A (`₹0` free-tier boundaries):

1. **Host & Docker Environment:**
   - Single-node Linux/WSL2 Docker host with a dedicated local POSIX bind mount or named Docker volume for `/data` (isolated from any host dev `.infloura/` directory).
   - Explicitly prohibit NFS/SMB mounts for `/data/infloura.db` (`WAL` requires POSIX byte-range locking).
2. **Cloudflare R2 Staging Bucket (Free Tier, Dedicated):**
   - Create one dedicated staging bucket (e.g., `infloura-staging-media`) with a bucket-scoped R2 API token (**Object Read & Write** only; never Account Admin).
   - Enable lifecycle auto-expiry on `.tmp/` prefix (e.g., 1–7 days) to cap `10 GB-month` free-tier storage against aborted staging artifacts.
   - Confirm host NTP clock synchronization (`< 15 min` skew for SigV4).
3. **Mandatory Runtime Env Vars (Injected via secret file / runtime `--env`, never committed):**
   - Core/Auth/CORS: `INFLOURA_MEDIA_TICKET_SECRET` (`>= 32` chars), `INFLOURA_API_KEY`, `INFLOURA_READONLY_KEY`, `CORS_ALLOWED_ORIGINS` (only if browser UI tested cross-origin).
   - Research: `INFLOURA_SEARCH_PROVIDER=tavily` + `TAVILY_API_KEY` (or `searxng` + `SEARXNG_URL`), **or** explicit `INFLOURA_SEARCH_PROVIDER=mock` + `INFLOURA_ALLOW_MOCK_RESEARCH=true` while isolating external research.
   - R2 Staging: `INFLOURA_MEDIA_STORAGE_PROVIDER=r2`, `INFLOURA_R2_BUCKET`, `INFLOURA_R2_ACCOUNT_ID` (or `INFLOURA_R2_ENDPOINT`), `INFLOURA_R2_ACCESS_KEY_ID`, `INFLOURA_R2_SECRET_ACCESS_KEY`, `INFLOURA_R2_REGION=auto`, `INFLOURA_R2_KEY_PREFIX=staging`, `INFLOURA_R2_READINESS_PROBE=true`.
   - Backups: `INFLOURA_BACKUP_SCHEDULER_ENABLED=true` (when testing Stage 3), `INFLOURA_BACKUP_R2_UPLOAD_ENABLED=true`, `INFLOURA_BACKUP_NAMESPACE=staging`, `INFLOURA_BACKUP_RETENTION_COUNT=5`.
   - Safety Invariants Kept Locked: `INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, `INFLOURA_INSTAFLOW_PROVIDER=mock`.

---

## 10. Recommended M18B Execution Sequence

Execute M18B only after separate explicit authorization, in strictly gated micro-phases:

1. **Gate 0 — Pre-M18B Code & Doc Hardening (Local, Zero Cloud Calls):**
   - Fix **B2** (`launcher.ts` checks `videoEditingWorker.stop().drained`, `aiScenePlanningWorker.stop().drained`, `backupScheduler.stop().drained` before closing SQLite; `AiScenePlanningWorker` aborts active tasks on drain timeout and tracks `currentEpoch`; raise recommended/default `WORKER_SHUTDOWN_TIMEOUT_MS` for render workloads).
   - Fix **B3** (add `getSystemBackupArtifact` / `listSystemBackupArtifacts` or scoped restore download on `R2MediaObjectStore`, add an operator backup/restore CLI script, and document restore + M16 env flags in `docs/operations/docker-deployment.md`).
2. **Gate 1 — Live Cloudflare R2 Staging Smoke (Workers Still Disabled):**
   - Start single-node Docker container pointed at dedicated staging R2 bucket with `INFLOURA_R2_READINESS_PROBE=true` and `VIDEO_EDITING_WORKER_ENABLED=false`.
   - Verify `/health/readiness` -> `storage: { status: "HEALTHY", provider: "r2", probeExecuted: true }`.
   - Run targeted R2 staging smoke: `putStreamToStaging` (`if-none-match: *`), `commitStagedObject` (`x-amz-copy-source` + `if-none-match: *`), duplicate collision (`412 -> MediaObjectAlreadyExistsError`), `getStream` HTTP `206` byte-range read, `withLocalScratchCopy`, and `delete` cleanup of test keys.
3. **Gate 2 — Backup Upload & End-to-End Restore Drill (`SIGTERM` + Offline Restore):**
   - Trigger/run `ScheduledBackupService` -> verify local `.sqlite` + `.meta.json` and R2 `_system/db-backups/staging/...` upload + `HEAD` verification.
   - Stop container cleanly, execute offline `verifyAndStageRestore()` + `restoreBackupExplicit()` against `/data/infloura.db`, restart container, verify schema v69, integrity, and restored rows.
4. **Gate 3 — Controlled Worker Staging Activation (Synthetic Media Only):**
   - Set `VIDEO_EDITING_WORKER_ENABLED=true` (keep `AI_SCENE_PLANNING_WORKER_ENABLED=false`, `INSTAGRAM_EXECUTION_ENABLED=false`), enqueue one synthetic project render using staging R2 + FFmpeg `5.1.9`, verify completion, range streaming replay, and graceful `SIGTERM` drain + `SIGKILL` stale-lease recovery.
5. **Gate 4 — Clean Staging Teardown & Audit Sign-off:**
   - Disable staging keys or retain verified configuration cleanly; record exact telemetry before any production decision.

---

## 11. Explicit Authorization Boundaries

- **Currently Authorized (Completed Here):** Strictly read-only repository, R2, worker, durability, and Docker configuration audit + authoring `docs/architecture/m18b-readiness-preflight.md`.
- **Not Authorized Without Separate Explicit Decision:**
  - Any live Cloudflare R2 API calls, bucket creation, or R2 credential generation.
  - Activating `VIDEO_EDITING_WORKER_ENABLED`, `AI_SCENE_PLANNING_WORKER_ENABLED`, or `INFLOURA_BACKUP_SCHEDULER_ENABLED` against staging/production data.
  - Enabling `INSTAGRAM_EXECUTION_ENABLED=true`, live social adapters, or OAuth token exchanges.
  - Modifying application code, `Dockerfile`, `.env.example`, `render.yaml`, or executing deployments.

---

## 12. Supporting Source Files and Tests

| Subsystem | Inspected Source Files | Inspected Test Suites |
|---|---|---|
| **Cloudflare R2 Storage & Scratch** | [r2-object-store.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/storage/r2-object-store.ts), [scratch-workspace.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/storage/scratch-workspace.ts), [cloudflare-r2-storage.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/architecture/cloudflare-r2-storage.md) | [test-video-editing-v1-m11.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/test-video-editing-v1-m11.ts), [test-video-editing-v1-m14.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/test-video-editing-v1-m14.ts), [test-video-editing-v1-m10.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/test-video-editing-v1-m10.ts) |
| **Workers, Leases & Shutdown** | [process-lease.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/execution/process-lease.ts), [video-editing-worker.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/worker/video-editing-worker.ts), [video-editing-render-processor.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/worker/video-editing-render-processor.ts), [ai-scene-planning-worker.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/worker/ai-scene-planning-worker.ts), [video-editing.repository.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/database/src/repositories/video-editing.repository.ts), [video-editing-orchestrator.repository.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/database/src/repositories/video-editing-orchestrator.repository.ts), [video-scene-plan.repository.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/database/src/repositories/video-scene-plan.repository.ts), [launcher.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/launcher.ts), [apps/worker/src/index.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/worker/src/index.ts), [apps/worker/src/config.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/worker/src/config.ts) | [test-video-editing-v1-m2.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/test-video-editing-v1-m2.ts), [test-video-editing-v1-m15.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/test-video-editing-v1-m15.ts), [test-worker-m15.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/worker/src/test-worker-m15.ts) |
| **SQLite WAL, Backup & Restore** | [client.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/database/src/client.ts), [durability.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/database/src/durability.ts), [scheduled-backup-service.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/backup/scheduled-backup-service.ts) | [test-durability-m13.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/database/src/test-durability-m13.ts), [test-video-editing-v1-m16.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/test-video-editing-v1-m16.ts) |
| **Docker, Health & Env Config** | [Dockerfile](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/Dockerfile), [.dockerignore](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/.dockerignore), [docker-deployment.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/operations/docker-deployment.md), [env.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/config/env.ts), [worker-config.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/config/worker-config.ts), [health.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/health.ts), [server.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/server.ts), [media-runtime.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/media-runtime.ts) | [test-video-editing-v1-m16.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/test-video-editing-v1-m16.ts), [filtergraph.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/media-generation/ffmpeg/filtergraph.ts) |
