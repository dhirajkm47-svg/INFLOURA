import crypto from 'node:crypto';
import {
  ScenePlanV1Schema,
  VideoEdlV1Schema,
  type EditScenePlanInput,
  type ScenePlanV1,
  type ScenePlanWorkflowState,
  type VideoAiPlanningJob,
  type VideoAiPlanningJobStatus,
  type VideoScenePlanAuditEvent,
  type VideoScenePlanRecord,
  type VideoScenePlanReview,
} from '@infloura/schemas';
import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  EnqueueVideoAiPlanningJobParams,
  EnqueueVideoAiPlanningJobResult,
  IVideoAiPlanningJobRepository,
  IVideoScenePlanRepository,
  IVideoScenePlanReviewRepository,
  SaveProposedScenePlanParams,
  VideoAiPlanningJobEvent,
  VideoScenePlanClockFn,
} from '../interfaces/video-scene-plan.interface.js';
import { VideoProjectNotFoundError, VideoProjectStateConflictError } from './video-editing.repository.js';
import {
  computeCanonicalEdlHash,
  VideoEdlAssetValidationError,
  VideoEdlRevisionConflictError,
} from './video-edl.repository.js';

export class VideoAiPlanningJobNotFoundError extends Error {
  constructor(jobId: string, workspaceId: string) {
    super(`Video AI planning job "${jobId}" not found in workspace "${workspaceId}".`);
    this.name = 'VideoAiPlanningJobNotFoundError';
  }
}

export class VideoAiPlanningJobIdempotencyConflictError extends Error {
  constructor(idempotencyKey: string) {
    super(`Idempotency key "${idempotencyKey}" already used with a different planning request.`);
    this.name = 'VideoAiPlanningJobIdempotencyConflictError';
  }
}

export class VideoAiPlanningJobStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoAiPlanningJobStateConflictError';
  }
}

export class VideoAiPlanningLeaseFencedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoAiPlanningLeaseFencedError';
  }
}

export class VideoScenePlanRevisionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoScenePlanRevisionConflictError';
  }
}

export class VideoScenePlanNotFoundError extends Error {
  constructor(planId: string, workspaceId: string) {
    super(`Video scene plan "${planId}" not found in workspace "${workspaceId}".`);
    this.name = 'VideoScenePlanNotFoundError';
  }
}

export class VideoScenePlanReviewConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoScenePlanReviewConflictError';
  }
}

export class VideoScenePlanApprovalIdempotencyConflictError extends Error {
  constructor(idempotencyKey: string) {
    super(`Idempotency key "${idempotencyKey}" already used with a different approval request.`);
    this.name = 'VideoScenePlanApprovalIdempotencyConflictError';
  }
}

function resolveSqlite(dbOrInstance: DatabaseInstance | SqliteDatabase): SqliteDatabase {
  return 'sqlite' in dbOrInstance ? dbOrInstance.sqlite : dbOrInstance;
}

function assertValidClock(clock: VideoScenePlanClockFn): string {
  const ts = clock();
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid clock timestamp "${ts}"`);
  }
  return new Date(parsed).toISOString();
}

function sortJsonCanonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonCanonical);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = sortJsonCanonical((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

export function computeCanonicalScenePlanHash(plan: ScenePlanV1): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(sortJsonCanonical(plan)), 'utf-8')
    .digest('hex');
}

export class SqliteVideoAiPlanningJobRepository implements IVideoAiPlanningJobRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: VideoScenePlanClockFn;

  constructor(
    dbOrInstance: DatabaseInstance | SqliteDatabase,
    options?: { clock?: VideoScenePlanClockFn | undefined }
  ) {
    this.sqlite = resolveSqlite(dbOrInstance);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  private mapRow(row: any): VideoAiPlanningJob {
    return {
      id: row.id,
      videoProjectId: row.video_project_id,
      workspaceId: row.workspace_id,
      status: row.status,
      idempotencyKey: row.idempotency_key,
      requestHash: row.request_hash,
      briefJson: JSON.parse(row.brief_json),
      promptVersion: row.prompt_version,
      modelId: row.model_id ?? null,
      providerName: row.provider_name ?? null,
      correlationId: row.correlation_id,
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
      tokenUsageJson: row.token_usage_json ? JSON.parse(row.token_usage_json) : null,
      lastErrorCode: row.last_error_code ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private insertEventInTx(
    params: {
      jobId: string;
      workspaceId: string;
      eventType: string;
      actorSubject: string;
      retryGeneration: number;
      previousStatus: VideoAiPlanningJobStatus;
      newStatus: VideoAiPlanningJobStatus;
    },
    now: string
  ): void {
    this.sqlite
      .prepare(
        `INSERT INTO video_ai_planning_job_events (
           id, job_id, workspace_id, event_type, actor_subject, retry_generation, previous_status, new_status, created_at
         ) VALUES (
           @id, @jobId, @workspaceId, @eventType, @actorSubject, @retryGeneration, @previousStatus, @newStatus, @now
         );`
      )
      .run({
        id: `vapje_${crypto.randomUUID()}`,
        ...params,
        now,
      });
  }

  async enqueueJob(
    params: EnqueueVideoAiPlanningJobParams
  ): Promise<EnqueueVideoAiPlanningJobResult> {
    const tx = this.sqlite.transaction((): EnqueueVideoAiPlanningJobResult => {
      const now = assertValidClock(this.clock);

      const existing = this.sqlite
        .prepare('SELECT * FROM video_ai_planning_jobs WHERE workspace_id = ? AND idempotency_key = ?;')
        .get(params.workspaceId, params.idempotencyKey) as any;

      if (existing) {
        if (existing.request_hash !== params.requestHash || existing.video_project_id !== params.videoProjectId) {
          throw new VideoAiPlanningJobIdempotencyConflictError(params.idempotencyKey);
        }
        return { job: this.mapRow(existing), idempotentReplay: true };
      }

      const project = this.sqlite
        .prepare('SELECT id, workspace_id, status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.videoProjectId, params.workspaceId) as
        | { id: string; workspace_id: string; status: string }
        | undefined;

      if (!project) {
        throw new VideoProjectNotFoundError(params.videoProjectId, params.workspaceId);
      }
      if (project.status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError(
          `Cannot enqueue AI planning job for archived video project "${params.videoProjectId}".`
        );
      }

      const id = params.id ?? `vapj_${crypto.randomUUID()}`;
      const maxAttempts = params.maxAttempts ?? params.brief.maxAttempts ?? 3;

      this.sqlite
        .prepare(
          `INSERT INTO video_ai_planning_jobs (
             id, video_project_id, workspace_id, status, idempotency_key, request_hash,
             brief_json, prompt_version, correlation_id, attempt_count, max_attempts,
             total_attempts, retry_generation, lease_epoch, version, available_at,
             created_at, updated_at
           ) VALUES (
             @id, @videoProjectId, @workspaceId, 'QUEUED', @idempotencyKey, @requestHash,
             @briefJson, @promptVersion, @correlationId, 0, @maxAttempts,
             0, 0, 0, 1, @now, @now, @now
           );`
        )
        .run({
          id,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          idempotencyKey: params.idempotencyKey,
          requestHash: params.requestHash,
          briefJson: JSON.stringify(params.brief),
          promptVersion: params.promptVersion,
          correlationId: params.correlationId,
          maxAttempts,
          now,
        });

      this.insertEventInTx(
        {
          jobId: id,
          workspaceId: params.workspaceId,
          eventType: 'JOB_ENQUEUED',
          actorSubject: params.actorSubject,
          retryGeneration: 0,
          previousStatus: 'QUEUED',
          newStatus: 'QUEUED',
        },
        now
      );

      const inserted = this.sqlite.prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ?;').get(id);
      return { job: this.mapRow(inserted), idempotentReplay: false };
    });

    return tx.immediate();
  }

  private claimCandidateInTx(
    candidate: any,
    workerId: string,
    leaseDurationMs: number,
    now: string
  ): VideoAiPlanningJob | null {
    const leaseExpiresAt = new Date(Date.parse(now) + leaseDurationMs).toISOString();
    if (candidate.attempt_count >= candidate.max_attempts) {
      this.sqlite
        .prepare(
          `UPDATE video_ai_planning_jobs
           SET status = 'FAILED',
               lease_owner = NULL,
               lease_expires_at = NULL,
               last_error_code = COALESCE(last_error_code, 'ATTEMPTS_EXHAUSTED'),
               completed_at = @now,
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({ id: candidate.id, version: candidate.version, now });

      this.insertEventInTx(
        {
          jobId: candidate.id,
          workspaceId: candidate.workspace_id,
          eventType: 'JOB_EXHAUSTED',
          actorSubject: workerId,
          retryGeneration: candidate.retry_generation,
          previousStatus: candidate.status,
          newStatus: 'FAILED',
        },
        now
      );
      return null;
    }

    const res = this.sqlite
      .prepare(
        `UPDATE video_ai_planning_jobs
         SET status = 'RUNNING',
             lease_owner = @workerId,
             lease_expires_at = @leaseExpiresAt,
             lease_epoch = lease_epoch + 1,
             attempt_count = attempt_count + 1,
             total_attempts = total_attempts + 1,
             started_at = COALESCE(started_at, @now),
             version = version + 1,
             updated_at = @now
         WHERE id = @id AND version = @version;`
      )
      .run({
        id: candidate.id,
        version: candidate.version,
        workerId,
        leaseExpiresAt,
        now,
      });

    if (res.changes === 0) {
      return null;
    }

    this.insertEventInTx(
      {
        jobId: candidate.id,
        workspaceId: candidate.workspace_id,
        eventType: candidate.status === 'RUNNING' ? 'LEASE_RECLAIMED' : 'JOB_CLAIMED',
        actorSubject: workerId,
        retryGeneration: candidate.retry_generation,
        previousStatus: candidate.status,
        newStatus: 'RUNNING',
      },
      now
    );

    const updated = this.sqlite.prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ?;').get(candidate.id);
    return this.mapRow(updated);
  }

  async claimNextDueJob(
    workerId: string,
    leaseDurationMs = 60_000
  ): Promise<VideoAiPlanningJob | null> {
    const tx = this.sqlite.transaction((): VideoAiPlanningJob | null => {
      const now = assertValidClock(this.clock);
      const candidate = this.sqlite
        .prepare(
          `SELECT j.*
           FROM video_ai_planning_jobs j
           INNER JOIN video_projects vp
             ON vp.id = j.video_project_id AND vp.workspace_id = j.workspace_id
           WHERE vp.status != 'ARCHIVED'
             AND (
               (j.status IN ('QUEUED', 'RETRY_WAIT') AND j.available_at <= @now)
               OR (j.status = 'RUNNING' AND j.lease_expires_at IS NOT NULL AND j.lease_expires_at <= @now)
             )
           ORDER BY j.available_at ASC, j.created_at ASC
           LIMIT 1;`
        )
        .get({ now }) as any;

      if (!candidate) return null;
      return this.claimCandidateInTx(candidate, workerId, leaseDurationMs, now);
    });

    return tx.immediate();
  }

  async claimJobById(
    jobId: string,
    workerId: string,
    leaseDurationMs = 60_000
  ): Promise<VideoAiPlanningJob | null> {
    const tx = this.sqlite.transaction((): VideoAiPlanningJob | null => {
      const now = assertValidClock(this.clock);
      const candidate = this.sqlite
        .prepare(
          `SELECT j.*
           FROM video_ai_planning_jobs j
           INNER JOIN video_projects vp
             ON vp.id = j.video_project_id AND vp.workspace_id = j.workspace_id
           WHERE j.id = @jobId
             AND vp.status != 'ARCHIVED'
             AND (
               j.status IN ('QUEUED', 'RETRY_WAIT')
               OR (j.status = 'RUNNING' AND j.lease_expires_at IS NOT NULL AND j.lease_expires_at <= @now)
             );`
        )
        .get({ jobId, now }) as any;
      if (!candidate) return null;
      return this.claimCandidateInTx(candidate, workerId, leaseDurationMs, now);
    });

    return tx.immediate();
  }

  async renewLease(
    jobId: string,
    workerId: string,
    leaseEpoch: number,
    leaseDurationMs = 60_000
  ): Promise<VideoAiPlanningJob> {
    const tx = this.sqlite.transaction((): VideoAiPlanningJob => {
      const now = assertValidClock(this.clock);
      const leaseExpiresAt = new Date(Date.parse(now) + leaseDurationMs).toISOString();

      const res = this.sqlite
        .prepare(
          `UPDATE video_ai_planning_jobs
           SET lease_expires_at = @leaseExpiresAt,
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId
             AND status = 'RUNNING'
             AND lease_owner = @workerId
             AND lease_epoch = @leaseEpoch
             AND (lease_expires_at IS NULL OR lease_expires_at > @now);`
        )
        .run({ jobId, workerId, leaseEpoch, leaseExpiresAt, now });

      if (res.changes === 0) {
        throw new VideoAiPlanningLeaseFencedError(
          `Cannot renew lease for AI planning job "${jobId}" (worker="${workerId}", epoch=${leaseEpoch}).`
        );
      }

      const updated = this.sqlite.prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ?;').get(jobId);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async completeJob(
    jobId: string,
    workerId: string,
    leaseEpoch: number,
    details?: {
      modelId?: string | undefined;
      providerName?: string | undefined;
      tokenUsage?: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;
    }
  ): Promise<VideoAiPlanningJob> {
    const tx = this.sqlite.transaction((): VideoAiPlanningJob => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite.prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ?;').get(jobId) as any;

      const res = this.sqlite
        .prepare(
          `UPDATE video_ai_planning_jobs
           SET status = 'COMPLETED',
               lease_owner = NULL,
               lease_expires_at = NULL,
               completed_at = @now,
               model_id = COALESCE(@modelId, model_id),
               provider_name = COALESCE(@providerName, provider_name),
               token_usage_json = COALESCE(@tokenUsageJson, token_usage_json),
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId
             AND status = 'RUNNING'
             AND lease_owner = @workerId
             AND lease_epoch = @leaseEpoch
             AND (lease_expires_at IS NULL OR lease_expires_at > @now);`
        )
        .run({
          jobId,
          workerId,
          leaseEpoch,
          modelId: details?.modelId ?? null,
          providerName: details?.providerName ?? null,
          tokenUsageJson: details?.tokenUsage ? JSON.stringify(details.tokenUsage) : null,
          now,
        });

      if (res.changes === 0) {
        throw new VideoAiPlanningLeaseFencedError(
          `Cannot complete AI planning job "${jobId}" (worker="${workerId}", epoch=${leaseEpoch}).`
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

      const updated = this.sqlite.prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ?;').get(jobId);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async failOrRetryJob(
    jobId: string,
    workerId: string,
    leaseEpoch: number,
    errorCode: string,
    retryable: boolean,
    retryDelayMs = 5_000
  ): Promise<VideoAiPlanningJob> {
    const tx = this.sqlite.transaction((): VideoAiPlanningJob => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite.prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ?;').get(jobId) as any;

      if (
        !existing ||
        existing.status !== 'RUNNING' ||
        existing.lease_owner !== workerId ||
        existing.lease_epoch !== leaseEpoch ||
        (existing.lease_expires_at !== null && existing.lease_expires_at <= now)
      ) {
        throw new VideoAiPlanningLeaseFencedError(
          `Cannot fail/retry AI planning job "${jobId}" (worker="${workerId}", epoch=${leaseEpoch}).`
        );
      }

      const willRetry = retryable && existing.attempt_count < existing.max_attempts;
      const nextStatus: VideoAiPlanningJobStatus = willRetry ? 'RETRY_WAIT' : 'FAILED';
      const nextAvailableAt = willRetry
        ? new Date(Date.parse(now) + Math.max(0, retryDelayMs)).toISOString()
        : existing.available_at;

      this.sqlite
        .prepare(
          `UPDATE video_ai_planning_jobs
           SET status = @nextStatus,
               lease_owner = NULL,
               lease_expires_at = NULL,
               available_at = @nextAvailableAt,
               last_error_code = @errorCode,
               completed_at = CASE WHEN @nextStatus = 'FAILED' THEN @now ELSE completed_at END,
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId AND version = @version;`
        )
        .run({
          jobId,
          version: existing.version,
          nextStatus,
          nextAvailableAt,
          errorCode: errorCode.slice(0, 128),
          now,
        });

      this.insertEventInTx(
        {
          jobId,
          workspaceId: existing.workspace_id,
          eventType: willRetry ? 'JOB_RETRY_SCHEDULED' : 'JOB_FAILED',
          actorSubject: workerId,
          retryGeneration: existing.retry_generation,
          previousStatus: 'RUNNING',
          newStatus: nextStatus,
        },
        now
      );

      const updated = this.sqlite.prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ?;').get(jobId);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async cancelJob(
    jobId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<VideoAiPlanningJob> {
    const tx = this.sqlite.transaction((): VideoAiPlanningJob => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ? AND workspace_id = ?;')
        .get(jobId, workspaceId) as any;

      if (!existing) {
        throw new VideoAiPlanningJobNotFoundError(jobId, workspaceId);
      }
      if (existing.status !== 'QUEUED' && existing.status !== 'RETRY_WAIT') {
        throw new VideoAiPlanningJobStateConflictError(
          `AI planning job "${jobId}" cannot be cancelled from status "${existing.status}".`
        );
      }

      this.sqlite
        .prepare(
          `UPDATE video_ai_planning_jobs
           SET status = 'CANCELLED',
               completed_at = @now,
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId AND workspace_id = @workspaceId AND version = @version;`
        )
        .run({ jobId, workspaceId, version: existing.version, now });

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

      const updated = this.sqlite.prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ?;').get(jobId);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async retryFailedJob(
    jobId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<VideoAiPlanningJob> {
    const tx = this.sqlite.transaction((): VideoAiPlanningJob => {
      const now = assertValidClock(this.clock);
      const existing = this.sqlite
        .prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ? AND workspace_id = ?;')
        .get(jobId, workspaceId) as any;

      if (!existing) {
        throw new VideoAiPlanningJobNotFoundError(jobId, workspaceId);
      }
      if (existing.status !== 'FAILED') {
        throw new VideoAiPlanningJobStateConflictError(
          `Only FAILED AI planning jobs can be retried (current="${existing.status}").`
        );
      }

      const nextGen = existing.retry_generation + 1;
      this.sqlite
        .prepare(
          `UPDATE video_ai_planning_jobs
           SET status = 'QUEUED',
               attempt_count = 0,
               retry_generation = @nextGen,
               available_at = @now,
               completed_at = NULL,
               last_error_code = NULL,
               version = version + 1,
               updated_at = @now
           WHERE id = @jobId AND workspace_id = @workspaceId AND version = @version;`
        )
        .run({ jobId, workspaceId, nextGen, version: existing.version, now });

      this.insertEventInTx(
        {
          jobId,
          workspaceId,
          eventType: 'JOB_OPERATOR_RETRIED',
          actorSubject,
          retryGeneration: nextGen,
          previousStatus: 'FAILED',
          newStatus: 'QUEUED',
        },
        now
      );

      const updated = this.sqlite.prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ?;').get(jobId);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async getByIdInWorkspace(jobId: string, workspaceId: string): Promise<VideoAiPlanningJob | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM video_ai_planning_jobs WHERE id = ? AND workspace_id = ?;')
      .get(jobId, workspaceId);
    return row ? this.mapRow(row) : null;
  }

  async listByProjectInWorkspace(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoAiPlanningJob[]> {
    const rows = this.sqlite
      .prepare(
        'SELECT * FROM video_ai_planning_jobs WHERE video_project_id = ? AND workspace_id = ? ORDER BY created_at DESC;'
      )
      .all(videoProjectId, workspaceId);
    return rows.map((r) => this.mapRow(r));
  }

  async listEventsByJobInWorkspace(
    jobId: string,
    workspaceId: string
  ): Promise<VideoAiPlanningJobEvent[]> {
    const rows = this.sqlite
      .prepare(
        'SELECT * FROM video_ai_planning_job_events WHERE job_id = ? AND workspace_id = ? ORDER BY created_at ASC;'
      )
      .all(jobId, workspaceId) as any[];
    return rows.map((r) => ({
      id: r.id,
      jobId: r.job_id,
      workspaceId: r.workspace_id,
      eventType: r.event_type,
      actorSubject: r.actor_subject,
      retryGeneration: r.retry_generation,
      previousStatus: r.previous_status,
      newStatus: r.new_status,
      createdAt: r.created_at,
    }));
  }
}

export class SqliteVideoScenePlanRepository implements IVideoScenePlanRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: VideoScenePlanClockFn;

  constructor(
    dbOrInstance: DatabaseInstance | SqliteDatabase,
    options?: { clock?: VideoScenePlanClockFn | undefined }
  ) {
    this.sqlite = resolveSqlite(dbOrInstance);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  private mapRow(row: any): VideoScenePlanRecord {
    return {
      id: row.id,
      videoProjectId: row.video_project_id,
      workspaceId: row.workspace_id,
      planningJobId: row.planning_job_id,
      planRevision: row.plan_revision,
      status: row.status,
      promptVersion: row.prompt_version,
      modelId: row.model_id ?? null,
      scenePlanJson: JSON.parse(row.scene_plan_json),
      planHash: row.plan_hash,
      acceptedEdlRevision: row.accepted_edl_revision ?? null,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async saveProposedPlan(params: SaveProposedScenePlanParams): Promise<VideoScenePlanRecord> {
    const tx = this.sqlite.transaction((): VideoScenePlanRecord => {
      const now = assertValidClock(this.clock);

      const project = this.sqlite
        .prepare('SELECT id, workspace_id, status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.videoProjectId, params.workspaceId) as any;
      if (!project) {
        throw new VideoProjectNotFoundError(params.videoProjectId, params.workspaceId);
      }

      const job = this.sqlite
        .prepare('SELECT id FROM video_ai_planning_jobs WHERE id = ? AND workspace_id = ? AND video_project_id = ?;')
        .get(params.planningJobId, params.workspaceId, params.videoProjectId);
      if (!job) {
        throw new VideoAiPlanningJobNotFoundError(params.planningJobId, params.workspaceId);
      }

      const maxRow = this.sqlite
        .prepare(
          'SELECT COALESCE(MAX(plan_revision), 0) AS max_rev FROM video_scene_plans WHERE video_project_id = ? AND workspace_id = ?;'
        )
        .get(params.videoProjectId, params.workspaceId) as { max_rev: number };

      const currentRev = maxRow.max_rev;
      if (params.expectedRevision !== undefined && params.expectedRevision !== currentRev) {
        throw new VideoScenePlanRevisionConflictError(
          `Scene plan revision conflict: expected ${params.expectedRevision}, current is ${currentRev}.`
        );
      }

      const nextRevision = currentRev + 1;
      if (params.scenePlan.planRevision !== nextRevision) {
        throw new VideoScenePlanRevisionConflictError(
          `ScenePlan planRevision (${params.scenePlan.planRevision}) must equal next revision (${nextRevision}).`
        );
      }

      const id = `vspl_${crypto.randomUUID()}`;
      const planHash = computeCanonicalScenePlanHash(params.scenePlan);

      this.sqlite
        .prepare(
          `INSERT INTO video_scene_plans (
             id, video_project_id, workspace_id, planning_job_id, plan_revision, status,
             prompt_version, model_id, scene_plan_json, plan_hash, created_by, created_at, updated_at
           ) VALUES (
             @id, @videoProjectId, @workspaceId, @planningJobId, @planRevision, 'PROPOSED',
             @promptVersion, @modelId, @scenePlanJson, @planHash, @createdBy, @now, @now
           );`
        )
        .run({
          id,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          planningJobId: params.planningJobId,
          planRevision: nextRevision,
          promptVersion: params.scenePlan.promptVersion,
          modelId: params.modelId ?? null,
          scenePlanJson: JSON.stringify(params.scenePlan),
          planHash,
          createdBy: params.createdBy,
          now,
        });

      const inserted = this.sqlite.prepare('SELECT * FROM video_scene_plans WHERE id = ?;').get(id);
      return this.mapRow(inserted);
    });

    return tx.immediate();
  }

  async getByIdInWorkspace(
    planId: string,
    workspaceId: string
  ): Promise<VideoScenePlanRecord | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM video_scene_plans WHERE id = ? AND workspace_id = ?;')
      .get(planId, workspaceId);
    return row ? this.mapRow(row) : null;
  }

  async getLatestByProject(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoScenePlanRecord | null> {
    const row = this.sqlite
      .prepare(
        'SELECT * FROM video_scene_plans WHERE video_project_id = ? AND workspace_id = ? ORDER BY plan_revision DESC LIMIT 1;'
      )
      .get(videoProjectId, workspaceId);
    return row ? this.mapRow(row) : null;
  }

  async listByProject(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoScenePlanRecord[]> {
    const rows = this.sqlite
      .prepare(
        'SELECT * FROM video_scene_plans WHERE video_project_id = ? AND workspace_id = ? ORDER BY plan_revision DESC;'
      )
      .all(videoProjectId, workspaceId);
    return rows.map((r) => this.mapRow(r));
  }
}

export class SqliteVideoScenePlanReviewRepository implements IVideoScenePlanReviewRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: VideoScenePlanClockFn;

  constructor(
    dbOrInstance: DatabaseInstance | SqliteDatabase,
    options?: { clock?: VideoScenePlanClockFn | undefined }
  ) {
    this.sqlite = resolveSqlite(dbOrInstance);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  private mapReviewRow(row: any): VideoScenePlanReview {
    return {
      id: row.id,
      scenePlanId: row.scene_plan_id,
      videoProjectId: row.video_project_id,
      workspaceId: row.workspace_id,
      workflowStatus: row.workflow_status,
      candidateEdlJson: row.candidate_edl_json ? JSON.parse(row.candidate_edl_json) : null,
      candidateEdlHash: row.candidate_edl_hash ?? null,
      validationErrorsJson: row.validation_errors_json ? JSON.parse(row.validation_errors_json) : null,
      approvedEdlRevision: row.approved_edl_revision ?? null,
      reviewedBy: row.reviewed_by ?? null,
      decisionNotes: row.decision_notes ?? null,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private insertAuditInTx(
    params: {
      scenePlanId: string;
      videoProjectId: string;
      workspaceId: string;
      eventType: string;
      actorSubject: string;
      planRevision: number;
      previousWorkflowStatus: ScenePlanWorkflowState | null;
      newWorkflowStatus: ScenePlanWorkflowState;
      details?: Record<string, unknown> | undefined;
    },
    now: string
  ): void {
    this.sqlite
      .prepare(
        `INSERT INTO video_scene_plan_audit_events (
           id, scene_plan_id, video_project_id, workspace_id, event_type, actor_subject,
           plan_revision, previous_workflow_status, new_workflow_status, details_json, created_at
         ) VALUES (
           @id, @scenePlanId, @videoProjectId, @workspaceId, @eventType, @actorSubject,
           @planRevision, @previousWorkflowStatus, @newWorkflowStatus, @detailsJson, @now
         );`
      )
      .run({
        id: `vsae_${crypto.randomUUID()}`,
        scenePlanId: params.scenePlanId,
        videoProjectId: params.videoProjectId,
        workspaceId: params.workspaceId,
        eventType: params.eventType,
        actorSubject: params.actorSubject,
        planRevision: params.planRevision,
        previousWorkflowStatus: params.previousWorkflowStatus,
        newWorkflowStatus: params.newWorkflowStatus,
        detailsJson: params.details ? JSON.stringify(params.details) : null,
        now,
      });
  }

  private ensureReviewInTx(
    scenePlanId: string,
    workspaceId: string,
    actorSubject: string,
    now: string
  ): { reviewRow: any; planRow: any } {
    const planRow = this.sqlite
      .prepare('SELECT * FROM video_scene_plans WHERE id = ? AND workspace_id = ?;')
      .get(scenePlanId, workspaceId) as any;
    if (!planRow) {
      throw new VideoScenePlanNotFoundError(scenePlanId, workspaceId);
    }

    let reviewRow = this.sqlite
      .prepare('SELECT * FROM video_scene_plan_reviews WHERE scene_plan_id = ? AND workspace_id = ?;')
      .get(scenePlanId, workspaceId) as any;

    if (!reviewRow) {
      const id = `vspr_${crypto.randomUUID()}`;
      this.sqlite
        .prepare(
          `INSERT INTO video_scene_plan_reviews (
             id, scene_plan_id, video_project_id, workspace_id, workflow_status,
             version, created_at, updated_at
           ) VALUES (
             @id, @scenePlanId, @videoProjectId, @workspaceId, 'HUMAN_REVIEW_REQUIRED',
             1, @now, @now
           );`
        )
        .run({
          id,
          scenePlanId,
          videoProjectId: planRow.video_project_id,
          workspaceId,
          now,
        });

      this.insertAuditInTx(
        {
          scenePlanId,
          videoProjectId: planRow.video_project_id,
          workspaceId,
          eventType: 'HUMAN_REVIEW_INITIALIZED',
          actorSubject,
          planRevision: planRow.plan_revision,
          previousWorkflowStatus: 'AI_PROPOSAL_GENERATED',
          newWorkflowStatus: 'HUMAN_REVIEW_REQUIRED',
        },
        now
      );

      reviewRow = this.sqlite
        .prepare('SELECT * FROM video_scene_plan_reviews WHERE id = ?;')
        .get(id);
    }

    return { reviewRow, planRow };
  }

  async getOrInitReview(
    scenePlanId: string,
    workspaceId: string,
    actorSubject = 'system_review_init'
  ): Promise<VideoScenePlanReview> {
    const tx = this.sqlite.transaction((): VideoScenePlanReview => {
      const now = assertValidClock(this.clock);
      const { reviewRow } = this.ensureReviewInTx(scenePlanId, workspaceId, actorSubject, now);
      return this.mapReviewRow(reviewRow);
    });
    return tx.immediate();
  }

  private verifyLinkedValidatedAssetsInTx(
    videoProjectId: string,
    workspaceId: string,
    assetIds: Iterable<string>
  ): void {
    for (const assetId of assetIds) {
      const linked = this.sqlite
        .prepare(
          `SELECT ma.status, ma.storage_state
           FROM video_project_assets vpa
           INNER JOIN media_assets ma
             ON ma.id = vpa.asset_id AND ma.workspace_id = vpa.workspace_id
           WHERE vpa.video_project_id = ? AND vpa.asset_id = ? AND vpa.workspace_id = ?;`
        )
        .get(videoProjectId, assetId, workspaceId) as
        | { status: string; storage_state: string }
        | undefined;
      if (!linked || linked.status !== 'VALIDATED' || linked.storage_state !== 'COMMITTED') {
        throw new VideoEdlAssetValidationError(
          `Asset "${assetId}" is not a linked VALIDATED+COMMITTED asset in project "${videoProjectId}".`
        );
      }
    }
  }

  async editScenePlanRevision(params: {
    videoProjectId: string;
    workspaceId: string;
    sourcePlanId: string;
    input: EditScenePlanInput;
    actorSubject: string;
  }): Promise<{ plan: VideoScenePlanRecord; review: VideoScenePlanReview }> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);

      const project = this.sqlite
        .prepare('SELECT status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.videoProjectId, params.workspaceId) as { status: string } | undefined;
      if (!project || project.status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError('Cannot edit scene plan for archived or missing project.');
      }

      const sourcePlan = this.sqlite
        .prepare(
          'SELECT * FROM video_scene_plans WHERE id = ? AND workspace_id = ? AND video_project_id = ?;'
        )
        .get(params.sourcePlanId, params.workspaceId, params.videoProjectId) as any;

      if (!sourcePlan) {
        throw new VideoScenePlanNotFoundError(params.sourcePlanId, params.workspaceId);
      }

      const maxRow = this.sqlite
        .prepare(
          'SELECT COALESCE(MAX(plan_revision), 0) AS max_rev FROM video_scene_plans WHERE video_project_id = ? AND workspace_id = ?;'
        )
        .get(params.videoProjectId, params.workspaceId) as { max_rev: number };

      if (params.input.expectedRevision !== maxRow.max_rev) {
        throw new VideoScenePlanRevisionConflictError(
          `Scene plan revision conflict: expected ${params.input.expectedRevision}, current is ${maxRow.max_rev}.`
        );
      }

      const oldPlanJson = JSON.parse(sourcePlan.scene_plan_json) as ScenePlanV1;
      const nextRev = maxRow.max_rev + 1;

      const candidatePlanPayload = {
        ...oldPlanJson,
        planRevision: nextRev,
        narrativeSummary: params.input.narrativeSummary ?? oldPlanJson.narrativeSummary,
        scenes: params.input.scenes,
        ...(params.input.audioPlan !== undefined ? { audioPlan: params.input.audioPlan } : {}),
      };

      const validated = ScenePlanV1Schema.safeParse(candidatePlanPayload);
      if (!validated.success) {
        throw new VideoScenePlanReviewConflictError(
          `Edited scene plan failed schema validation: ${validated.error.issues.map((i) => i.message).join('; ')}`
        );
      }

      // Verify all edited assetIds exist in workspace, are linked to project, and are VALIDATED + COMMITTED
      const assetIds = new Set<string>();
      for (const sc of validated.data.scenes) {
        if (sc.suggestedAssetId) assetIds.add(sc.suggestedAssetId);
      }
      if (validated.data.audioPlan?.voiceoverAssetId) {
        assetIds.add(validated.data.audioPlan.voiceoverAssetId);
      }
      if (validated.data.audioPlan?.backgroundMusicAssetId) {
        assetIds.add(validated.data.audioPlan.backgroundMusicAssetId);
      }
      this.verifyLinkedValidatedAssetsInTx(params.videoProjectId, params.workspaceId, assetIds);

      // Supersede older PROPOSED revisions safely (allowed by trigger since content columns untouched)
      this.sqlite
        .prepare(
          `UPDATE video_scene_plans
           SET status = 'SUPERSEDED', updated_at = @now
           WHERE video_project_id = @videoProjectId AND workspace_id = @workspaceId AND status = 'PROPOSED';`
        )
        .run({ videoProjectId: params.videoProjectId, workspaceId: params.workspaceId, now });

      const newPlanId = `vspl_${crypto.randomUUID()}`;
      const newHash = computeCanonicalScenePlanHash(validated.data);
      this.sqlite
        .prepare(
          `INSERT INTO video_scene_plans (
             id, video_project_id, workspace_id, planning_job_id, plan_revision, status,
             prompt_version, model_id, scene_plan_json, plan_hash, created_by, created_at, updated_at
           ) VALUES (
             @id, @videoProjectId, @workspaceId, @planningJobId, @planRevision, 'PROPOSED',
             @promptVersion, @modelId, @scenePlanJson, @planHash, @createdBy, @now, @now
           );`
        )
        .run({
          id: newPlanId,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          planningJobId: sourcePlan.planning_job_id,
          planRevision: nextRev,
          promptVersion: validated.data.promptVersion,
          modelId: sourcePlan.model_id ?? null,
          scenePlanJson: JSON.stringify(validated.data),
          planHash: newHash,
          createdBy: params.actorSubject,
          now,
        });

      const reviewId = `vspr_${crypto.randomUUID()}`;
      this.sqlite
        .prepare(
          `INSERT INTO video_scene_plan_reviews (
             id, scene_plan_id, video_project_id, workspace_id, workflow_status,
             reviewed_by, decision_notes, version, created_at, updated_at
           ) VALUES (
             @reviewId, @scenePlanId, @videoProjectId, @workspaceId, 'PROPOSAL_EDITED',
             @actorSubject, @decisionNotes, 1, @now, @now
           );`
        )
        .run({
          reviewId,
          scenePlanId: newPlanId,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          actorSubject: params.actorSubject,
          decisionNotes: params.input.editNotes ?? null,
          now,
        });

      this.insertAuditInTx(
        {
          scenePlanId: newPlanId,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          eventType: 'PROPOSAL_EDITED_BY_OPERATOR',
          actorSubject: params.actorSubject,
          planRevision: nextRev,
          previousWorkflowStatus: 'HUMAN_REVIEW_REQUIRED',
          newWorkflowStatus: 'PROPOSAL_EDITED',
          details: { sourcePlanId: params.sourcePlanId, editNotes: params.input.editNotes },
        },
        now
      );

      const planRow = this.sqlite.prepare('SELECT * FROM video_scene_plans WHERE id = ?;').get(newPlanId) as any;
      const reviewRow = this.sqlite.prepare('SELECT * FROM video_scene_plan_reviews WHERE id = ?;').get(reviewId);

      return {
        plan: {
          id: planRow.id,
          videoProjectId: planRow.video_project_id,
          workspaceId: planRow.workspace_id,
          planningJobId: planRow.planning_job_id,
          planRevision: planRow.plan_revision,
          status: planRow.status,
          promptVersion: planRow.prompt_version,
          modelId: planRow.model_id ?? null,
          scenePlanJson: JSON.parse(planRow.scene_plan_json),
          planHash: planRow.plan_hash,
          acceptedEdlRevision: planRow.accepted_edl_revision ?? null,
          createdBy: planRow.created_by,
          createdAt: planRow.created_at,
          updatedAt: planRow.updated_at,
        },
        review: this.mapReviewRow(reviewRow),
      };
    });

    return tx.immediate();
  }

  async recordRejectProposal(params: {
    scenePlanId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    decisionNotes?: string | undefined;
    actorSubject: string;
  }): Promise<VideoScenePlanReview> {
    const tx = this.sqlite.transaction((): VideoScenePlanReview => {
      const now = assertValidClock(this.clock);
      const { reviewRow, planRow } = this.ensureReviewInTx(
        params.scenePlanId,
        params.workspaceId,
        params.actorSubject,
        now
      );

      if (params.expectedVersion !== undefined && reviewRow.version !== params.expectedVersion) {
        throw new VideoScenePlanReviewConflictError(
          `Review version conflict: expected ${params.expectedVersion}, actual ${reviewRow.version}.`
        );
      }
      if (reviewRow.workflow_status === 'EDL_APPROVED') {
        throw new VideoScenePlanReviewConflictError('Cannot reject an already approved EDL plan.');
      }
      if (reviewRow.workflow_status === 'PROPOSAL_REJECTED') {
        throw new VideoScenePlanReviewConflictError('Scene plan proposal is already rejected.');
      }

      const prev = reviewRow.workflow_status as ScenePlanWorkflowState;
      this.sqlite
        .prepare(
          `UPDATE video_scene_plan_reviews
           SET workflow_status = 'PROPOSAL_REJECTED',
               reviewed_by = @actorSubject,
               decision_notes = COALESCE(@decisionNotes, decision_notes),
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({
          id: reviewRow.id,
          version: reviewRow.version,
          actorSubject: params.actorSubject,
          decisionNotes: params.decisionNotes ?? null,
          now,
        });

      this.sqlite
        .prepare(`UPDATE video_scene_plans SET status = 'REJECTED', updated_at = @now WHERE id = @planId;`)
        .run({ planId: params.scenePlanId, now });

      this.insertAuditInTx(
        {
          scenePlanId: params.scenePlanId,
          videoProjectId: planRow.video_project_id,
          workspaceId: params.workspaceId,
          eventType: 'PROPOSAL_REJECTED_BY_OPERATOR',
          actorSubject: params.actorSubject,
          planRevision: planRow.plan_revision,
          previousWorkflowStatus: prev,
          newWorkflowStatus: 'PROPOSAL_REJECTED',
          details: params.decisionNotes ? { decisionNotes: params.decisionNotes } : undefined,
        },
        now
      );

      const updated = this.sqlite.prepare('SELECT * FROM video_scene_plan_reviews WHERE id = ?;').get(reviewRow.id);
      return this.mapReviewRow(updated);
    });
    return tx.immediate();
  }

  async recordCandidateEdlValidation(params: {
    scenePlanId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    candidateEdlJson: Record<string, unknown> | null;
    candidateEdlHash: string | null;
    validationErrors: string[] | null;
    decisionNotes?: string | undefined;
    actorSubject: string;
  }): Promise<VideoScenePlanReview> {
    const tx = this.sqlite.transaction((): VideoScenePlanReview => {
      const now = assertValidClock(this.clock);
      const { reviewRow, planRow } = this.ensureReviewInTx(
        params.scenePlanId,
        params.workspaceId,
        params.actorSubject,
        now
      );

      if (params.expectedVersion !== undefined && reviewRow.version !== params.expectedVersion) {
        throw new VideoScenePlanReviewConflictError(
          `Review version conflict: expected ${params.expectedVersion}, actual ${reviewRow.version}.`
        );
      }
      if (reviewRow.workflow_status === 'PROPOSAL_REJECTED') {
        throw new VideoScenePlanReviewConflictError('Rejected scene plan cannot be accepted.');
      }
      if (reviewRow.workflow_status === 'EDL_APPROVED') {
        throw new VideoScenePlanReviewConflictError('Plan EDL is already explicitly approved.');
      }

      const prev = reviewRow.workflow_status as ScenePlanWorkflowState;
      const passed = !params.validationErrors || params.validationErrors.length === 0;
      const nextStatus: ScenePlanWorkflowState = passed ? 'EDL_VALIDATION_PASSED' : 'EDL_VALIDATION_FAILED';

      this.insertAuditInTx(
        {
          scenePlanId: params.scenePlanId,
          videoProjectId: planRow.video_project_id,
          workspaceId: params.workspaceId,
          eventType: 'PROPOSAL_ACCEPTED_FOR_CONVERSION',
          actorSubject: params.actorSubject,
          planRevision: planRow.plan_revision,
          previousWorkflowStatus: prev,
          newWorkflowStatus: 'PROPOSAL_ACCEPTED',
        },
        now
      );
      this.insertAuditInTx(
        {
          scenePlanId: params.scenePlanId,
          videoProjectId: planRow.video_project_id,
          workspaceId: params.workspaceId,
          eventType: 'EDL_CANDIDATE_GENERATED',
          actorSubject: params.actorSubject,
          planRevision: planRow.plan_revision,
          previousWorkflowStatus: 'PROPOSAL_ACCEPTED',
          newWorkflowStatus: 'EDL_CANDIDATE_GENERATED',
          details: params.candidateEdlHash ? { candidateEdlHash: params.candidateEdlHash } : undefined,
        },
        now
      );

      this.sqlite
        .prepare(
          `UPDATE video_scene_plan_reviews
           SET workflow_status = @nextStatus,
               candidate_edl_json = @candidateEdlJson,
               candidate_edl_hash = @candidateEdlHash,
               validation_errors_json = @validationErrorsJson,
               reviewed_by = @actorSubject,
               decision_notes = COALESCE(@decisionNotes, decision_notes),
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({
          id: reviewRow.id,
          version: reviewRow.version,
          nextStatus,
          candidateEdlJson: params.candidateEdlJson ? JSON.stringify(params.candidateEdlJson) : null,
          candidateEdlHash: params.candidateEdlHash,
          validationErrorsJson: params.validationErrors ? JSON.stringify(params.validationErrors) : null,
          actorSubject: params.actorSubject,
          decisionNotes: params.decisionNotes ?? null,
          now,
        });

      this.insertAuditInTx(
        {
          scenePlanId: params.scenePlanId,
          videoProjectId: planRow.video_project_id,
          workspaceId: params.workspaceId,
          eventType: passed ? 'EDL_VALIDATION_PASSED' : 'EDL_VALIDATION_FAILED',
          actorSubject: params.actorSubject,
          planRevision: planRow.plan_revision,
          previousWorkflowStatus: 'EDL_CANDIDATE_GENERATED',
          newWorkflowStatus: nextStatus,
          details: params.validationErrors ? { errors: params.validationErrors } : undefined,
        },
        now
      );

      const updated = this.sqlite.prepare('SELECT * FROM video_scene_plan_reviews WHERE id = ?;').get(reviewRow.id);
      return this.mapReviewRow(updated);
    });
    return tx.immediate();
  }

  async approveCandidateEdl(params: {
    scenePlanId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    expectedEdlRevision?: number | undefined;
    decisionNotes?: string | undefined;
    idempotencyKey?: string | undefined;
    requestHash?: string | undefined;
    actorSubject: string;
  }): Promise<{ review: VideoScenePlanReview; approvedEdlRevision: number; idempotentReplay?: boolean }> {
    const tx = this.sqlite.transaction(() => {
      const now = assertValidClock(this.clock);
      const { reviewRow, planRow } = this.ensureReviewInTx(
        params.scenePlanId,
        params.workspaceId,
        params.actorSubject,
        now
      );

      if (params.idempotencyKey) {
        const priorApproval = this.sqlite
          .prepare(
            `SELECT scene_plan_id, details_json
             FROM video_scene_plan_audit_events
             WHERE workspace_id = ?
               AND event_type = 'EDL_EXPLICITLY_APPROVED'
               AND json_extract(details_json, '$.idempotencyKey') = ?
             LIMIT 1;`
          )
          .get(params.workspaceId, params.idempotencyKey) as
          | { scene_plan_id: string; details_json: string }
          | undefined;

        if (priorApproval) {
          const priorDetails = JSON.parse(priorApproval.details_json) as {
            approvedEdlRevision?: number;
            requestHash?: string | null;
          };
          const incomingHash = params.requestHash ?? null;
          if (
            priorApproval.scene_plan_id !== params.scenePlanId ||
            (priorDetails.requestHash ?? null) !== incomingHash
          ) {
            throw new VideoScenePlanApprovalIdempotencyConflictError(params.idempotencyKey);
          }
          if (
            reviewRow.workflow_status === 'EDL_APPROVED' &&
            typeof reviewRow.approved_edl_revision === 'number'
          ) {
            return {
              review: this.mapReviewRow(reviewRow),
              approvedEdlRevision: reviewRow.approved_edl_revision,
              idempotentReplay: true,
            };
          }
        }
      }

      if (reviewRow.workflow_status === 'EDL_APPROVED') {
        throw new VideoScenePlanReviewConflictError(
          `Cannot approve EDL: plan "${params.scenePlanId}" is already EDL_APPROVED (approvedEdlRevision=${reviewRow.approved_edl_revision ?? 'unknown'}).`
        );
      }

      if (params.expectedVersion !== undefined && reviewRow.version !== params.expectedVersion) {
        throw new VideoScenePlanReviewConflictError(
          `Review version conflict: expected ${params.expectedVersion}, actual ${reviewRow.version}.`
        );
      }
      if (reviewRow.workflow_status !== 'EDL_VALIDATION_PASSED' || !reviewRow.candidate_edl_json) {
        throw new VideoScenePlanReviewConflictError(
          `Cannot approve EDL: workflow status must be EDL_VALIDATION_PASSED (current="${reviewRow.workflow_status}").`
        );
      }

      const project = this.sqlite
        .prepare('SELECT status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(planRow.video_project_id, params.workspaceId) as { status: string } | undefined;
      if (!project || project.status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError('Cannot approve EDL for archived or missing project.');
      }

      const currentEdlRow = this.sqlite
        .prepare(
          'SELECT revision FROM video_project_edls WHERE video_project_id = ? AND workspace_id = ? AND is_current = 1;'
        )
        .get(planRow.video_project_id, params.workspaceId) as { revision: number } | undefined;
      const currentEdlRev = currentEdlRow?.revision ?? 0;

      if (params.expectedEdlRevision !== undefined && params.expectedEdlRevision !== currentEdlRev) {
        throw new VideoEdlRevisionConflictError(
          `EDL revision conflict: expected ${params.expectedEdlRevision}, current is ${currentEdlRev}.`
        );
      }

      const nextEdlRev = currentEdlRev + 1;
      const candidateRaw = JSON.parse(reviewRow.candidate_edl_json);
      const parsedEdl = VideoEdlV1Schema.parse({
        ...candidateRaw,
        edlRevision: nextEdlRev,
      });

      // Re-verify all referenced EDL assets are still linked and VALIDATED+COMMITTED (closes TOCTOU after /accept)
      const assetIds = new Set<string>();
      for (const clip of parsedEdl.videoClips) {
        assetIds.add(clip.assetId);
      }
      for (const track of parsedEdl.audioTracks) {
        assetIds.add(track.assetId);
      }
      if (parsedEdl.subtitles.enabled && parsedEdl.subtitles.source?.kind === 'ASSET') {
        assetIds.add(parsedEdl.subtitles.source.assetId);
      }
      this.verifyLinkedValidatedAssetsInTx(planRow.video_project_id, params.workspaceId, assetIds);

      if (currentEdlRev > 0) {
        this.sqlite
          .prepare(
            'UPDATE video_project_edls SET is_current = 0 WHERE video_project_id = ? AND workspace_id = ? AND is_current = 1;'
          )
          .run(planRow.video_project_id, params.workspaceId);
      }

      const edlId = `vedl_${crypto.randomUUID()}`;
      const edlHash = computeCanonicalEdlHash(parsedEdl);
      this.sqlite
        .prepare(
          `INSERT INTO video_project_edls (
             id, video_project_id, workspace_id, revision, is_current, edl_json, edl_hash, created_by, created_at
           ) VALUES (
             @id, @videoProjectId, @workspaceId, @revision, 1, @edlJson, @edlHash, @createdBy, @now
           );`
        )
        .run({
          id: edlId,
          videoProjectId: planRow.video_project_id,
          workspaceId: params.workspaceId,
          revision: nextEdlRev,
          edlJson: JSON.stringify(parsedEdl),
          edlHash,
          createdBy: params.actorSubject,
          now,
        });

      this.sqlite
        .prepare(
          `UPDATE video_scene_plan_reviews
           SET workflow_status = 'EDL_APPROVED',
               approved_edl_revision = @nextEdlRev,
               reviewed_by = @actorSubject,
               decision_notes = COALESCE(@decisionNotes, decision_notes),
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({
          id: reviewRow.id,
          version: reviewRow.version,
          nextEdlRev,
          actorSubject: params.actorSubject,
          decisionNotes: params.decisionNotes ?? null,
          now,
        });

      this.sqlite
        .prepare(
          `UPDATE video_scene_plans
           SET status = 'ACCEPTED',
               accepted_edl_revision = @nextEdlRev,
               updated_at = @now
           WHERE id = @planId;`
        )
        .run({ planId: params.scenePlanId, nextEdlRev, now });

      this.insertAuditInTx(
        {
          scenePlanId: params.scenePlanId,
          videoProjectId: planRow.video_project_id,
          workspaceId: params.workspaceId,
          eventType: 'EDL_EXPLICITLY_APPROVED',
          actorSubject: params.actorSubject,
          planRevision: planRow.plan_revision,
          previousWorkflowStatus: 'EDL_VALIDATION_PASSED',
          newWorkflowStatus: 'EDL_APPROVED',
          details: {
            approvedEdlRevision: nextEdlRev,
            edlHash,
            ...(params.idempotencyKey
              ? {
                  idempotencyKey: params.idempotencyKey,
                  requestHash: params.requestHash ?? null,
                }
              : {}),
          },
        },
        now
      );

      const updated = this.sqlite.prepare('SELECT * FROM video_scene_plan_reviews WHERE id = ?;').get(reviewRow.id);
      return {
        review: this.mapReviewRow(updated),
        approvedEdlRevision: nextEdlRev,
        idempotentReplay: false,
      };
    });

    return tx.immediate();
  }

  async listAuditEvents(
    scenePlanId: string,
    workspaceId: string
  ): Promise<VideoScenePlanAuditEvent[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM video_scene_plan_audit_events
         WHERE scene_plan_id = ? AND workspace_id = ?
         ORDER BY created_at ASC;`
      )
      .all(scenePlanId, workspaceId) as any[];
    return rows.map((r) => ({
      id: r.id,
      scenePlanId: r.scene_plan_id,
      videoProjectId: r.video_project_id,
      workspaceId: r.workspace_id,
      eventType: r.event_type,
      actorSubject: r.actor_subject,
      planRevision: r.plan_revision,
      previousWorkflowStatus: r.previous_workflow_status ?? null,
      newWorkflowStatus: r.new_workflow_status,
      detailsJson: r.details_json ? JSON.parse(r.details_json) : null,
      createdAt: r.created_at,
    }));
  }
}
