import crypto from 'node:crypto';
import type {
  IntelligentWorkflowState,
  VideoIntelligentWorkflow,
  VideoIntelligentWorkflowEvent,
} from '@infloura/schemas';
import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  CheckpointWorkflowStageParams,
  EnqueueIntelligentWorkflowParams,
  EnqueueIntelligentWorkflowResult,
  IVideoIntelligentWorkflowRepository,
} from '../interfaces/video-editing-orchestrator.interface.js';
import { VideoProjectNotFoundError, VideoProjectStateConflictError } from './video-editing.repository.js';

export class VideoIntelligentWorkflowNotFoundError extends Error {
  constructor(workflowId: string, workspaceId: string) {
    super(`Video intelligent workflow "${workflowId}" not found in workspace "${workspaceId}".`);
    this.name = 'VideoIntelligentWorkflowNotFoundError';
  }
}

export class VideoIntelligentWorkflowIdempotencyConflictError extends Error {
  constructor(idempotencyKey: string) {
    super(`Idempotency key "${idempotencyKey}" already used with a different workflow request.`);
    this.name = 'VideoIntelligentWorkflowIdempotencyConflictError';
  }
}

export class VideoIntelligentWorkflowStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoIntelligentWorkflowStateConflictError';
  }
}

export class VideoIntelligentWorkflowLeaseFencedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoIntelligentWorkflowLeaseFencedError';
  }
}

function resolveSqlite(dbOrInstance: DatabaseInstance | SqliteDatabase): SqliteDatabase {
  return 'sqlite' in dbOrInstance ? dbOrInstance.sqlite : dbOrInstance;
}

const CLAIMABLE_INFLIGHT_STATES = [
  'BRIEF_VALIDATED',
  'RETRY_WAIT',
  'CONTENT_ANALYZED',
  'ASSETS_ANALYZED',
  'PLANNING_QUEUED',
  'PLANNING_COMPLETED',
  'CANDIDATE_EDL_VALIDATED',
  'QUALITY_EVALUATED',
  'REVISION_PROPOSED',
];

export class SqliteVideoIntelligentWorkflowRepository implements IVideoIntelligentWorkflowRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: () => string;

  constructor(
    dbOrInstance: DatabaseInstance | SqliteDatabase,
    options?: { clock?: (() => string) | undefined }
  ) {
    this.sqlite = resolveSqlite(dbOrInstance);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  private mapRow(row: any): VideoIntelligentWorkflow {
    return {
      id: row.id,
      videoProjectId: row.video_project_id,
      workspaceId: row.workspace_id,
      idempotencyKey: row.idempotency_key,
      requestHash: row.request_hash,
      status: row.status,
      inputJson: JSON.parse(row.input_json),
      correlationId: row.correlation_id,
      planningJobId: row.planning_job_id ?? null,
      scenePlanId: row.scene_plan_id ?? null,
      scenePlanRevision: row.scene_plan_revision ?? null,
      qualityEvaluationId: row.quality_evaluation_id ?? null,
      revisionProposalId: row.revision_proposal_id ?? null,
      approvedEdlRevision: row.approved_edl_revision ?? null,
      renderJobId: row.render_job_id ?? null,
      attemptCount: row.attempt_count,
      maxAttempts: row.max_attempts,
      retryGeneration: row.retry_generation,
      leaseOwner: row.lease_owner ?? null,
      leaseExpiresAt: row.lease_expires_at ?? null,
      leaseEpoch: row.lease_epoch,
      version: row.version,
      availableAt: row.available_at,
      lastErrorCode: row.last_error_code ?? null,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private appendEventInTx(
    params: {
      workflowId: string;
      videoProjectId: string;
      workspaceId: string;
      eventType: string;
      actorSubject: string;
      correlationId: string;
      previousStatus: IntelligentWorkflowState | null;
      newStatus: IntelligentWorkflowState;
      leaseEpoch: number;
      details?: Record<string, unknown> | undefined;
    },
    now: string
  ): void {
    this.sqlite
      .prepare(
        `INSERT INTO video_intelligent_editing_workflow_events (
           id, workflow_id, video_project_id, workspace_id, event_type,
           actor_subject, correlation_id, previous_status, new_status,
           lease_epoch, details_json, created_at
         ) VALUES (
           @id, @workflowId, @videoProjectId, @workspaceId, @eventType,
           @actorSubject, @correlationId, @previousStatus, @newStatus,
           @leaseEpoch, @detailsJson, @now
         );`
      )
      .run({
        id: `viwe_${crypto.randomUUID()}`,
        workflowId: params.workflowId,
        videoProjectId: params.videoProjectId,
        workspaceId: params.workspaceId,
        eventType: params.eventType,
        actorSubject: params.actorSubject,
        correlationId: params.correlationId,
        previousStatus: params.previousStatus,
        newStatus: params.newStatus,
        leaseEpoch: params.leaseEpoch,
        detailsJson: params.details ? JSON.stringify(params.details) : null,
        now,
      });
  }

  async enqueueWorkflow(
    params: EnqueueIntelligentWorkflowParams
  ): Promise<EnqueueIntelligentWorkflowResult> {
    const tx = this.sqlite.transaction((): EnqueueIntelligentWorkflowResult => {
      const now = this.clock();
      const project = this.sqlite
        .prepare('SELECT status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.videoProjectId, params.workspaceId) as { status: string } | undefined;
      if (!project) {
        throw new VideoProjectNotFoundError(params.videoProjectId, params.workspaceId);
      }
      if (project.status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError('Cannot start workflow for an archived project.');
      }

      const existing = this.sqlite
        .prepare(
          'SELECT * FROM video_intelligent_editing_workflows WHERE workspace_id = ? AND idempotency_key = ?;'
        )
        .get(params.workspaceId, params.idempotencyKey) as any | undefined;
      if (existing) {
        if (
          existing.video_project_id !== params.videoProjectId ||
          existing.request_hash !== params.requestHash
        ) {
          throw new VideoIntelligentWorkflowIdempotencyConflictError(params.idempotencyKey);
        }
        return { workflow: this.mapRow(existing), idempotentReplay: true };
      }

      const id = `viwf_${crypto.randomUUID()}`;
      this.sqlite
        .prepare(
          `INSERT INTO video_intelligent_editing_workflows (
             id, video_project_id, workspace_id, idempotency_key, request_hash,
             status, input_json, correlation_id, attempt_count, max_attempts,
             retry_generation, lease_epoch, version, available_at, created_by,
             created_at, updated_at
           ) VALUES (
             @id, @videoProjectId, @workspaceId, @idempotencyKey, @requestHash,
             'BRIEF_VALIDATED', @inputJson, @correlationId, 0, @maxAttempts,
             0, 0, 1, @now, @createdBy,
             @now, @now
           );`
        )
        .run({
          id,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          idempotencyKey: params.idempotencyKey,
          requestHash: params.requestHash,
          inputJson: JSON.stringify(params.input),
          correlationId: params.correlationId,
          maxAttempts: params.input.maxAttempts ?? 3,
          createdBy: params.createdBy,
          now,
        });

      this.appendEventInTx(
        {
          workflowId: id,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          eventType: 'WORKFLOW_ENQUEUED',
          actorSubject: params.createdBy,
          correlationId: params.correlationId,
          previousStatus: null,
          newStatus: 'BRIEF_VALIDATED',
          leaseEpoch: 0,
        },
        now
      );

      const inserted = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(id);
      return { workflow: this.mapRow(inserted), idempotentReplay: false };
    });

    return tx.immediate();
  }

  async claimNextDueWorkflow(
    workerId: string,
    leaseDurationMs = 60_000
  ): Promise<VideoIntelligentWorkflow | null> {
    const tx = this.sqlite.transaction((): VideoIntelligentWorkflow | null => {
      const now = this.clock();
      const nowMs = Date.parse(now);
      const leaseExpiresAt = new Date(nowMs + leaseDurationMs).toISOString();

      const candidate = this.sqlite
        .prepare(
          `SELECT * FROM video_intelligent_editing_workflows
           WHERE (
             (status IN ('BRIEF_VALIDATED', 'RETRY_WAIT') AND available_at <= @now)
             OR (
               status IN (${CLAIMABLE_INFLIGHT_STATES.map((s) => `'${s}'`).join(', ')})
               AND lease_expires_at IS NOT NULL
               AND lease_expires_at <= @now
             )
           )
           AND (lease_expires_at IS NULL OR lease_expires_at <= @now)
           ORDER BY available_at ASC, created_at ASC
           LIMIT 1;`
        )
        .get({ now }) as any | undefined;

      if (!candidate) return null;

      if (candidate.attempt_count >= candidate.max_attempts) {
        this.sqlite
          .prepare(
            `UPDATE video_intelligent_editing_workflows
             SET status = 'FAILED',
                 lease_owner = NULL,
                 lease_expires_at = NULL,
                 last_error_code = COALESCE(last_error_code, 'MAX_ATTEMPTS_EXHAUSTED'),
                 version = version + 1,
                 updated_at = @now
             WHERE id = @id AND version = @version;`
          )
          .run({ id: candidate.id, version: candidate.version, now });
        this.appendEventInTx(
          {
            workflowId: candidate.id,
            videoProjectId: candidate.video_project_id,
            workspaceId: candidate.workspace_id,
            eventType: 'WORKFLOW_FAILED_MAX_ATTEMPTS',
            actorSubject: workerId,
            correlationId: candidate.correlation_id,
            previousStatus: candidate.status,
            newStatus: 'FAILED',
            leaseEpoch: candidate.lease_epoch,
          },
          now
        );
        return null;
      }

      const nextEpoch = candidate.lease_epoch + 1;
      const resumeStatus: IntelligentWorkflowState =
        candidate.status === 'RETRY_WAIT' ? 'BRIEF_VALIDATED' : candidate.status;

      const upd = this.sqlite
        .prepare(
          `UPDATE video_intelligent_editing_workflows
           SET status = @resumeStatus,
               attempt_count = attempt_count + 1,
               lease_owner = @workerId,
               lease_expires_at = @leaseExpiresAt,
               lease_epoch = @nextEpoch,
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({
          id: candidate.id,
          version: candidate.version,
          resumeStatus,
          workerId,
          leaseExpiresAt,
          nextEpoch,
          now,
        });
      if (upd.changes !== 1) return null;

      this.appendEventInTx(
        {
          workflowId: candidate.id,
          videoProjectId: candidate.video_project_id,
          workspaceId: candidate.workspace_id,
          eventType: 'WORKFLOW_LEASE_CLAIMED',
          actorSubject: workerId,
          correlationId: candidate.correlation_id,
          previousStatus: candidate.status,
          newStatus: resumeStatus,
          leaseEpoch: nextEpoch,
        },
        now
      );

      const claimed = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(candidate.id);
      return this.mapRow(claimed);
    });

    return tx.immediate();
  }

  async renewLease(
    workflowId: string,
    workerId: string,
    leaseEpoch: number,
    leaseDurationMs = 60_000
  ): Promise<VideoIntelligentWorkflow> {
    const tx = this.sqlite.transaction((): VideoIntelligentWorkflow => {
      const now = this.clock();
      const row = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(workflowId) as any | undefined;
      if (!row || row.lease_owner !== workerId || row.lease_epoch !== leaseEpoch) {
        throw new VideoIntelligentWorkflowLeaseFencedError(
          `Lease renewal fenced for workflow "${workflowId}" (epoch=${leaseEpoch}).`
        );
      }
      const nextExp = new Date(Date.parse(now) + leaseDurationMs).toISOString();
      this.sqlite
        .prepare(
          `UPDATE video_intelligent_editing_workflows
           SET lease_expires_at = @nextExp, version = version + 1, updated_at = @now
           WHERE id = @id AND lease_owner = @workerId AND lease_epoch = @leaseEpoch;`
        )
        .run({ id: workflowId, workerId, leaseEpoch, nextExp, now });

      const updated = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(workflowId);
      return this.mapRow(updated);
    });
    return tx.immediate();
  }

  async recoverStaleLeases(): Promise<{ recoveredToRetry: number; movedToFailed: number }> {
    const tx = this.sqlite.transaction(() => {
      const now = this.clock();
      const stale = this.sqlite
        .prepare(
          `SELECT * FROM video_intelligent_editing_workflows
           WHERE lease_owner IS NOT NULL
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at <= @now
             AND status NOT IN ('AWAITING_HUMAN_REVIEW', 'HUMAN_APPROVED', 'HUMAN_REJECTED', 'RENDER_AUTHORIZED', 'FAILED', 'CANCELLED');`
        )
        .all({ now }) as any[];

      let recoveredToRetry = 0;
      let movedToFailed = 0;
      for (const row of stale) {
        const exhausted = row.attempt_count >= row.max_attempts;
        const nextStatus: IntelligentWorkflowState = exhausted ? 'FAILED' : 'RETRY_WAIT';
        this.sqlite
          .prepare(
            `UPDATE video_intelligent_editing_workflows
             SET status = @nextStatus,
                 lease_owner = NULL,
                 lease_expires_at = NULL,
                 available_at = @now,
                 last_error_code = 'LEASE_EXPIRED_RECOVERED',
                 version = version + 1,
                 updated_at = @now
             WHERE id = @id AND version = @version;`
          )
          .run({ id: row.id, version: row.version, nextStatus, now });

        this.appendEventInTx(
          {
            workflowId: row.id,
            videoProjectId: row.video_project_id,
            workspaceId: row.workspace_id,
            eventType: 'STALE_WORKFLOW_LEASE_RECOVERED',
            actorSubject: 'system_recovery',
            correlationId: row.correlation_id,
            previousStatus: row.status,
            newStatus: nextStatus,
            leaseEpoch: row.lease_epoch,
          },
          now
        );

        if (exhausted) movedToFailed++;
        else recoveredToRetry++;
      }
      return { recoveredToRetry, movedToFailed };
    });

    return tx.immediate();
  }

  async checkpointStage(params: CheckpointWorkflowStageParams): Promise<VideoIntelligentWorkflow> {
    const tx = this.sqlite.transaction((): VideoIntelligentWorkflow => {
      const now = this.clock();
      const row = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(params.workflowId) as any | undefined;
      if (!row || row.lease_owner !== params.workerId || row.lease_epoch !== params.leaseEpoch) {
        throw new VideoIntelligentWorkflowLeaseFencedError(
          `Stale worker checkpoint blocked for workflow "${params.workflowId}" (epoch=${params.leaseEpoch}).`
        );
      }
      if (row.status === 'CANCELLED') {
        throw new VideoIntelligentWorkflowStateConflictError('Workflow was cancelled.');
      }

      const releaseLease =
        params.newStatus === 'AWAITING_HUMAN_REVIEW' ||
        params.newStatus === 'FAILED' ||
        params.newStatus === 'CANCELLED';

      this.sqlite
        .prepare(
          `UPDATE video_intelligent_editing_workflows
           SET status = @newStatus,
               planning_job_id = COALESCE(@planningJobId, planning_job_id),
               scene_plan_id = COALESCE(@scenePlanId, scene_plan_id),
               scene_plan_revision = COALESCE(@scenePlanRevision, scene_plan_revision),
               quality_evaluation_id = COALESCE(@qualityEvaluationId, quality_evaluation_id),
               revision_proposal_id = COALESCE(@revisionProposalId, revision_proposal_id),
               lease_owner = @leaseOwner,
               lease_expires_at = @leaseExpiresAt,
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({
          id: row.id,
          version: row.version,
          newStatus: params.newStatus,
          planningJobId: params.planningJobId ?? null,
          scenePlanId: params.scenePlanId ?? null,
          scenePlanRevision: params.scenePlanRevision ?? null,
          qualityEvaluationId: params.qualityEvaluationId ?? null,
          revisionProposalId: params.revisionProposalId ?? null,
          leaseOwner: releaseLease ? null : row.lease_owner,
          leaseExpiresAt: releaseLease ? null : row.lease_expires_at,
          now,
        });

      this.appendEventInTx(
        {
          workflowId: row.id,
          videoProjectId: row.video_project_id,
          workspaceId: row.workspace_id,
          eventType: `STAGE_${params.newStatus}`,
          actorSubject: params.workerId,
          correlationId: row.correlation_id,
          previousStatus: row.status,
          newStatus: params.newStatus,
          leaseEpoch: row.lease_epoch,
          details: params.details,
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(row.id);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async failOrRetryWorkflow(
    workflowId: string,
    workerId: string,
    leaseEpoch: number,
    errorCode: string,
    retryable: boolean,
    retryDelayMs = 1000
  ): Promise<VideoIntelligentWorkflow> {
    const tx = this.sqlite.transaction((): VideoIntelligentWorkflow => {
      const now = this.clock();
      const row = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(workflowId) as any | undefined;
      if (!row || row.lease_owner !== workerId || row.lease_epoch !== leaseEpoch) {
        throw new VideoIntelligentWorkflowLeaseFencedError(
          `Stale worker failOrRetry blocked for workflow "${workflowId}".`
        );
      }

      const willRetry = retryable && row.attempt_count < row.max_attempts;
      const nextStatus: IntelligentWorkflowState = willRetry ? 'RETRY_WAIT' : 'FAILED';
      const nextAvailable = willRetry
        ? new Date(Date.parse(now) + Math.max(0, retryDelayMs)).toISOString()
        : row.available_at;

      this.sqlite
        .prepare(
          `UPDATE video_intelligent_editing_workflows
           SET status = @nextStatus,
               lease_owner = NULL,
               lease_expires_at = NULL,
               available_at = @nextAvailable,
               last_error_code = @errorCode,
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({
          id: row.id,
          version: row.version,
          nextStatus,
          nextAvailable,
          errorCode,
          now,
        });

      this.appendEventInTx(
        {
          workflowId: row.id,
          videoProjectId: row.video_project_id,
          workspaceId: row.workspace_id,
          eventType: willRetry ? 'WORKFLOW_RETRY_SCHEDULED' : 'WORKFLOW_FAILED',
          actorSubject: workerId,
          correlationId: row.correlation_id,
          previousStatus: row.status,
          newStatus: nextStatus,
          leaseEpoch: row.lease_epoch,
          details: { errorCode, retryable },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(row.id);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async cancelWorkflow(
    workflowId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<VideoIntelligentWorkflow> {
    const tx = this.sqlite.transaction((): VideoIntelligentWorkflow => {
      const now = this.clock();
      const row = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ? AND workspace_id = ?;')
        .get(workflowId, workspaceId) as any | undefined;
      if (!row) {
        throw new VideoIntelligentWorkflowNotFoundError(workflowId, workspaceId);
      }
      if (
        row.status === 'HUMAN_APPROVED' ||
        row.status === 'RENDER_AUTHORIZED' ||
        row.status === 'CANCELLED'
      ) {
        throw new VideoIntelligentWorkflowStateConflictError(
          `Cannot cancel workflow in status "${row.status}".`
        );
      }

      this.sqlite
        .prepare(
          `UPDATE video_intelligent_editing_workflows
           SET status = 'CANCELLED',
               lease_owner = NULL,
               lease_expires_at = NULL,
               lease_epoch = lease_epoch + 1,
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({ id: row.id, version: row.version, now });

      this.appendEventInTx(
        {
          workflowId: row.id,
          videoProjectId: row.video_project_id,
          workspaceId,
          eventType: 'WORKFLOW_CANCELLED',
          actorSubject,
          correlationId: row.correlation_id,
          previousStatus: row.status,
          newStatus: 'CANCELLED',
          leaseEpoch: row.lease_epoch + 1,
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(row.id);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async retryFailedWorkflow(
    workflowId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<VideoIntelligentWorkflow> {
    const tx = this.sqlite.transaction((): VideoIntelligentWorkflow => {
      const now = this.clock();
      const row = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ? AND workspace_id = ?;')
        .get(workflowId, workspaceId) as any | undefined;
      if (!row) {
        throw new VideoIntelligentWorkflowNotFoundError(workflowId, workspaceId);
      }
      if (row.status !== 'FAILED' && row.status !== 'CANCELLED') {
        throw new VideoIntelligentWorkflowStateConflictError(
          `Only FAILED or CANCELLED workflows can be manually retried (current="${row.status}").`
        );
      }

      this.sqlite
        .prepare(
          `UPDATE video_intelligent_editing_workflows
           SET status = 'BRIEF_VALIDATED',
               attempt_count = 0,
               retry_generation = retry_generation + 1,
               lease_owner = NULL,
               lease_expires_at = NULL,
               available_at = @now,
               last_error_code = NULL,
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({ id: row.id, version: row.version, now });

      this.appendEventInTx(
        {
          workflowId: row.id,
          videoProjectId: row.video_project_id,
          workspaceId,
          eventType: 'WORKFLOW_MANUALLY_RETRIED',
          actorSubject,
          correlationId: row.correlation_id,
          previousStatus: row.status,
          newStatus: 'BRIEF_VALIDATED',
          leaseEpoch: row.lease_epoch,
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(row.id);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async markHumanDecision(params: {
    workflowId: string;
    workspaceId: string;
    decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED';
    approvedEdlRevision?: number | undefined;
    actorSubject: string;
  }): Promise<VideoIntelligentWorkflow> {
    const tx = this.sqlite.transaction((): VideoIntelligentWorkflow => {
      const now = this.clock();
      const row = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ? AND workspace_id = ?;')
        .get(params.workflowId, params.workspaceId) as any | undefined;
      if (!row) {
        throw new VideoIntelligentWorkflowNotFoundError(params.workflowId, params.workspaceId);
      }
      if (row.status !== 'AWAITING_HUMAN_REVIEW') {
        throw new VideoIntelligentWorkflowStateConflictError(
          `Workflow must be AWAITING_HUMAN_REVIEW for human decision (current="${row.status}").`
        );
      }

      this.sqlite
        .prepare(
          `UPDATE video_intelligent_editing_workflows
           SET status = @decision,
               approved_edl_revision = COALESCE(@approvedEdlRevision, approved_edl_revision),
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({
          id: row.id,
          version: row.version,
          decision: params.decision,
          approvedEdlRevision: params.approvedEdlRevision ?? null,
          now,
        });

      this.appendEventInTx(
        {
          workflowId: row.id,
          videoProjectId: row.video_project_id,
          workspaceId: params.workspaceId,
          eventType: params.decision === 'HUMAN_APPROVED' ? 'WORKFLOW_HUMAN_APPROVED' : 'WORKFLOW_HUMAN_REJECTED',
          actorSubject: params.actorSubject,
          correlationId: row.correlation_id,
          previousStatus: row.status,
          newStatus: params.decision,
          leaseEpoch: row.lease_epoch,
          details:
            params.approvedEdlRevision !== undefined
              ? { approvedEdlRevision: params.approvedEdlRevision }
              : undefined,
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(row.id);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async recordExplicitRenderAuthorization(params: {
    workflowId: string;
    workspaceId: string;
    renderJobId: string;
    actorSubject: string;
  }): Promise<VideoIntelligentWorkflow> {
    const tx = this.sqlite.transaction((): VideoIntelligentWorkflow => {
      const now = this.clock();
      const row = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ? AND workspace_id = ?;')
        .get(params.workflowId, params.workspaceId) as any | undefined;
      if (!row) {
        throw new VideoIntelligentWorkflowNotFoundError(params.workflowId, params.workspaceId);
      }
      if (row.status !== 'HUMAN_APPROVED') {
        throw new VideoIntelligentWorkflowStateConflictError(
          `Explicit render authorization requires HUMAN_APPROVED workflow (current="${row.status}").`
        );
      }

      this.sqlite
        .prepare(
          `UPDATE video_intelligent_editing_workflows
           SET status = 'RENDER_AUTHORIZED',
               render_job_id = @renderJobId,
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({
          id: row.id,
          version: row.version,
          renderJobId: params.renderJobId,
          now,
        });

      this.appendEventInTx(
        {
          workflowId: row.id,
          videoProjectId: row.video_project_id,
          workspaceId: params.workspaceId,
          eventType: 'WORKFLOW_RENDER_EXPLICITLY_AUTHORIZED',
          actorSubject: params.actorSubject,
          correlationId: row.correlation_id,
          previousStatus: row.status,
          newStatus: 'RENDER_AUTHORIZED',
          leaseEpoch: row.lease_epoch,
          details: { renderJobId: params.renderJobId },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ?;')
        .get(row.id);
      return this.mapRow(updated);
    });

    return tx.immediate();
  }

  async getByIdInWorkspace(
    workflowId: string,
    workspaceId: string
  ): Promise<VideoIntelligentWorkflow | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM video_intelligent_editing_workflows WHERE id = ? AND workspace_id = ?;')
      .get(workflowId, workspaceId);
    return row ? this.mapRow(row) : null;
  }

  async listByProjectInWorkspace(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoIntelligentWorkflow[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM video_intelligent_editing_workflows
         WHERE video_project_id = ? AND workspace_id = ?
         ORDER BY created_at DESC;`
      )
      .all(videoProjectId, workspaceId);
    return rows.map((r) => this.mapRow(r));
  }

  async listEventsInWorkspace(
    workflowId: string,
    workspaceId: string
  ): Promise<VideoIntelligentWorkflowEvent[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM video_intelligent_editing_workflow_events
         WHERE workflow_id = ? AND workspace_id = ?
         ORDER BY created_at ASC;`
      )
      .all(workflowId, workspaceId) as any[];
    return rows.map((r) => ({
      id: r.id,
      workflowId: r.workflow_id,
      videoProjectId: r.video_project_id,
      workspaceId: r.workspace_id,
      eventType: r.event_type,
      actorSubject: r.actor_subject,
      correlationId: r.correlation_id,
      previousStatus: r.previous_status ?? null,
      newStatus: r.new_status,
      leaseEpoch: r.lease_epoch,
      detailsJson: r.details_json ? JSON.parse(r.details_json) : null,
      createdAt: r.created_at,
    }));
  }
}
