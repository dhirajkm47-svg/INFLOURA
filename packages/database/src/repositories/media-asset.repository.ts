import crypto from 'node:crypto';
import {
  DEFAULT_VALIDATION_MAX_ATTEMPTS,
  isCanonicalUtcTimestamp,
  type MediaAsset,
  type MediaAssetEvent,
  type MediaAssetStatus,
  type MediaAssetStorageState,
  type ProjectAssetRole,
  type VerifiedMediaMetadata,
  type VideoProjectAsset,
  type WorkspaceStorageQuota,
} from '@infloura/schemas';
import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  AbortMediaUploadPutParams,
  ClaimMediaUploadPutHooks,
  ClaimMediaUploadPutParams,
  ClaimMediaUploadResult,
  CompleteMediaUploadPutParams,
  FencedExpiredUploadResult,
  FinalizePurgeAndReleaseQuotaParams,
  FinishAssetValidationFailureParams,
  FinishAssetValidationSuccessParams,
  IMediaAssetRepository,
  InitiateMediaUploadParams,
  InitiateMediaUploadResult,
  MarkImageValidatedParams,
  MarkPostCommitRejectedParams,
  MediaAssetClockFn,
  RequestDeleteAssetResult,
  WorkspaceQuotaAggregateParity,
} from '../interfaces/media-asset.interface.js';
import {
  InvalidCanonicalTimestampError,
  VideoProjectNotFoundError,
  VideoProjectStateConflictError,
} from './video-editing.repository.js';

export class MissingWorkspaceQuotaError extends Error {
  constructor(workspaceId: string) {
    super(`Workspace "${workspaceId}" has no initialized storage quota record (failing closed).`);
    this.name = 'MissingWorkspaceQuotaError';
  }
}

export class WorkspaceStorageQuotaExceededError extends Error {
  constructor(workspaceId: string, requestedBytes: number) {
    super(
      `Workspace "${workspaceId}" storage quota exceeded for operation requiring ${requestedBytes} bytes.`
    );
    this.name = 'WorkspaceStorageQuotaExceededError';
  }
}

export class WorkspaceConcurrentUploadsExceededError extends Error {
  constructor(workspaceId: string) {
    super(`Workspace "${workspaceId}" has reached maximum concurrent active uploads.`);
    this.name = 'WorkspaceConcurrentUploadsExceededError';
  }
}

export class MediaAssetNotFoundError extends Error {
  constructor(assetId: string, workspaceId: string) {
    super(`Media asset "${assetId}" not found in workspace "${workspaceId}".`);
    this.name = 'MediaAssetNotFoundError';
  }
}

export class MediaAssetIdempotencyConflictError extends Error {
  constructor(workspaceId: string, idempotencyKey: string) {
    super(
      `Idempotency-Key "${idempotencyKey}" already exists in workspace "${workspaceId}" with a different payload.`
    );
    this.name = 'MediaAssetIdempotencyConflictError';
  }
}

export class MediaAssetStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaAssetStateConflictError';
  }
}

export class UploadAttemptFencedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadAttemptFencedError';
  }
}

export class ValidationLeaseFencedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationLeaseFencedError';
  }
}

export class MediaAssetDeletionBlockedError extends Error {
  constructor(assetId: string, projectId: string) {
    super(
      `Media asset "${assetId}" cannot be deleted while linked project "${projectId}" has an active render job.`
    );
    this.name = 'MediaAssetDeletionBlockedError';
  }
}

const DEFAULT_UPLOAD_TTL_MS = 15 * 60_000;
const DEFAULT_VALIDATION_LEASE_MS = 30_000;

function resolveSqlite(instanceOrDb: DatabaseInstance | SqliteDatabase): SqliteDatabase {
  return 'sqlite' in instanceOrDb ? instanceOrDb.sqlite : instanceOrDb;
}

function assertValidClock(clock: MediaAssetClockFn): string {
  const ts = clock();
  if (!isCanonicalUtcTimestamp(ts)) {
    throw new InvalidCanonicalTimestampError(ts);
  }
  return ts;
}

export class SqliteMediaAssetRepository implements IMediaAssetRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: MediaAssetClockFn;

  constructor(
    instanceOrDb: DatabaseInstance | SqliteDatabase,
    options?: { clock?: MediaAssetClockFn | undefined }
  ) {
    this.sqlite = resolveSqlite(instanceOrDb);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  async getWorkspaceQuota(workspaceId: string): Promise<WorkspaceStorageQuota | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
      .get(workspaceId) as any;
    return row ? this.mapQuotaRow(row) : null;
  }

  async setWorkspaceQuotaLimits(params: {
    workspaceId: string;
    maxTotalBytes: number;
    maxConcurrentUploads: number;
  }): Promise<WorkspaceStorageQuota> {
    if (!Number.isInteger(params.maxTotalBytes) || params.maxTotalBytes <= 0) {
      throw new MediaAssetStateConflictError('maxTotalBytes must be a positive integer.');
    }
    if (!Number.isInteger(params.maxConcurrentUploads) || params.maxConcurrentUploads < 1) {
      throw new MediaAssetStateConflictError('maxConcurrentUploads must be at least 1.');
    }

    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
        .get(params.workspaceId) as any;

      if (!existing) {
        throw new MissingWorkspaceQuotaError(params.workspaceId);
      }

      const res = this.sqlite
        .prepare(
          `UPDATE workspace_storage_quotas
           SET max_total_bytes = @maxTotalBytes,
               max_concurrent_uploads = @maxConcurrentUploads,
               updated_at = @now
           WHERE workspace_id = @workspaceId
             AND (used_bytes + reserved_bytes) <= @maxTotalBytes
             AND active_uploads <= @maxConcurrentUploads;`
        )
        .run({
          workspaceId: params.workspaceId,
          maxTotalBytes: params.maxTotalBytes,
          maxConcurrentUploads: params.maxConcurrentUploads,
          now,
        });

      if (res.changes !== 1) {
        throw new WorkspaceStorageQuotaExceededError(params.workspaceId, params.maxTotalBytes);
      }

      const updated = this.sqlite
        .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
        .get(params.workspaceId) as any;
      return this.mapQuotaRow(updated);
    });

    return tx.immediate();
  }

  async getWorkspaceQuotaAggregateParity(workspaceId: string): Promise<WorkspaceQuotaAggregateParity> {
    const quotaRow = this.sqlite
      .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
      .get(workspaceId) as any;
    const agg = this.sqlite
      .prepare(
        `SELECT
           (
             (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM media_assets WHERE workspace_id = @workspaceId)
             + (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM video_render_outputs WHERE workspace_id = @workspaceId)
           ) AS sum_reserved,
           (
             (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM media_assets WHERE workspace_id = @workspaceId)
             + (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM video_render_outputs WHERE workspace_id = @workspaceId)
           ) AS sum_used,
           (SELECT COALESCE(SUM(upload_slot_held), 0) FROM media_assets WHERE workspace_id = @workspaceId) AS sum_slots;`
      )
      .get({ workspaceId }) as { sum_reserved: number; sum_used: number; sum_slots: number };

    const quota = quotaRow ? this.mapQuotaRow(quotaRow) : null;
    const inParity =
      quota !== null &&
      quota.reservedBytes === agg.sum_reserved &&
      quota.usedBytes === agg.sum_used &&
      quota.activeUploads === agg.sum_slots;

    return {
      workspaceId,
      quota,
      sumReservedBytes: agg.sum_reserved,
      sumUsedBytes: agg.sum_used,
      sumUploadSlotsHeld: agg.sum_slots,
      inParity,
    };
  }

  async initiateUpload(params: InitiateMediaUploadParams): Promise<InitiateMediaUploadResult> {
    if (!Number.isInteger(params.expectedSizeBytes) || params.expectedSizeBytes <= 0) {
      throw new MediaAssetStateConflictError('expectedSizeBytes must be a positive integer.');
    }

    const id = params.id || `mast_${crypto.randomUUID()}`;
    const ttlMs = params.uploadTtlMs ?? DEFAULT_UPLOAD_TTL_MS;

    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();

      // 1. Idempotency check BEFORE reserving quota (replays never reserve extra quota)
      const existingByKey = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE workspace_id = ? AND idempotency_key = ?;')
        .get(params.workspaceId, params.idempotencyKey) as any;

      if (existingByKey) {
        if (existingByKey.request_hash !== params.requestHash) {
          throw new MediaAssetIdempotencyConflictError(params.workspaceId, params.idempotencyKey);
        }
        const quotaRow = this.sqlite
          .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
          .get(params.workspaceId) as any;
        if (!quotaRow) {
          throw new MissingWorkspaceQuotaError(params.workspaceId);
        }
        return {
          asset: this.mapAssetRow(existingByKey),
          quota: this.mapQuotaRow(quotaRow),
          idempotentReplay: true,
        };
      }

      // 2. Fail closed if workspace has no initialized quota row
      const existingQuota = this.sqlite
        .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
        .get(params.workspaceId) as any;
      if (!existingQuota) {
        throw new MissingWorkspaceQuotaError(params.workspaceId);
      }

      if (
        existingQuota.used_bytes + existingQuota.reserved_bytes + params.expectedSizeBytes >
        existingQuota.max_total_bytes
      ) {
        throw new WorkspaceStorageQuotaExceededError(params.workspaceId, params.expectedSizeBytes);
      }

      // 3. Insert media_assets; Migration 63 triggers atomically sync workspace_storage_quotas & enforce CHECK
      try {
        this.sqlite
          .prepare(
            `INSERT INTO media_assets (
              id, workspace_id, status, storage_state, media_kind,
              original_filename, declared_mime_type, expected_size_bytes,
              quota_reserved_bytes, quota_used_bytes, upload_slot_held,
              idempotency_key, request_hash, upload_version, upload_expires_at,
              created_by, created_at, updated_at
            ) VALUES (
              @id, @workspaceId, 'UPLOAD_INITIATED', 'NONE', @mediaKind,
              @originalFilename, @declaredMimeType, @expectedSizeBytes,
              @expectedSizeBytes, 0, 0,
              @idempotencyKey, @requestHash, 1, @uploadExpiresAt,
              @createdBy, @now, @now
            );`
          )
          .run({
            id,
            workspaceId: params.workspaceId,
            mediaKind: params.mediaKind,
            originalFilename: params.originalFilename,
            declaredMimeType: params.declaredMimeType,
            expectedSizeBytes: params.expectedSizeBytes,
            idempotencyKey: params.idempotencyKey,
            requestHash: params.requestHash,
            uploadExpiresAt: expiresAt,
            createdBy: params.createdBy,
            now,
          });
      } catch (err: any) {
        if (typeof err?.message === 'string' && err.message.includes('CHECK constraint failed')) {
          throw new WorkspaceStorageQuotaExceededError(params.workspaceId, params.expectedSizeBytes);
        }
        throw err;
      }

      // 4. Append-only audit event
      this.insertEventInTx(
        {
          assetId: id,
          workspaceId: params.workspaceId,
          eventType: 'UPLOAD_INITIATED',
          actorSubject: params.createdBy,
          uploadVersion: 1,
          previousStatus: null,
          newStatus: 'UPLOAD_INITIATED',
          previousStorageState: null,
          newStorageState: 'NONE',
          details: { expectedSizeBytes: params.expectedSizeBytes, mediaKind: params.mediaKind },
        },
        now
      );

      const inserted = this.sqlite.prepare('SELECT * FROM media_assets WHERE id = ?;').get(id) as any;
      const updatedQuota = this.sqlite
        .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
        .get(params.workspaceId) as any;

      return {
        asset: this.mapAssetRow(inserted),
        quota: this.mapQuotaRow(updatedQuota),
        idempotentReplay: false,
      };
    });

    return tx.immediate();
  }

  async claimUploadPut(
    params: ClaimMediaUploadPutParams,
    hooks?: ClaimMediaUploadPutHooks
  ): Promise<ClaimMediaUploadResult> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
      }

      if (existing.status !== 'UPLOAD_INITIATED') {
        throw new MediaAssetStateConflictError(
          `Cannot claim PUT for media asset "${params.assetId}" from status "${existing.status}".`
        );
      }

      if (existing.upload_expires_at <= now) {
        throw new UploadAttemptFencedError(
          `Upload session for media asset "${params.assetId}" expired at ${existing.upload_expires_at}.`
        );
      }

      const nextVersion = (existing.upload_version as number) + 1;
      const stagingKey = `.tmp/${params.workspaceId}/${params.assetId}/v${nextVersion}_${params.uploadAttemptToken}.part`;
      const storageKey = `workspaces/${params.workspaceId}/assets/${params.assetId}/v${nextVersion}_${params.uploadAttemptToken}.bin`;

      const quotaRow = this.sqlite
        .prepare('SELECT active_uploads, max_concurrent_uploads FROM workspace_storage_quotas WHERE workspace_id = ?;')
        .get(params.workspaceId) as { active_uploads: number; max_concurrent_uploads: number } | undefined;
      if (!quotaRow) {
        throw new MissingWorkspaceQuotaError(params.workspaceId);
      }
      if (quotaRow.active_uploads >= quotaRow.max_concurrent_uploads) {
        throw new WorkspaceConcurrentUploadsExceededError(params.workspaceId);
      }

      let assetRes: { changes: number };
      try {
        assetRes = this.sqlite
          .prepare(
            `UPDATE media_assets
             SET status = 'UPLOAD_IN_PROGRESS',
                 storage_state = 'STAGING',
                 upload_slot_held = 1,
                 writer_instance_id = @writerInstanceId,
                 upload_attempt_token = @uploadAttemptToken,
                 upload_version = @nextVersion,
                 active_writer_version = @nextVersion,
                 staging_key = @stagingKey,
                 storage_key = @storageKey,
                 updated_at = @now
             WHERE id = @assetId
               AND workspace_id = @workspaceId
               AND status = 'UPLOAD_INITIATED'
               AND upload_version = @expectedVersion
               AND upload_slot_held = 0
               AND upload_expires_at > @now;`
          )
          .run({
            assetId: params.assetId,
            workspaceId: params.workspaceId,
            writerInstanceId: params.writerInstanceId,
            uploadAttemptToken: params.uploadAttemptToken,
            nextVersion,
            expectedVersion: existing.upload_version,
            stagingKey,
            storageKey,
            now,
          });
      } catch (err: any) {
        if (typeof err?.message === 'string' && err.message.includes('CHECK constraint failed')) {
          throw new WorkspaceConcurrentUploadsExceededError(params.workspaceId);
        }
        throw err;
      }

      if (assetRes.changes !== 1) {
        throw new UploadAttemptFencedError(
          `Concurrent state change or expiry fenced PUT claim for media asset "${params.assetId}".`
        );
      }

      this.insertEventInTx(
        {
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          eventType: 'UPLOAD_CLAIMED',
          actorSubject: params.actorSubject,
          uploadVersion: nextVersion,
          previousStatus: 'UPLOAD_INITIATED',
          newStatus: 'UPLOAD_IN_PROGRESS',
          previousStorageState: 'NONE',
          newStorageState: 'STAGING',
          details: { writerInstanceId: params.writerInstanceId, activeWriterVersion: nextVersion },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;

      const result: ClaimMediaUploadResult = {
        asset: this.mapAssetRow(updated),
        stagingKey,
        storageKey,
        uploadVersion: nextVersion,
      };

      if (hooks?.onClaimedInTx) {
        hooks.onClaimedInTx(result);
      }

      return result;
    });

    return tx.immediate();
  }

  assertUploadAttemptActiveSync(params: {
    assetId: string;
    workspaceId: string;
    uploadAttemptToken: string;
    expectedUploadVersion: number;
  }): void {
    const now = assertValidClock(this.clock);
    const row = this.sqlite
      .prepare(
        `SELECT 1 FROM media_assets
         WHERE id = @assetId
           AND workspace_id = @workspaceId
           AND status = 'UPLOAD_IN_PROGRESS'
           AND storage_state = 'STAGING'
           AND upload_attempt_token = @uploadAttemptToken
           AND upload_version = @expectedUploadVersion
           AND active_writer_version = @expectedUploadVersion
           AND upload_slot_held = 1
           AND upload_expires_at > @now;`
      )
      .get({
        assetId: params.assetId,
        workspaceId: params.workspaceId,
        uploadAttemptToken: params.uploadAttemptToken,
        expectedUploadVersion: params.expectedUploadVersion,
        now,
      });

    if (!row) {
      throw new UploadAttemptFencedError(
        `Pre-rename fence tripped for asset "${params.assetId}" (version=${params.expectedUploadVersion}).`
      );
    }
  }

  async completeUploadPut(params: CompleteMediaUploadPutParams): Promise<MediaAsset> {
    if (!Number.isInteger(params.actualSizeBytes) || params.actualSizeBytes <= 0) {
      throw new MediaAssetStateConflictError('actualSizeBytes must be a positive integer.');
    }

    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
      }

      if (
        existing.status !== 'UPLOAD_IN_PROGRESS' ||
        existing.upload_attempt_token !== params.uploadAttemptToken ||
        existing.upload_version !== params.expectedUploadVersion ||
        existing.upload_slot_held !== 1 ||
        existing.upload_expires_at <= now
      ) {
        throw new UploadAttemptFencedError(
          `Cannot complete upload for asset "${params.assetId}": attempt fenced, expired, or superseded.`
        );
      }

      const quotaRow = this.sqlite
        .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
        .get(params.workspaceId) as any;
      if (!quotaRow) {
        throw new MissingWorkspaceQuotaError(params.workspaceId);
      }

      const originalReservation = existing.quota_reserved_bytes as number;
      if (
        quotaRow.used_bytes + quotaRow.reserved_bytes - originalReservation + params.actualSizeBytes >
        quotaRow.max_total_bytes
      ) {
        throw new WorkspaceStorageQuotaExceededError(params.workspaceId, params.actualSizeBytes);
      }

      const nextVersion = (existing.upload_version as number) + 1;
      const assetRes = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'UPLOAD_COMPLETED',
               storage_state = 'COMMITTED',
               actual_size_bytes = @actualSizeBytes,
               sha256_hex = @sha256Hex,
               detected_mime_type = @detectedMimeType,
               quota_reserved_bytes = 0,
               quota_used_bytes = @actualSizeBytes,
               upload_slot_held = 0,
               writer_instance_id = NULL,
               active_writer_version = NULL,
               upload_version = @nextVersion,
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND status = 'UPLOAD_IN_PROGRESS'
             AND upload_attempt_token = @uploadAttemptToken
             AND upload_version = @expectedUploadVersion
             AND upload_slot_held = 1
             AND upload_expires_at > @now;`
        )
        .run({
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          actualSizeBytes: params.actualSizeBytes,
          sha256Hex: params.sha256Hex,
          detectedMimeType: params.detectedMimeType ?? null,
          nextVersion,
          uploadAttemptToken: params.uploadAttemptToken,
          expectedUploadVersion: params.expectedUploadVersion,
          now,
        });

      if (assetRes.changes !== 1) {
        throw new UploadAttemptFencedError(
          `Upload completion fenced on update for media asset "${params.assetId}".`
        );
      }

      // Migration 63 triggers atomically transfer reserved_bytes -> used_bytes & release active_uploads;
      // enforce net capacity check atomically inside this .immediate() lock without double-counting reservation.
      const quotaAfter = this.sqlite
        .prepare('SELECT used_bytes, reserved_bytes, max_total_bytes FROM workspace_storage_quotas WHERE workspace_id = ?;')
        .get(params.workspaceId) as { used_bytes: number; reserved_bytes: number; max_total_bytes: number };
      if (!quotaAfter || quotaAfter.used_bytes + quotaAfter.reserved_bytes > quotaAfter.max_total_bytes) {
        throw new WorkspaceStorageQuotaExceededError(params.workspaceId, params.actualSizeBytes);
      }

      this.insertEventInTx(
        {
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          eventType: 'UPLOAD_COMPLETED',
          actorSubject: params.actorSubject,
          uploadVersion: nextVersion,
          previousStatus: 'UPLOAD_IN_PROGRESS',
          newStatus: 'UPLOAD_COMPLETED',
          previousStorageState: 'STAGING',
          newStorageState: 'COMMITTED',
          details: { actualSizeBytes: params.actualSizeBytes, originalReservation },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;
      return this.mapAssetRow(updated);
    });

    return tx.immediate();
  }

  async abortUploadPut(params: AbortMediaUploadPutParams): Promise<MediaAsset> {
    if (!params.physicalAbsenceVerified) {
      throw new MediaAssetStateConflictError(
        `Cannot release reservation during PUT abort for asset "${params.assetId}" without verified physical absence.`
      );
    }

    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
      }

      if (
        existing.status !== 'UPLOAD_IN_PROGRESS' ||
        existing.upload_attempt_token !== params.uploadAttemptToken ||
        existing.upload_version !== params.expectedUploadVersion ||
        existing.upload_slot_held !== 1
      ) {
        throw new UploadAttemptFencedError(
          `Cannot abort upload for asset "${params.assetId}": attempt is already fenced or inactive.`
        );
      }

      const originalReservation = existing.quota_reserved_bytes as number;
      const nextVersion = (existing.upload_version as number) + 1;

      const assetRes = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'REJECTED',
               storage_state = 'DELETED',
               quota_reserved_bytes = 0,
               quota_used_bytes = 0,
               upload_slot_held = 0,
               writer_instance_id = NULL,
               active_writer_version = NULL,
               upload_version = @nextVersion,
               rejection_reason = @reason,
               object_deleted_at = @now,
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND status = 'UPLOAD_IN_PROGRESS'
             AND upload_attempt_token = @uploadAttemptToken
             AND upload_version = @expectedUploadVersion
             AND upload_slot_held = 1;`
        )
        .run({
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          nextVersion,
          reason: params.reason,
          uploadAttemptToken: params.uploadAttemptToken,
          expectedUploadVersion: params.expectedUploadVersion,
          now,
        });

      if (assetRes.changes !== 1) {
        throw new UploadAttemptFencedError(`Upload abort fenced for media asset "${params.assetId}".`);
      }

      this.insertEventInTx(
        {
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          eventType: 'UPLOAD_ABORTED_REJECTED',
          actorSubject: params.actorSubject,
          uploadVersion: nextVersion,
          previousStatus: 'UPLOAD_IN_PROGRESS',
          newStatus: 'REJECTED',
          previousStorageState: 'STAGING',
          newStorageState: 'DELETED',
          details: { reason: params.reason, releasedReservedBytes: originalReservation },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;
      return this.mapAssetRow(updated);
    });

    return tx.immediate();
  }

  async transitionCompletedToValidationPending(
    assetId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<MediaAsset> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(assetId, workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(assetId, workspaceId);
      }
      if (existing.status !== 'UPLOAD_COMPLETED') {
        throw new MediaAssetStateConflictError(
          `Cannot transition asset "${assetId}" to VALIDATION_PENDING from status "${existing.status}".`
        );
      }

      const res = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'VALIDATION_PENDING',
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND status = 'UPLOAD_COMPLETED'
             AND storage_state = 'COMMITTED';`
        )
        .run({ assetId, workspaceId, now });

      if (res.changes !== 1) {
        throw new MediaAssetStateConflictError(`Concurrent transition prevented VALIDATION_PENDING for "${assetId}".`);
      }

      this.insertEventInTx(
        {
          assetId,
          workspaceId,
          eventType: 'VALIDATION_QUEUED',
          actorSubject,
          uploadVersion: existing.upload_version,
          previousStatus: 'UPLOAD_COMPLETED',
          newStatus: 'VALIDATION_PENDING',
          previousStorageState: 'COMMITTED',
          newStorageState: 'COMMITTED',
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(assetId, workspaceId) as any;
      return this.mapAssetRow(updated);
    });

    return tx.immediate();
  }

  async markCompletedImageValidated(params: MarkImageValidatedParams): Promise<MediaAsset> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
      }
      if (existing.status !== 'UPLOAD_COMPLETED') {
        throw new MediaAssetStateConflictError(
          `Cannot mark image VALIDATED from status "${existing.status}" for asset "${params.assetId}".`
        );
      }

      const res = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'VALIDATED',
               detected_mime_type = @detectedMimeType,
               metadata_json = @metadataJson,
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND status = 'UPLOAD_COMPLETED'
             AND storage_state = 'COMMITTED';`
        )
        .run({
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          detectedMimeType: params.detectedMimeType,
          metadataJson: JSON.stringify(params.metadata),
          now,
        });

      if (res.changes !== 1) {
        throw new MediaAssetStateConflictError(`Concurrent update prevented image VALIDATED for "${params.assetId}".`);
      }

      this.insertEventInTx(
        {
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          eventType: 'ASSET_VALIDATED',
          actorSubject: params.actorSubject,
          uploadVersion: existing.upload_version,
          previousStatus: 'UPLOAD_COMPLETED',
          newStatus: 'VALIDATED',
          previousStorageState: 'COMMITTED',
          newStorageState: 'COMMITTED',
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;
      return this.mapAssetRow(updated);
    });

    return tx.immediate();
  }

  async markCompletedPostCommitRejected(params: MarkPostCommitRejectedParams): Promise<MediaAsset> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
      }
      if (existing.status !== 'UPLOAD_COMPLETED') {
        throw new MediaAssetStateConflictError(
          `Cannot reject post-commit asset "${params.assetId}" from status "${existing.status}".`
        );
      }

      // Keeps quota_used_bytes intact and marks DELETION_PENDING until storage delete + absence proof
      const res = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'REJECTED',
               storage_state = 'DELETION_PENDING',
               detected_mime_type = COALESCE(@detectedMimeType, detected_mime_type),
               rejection_reason = @reason,
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND status = 'UPLOAD_COMPLETED'
             AND storage_state = 'COMMITTED';`
        )
        .run({
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          detectedMimeType: params.detectedMimeType ?? null,
          reason: params.reason,
          now,
        });

      if (res.changes !== 1) {
        throw new MediaAssetStateConflictError(`Concurrent transition prevented rejection for "${params.assetId}".`);
      }

      this.insertEventInTx(
        {
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          eventType: 'ASSET_REJECTED_DELETION_PENDING',
          actorSubject: params.actorSubject,
          uploadVersion: existing.upload_version,
          previousStatus: 'UPLOAD_COMPLETED',
          newStatus: 'REJECTED',
          previousStorageState: 'COMMITTED',
          newStorageState: 'DELETION_PENDING',
          details: { reason: params.reason },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;
      return this.mapAssetRow(updated);
    });

    return tx.immediate();
  }

  async claimForValidation(
    assetId: string,
    workspaceId: string,
    actorSubject: string,
    options?: { leaseDurationMs?: number | undefined; maxValidationAttempts?: number | undefined }
  ): Promise<MediaAsset | null> {
    const leaseDurationMs = options?.leaseDurationMs ?? DEFAULT_VALIDATION_LEASE_MS;
    const maxAttempts = options?.maxValidationAttempts ?? DEFAULT_VALIDATION_MAX_ATTEMPTS;

    const tx = this.sqlite.transaction((): MediaAsset | null => {
      const now = assertValidClock(this.clock);
      const leaseExpiresAt = new Date(Date.parse(now) + leaseDurationMs).toISOString();

      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(assetId, workspaceId) as any;

      if (!existing) {
        return null;
      }

      const eligiblePending = existing.status === 'VALIDATION_PENDING';
      const eligibleExpiredLease =
        existing.status === 'VALIDATING' &&
        existing.validation_lease_expires_at !== null &&
        existing.validation_lease_expires_at <= now;

      if ((!eligiblePending && !eligibleExpiredLease) || existing.validation_attempts >= maxAttempts) {
        return null;
      }

      const res = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'VALIDATING',
               validation_epoch = validation_epoch + 1,
               validation_attempts = validation_attempts + 1,
               validation_lease_expires_at = @leaseExpiresAt,
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND storage_state = 'COMMITTED'
             AND validation_attempts < @maxAttempts
             AND (
               status = 'VALIDATION_PENDING'
               OR (status = 'VALIDATING' AND validation_lease_expires_at <= @now)
             );`
        )
        .run({ assetId, workspaceId, leaseExpiresAt, maxAttempts, now });

      if (res.changes !== 1) {
        return null;
      }

      this.insertEventInTx(
        {
          assetId,
          workspaceId,
          eventType: 'VALIDATION_CLAIMED',
          actorSubject,
          uploadVersion: existing.upload_version,
          previousStatus: existing.status,
          newStatus: 'VALIDATING',
          previousStorageState: 'COMMITTED',
          newStorageState: 'COMMITTED',
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(assetId, workspaceId) as any;
      return this.mapAssetRow(updated);
    });

    return tx.immediate();
  }

  async finishValidationSuccess(params: FinishAssetValidationSuccessParams): Promise<MediaAsset> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
      }

      const res = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'VALIDATED',
               detected_mime_type = @detectedMimeType,
               metadata_json = @metadataJson,
               validation_lease_expires_at = NULL,
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND status = 'VALIDATING'
             AND storage_state = 'COMMITTED'
             AND validation_epoch = @validationEpoch
             AND validation_lease_expires_at > @now;`
        )
        .run({
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          detectedMimeType: params.detectedMimeType,
          metadataJson: JSON.stringify(params.metadata),
          validationEpoch: params.validationEpoch,
          now,
        });

      if (res.changes !== 1) {
        throw new ValidationLeaseFencedError(
          `Validation success fenced for asset "${params.assetId}" (epoch=${params.validationEpoch}).`
        );
      }

      this.insertEventInTx(
        {
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          eventType: 'ASSET_VALIDATED',
          actorSubject: params.actorSubject,
          uploadVersion: existing.upload_version,
          previousStatus: 'VALIDATING',
          newStatus: 'VALIDATED',
          previousStorageState: 'COMMITTED',
          newStorageState: 'COMMITTED',
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;
      return this.mapAssetRow(updated);
    });

    return tx.immediate();
  }

  async finishValidationFailure(params: FinishAssetValidationFailureParams): Promise<MediaAsset> {
    const maxAttempts = params.maxValidationAttempts ?? DEFAULT_VALIDATION_MAX_ATTEMPTS;

    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
      }

      const shouldRetry =
        params.retryable && (existing.validation_attempts as number) < maxAttempts;

      const nextStatus: MediaAssetStatus = shouldRetry ? 'VALIDATION_PENDING' : 'REJECTED';
      const nextStorageState: MediaAssetStorageState = shouldRetry ? 'COMMITTED' : 'DELETION_PENDING';

      // Never release quota_used_bytes here: physical deletion must succeed first when REJECTED
      const res = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = @nextStatus,
               storage_state = @nextStorageState,
               validation_lease_expires_at = NULL,
               rejection_reason = CASE WHEN @nextStatus = 'REJECTED' THEN @reason ELSE rejection_reason END,
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND status = 'VALIDATING'
             AND storage_state = 'COMMITTED'
             AND validation_epoch = @validationEpoch
             AND validation_lease_expires_at > @now;`
        )
        .run({
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          nextStatus,
          nextStorageState,
          reason: params.reason,
          validationEpoch: params.validationEpoch,
          now,
        });

      if (res.changes !== 1) {
        throw new ValidationLeaseFencedError(
          `Validation failure fenced for asset "${params.assetId}" (epoch=${params.validationEpoch}).`
        );
      }

      this.insertEventInTx(
        {
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          eventType: shouldRetry ? 'VALIDATION_RETRY_WAIT' : 'ASSET_REJECTED_DELETION_PENDING',
          actorSubject: params.actorSubject,
          uploadVersion: existing.upload_version,
          previousStatus: 'VALIDATING',
          newStatus: nextStatus,
          previousStorageState: 'COMMITTED',
          newStorageState: nextStorageState,
          details: { reason: params.reason, retryable: params.retryable },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;
      return this.mapAssetRow(updated);
    });

    return tx.immediate();
  }

  async fenceExpiredUpload(
    assetId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<FencedExpiredUploadResult | null> {
    const tx = this.sqlite.transaction((): FencedExpiredUploadResult | null => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(assetId, workspaceId) as any;

      if (
        !existing ||
        (existing.status !== 'UPLOAD_INITIATED' && existing.status !== 'UPLOAD_IN_PROGRESS') ||
        existing.upload_expires_at > now
      ) {
        return null;
      }

      const preFenceStatus = existing.status as 'UPLOAD_INITIATED' | 'UPLOAD_IN_PROGRESS';
      const preFenceUploadVersion = existing.upload_version as number;
      const uploadAttemptToken = (existing.upload_attempt_token as string | null) ?? null;
      const writerInstanceId = (existing.writer_instance_id as string | null) ?? null;
      const stagingKey = (existing.staging_key as string | null) ?? null;
      const committedKey = (existing.storage_key as string | null) ?? null;
      const wasSlotHeld = (existing.upload_slot_held as number) === 1;
      const nextVersion = preFenceUploadVersion + 1;

      // Preserve active_writer_version (= preFenceUploadVersion if active) and staging_key/storage_key
      // while bumping upload_version to fence any late PUT completion!
      // quota_reserved_bytes remains locked under DELETION_PENDING until storage cleanup verifies absence.
      const assetRes = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'EXPIRED',
               storage_state = 'DELETION_PENDING',
               upload_version = @nextVersion,
               upload_slot_held = 0,
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND status = @preFenceStatus
             AND upload_version = @preFenceUploadVersion
             AND upload_expires_at <= @now;`
        )
        .run({
          assetId,
          workspaceId,
          nextVersion,
          preFenceStatus,
          preFenceUploadVersion,
          now,
        });

      if (assetRes.changes !== 1) {
        return null;
      }

      this.insertEventInTx(
        {
          assetId,
          workspaceId,
          eventType: 'UPLOAD_EXPIRED_FENCED',
          actorSubject,
          uploadVersion: nextVersion,
          previousStatus: preFenceStatus,
          newStatus: 'EXPIRED',
          previousStorageState: existing.storage_state,
          newStorageState: 'DELETION_PENDING',
          details: { preFenceUploadVersion, uploadAttemptToken, slotReleased: wasSlotHeld },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(assetId, workspaceId) as any;

      return {
        asset: this.mapAssetRow(updated),
        preFenceStatus,
        preFenceUploadVersion,
        uploadAttemptToken,
        writerInstanceId,
        stagingKey,
        committedKey,
        quotaReservedBytes: updated.quota_reserved_bytes as number,
        slotReleased: wasSlotHeld,
      };
    });

    return tx.immediate();
  }

  async listExpiredUploadCandidates(limit = 50): Promise<MediaAsset[]> {
    const now = assertValidClock(this.clock);
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM media_assets
         WHERE status IN ('UPLOAD_INITIATED', 'UPLOAD_IN_PROGRESS')
           AND upload_expires_at <= ?
         ORDER BY upload_expires_at ASC
         LIMIT ?;`
      )
      .all(now, limit) as any[];
    return rows.map((r) => this.mapAssetRow(r));
  }

  async listPendingPurgeCandidates(limit = 50): Promise<MediaAsset[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM media_assets
         WHERE storage_state = 'DELETION_PENDING'
         ORDER BY updated_at ASC
         LIMIT ?;`
      )
      .all(limit) as any[];
    return rows.map((r) => this.mapAssetRow(r));
  }

  async listValidationRecoveryCandidates(limit = 50): Promise<MediaAsset[]> {
    const now = assertValidClock(this.clock);
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM media_assets
         WHERE status = 'VALIDATION_PENDING'
            OR (status = 'VALIDATING' AND validation_lease_expires_at IS NOT NULL AND validation_lease_expires_at <= ?)
         ORDER BY updated_at ASC
         LIMIT ?;`
      )
      .all(now, Math.max(1, limit)) as any[];
    return rows.map((r) => this.mapAssetRow(r));
  }

  async requestDeleteAsset(
    assetId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<RequestDeleteAssetResult> {
    const tx = this.sqlite.transaction((): RequestDeleteAssetResult => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(assetId, workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(assetId, workspaceId);
      }

      const status = existing.status as MediaAssetStatus;
      const storageState = existing.storage_state as MediaAssetStorageState;

      // 1. Active in-flight upload or validation states cannot be deleted directly
      if (
        status === 'UPLOAD_INITIATED' ||
        status === 'UPLOAD_IN_PROGRESS' ||
        status === 'UPLOAD_COMPLETED' ||
        status === 'VALIDATION_PENDING' ||
        status === 'VALIDATING'
      ) {
        throw new MediaAssetStateConflictError(
          `Cannot delete media asset "${assetId}" while in active status "${status}".`
        );
      }

      // 2. DELETED + DELETED -> pure idempotent replay
      if (status === 'DELETED' && storageState === 'DELETED') {
        return {
          asset: this.mapAssetRow(existing),
          purgeRequired: false,
          alreadyDeleted: true,
        };
      }

      // 3. DELETION_REQUESTED + DELETION_PENDING -> idempotent pending retry
      if (status === 'DELETION_REQUESTED' && storageState === 'DELETION_PENDING') {
        return {
          asset: this.mapAssetRow(existing),
          purgeRequired: true,
          alreadyDeleted: false,
        };
      }

      // 4. REJECTED + DELETED or EXPIRED + DELETED -> immediate tombstone transition, zero quota/FS change
      if ((status === 'REJECTED' || status === 'EXPIRED') && storageState === 'DELETED') {
        this.sqlite
          .prepare(
            `UPDATE media_assets
             SET status = 'DELETED',
                 object_deleted_at = COALESCE(object_deleted_at, @now),
                 updated_at = @now
             WHERE id = @assetId
               AND workspace_id = @workspaceId
               AND status = @status
               AND storage_state = 'DELETED';`
          )
          .run({ assetId, workspaceId, status, now });

        this.insertEventInTx(
          {
            assetId,
            workspaceId,
            eventType: 'ASSET_TOMBSTONE_DELETED',
            actorSubject,
            uploadVersion: existing.upload_version,
            previousStatus: status,
            newStatus: 'DELETED',
            previousStorageState: 'DELETED',
            newStorageState: 'DELETED',
          },
          now
        );

        const updated = this.sqlite
          .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
          .get(assetId, workspaceId) as any;

        return {
          asset: this.mapAssetRow(updated),
          purgeRequired: false,
          alreadyDeleted: false,
        };
      }

      // 5. VALIDATED + COMMITTED -> check active render job guard & unlink project associations
      if (status === 'VALIDATED') {
        const activeLink = this.sqlite
          .prepare(
            `SELECT vpa.video_project_id
             FROM video_project_assets vpa
             INNER JOIN video_editing_jobs j
               ON j.video_project_id = vpa.video_project_id
              AND j.workspace_id = vpa.workspace_id
             WHERE vpa.asset_id = ?
               AND vpa.workspace_id = ?
               AND j.status IN ('QUEUED', 'RUNNING', 'RETRY_WAIT')
             LIMIT 1;`
          )
          .get(assetId, workspaceId) as { video_project_id: string } | undefined;

        if (activeLink) {
          throw new MediaAssetDeletionBlockedError(assetId, activeLink.video_project_id);
        }

        this.sqlite
          .prepare('DELETE FROM video_project_assets WHERE asset_id = ? AND workspace_id = ?;')
          .run(assetId, workspaceId);
      }

      // 6. VALIDATED+COMMITTED, REJECTED+DELETION_PENDING, or EXPIRED+DELETION_PENDING
      // Keep quota_reserved_bytes / quota_used_bytes held until storage deletion & absence check succeed!
      this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'DELETION_REQUESTED',
               storage_state = 'DELETION_PENDING',
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND status = @status;`
        )
        .run({ assetId, workspaceId, status, now });

      this.insertEventInTx(
        {
          assetId,
          workspaceId,
          eventType: 'DELETION_REQUESTED',
          actorSubject,
          uploadVersion: existing.upload_version,
          previousStatus: status,
          newStatus: 'DELETION_REQUESTED',
          previousStorageState: storageState,
          newStorageState: 'DELETION_PENDING',
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(assetId, workspaceId) as any;

      return {
        asset: this.mapAssetRow(updated),
        purgeRequired: true,
        alreadyDeleted: false,
      };
    });

    return tx.immediate();
  }

  async finalizePurgeAndReleaseQuota(params: FinalizePurgeAndReleaseQuotaParams): Promise<MediaAsset> {
    if (!params.physicalAbsenceVerified) {
      throw new MediaAssetStateConflictError(
        `Cannot release quota for asset "${params.assetId}": physical object absence has not been verified.`
      );
    }

    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;

      if (!existing) {
        throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
      }

      // Idempotent guard: already finalized & zeroed -> never double-decrement
      if (
        existing.storage_state === 'DELETED' &&
        existing.quota_reserved_bytes === 0 &&
        existing.quota_used_bytes === 0
      ) {
        if (existing.status === 'DELETION_REQUESTED') {
          this.sqlite
            .prepare(
              `UPDATE media_assets SET status = 'DELETED', updated_at = @now WHERE id = @assetId AND workspace_id = @workspaceId;`
            )
            .run({ assetId: params.assetId, workspaceId: params.workspaceId, now });
          const repaired = this.sqlite
            .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
            .get(params.assetId, params.workspaceId) as any;
          return this.mapAssetRow(repaired);
        }
        return this.mapAssetRow(existing);
      }

      if (existing.storage_state !== 'DELETION_PENDING') {
        throw new MediaAssetStateConflictError(
          `Cannot finalize purge for asset "${params.assetId}" in storage_state "${existing.storage_state}".`
        );
      }

      const releaseReserved = existing.quota_reserved_bytes as number;
      const releaseUsed = existing.quota_used_bytes as number;
      const prevStatus = existing.status as MediaAssetStatus;
      const nextStatus: MediaAssetStatus =
        prevStatus === 'DELETION_REQUESTED' ? 'DELETED' : prevStatus;

      const assetRes = this.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = @nextStatus,
               storage_state = 'DELETED',
               quota_reserved_bytes = 0,
               quota_used_bytes = 0,
               upload_slot_held = 0,
               writer_instance_id = NULL,
               active_writer_version = NULL,
               object_deleted_at = COALESCE(object_deleted_at, @now),
               updated_at = @now
           WHERE id = @assetId
             AND workspace_id = @workspaceId
             AND storage_state = 'DELETION_PENDING'
             AND quota_reserved_bytes = @releaseReserved
             AND quota_used_bytes = @releaseUsed;`
        )
        .run({
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          nextStatus,
          releaseReserved,
          releaseUsed,
          now,
        });

      if (assetRes.changes !== 1) {
        throw new MediaAssetStateConflictError(
          `Concurrent purge transition detected for asset "${params.assetId}".`
        );
      }

      if (params.beforeQuotaReleaseHook) {
        params.beforeQuotaReleaseHook();
      }

      this.insertEventInTx(
        {
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          eventType: nextStatus === 'DELETED' ? 'ASSET_DELETED' : 'ASSET_OBJECT_PURGED',
          actorSubject: params.actorSubject,
          uploadVersion: existing.upload_version,
          previousStatus: prevStatus,
          newStatus: nextStatus,
          previousStorageState: 'DELETION_PENDING',
          newStorageState: 'DELETED',
          details: { releaseReserved, releaseUsed },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as any;
      return this.mapAssetRow(updated);
    });

    return tx.immediate();
  }

  async getByIdInWorkspace(assetId: string, workspaceId: string): Promise<MediaAsset | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?;')
      .get(assetId, workspaceId) as any;
    return row ? this.mapAssetRow(row) : null;
  }

  async listByWorkspace(workspaceId: string, status?: MediaAssetStatus): Promise<MediaAsset[]> {
    const rows = status
      ? (this.sqlite
          .prepare(
            'SELECT * FROM media_assets WHERE workspace_id = ? AND status = ? ORDER BY created_at DESC;'
          )
          .all(workspaceId, status) as any[])
      : (this.sqlite
          .prepare('SELECT * FROM media_assets WHERE workspace_id = ? ORDER BY created_at DESC;')
          .all(workspaceId) as any[]);
    return rows.map((r) => this.mapAssetRow(r));
  }

  async listEventsByAssetInWorkspace(assetId: string, workspaceId: string): Promise<MediaAssetEvent[]> {
    const rows = this.sqlite
      .prepare(
        'SELECT * FROM media_asset_events WHERE asset_id = ? AND workspace_id = ? ORDER BY created_at ASC;'
      )
      .all(assetId, workspaceId) as any[];
    return rows.map((r) => this.mapEventRow(r));
  }

  async linkAssetToProject(params: {
    videoProjectId: string;
    assetId: string;
    workspaceId: string;
    role?: ProjectAssetRole | undefined;
    sortOrder?: number | undefined;
  }): Promise<VideoProjectAsset> {
    const role = params.role ?? 'SOURCE';
    const sortOrder = params.sortOrder ?? 0;

    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const project = this.sqlite
        .prepare('SELECT id, status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.videoProjectId, params.workspaceId) as { id: string; status: string } | undefined;

      if (!project) {
        throw new VideoProjectNotFoundError(params.videoProjectId, params.workspaceId);
      }
      if (project.status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError(
          `Cannot link asset to archived video project "${params.videoProjectId}".`
        );
      }

      const asset = this.sqlite
        .prepare('SELECT id, status, storage_state FROM media_assets WHERE id = ? AND workspace_id = ?;')
        .get(params.assetId, params.workspaceId) as
        | { id: string; status: MediaAssetStatus; storage_state: MediaAssetStorageState }
        | undefined;

      if (!asset) {
        throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
      }
      if (asset.status !== 'VALIDATED' || asset.storage_state !== 'COMMITTED') {
        throw new MediaAssetStateConflictError(
          `Cannot link asset "${params.assetId}" in status "${asset.status}" / storage_state "${asset.storage_state}"; asset must be VALIDATED and COMMITTED.`
        );
      }

      this.sqlite
        .prepare(
          `INSERT INTO video_project_assets (
            video_project_id, asset_id, workspace_id, role, sort_order, created_at
          ) VALUES (@videoProjectId, @assetId, @workspaceId, @role, @sortOrder, @now)
          ON CONFLICT (video_project_id, asset_id) DO UPDATE SET
            role = excluded.role,
            sort_order = excluded.sort_order;`
        )
        .run({
          videoProjectId: params.videoProjectId,
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          role,
          sortOrder,
          now,
        });

      const linkRow = this.sqlite
        .prepare(
          'SELECT * FROM video_project_assets WHERE video_project_id = ? AND asset_id = ? AND workspace_id = ?;'
        )
        .get(params.videoProjectId, params.assetId, params.workspaceId) as any;

      return this.mapProjectAssetRow(linkRow);
    });

    return tx.immediate();
  }

  async unlinkAssetFromProject(params: {
    videoProjectId: string;
    assetId: string;
    workspaceId: string;
  }): Promise<boolean> {
    const tx = this.sqlite.transaction(() => {
      const res = this.sqlite
        .prepare(
          'DELETE FROM video_project_assets WHERE video_project_id = ? AND asset_id = ? AND workspace_id = ?;'
        )
        .run(params.videoProjectId, params.assetId, params.workspaceId);
      return res.changes > 0;
    });
    return tx.immediate();
  }

  async listAssetsByProject(
    videoProjectId: string,
    workspaceId: string
  ): Promise<Array<VideoProjectAsset & { asset: MediaAsset }>> {
    const rows = this.sqlite
      .prepare(
        `SELECT vpa.*, ma.id AS ma_id, ma.workspace_id AS ma_workspace_id, ma.status AS ma_status,
                ma.storage_state AS ma_storage_state, ma.media_kind AS ma_media_kind,
                ma.original_filename AS ma_original_filename, ma.declared_mime_type AS ma_declared_mime_type,
                ma.detected_mime_type AS ma_detected_mime_type, ma.staging_key AS ma_staging_key,
                ma.storage_key AS ma_storage_key, ma.sha256_hex AS ma_sha256_hex,
                ma.expected_size_bytes AS ma_expected_size_bytes, ma.actual_size_bytes AS ma_actual_size_bytes,
                ma.quota_reserved_bytes AS ma_quota_reserved_bytes, ma.quota_used_bytes AS ma_quota_used_bytes,
                ma.upload_slot_held AS ma_upload_slot_held, ma.idempotency_key AS ma_idempotency_key,
                ma.request_hash AS ma_request_hash, ma.writer_instance_id AS ma_writer_instance_id,
                ma.upload_attempt_token AS ma_upload_attempt_token, ma.upload_version AS ma_upload_version,
                ma.active_writer_version AS ma_active_writer_version, ma.upload_expires_at AS ma_upload_expires_at,
                ma.validation_epoch AS ma_validation_epoch, ma.validation_attempts AS ma_validation_attempts,
                ma.validation_lease_expires_at AS ma_validation_lease_expires_at,
                ma.metadata_json AS ma_metadata_json, ma.rejection_reason AS ma_rejection_reason,
                ma.object_deleted_at AS ma_object_deleted_at, ma.created_by AS ma_created_by,
                ma.created_at AS ma_created_at, ma.updated_at AS ma_updated_at
         FROM video_project_assets vpa
         INNER JOIN media_assets ma
           ON ma.id = vpa.asset_id AND ma.workspace_id = vpa.workspace_id
         WHERE vpa.video_project_id = ? AND vpa.workspace_id = ?
         ORDER BY vpa.sort_order ASC, vpa.created_at ASC;`
      )
      .all(videoProjectId, workspaceId) as any[];

    return rows.map((row) => ({
      ...this.mapProjectAssetRow(row),
      asset: this.mapAssetRow({
        id: row.ma_id,
        workspace_id: row.ma_workspace_id,
        status: row.ma_status,
        storage_state: row.ma_storage_state,
        media_kind: row.ma_media_kind,
        original_filename: row.ma_original_filename,
        declared_mime_type: row.ma_declared_mime_type,
        detected_mime_type: row.ma_detected_mime_type,
        staging_key: row.ma_staging_key,
        storage_key: row.ma_storage_key,
        sha256_hex: row.ma_sha256_hex,
        expected_size_bytes: row.ma_expected_size_bytes,
        actual_size_bytes: row.ma_actual_size_bytes,
        quota_reserved_bytes: row.ma_quota_reserved_bytes,
        quota_used_bytes: row.ma_quota_used_bytes,
        upload_slot_held: row.ma_upload_slot_held,
        idempotency_key: row.ma_idempotency_key,
        request_hash: row.ma_request_hash,
        writer_instance_id: row.ma_writer_instance_id,
        upload_attempt_token: row.ma_upload_attempt_token,
        upload_version: row.ma_upload_version,
        active_writer_version: row.ma_active_writer_version,
        upload_expires_at: row.ma_upload_expires_at,
        validation_epoch: row.ma_validation_epoch,
        validation_attempts: row.ma_validation_attempts,
        validation_lease_expires_at: row.ma_validation_lease_expires_at,
        metadata_json: row.ma_metadata_json,
        rejection_reason: row.ma_rejection_reason,
        object_deleted_at: row.ma_object_deleted_at,
        created_by: row.ma_created_by,
        created_at: row.ma_created_at,
        updated_at: row.ma_updated_at,
      }),
    }));
  }

  private insertEventInTx(
    params: {
      id?: string | undefined;
      assetId: string;
      workspaceId: string;
      eventType: string;
      actorSubject: string;
      uploadVersion: number;
      previousStatus: MediaAssetStatus | null;
      newStatus: MediaAssetStatus;
      previousStorageState: MediaAssetStorageState | null;
      newStorageState: MediaAssetStorageState;
      details?: Record<string, unknown> | undefined;
    },
    now: string
  ): void {
    const eventId = params.id || `maevt_${crypto.randomUUID()}`;
    this.sqlite
      .prepare(
        `INSERT INTO media_asset_events (
          id, asset_id, workspace_id, event_type, actor_subject, upload_version,
          previous_status, new_status, previous_storage_state, new_storage_state, details_json, created_at
        ) VALUES (
          @id, @assetId, @workspaceId, @eventType, @actorSubject, @uploadVersion,
          @previousStatus, @newStatus, @previousStorageState, @newStorageState, @detailsJson, @now
        );`
      )
      .run({
        id: eventId,
        assetId: params.assetId,
        workspaceId: params.workspaceId,
        eventType: params.eventType,
        actorSubject: params.actorSubject,
        uploadVersion: params.uploadVersion,
        previousStatus: params.previousStatus,
        newStatus: params.newStatus,
        previousStorageState: params.previousStorageState,
        newStorageState: params.newStorageState,
        detailsJson: params.details ? JSON.stringify(params.details) : null,
        now,
      });
  }

  private mapQuotaRow(row: any): WorkspaceStorageQuota {
    return {
      workspaceId: row.workspace_id,
      maxTotalBytes: row.max_total_bytes,
      usedBytes: row.used_bytes,
      reservedBytes: row.reserved_bytes,
      maxConcurrentUploads: row.max_concurrent_uploads,
      activeUploads: row.active_uploads,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapAssetRow(row: any): MediaAsset {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      status: row.status,
      storageState: row.storage_state,
      mediaKind: row.media_kind,
      originalFilename: row.original_filename,
      declaredMimeType: row.declared_mime_type,
      detectedMimeType: row.detected_mime_type ?? null,
      stagingKey: row.staging_key ?? null,
      storageKey: row.storage_key ?? null,
      sha256Hex: row.sha256_hex ?? null,
      expectedSizeBytes: row.expected_size_bytes,
      actualSizeBytes: row.actual_size_bytes ?? null,
      quotaReservedBytes: row.quota_reserved_bytes,
      quotaUsedBytes: row.quota_used_bytes,
      uploadSlotHeld: row.upload_slot_held as 0 | 1,
      idempotencyKey: row.idempotency_key,
      requestHash: row.request_hash,
      writerInstanceId: row.writer_instance_id ?? null,
      uploadAttemptToken: row.upload_attempt_token ?? null,
      uploadVersion: row.upload_version,
      activeWriterVersion: row.active_writer_version ?? null,
      uploadExpiresAt: row.upload_expires_at,
      validationEpoch: row.validation_epoch,
      validationAttempts: row.validation_attempts,
      validationLeaseExpiresAt: row.validation_lease_expires_at ?? null,
      metadataJson: row.metadata_json ? (JSON.parse(row.metadata_json) as VerifiedMediaMetadata) : null,
      rejectionReason: row.rejection_reason ?? null,
      objectDeletedAt: row.object_deleted_at ?? null,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapProjectAssetRow(row: any): VideoProjectAsset {
    return {
      videoProjectId: row.video_project_id,
      assetId: row.asset_id,
      workspaceId: row.workspace_id,
      role: row.role,
      sortOrder: row.sort_order,
      createdAt: row.created_at,
    };
  }

  private mapEventRow(row: any): MediaAssetEvent {
    return {
      id: row.id,
      assetId: row.asset_id,
      workspaceId: row.workspace_id,
      eventType: row.event_type,
      actorSubject: row.actor_subject,
      uploadVersion: row.upload_version,
      previousStatus: row.previous_status ?? null,
      newStatus: row.new_status,
      previousStorageState: row.previous_storage_state ?? null,
      newStorageState: row.new_storage_state,
      detailsJson: row.details_json ? JSON.parse(row.details_json) : null,
      createdAt: row.created_at,
    };
  }
}
