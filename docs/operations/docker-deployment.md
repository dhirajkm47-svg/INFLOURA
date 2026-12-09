# Infloura Option A Docker Deployment & Durability Guide

This document describes how to run the Infloura unified single-node container (`Dockerfile`) under the **Option A architecture** (`Persistent Single-Node Docker + SQLite WAL + Cloudflare R2`), preserving `₹0` recurring cost assumptions and all safety defaults.

## 1. Cost & Hosting Distinction (₹0 Boundary)

- **Local / Self-Hosted Persistent Storage (`₹0`):** Running Docker on a host you already operate with a local SSD/POSIX bind mount or named Docker volume provides real WAL compatibility (`better-sqlite3`), FFmpeg/FFprobe compute, and bounded scratch space at zero recurring cloud fee.
- **Free-Tier Hosted Services:**
  - **Render Free Web Service:** Container local disk is **ephemeral** (wiped on spin-down/redeploy); persistent disks are unavailable on free plans. Do **not** assume Render Free preserves `/data/infloura.db`.
  - **Cloudflare R2 Free Tier:** Includes free-tier allowances (up to 10 GB-month Standard storage, 1M Class A ops/month, 10M Class B ops/month, \$0 egress). Always enforce workspace caps (`RENDER_FREE_STAGING_VALIDATION_LIMITS` or storage quotas) to avoid paid overage charges.
- **Paid Production Infrastructure:** Always-on cloud compute with paid SSD volumes or managed PostgreSQL incurs recurring charges and is excluded from the `₹0` baseline.

## 2. Required Persistent Volumes

Container filesystems **are ephemeral when recreated**. Always mount persistent host storage at `/data`:

- `/data/infloura.db` (`INFLOURA_DB_PATH`): Active SQLite database + `-wal` / `-shm` files (must reside on a **local POSIX filesystem**, never NFS/SMB).
- `/data/media` (`INFLOURA_MANAGED_MEDIA_DIR`): Local asset storage when `INFLOURA_MEDIA_STORAGE_PROVIDER=local`.
- `/data/scratch` (`INFLOURA_R2_SCRATCH_DIR`): Bounded temporary scratch directory for `withLocalScratchCopy` and spooling.
- `/data/backups` (`INFLOURA_DB_BACKUP_DIR`): Verified SQLite `.backup()` snapshots and `.meta.json` manifests (before optional R2 sync).

## 3. Single-Writer Topology Enforcement

- Run strictly **one writer container instance** against `/data/infloura.db` (`DatabaseProcessLeaseManager`).
- Do **not** run separate API + standalone Worker containers concurrently on uncoordinated local scratch unless configured cleanly on single-host POSIX filesystem with distinct roles.
- All active workers (`VIDEO_EDITING_WORKER_ENABLED`, `AI_SCENE_PLANNING_WORKER_ENABLED`, `WORKER_MEDIA_MAINTENANCE_ENABLED`, `INFLOURA_BACKUP_SCHEDULER_ENABLED`) and social execution (`INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`) remain **disabled by default** and must only be enabled via explicit operator environment configuration.

## 4. Resource Bounds & Signal Handling

- Image uses `tini` (`/usr/bin/tini`) + `STOPSIGNAL SIGTERM` so `launcher.ts` executes bounded drain + `checkpointDatabaseSafely(..., { mode: 'TRUNCATE' })` cleanly before closing SQLite.
- Memory & media caps default to `INFLOURA_MEDIA_LIMITS_PROFILE=render_free` (max video 25 MiB, `ffmpegThreads=1`, concurrency 1) to stay safely inside tight container memory budgets.

---

## 5. Production Environment Variable Checklist (`NODE_ENV=production`)

> [!CAUTION]
> **Never commit `.env` files or real credentials to Git, `Dockerfile` `ENV`/`ARG` instructions, or CI logs.** Pass all secrets at runtime via your container orchestrator's secret store or `--env-file` excluded by `.gitignore` and `.dockerignore`. Every example value below is a synthetic placeholder.

The container image sets `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=4000`, `/data/*` paths, local storage defaults (`INFLOURA_MEDIA_STORAGE_PROVIDER=local`), and all active workers/publishing disabled (`VIDEO_EDITING_WORKER_ENABLED=false`, `AI_SCENE_PLANNING_WORKER_ENABLED=false`, `WORKER_MEDIA_MAINTENANCE_ENABLED=false`, `INFLOURA_BACKUP_SCHEDULER_ENABLED=false`, `INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, `INFLOURA_INSTAFLOW_PROVIDER=mock`).

When running the image directly (`NODE_ENV=production`), configure the following runtime variables according to their source-enforced rules:

### 5.1 Environment-Variable Reference

| Variable | Requirement in `NODE_ENV=production` | Default (if unset) | Purpose & Expected Format |
|---|---|---|---|
| `INFLOURA_MEDIA_TICKET_SECRET` | **Required at startup** | None (`NODE_ENV=production` fails closed; dev/test generates ephemeral in-memory secret) | HMAC-SHA256 signing secret for stateless media-streaming tickets (`x-media-ticket` / `?ticket=`). Must have `trim().length >= 32`. |
| `INFLOURA_API_KEY` | **Operationally required** (for authenticated API & detailed readiness) | None (startup succeeds, but `DevAuthenticator` is disabled in production so protected routes reject with `401`) | Primary admin API key (`scopes: ['*']`) accepted via `x-api-key` or `Authorization: Bearer <token>`. Falls back to `INFLOURA_ADMIN_API_KEY`; scoped keys `INFLOURA_OPERATOR_KEY` and `INFLOURA_READONLY_KEY` are also supported. |
| `CORS_ALLOWED_ORIGINS` | **Conditional** (required if browser clients access from another origin) | Unset (`[]` in `production`; requests without an `Origin` header remain permitted) | Comma-separated exact origins using `http:` or `https:` (`parsed.origin === origin`). Wildcard `*`, trailing slashes `/`, paths, and query strings fail startup validation. |
| `INFLOURA_SEARCH_PROVIDER` | **Conditional / gatekeeper** | `'mock'` | Selects the web research backend: `'tavily'`, `'searxng'`, or `'mock'`. Defaults to `'mock'`, which fails startup in `production` unless paired with `INFLOURA_ALLOW_MOCK_RESEARCH=true`. |
| `TAVILY_API_KEY` | **Conditional** (required when `INFLOURA_SEARCH_PROVIDER=tavily`) | None (fails startup if empty/missing when `tavily` selected) | Non-empty API key for `TavilyWebResearchProvider` (pair with optional `TAVILY_API_URL`, default `https://api.tavily.com/search`). |
| `SEARXNG_URL` | **Conditional** (required when `INFLOURA_SEARCH_PROVIDER=searxng`) | None (fails startup if empty or invalid URL when `searxng` selected) | Valid HTTP/HTTPS base URL for a `SearXNG` instance (`new URL(...)` validated). |
| `INFLOURA_ALLOW_MOCK_RESEARCH` | **Local / Offline Opt-In Only** (never for live production research) | `false` (`StrictBooleanEnvSchema`) | Strictly accepts `'true'` or `'false'` (case-insensitive after trimming; rejects `'1'`, `'0'`, `'yes'`, `'no'`). Required as `'true'` only when intentionally running the `production` container offline/without a real search provider (`INFLOURA_SEARCH_PROVIDER=mock`). |

> [!IMPORTANT]
> In `NODE_ENV=production`, startup fails closed (`createWebResearchProvider()` and `createApplicationContext()`) unless you either configure a real search provider (`INFLOURA_SEARCH_PROVIDER=tavily` + `TAVILY_API_KEY`, or `INFLOURA_SEARCH_PROVIDER=searxng` + `SEARXNG_URL`) **or** explicitly opt into offline simulation with `INFLOURA_ALLOW_MOCK_RESEARCH=true`. Mock research returns deterministic synthetic data only and must **not** be treated as production-ready external web research.

### 5.2 Secret Generation Guidance

Generate unique high-entropy secrets locally or in your secret manager (minimum 32 characters enforced for `INFLOURA_MEDIA_TICKET_SECRET`):

```sh
# Generate a 64-character hex secret for INFLOURA_MEDIA_TICKET_SECRET
openssl rand -hex 32

# Alternative using Node.js (matches runtime Node 22)
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Use distinct generated values for `INFLOURA_MEDIA_TICKET_SECRET`, `INFLOURA_API_KEY` (admin), `INFLOURA_OPERATOR_KEY`, and `INFLOURA_READONLY_KEY`. Never reuse secrets across environments or paste terminal outputs into committed files.

### 5.3 CORS Origin Examples

Allowed (`parsed.origin === origin`, comma-separated):

```text
CORS_ALLOWED_ORIGINS=https://studio.example.com,https://admin.example.com
# Single-node local browser test:
CORS_ALLOWED_ORIGINS=http://127.0.0.1:4000
```

Rejected at startup by `EnvConfigSchema`:

```text
CORS_ALLOWED_ORIGINS=*                              # Wildcard rejected with credentials enabled
CORS_ALLOWED_ORIGINS=https://studio.example.com/    # Trailing slash rejected
CORS_ALLOWED_ORIGINS=https://studio.example.com/ui  # Path segment rejected
```

If the Web Console is served only from the same origin or accessed by non-browser `curl`/API clients without an `Origin` header, `CORS_ALLOWED_ORIGINS` may be omitted.

### 5.4 Production vs. Local/Mock Container Configuration

- **Real Production Single-Node Setup (`NODE_ENV=production`):**
  - Mount persistent local POSIX storage at `/data`.
  - Set `INFLOURA_MEDIA_TICKET_SECRET` (>= 32 chars) and `INFLOURA_API_KEY` (plus `INFLOURA_READONLY_KEY` / `INFLOURA_OPERATOR_KEY` as needed).
  - Configure a real research provider:
    - Tavily: `INFLOURA_SEARCH_PROVIDER=tavily` and `TAVILY_API_KEY=<your-tavily-api-key>`
    - Or SearXNG: `INFLOURA_SEARCH_PROVIDER=searxng` and `SEARXNG_URL=https://search.example.com`
  - Set `CORS_ALLOWED_ORIGINS` if cross-origin browser access is needed.
  - Keep `INFLOURA_ALLOW_MOCK_RESEARCH` unset/`false`.
- **Offline Container Validation / Local Rehearsal (`NODE_ENV=production`, zero external APIs):**
  - Same persistent `/data` mount, `INFLOURA_MEDIA_TICKET_SECRET` (>= 32 chars), and API keys, **plus** explicit `INFLOURA_SEARCH_PROVIDER=mock` and `INFLOURA_ALLOW_MOCK_RESEARCH=true` (accepts mock trend/research data solely for offline verification).
  - Keep `INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, and worker flags `false` unless explicitly authorized.

### 5.5 Pre-Start Deployment Checklist

1. Confirm a local POSIX host path or named Docker volume is mounted to `/data` (do not run without persistent mount if data must survive container recreation).
2. Set `INFLOURA_MEDIA_TICKET_SECRET` to a freshly generated secret with `>= 32` characters.
3. Set `INFLOURA_API_KEY` (and `INFLOURA_READONLY_KEY` / `INFLOURA_OPERATOR_KEY` if separating roles); confirm `DevAuthenticator` is inactive (`NODE_ENV=production`).
4. Choose web research mode:
   - Production: `INFLOURA_SEARCH_PROVIDER=tavily` + `TAVILY_API_KEY`, or `INFLOURA_SEARCH_PROVIDER=searxng` + `SEARXNG_URL`.
   - Offline validation only: `INFLOURA_SEARCH_PROVIDER=mock` + `INFLOURA_ALLOW_MOCK_RESEARCH=true`.
5. Set `CORS_ALLOWED_ORIGINS` (exact origin list, no `*` or trailing `/`) if serving cross-origin browser clients.
6. Verify side-effect safety flags remain `false` / `MOCK` until intentionally enabled.

### 5.6 Health & Readiness Verification Commands

After starting the container (replace `http://127.0.0.1:4000` with your mapped host/port and `<your-api-key>` with your configured `INFLOURA_API_KEY` or `INFLOURA_READONLY_KEY`):

```sh
# 1. Public liveness probe (expects 200 {"status":"ok",...})
curl -fsS http://127.0.0.1:4000/health

# 2. Public redacted readiness summary (expects 200 {"status":"READY",...})
curl -fsS http://127.0.0.1:4000/health/readiness

# 3. Authenticated detailed readiness (checks WAL, schemaVersion, FFmpeg/FFprobe, worker/lease state)
curl -fsS -H "x-api-key: <your-api-key>" http://127.0.0.1:4000/health/readiness
```

Look for `"status": "READY"`, `checks.database.journalMode: "wal"`, `checks.database.durabilityPosture: "PERSISTENT_FILE"`, and `"HEALTHY"` for `ffmpeg` and `ffprobe`. Passing an invalid `x-api-key` returns `401 Unauthorized` (fail-closed).

---

## 6. Operator Backup Discovery & Recovery Runbook

For non-destructive operator discovery (`_system/db-backups/`), retrieval, isolated verification (`integrity_check` + `foreign_key_check`), explicit restore staging, and offline cutover procedures, see [backup-recovery-runbook.md](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/docs/operations/backup-recovery-runbook.md) and the CLI entrypoint [db-recovery.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/cli/db-recovery.ts) (`pnpm run db:recovery -- --help`, or `node apps/api/dist/cli/db-recovery.js --help` inside the built container).
