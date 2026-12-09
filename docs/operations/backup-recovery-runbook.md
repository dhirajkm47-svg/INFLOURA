# Infloura Operator SQLite Backup Recovery Runbook (M18B-R2)

This runbook defines the operator-controlled procedure for discovering, retrieving, verifying, and staging SQLite database backups in Infloura (`Option A: Persistent Single-Node Docker + SQLite WAL + Cloudflare R2`).

> [!CAUTION]
> Recovery tooling is strictly **non-destructive and manual**. No CLI command automatically replaces, truncates, or restarts the active SQLite database (`/data/infloura.db` or `INFLOURA_DB_PATH`).

---

## 1. Recovery Workflow Overview (5 Distinct Stages)

1. **Discovery (`list`)** — Lists eligible local backups in `INFLOURA_DB_BACKUP_DIR` and/or remote `_system/db-backups/{namespace}/` backup pairs in R2 (requiring both `.sqlite` and `.sqlite.meta.json`).
2. **Retrieval (`retrieve`)** — Downloads an explicitly selected `_system/db-backups/{namespace}/{file}.sqlite` and its `.meta.json` sidecar via `R2MediaObjectStore.getSystemBackupArtifact()` into a non-overwriting local directory and verifies download size + SHA-256.
3. **Isolated Verification (`verify`)** — Re-verifies file size, SHA-256, schema version (`>= 69` by default), required core tables, SQLite `PRAGMA integrity_check === 'ok'`, and `PRAGMA foreign_key_check` (`0` violations) on an isolated read-only temporary copy.
4. **Explicit Restore Staging (`stage`)** — Requires `--confirm-restore-intent`, runs full isolated verification first, checks `worker_process_leases` and open writer handles on `--target-db` (failing closed on active leases), and stages verified files plus `restore-stage-manifest.json` without overwriting existing staging slots or modifying the target DB.
5. **Actual Cutover / Offline Restore (Manual Approval + Explicit API/Cutover)** — Performed **only** after stopping the running Infloura container/service, confirming zero active leases/processes, executing explicit offline cutover (`DatabaseBackupService.restoreBackupExplicit({ confirmTargetStopped: true, allowOverwriteExisting: true, ... })` or manual atomic replacement while preserving a `.pre-restore-*.bak` copy and clearing stale `-wal`/`-shm`), and validating `/health/readiness`.

---

## 2. Prerequisites & Access Boundaries

- **Operator-only R2 access:** Remote discovery (`listSystemBackupArtifacts`) and retrieval (`getSystemBackupArtifact`) operate **only** on an unpinned `R2MediaObjectStore`. Tenant-pinned stores (`forWorkspace()`) and tenant object methods (`get`, `listByPrefix`) strictly block `_system/*` keys.
- **Strict prefix boundary:** Only keys matching `_system/db-backups/{namespace}/{filename}.sqlite` and `_system/db-backups/{namespace}/{filename}.sqlite.meta.json` are accepted (`namespace` matches `/^[a-z0-9_-]{1,64}$/`).
- **Environment variables:**
  - Local-only commands (`list --source local`, `verify`, `stage`): `INFLOURA_DB_BACKUP_DIR` (default `./.infloura/backups`), `INFLOURA_DB_PATH` (default `--target-db` if provided).
  - R2 commands (`list --source r2|both`, `retrieve`): `INFLOURA_R2_BUCKET`, `INFLOURA_R2_ACCESS_KEY_ID`, `INFLOURA_R2_SECRET_ACCESS_KEY`, and `INFLOURA_R2_ACCOUNT_ID` or `INFLOURA_R2_ENDPOINT` (optional: `INFLOURA_R2_REGION`, `INFLOURA_R2_KEY_PREFIX`, `INFLOURA_BACKUP_NAMESPACE`).
- **Invocation interfaces:**
  - Development / workspace host: `pnpm run db:recovery -- <subcommand> [flags]` (or `node ./node_modules/tsx/dist/cli.mjs apps/api/src/cli/db-recovery.ts <subcommand> [flags]`)
  - Built runtime / Docker container (`/app`): `node apps/api/dist/cli/db-recovery.js <subcommand> [flags]`

---

## 3. Command Reference & Expected Output

### Step 1 — Discover Eligible Backups (`list`)

List local backups and remote R2 system backups in a namespace:

```sh
pnpm run db:recovery -- list --source both --namespace staging --backup-dir /data/backups
```

List only R2 system backups across all namespaces under `_system/db-backups/`:

```sh
pnpm run db:recovery -- list --source r2
```

Add `--include-ineligible` to inspect remote `.sqlite` objects missing a `.meta.json` sidecar (ineligible objects remain clearly flagged `eligible: false`).

Expected output (`stdout`, exit code `0`):

```json
{
  "ok": true,
  "command": "list",
  "source": "both",
  "local": [
    {
      "source": "local",
      "eligible": true,
      "fileName": "infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite",
      "backupPath": "/data/backups/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite",
      "schemaVersion": 69,
      "integrityVerified": true,
      "foreignKeysVerified": true
    }
  ],
  "r2": [
    {
      "source": "r2",
      "eligible": true,
      "ineligibleReasons": [],
      "namespace": "staging",
      "fileName": "infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite",
      "objectKey": "_system/db-backups/staging/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite",
      "metadataKey": "_system/db-backups/staging/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite.meta.json",
      "sizeBytes": 1019904
    }
  ]
}
```

---

### Step 2 — Retrieve a Selected Remote Backup (`retrieve`)

Requires explicit selection of a `.sqlite` key under `_system/db-backups/`. Never overwrites an existing file in `--download-dir`:

```sh
pnpm run db:recovery -- retrieve \
  --key _system/db-backups/staging/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite \
  --download-dir /data/backups/retrieved
```

Expected output (`stdout`, exit code `0`):

```json
{
  "ok": true,
  "command": "retrieve",
  "result": {
    "backupKey": "_system/db-backups/staging/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite",
    "metadataKey": "_system/db-backups/staging/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite.meta.json",
    "backupPath": "/data/backups/retrieved/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite",
    "metadataPath": "/data/backups/retrieved/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite.meta.json",
    "sizeBytes": 1019904,
    "verifiedDownloadSha256": "..."
  }
}
```

---

### Step 3 — Verify a Local Backup (`verify`)

Runs checksum, size, schema version (`>= 69`), required core tables, `PRAGMA integrity_check`, and `PRAGMA foreign_key_check` in an isolated temporary directory without modifying the active database or creating permanent staging artifacts:

```sh
pnpm run db:recovery -- verify \
  --backup /data/backups/retrieved/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite
```

Expected output (`stdout`, exit code `0`): `{ "ok": true, "command": "verify", "result": { "valid": true, "integrityResult": "ok", "foreignKeyViolationsCount": 0, "schemaVersion": 69, ... } }`.

---

### Step 4 — Stage a Verified Backup for Explicit Restore (`stage`)

Requires explicit `--confirm-restore-intent`, explicit `--backup`, and explicit `--stage-dir`. Re-runs full isolated verification, verifies `--target-db` (or `INFLOURA_DB_PATH`) has **no** active unexpired row in `worker_process_leases`, and writes the verified DB, metadata sidecar, and `restore-stage-manifest.json` into `<stage-dir>/<stage-id>/`:

> [!IMPORTANT]
> **Manual Approval Gate 1:** Stop the running Infloura container/service cleanly (`SIGTERM`) before staging if `--target-db` points to the live database so the active `EXECUTION_WORKER` lease releases cleanly. If a lease is still active, `stage` fails closed with `LEASE_CONFLICT`.

```sh
pnpm run db:recovery -- stage \
  --backup /data/backups/retrieved/infloura-db-20261206T070000Z-a1b2c3d4-scheduled.sqlite \
  --stage-dir /data/backups/staged \
  --stage-id incident-20261206-01 \
  --target-db /data/infloura.db \
  --confirm-restore-intent
```

Expected output (`stdout`, exit code `0`): includes `stagedDbPath`, `manifestPath`, `manifest.readyForExplicitRestore: true`, and `leaseCheck: { checked: true, safe: true }`. Repeat runs targeting an occupied `--stage-id` fail closed with `ARTIFACT_EXISTS` so prior staged files are never silently overwritten.

---

### Step 5 — Manual Approval & Offline Cutover (Outside CLI)

> [!CAUTION]
> **Manual Approval Gate 2 (Production Impact):** Confirm the Infloura API/worker container is completely stopped, inspect `/data/backups/staged/<stage-id>/restore-stage-manifest.json` (`verifiedChecksumSha256`, `schemaVersion`, `integrityResult === "ok"`, `foreignKeyViolationsCount === 0`), and verify the target timestamp/incident scope before replacing `/data/infloura.db`.

1. Stop the container cleanly (for example `docker stop <container>`). Confirm zero running writers on `/data/infloura.db`.
2. Preserve a manual safety copy of the existing DB files (`cp -a /data/infloura.db /data/infloura.db.manual-bak-$(date -u +%Y%m%dT%H%M%SZ)`), or call `DatabaseBackupService.restoreBackupExplicit({ backupPath: manifest.stagedDbPath, targetDbPath: '/data/infloura.db', confirmTargetStopped: true, allowOverwriteExisting: true })` in an offline maintenance shell.
3. Remove stale WAL/SHM files belonging to the replaced database (`/data/infloura.db-wal`, `/data/infloura.db-shm`) only alongside atomic replacement of `/data/infloura.db`.
4. Copy the verified `manifest.stagedDbPath` into `/data/infloura.db` (non-root `node` ownership preserved), restart the container, and verify `/health` and authenticated `/health/readiness` (`database.journalMode === "wal"`, `database.schemaVersion`, `workers`/`processLease` state).

---

## 4. Failure Handling & Error Codes

Errors are returned as sanitized JSON on `stderr` (never logging secrets, access keys, or signed URL query strings):

| Error Code | Exit | Meaning & Safe Operator Action |
|---|---|---|
| `INVALID_SELECTION` | `1` / `2` | Missing or malformed key, namespace, or CLI flag. Use an exact `_system/db-backups/{ns}/{file}.sqlite` key. |
| `RESTORE_INTENT_REQUIRED` | `1` | `stage` called without `--confirm-restore-intent`. Re-run explicitly after verifying intent. |
| `BACKUP_NOT_FOUND` | `1` | Backup `.sqlite` or `.meta.json` missing locally or in R2 (`404`). Confirm key with `list`. |
| `ARTIFACT_EXISTS` | `1` | Target download file or staging slot already exists. Use a new `--download-dir` or `--stage-id`. |
| `VERIFICATION_FAILED` | `1` | Checksum, size, JSON metadata, `integrity_check`, `foreign_key_check`, schema version, or required tables failed. **Do not restore**; select an earlier snapshot. |
| `LEASE_CONFLICT` | `1` | Active writer handle or unexpired `worker_process_leases` row detected on `--target-db`, or target WAL state unreadable read-only. Stop the running service cleanly before retrying `stage`. |
| `PATH_UNSAFE` | `1` | Traversal (`..`), backslash, or directory-boundary escape rejected. |
| `STORAGE_ERROR` | `1` | R2 credentials missing, tenant-pinned store rejected, SigV4 clock skew, or transient R2 HTTP error. |

---

## 5. Explicitly Not Supported in M18B-R2

- **No live/online active-database replacement:** There is no CLI subcommand or HTTP endpoint that swaps or overwrites `/data/infloura.db` while Infloura is running.
- **No automatic restore on startup:** Infloura startup never downloads or auto-applies backups from R2.
- **No cross-tenant backup access:** Tenant-pinned R2 stores and `/v1/media` endpoints cannot list or read `_system/db-backups/*`.
- **No point-in-time WAL replay (PITR):** Recovery restores full verified `.sqlite` snapshots only; changes committed after the snapshot timestamp are not replayed.
- **No unverified / sidecar-less SQLite staging:** Staging requires a valid `.meta.json` sidecar matching byte size and SHA-256 unless explicitly created alongside the snapshot.
