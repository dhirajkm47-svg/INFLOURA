import fs from 'node:fs/promises';
import {
  DatabaseDurabilityError,
  DEFAULT_REQUIRED_CORE_TABLES,
  type CreateBackupResult,
  type DatabaseBackupService,
} from '@infloura/database';
import { SecretSanitizer } from '@infloura/shared';
import type { DatabaseProcessLeaseManager } from '../execution/process-lease.js';
import type { R2MediaObjectStore } from '../media-generation/storage/r2-object-store.js';
import { MediaStorageSecurityError } from '../media-generation/storage/streaming-object-store.interface.js';

export type ScheduledBackupState = 'DISABLED' | 'IDLE' | 'RUNNING' | 'ERROR';

export interface ScheduledBackupStatus {
  enabled: boolean;
  state: ScheduledBackupState;
  intervalMs: number;
  retentionCount: number;
  uploadEnabled: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  lastBackupPath: string | null;
  lastUploadedKey: string | null;
  runsSucceeded: number;
  runsFailed: number;
}

export interface ScheduledBackupRunResult {
  backup: CreateBackupResult;
  verifiedRestoreSchemaVersion: number;
  uploadedBackupKey?: string | undefined;
  uploadedMetadataKey?: string | undefined;
  uploadedSizeBytes?: number | undefined;
  prunedLocalFiles: string[];
}

export interface ScheduledBackupServiceOptions {
  backupService: DatabaseBackupService;
  enabled?: boolean | undefined;
  intervalMs?: number | undefined;
  retentionCount?: number | undefined;
  timeoutMs?: number | undefined;
  backupNamespace?: string | undefined;
  requiredTables?: readonly string[] | undefined;
  processLeaseManager?: DatabaseProcessLeaseManager | undefined;
  r2Store?: R2MediaObjectStore | undefined;
  uploadToR2?: boolean | undefined;
  clockFn?: (() => Date) | undefined;
  onBackupSuccess?: ((result: ScheduledBackupRunResult) => void) | undefined;
  onBackupError?: ((err: unknown) => void) | undefined;
}

const SAFE_NAMESPACE_RE = /^[a-z0-9_-]{1,64}$/;

/**
 * Opt-in scheduled SQLite backup orchestrator (disabled by default).
 * Ensures single-owner coordination when paired with DatabaseProcessLeaseManager,
 * verifies isolated restore integrity before optional system-namespace R2 upload,
 * and preserves local copies until upload verification succeeds.
 */
export class ScheduledBackupService {
  public readonly enabled: boolean;
  public readonly intervalMs: number;
  public readonly retentionCount: number;
  public readonly uploadEnabled: boolean;
  public readonly backupNamespace: string;

  private readonly backupService: DatabaseBackupService;
  private readonly timeoutMs: number;
  private readonly requiredTables: readonly string[];
  private readonly processLeaseManager?: DatabaseProcessLeaseManager | undefined;
  private readonly r2Store?: R2MediaObjectStore | undefined;
  private readonly clockFn: () => Date;
  private readonly onBackupSuccess?: ((result: ScheduledBackupRunResult) => void) | undefined;
  private readonly onBackupError?: ((err: unknown) => void) | undefined;

  private intervalHandle: NodeJS.Timeout | null = null;
  private isStopping = false;
  private activeRunPromise: Promise<ScheduledBackupRunResult> | null = null;

  private state: ScheduledBackupState;
  private lastRunAt: string | null = null;
  private lastSuccessAt: string | null = null;
  private lastFailureAt: string | null = null;
  private lastError: string | null = null;
  private lastBackupPath: string | null = null;
  private lastUploadedKey: string | null = null;
  private runsSucceeded = 0;
  private runsFailed = 0;

  constructor(options: ScheduledBackupServiceOptions) {
    this.enabled = options.enabled ?? false;
    this.backupService = options.backupService;
    this.intervalMs = Math.max(50, Math.floor(options.intervalMs ?? 86_400_000));
    this.retentionCount = Math.max(1, Math.floor(options.retentionCount ?? 7));
    this.timeoutMs = Math.max(500, Math.floor(options.timeoutMs ?? 30_000));
    this.requiredTables = options.requiredTables ?? DEFAULT_REQUIRED_CORE_TABLES;
    this.processLeaseManager = options.processLeaseManager;
    this.clockFn = options.clockFn ?? (() => new Date());
    this.onBackupSuccess = options.onBackupSuccess;
    this.onBackupError = options.onBackupError;

    const ns = (options.backupNamespace ?? 'default').trim();
    if (!SAFE_NAMESPACE_RE.test(ns)) {
      throw new MediaStorageSecurityError(
        `Invalid backupNamespace "${options.backupNamespace}". Expected /^[a-z0-9_-]{1,64}$/.`
      );
    }
    this.backupNamespace = ns;

    if (options.r2Store?.pinnedWorkspaceId) {
      throw new MediaStorageSecurityError(
        `ScheduledBackupService refuses tenant-pinned R2 store ("${options.r2Store.pinnedWorkspaceId}"). System database backups require an unpinned root R2MediaObjectStore.`
      );
    }
    this.r2Store = options.r2Store;
    this.uploadEnabled = Boolean(options.uploadToR2 && this.r2Store);
    this.state = this.enabled ? 'IDLE' : 'DISABLED';
  }

  public getStatus(): ScheduledBackupStatus {
    return {
      enabled: this.enabled,
      state: this.state,
      intervalMs: this.intervalMs,
      retentionCount: this.retentionCount,
      uploadEnabled: this.uploadEnabled,
      lastRunAt: this.lastRunAt,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureAt: this.lastFailureAt,
      lastError: this.lastError,
      lastBackupPath: this.lastBackupPath,
      lastUploadedKey: this.lastUploadedKey,
      runsSucceeded: this.runsSucceeded,
      runsFailed: this.runsFailed,
    };
  }

  public start(): void {
    if (!this.enabled || this.isStopping) {
      return;
    }
    // Single-scheduler guard: ignore duplicate start() calls
    if (this.intervalHandle) {
      return;
    }
    this.state = 'IDLE';
    this.intervalHandle = setInterval(() => {
      if (this.isStopping || this.activeRunPromise) {
        return;
      }
      void this.runOnce().catch(() => {
        // Already surfaced via status (`lastError`, `state='ERROR'`, `onBackupError`)
      });
    }, this.intervalMs);
    if (typeof this.intervalHandle.unref === 'function') {
      this.intervalHandle.unref();
    }
  }

  public async stop(drainTimeoutMs = 10_000): Promise<{ drained: boolean }> {
    this.isStopping = true;
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }

    if (!this.activeRunPromise) {
      this.state = this.enabled ? 'IDLE' : 'DISABLED';
      return { drained: true };
    }

    let timer: NodeJS.Timeout | undefined;
    const settled = this.activeRunPromise.then(
      () => true,
      () => true
    );
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(50, drainTimeoutMs));
    });
    const drained = await Promise.race([settled, timedOut]);
    if (timer) clearTimeout(timer);

    return { drained };
  }

  /**
   * Executes one bounded, single-flight backup + isolated restore check + optional R2 upload + retention prune.
   */
  public async runOnce(): Promise<ScheduledBackupRunResult> {
    if (this.activeRunPromise) {
      throw new DatabaseDurabilityError(
        'BACKUP_INCOMPLETE',
        'A scheduled database backup run is already in progress.'
      );
    }

    const execute = async (): Promise<ScheduledBackupRunResult> => {
      this.state = 'RUNNING';
      this.lastRunAt = this.clockFn().toISOString();

      try {
        if (this.processLeaseManager) {
          if (this.processLeaseManager.isFenced || this.processLeaseManager.isStopped || !this.processLeaseManager.isLeaseHeld()) {
            throw new DatabaseDurabilityError(
              'UNSAFE_RESTORE_TARGET',
              `Cannot execute scheduled backup: process lease for role "${this.processLeaseManager.role}" is not active.`
            );
          }
        }

        // Step 1: Consistent online snapshot (retention deferred until verification + upload succeed)
        const backup = await this.backupService.createBackup({
          label: 'scheduled',
          timeoutMs: this.timeoutMs,
          applyRetention: false,
        });

        // Step 2: Isolated restore verification (never modifies live DB)
        const verify = await this.backupService.verifyAndStageRestore({
          backupPath: backup.backupPath,
          requiredTables: this.requiredTables,
        });

        let uploadedBackupKey: string | undefined;
        let uploadedMetadataKey: string | undefined;
        let uploadedSizeBytes: number | undefined;

        // Step 3: Optional upload of verified backup + metadata under `_system/db-backups/{ns}/...`
        if (this.uploadEnabled && this.r2Store) {
          const baseKey = `_system/db-backups/${this.backupNamespace}/${backup.metadata.backupFileName}`;
          const metaKey = `${baseKey}.meta.json`;

          const uploadedDb = await this.r2Store.putSystemBackupArtifact({
            backupKey: baseKey,
            filePath: backup.backupPath,
            expectedSizeBytes: backup.metadata.sizeBytes,
            expectedSha256Hex: backup.metadata.checksumSha256,
            contentType: 'application/x-sqlite3',
            metadata: {
              schema_version: String(verify.schemaVersion),
              backup_created_at: backup.metadata.createdAt,
            },
          });

          const metaRaw = await fs.readFile(backup.metadataPath);
          const metaHash = await import('node:crypto').then((c) =>
            c.createHash('sha256').update(metaRaw).digest('hex')
          );
          await this.r2Store.putSystemBackupArtifact({
            backupKey: metaKey,
            filePath: backup.metadataPath,
            expectedSizeBytes: metaRaw.byteLength,
            expectedSha256Hex: metaHash,
            contentType: 'application/json',
          });

          uploadedBackupKey = uploadedDb.backupKey;
          uploadedMetadataKey = metaKey;
          uploadedSizeBytes = uploadedDb.sizeBytes;
        }

        // Step 4: Prune only after verification + upload succeeded (protects latest snapshot)
        const prunedLocalFiles = await this.backupService.pruneOldBackups({
          retentionCount: this.retentionCount,
          protectedPaths: [backup.backupPath],
        });

        const result: ScheduledBackupRunResult = {
          backup,
          verifiedRestoreSchemaVersion: verify.schemaVersion,
          ...(uploadedBackupKey ? { uploadedBackupKey } : {}),
          ...(uploadedMetadataKey ? { uploadedMetadataKey } : {}),
          ...(uploadedSizeBytes !== undefined ? { uploadedSizeBytes } : {}),
          prunedLocalFiles,
        };

        this.lastSuccessAt = this.clockFn().toISOString();
        this.lastError = null;
        this.lastBackupPath = backup.backupPath;
        if (uploadedBackupKey) {
          this.lastUploadedKey = uploadedBackupKey;
        }
        this.runsSucceeded++;
        this.state = this.enabled ? 'IDLE' : 'DISABLED';

        this.onBackupSuccess?.(result);
        return result;
      } catch (err: unknown) {
        const sanitized = SecretSanitizer.sanitizeString(
          err instanceof Error ? err.message : String(err)
        );
        this.lastFailureAt = this.clockFn().toISOString();
        this.lastError = sanitized;
        this.runsFailed++;
        this.state = 'ERROR';
        this.onBackupError?.(err);
        throw err;
      }
    };

    const runPromise = execute().finally(() => {
      if (this.activeRunPromise === runPromise) {
        this.activeRunPromise = null;
      }
    });
    this.activeRunPromise = runPromise;
    return runPromise;
  }
}
