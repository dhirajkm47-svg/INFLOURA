# INFLOURA: Production Readiness & Operational Safety Guide

## 1. Runtime Architecture & Process Composition

INFLOURA supports both unified production daemon operation (single process/container running API + workers) and decoupled service deployments sharing a unified domain core and persistent SQLite database:

```
+-------------------------------------------------------------------------+
|                    UNIFIED PRODUCTION DAEMON (apps/api)                 |
|  createUnifiedLauncher() / startUnifiedProductionDaemon()                |
+------------------------------------+------------------------------------+
|         API Gateway Server         |       Background Worker Daemon     |
|  - Fastify HTTP (Port 4000)        |  - MarketingCycleWorker (5s tick)  |
|  - Constant-Time ApiKeyAuth        |  - IntervalScheduler (Cron/Fixed)  |
|  - Role-Based Scopes (Admin/Op)    |  - Outbox Execution Worker         |
|  - Health & Readiness Probes       |  - WorkerHeartbeatService          |
|  - Human Approval Gateway          |  - Outbox Dispatch Loop            |
+------------------------------------+------------------------------------+
                                      |
                                      v
+-------------------------------------------------------------------------+
|                  Persistence & Governance Boundary                      |
|  - SQLite 3 with Write-Ahead Logging (WAL) & synchronous=NORMAL         |
|  - Atomic Concurrency Locks (`marketing_cycle_locks`)                   |
|  - Durable Outbox (`instaflow_outbox_events` with lease protection)     |
|  - Cryptographic Human Approval Gating (`approval_requests`)            |
|  - Governed Memory & Validated Learnings (`marketing_learnings`)        |
+-------------------------------------------------------------------------+
```

---

## 2. Startup Commands & Entry Points

### 2.1 Unified Production Daemon (Recommended for Render / Single Container)
```bash
# Start API + Background Workers together with coordinated graceful shutdown
NODE_ENV=production INFLOURA_API_KEY=your-secret-admin-key node apps/api/dist/index.js
```

### 2.2 Decoupled API Service (Explicitly Named API-Only Entry Point)
```bash
# Production Start (API Only - No background workers)
NODE_ENV=production INFLOURA_API_KEY=your-secret-admin-key node -e "import('./apps/api/dist/server.js').then(m => m.startStandaloneApiServer())"

# Development Mode with Hot Reload (Runs Unified Daemon with Hot Reload)
pnpm --filter @infloura/api dev
```

### 2.3 Decoupled Background Worker Daemon
```bash
# Production Start (Worker Only)
node apps/worker/dist/index.js

# Development Mode with Hot Reload
pnpm --filter @infloura/worker dev
```

### 2.4 Monorepo Build & Test Suite
```bash
# Clean Type-Check and Build
npx tsc -b

# Run Full 36-Suite Verification (569 Tests)
npx tsx scripts/run-all-tests.ts
```

---

## 3. Environment Variables & Safety Matrix

| Variable | Type | Default | Description | Safety Invariant |
|---|---|---|---|---|
| `NODE_ENV` | enum | `development` | `development`, `test`, `production` | Rejects dev auth headers; enforces constant-time API key auth when `production` |
| `INFLOURA_API_KEY` | string | `undefined` | Admin API Key (grants `['*']` superuser scope) | Required in `production` for admin operations |
| `INFLOURA_OPERATOR_KEY` | string | `undefined` | Operator API Key (grants cycle/approval/scheduler scopes) | Optional machine-to-machine key |
| `INFLOURA_READONLY_KEY` | string | `undefined` | ReadOnly API Key (grants read scopes) | Optional telemetry/metrics key |
| `PORT` | number | `4000` | API port | Validated integer (1–65535) |
| `HOST` | string | `127.0.0.1` | API host interface | Bind to `0.0.0.0` in containerized environments |
| `INFLOURA_DB_PATH` | string | `./.infloura/infloura.db` | SQLite database file location | Must point to persistent volume in cloud hosts |
| `LOG_LEVEL` | enum | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` | Error logs sanitize all bearer tokens and API keys |
| `WORKER_POLL_INTERVAL_MS`| number | `5000` | Outbox and cycle worker polling loop interval | Min 500ms, Max 60000ms |
| `WORKER_CONCURRENCY_LIMIT`| number | `2` | Max concurrent marketing cycles per worker process | Min 1, Max 20 |
| `WORKER_LEASE_DURATION_MS`| number | `300000` (5m) | Execution lease lock timeout | Expired leases automatically recover |
| `INSTAGRAM_EXECUTION_MODE`| enum | `MOCK` | `MOCK`, `CONTROLLED_INTEGRATION`, `LIVE` | Defaults to `MOCK`. Never publishes live if `MOCK` |
| `INSTAGRAM_EXECUTION_ENABLED`| boolean | `false` | Master execution kill switch | Live execution hard-fails if this is `false` |
| `INFLOURA_INSTAFLOW_PROVIDER`| enum | `mock` | `mock`, `http` | Must be `http` when `INSTAGRAM_EXECUTION_MODE=LIVE` |
| `INFLOURA_INSTAFLOW_BASE_URL`| url | `http://localhost:3000` | InstaFlow REST endpoint URL | Required for `http` provider |
| `INFLOURA_INSTAFLOW_API_KEY`| string | `undefined` | InstaFlow authentication bearer secret | Required in `production` with `http` provider |

---

## 4. SQLite Storage Requirements & Cloud Deployment (Render / Containers)

### 4.1 Local Persistence vs Cloud Ephemeral Disks
> [!WARNING]
> Standard container platforms (including Render web services) use **ephemeral filesystems**. Any database file stored on an ephemeral disk will be wiped upon deploy, restart, or instance migration.

### 4.2 Required Storage Architecture for Render / Production
1. **Persistent Disk Mount:** You must attach a **Render Persistent Disk** (or EBS / persistent volume) mounted at e.g. `/var/data/infloura`.
2. **Path Configuration:** Set `INFLOURA_DB_PATH=/var/data/infloura/infloura.db`.
3. **Write-Ahead Logging (WAL):** SQLite operates with `-wal` and `-shm` sidecar files in the same directory. The mount must allow concurrent POSIX file locking.
4. **Pragmas Enabled by Default:**
   - `journal_mode = WAL`
   - `synchronous = NORMAL`
   - `busy_timeout = 5000` (prevents `SQLITE_BUSY` on concurrent transactions)
   - `foreign_keys = ON`

---

## 5. Health Endpoints & Diagnostics Probes

The API exposes standard unauthenticated liveness probes and authenticated readiness probes:

### 5.1 Public Liveness Probe
- **Endpoints:** `GET /health` and `GET /v1/health`
- **Response:** `200 OK`
```json
{
  "status": "ok",
  "service": "INFLOURA-api",
  "version": "0.1.0",
  "uptimeSeconds": 142,
  "timestamp": "2026-10-09T13:00:00.000Z"
}
```

### 5.2 Deep Readiness Probe
- **Endpoints:** `GET /health/readiness` and `GET /v1/health/readiness`
- **Scopes Required:** `health:read` (or open in dev mode)
- **Response:** `200 OK` (when ready) or `503 Service Unavailable` (when degraded)
```json
{
  "status": "READY",
  "service": "INFLOURA-api",
  "version": "0.1.0",
  "timestamp": "2026-10-09T13:00:00.000Z",
  "checks": {
    "database": {
      "status": "OK",
      "driver": "better-sqlite3",
      "walEnabled": true
    },
    "orchestrator": {
      "status": "OK"
    },
    "instaflow": {
      "status": "HEALTHY",
      "provider": "MockInstaFlowClient"
    }
  }
}
```

---

## 6. Job & Outbox Reliability & Recovery Lifecycle

### 6.1 Lease Lock Mechanism
1. Worker claims a pending job from `instaflow_outbox_events` and writes a lease `{ ownerId: workerId, expiresAt: now + 5min }`.
2. Other workers skip jobs with active unexpired leases.
3. If a worker process crashes, after `expiresAt` elapses, the next available worker safely reclaims the job.

### 6.2 Bounded Retries & Exponential Backoff
- Total retry limit: 5 attempts (configurable via `maxAttempts`).
- Backoff formula: $\min(3600, 5 \times 2^{\text{attempt} - 1})$ seconds.
- Retryable failures schedule `nextAttemptAt` and clear the worker lease.

### 6.3 Dead Letter Queue (DLQ)
- Once attempt count reaches `maxAttempts`, the outbox event transitions permanently to `DEAD_LETTER`.
- Sanitized error details are stored in `error_log` without exposing sensitive tokens.

---

## 7. Backup & Restore Procedures

### 7.1 SQLite Online Backup
To create a consistent, non-blocking backup of the live database in WAL mode:
```bash
sqlite3 ./.infloura/infloura.db ".backup './backups/infloura-backup-$(date +%Y%m%d%H%M%S).db'"
```

### 7.2 Database Restore
1. Stop the API server and worker daemon processes.
2. Replace `infloura.db` with the backup file.
3. Remove any orphaned `infloura.db-wal` and `infloura.db-shm` files.
4. Restart the API server and worker daemon.

---

## 8. Verified Operational Invariants

1. **Zero Secret Leakage:** `sanitizeLogOutput` redacts bearer tokens, api keys, and passwords from all logs and error records.
2. **Kill Switch Enforcement:** Live Instagram publication is blocked unless `INSTAGRAM_EXECUTION_ENABLED=true` is explicitly configured.
3. **Human Approval Enforcement:** `ExecutionGateway` rejects any execution request lacking an authenticated human reviewer (`approvedBy` cannot be empty or start with `agent:`).
4. **Tamper Verification:** Cryptographic hash matching `computeCanonicalApprovalHash` is recomputed before any action is enqueued.
5. **Deterministic Mocking:** Mock execution results are tagged with `mode: 'MOCK'` and never recorded as real external publication.
6. **Constant-Time Production Authentication:** API key validation uses `crypto.timingSafeEqual` with zero fallback to development headers in production.

---

## 9. Web Console Security Model & Production Behavior

### 9.1 Development vs Production Auth Headers
- **Development Mode (`import.meta.env.DEV === true`):** The web client attaches `x-dev-subject: dev-operator` and `x-dev-scopes: *` to enable local dashboard testing against the local API.
- **Production Builds (`npm run build` via Vite):** Vite/Rollup tree-shakes development branches. No static dev authentication headers, operator keys, or secret environment variables are bundled into client assets (`apps/web/dist`).

### 9.2 Production Web Console Operation
- In production, protected REST endpoints reject requests lacking valid server-side API keys (`401 Unauthorized` / `403 Forbidden`).
- The standalone web console in `apps/web/dist` fails closed on protected endpoints unless routed through an authenticated backend proxy or session identity gateway.
- Machine-to-machine integrations must provide `Authorization: Bearer <INFLOURA_API_KEY>` or `x-api-key: <INFLOURA_API_KEY>` directly in HTTP request headers.

