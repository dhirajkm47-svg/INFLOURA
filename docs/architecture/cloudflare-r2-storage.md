# Cloudflare R2 Media Storage Configuration (M11)

## Overview

Infloura's media storage layer defaults strictly to `LocalFilesystemMediaObjectStore`.
Cloudflare R2 (`R2MediaObjectStore`) is an **optional, explicitly enabled** storage backend implementing `IReconcilableMediaObjectStore` (including `IStreamingMediaObjectStore` and M10 `withLocalScratchCopy`).

No external SDK dependency is required; `R2MediaObjectStore` signs requests using native Node.js `node:crypto` AWS Signature Version 4 (`AWS4-HMAC-SHA256`, `region = auto`, `service = s3`) and streams objects via Node `fetch` + Web/Node stream pipelines.

## Environment Variables (`apps/api/src/config/env.ts`)

| Variable | Required for `local` | Required for `r2` | Default | Notes |
| --- | --- | --- | --- | --- |
| `INFLOURA_MEDIA_STORAGE_PROVIDER` | No | **Yes (`r2`)** | `local` | Must explicitly be set to `r2` to activate R2. |
| `INFLOURA_R2_BUCKET` | No | **Yes** | — | DNS-compliant bucket name (3–63 lowercase alphanumeric, `.` or `-`). |
| `INFLOURA_R2_ACCOUNT_ID` | No | Yes (unless `INFLOURA_R2_ENDPOINT` set) | — | Derives `https://<accountId>.r2.cloudflarestorage.com`. |
| `INFLOURA_R2_ENDPOINT` | No | Optional override | Derived from Account ID | Must be `https:`, no embedded URL credentials, no loopback/private SSRF hosts. |
| `INFLOURA_R2_ACCESS_KEY_ID` | No | **Yes** | — | Keep out of logs, code, and client responses. |
| `INFLOURA_R2_SECRET_ACCESS_KEY` | No | **Yes** | — | Keep out of logs, code, and client responses. |
| `INFLOURA_R2_REGION` | No | No | `auto` | Standard Cloudflare R2 S3 signing region. |
| `INFLOURA_R2_KEY_PREFIX` | No | No | `""` | Safe slash-delimited prefix (no traversal `..` or `\\`) prepended transparently inside the bucket. |
| `INFLOURA_R2_SCRATCH_DIR` | No | No | `<managedMediaDir>/.tmp/r2_scratch` | Bounded local scratch root used by `withLocalScratchCopy` and unknown-length stream spooling. |

## Security & Least-Privilege Recommendations

1. **Bucket-Scoped API Tokens:** Create a Cloudflare R2 API token restricted strictly to the single dedicated media bucket with **Object Read & Write** permissions only (never Account Admin tokens).
2. **Fail-Closed Validation:** Startup (`loadConfig` and `createMediaObjectStoreFromConfig`) immediately throws if `INFLOURA_MEDIA_STORAGE_PROVIDER=r2` lacks bucket, endpoint/account ID, or credentials—it never silently falls back to local disk.
3. **Workspace Key Scoping:** Every key must follow `workspaces/{workspaceId}/...` or `.tmp/{workspaceId}/...` (rejecting traversal, backslashes, NUL bytes, drive letters, and percent-encoded segments). Cross-workspace staging promotion is blocked.
4. **Concurrency & Cross-Process Caveats:**
   - `LocalScratchWorkspace` uses an **in-process** semaphore and reservation counter; separate OS processes or containers do not share scratch reservations unless isolated per container/disk.
   - `withLocalScratchCopy` waits a bounded grace period on timeout/abort and avoids deleting scratch files while an uncooperative callback is still executing.
   - SQLite (`INFLOURA_DB_PATH`) durability remains governed separately by host disk persistence (R2 stores media objects only, not the SQLite database).
