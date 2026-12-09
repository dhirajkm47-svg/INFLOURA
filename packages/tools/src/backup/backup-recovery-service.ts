import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_REQUIRED_CORE_TABLES,
  DatabaseBackupService,
  DatabaseDurabilityError,
  inspectTargetDatabaseLeaseSafety,
  type BackupVerificationResult,
  type DatabaseBackupMetadata,
  type SqliteDatabase,
  type TargetDatabaseLeaseSafetyResult,
} from '@infloura/database';
import { SecretSanitizer } from '@infloura/shared';
import {
  R2MediaObjectStore,
  validateSystemBackupKey,
  validateSystemBackupPrefix,
  type ListedSystemBackupArtifact,
} from '../media-generation/storage/r2-object-store.js';
import {
  MediaObjectAlreadyExistsError,
  MediaStorageError,
  MediaStorageSecurityError,
} from '../media-generation/storage/streaming-object-store.interface.js';

export type BackupRecoveryErrorCode =
  | 'INVALID_SELECTION'
  | 'RESTORE_INTENT_REQUIRED'
  | 'BACKUP_NOT_FOUND'
  | 'ARTIFACT_EXISTS'
  | 'VERIFICATION_FAILED'
  | 'LEASE_CONFLICT'
  | 'PATH_UNSAFE'
  | 'STORAGE_ERROR';

export class BackupRecoveryError extends Error {
  constructor(
    public readonly code: BackupRecoveryErrorCode,
    message: string,
    public readonly details?: Record<string, unknown> | undefined
  ) {
    super(sanitizeRecoveryDiagnostic(message));
    this.name = 'BackupRecoveryError';
  }
}

export interface DiscoveredLocalBackup {
  source: 'local';
  eligible: boolean;
  fileName: string;
  backupPath: string;
  metadataPath: string;
  createdAt: string;
  schemaVersion: number;
  sizeBytes: number;
  checksumSha256: string;
  integrityVerified: boolean;
  foreignKeysVerified: boolean;
  label?: string | undefined;
}

export interface DiscoveredR2Backup {
  source: 'r2';
  eligible: boolean;
  ineligibleReasons: string[];
  namespace: string;
  fileName: string;
  objectKey: string;
  metadataKey?: string | undefined;
  sizeBytes: number;
  lastModifiedAt: string;
}

export interface DiscoverBackupsResult {
  local: DiscoveredLocalBackup[];
  r2: DiscoveredR2Backup[];
}

export interface RetrieveBackupResult {
  backupKey: string;
  metadataKey: string;
  namespace: string;
  fileName: string;
  backupPath: string;
  metadataPath: string;
  sizeBytes: number;
  verifiedDownloadSha256: string;
  metadata: DatabaseBackupMetadata;
}

export interface RestoreStageManifest {
  formatVersion: 1;
  stagedAt: string;
  readyForExplicitRestore: true;
  stageId: string;
  sourceBackupPath: string;
  sourceBackupFileName: string;
  stagedDbPath: string;
  stagedMetadataPath: string;
  verifiedChecksumSha256: string;
  verifiedSizeBytes: number;
  schemaVersion: number;
  integrityResult: string;
  foreignKeyViolationsCount: number;
  targetDbPath?: string | undefined;
  leaseCheck: {
    checked: boolean;
    safe: boolean;
    targetExists?: boolean | undefined;
  };
  nextStepNote: string;
}

export interface StageBackupResult {
  stageId: string;
  stageSlotDir: string;
  stagedDbPath: string;
  stagedMetadataPath: string;
  manifestPath: string;
  manifest: RestoreStageManifest;
  verification: BackupVerificationResult;
}

export interface BackupRecoveryServiceOptions {
  backupDir?: string | undefined;
  r2Store?: R2MediaObjectStore | undefined;
  minExpectedSchemaVersion?: number | undefined;
  requiredTables?: readonly string[] | undefined;
  clockFn?: (() => Date) | undefined;
}

const SAFE_STAGE_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

/**
 * Redacts credentials, query strings (e.g., pre-signed URLs), and secret patterns
 * while keeping operator diagnostics actionable.
 */
export function sanitizeRecoveryDiagnostic(raw: unknown): string {
  const text = raw instanceof Error ? raw.message : String(raw ?? '');
  const strippedUrls = text.replace(/(https?:\/\/[^\s?#]+)\?[^\s#]+/gi, '$1?[QUERY_REDACTED]');
  const strippedSig = strippedUrls
    .replace(/Credential=[^,\s]+/gi, 'Credential=[REDACTED]')
    .replace(/Signature=[a-f0-9]+/gi, 'Signature=[REDACTED]')
    .replace(/X-Amz-[A-Za-z0-9-]+=[^&\s]+/gi, 'X-Amz-[REDACTED]');
  return SecretSanitizer.sanitizeString(strippedSig);
}

function assertContainedPath(rootDir: string, candidatePath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  if (!resolvedCandidate.startsWith(prefix)) {
    throw new BackupRecoveryError(
      'PATH_UNSAFE',
      `Resolved path "${path.basename(resolvedCandidate)}" escapes allowed directory boundary.`
    );
  }
  return resolvedCandidate;
}

async function copyFileNonOverwriting(srcPath: string, destPath: string): Promise<void> {
  const destDir = path.dirname(destPath);
  await fs.mkdir(destDir, { recursive: true });
  const tmpPath = path.join(destDir, `.${path.basename(destPath)}.copy-${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    await fs.copyFile(srcPath, tmpPath);
    try {
      await fs.link(tmpPath, destPath);
    } catch (linkErr: any) {
      if (linkErr?.code === 'EEXIST') {
        throw new BackupRecoveryError(
          'ARTIFACT_EXISTS',
          `Refusing to overwrite existing recovery artifact "${path.basename(destPath)}".`
        );
      }
      throw linkErr;
    }
    await fs.unlink(tmpPath).catch(() => undefined);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

function computeFileSha256AndSizeSync(filePath: string): { sha256Hex: string; sizeBytes: number } {
  const buf = fsSync.readFileSync(filePath);
  return {
    sha256Hex: crypto.createHash('sha256').update(buf).digest('hex'),
    sizeBytes: buf.byteLength,
  };
}

/**
 * Operator-controlled non-destructive backup discovery, R2 retrieval, isolated verification,
 * lease conflict validation, and explicit restore staging service.
 */
export class BackupRecoveryService {
  private readonly backupDir?: string | undefined;
  private readonly r2Store?: R2MediaObjectStore | undefined;
  private readonly minExpectedSchemaVersion: number;
  private readonly requiredTables: readonly string[];
  private readonly clockFn: () => Date;

  constructor(options: BackupRecoveryServiceOptions = {}) {
    this.backupDir = options.backupDir?.trim() ? path.resolve(options.backupDir.trim()) : undefined;
    if (options.r2Store?.pinnedWorkspaceId) {
      throw new BackupRecoveryError(
        'STORAGE_ERROR',
        `Tenant-pinned R2 store ("${options.r2Store.pinnedWorkspaceId}") cannot be used for system backup recovery.`
      );
    }
    this.r2Store = options.r2Store;
    this.minExpectedSchemaVersion = options.minExpectedSchemaVersion ?? 69;
    this.requiredTables = options.requiredTables ?? DEFAULT_REQUIRED_CORE_TABLES;
    this.clockFn = options.clockFn ?? (() => new Date());
  }

  /**
   * Lists eligible local and/or remote `_system/db-backups/` database backup pairs.
   * Never mutates the active database or local backup files.
   */
  public async discoverBackups(options?: {
    source?: 'local' | 'r2' | 'both' | undefined;
    namespace?: string | undefined;
    prefix?: string | undefined;
    includeIneligible?: boolean | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<DiscoverBackupsResult> {
    const source = options?.source ?? (this.r2Store ? 'both' : 'local');
    const local: DiscoveredLocalBackup[] = [];
    const r2: DiscoveredR2Backup[] = [];

    if (source === 'local' || source === 'both') {
      if (!this.backupDir) {
        if (source === 'local') {
          throw new BackupRecoveryError(
            'INVALID_SELECTION',
            'backupDir must be configured to list local database backups.'
          );
        }
      } else {
        const dbBackups = new DatabaseBackupService({
          backupDir: this.backupDir,
          minExpectedSchemaVersion: this.minExpectedSchemaVersion,
          clockFn: this.clockFn,
        });
        const items = await dbBackups.listBackups();
        for (const item of items) {
          local.push({
            source: 'local',
            eligible: item.metadata.integrityVerified && item.metadata.foreignKeysVerified,
            fileName: item.metadata.backupFileName,
            backupPath: item.backupPath,
            metadataPath: item.metadataPath,
            createdAt: item.metadata.createdAt,
            schemaVersion: item.metadata.schemaVersion,
            sizeBytes: item.metadata.sizeBytes,
            checksumSha256: item.metadata.checksumSha256,
            integrityVerified: item.metadata.integrityVerified,
            foreignKeysVerified: item.metadata.foreignKeysVerified,
            ...(item.metadata.label ? { label: item.metadata.label } : {}),
          });
        }
      }
    }

    if (source === 'r2' || source === 'both') {
      if (!this.r2Store) {
        if (source === 'r2') {
          throw new BackupRecoveryError(
            'STORAGE_ERROR',
            'R2 storage is not configured. Provide R2 credentials/endpoint to discover R2 system backups.'
          );
        }
      } else {
        try {
          validateSystemBackupPrefix(
            { namespace: options?.namespace, prefix: options?.prefix },
            this.r2Store.pinnedWorkspaceId
          );
          const rawArtifacts = await this.r2Store.listSystemBackupArtifacts({
            namespace: options?.namespace,
            prefix: options?.prefix,
            signal: options?.signal,
          });
          const grouped = this.pairRemoteBackupArtifacts(rawArtifacts);
          for (const entry of grouped) {
            if (entry.eligible || options?.includeIneligible) {
              r2.push(entry);
            }
          }
        } catch (err: unknown) {
          throw this.wrapStorageError('Failed discovering system backups in R2', err);
        }
      }
    }

    return { local, r2 };
  }

  private pairRemoteBackupArtifacts(artifacts: ListedSystemBackupArtifact[]): DiscoveredR2Backup[] {
    const dbItems: ListedSystemBackupArtifact[] = [];
    const metaKeys = new Set<string>();

    for (const art of artifacts) {
      if (art.kind === 'database') {
        dbItems.push(art);
      } else if (art.kind === 'metadata') {
        metaKeys.add(art.objectKey);
      }
    }

    const paired: DiscoveredR2Backup[] = dbItems.map((dbObj) => {
      const expectedMetaKey = `${dbObj.objectKey}.meta.json`;
      const hasMeta = metaKeys.has(expectedMetaKey);
      const ineligibleReasons: string[] = [];
      if (!hasMeta) {
        ineligibleReasons.push('MISSING_METADATA_SIDECAR');
      }
      if (dbObj.sizeBytes <= 0) {
        ineligibleReasons.push('EMPTY_DATABASE_OBJECT');
      }
      return {
        source: 'r2',
        eligible: ineligibleReasons.length === 0,
        ineligibleReasons,
        namespace: dbObj.namespace,
        fileName: dbObj.fileName,
        objectKey: dbObj.objectKey,
        ...(hasMeta ? { metadataKey: expectedMetaKey } : {}),
        sizeBytes: dbObj.sizeBytes,
        lastModifiedAt: new Date(dbObj.mtimeMs).toISOString(),
      };
    });

    paired.sort((a, b) => Date.parse(b.lastModifiedAt) - Date.parse(a.lastModifiedAt));
    return paired;
  }

  /**
   * Explicitly retrieves a selected `.sqlite` backup and its `.meta.json` sidecar from R2
   * under `_system/db-backups/{namespace}/{fileName}` into `downloadDir` without overwriting.
   */
  public async retrieveSystemBackup(options: {
    backupKey: string;
    downloadDir: string;
    maxBytes?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<RetrieveBackupResult> {
    if (!this.r2Store) {
      throw new BackupRecoveryError(
        'STORAGE_ERROR',
        'R2 storage is not configured. Cannot retrieve remote system backup.'
      );
    }
    if (!options.backupKey || !options.backupKey.trim()) {
      throw new BackupRecoveryError('INVALID_SELECTION', 'Explicit R2 backupKey is required.');
    }
    if (!options.downloadDir || !options.downloadDir.trim()) {
      throw new BackupRecoveryError('PATH_UNSAFE', 'Explicit downloadDir is required for backup retrieval.');
    }

    let validated: ReturnType<typeof validateSystemBackupKey>;
    try {
      validated = validateSystemBackupKey(options.backupKey, this.r2Store.pinnedWorkspaceId);
    } catch (err) {
      throw this.wrapStorageError('Invalid R2 system backup selection', err, 'INVALID_SELECTION');
    }

    if (validated.kind !== 'database') {
      throw new BackupRecoveryError(
        'INVALID_SELECTION',
        `Selected key "${validated.objectKey}" is a metadata sidecar; specify the ".sqlite" backup object key.`
      );
    }

    const downloadRoot = path.resolve(options.downloadDir.trim());
    const destBackupPath = assertContainedPath(downloadRoot, path.join(downloadRoot, validated.fileName));
    const destMetaPath = assertContainedPath(downloadRoot, path.join(downloadRoot, `${validated.fileName}.meta.json`));
    const metaKey = `${validated.objectKey}.meta.json`;

    if (fsSync.existsSync(destBackupPath) || fsSync.existsSync(destMetaPath)) {
      throw new BackupRecoveryError(
        'ARTIFACT_EXISTS',
        `Refusing to overwrite existing local backup artifact for "${validated.fileName}" in download directory.`
      );
    }

    let metaCreated = false;
    let dbCreated = false;

    try {
      const metaDownload = await this.r2Store.getSystemBackupArtifact({
        backupKey: metaKey,
        destFilePath: destMetaPath,
        signal: options.signal,
      });
      if (!metaDownload) {
        throw new BackupRecoveryError(
          'BACKUP_NOT_FOUND',
          `Metadata sidecar "${metaKey}" was not found in R2.`
        );
      }
      metaCreated = true;

      let metadata: DatabaseBackupMetadata;
      try {
        metadata = JSON.parse(await fs.readFile(destMetaPath, 'utf8')) as DatabaseBackupMetadata;
      } catch (parseErr) {
        throw new BackupRecoveryError(
          'VERIFICATION_FAILED',
          `Downloaded metadata sidecar "${validated.fileName}.meta.json" is malformed JSON: ${sanitizeRecoveryDiagnostic(parseErr)}`
        );
      }

      if (
        !metadata ||
        metadata.formatVersion !== 1 ||
        metadata.backupFileName !== validated.fileName ||
        typeof metadata.checksumSha256 !== 'string' ||
        typeof metadata.sizeBytes !== 'number' ||
        metadata.sizeBytes <= 0
      ) {
        throw new BackupRecoveryError(
          'VERIFICATION_FAILED',
          `Downloaded metadata sidecar "${validated.fileName}.meta.json" failed schema/filename validation.`
        );
      }

      const dbDownload = await this.r2Store.getSystemBackupArtifact({
        backupKey: validated.objectKey,
        destFilePath: destBackupPath,
        expectedSizeBytes: metadata.sizeBytes,
        maxBytes: options.maxBytes,
        signal: options.signal,
      });
      if (!dbDownload) {
        throw new BackupRecoveryError(
          'BACKUP_NOT_FOUND',
          `System database backup "${validated.objectKey}" was not found in R2.`
        );
      }
      dbCreated = true;

      if (dbDownload.sha256Hex !== metadata.checksumSha256) {
        throw new BackupRecoveryError(
          'VERIFICATION_FAILED',
          `Downloaded backup checksum mismatch for "${validated.fileName}": expected ${metadata.checksumSha256}, computed ${dbDownload.sha256Hex}.`
        );
      }

      return {
        backupKey: validated.objectKey,
        metadataKey: metaKey,
        namespace: validated.namespace,
        fileName: validated.fileName,
        backupPath: destBackupPath,
        metadataPath: destMetaPath,
        sizeBytes: dbDownload.sizeBytes,
        verifiedDownloadSha256: dbDownload.sha256Hex,
        metadata,
      };
    } catch (err: unknown) {
      if (dbCreated) {
        await fs.unlink(destBackupPath).catch(() => undefined);
      }
      if (metaCreated) {
        await fs.unlink(destMetaPath).catch(() => undefined);
      }
      if (err instanceof BackupRecoveryError) {
        throw err;
      }
      throw this.wrapStorageError(`Failed retrieving system backup "${validated.objectKey}"`, err);
    }
  }

  /**
   * Verifies a local `.sqlite` + `.meta.json` backup pair in an isolated temporary directory
   * (checksum, byte size, `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, schema version,
   * and required core tables). Never touches any active database and leaves no persistent staged copy.
   */
  public async verifyLocalBackup(options: {
    backupPath: string;
    expectedSchemaVersion?: number | undefined;
    minExpectedSchemaVersion?: number | undefined;
    requiredTables?: readonly string[] | undefined;
    verifyTempParentDir?: string | undefined;
  }): Promise<BackupVerificationResult> {
    if (!options.backupPath || !options.backupPath.trim()) {
      throw new BackupRecoveryError('INVALID_SELECTION', 'Explicit local backupPath is required for verification.');
    }

    const resolvedBackup = path.resolve(options.backupPath.trim());
    const service = new DatabaseBackupService({
      backupDir: path.dirname(resolvedBackup),
      minExpectedSchemaVersion: options.minExpectedSchemaVersion ?? this.minExpectedSchemaVersion,
      clockFn: this.clockFn,
    });

    try {
      const result = await service.verifyAndStageRestore({
        backupPath: resolvedBackup,
        stageDir: options.verifyTempParentDir,
        keepStagedCopy: false,
        expectedSchemaVersion: options.expectedSchemaVersion,
        minExpectedSchemaVersion: options.minExpectedSchemaVersion ?? this.minExpectedSchemaVersion,
        requiredTables: options.requiredTables ?? this.requiredTables,
      });

      const quickStats = computeFileSha256AndSizeSync(resolvedBackup);
      if (quickStats.sizeBytes <= 0 || !result.valid || result.integrityResult !== 'ok' || result.foreignKeyViolationsCount !== 0) {
        throw new BackupRecoveryError(
          'VERIFICATION_FAILED',
          `Backup "${path.basename(resolvedBackup)}" failed verification preconditions.`
        );
      }
      return result;
    } catch (err: unknown) {
      if (err instanceof BackupRecoveryError) {
        throw err;
      }
      if (err instanceof DatabaseDurabilityError) {
        const mappedCode: BackupRecoveryErrorCode =
          err.code === 'BACKUP_NOT_FOUND' ? 'BACKUP_NOT_FOUND' : 'VERIFICATION_FAILED';
        throw new BackupRecoveryError(mappedCode, err.message, {
          causeCode: err.code,
          ...(err.details ?? {}),
        });
      }
      throw new BackupRecoveryError(
        'VERIFICATION_FAILED',
        `Backup verification failed for "${path.basename(resolvedBackup)}": ${sanitizeRecoveryDiagnostic(err)}`
      );
    }
  }

  /**
   * Checks read-only whether `targetDbPath` has an open connection in this process
   * or an active unexpired row in `worker_process_leases`.
   */
  public inspectTargetLeaseSafety(options: {
    targetDbPath: string;
    activeSqlite?: SqliteDatabase | undefined;
  }): TargetDatabaseLeaseSafetyResult {
    if (!options.targetDbPath || !options.targetDbPath.trim()) {
      throw new BackupRecoveryError('INVALID_SELECTION', 'targetDbPath must be non-empty when inspecting leases.');
    }
    return inspectTargetDatabaseLeaseSafety({
      targetDbPath: options.targetDbPath,
      activeSqlite: options.activeSqlite,
      nowIso: this.clockFn().toISOString(),
    });
  }

  /**
   * Explicitly stages a verified backup into `stageDir/<stageId>/` for subsequent manual/offline restore.
   * - Requires explicit `confirmRestoreIntent === true` and explicit `backupPath` + `stageDir`
   * - Enforces full verification (`integrity_check`, `foreign_key_check`, checksum, schema, required tables) FIRST
   * - Enforces single-writer / lease safety against `targetDbPath` when supplied
   * - Never overwrites an existing staging artifact (`ARTIFACT_EXISTS`)
   * - Never touches or modifies `targetDbPath`
   */
  public async stageBackupForRestore(options: {
    backupPath: string;
    stageDir: string;
    confirmRestoreIntent: boolean;
    stageId?: string | undefined;
    targetDbPath?: string | undefined;
    activeSqlite?: SqliteDatabase | undefined;
    expectedSchemaVersion?: number | undefined;
    minExpectedSchemaVersion?: number | undefined;
    requiredTables?: readonly string[] | undefined;
  }): Promise<StageBackupResult> {
    if (options.confirmRestoreIntent !== true) {
      throw new BackupRecoveryError(
        'RESTORE_INTENT_REQUIRED',
        'Explicit restore intent (confirmRestoreIntent=true / --confirm-restore-intent) is required before staging a backup.'
      );
    }
    if (!options.backupPath || !options.backupPath.trim()) {
      throw new BackupRecoveryError('INVALID_SELECTION', 'Explicit backupPath is required to stage restore.');
    }
    if (!options.stageDir || !options.stageDir.trim()) {
      throw new BackupRecoveryError('PATH_UNSAFE', 'Explicit stageDir is required to stage restore.');
    }

    const resolvedBackup = path.resolve(options.backupPath.trim());
    const sourceFileName = path.basename(resolvedBackup);
    const defaultStageId = sourceFileName.replace(/\.sqlite$/i, '');
    const stageId = (options.stageId ?? defaultStageId).trim();

    if (!stageId || stageId === '.' || stageId === '..' || !SAFE_STAGE_ID_RE.test(stageId)) {
      throw new BackupRecoveryError(
        'PATH_UNSAFE',
        `Invalid stageId "${options.stageId ?? stageId}". Expected /^[a-zA-Z0-9._-]{1,128}$/.`
      );
    }

    const stageRoot = path.resolve(options.stageDir.trim());
    const stageSlotDir = assertContainedPath(stageRoot, path.join(stageRoot, stageId));
    const stagedDbPath = assertContainedPath(stageSlotDir, path.join(stageSlotDir, sourceFileName));
    const stagedMetadataPath = assertContainedPath(stageSlotDir, path.join(stageSlotDir, `${sourceFileName}.meta.json`));
    const manifestPath = assertContainedPath(stageSlotDir, path.join(stageSlotDir, 'restore-stage-manifest.json'));

    if (
      fsSync.existsSync(stagedDbPath) ||
      fsSync.existsSync(stagedMetadataPath) ||
      fsSync.existsSync(manifestPath)
    ) {
      throw new BackupRecoveryError(
        'ARTIFACT_EXISTS',
        `Refusing to overwrite existing staged restore artifacts in "${stageId}". Use a distinct --stage-id or new --stage-dir.`
      );
    }

    // 1. Verify backup integrity, FK consistency, checksum, schema, and core tables FIRST
    const verification = await this.verifyLocalBackup({
      backupPath: resolvedBackup,
      expectedSchemaVersion: options.expectedSchemaVersion,
      minExpectedSchemaVersion: options.minExpectedSchemaVersion,
      requiredTables: options.requiredTables,
    });

    // 2. Enforce target DB lease/writer safety when targetDbPath is supplied
    let leaseCheck: RestoreStageManifest['leaseCheck'] = { checked: false, safe: true };
    let resolvedTarget: string | undefined;
    if (options.targetDbPath?.trim()) {
      resolvedTarget = path.resolve(options.targetDbPath.trim());
      const leaseRes = this.inspectTargetLeaseSafety({
        targetDbPath: resolvedTarget,
        activeSqlite: options.activeSqlite,
      });
      if (!leaseRes.safe) {
        throw new BackupRecoveryError(
          'LEASE_CONFLICT',
          leaseRes.detail || `Target database "${path.basename(resolvedTarget)}" has an active lease or open writer.`,
          {
            reasonCode: leaseRes.reasonCode,
            activeLeasesCount: leaseRes.activeLeases.length,
          }
        );
      }
      leaseCheck = {
        checked: true,
        safe: true,
        targetExists: leaseRes.targetExists,
      };
    }

    // 3. Stage verified artifacts & manifest strictly non-destructively (never touching targetDbPath)
    let slotCreatedByUs = false;
    const existedSlotBefore = fsSync.existsSync(stageSlotDir);
    if (!existedSlotBefore) {
      await fs.mkdir(stageSlotDir, { recursive: true, mode: 0o700 });
      slotCreatedByUs = true;
    }

    const manifest: RestoreStageManifest = {
      formatVersion: 1,
      stagedAt: this.clockFn().toISOString(),
      readyForExplicitRestore: true,
      stageId,
      sourceBackupPath: resolvedBackup,
      sourceBackupFileName: sourceFileName,
      stagedDbPath,
      stagedMetadataPath,
      verifiedChecksumSha256: verification.verifiedChecksumSha256,
      verifiedSizeBytes: verification.verifiedSizeBytes,
      schemaVersion: verification.schemaVersion,
      integrityResult: verification.integrityResult,
      foreignKeyViolationsCount: verification.foreignKeyViolationsCount,
      ...(resolvedTarget ? { targetDbPath: resolvedTarget } : {}),
      leaseCheck,
      nextStepNote:
        'Active database was NOT modified. Stop all Infloura API/worker writers before running explicit offline restore via DatabaseBackupService.restoreBackupExplicit(confirmTargetStopped=true).',
    };

    let dbCopied = false;
    let metaCopied = false;
    let manifestWritten = false;

    try {
      await copyFileNonOverwriting(verification.backupPath, stagedDbPath);
      dbCopied = true;
      await copyFileNonOverwriting(verification.metadataPath, stagedMetadataPath);
      metaCopied = true;
      await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
      manifestWritten = true;

      return {
        stageId,
        stageSlotDir,
        stagedDbPath,
        stagedMetadataPath,
        manifestPath,
        manifest,
        verification,
      };
    } catch (err: any) {
      if (manifestWritten) await fs.unlink(manifestPath).catch(() => undefined);
      if (metaCopied) await fs.unlink(stagedMetadataPath).catch(() => undefined);
      if (dbCopied) await fs.unlink(stagedDbPath).catch(() => undefined);
      if (slotCreatedByUs) {
        await fs.rm(stageSlotDir, { recursive: true, force: true }).catch(() => undefined);
      }
      if (err instanceof BackupRecoveryError) {
        throw err;
      }
      if (err?.code === 'EEXIST') {
        throw new BackupRecoveryError(
          'ARTIFACT_EXISTS',
          `Staging manifest or artifact already exists in "${stageId}".`
        );
      }
      throw new BackupRecoveryError(
        'STORAGE_ERROR',
        `Failed staging verified backup "${sourceFileName}": ${sanitizeRecoveryDiagnostic(err)}`
      );
    }
  }

  private wrapStorageError(
    prefix: string,
    err: unknown,
    fallbackCode: BackupRecoveryErrorCode = 'STORAGE_ERROR'
  ): BackupRecoveryError {
    if (err instanceof BackupRecoveryError) {
      return err;
    }
    if (err instanceof MediaObjectAlreadyExistsError) {
      return new BackupRecoveryError('ARTIFACT_EXISTS', `${prefix}: ${sanitizeRecoveryDiagnostic(err)}`);
    }
    if (err instanceof MediaStorageError && err.code === 'NOT_FOUND') {
      return new BackupRecoveryError('BACKUP_NOT_FOUND', `${prefix}: ${sanitizeRecoveryDiagnostic(err)}`);
    }
    if (err instanceof MediaStorageSecurityError) {
      return new BackupRecoveryError(fallbackCode, `${prefix}: ${sanitizeRecoveryDiagnostic(err)}`);
    }
    return new BackupRecoveryError(fallbackCode, `${prefix}: ${sanitizeRecoveryDiagnostic(err)}`);
  }
}
