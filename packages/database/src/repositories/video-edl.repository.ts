import crypto from 'node:crypto';
import type { VideoEdlV1, VideoProjectEdlRecord, VideoRenderOutput } from '@infloura/schemas';
import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  AbortRenderOutputParams,
  CommitRenderOutputParams,
  IVideoEdlRepository,
  IVideoRenderOutputRepository,
  RequestDeleteRenderOutputResult,
  ReserveRenderOutputParams,
  SaveProjectEdlParams,
  VideoEdlClockFn,
} from '../interfaces/video-edl.interface.js';
import {
  MissingWorkspaceQuotaError,
  WorkspaceStorageQuotaExceededError,
} from './media-asset.repository.js';
import { VideoProjectNotFoundError } from './video-editing.repository.js';

export class VideoEdlRevisionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoEdlRevisionConflictError';
  }
}

export class VideoEdlAssetValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoEdlAssetValidationError';
  }
}

export class VideoRenderOutputNotFoundError extends Error {
  constructor(outputId: string, workspaceId: string) {
    super(`Video render output "${outputId}" not found in workspace "${workspaceId}".`);
    this.name = 'VideoRenderOutputNotFoundError';
  }
}

export class VideoRenderOutputFencedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoRenderOutputFencedError';
  }
}

export class VideoRenderOutputStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoRenderOutputStateConflictError';
  }
}

function resolveSqlite(dbOrInstance: DatabaseInstance | SqliteDatabase): SqliteDatabase {
  return 'sqlite' in dbOrInstance ? dbOrInstance.sqlite : dbOrInstance;
}

function assertValidClock(clock: VideoEdlClockFn): string {
  const ts = clock();
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid clock timestamp "${ts}"`);
  }
  return new Date(parsed).toISOString();
}

function sortJsonCanonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonCanonical);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = sortJsonCanonical((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

export function computeCanonicalEdlHash(edl: VideoEdlV1): string {
  const canonical = JSON.stringify(sortJsonCanonical(edl));
  return crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex');
}

export class SqliteVideoEdlRepository implements IVideoEdlRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: VideoEdlClockFn;

  constructor(
    dbOrInstance: DatabaseInstance | SqliteDatabase,
    options?: { clock?: VideoEdlClockFn | undefined }
  ) {
    this.sqlite = resolveSqlite(dbOrInstance);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  private mapRow(row: any): VideoProjectEdlRecord {
    return {
      id: row.id,
      videoProjectId: row.video_project_id,
      workspaceId: row.workspace_id,
      revision: row.revision,
      isCurrent: row.is_current === 1,
      edlJson: JSON.parse(row.edl_json),
      edlHash: row.edl_hash,
      createdBy: row.created_by,
      createdAt: row.created_at,
    };
  }

  async saveRevision(params: SaveProjectEdlParams): Promise<VideoProjectEdlRecord> {
    const tx = this.sqlite.transaction((): VideoProjectEdlRecord => {
      const now = assertValidClock(this.clock);

      const project = this.sqlite
        .prepare('SELECT id, workspace_id, status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.videoProjectId, params.workspaceId) as
        | { id: string; workspace_id: string; status: string }
        | undefined;

      if (!project) {
        throw new VideoProjectNotFoundError(params.videoProjectId, params.workspaceId);
      }
      if (project.status === 'ARCHIVED') {
        throw new VideoEdlRevisionConflictError(
          `Cannot save EDL for archived project "${params.videoProjectId}".`
        );
      }
      if (params.edl.projectId !== params.videoProjectId || params.edl.workspaceId !== params.workspaceId) {
        throw new VideoEdlAssetValidationError(
          'EDL projectId and workspaceId must match the target project and workspace.'
        );
      }

      const currentRow = this.sqlite
        .prepare(
          'SELECT revision FROM video_project_edls WHERE video_project_id = ? AND workspace_id = ? AND is_current = 1;'
        )
        .get(params.videoProjectId, params.workspaceId) as { revision: number } | undefined;

      const currentRevision = currentRow?.revision ?? 0;
      if (params.expectedRevision !== undefined && params.expectedRevision !== currentRevision) {
        throw new VideoEdlRevisionConflictError(
          `EDL revision conflict: expected ${params.expectedRevision}, current is ${currentRevision}.`
        );
      }

      const nextRevision = currentRevision + 1;
      if (params.edl.edlRevision !== nextRevision) {
        throw new VideoEdlRevisionConflictError(
          `EDL edlRevision (${params.edl.edlRevision}) must equal next revision (${nextRevision}).`
        );
      }

      // Verify all referenced assetIds exist in workspace, are linked to project, and are VALIDATED + COMMITTED
      const referencedAssetIds = new Set<string>();
      for (const clip of params.edl.videoClips) {
        referencedAssetIds.add(clip.assetId);
      }
      for (const track of params.edl.audioTracks) {
        referencedAssetIds.add(track.assetId);
      }
      if (params.edl.subtitles.enabled && params.edl.subtitles.source?.kind === 'ASSET') {
        referencedAssetIds.add(params.edl.subtitles.source.assetId);
      }

      for (const assetId of referencedAssetIds) {
        const linked = this.sqlite
          .prepare(
            `SELECT ma.status, ma.storage_state
             FROM video_project_assets vpa
             INNER JOIN media_assets ma
               ON ma.id = vpa.asset_id AND ma.workspace_id = vpa.workspace_id
             WHERE vpa.video_project_id = ?
               AND vpa.asset_id = ?
               AND vpa.workspace_id = ?;`
          )
          .get(params.videoProjectId, assetId, params.workspaceId) as
          | { status: string; storage_state: string }
          | undefined;

        if (!linked) {
          throw new VideoEdlAssetValidationError(
            `Referenced asset "${assetId}" is not linked to project "${params.videoProjectId}" in workspace "${params.workspaceId}".`
          );
        }
        if (linked.status !== 'VALIDATED' || linked.storage_state !== 'COMMITTED') {
          throw new VideoEdlAssetValidationError(
            `Referenced asset "${assetId}" must be VALIDATED + COMMITTED (got ${linked.status}/${linked.storage_state}).`
          );
        }
      }

      if (currentRevision > 0) {
        this.sqlite
          .prepare(
            'UPDATE video_project_edls SET is_current = 0 WHERE video_project_id = ? AND workspace_id = ? AND is_current = 1;'
          )
          .run(params.videoProjectId, params.workspaceId);
      }

      const id = `vedl_${crypto.randomUUID()}`;
      const edlHash = computeCanonicalEdlHash(params.edl);
      const edlJsonStr = JSON.stringify(params.edl);

      this.sqlite
        .prepare(
          `INSERT INTO video_project_edls (
             id, video_project_id, workspace_id, revision, is_current, edl_json, edl_hash, created_by, created_at
           ) VALUES (
             @id, @videoProjectId, @workspaceId, @revision, 1, @edlJson, @edlHash, @createdBy, @now
           );`
        )
        .run({
          id,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          revision: nextRevision,
          edlJson: edlJsonStr,
          edlHash,
          createdBy: params.createdBy,
          now,
        });

      const inserted = this.sqlite
        .prepare('SELECT * FROM video_project_edls WHERE id = ?;')
        .get(id);
      return this.mapRow(inserted);
    });

    return tx.immediate();
  }

  async getCurrentRevision(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoProjectEdlRecord | null> {
    const row = this.sqlite
      .prepare(
        'SELECT * FROM video_project_edls WHERE video_project_id = ? AND workspace_id = ? AND is_current = 1;'
      )
      .get(videoProjectId, workspaceId);
    return row ? this.mapRow(row) : null;
  }

  async getRevision(
    videoProjectId: string,
    workspaceId: string,
    revision: number
  ): Promise<VideoProjectEdlRecord | null> {
    const row = this.sqlite
      .prepare(
        'SELECT * FROM video_project_edls WHERE video_project_id = ? AND workspace_id = ? AND revision = ?;'
      )
      .get(videoProjectId, workspaceId, revision);
    return row ? this.mapRow(row) : null;
  }

  async listRevisions(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoProjectEdlRecord[]> {
    const rows = this.sqlite
      .prepare(
        'SELECT * FROM video_project_edls WHERE video_project_id = ? AND workspace_id = ? ORDER BY revision DESC;'
      )
      .all(videoProjectId, workspaceId);
    return rows.map((r) => this.mapRow(r));
  }
}

export class SqliteVideoRenderOutputRepository implements IVideoRenderOutputRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: VideoEdlClockFn;

  constructor(
    dbOrInstance: DatabaseInstance | SqliteDatabase,
    options?: { clock?: VideoEdlClockFn | undefined }
  ) {
    this.sqlite = resolveSqlite(dbOrInstance);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  private mapRow(row: any): VideoRenderOutput {
    return {
      id: row.id,
      videoProjectId: row.video_project_id,
      videoEditingJobId: row.video_editing_job_id,
      workspaceId: row.workspace_id,
      edlRevision: row.edl_revision,
      compilerVersion: row.compiler_version,
      compilerPlanHash: row.compiler_plan_hash,
      status: row.status,
      storageKey: row.storage_key ?? null,
      stagingKey: row.staging_key ?? null,
      leaseEpoch: row.lease_epoch,
      attemptNumber: row.attempt_number,
      quotaReservedBytes: row.quota_reserved_bytes,
      quotaUsedBytes: row.quota_used_bytes,
      fileSizeBytes: row.file_size_bytes ?? null,
      sha256Hex: row.sha256_hex ?? null,
      durationMs: row.duration_ms ?? null,
      width: row.width ?? null,
      height: row.height ?? null,
      fps: row.fps ?? null,
      videoCodec: row.video_codec ?? null,
      audioCodec: row.audio_codec ?? null,
      objectDeletedAt: row.object_deleted_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async reserveStagingOutput(params: ReserveRenderOutputParams): Promise<VideoRenderOutput> {
    const tx = this.sqlite.transaction((): VideoRenderOutput => {
      const now = assertValidClock(this.clock);
      if (params.estimatedBytes <= 0) {
        throw new Error('estimatedBytes must be positive');
      }

      const existing = this.sqlite
        .prepare(
          `SELECT * FROM video_render_outputs
           WHERE video_editing_job_id = ? AND lease_epoch = ? AND attempt_number = ? AND workspace_id = ?;`
        )
        .get(params.videoEditingJobId, params.leaseEpoch, params.attemptNumber, params.workspaceId);
      if (existing) {
        return this.mapRow(existing);
      }

      const quota = this.sqlite
        .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
        .get(params.workspaceId) as any;

      if (!quota) {
        throw new MissingWorkspaceQuotaError(params.workspaceId);
      }

      const available = quota.max_total_bytes - (quota.used_bytes + quota.reserved_bytes);
      if (available < params.estimatedBytes) {
        throw new WorkspaceStorageQuotaExceededError(
          params.workspaceId,
          params.estimatedBytes
        );
      }

      const id = params.id ?? `vro_${crypto.randomUUID()}`;
      this.sqlite
        .prepare(
          `INSERT INTO video_render_outputs (
             id, video_project_id, video_editing_job_id, workspace_id, edl_revision,
             compiler_version, compiler_plan_hash, status, storage_key, staging_key,
             lease_epoch, attempt_number, quota_reserved_bytes, quota_used_bytes,
             created_at, updated_at
           ) VALUES (
             @id, @videoProjectId, @videoEditingJobId, @workspaceId, @edlRevision,
             @compilerVersion, @compilerPlanHash, 'STAGING', @storageKey, @stagingKey,
             @leaseEpoch, @attemptNumber, @estimatedBytes, 0,
             @now, @now
           );`
        )
        .run({
          id,
          videoProjectId: params.videoProjectId,
          videoEditingJobId: params.videoEditingJobId,
          workspaceId: params.workspaceId,
          edlRevision: params.edlRevision,
          compilerVersion: params.compilerVersion,
          compilerPlanHash: params.compilerPlanHash,
          storageKey: params.storageKey,
          stagingKey: params.stagingKey,
          leaseEpoch: params.leaseEpoch,
          attemptNumber: params.attemptNumber,
          estimatedBytes: params.estimatedBytes,
          now,
        });

      const inserted = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ?;')
        .get(id);
      return this.mapRow(inserted);
    });

    return tx.immediate();
  }

  async commitRenderOutput(params: CommitRenderOutputParams): Promise<VideoRenderOutput> {
    const tx = this.sqlite.transaction((): VideoRenderOutput => {
      const now = assertValidClock(this.clock);

      const job = this.sqlite
        .prepare('SELECT status, lease_epoch FROM video_editing_jobs WHERE id = ? AND workspace_id = ?;')
        .get(params.videoEditingJobId, params.workspaceId) as
        | { status: string; lease_epoch: number }
        | undefined;

      if (!job || job.status !== 'RUNNING' || job.lease_epoch !== params.expectedLeaseEpoch) {
        throw new VideoRenderOutputFencedError(
          `Cannot commit render output "${params.outputId}": job "${params.videoEditingJobId}" lease epoch fenced or not RUNNING.`
        );
      }

      const existing = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ? AND workspace_id = ?;')
        .get(params.outputId, params.workspaceId) as any;

      if (!existing) {
        throw new VideoRenderOutputNotFoundError(params.outputId, params.workspaceId);
      }
      if (existing.status !== 'STAGING' || existing.lease_epoch !== params.expectedLeaseEpoch) {
        throw new VideoRenderOutputFencedError(
          `Render output "${params.outputId}" is not in STAGING for lease_epoch=${params.expectedLeaseEpoch}.`
        );
      }

      const quota = this.sqlite
        .prepare('SELECT * FROM workspace_storage_quotas WHERE workspace_id = ?;')
        .get(params.workspaceId) as any;

      if (!quota) {
        throw new MissingWorkspaceQuotaError(params.workspaceId);
      }

      const netDelta = params.fileSizeBytes - existing.quota_reserved_bytes;
      const available = quota.max_total_bytes - (quota.used_bytes + quota.reserved_bytes);
      if (netDelta > available) {
        throw new WorkspaceStorageQuotaExceededError(
          params.workspaceId,
          params.fileSizeBytes
        );
      }

      this.sqlite
        .prepare(
          `UPDATE video_render_outputs
           SET status = 'COMMITTED',
               staging_key = NULL,
               quota_reserved_bytes = 0,
               quota_used_bytes = @fileSizeBytes,
               file_size_bytes = @fileSizeBytes,
               sha256_hex = @sha256Hex,
               duration_ms = @durationMs,
               width = @width,
               height = @height,
               fps = @fps,
               video_codec = @videoCodec,
               audio_codec = @audioCodec,
               updated_at = @now
           WHERE id = @outputId
             AND workspace_id = @workspaceId
             AND status = 'STAGING'
             AND lease_epoch = @expectedLeaseEpoch;`
        )
        .run({
          outputId: params.outputId,
          workspaceId: params.workspaceId,
          expectedLeaseEpoch: params.expectedLeaseEpoch,
          fileSizeBytes: params.fileSizeBytes,
          sha256Hex: params.sha256Hex,
          durationMs: params.durationMs,
          width: params.width,
          height: params.height,
          fps: params.fps,
          videoCodec: params.videoCodec,
          audioCodec: params.audioCodec,
          now,
        });

      const updated = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ?;')
        .get(params.outputId);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async abortStagingOutput(params: AbortRenderOutputParams): Promise<VideoRenderOutput> {
    const tx = this.sqlite.transaction((): VideoRenderOutput => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ? AND workspace_id = ?;')
        .get(params.outputId, params.workspaceId) as any;

      if (!existing) {
        throw new VideoRenderOutputNotFoundError(params.outputId, params.workspaceId);
      }
      if (existing.status === 'FAILED' || existing.status === 'DELETED') {
        return this.mapRow(existing);
      }
      if (existing.status !== 'STAGING') {
        throw new VideoRenderOutputStateConflictError(
          `Cannot abort render output "${params.outputId}" from status "${existing.status}".`
        );
      }

      if (params.physicalAbsenceVerified) {
        this.sqlite
          .prepare(
            `UPDATE video_render_outputs
             SET status = 'FAILED',
                 quota_reserved_bytes = 0,
                 quota_used_bytes = 0,
                 object_deleted_at = @now,
                 updated_at = @now
             WHERE id = @outputId AND workspace_id = @workspaceId AND status = 'STAGING';`
          )
          .run({ outputId: params.outputId, workspaceId: params.workspaceId, now });
      } else {
        this.sqlite
          .prepare(
            `UPDATE video_render_outputs
             SET status = 'DELETION_PENDING',
                 updated_at = @now
             WHERE id = @outputId AND workspace_id = @workspaceId AND status = 'STAGING';`
          )
          .run({ outputId: params.outputId, workspaceId: params.workspaceId, now });
      }

      const updated = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ?;')
        .get(params.outputId);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async requestDeleteOutput(
    outputId: string,
    workspaceId: string
  ): Promise<RequestDeleteRenderOutputResult> {
    const tx = this.sqlite.transaction((): RequestDeleteRenderOutputResult => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ? AND workspace_id = ?;')
        .get(outputId, workspaceId) as any;

      if (!existing) {
        throw new VideoRenderOutputNotFoundError(outputId, workspaceId);
      }

      if (existing.status === 'DELETED' || existing.status === 'FAILED') {
        return { output: this.mapRow(existing), purgeRequired: false, alreadyDeleted: true };
      }
      if (existing.status === 'DELETION_PENDING') {
        return { output: this.mapRow(existing), purgeRequired: true, alreadyDeleted: false };
      }

      this.sqlite
        .prepare(
          `UPDATE video_render_outputs
           SET status = 'DELETION_PENDING',
               updated_at = @now
           WHERE id = @outputId AND workspace_id = @workspaceId;`
        )
        .run({ outputId, workspaceId, now });

      const updated = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ?;')
        .get(outputId);
      return { output: this.mapRow(updated), purgeRequired: true, alreadyDeleted: false };
    });

    return tx.immediate();
  }

  async finalizePurgeAndReleaseQuota(params: {
    outputId: string;
    workspaceId: string;
    physicalAbsenceVerified: boolean;
  }): Promise<VideoRenderOutput> {
    if (!params.physicalAbsenceVerified) {
      throw new Error('Cannot release render output quota before physical absence is verified.');
    }

    const tx = this.sqlite.transaction((): VideoRenderOutput => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ? AND workspace_id = ?;')
        .get(params.outputId, params.workspaceId) as any;

      if (!existing) {
        throw new VideoRenderOutputNotFoundError(params.outputId, params.workspaceId);
      }
      if (existing.status === 'DELETED') {
        return this.mapRow(existing);
      }
      if (existing.status !== 'DELETION_PENDING') {
        throw new VideoRenderOutputStateConflictError(
          `Cannot finalize purge for render output "${params.outputId}" in status "${existing.status}".`
        );
      }

      this.sqlite
        .prepare(
          `UPDATE video_render_outputs
           SET status = 'DELETED',
               quota_reserved_bytes = 0,
               quota_used_bytes = 0,
               object_deleted_at = COALESCE(object_deleted_at, @now),
               updated_at = @now
           WHERE id = @outputId AND workspace_id = @workspaceId AND status = 'DELETION_PENDING';`
        )
        .run({ outputId: params.outputId, workspaceId: params.workspaceId, now });

      const updated = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ?;')
        .get(params.outputId);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async getByIdInWorkspace(
    outputId: string,
    workspaceId: string
  ): Promise<VideoRenderOutput | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM video_render_outputs WHERE id = ? AND workspace_id = ?;')
      .get(outputId, workspaceId);
    return row ? this.mapRow(row) : null;
  }

  async listByProject(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoRenderOutput[]> {
    const rows = this.sqlite
      .prepare(
        'SELECT * FROM video_render_outputs WHERE video_project_id = ? AND workspace_id = ? ORDER BY created_at DESC;'
      )
      .all(videoProjectId, workspaceId);
    return rows.map((r) => this.mapRow(r));
  }

  async listPendingPurges(limit = 50): Promise<VideoRenderOutput[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM video_render_outputs
         WHERE status = 'DELETION_PENDING'
         ORDER BY updated_at ASC
         LIMIT ?;`
      )
      .all(Math.max(1, limit));
    return rows.map((r) => this.mapRow(r));
  }

  async listAbandonedStagingCandidates(limit = 50): Promise<VideoRenderOutput[]> {
    const now = assertValidClock(this.clock);
    const rows = this.sqlite
      .prepare(
        `SELECT vro.*
         FROM video_render_outputs vro
         INNER JOIN video_editing_jobs j
           ON j.id = vro.video_editing_job_id
          AND j.workspace_id = vro.workspace_id
         WHERE vro.status = 'STAGING'
           AND (
             j.status != 'RUNNING'
             OR j.lease_epoch != vro.lease_epoch
             OR (j.status = 'RUNNING' AND j.lease_expires_at IS NOT NULL AND j.lease_expires_at <= ?)
           )
         ORDER BY vro.updated_at ASC
         LIMIT ?;`
      )
      .all(now, Math.max(1, limit));
    return rows.map((r) => this.mapRow(r));
  }

  async fenceAbandonedStagingOutput(
    outputId: string,
    workspaceId: string,
    expectedLeaseEpoch: number
  ): Promise<VideoRenderOutput | null> {
    const tx = this.sqlite.transaction((): VideoRenderOutput | null => {
      const now = assertValidClock(this.clock);
      const row = this.sqlite
        .prepare(
          `SELECT vro.*, j.status AS job_status, j.lease_epoch AS job_lease_epoch, j.lease_expires_at AS job_lease_expires_at
           FROM video_render_outputs vro
           INNER JOIN video_editing_jobs j
             ON j.id = vro.video_editing_job_id
            AND j.workspace_id = vro.workspace_id
           WHERE vro.id = ? AND vro.workspace_id = ?;`
        )
        .get(outputId, workspaceId) as any;

      if (!row || row.status !== 'STAGING' || row.lease_epoch !== expectedLeaseEpoch) {
        return null;
      }

      const isActiveLease =
        row.job_status === 'RUNNING' &&
        row.job_lease_epoch === row.lease_epoch &&
        (row.job_lease_expires_at === null || row.job_lease_expires_at > now);

      if (isActiveLease) {
        return null;
      }

      const res = this.sqlite
        .prepare(
          `UPDATE video_render_outputs
           SET status = 'DELETION_PENDING',
               updated_at = @now
           WHERE id = @outputId
             AND workspace_id = @workspaceId
             AND status = 'STAGING'
             AND lease_epoch = @expectedLeaseEpoch;`
        )
        .run({ outputId, workspaceId, expectedLeaseEpoch, now });

      if (res.changes === 0) {
        return null;
      }

      const updated = this.sqlite
        .prepare('SELECT * FROM video_render_outputs WHERE id = ?;')
        .get(outputId);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }
}
