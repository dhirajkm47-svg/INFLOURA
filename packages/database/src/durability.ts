import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

export type WalCheckpointMode = 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE';

export type DatabaseDurabilityPosture =
  | 'PERSISTENT_FILE'
  | 'EPHEMERAL_FILE_OR_LOCAL'
  | 'IN_MEMORY'
  | 'READONLY'
  | 'UNAVAILABLE';

export class DatabaseDurabilityError extends Error {
  constructor(
    public readonly code:
      | 'DB_NOT_OPEN'
      | 'BACKUP_TIMEOUT'
      | 'BACKUP_INCOMPLETE'
      | 'BACKUP_NOT_FOUND'
      | 'BACKUP_EXISTS'
      | 'CHECKSUM_MISMATCH'
      | 'SIZE_MISMATCH'
      | 'INTEGRITY_CHECK_FAILED'
      | 'FOREIGN_KEY_CHECK_FAILED'
      | 'SCHEMA_VERSION_MISMATCH'
      | 'MISSING_REQUIRED_TABLE'
      | 'INVALID_METADATA'
      | 'UNSAFE_RESTORE_TARGET'
      | 'INVALID_PATH'
      | 'RETENTION_FAILED',
    message: string,
    public readonly details?: Record<string, unknown> | undefined
  ) {
    super(message);
    this.name = 'DatabaseDurabilityError';
  }
}

export interface DatabaseDurabilitySnapshot {
  open: boolean;
  memory: boolean;
  readonly: boolean;
  inTransaction: boolean;
  dbPath: string;
  journalMode: string;
  walEnabled: boolean;
  foreignKeysEnabled: boolean;
  synchronousMode: number | null;
  schemaVersion: number;
  tableCount: number;
  durabilityPosture: DatabaseDurabilityPosture;
}

export interface SafeCheckpointResult {
  executed: boolean;
  mode: WalCheckpointMode;
  journalMode: string;
  busy: boolean;
  busyCount: number;
  logFrames: number;
  checkpointedFrames: number;
  truncated: boolean;
  skippedReason?: string | undefined;
}

export interface DatabaseBackupMetadata {
  formatVersion: 1;
  createdAt: string;
  label?: string | undefined;
  backupFileName: string;
  sourceDbName: string;
  journalMode: string;
  schemaVersion: number;
  sizeBytes: number;
  checksumSha256: string;
  totalPages: number;
  remainingPages: number;
  integrityVerified: boolean;
  foreignKeysVerified: boolean;
  tables: string[];
}

export interface CreateBackupResult {
  backupPath: string;
  metadataPath: string;
  metadata: DatabaseBackupMetadata;
  prunedFiles: string[];
}

export interface BackupVerificationResult {
  valid: boolean;
  backupPath: string;
  metadataPath: string;
  metadata: DatabaseBackupMetadata;
  verifiedChecksumSha256: string;
  verifiedSizeBytes: number;
  integrityResult: string;
  foreignKeyViolationsCount: number;
  schemaVersion: number;
  tables: string[];
  stagedTempDbPath?: string | undefined;
}

export interface ExplicitRestoreResult {
  restoredPath: string;
  previousBackupCopyPath?: string | undefined;
  verification: BackupVerificationResult;
}

export interface DatabaseBackupServiceOptions {
  sqlite?: Database.Database | undefined;
  backupDir: string;
  retentionCount?: number | undefined;
  minExpectedSchemaVersion?: number | undefined;
  defaultTimeoutMs?: number | undefined;
  clockFn?: (() => Date) | undefined;
}

export const DEFAULT_REQUIRED_CORE_TABLES: readonly string[] = [
  'raw_signals',
  'trends',
  'marketing_opportunities',
  'content_drafts',
  'approval_requests',
  'instaflow_outbox_events',
  'worker_process_leases',
  'video_projects',
  'video_editing_jobs',
  'media_assets',
];

const BACKUP_FILE_RE = /^infloura-db-\d{8}T\d{6}Z-[a-f0-9]{8}(?:-[a-z0-9_-]{1,32})?\.sqlite$/;
const SAFE_LABEL_RE = /^[a-z0-9_-]{1,32}$/i;

function formatUtcCompactStamp(date: Date): string {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  return iso.slice(0, 19).replace(/[-:]/g, '') + 'Z';
}

function classifyDurabilityPosture(
  sqlite: Database.Database,
  dbPath: string
): DatabaseDurabilityPosture {
  if (!sqlite.open) return 'UNAVAILABLE';
  if (sqlite.memory || dbPath === ':memory:') return 'IN_MEMORY';
  if (sqlite.readonly) return 'READONLY';
  return 'PERSISTENT_FILE';
}

/**
 * Inspects actual SQLite database pragmas, transaction state, schema version, and durability posture.
 * Never assumes WAL mode or hardcodes readiness properties.
 */
export function inspectDatabaseDurability(sqlite: Database.Database): DatabaseDurabilitySnapshot {
  if (!sqlite || !sqlite.open) {
    return {
      open: false,
      memory: false,
      readonly: false,
      inTransaction: false,
      dbPath: '',
      journalMode: 'unknown',
      walEnabled: false,
      foreignKeysEnabled: false,
      synchronousMode: null,
      schemaVersion: 0,
      tableCount: 0,
      durabilityPosture: 'UNAVAILABLE',
    };
  }

  const dbPath = sqlite.name || (sqlite.memory ? ':memory:' : '');
  const rawJournal = sqlite.pragma('journal_mode', { simple: true });
  const journalMode = typeof rawJournal === 'string' ? rawJournal.toLowerCase() : String(rawJournal).toLowerCase();
  const rawFk = Number(sqlite.pragma('foreign_keys', { simple: true }) ?? 0);
  const rawSync = sqlite.pragma('synchronous', { simple: true });
  const rawVersion = Number(sqlite.pragma('user_version', { simple: true }) ?? 0);
  const countRow = sqlite
    .prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .get() as { cnt: number } | undefined;

  return {
    open: sqlite.open,
    memory: sqlite.memory,
    readonly: sqlite.readonly,
    inTransaction: sqlite.inTransaction,
    dbPath,
    journalMode,
    walEnabled: journalMode === 'wal',
    foreignKeysEnabled: rawFk === 1,
    synchronousMode: typeof rawSync === 'number' ? rawSync : Number.isFinite(Number(rawSync)) ? Number(rawSync) : null,
    schemaVersion: Number.isFinite(rawVersion) ? rawVersion : 0,
    tableCount: countRow?.cnt ?? 0,
    durabilityPosture: classifyDurabilityPosture(sqlite, dbPath),
  };
}

/**
 * Safely runs WAL checkpointing only when the connection is open, file-backed, writable,
 * operating in WAL mode, and not inside an active transaction.
 */
export function checkpointDatabaseSafely(
  sqlite: Database.Database,
  options?: { mode?: WalCheckpointMode | undefined }
): SafeCheckpointResult {
  const mode: WalCheckpointMode = options?.mode ?? 'TRUNCATE';

  if (!sqlite || !sqlite.open) {
    return {
      executed: false,
      mode,
      journalMode: 'unknown',
      busy: false,
      busyCount: 0,
      logFrames: 0,
      checkpointedFrames: 0,
      truncated: false,
      skippedReason: 'DB_NOT_OPEN',
    };
  }

  const rawJournal = sqlite.pragma('journal_mode', { simple: true });
  const journalMode = typeof rawJournal === 'string' ? rawJournal.toLowerCase() : String(rawJournal).toLowerCase();

  if (sqlite.memory) {
    return {
      executed: false,
      mode,
      journalMode,
      busy: false,
      busyCount: 0,
      logFrames: 0,
      checkpointedFrames: 0,
      truncated: false,
      skippedReason: 'IN_MEMORY_DATABASE',
    };
  }

  if (sqlite.readonly) {
    return {
      executed: false,
      mode,
      journalMode,
      busy: false,
      busyCount: 0,
      logFrames: 0,
      checkpointedFrames: 0,
      truncated: false,
      skippedReason: 'READONLY_CONNECTION',
    };
  }

  if (sqlite.inTransaction) {
    return {
      executed: false,
      mode,
      journalMode,
      busy: true,
      busyCount: 1,
      logFrames: 0,
      checkpointedFrames: 0,
      truncated: false,
      skippedReason: 'ACTIVE_TRANSACTION',
    };
  }

  if (journalMode !== 'wal') {
    return {
      executed: false,
      mode,
      journalMode,
      busy: false,
      busyCount: 0,
      logFrames: 0,
      checkpointedFrames: 0,
      truncated: false,
      skippedReason: `JOURNAL_MODE_${journalMode.toUpperCase()}`,
    };
  }

  const rows = sqlite.pragma(`wal_checkpoint(${mode})`) as Array<{
    busy?: number;
    log?: number;
    checkpointed?: number;
  }>;
  const first = rows?.[0] ?? {};
  const busyCount = Number(first.busy ?? 0);
  const logFrames = Number(first.log ?? 0);
  const checkpointedFrames = Number(first.checkpointed ?? 0);
  const truncated = mode === 'TRUNCATE' && busyCount === 0 && logFrames <= 0 && checkpointedFrames <= 0
    ? true
    : mode === 'TRUNCATE' && busyCount === 0 && logFrames === checkpointedFrames;

  return {
    executed: true,
    mode,
    journalMode,
    busy: busyCount > 0,
    busyCount,
    logFrames,
    checkpointedFrames,
    truncated,
    ...(busyCount > 0 ? { skippedReason: 'CHECKPOINT_BUSY' } : {}),
  };
}

async function computeFileSha256AndSize(filePath: string): Promise<{ sha256Hex: string; sizeBytes: number }> {
  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;

  await new Promise<void>((resolve, reject) => {
    const rs = fsSync.createReadStream(filePath);
    rs.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += buf.byteLength;
      hash.update(buf);
    });
    rs.on('end', () => resolve());
    rs.on('error', (err) => reject(err));
  });

  return {
    sha256Hex: hash.digest('hex'),
    sizeBytes,
  };
}

function inspectSnapshotIntegrity(
  snapshotPath: string,
  options?: {
    expectedSchemaVersion?: number | undefined;
    minExpectedSchemaVersion?: number | undefined;
    requiredTables?: readonly string[] | undefined;
  }
): {
  integrityResult: string;
  foreignKeyViolationsCount: number;
  schemaVersion: number;
  tables: string[];
} {
  let snapDb: Database.Database | undefined;
  try {
    snapDb = new Database(snapshotPath, { readonly: true, fileMustExist: true });

    let integrityRows: Array<{ integrity_check?: string }>;
    try {
      integrityRows = snapDb.pragma('integrity_check') as Array<{ integrity_check?: string }>;
    } catch (pragmaErr: unknown) {
      throw new DatabaseDurabilityError(
        'INTEGRITY_CHECK_FAILED',
        `SQLite PRAGMA integrity_check failed for "${path.basename(snapshotPath)}": ${
          pragmaErr instanceof Error ? pragmaErr.message : String(pragmaErr)
        }`
      );
    }
    const integrityResult =
      integrityRows.length === 1 && integrityRows[0]?.integrity_check === 'ok'
        ? 'ok'
        : integrityRows.map((r) => r.integrity_check ?? JSON.stringify(r)).join('; ');

    if (integrityResult !== 'ok') {
      throw new DatabaseDurabilityError(
        'INTEGRITY_CHECK_FAILED',
        `SQLite PRAGMA integrity_check failed for "${path.basename(snapshotPath)}": ${integrityResult}`,
        { integrityResult }
      );
    }

    const fkRows = snapDb.pragma('foreign_key_check') as Array<Record<string, unknown>>;
    if (fkRows.length > 0) {
      throw new DatabaseDurabilityError(
        'FOREIGN_KEY_CHECK_FAILED',
        `SQLite PRAGMA foreign_key_check reported ${fkRows.length} violation(s) in "${path.basename(snapshotPath)}".`,
        { violationsCount: fkRows.length }
      );
    }

    const schemaVersion = Number(snapDb.pragma('user_version', { simple: true }) ?? 0);
    if (
      options?.expectedSchemaVersion !== undefined &&
      schemaVersion !== options.expectedSchemaVersion
    ) {
      throw new DatabaseDurabilityError(
        'SCHEMA_VERSION_MISMATCH',
        `Backup schema version mismatch: expected ${options.expectedSchemaVersion}, found ${schemaVersion}.`,
        { expected: options.expectedSchemaVersion, actual: schemaVersion }
      );
    }
    if (
      options?.minExpectedSchemaVersion !== undefined &&
      schemaVersion < options.minExpectedSchemaVersion
    ) {
      throw new DatabaseDurabilityError(
        'SCHEMA_VERSION_MISMATCH',
        `Backup schema version ${schemaVersion} is below minimum expected ${options.minExpectedSchemaVersion}.`,
        { minExpected: options.minExpectedSchemaVersion, actual: schemaVersion }
      );
    }

    const tableRows = snapDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all() as Array<{ name: string }>;
    const tables = tableRows.map((r) => r.name);

    if (options?.requiredTables && options.requiredTables.length > 0) {
      const tableSet = new Set(tables);
      for (const req of options.requiredTables) {
        if (!tableSet.has(req)) {
          throw new DatabaseDurabilityError(
            'MISSING_REQUIRED_TABLE',
            `Restored snapshot is missing required table "${req}".`,
            { missingTable: req }
          );
        }
      }
    }

    return {
      integrityResult,
      foreignKeyViolationsCount: 0,
      schemaVersion,
      tables,
    };
  } finally {
    if (snapDb && snapDb.open) {
      try {
        snapDb.close();
      } catch {
        // ignore close cleanup errors on read-only verify handle
      }
    }
  }
}

/**
 * Provides safe online SQLite snapshot creation via better-sqlite3's backup API,
 * SHA-256 checksum & metadata generation, isolated restore verification, and bounded retention.
 */
export class DatabaseBackupService {
  public readonly backupDir: string;
  public readonly retentionCount: number;
  public readonly minExpectedSchemaVersion: number | undefined;
  public readonly defaultTimeoutMs: number;

  private readonly sqlite?: Database.Database | undefined;
  private readonly clockFn: () => Date;

  constructor(options: DatabaseBackupServiceOptions) {
    if (!options.backupDir || !options.backupDir.trim()) {
      throw new DatabaseDurabilityError('INVALID_PATH', 'backupDir must be a non-empty directory path.');
    }
    this.sqlite = options.sqlite;
    this.backupDir = path.resolve(options.backupDir.trim());
    this.retentionCount = Math.max(1, Math.floor(options.retentionCount ?? 7));
    this.minExpectedSchemaVersion = options.minExpectedSchemaVersion;
    this.defaultTimeoutMs = Math.max(500, Math.floor(options.defaultTimeoutMs ?? 30_000));
    this.clockFn = options.clockFn ?? (() => new Date());
  }

  private assertSafeBackupPath(filePath: string): string {
    const resolved = path.resolve(filePath);
    const dirWithSep = this.backupDir.endsWith(path.sep) ? this.backupDir : `${this.backupDir}${path.sep}`;
    if (!resolved.startsWith(dirWithSep)) {
      throw new DatabaseDurabilityError(
        'INVALID_PATH',
        `Path "${resolved}" escapes configured backupDir "${this.backupDir}".`
      );
    }
    return resolved;
  }

  /**
   * Creates a consistent, verified SQLite snapshot using the SQLite online backup API.
   * Never copies the live DB file directly and never emits partial backups on failure.
   */
  public async createBackup(options?: {
    label?: string | undefined;
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
    applyRetention?: boolean | undefined;
    retentionCount?: number | undefined;
    maxAgeMs?: number | undefined;
  }): Promise<CreateBackupResult> {
    if (!this.sqlite || !this.sqlite.open) {
      throw new DatabaseDurabilityError('DB_NOT_OPEN', 'Cannot create backup: SQLite connection is closed.');
    }
    if (options?.signal?.aborted) {
      throw new DatabaseDurabilityError('BACKUP_TIMEOUT', 'SQLite backup aborted prior to execution.');
    }

    const label = options?.label?.trim();
    if (label && !SAFE_LABEL_RE.test(label)) {
      throw new DatabaseDurabilityError(
        'INVALID_PATH',
        `Backup label "${label}" must match /^[a-z0-9_-]{1,32}$/i.`
      );
    }

    await fs.mkdir(this.backupDir, { recursive: true });

    const now = this.clockFn();
    const stamp = formatUtcCompactStamp(now);
    const nonce = crypto.randomBytes(4).toString('hex');
    const fileName = label
      ? `infloura-db-${stamp}-${nonce}-${label.toLowerCase()}.sqlite`
      : `infloura-db-${stamp}-${nonce}.sqlite`;

    const finalBackupPath = this.assertSafeBackupPath(path.join(this.backupDir, fileName));
    const metadataPath = this.assertSafeBackupPath(`${finalBackupPath}.meta.json`);
    const tmpBackupPath = this.assertSafeBackupPath(`${finalBackupPath}.tmp`);
    const tmpMetaPath = this.assertSafeBackupPath(`${metadataPath}.tmp`);

    if (fsSync.existsSync(finalBackupPath) || fsSync.existsSync(metadataPath)) {
      throw new DatabaseDurabilityError(
        'BACKUP_EXISTS',
        `Refusing to overwrite existing backup "${fileName}".`
      );
    }

    const timeoutMs = Math.max(1, Math.floor(options?.timeoutMs ?? this.defaultTimeoutMs));
    const deadlineMs = Date.now() + timeoutMs;
    const preSnapshot = inspectDatabaseDurability(this.sqlite);

    let backupMetaResult: Database.BackupMetadata;
    try {
      backupMetaResult = await this.sqlite.backup(tmpBackupPath, {
        progress: () => {
          if (options?.signal?.aborted) {
            throw new DatabaseDurabilityError(
              'BACKUP_TIMEOUT',
              'SQLite online backup aborted via signal.'
            );
          }
          if (Date.now() > deadlineMs) {
            throw new DatabaseDurabilityError(
              'BACKUP_TIMEOUT',
              `SQLite online backup timed out after ${timeoutMs}ms.`,
              { timeoutMs }
            );
          }
          return 100;
        },
      });

      if (backupMetaResult.remainingPages !== 0) {
        throw new DatabaseDurabilityError(
          'BACKUP_INCOMPLETE',
          `SQLite backup finished with ${backupMetaResult.remainingPages} remaining pages.`,
          {
            totalPages: backupMetaResult.totalPages,
            remainingPages: backupMetaResult.remainingPages,
          }
        );
      }

      const verified = inspectSnapshotIntegrity(tmpBackupPath, {
        minExpectedSchemaVersion: this.minExpectedSchemaVersion,
      });
      const { sha256Hex, sizeBytes } = await computeFileSha256AndSize(tmpBackupPath);

      const metadata: DatabaseBackupMetadata = {
        formatVersion: 1,
        createdAt: now.toISOString(),
        ...(label ? { label } : {}),
        backupFileName: fileName,
        sourceDbName: preSnapshot.dbPath || ':memory:',
        journalMode: preSnapshot.journalMode,
        schemaVersion: verified.schemaVersion,
        sizeBytes,
        checksumSha256: sha256Hex,
        totalPages: backupMetaResult.totalPages,
        remainingPages: backupMetaResult.remainingPages,
        integrityVerified: verified.integrityResult === 'ok',
        foreignKeysVerified: verified.foreignKeyViolationsCount === 0,
        tables: verified.tables,
      };

      // Write metadata temp first, then rename backup & metadata cleanly without overwriting
      await fs.writeFile(tmpMetaPath, `${JSON.stringify(metadata, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });

      // Exclusive non-overwriting promotion
      await fs.link(tmpBackupPath, finalBackupPath);
      await fs.unlink(tmpBackupPath).catch(() => undefined);
      await fs.link(tmpMetaPath, metadataPath);
      await fs.unlink(tmpMetaPath).catch(() => undefined);

      let prunedFiles: string[] = [];
      if (options?.applyRetention) {
        prunedFiles = await this.pruneOldBackups({
          retentionCount: options.retentionCount ?? this.retentionCount,
          maxAgeMs: options.maxAgeMs,
          protectedPaths: [finalBackupPath],
        });
      }

      return {
        backupPath: finalBackupPath,
        metadataPath,
        metadata,
        prunedFiles,
      };
    } catch (err) {
      await fs.unlink(tmpBackupPath).catch(() => undefined);
      await fs.unlink(tmpMetaPath).catch(() => undefined);
      await fs.unlink(finalBackupPath).catch(() => undefined);
      await fs.unlink(metadataPath).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Lists valid backups in `backupDir` sorted newest-first by metadata `createdAt`.
   */
  public async listBackups(): Promise<Array<{ backupPath: string; metadataPath: string; metadata: DatabaseBackupMetadata }>> {
    if (!fsSync.existsSync(this.backupDir)) {
      return [];
    }
    const entries = await fs.readdir(this.backupDir);
    const results: Array<{ backupPath: string; metadataPath: string; metadata: DatabaseBackupMetadata }> = [];

    for (const entry of entries) {
      if (!BACKUP_FILE_RE.test(entry)) continue;
      const backupPath = path.join(this.backupDir, entry);
      const metadataPath = `${backupPath}.meta.json`;
      if (!fsSync.existsSync(metadataPath)) continue;

      try {
        const raw = await fs.readFile(metadataPath, 'utf8');
        const parsed = JSON.parse(raw) as DatabaseBackupMetadata;
        if (parsed && parsed.formatVersion === 1 && parsed.backupFileName === entry) {
          results.push({ backupPath, metadataPath, metadata: parsed });
        }
      } catch {
        // Skip unreadable/corrupt metadata entries when listing
      }
    }

    results.sort((a, b) => Date.parse(b.metadata.createdAt) - Date.parse(a.metadata.createdAt));
    return results;
  }

  /**
   * Verifies a backup artifact checksum, size, and metadata, then restores it into
   * an isolated temporary database to verify SQLite integrity, foreign keys, schema version,
   * and required tables. Never modifies the active database.
   */
  public async verifyAndStageRestore(options: {
    backupPath: string;
    stageDir?: string | undefined;
    keepStagedCopy?: boolean | undefined;
    expectedSchemaVersion?: number | undefined;
    minExpectedSchemaVersion?: number | undefined;
    requiredTables?: readonly string[] | undefined;
  }): Promise<BackupVerificationResult> {
    const resolvedBackup = path.resolve(options.backupPath);
    const metadataPath = `${resolvedBackup}.meta.json`;

    if (!fsSync.existsSync(resolvedBackup)) {
      throw new DatabaseDurabilityError('BACKUP_NOT_FOUND', `Backup file not found: "${resolvedBackup}".`);
    }
    if (!fsSync.existsSync(metadataPath)) {
      throw new DatabaseDurabilityError('INVALID_METADATA', `Backup metadata sidecar missing: "${metadataPath}".`);
    }

    let metadata: DatabaseBackupMetadata;
    try {
      metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8')) as DatabaseBackupMetadata;
    } catch (err) {
      throw new DatabaseDurabilityError(
        'INVALID_METADATA',
        `Malformed backup metadata JSON at "${metadataPath}": ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (
      !metadata ||
      metadata.formatVersion !== 1 ||
      typeof metadata.checksumSha256 !== 'string' ||
      typeof metadata.sizeBytes !== 'number'
    ) {
      throw new DatabaseDurabilityError('INVALID_METADATA', `Incomplete backup metadata schema at "${metadataPath}".`);
    }

    const { sha256Hex, sizeBytes } = await computeFileSha256AndSize(resolvedBackup);
    if (sizeBytes !== metadata.sizeBytes) {
      throw new DatabaseDurabilityError(
        'SIZE_MISMATCH',
        `Backup size mismatch: metadata expects ${metadata.sizeBytes} bytes, found ${sizeBytes} bytes.`,
        { expected: metadata.sizeBytes, actual: sizeBytes }
      );
    }
    if (sha256Hex !== metadata.checksumSha256) {
      throw new DatabaseDurabilityError(
        'CHECKSUM_MISMATCH',
        `Backup SHA-256 mismatch: expected ${metadata.checksumSha256}, computed ${sha256Hex}.`,
        { expected: metadata.checksumSha256, actual: sha256Hex }
      );
    }

    const baseStageRoot = options.stageDir ? path.resolve(options.stageDir) : os.tmpdir();
    await fs.mkdir(baseStageRoot, { recursive: true });
    const tempStageDir = await fs.mkdtemp(path.join(baseStageRoot, 'infloura-restore-verify-'));
    const stagedDbPath = path.join(tempStageDir, path.basename(resolvedBackup));

    try {
      await fs.copyFile(resolvedBackup, stagedDbPath);
      const inspected = inspectSnapshotIntegrity(stagedDbPath, {
        expectedSchemaVersion: options.expectedSchemaVersion ?? metadata.schemaVersion,
        minExpectedSchemaVersion: options.minExpectedSchemaVersion ?? this.minExpectedSchemaVersion,
        requiredTables: options.requiredTables,
      });

      return {
        valid: true,
        backupPath: resolvedBackup,
        metadataPath,
        metadata,
        verifiedChecksumSha256: sha256Hex,
        verifiedSizeBytes: sizeBytes,
        integrityResult: inspected.integrityResult,
        foreignKeyViolationsCount: inspected.foreignKeyViolationsCount,
        schemaVersion: inspected.schemaVersion,
        tables: inspected.tables,
        ...(options.keepStagedCopy ? { stagedTempDbPath: stagedDbPath } : {}),
      };
    } finally {
      if (!options.keepStagedCopy) {
        await fs.rm(tempStageDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /**
   * Explicit operator-controlled offline restore procedure.
   * Refuses to overwrite an open/active database; verifies snapshot in isolation first,
   * then preserves a safety copy of any existing target DB before placing the verified copy.
   */
  public async restoreBackupExplicit(options: {
    backupPath: string;
    targetDbPath: string;
    confirmTargetStopped: boolean;
    allowOverwriteExisting?: boolean | undefined;
    expectedSchemaVersion?: number | undefined;
    requiredTables?: readonly string[] | undefined;
  }): Promise<ExplicitRestoreResult> {
    if (!options.confirmTargetStopped) {
      throw new DatabaseDurabilityError(
        'UNSAFE_RESTORE_TARGET',
        'Explicit operator confirmation (confirmTargetStopped=true) is required before restoring a SQLite database.'
      );
    }

    const resolvedTarget = path.resolve(options.targetDbPath);
    if (this.sqlite?.open && this.sqlite.name && path.resolve(this.sqlite.name) === resolvedTarget) {
      throw new DatabaseDurabilityError(
        'UNSAFE_RESTORE_TARGET',
        `Refusing to restore over currently open SQLite database "${resolvedTarget}". Close all writers first.`
      );
    }

    if (fsSync.existsSync(resolvedTarget) && !options.allowOverwriteExisting) {
      throw new DatabaseDurabilityError(
        'UNSAFE_RESTORE_TARGET',
        `Target database "${resolvedTarget}" already exists and allowOverwriteExisting is false.`
      );
    }

    // Step 1: Isolate, checksum, and verify snapshot completely before touching target
    const verification = await this.verifyAndStageRestore({
      backupPath: options.backupPath,
      expectedSchemaVersion: options.expectedSchemaVersion,
      requiredTables: options.requiredTables,
    });

    await fs.mkdir(path.dirname(resolvedTarget), { recursive: true });
    let previousBackupCopyPath: string | undefined;

    if (fsSync.existsSync(resolvedTarget)) {
      const preStamp = formatUtcCompactStamp(this.clockFn());
      previousBackupCopyPath = `${resolvedTarget}.pre-restore-${preStamp}.bak`;
      await fs.rename(resolvedTarget, previousBackupCopyPath);
      await fs.unlink(`${resolvedTarget}-wal`).catch(() => undefined);
      await fs.unlink(`${resolvedTarget}-shm`).catch(() => undefined);
    }

    const stagingTarget = `${resolvedTarget}.restore-tmp-${crypto.randomBytes(4).toString('hex')}`;
    try {
      await fs.copyFile(verification.backupPath, stagingTarget);
      await fs.rename(stagingTarget, resolvedTarget);
      return {
        restoredPath: resolvedTarget,
        ...(previousBackupCopyPath ? { previousBackupCopyPath } : {}),
        verification,
      };
    } catch (err) {
      await fs.unlink(stagingTarget).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Prunes old verified backup pairs strictly inside `backupDir`, always retaining at least `retentionCount >= 1`
   * most recent backups and never deleting protected paths.
   */
  public async pruneOldBackups(options?: {
    retentionCount?: number | undefined;
    maxAgeMs?: number | undefined;
    protectedPaths?: readonly string[] | undefined;
  }): Promise<string[]> {
    const keepCount = Math.max(1, Math.floor(options?.retentionCount ?? this.retentionCount));
    const maxAgeMs = options?.maxAgeMs;
    const protectedSet = new Set((options?.protectedPaths ?? []).map((p) => path.resolve(p)));

    const all = await this.listBackups();
    if (all.length <= keepCount) {
      return [];
    }

    const nowMs = this.clockFn().getTime();
    const deleted: string[] = [];

    for (let i = 0; i < all.length; i++) {
      const item = all[i]!;
      if (i < keepCount) continue; // Always keep newest N verified backups

      if (protectedSet.has(path.resolve(item.backupPath))) continue;

      if (maxAgeMs !== undefined) {
        const createdMs = Date.parse(item.metadata.createdAt);
        if (Number.isFinite(createdMs) && nowMs - createdMs <= maxAgeMs) {
          continue;
        }
      }

      this.assertSafeBackupPath(item.backupPath);
      this.assertSafeBackupPath(item.metadataPath);
      await fs.unlink(item.backupPath);
      await fs.unlink(item.metadataPath).catch(() => undefined);
      deleted.push(item.backupPath);
    }

    return deleted;
  }
}

export interface TargetDatabaseLeaseSafetyResult {
  safe: boolean;
  targetDbPath: string;
  targetExists: boolean;
  reasonCode?: 'TARGET_DB_OPEN' | 'ACTIVE_LEASE_HELD' | 'LEASE_INSPECTION_FAILED' | undefined;
  detail?: string | undefined;
  activeLeases: Array<{
    role: string;
    ownerInstanceId: string;
    processId: number;
    hostname: string;
    leaseExpiresAt: string;
  }>;
}

/**
 * Inspects a target SQLite database path read-only (without creating or modifying the database)
 * to detect open in-process writer connections or active unexpired `worker_process_leases` rows.
 */
export function inspectTargetDatabaseLeaseSafety(options: {
  targetDbPath: string;
  activeSqlite?: Database.Database | undefined;
  nowIso?: string | undefined;
}): TargetDatabaseLeaseSafetyResult {
  const resolvedTarget = path.resolve(options.targetDbPath);

  if (
    options.activeSqlite?.open &&
    options.activeSqlite.name &&
    path.resolve(options.activeSqlite.name) === resolvedTarget
  ) {
    return {
      safe: false,
      targetDbPath: resolvedTarget,
      targetExists: true,
      reasonCode: 'TARGET_DB_OPEN',
      detail: `Target SQLite database "${path.basename(resolvedTarget)}" is currently open in this process.`,
      activeLeases: [],
    };
  }

  if (!fsSync.existsSync(resolvedTarget)) {
    return {
      safe: true,
      targetDbPath: resolvedTarget,
      targetExists: false,
      activeLeases: [],
    };
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  let roDb: Database.Database | undefined;
  try {
    roDb = new Database(resolvedTarget, { readonly: true, fileMustExist: true });
    const hasLeaseTable = roDb
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'worker_process_leases'")
      .get();

    if (!hasLeaseTable) {
      return {
        safe: true,
        targetDbPath: resolvedTarget,
        targetExists: true,
        activeLeases: [],
      };
    }

    const rows = roDb
      .prepare(
        `SELECT role, owner_instance_id, process_id, hostname, lease_expires_at
         FROM worker_process_leases`
      )
      .all() as Array<{
      role: string;
      owner_instance_id: string;
      process_id: number;
      hostname: string;
      lease_expires_at: string;
    }>;

    const nowMs = Date.parse(nowIso);
    const activeLeases = rows
      .filter((r) => {
        const expMs = Date.parse(r.lease_expires_at);
        return Number.isFinite(expMs) && expMs > nowMs;
      })
      .map((r) => ({
        role: r.role,
        ownerInstanceId: r.owner_instance_id,
        processId: r.process_id,
        hostname: r.hostname,
        leaseExpiresAt: r.lease_expires_at,
      }));

    if (activeLeases.length > 0) {
      const first = activeLeases[0]!;
      return {
        safe: false,
        targetDbPath: resolvedTarget,
        targetExists: true,
        reasonCode: 'ACTIVE_LEASE_HELD',
        detail: `Active unexpired worker lease held on "${path.basename(resolvedTarget)}" (role=${first.role}, owner=${first.ownerInstanceId}, pid=${first.processId}, expiresAt=${first.leaseExpiresAt}). Stop the active service before staging restore.`,
        activeLeases,
      };
    }

    return {
      safe: true,
      targetDbPath: resolvedTarget,
      targetExists: true,
      activeLeases: [],
    };
  } catch (err: unknown) {
    return {
      safe: false,
      targetDbPath: resolvedTarget,
      targetExists: true,
      reasonCode: 'LEASE_INSPECTION_FAILED',
      detail: `Unable to inspect lease state on "${path.basename(resolvedTarget)}" read-only: ${
        err instanceof Error ? err.message : String(err)
      }`,
      activeLeases: [],
    };
  } finally {
    if (roDb && roDb.open) {
      try {
        roDb.close();
      } catch {
        // ignore cleanup error
      }
    }
  }
}
