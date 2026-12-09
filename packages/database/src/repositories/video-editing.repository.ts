import crypto from 'node:crypto';
import {
  isCanonicalUtcTimestamp,
  type VideoProject,
  type VideoProjectStatus,
  type VideoEditingJob,
  type VideoEditingJobEvent,
} from '@infloura/schemas';
import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  ClockFn,
  CreateVideoProjectParams,
  UpdateVideoProjectParams,
  CreateVideoEditingJobParams,
  CreateVideoEditingJobResult,
  RecordVideoJobEventParams,
  WorkspaceMembershipRecord,
  IWorkspaceMembershipRepository,
  IVideoProjectRepository,
  IVideoEditingJobRepository,
} from '../interfaces/video-editing.interface.js';
import type { WorkspaceMembershipRole } from '../schema/video-editing.js';

export class InvalidCanonicalTimestampError extends Error {
  constructor(ts: string) {
    super(`Timestamp "${ts}" is not a valid canonical UTC ISO-8601 string (YYYY-MM-DDTHH:mm:ss.sssZ).`);
    this.name = 'InvalidCanonicalTimestampError';
  }
}

export class DraftNotFoundError extends Error {
  constructor(draftId: string) {
    super(`Referenced content draft "${draftId}" does not exist.`);
    this.name = 'DraftNotFoundError';
  }
}

export class DraftWorkspaceUnassignedError extends Error {
  constructor(draftId: string) {
    super(`Content draft "${draftId}" has no verified workspace ownership (workspace_id is NULL) and cannot be linked.`);
    this.name = 'DraftWorkspaceUnassignedError';
  }
}

export class CrossWorkspaceDraftLinkError extends Error {
  constructor(draftId: string, projectWorkspaceId: string) {
    super(`Content draft "${draftId}" does not belong to workspace "${projectWorkspaceId}".`);
    this.name = 'CrossWorkspaceDraftLinkError';
  }
}

export class VideoProjectNotFoundError extends Error {
  constructor(projectId: string, workspaceId: string) {
    super(`Video project "${projectId}" not found in workspace "${workspaceId}".`);
    this.name = 'VideoProjectNotFoundError';
  }
}

export class VideoProjectStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoProjectStateConflictError';
  }
}

export class VideoProjectVersionConflictError extends Error {
  constructor(projectId: string, expectedVersion: number) {
    super(`Optimistic concurrency conflict on video project "${projectId}" (expected version=${expectedVersion}).`);
    this.name = 'VideoProjectVersionConflictError';
  }
}

export class VideoJobIdempotencyConflictError extends Error {
  constructor(projectId: string, idempotencyKey: string) {
    super(`Idempotency-Key "${idempotencyKey}" already exists for project "${projectId}" with a different request payload.`);
    this.name = 'VideoJobIdempotencyConflictError';
  }
}

export class VideoEditingLeaseFencedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoEditingLeaseFencedError';
  }
}

export class VideoEditingJobNotFoundError extends Error {
  constructor(jobId: string, workspaceId: string) {
    super(`Video editing job "${jobId}" not found in workspace "${workspaceId}".`);
    this.name = 'VideoEditingJobNotFoundError';
  }
}

export class VideoEditingJobStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoEditingJobStateConflictError';
  }
}

function resolveSqlite(instanceOrDb: DatabaseInstance | SqliteDatabase): SqliteDatabase {
  return 'sqlite' in instanceOrDb ? instanceOrDb.sqlite : instanceOrDb;
}

function assertValidClock(clock: ClockFn): string {
  const ts = clock();
  if (!isCanonicalUtcTimestamp(ts)) {
    throw new InvalidCanonicalTimestampError(ts);
  }
  return ts;
}

export class SqliteWorkspaceMembershipRepository implements IWorkspaceMembershipRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: ClockFn;
  private readonly defaultWorkspaceMaxTotalBytes: number;
  private readonly defaultWorkspaceMaxConcurrentUploads: number;

  constructor(
    instanceOrDb: DatabaseInstance | SqliteDatabase,
    options?: {
      clock?: ClockFn;
      defaultWorkspaceMaxTotalBytes?: number | undefined;
      defaultWorkspaceMaxConcurrentUploads?: number | undefined;
    }
  ) {
    this.sqlite = resolveSqlite(instanceOrDb);
    this.clock = options?.clock ?? (() => new Date().toISOString());
    this.defaultWorkspaceMaxTotalBytes = options?.defaultWorkspaceMaxTotalBytes ?? 262_144_000;
    this.defaultWorkspaceMaxConcurrentUploads = options?.defaultWorkspaceMaxConcurrentUploads ?? 2;
  }

  async getActiveMembershipsForSubject(principalSubject: string): Promise<WorkspaceMembershipRecord[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM workspace_memberships WHERE principal_subject = ? AND is_active = 1 ORDER BY workspace_id ASC;`
      )
      .all(principalSubject) as any[];
    return rows.map((r) => this.mapRow(r));
  }

  async getMembership(workspaceId: string, principalSubject: string): Promise<WorkspaceMembershipRecord | null> {
    const row = this.sqlite
      .prepare(`SELECT * FROM workspace_memberships WHERE workspace_id = ? AND principal_subject = ?;`)
      .get(workspaceId, principalSubject) as any;
    return row ? this.mapRow(row) : null;
  }

  async upsertMembership(params: {
    workspaceId: string;
    principalSubject: string;
    role: WorkspaceMembershipRole;
    isActive?: boolean | undefined;
  }): Promise<WorkspaceMembershipRecord> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const isActiveInt = params.isActive === false ? 0 : 1;
      this.sqlite
        .prepare(
          `INSERT INTO workspace_memberships (
            workspace_id, principal_subject, role, is_active, created_at, updated_at
          ) VALUES (@workspaceId, @principalSubject, @role, @isActive, @now, @now)
          ON CONFLICT (workspace_id, principal_subject) DO UPDATE SET
            role = excluded.role,
            is_active = excluded.is_active,
            updated_at = excluded.updated_at;`
        )
        .run({
          workspaceId: params.workspaceId,
          principalSubject: params.principalSubject,
          role: params.role,
          isActive: isActiveInt,
          now,
        });

      const quotaTableExists = this.sqlite
        .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workspace_storage_quotas';`)
        .get();
      if (quotaTableExists) {
        this.sqlite
          .prepare(
            `INSERT OR IGNORE INTO workspace_storage_quotas (
              workspace_id, max_total_bytes, used_bytes, reserved_bytes,
              max_concurrent_uploads, active_uploads, created_at, updated_at
            ) VALUES (
              @workspaceId, @maxTotalBytes, 0, 0, @maxConcurrentUploads, 0, @now, @now
            );`
          )
          .run({
            workspaceId: params.workspaceId,
            maxTotalBytes: this.defaultWorkspaceMaxTotalBytes,
            maxConcurrentUploads: this.defaultWorkspaceMaxConcurrentUploads,
            now,
          });
      }

      const row = this.sqlite
        .prepare(`SELECT * FROM workspace_memberships WHERE workspace_id = ? AND principal_subject = ?;`)
        .get(params.workspaceId, params.principalSubject) as any;
      return this.mapRow(row);
    });
    return tx.immediate();
  }

  private mapRow(row: any): WorkspaceMembershipRecord {
    return {
      workspaceId: row.workspace_id,
      principalSubject: row.principal_subject,
      role: row.role,
      isActive: row.is_active === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

export class SqliteVideoProjectRepository implements IVideoProjectRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: ClockFn;

  constructor(instanceOrDb: DatabaseInstance | SqliteDatabase, options?: { clock?: ClockFn }) {
    this.sqlite = resolveSqlite(instanceOrDb);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  private assertDraftOwnershipInTx(contentDraftId: string, workspaceId: string): void {
    const draft = this.sqlite
      .prepare('SELECT id, workspace_id FROM content_drafts WHERE id = ?;')
      .get(contentDraftId) as { id: string; workspace_id: string | null } | undefined;

    if (!draft) {
      throw new DraftNotFoundError(contentDraftId);
    }
    if (draft.workspace_id === null || draft.workspace_id === undefined) {
      throw new DraftWorkspaceUnassignedError(contentDraftId);
    }
    if (draft.workspace_id !== workspaceId) {
      throw new CrossWorkspaceDraftLinkError(contentDraftId, workspaceId);
    }
  }

  async createProject(params: CreateVideoProjectParams): Promise<VideoProject> {
    const id = params.id || `vproj_${crypto.randomUUID()}`;
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const draftId = params.contentDraftId ?? null;

      if (draftId !== null) {
        this.assertDraftOwnershipInTx(draftId, params.workspaceId);
      }

      this.sqlite
        .prepare(
          `INSERT INTO video_projects (
            id, workspace_id, content_draft_id, title, status, version, created_by, metadata_json, created_at, updated_at
          ) VALUES (
            @id, @workspaceId, @contentDraftId, @title, 'DRAFT', 1, @createdBy, @metadataJson, @now, @now
          );`
        )
        .run({
          id,
          workspaceId: params.workspaceId,
          contentDraftId: draftId,
          title: params.title.trim(),
          createdBy: params.createdBy,
          metadataJson: params.metadataJson ? JSON.stringify(params.metadataJson) : null,
          now,
        });

      const row = this.sqlite.prepare('SELECT * FROM video_projects WHERE id = ?;').get(id) as any;
      return this.mapRow(row);
    });
    return tx.immediate();
  }

  async getByIdInWorkspace(id: string, workspaceId: string): Promise<VideoProject | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM video_projects WHERE id = ? AND workspace_id = ?;')
      .get(id, workspaceId) as any;
    return row ? this.mapRow(row) : null;
  }

  async listByWorkspace(workspaceId: string, status?: VideoProjectStatus): Promise<VideoProject[]> {
    const rows = status
      ? (this.sqlite
          .prepare('SELECT * FROM video_projects WHERE workspace_id = ? AND status = ? ORDER BY created_at DESC;')
          .all(workspaceId, status) as any[])
      : (this.sqlite
          .prepare('SELECT * FROM video_projects WHERE workspace_id = ? ORDER BY created_at DESC;')
          .all(workspaceId) as any[]);
    return rows.map((r) => this.mapRow(r));
  }

  async updateProject(params: UpdateVideoProjectParams): Promise<VideoProject> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.id, params.workspaceId) as any;

      if (!existing) {
        throw new VideoProjectNotFoundError(params.id, params.workspaceId);
      }
      if (existing.status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError(`Cannot update archived video project "${params.id}".`);
      }
      if (existing.version !== params.expectedVersion) {
        throw new VideoProjectVersionConflictError(params.id, params.expectedVersion);
      }

      const nextDraftId =
        params.contentDraftId !== undefined ? params.contentDraftId : (existing.content_draft_id as string | null);

      if (nextDraftId !== null) {
        this.assertDraftOwnershipInTx(nextDraftId, params.workspaceId);
      }

      const nextTitle = params.title !== undefined ? params.title.trim() : existing.title;
      const nextMetadata =
        params.metadataJson !== undefined
          ? params.metadataJson
            ? JSON.stringify(params.metadataJson)
            : null
          : existing.metadata_json;

      const res = this.sqlite
        .prepare(
          `UPDATE video_projects
           SET title = @title,
               content_draft_id = @contentDraftId,
               metadata_json = @metadataJson,
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND workspace_id = @workspaceId AND version = @expectedVersion AND status != 'ARCHIVED';`
        )
        .run({
          id: params.id,
          workspaceId: params.workspaceId,
          expectedVersion: params.expectedVersion,
          title: nextTitle,
          contentDraftId: nextDraftId,
          metadataJson: nextMetadata,
          now,
        });

      if (res.changes !== 1) {
        throw new VideoProjectVersionConflictError(params.id, params.expectedVersion);
      }

      const updated = this.sqlite
        .prepare('SELECT * FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.id, params.workspaceId) as any;
      return this.mapRow(updated);
    });
    return tx.immediate();
  }

  async transitionToReady(id: string, workspaceId: string, expectedVersion: number): Promise<VideoProject> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(id, workspaceId) as any;

      if (!existing) {
        throw new VideoProjectNotFoundError(id, workspaceId);
      }
      if (existing.status !== 'DRAFT') {
        throw new VideoProjectStateConflictError(
          `Video project "${id}" cannot transition to READY from status "${existing.status}".`
        );
      }
      if (existing.version !== expectedVersion) {
        throw new VideoProjectVersionConflictError(id, expectedVersion);
      }
      if (!existing.title || String(existing.title).trim().length === 0) {
        throw new VideoProjectStateConflictError(`Video project "${id}" requires a non-empty title before READY.`);
      }
      if (existing.content_draft_id !== null && existing.content_draft_id !== undefined) {
        this.assertDraftOwnershipInTx(existing.content_draft_id, workspaceId);
      }

      const res = this.sqlite
        .prepare(
          `UPDATE video_projects
           SET status = 'READY', version = version + 1, updated_at = @now
           WHERE id = @id AND workspace_id = @workspaceId AND status = 'DRAFT' AND version = @expectedVersion;`
        )
        .run({ id, workspaceId, expectedVersion, now });

      if (res.changes !== 1) {
        throw new VideoProjectVersionConflictError(id, expectedVersion);
      }

      const updated = this.sqlite
        .prepare('SELECT * FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(id, workspaceId) as any;
      return this.mapRow(updated);
    });
    return tx.immediate();
  }

  async archiveProject(id: string, workspaceId: string, expectedVersion: number): Promise<VideoProject> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(id, workspaceId) as any;

      if (!existing) {
        throw new VideoProjectNotFoundError(id, workspaceId);
      }
      if (existing.status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError(`Video project "${id}" is already ARCHIVED.`);
      }
      if (existing.version !== expectedVersion) {
        throw new VideoProjectVersionConflictError(id, expectedVersion);
      }

      const activeJob = this.sqlite
        .prepare(
          `SELECT id FROM video_editing_jobs
           WHERE video_project_id = ? AND workspace_id = ? AND status IN ('QUEUED', 'RUNNING', 'RETRY_WAIT')
           LIMIT 1;`
        )
        .get(id, workspaceId) as { id: string } | undefined;

      if (activeJob) {
        throw new VideoProjectStateConflictError(
          `Cannot archive video project "${id}" while active job "${activeJob.id}" exists.`
        );
      }

      const res = this.sqlite
        .prepare(
          `UPDATE video_projects
           SET status = 'ARCHIVED', version = version + 1, updated_at = @now
           WHERE id = @id AND workspace_id = @workspaceId AND status != 'ARCHIVED' AND version = @expectedVersion;`
        )
        .run({ id, workspaceId, expectedVersion, now });

      if (res.changes !== 1) {
        throw new VideoProjectVersionConflictError(id, expectedVersion);
      }

      const updated = this.sqlite
        .prepare('SELECT * FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(id, workspaceId) as any;
      return this.mapRow(updated);
    });
    return tx.immediate();
  }

  private mapRow(row: any): VideoProject {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      contentDraftId: row.content_draft_id ?? null,
      title: row.title,
      status: row.status,
      version: row.version,
      createdBy: row.created_by,
      metadataJson: row.metadata_json ? JSON.parse(row.metadata_json) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

export class SqliteVideoEditingJobRepository implements IVideoEditingJobRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: ClockFn;

  constructor(instanceOrDb: DatabaseInstance | SqliteDatabase, options?: { clock?: ClockFn }) {
    this.sqlite = resolveSqlite(instanceOrDb);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  async enqueueJob(params: CreateVideoEditingJobParams): Promise<CreateVideoEditingJobResult> {
    const id = params.id || `vjob_${crypto.randomUUID()}`;
    const maxAttempts = params.maxAttempts ?? 5;

    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const project = this.sqlite
        .prepare('SELECT id, workspace_id, status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.videoProjectId, params.workspaceId) as
        | { id: string; workspace_id: string; status: VideoProjectStatus }
        | undefined;

      if (!project) {
        throw new VideoProjectNotFoundError(params.videoProjectId, params.workspaceId);
      }
      if (project.status !== 'READY') {
        throw new VideoProjectStateConflictError(
          `Video project "${params.videoProjectId}" must be READY before submitting a render job (current="${project.status}").`
        );
      }

      const existing = this.sqlite
        .prepare('SELECT * FROM video_editing_jobs WHERE video_project_id = ? AND idempotency_key = ?;')
        .get(params.videoProjectId, params.idempotencyKey) as any;

      if (existing) {
        if (existing.request_hash !== params.requestHash) {
          throw new VideoJobIdempotencyConflictError(params.videoProjectId, params.idempotencyKey);
        }
        return { job: this.mapJobRow(existing), idempotentReplay: true };
      }

      this.sqlite
        .prepare(
          `INSERT INTO video_editing_jobs (
            id, video_project_id, workspace_id, status, idempotency_key, request_hash,
            attempt_count, max_attempts, total_attempts, retry_generation,
            lease_owner, lease_expires_at, lease_epoch, version,
            available_at, started_at, completed_at, last_error_code, created_at, updated_at
          ) VALUES (
            @id, @videoProjectId, @workspaceId, 'QUEUED', @idempotencyKey, @requestHash,
            0, @maxAttempts, 0, 0,
            NULL, NULL, 0, 1,
            @now, NULL, NULL, NULL, @now, @now
          );`
        )
        .run({
          id,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          idempotencyKey: params.idempotencyKey,
          requestHash: params.requestHash,
          maxAttempts,
          now,
        });

      const inserted = this.sqlite.prepare('SELECT * FROM video_editing_jobs WHERE id = ?;').get(id) as any;
      return { job: this.mapJobRow(inserted), idempotentReplay: false };
    });

    return tx.immediate();
  }

  async getByIdInWorkspace(id: string, workspaceId: string): Promise<VideoEditingJob | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM video_editing_jobs WHERE id = ? AND workspace_id = ?;')
      .get(id, workspaceId) as any;
    return row ? this.mapJobRow(row) : null;
  }

  async listByProjectInWorkspace(videoProjectId: string, workspaceId: string): Promise<VideoEditingJob[]> {
    const rows = this.sqlite
      .prepare('SELECT * FROM video_editing_jobs WHERE video_project_id = ? AND workspace_id = ? ORDER BY created_at DESC;')
      .all(videoProjectId, workspaceId) as any[];
    return rows.map((r) => this.mapJobRow(r));
  }

  async recordEvent(params: RecordVideoJobEventParams): Promise<VideoEditingJobEvent> {
    const id = params.id || `vjevt_${crypto.randomUUID()}`;
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      this.sqlite
        .prepare(
          `INSERT INTO video_editing_job_events (
            id, job_id, workspace_id, event_type, actor_subject, retry_generation, previous_status, new_status, created_at
          ) VALUES (
            @id, @jobId, @workspaceId, @eventType, @actorSubject, @retryGeneration, @previousStatus, @newStatus, @now
          );`
        )
        .run({
          id,
          jobId: params.jobId,
          workspaceId: params.workspaceId,
          eventType: params.eventType,
          actorSubject: params.actorSubject,
          retryGeneration: params.retryGeneration,
          previousStatus: params.previousStatus,
          newStatus: params.newStatus,
          now,
        });
      const row = this.sqlite.prepare('SELECT * FROM video_editing_job_events WHERE id = ?;').get(id) as any;
      return this.mapEventRow(row);
    });
    return tx.immediate();
  }

  async listEventsByJobInWorkspace(jobId: string, workspaceId: string): Promise<VideoEditingJobEvent[]> {
    const rows = this.sqlite
      .prepare('SELECT * FROM video_editing_job_events WHERE job_id = ? AND workspace_id = ? ORDER BY created_at ASC;')
      .all(jobId, workspaceId) as any[];
    return rows.map((r) => this.mapEventRow(r));
  }

  private insertEventInTx(params: RecordVideoJobEventParams, now: string): void {
    const eventId = params.id || `vjevt_${crypto.randomUUID()}`;
    this.sqlite
      .prepare(
        `INSERT INTO video_editing_job_events (
          id, job_id, workspace_id, event_type, actor_subject, retry_generation, previous_status, new_status, created_at
        ) VALUES (
          @id, @jobId, @workspaceId, @eventType, @actorSubject, @retryGeneration, @previousStatus, @newStatus, @now
        );`
      )
      .run({
        id: eventId,
        jobId: params.jobId,
        workspaceId: params.workspaceId,
        eventType: params.eventType,
        actorSubject: params.actorSubject,
        retryGeneration: params.retryGeneration,
        previousStatus: params.previousStatus,
        newStatus: params.newStatus,
        now,
      });
  }

  /**
   * Operation A (terminalize exhausted expired RUNNING jobs) + Operation B (claim eligible job).
   * Never claims archived projects; increments attempt_count, total_attempts, and lease_epoch once on claim.
   */
  async claimNextDueJob(workerId: string, leaseDurationMs = 60_000): Promise<VideoEditingJob | null> {
    const MAX_TERMINALIZE_BATCH = 50;
    const MAX_CLAIM_ATTEMPTS = 3;

    const tx = this.sqlite.transaction((): VideoEditingJob | null => {
      const now = assertValidClock(this.clock);
      const leaseExpiresAt = new Date(Date.parse(now) + leaseDurationMs).toISOString();

      // Operation A: Terminalize expired RUNNING jobs where attempt_count >= max_attempts
      for (let i = 0; i < MAX_TERMINALIZE_BATCH; i++) {
        const exhausted = this.sqlite
          .prepare(
            `SELECT id, workspace_id, retry_generation FROM video_editing_jobs
             WHERE status = 'RUNNING' AND lease_expires_at <= @now AND attempt_count >= max_attempts
             ORDER BY lease_expires_at ASC
             LIMIT 1;`
          )
          .get({ now }) as { id: string; workspace_id: string; retry_generation: number } | undefined;

        if (!exhausted) break;

        const termRes = this.sqlite
          .prepare(
            `UPDATE video_editing_jobs
             SET status = 'FAILED',
                 lease_owner = NULL,
                 lease_expires_at = NULL,
                 completed_at = @now,
                 last_error_code = 'LEASE_EXPIRED_MAX_ATTEMPTS',
                 version = version + 1,
                 updated_at = @now
             WHERE id = @jobId
               AND status = 'RUNNING'
               AND lease_expires_at <= @now
               AND attempt_count >= max_attempts;`
          )
          .run({ jobId: exhausted.id, now });

        if (termRes.changes === 1) {
          this.insertEventInTx(
            {
              jobId: exhausted.id,
              workspaceId: exhausted.workspace_id,
              eventType: 'LEASE_EXPIRED_MAX_ATTEMPTS',
              actorSubject: workerId,
              retryGeneration: exhausted.retry_generation,
              previousStatus: 'RUNNING',
              newStatus: 'FAILED',
            },
            now
          );
        } else {
          break;
        }
      }

      // Operation B: Claim next eligible non-archived job (attempt_count < max_attempts)
      for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
        const candidate = this.sqlite
          .prepare(
            `SELECT j.id, j.status, j.workspace_id, j.retry_generation
             FROM video_editing_jobs j
             INNER JOIN video_projects vp
               ON vp.id = j.video_project_id AND vp.workspace_id = j.workspace_id
             WHERE vp.status != 'ARCHIVED'
               AND j.attempt_count < j.max_attempts
               AND (
                 (j.status IN ('QUEUED', 'RETRY_WAIT') AND j.available_at <= @now)
                 OR (j.status = 'RUNNING' AND j.lease_expires_at <= @now)
               )
             ORDER BY j.available_at ASC
             LIMIT 1;`
          )
          .get({ now }) as
          | { id: string; status: VideoEditingJob['status']; workspace_id: string; retry_generation: number }
          | undefined;

        if (!candidate) return null;

        const claimRes = this.sqlite
          .prepare(
            `UPDATE video_editing_jobs
             SET status = 'RUNNING',
                 lease_owner = @workerId,
                 lease_expires_at = @leaseExpiresAt,
                 lease_epoch = lease_epoch + 1,
                 attempt_count = attempt_count + 1,
                 total_attempts = total_attempts + 1,
                 started_at = COALESCE(started_at, @now),
                 version = version + 1,
                 updated_at = @now
             WHERE id = @jobId
               AND attempt_count < max_attempts
               AND (
                 (status IN ('QUEUED', 'RETRY_WAIT') AND available_at <= @now)
                 OR (status = 'RUNNING' AND lease_expires_at <= @now)
               )
               AND EXISTS (
                 SELECT 1 FROM video_projects vp
                 WHERE vp.id = video_project_id AND vp.workspace_id = workspace_id AND vp.status != 'ARCHIVED'
               );`
          )
          .run({
            jobId: candidate.id,
            workerId,
            leaseExpiresAt,
            now,
          });

        if (claimRes.changes === 1) {
          this.insertEventInTx(
            {
              jobId: candidate.id,
              workspaceId: candidate.workspace_id,
              eventType: 'JOB_CLAIMED',
              actorSubject: workerId,
              retryGeneration: candidate.retry_generation,
              previousStatus: candidate.status,
              newStatus: 'RUNNING',
            },
            now
          );
          const claimedRow = this.sqlite.prepare('SELECT * FROM video_editing_jobs WHERE id = ?;').get(candidate.id) as any;
          return this.mapJobRow(claimedRow);
        }
      }

      return null;
    });

    return tx.immediate();
  }

  async renewLease(
    jobId: string,
    workerId: string,
    leaseEpoch: number,
    leaseDurationMs = 60_000
  ): Promise<VideoEditingJob> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const newExpiresAt = new Date(Date.parse(now) + leaseDurationMs).toISOString();

      const res = this.sqlite
        .prepare(
          `UPDATE video_editing_jobs
           SET lease_expires_at = @newExpiresAt,
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId
             AND status = 'RUNNING'
             AND lease_owner = @workerId
             AND lease_epoch = @leaseEpoch
             AND lease_expires_at > @now;`
        )
        .run({ jobId, workerId, leaseEpoch, newExpiresAt, now });

      if (res.changes !== 1) {
        throw new VideoEditingLeaseFencedError(
          `Cannot renew lease for job "${jobId}" (worker="${workerId}", epoch=${leaseEpoch}): lease expired, superseded, or not RUNNING.`
        );
      }

      const row = this.sqlite.prepare('SELECT * FROM video_editing_jobs WHERE id = ?;').get(jobId) as any;
      return this.mapJobRow(row);
    });
    return tx.immediate();
  }

  async completeJob(jobId: string, workerId: string, leaseEpoch: number): Promise<VideoEditingJob> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare(
          `SELECT id, workspace_id, retry_generation FROM video_editing_jobs
           WHERE id = @jobId
             AND status = 'RUNNING'
             AND lease_owner = @workerId
             AND lease_epoch = @leaseEpoch
             AND lease_expires_at > @now;`
        )
        .get({ jobId, workerId, leaseEpoch, now }) as
        | { id: string; workspace_id: string; retry_generation: number }
        | undefined;

      if (!existing) {
        throw new VideoEditingLeaseFencedError(
          `Cannot complete job "${jobId}" (worker="${workerId}", epoch=${leaseEpoch}): lease expired, superseded, or not RUNNING.`
        );
      }

      const res = this.sqlite
        .prepare(
          `UPDATE video_editing_jobs
           SET status = 'COMPLETED',
               lease_owner = NULL,
               lease_expires_at = NULL,
               completed_at = @now,
               last_error_code = NULL,
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId
             AND status = 'RUNNING'
             AND lease_owner = @workerId
             AND lease_epoch = @leaseEpoch
             AND lease_expires_at > @now;`
        )
        .run({ jobId, workerId, leaseEpoch, now });

      if (res.changes !== 1) {
        throw new VideoEditingLeaseFencedError(
          `Cannot complete job "${jobId}" (worker="${workerId}", epoch=${leaseEpoch}): fenced on update.`
        );
      }

      this.insertEventInTx(
        {
          jobId,
          workspaceId: existing.workspace_id,
          eventType: 'JOB_COMPLETED',
          actorSubject: workerId,
          retryGeneration: existing.retry_generation,
          previousStatus: 'RUNNING',
          newStatus: 'COMPLETED',
        },
        now
      );

      const row = this.sqlite.prepare('SELECT * FROM video_editing_jobs WHERE id = ?;').get(jobId) as any;
      return this.mapJobRow(row);
    });
    return tx.immediate();
  }

  async failOrRetryJob(
    jobId: string,
    workerId: string,
    leaseEpoch: number,
    errorCode: string,
    retryable: boolean,
    retryBackoffMs = 5_000
  ): Promise<VideoEditingJob> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare(
          `SELECT id, workspace_id, attempt_count, max_attempts, retry_generation
           FROM video_editing_jobs
           WHERE id = @jobId
             AND status = 'RUNNING'
             AND lease_owner = @workerId
             AND lease_epoch = @leaseEpoch
             AND lease_expires_at > @now;`
        )
        .get({ jobId, workerId, leaseEpoch, now }) as
        | {
            id: string;
            workspace_id: string;
            attempt_count: number;
            max_attempts: number;
            retry_generation: number;
          }
        | undefined;

      if (!existing) {
        throw new VideoEditingLeaseFencedError(
          `Cannot fail/retry job "${jobId}" (worker="${workerId}", epoch=${leaseEpoch}): lease expired, superseded, or not RUNNING.`
        );
      }

      const shouldRetry = retryable && existing.attempt_count < existing.max_attempts;
      const nextStatus: VideoEditingJob['status'] = shouldRetry ? 'RETRY_WAIT' : 'FAILED';
      const nextAvailableAt = shouldRetry
        ? new Date(Date.parse(now) + Math.max(0, retryBackoffMs)).toISOString()
        : now;
      const completedAt = shouldRetry ? null : now;

      const res = this.sqlite
        .prepare(
          `UPDATE video_editing_jobs
           SET status = @nextStatus,
               lease_owner = NULL,
               lease_expires_at = NULL,
               available_at = @nextAvailableAt,
               completed_at = @completedAt,
               last_error_code = @errorCode,
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId
             AND status = 'RUNNING'
             AND lease_owner = @workerId
             AND lease_epoch = @leaseEpoch
             AND lease_expires_at > @now;`
        )
        .run({
          jobId,
          workerId,
          leaseEpoch,
          nextStatus,
          nextAvailableAt,
          completedAt,
          errorCode: errorCode.slice(0, 120),
          now,
        });

      if (res.changes !== 1) {
        throw new VideoEditingLeaseFencedError(
          `Cannot fail/retry job "${jobId}" (worker="${workerId}", epoch=${leaseEpoch}): fenced on update.`
        );
      }

      this.insertEventInTx(
        {
          jobId,
          workspaceId: existing.workspace_id,
          eventType: shouldRetry ? 'JOB_RETRY_SCHEDULED' : 'JOB_FAILED_TERMINAL',
          actorSubject: workerId,
          retryGeneration: existing.retry_generation,
          previousStatus: 'RUNNING',
          newStatus: nextStatus,
        },
        now
      );

      const row = this.sqlite.prepare('SELECT * FROM video_editing_jobs WHERE id = ?;').get(jobId) as any;
      return this.mapJobRow(row);
    });
    return tx.immediate();
  }

  /**
   * Cancels a QUEUED or RETRY_WAIT job atomically and records a JOB_CANCELLED audit event.
   * Rejects RUNNING and terminal jobs with VideoEditingJobStateConflictError.
   */
  async cancelJob(jobId: string, workspaceId: string, actorSubject: string): Promise<VideoEditingJob> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT id, status, retry_generation FROM video_editing_jobs WHERE id = ? AND workspace_id = ?;')
        .get(jobId, workspaceId) as
        | { id: string; status: VideoEditingJob['status']; retry_generation: number }
        | undefined;

      if (!existing) {
        throw new VideoEditingJobNotFoundError(jobId, workspaceId);
      }

      if (existing.status !== 'QUEUED' && existing.status !== 'RETRY_WAIT') {
        throw new VideoEditingJobStateConflictError(
          `Video editing job "${jobId}" cannot be cancelled from status "${existing.status}". Only QUEUED and RETRY_WAIT jobs may be cancelled.`
        );
      }

      const res = this.sqlite
        .prepare(
          `UPDATE video_editing_jobs
           SET status = 'CANCELLED',
               completed_at = @now,
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId
             AND workspace_id = @workspaceId
             AND status IN ('QUEUED', 'RETRY_WAIT');`
        )
        .run({ jobId, workspaceId, now });

      if (res.changes !== 1) {
        throw new VideoEditingJobStateConflictError(
          `Video editing job "${jobId}" could not be cancelled due to a concurrent state transition.`
        );
      }

      this.insertEventInTx(
        {
          jobId,
          workspaceId,
          eventType: 'JOB_CANCELLED',
          actorSubject,
          retryGeneration: existing.retry_generation,
          previousStatus: existing.status,
          newStatus: 'CANCELLED',
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM video_editing_jobs WHERE id = ? AND workspace_id = ?;')
        .get(jobId, workspaceId) as any;
      return this.mapJobRow(updated);
    });

    return tx.immediate();
  }

  /**
   * Operator retry (FAILED -> QUEUED) inside one .immediate() transaction.
   * Resets attempt_count to 0, increments retry_generation and lease_epoch, preserves total_attempts
   * and idempotency metadata, rejects ARCHIVED projects, and atomically records OPERATOR_RETRY.
   */
  async retryFailedJob(
    jobId: string,
    workspaceId: string,
    actorSubject: string,
    options?: { beforeEventInsertHook?: () => void }
  ): Promise<VideoEditingJob> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare(
          `SELECT j.id, j.status, j.retry_generation, vp.status AS project_status
           FROM video_editing_jobs j
           INNER JOIN video_projects vp
             ON vp.id = j.video_project_id AND vp.workspace_id = j.workspace_id
           WHERE j.id = ? AND j.workspace_id = ?;`
        )
        .get(jobId, workspaceId) as
        | {
            id: string;
            status: VideoEditingJob['status'];
            retry_generation: number;
            project_status: VideoProjectStatus;
          }
        | undefined;

      if (!existing) {
        throw new VideoEditingJobNotFoundError(jobId, workspaceId);
      }

      if (existing.project_status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError(
          `Cannot retry video editing job "${jobId}" because its parent project is ARCHIVED.`
        );
      }

      if (existing.status !== 'FAILED') {
        throw new VideoEditingJobStateConflictError(
          `Video editing job "${jobId}" cannot be retried from status "${existing.status}". Only FAILED jobs may be retried.`
        );
      }

      const res = this.sqlite
        .prepare(
          `UPDATE video_editing_jobs
           SET status = 'QUEUED',
               attempt_count = 0,
               retry_generation = retry_generation + 1,
               lease_epoch = lease_epoch + 1,
               lease_owner = NULL,
               lease_expires_at = NULL,
               available_at = @now,
               completed_at = NULL,
               last_error_code = NULL,
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId
             AND workspace_id = @workspaceId
             AND status = 'FAILED';`
        )
        .run({ jobId, workspaceId, now });

      if (res.changes !== 1) {
        throw new VideoEditingJobStateConflictError(
          `Video editing job "${jobId}" could not be retried due to a concurrent state transition.`
        );
      }

      if (options?.beforeEventInsertHook) {
        options.beforeEventInsertHook();
      }

      this.insertEventInTx(
        {
          jobId,
          workspaceId,
          eventType: 'OPERATOR_RETRY',
          actorSubject,
          retryGeneration: existing.retry_generation + 1,
          previousStatus: 'FAILED',
          newStatus: 'QUEUED',
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM video_editing_jobs WHERE id = ? AND workspace_id = ?;')
        .get(jobId, workspaceId) as any;
      return this.mapJobRow(updated);
    });

    return tx.immediate();
  }

  private mapJobRow(row: any): VideoEditingJob {
    return {
      id: row.id,
      videoProjectId: row.video_project_id,
      workspaceId: row.workspace_id,
      status: row.status,
      idempotencyKey: row.idempotency_key,
      requestHash: row.request_hash,
      attemptCount: row.attempt_count,
      maxAttempts: row.max_attempts,
      totalAttempts: row.total_attempts,
      retryGeneration: row.retry_generation,
      leaseOwner: row.lease_owner ?? null,
      leaseExpiresAt: row.lease_expires_at ?? null,
      leaseEpoch: row.lease_epoch,
      version: row.version,
      availableAt: row.available_at,
      startedAt: row.started_at ?? null,
      completedAt: row.completed_at ?? null,
      lastErrorCode: row.last_error_code ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapEventRow(row: any): VideoEditingJobEvent {
    return {
      id: row.id,
      jobId: row.job_id,
      workspaceId: row.workspace_id,
      eventType: row.event_type,
      actorSubject: row.actor_subject,
      retryGeneration: row.retry_generation,
      previousStatus: row.previous_status,
      newStatus: row.new_status,
      createdAt: row.created_at,
    };
  }
}
