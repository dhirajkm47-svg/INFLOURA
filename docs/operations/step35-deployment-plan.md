# STEP 35 — Deployment Plan & Operational Runbook

**Service:** INFLOURA (Autonomous AI Marketing Operating System)  
**Target Environment:** Render Cloud Platform (Render Free Web Service Tier)  
**Initial Deployment Mode:** Safe Mock Execution (`INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, `INFLOURA_INSTAFLOW_PROVIDER=mock`)  
**Architecture Model:** Single Unified Production Daemon (Topology A: Node.js API + Background Workers + In-Memory Mutex, Ephemeral Non-Durable Storage, ₹0 Hosting Cost)

---

## 1. Pre-Deployment Architecture Design

### Service Topology on Render

```
                                  [ HTTPS Traffic ]
                                          │
                                          ▼
                      ┌────────────────────────────────────────┐
                      │ Render Web Service: `infloura-staging` │
                      │ Plan: Free (₹0 Compute, Ephemeral Disk)│
                      │ Environment: Node 20+ (ESM)            │
                      │ Start Command: `node dist/index.js`    │
                      │ Port: 4000 (Exposed via Render Router) │
                      │                                        │
                      │  ┌──────────────────────────────────┐  │
                      │  │ Fastify REST API (/v1/*)         │  │
                      │  │ Health Probes (/health/*)        │  │
                      │  │ Static Web Console (/ui/*)       │  │
                      │  └──────────────────┬───────────────┘  │
                      │                     │                  │
                      │  ┌──────────────────┴───────────────┐  │
                      │  │ Shared Concurrency & Locking     │  │
                      │  │ (Limiter + DraftMediaMutex)      │  │
                      │  └──────────────────┬───────────────┘  │
                      │                     │                  │
                      │  ┌──────────────────┴───────────────┐  │
                      │  │ Background Workers & Scheduler   │  │
                      │  │ (Heartbeat, Cycle, Outbox, Media)│  │
                      │  └──────────────────┬───────────────┘  │
                      │                     │                  │
                      │                     ▼                  │
                      │      [ better-sqlite3 Connection ]     │
                      └─────────────────────┬──────────────────┘
                                            ▼
                           ┌─────────────────────────────────┐
                           │ Local Ephemeral Container Disk  │
                           │ SQLite DB: ./.infloura/infloura.db
                           │ Media Dir: ./.infloura/assets/reels
                           │ Durability: Non-durable / Demo  │
                           └─────────────────────────────────┘
```

---

## 2. Configuration & Secrets Specification

### Render Environment Variables Checklist

Set the following environment variables in the Render Dashboard under **Environment**:

| Variable | Recommended Production / Staging Value | Purpose |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | Enables production security guards and suppresses dev bypasses. |
| `PORT` | `4000` (or leave empty if assigned by Render) | Listening port for Fastify server. |
| `HOST` | `0.0.0.0` | Binds server to all interfaces inside the Render container. |
| `INFLOURA_DB_PATH` | `./.infloura/infloura.db` | Points SQLite to the local container data directory (ephemeral/demo). |
| `INFLOURA_MANAGED_MEDIA_DIR` | `./.infloura/assets/reels` | Canonical directory for managed reel MP4 files. |
| `INFLOURA_MEDIA_TICKET_SECRET` | `<GENERATE_32+_CHAR_SECRET>` | Cryptographic secret for signing ephemeral streaming tickets (Render Blueprint: `generateValue: true`). |
| `LOG_LEVEL` | `info` | Standard production logging level. |
| `WORKER_POLL_INTERVAL_MS`| `5000` | Outbox polling frequency (5 seconds). |
| `WORKER_LEASE_DURATION_MS`| `300000` | 5-minute worker execution lease timeout. |
| `INSTAGRAM_EXECUTION_MODE`| `MOCK` | **MANDATORY SAFETY:** Enforces mock adapter execution. |
| `INSTAGRAM_EXECUTION_ENABLED`| `false` | **MANDATORY SAFETY:** Keeps live publishing kill switch active. |
| `INFLOURA_INSTAFLOW_PROVIDER`| `mock` | **MANDATORY SAFETY:** Uses offline Mock InstaFlow provider. |
| `INFLOURA_API_KEY` | `<GENERATE_SECURE_RANDOM_SECRET>` | Secret API token for operator and UI authentication. |
| `INFLOURA_CORS_ALLOWED_ORIGINS` | `https://infloura-staging.onrender.com` | Comma-separated list of strictly validated HTTPS origins permitted for cross-origin browser requests (required in production). |

> [!NOTE]
> `INFLOURA_CORS_ALLOWED_ORIGINS` strictly requires WHATWG origin identity (`protocol://hostname[:port]`). Trailing slashes (e.g. `/`), subpaths (`/ui`), query parameters, hash fragments, user credentials, wildcards (`*`), and insecure HTTP protocols are rejected fail-closed during production server startup. In development, omitting this variable falls back to the 4 local loopback origins (`localhost:5173`, `127.0.0.1:5173`, `localhost:4000`, `127.0.0.1:4000`). If a misconfiguration occurs on Render, update the value in Render Dashboard -> Environment to trigger a healthy restart.

> [!CAUTION]
> Never set `INSTAGRAM_EXECUTION_ENABLED=true` or `INSTAGRAM_EXECUTION_MODE=LIVE` during initial deployment. Live execution is strictly forbidden until the live milestone is reached and approved.

---

## 3. Step-by-Step Deployment Checklist

### Phase A: Local Pre-Flight Verification (Done)
- [x] Run full TypeScript type-check and web bundle: `pnpm build` (`tsc -b && pnpm --filter @infloura/web exec vite build`).
- [x] Run full offline test suite: `npx tsx scripts/run-all-tests.ts` (**1,019/1,019 tests passing across 66 suites**).
- [x] Verify zero credential leakage and zero hardcoded production URLs.

### Phase B: Render Service Provisioning
1. **Create Web Service:**
   - Name: `infloura-staging`
   - Plan: `Free`
   - Runtime: `Node` (or Docker)
   - Repository: Connect INFLOURA git repository.
   - Branch: `main` (or release branch).
2. **Configure Build & Start Commands:**
   - Build Command: `pnpm install --frozen-lockfile && pnpm build`
   - Start Command: `node apps/api/dist/index.js`
3. **Storage Configuration:**
   - Ephemeral container storage (No persistent disk attached on Free tier).
4. **Configure Health Check Path:**
   - Health Check Path: `/health/readiness`

---

## 4. Post-Deployment Verification Runbook

Once the service reports healthy in the Render dashboard:

### 1. Verify Process Liveness
```bash
curl -i https://<RENDER_SERVICE_URL>/health
```
**Expected Response:** `200 OK`
```json
{
  "status": "ok",
  "service": "infloura-api",
  "version": "0.1.0",
  "uptimeSeconds": 12,
  "timestamp": "..."
}
```

### 2. Verify Deep Dependency Readiness
```bash
curl -i https://<RENDER_SERVICE_URL>/health/readiness \
  -H "Authorization: Bearer <INFLOURA_API_KEY>"
```
**Expected Response:** `200 OK`
```json
{
  "status": "READY",
  "service": "infloura-api",
  "checks": {
    "database": { "status": "OK", "driver": "better-sqlite3", "walEnabled": true },
    "orchestrator": { "status": "OK" },
    "instaflow": { "status": "HEALTHY", "provider": "mock-instaflow-client-v1" }
  }
}
```

### 3. Verify Production Web Console Serving
Verify that the Fastify process serves the React console and correctly enforces routing/security headers:
```bash
# 1. Root redirect
curl -i https://<RENDER_SERVICE_URL>/
# Expected: 302 Found, Location: /ui/

# 2. Web console root HTML
curl -i https://<RENDER_SERVICE_URL>/ui/
# Expected: 200 OK, Content-Type: text/html; charset=utf-8, Cache-Control: no-cache, no-store, must-revalidate

# 3. SPA deep-linking
curl -i https://<RENDER_SERVICE_URL>/ui/runs
# Expected: 200 OK, Content-Type: text/html; charset=utf-8 (serves index.html fallback)

# 4. Static asset serving
curl -i https://<RENDER_SERVICE_URL>/ui/assets/<chunk-name>.js
# Expected: 200 OK, Content-Type: application/javascript; charset=utf-8, Cache-Control: public, max-age=31536000, immutable
```

### 4. Verify Mock Execution Safety
Trigger a test marketing cycle through the API or UI.
- Verify that generated content drafts pause in `PENDING_APPROVAL` status.
- Once approved by an operator, verify the outbox processes the item.
- Verify the outbox record logs `externalReferenceId` prefixed with `ig_media_mock_` and `mode: "MOCK"`.

---

## 5. Backup, Restore, and Ephemeral Storage Guidance

> [!WARNING]
> On the Render Free tier, storage is ephemeral and non-durable. Container resets, image re-deploys, or container rebuilds re-provision a clean filesystem. For persistent multi-month production deployments, an external managed database (e.g. Turso / LibSQL) or persistent storage is required (Step 68B).

### Backup Procedure
To create a consistent, live backup of the SQLite database while the application is running:
1. In the terminal / web shell:
   ```bash
   node -e "
     const Database = require('better-sqlite3');
     const db = new Database('./.infloura/infloura.db');
     db.prepare('VACUUM INTO ?').run('./.infloura/infloura-backup-' + Date.now() + '.db');
     console.log('Backup created successfully.');
   "
   ```
2. Mirror the snapshot to off-site cloud storage.

### Restoration Procedure
In the event of data recovery or manual restoration:
1. Stop the web service.
2. Replace `./.infloura/infloura.db` with the verified backup file.
3. Only while the service is completely STOPPED, remove any orphaned `-wal` or `-shm` temporary files from the previous run (`rm -f ./.infloura/infloura.db-wal ./.infloura/infloura.db-shm`).
4. NEVER delete WAL files while the application process is running (doing so corrupts the database B-tree).
5. Restart the web service and verify `/health/readiness` returns `200 READY`.

---

## 6. Rollback Procedure

If a deployment introduces regressions or unexpected errors:
1. **Immediate Rollback:** In the Render dashboard under **Deploys**, select the previous successful build and click **Rollback to this deploy**.
2. **Schema Compatibility:** Because SQLite migrations are strictly backward-compatible and additive, rolling back to the previous application binary will not corrupt the database schema.

---

## 7. Future Live Integration Prerequisites

Before transitioning from Mock mode to live Instagram execution:
1. **InstaFlow REST API Online:** InstaFlow must be deployed and returning `200 HEALTHY` at its production endpoint.
2. **Secret Provisioning:** `INFLOURA_INSTAFLOW_API_KEY` must be configured in Render Environment secrets.
3. **Server-Side Idempotency Verified:** InstaFlow must support deduplication of `X-Idempotency-Key` headers across retries.
4. **Explicit Human Review Approval:** An authorized human operator must review and confirm live publishing readiness.
