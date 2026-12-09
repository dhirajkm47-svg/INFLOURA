import type { MediaAsset } from '@infloura/schemas';
import type { IMediaAssetRepository, IVideoRenderOutputRepository } from '@infloura/database';
import type { IReconcilableMediaObjectStore, IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import type { MediaValidationRunner } from '../validation/media-validation-runner.js';
import type { ActiveUploadWriterRegistry } from './active-upload-writer-registry.js';

export interface PurgeVerificationResult {
  physicalAbsenceVerified: boolean;
  deletedStaging: boolean;
  deletedCommitted: boolean;
  error?: unknown;
}

/**
 * Deletes staging and committed object keys idempotently and verifies both are absent
 * via symlink-safe exists() checks (never releasing quota unless both delete + exists===false pass).
 */
export async function purgeKeysAndVerifyAbsence(
  store: IStreamingMediaObjectStore,
  keys: { stagingKey?: string | null | undefined; storageKey?: string | null | undefined }
): Promise<PurgeVerificationResult> {
  let deletedStaging = false;
  let deletedCommitted = false;

  try {
    if (keys.stagingKey) {
      deletedStaging = await store.delete(keys.stagingKey);
    }
    if (keys.storageKey) {
      deletedCommitted = await store.delete(keys.storageKey);
    }

    if (keys.stagingKey && (await store.exists(keys.stagingKey))) {
      return { physicalAbsenceVerified: false, deletedStaging, deletedCommitted };
    }
    if (keys.storageKey && (await store.exists(keys.storageKey))) {
      return { physicalAbsenceVerified: false, deletedStaging, deletedCommitted };
    }

    return { physicalAbsenceVerified: true, deletedStaging, deletedCommitted };
  } catch (err) {
    return { physicalAbsenceVerified: false, deletedStaging, deletedCommitted, error: err };
  }
}

export interface ReconcileExpiredAndPurgesSummary {
  expiredFencedCount: number;
  validationsAttempted: number;
  validationsSucceeded: number;
  validationsRejected: number;
  purgesAttempted: number;
  purgesCompleted: number;
  purgesFailedClosed: number;
  renderOutputsFenced: number;
  renderOutputsPurged: number;
  renderOutputsFailedClosed: number;
  orphansScanned: number;
  orphansDeleted: number;
  skippedConcurrent?: boolean | undefined;
  dryRun?: boolean | undefined;
  errors: Array<{ assetId?: string; outputId?: string; objectKey?: string; message: string }>;
}

export interface MediaAssetReconcilerOptions {
  assetRepo: IMediaAssetRepository;
  outputRepo?: IVideoRenderOutputRepository | undefined;
  store: IReconcilableMediaObjectStore;
  writerRegistry: ActiveUploadWriterRegistry;
  validationRunner?: MediaValidationRunner | undefined;
  actorSubject?: string | undefined;
  clock?: (() => string) | undefined;
}

/**
 * Coordinates durable DB-first fencing, live writer settlement termination, symlink-safe physical deletion,
 * verified absence checking, validation recovery, render-output recovery, and exact-once quota release.
 */
export class MediaAssetReconciler {
  private readonly assetRepo: IMediaAssetRepository;
  private readonly outputRepo?: IVideoRenderOutputRepository | undefined;
  private readonly store: IReconcilableMediaObjectStore;
  private readonly writerRegistry: ActiveUploadWriterRegistry;
  private readonly validationRunner?: MediaValidationRunner | undefined;
  private readonly actorSubject: string;
  private readonly clock: () => string;
  private isReconciliationRunning = false;

  public isRunning(): boolean {
    return this.isReconciliationRunning;
  }

  constructor(options: MediaAssetReconcilerOptions) {
    this.assetRepo = options.assetRepo;
    this.outputRepo = options.outputRepo;
    this.store = options.store;
    this.writerRegistry = options.writerRegistry;
    this.validationRunner = options.validationRunner;
    this.actorSubject = options.actorSubject ?? 'media_asset_reconciler';
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  public async reconcileExpiredUploads(batchLimit = 50): Promise<{ fencedCount: number }> {
    const candidates = await this.assetRepo.listExpiredUploadCandidates(batchLimit);
    let fencedCount = 0;

    for (const candidate of candidates) {
      const fenced = await this.assetRepo.fenceExpiredUpload(
        candidate.id,
        candidate.workspaceId,
        this.actorSubject
      );
      if (fenced) {
        fencedCount++;
      }
    }

    return { fencedCount };
  }

  public async reconcilePendingPurges(batchLimit = 50): Promise<{
    attempted: number;
    completed: number;
    failedClosed: number;
    errors: Array<{ assetId: string; message: string }>;
  }> {
    const candidates = await this.assetRepo.listPendingPurgeCandidates(batchLimit);
    let attempted = 0;
    let completed = 0;
    let failedClosed = 0;
    const errors: Array<{ assetId: string; message: string }> = [];

    for (const asset of candidates) {
      attempted++;
      const ok = await this.purgeSingleAsset(asset, errors);
      if (ok) {
        completed++;
      } else {
        failedClosed++;
      }
    }

    return { attempted, completed, failedClosed, errors };
  }

  private async purgeSingleAsset(
    asset: MediaAsset,
    errors: Array<{ assetId: string; message: string }>
  ): Promise<boolean> {
    // Step A: Live writer termination barrier using preserved PRE-FENCE activeWriterVersion.
    // Never look up using the incremented uploadVersion!
    // Dead prior boots (writerInstanceId !== this.writerRegistry.bootId) cannot have live in-process writers.
    if (
      asset.writerInstanceId === this.writerRegistry.bootId &&
      asset.uploadAttemptToken &&
      asset.activeWriterVersion !== null &&
      asset.activeWriterVersion !== undefined
    ) {
      await this.writerRegistry.abortAndWait(
        asset.id,
        asset.uploadAttemptToken,
        asset.activeWriterVersion,
        `Reconciler fenced expired/deleting upload attempt for asset "${asset.id}".`
      );
    }

    // Step B: Idempotent physical deletion + strict post-delete absence verification
    const purgeResult = await purgeKeysAndVerifyAbsence(this.store, {
      stagingKey: asset.stagingKey,
      storageKey: asset.storageKey,
    });

    if (!purgeResult.physicalAbsenceVerified) {
      const errMsg =
        purgeResult.error instanceof Error
          ? purgeResult.error.message
          : 'Physical object absence could not be verified; keeping quota locked.';
      errors.push({ assetId: asset.id, message: errMsg });
      return false;
    }

    // Step C: Release reserved_bytes / used_bytes exactly once AFTER verified absence
    await this.assetRepo.finalizePurgeAndReleaseQuota({
      assetId: asset.id,
      workspaceId: asset.workspaceId,
      actorSubject: this.actorSubject,
      physicalAbsenceVerified: true,
    });
    return true;
  }

  /**
   * Scans source-asset storage prefixes (.tmp and workspaces) to clean abandoned files left by dead
   * prior boots or unknown stray keys without ever touching live active attempts or committed assets.
   */
  public async reconcileAbandonedOrphanFiles(options?: {
    orphanAgeThresholdMs?: number | undefined;
    nowMs?: number | undefined;
    dryRun?: boolean | undefined;
  }): Promise<{
    scanned: number;
    deleted: number;
    errors: Array<{ objectKey: string; message: string }>;
  }> {
    const thresholdMs = options?.orphanAgeThresholdMs ?? 300_000;
    const nowMs = options?.nowMs ?? Date.parse(this.clock());
    const dryRun = options?.dryRun === true;
    let scanned = 0;
    let deleted = 0;
    const errors: Array<{ objectKey: string; message: string }> = [];

    const prefixes = ['.tmp', 'workspaces'];
    for (const prefix of prefixes) {
      let objects;
      try {
        objects = await this.store.listByPrefix(prefix);
      } catch (err: any) {
        errors.push({ objectKey: prefix, message: err?.message || String(err) });
        continue;
      }

      for (const obj of objects) {
        scanned++;
        // Expected key layout:
        // .tmp/{workspaceId}/{assetId}/... , .tmp/{workspaceId}/renders/{jobId}/... , or workspaces/{workspaceId}/assets/{assetId}/...
        const parts = obj.objectKey.split('/');
        let workspaceId: string | undefined;
        let assetId: string | undefined;
        let isStaleRenderStagingKey = false;
        if (parts[0] === '.tmp' && parts[2] === 'renders' && parts.length >= 4) {
          isStaleRenderStagingKey = true;
        } else if (parts[0] === '.tmp' && parts.length >= 4) {
          workspaceId = parts[1];
          assetId = parts[2];
        } else if (parts[0] === 'workspaces' && parts[2] === 'assets' && parts.length >= 5) {
          workspaceId = parts[1];
          assetId = parts[3];
        }

        if (isStaleRenderStagingKey) {
          // Only reap unreferenced crashed .tmp render staging objects aged at least 5 minutes
          const renderOrphanThresholdMs = Math.max(thresholdMs, 300_000);
          if (nowMs - obj.mtimeMs < renderOrphanThresholdMs) {
            continue;
          }
          if (!dryRun) {
            try {
              const removed = await this.store.delete(obj.objectKey);
              if (removed) deleted++;
            } catch (err: any) {
              errors.push({ objectKey: obj.objectKey, message: err?.message || String(err) });
            }
          }
          continue;
        }

        if (!workspaceId || !assetId) {
          continue;
        }

        const dbAsset = await this.assetRepo.getByIdInWorkspace(assetId, workspaceId);
        if (dbAsset) {
          // Preserve files owned by live same-boot active writers or valid COMMITTED states
          const isSameBootLiveWriter =
            dbAsset.status === 'UPLOAD_IN_PROGRESS' &&
            dbAsset.writerInstanceId === this.writerRegistry.bootId &&
            (obj.objectKey === dbAsset.stagingKey || obj.objectKey === dbAsset.storageKey);

          const isCommittedExpectedKey =
            dbAsset.storageState === 'COMMITTED' && obj.objectKey === dbAsset.storageKey;

          // Pending-purge files are handled by reconcilePendingPurges (so quota releases cleanly)
          const isPendingPurgeExpectedKey =
            dbAsset.storageState === 'DELETION_PENDING' &&
            (obj.objectKey === dbAsset.stagingKey || obj.objectKey === dbAsset.storageKey);

          if (isSameBootLiveWriter || isCommittedExpectedKey || isPendingPurgeExpectedKey) {
            continue;
          }

          // If belonging to a dead prior boot still stuck in UPLOAD_IN_PROGRESS or stale attempt path
          // whose DB row already exited or changed attempt key: wait age guard only when status active-looking
          if (
            dbAsset.status === 'UPLOAD_IN_PROGRESS' &&
            dbAsset.writerInstanceId === this.writerRegistry.bootId
          ) {
            continue;
          }
        } else {
          // Unknown asset not in DB: honor conservative age threshold so concurrent initializations aren't touched
          if (nowMs - obj.mtimeMs < thresholdMs) {
            continue;
          }
        }

        if (!dryRun) {
          try {
            const removed = await this.store.delete(obj.objectKey);
            if (removed) deleted++;
          } catch (err: any) {
            errors.push({ objectKey: obj.objectKey, message: err?.message || String(err) });
          }
        }
      }
    }

    return { scanned, deleted, errors };
  }

  /**
   * Bounded one-shot startup reconciliation covering expired uploads, pending purges,
   * and orphan cleanup from crashed prior processes (enforces single-flight execution so
   * concurrent invocations never race or corrupt physical storage).
   */
  public async runStartupReconciliation(options?: {
    maxBatches?: number | undefined;
    batchLimit?: number | undefined;
    orphanAgeThresholdMs?: number | undefined;
    dryRun?: boolean | undefined;
  }): Promise<ReconcileExpiredAndPurgesSummary> {
    if (this.isReconciliationRunning) {
      return {
        expiredFencedCount: 0,
        validationsAttempted: 0,
        validationsSucceeded: 0,
        validationsRejected: 0,
        purgesAttempted: 0,
        purgesCompleted: 0,
        purgesFailedClosed: 0,
        renderOutputsFenced: 0,
        renderOutputsPurged: 0,
        renderOutputsFailedClosed: 0,
        orphansScanned: 0,
        orphansDeleted: 0,
        skippedConcurrent: true,
        dryRun: options?.dryRun === true,
        errors: [],
      };
    }

    this.isReconciliationRunning = true;
    try {
      const maxBatches = options?.maxBatches ?? 10;
      const batchLimit = options?.batchLimit ?? 50;

      let expiredFencedCount = 0;
      let purgesAttempted = 0;
      let purgesCompleted = 0;
      let purgesFailedClosed = 0;
      const errors: Array<{ assetId?: string; outputId?: string; objectKey?: string; message: string }> = [];

      for (let i = 0; i < maxBatches; i++) {
        const exp = await this.reconcileExpiredUploads(batchLimit);
        expiredFencedCount += exp.fencedCount;
        if (exp.fencedCount < batchLimit) break;
      }

      let validationsAttempted = 0;
      let validationsSucceeded = 0;
      let validationsRejected = 0;
      if (this.validationRunner) {
        for (let i = 0; i < maxBatches; i++) {
          const val = await this.reconcilePendingValidations(batchLimit);
          validationsAttempted += val.attempted;
          validationsSucceeded += val.validated;
          validationsRejected += val.rejected;
          for (const e of val.errors) {
            errors.push({ assetId: e.assetId, message: e.message });
          }
          if (val.attempted < batchLimit || val.attempted === 0) break;
        }
      }

      for (let i = 0; i < maxBatches; i++) {
        const purge = await this.reconcilePendingPurges(batchLimit);
        purgesAttempted += purge.attempted;
        purgesCompleted += purge.completed;
        purgesFailedClosed += purge.failedClosed;
        for (const e of purge.errors) {
          errors.push({ assetId: e.assetId, message: e.message });
        }
        if (purge.attempted < batchLimit || purge.completed === 0) break;
      }

      const orphans = await this.reconcileAbandonedOrphanFiles({
        orphanAgeThresholdMs: options?.orphanAgeThresholdMs ?? 300_000,
        dryRun: options?.dryRun,
      });
      for (const e of orphans.errors) {
        errors.push({ objectKey: e.objectKey, message: e.message });
      }

      let renderOutputsFenced = 0;
      let renderOutputsPurged = 0;
      let renderOutputsFailedClosed = 0;
      if (this.outputRepo) {
        for (let i = 0; i < maxBatches; i++) {
          const ro = await this.reconcileRenderOutputs(batchLimit);
          renderOutputsFenced += ro.fenced;
          renderOutputsPurged += ro.purged;
          renderOutputsFailedClosed += ro.failedClosed;
          for (const e of ro.errors) {
            errors.push({ outputId: e.outputId, message: e.message });
          }
          if (ro.fenced === 0 && ro.purged === 0) break;
        }
      }

      return {
        expiredFencedCount,
        validationsAttempted,
        validationsSucceeded,
        validationsRejected,
        purgesAttempted,
        purgesCompleted,
        purgesFailedClosed,
        renderOutputsFenced,
        renderOutputsPurged,
        renderOutputsFailedClosed,
        orphansScanned: orphans.scanned,
        orphansDeleted: orphans.deleted,
        ...(options?.dryRun ? { dryRun: true } : {}),
        errors,
      };
    } finally {
      this.isReconciliationRunning = false;
    }
  }

  public async reconcileRenderOutputs(batchLimit = 50): Promise<{
    fenced: number;
    purged: number;
    failedClosed: number;
    errors: Array<{ outputId: string; message: string }>;
  }> {
    if (!this.outputRepo) {
      return { fenced: 0, purged: 0, failedClosed: 0, errors: [] };
    }

    let fenced = 0;
    let purged = 0;
    let failedClosed = 0;
    const errors: Array<{ outputId: string; message: string }> = [];

    const abandoned = await this.outputRepo.listAbandonedStagingCandidates(batchLimit);
    for (const cand of abandoned) {
      try {
        const res = await this.outputRepo.fenceAbandonedStagingOutput(
          cand.id,
          cand.workspaceId,
          cand.leaseEpoch
        );
        if (res) fenced++;
      } catch (err: any) {
        errors.push({ outputId: cand.id, message: err?.message || String(err) });
      }
    }

    const pending = await this.outputRepo.listPendingPurges(batchLimit);
    for (const item of pending) {
      try {
        const purge = await purgeKeysAndVerifyAbsence(this.store, {
          stagingKey: item.stagingKey,
          storageKey: item.storageKey,
        });
        if (!purge.physicalAbsenceVerified) {
          failedClosed++;
          if (purge.error) {
            errors.push({
              outputId: item.id,
              message: purge.error instanceof Error ? purge.error.message : String(purge.error),
            });
          }
          continue;
        }

        await this.outputRepo.finalizePurgeAndReleaseQuota({
          outputId: item.id,
          workspaceId: item.workspaceId,
          physicalAbsenceVerified: true,
        });
        purged++;
      } catch (err: any) {
        failedClosed++;
        errors.push({ outputId: item.id, message: err?.message || String(err) });
      }
    }

    return { fenced, purged, failedClosed, errors };
  }

  public async reconcilePendingValidations(batchLimit = 50): Promise<{
    attempted: number;
    validated: number;
    rejected: number;
    errors: Array<{ assetId: string; message: string }>;
  }> {
    if (!this.validationRunner) {
      return { attempted: 0, validated: 0, rejected: 0, errors: [] };
    }

    const candidates = await this.assetRepo.listValidationRecoveryCandidates(batchLimit);
    let attempted = 0;
    let validated = 0;
    let rejected = 0;
    const errors: Array<{ assetId: string; message: string }> = [];

    for (const candidate of candidates) {
      attempted++;
      try {
        const res = await this.validationRunner.validatePendingAsset(
          candidate.id,
          candidate.workspaceId,
          this.actorSubject
        );
        if (res?.status === 'VALIDATED') {
          validated++;
        } else if (res?.status === 'REJECTED') {
          rejected++;
        }
      } catch (err: any) {
        errors.push({ assetId: candidate.id, message: err?.message || String(err) });
      }
    }

    return { attempted, validated, rejected, errors };
  }
}
