import crypto from 'node:crypto';
import {
  ScenePlanV1Schema,
  VideoEdlV1Schema,
  type RevisionProposalStatus,
  type VideoRevisionProposalEvent,
  type VideoRevisionProposalRecord,
} from '@infloura/schemas';
import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  ApproveRevisionProposalResult,
  IVideoRevisionProposalRepository,
  SaveVideoRevisionProposalParams,
  SaveVideoRevisionProposalResult,
} from '../interfaces/video-revision-proposal.interface.js';
import { VideoProjectNotFoundError, VideoProjectStateConflictError } from './video-editing.repository.js';
import {
  computeCanonicalEdlHash,
  VideoEdlAssetValidationError,
  VideoEdlRevisionConflictError,
} from './video-edl.repository.js';
import { computeCanonicalScenePlanHash } from './video-scene-plan.repository.js';

export class VideoRevisionProposalNotFoundError extends Error {
  constructor(proposalId: string, workspaceId: string) {
    super(`Video revision proposal "${proposalId}" not found in workspace "${workspaceId}".`);
    this.name = 'VideoRevisionProposalNotFoundError';
  }
}

export class VideoRevisionProposalIdempotencyConflictError extends Error {
  constructor(idempotencyKey: string) {
    super(`Idempotency key "${idempotencyKey}" already used with a different revision proposal or approval request.`);
    this.name = 'VideoRevisionProposalIdempotencyConflictError';
  }
}

export class VideoRevisionProposalStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoRevisionProposalStateConflictError';
  }
}

export class VideoRevisionCycleLimitExceededError extends Error {
  constructor(cycleKey: string, maxAttempts: number) {
    super(`Revision cycle "${cycleKey}" exceeded maximum allowed attempts (${maxAttempts}).`);
    this.name = 'VideoRevisionCycleLimitExceededError';
  }
}

function resolveSqlite(dbOrInstance: DatabaseInstance | SqliteDatabase): SqliteDatabase {
  return 'sqlite' in dbOrInstance ? dbOrInstance.sqlite : dbOrInstance;
}

export class SqliteVideoRevisionProposalRepository implements IVideoRevisionProposalRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: () => string;

  constructor(
    dbOrInstance: DatabaseInstance | SqliteDatabase,
    options?: { clock?: (() => string) | undefined }
  ) {
    this.sqlite = resolveSqlite(dbOrInstance);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  private mapRow(row: any): VideoRevisionProposalRecord {
    return {
      id: row.id,
      videoProjectId: row.video_project_id,
      workspaceId: row.workspace_id,
      evaluationId: row.evaluation_id,
      baseScenePlanId: row.base_scene_plan_id,
      baseScenePlanRevision: row.base_scene_plan_revision,
      baseEdlRevision: row.base_edl_revision,
      cycleKey: row.cycle_key,
      attemptNumber: row.attempt_number,
      maxAttemptsPerCycle: row.max_attempts_per_cycle,
      idempotencyKey: row.idempotency_key ?? null,
      requestHash: row.request_hash,
      status: row.status,
      operationsJson: JSON.parse(row.operations_json),
      beforeAfterDiffJson: JSON.parse(row.before_after_diff_json),
      proposedScenePlanJson: JSON.parse(row.proposed_scene_plan_json),
      candidateEdlJson: row.candidate_edl_json ? JSON.parse(row.candidate_edl_json) : null,
      candidateEdlHash: row.candidate_edl_hash ?? null,
      validationErrorsJson: row.validation_errors_json ? JSON.parse(row.validation_errors_json) : null,
      approvedEdlRevision: row.approved_edl_revision ?? null,
      approvedScenePlanRevision: row.approved_scene_plan_revision ?? null,
      decidedBy: row.decided_by ?? null,
      decisionNotes: row.decision_notes ?? null,
      version: row.version,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private appendEventInTx(
    params: {
      proposalId: string;
      videoProjectId: string;
      workspaceId: string;
      eventType: string;
      actorSubject: string;
      previousStatus: RevisionProposalStatus | null;
      newStatus: RevisionProposalStatus;
      details?: Record<string, unknown> | undefined;
    },
    now: string
  ): void {
    this.sqlite
      .prepare(
        `INSERT INTO video_revision_proposal_events (
           id, proposal_id, video_project_id, workspace_id, event_type, actor_subject,
           previous_status, new_status, details_json, created_at
         ) VALUES (
           @id, @proposalId, @videoProjectId, @workspaceId, @eventType, @actorSubject,
           @previousStatus, @newStatus, @detailsJson, @now
         );`
      )
      .run({
        id: `vrpe_${crypto.randomUUID()}`,
        proposalId: params.proposalId,
        videoProjectId: params.videoProjectId,
        workspaceId: params.workspaceId,
        eventType: params.eventType,
        actorSubject: params.actorSubject,
        previousStatus: params.previousStatus,
        newStatus: params.newStatus,
        detailsJson: params.details ? JSON.stringify(params.details) : null,
        now,
      });
  }

  private verifyLinkedValidatedAssetsInTx(
    videoProjectId: string,
    workspaceId: string,
    assetIds: Iterable<string>
  ): void {
    for (const assetId of assetIds) {
      const linked = this.sqlite
        .prepare(
          `SELECT ma.status, ma.storage_state, ma.object_deleted_at
           FROM video_project_assets vpa
           INNER JOIN media_assets ma
             ON ma.id = vpa.asset_id AND ma.workspace_id = vpa.workspace_id
           WHERE vpa.video_project_id = ? AND vpa.asset_id = ? AND vpa.workspace_id = ?;`
        )
        .get(videoProjectId, assetId, workspaceId) as
        | { status: string; storage_state: string; object_deleted_at: string | null }
        | undefined;
      if (
        !linked ||
        linked.status !== 'VALIDATED' ||
        linked.storage_state !== 'COMMITTED' ||
        linked.object_deleted_at !== null
      ) {
        throw new VideoEdlAssetValidationError(
          `Asset "${assetId}" is not a linked VALIDATED+COMMITTED asset in project "${videoProjectId}".`
        );
      }
    }
  }

  async saveProposal(params: SaveVideoRevisionProposalParams): Promise<SaveVideoRevisionProposalResult> {
    const tx = this.sqlite.transaction((): SaveVideoRevisionProposalResult => {
      const now = this.clock();

      const project = this.sqlite
        .prepare('SELECT status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.videoProjectId, params.workspaceId) as { status: string } | undefined;
      if (!project) {
        throw new VideoProjectNotFoundError(params.videoProjectId, params.workspaceId);
      }
      if (project.status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError('Cannot propose revisions for an archived project.');
      }

      if (params.idempotencyKey) {
        const existing = this.sqlite
          .prepare(
            'SELECT * FROM video_revision_proposals WHERE workspace_id = ? AND idempotency_key = ?;'
          )
          .get(params.workspaceId, params.idempotencyKey) as any | undefined;
        if (existing) {
          if (
            existing.video_project_id !== params.videoProjectId ||
            existing.request_hash !== params.requestHash
          ) {
            throw new VideoRevisionProposalIdempotencyConflictError(params.idempotencyKey);
          }
          return { proposal: this.mapRow(existing), idempotentReplay: true };
        }
      }

      const maxAttemptRow = this.sqlite
        .prepare(
          `SELECT COALESCE(MAX(attempt_number), 0) AS max_att
           FROM video_revision_proposals
           WHERE video_project_id = ? AND workspace_id = ? AND cycle_key = ?;`
        )
        .get(params.videoProjectId, params.workspaceId, params.cycleKey) as { max_att: number };

      const nextAttempt = maxAttemptRow.max_att + 1;
      if (nextAttempt > params.maxAttemptsPerCycle) {
        throw new VideoRevisionCycleLimitExceededError(params.cycleKey, params.maxAttemptsPerCycle);
      }

      const id = `vrp_${crypto.randomUUID()}`;
      this.sqlite
        .prepare(
          `INSERT INTO video_revision_proposals (
             id, video_project_id, workspace_id, evaluation_id, base_scene_plan_id,
             base_scene_plan_revision, base_edl_revision, cycle_key, attempt_number,
             max_attempts_per_cycle, idempotency_key, request_hash, status,
             operations_json, before_after_diff_json, proposed_scene_plan_json,
             candidate_edl_json, candidate_edl_hash, validation_errors_json,
             decision_notes, version, created_by, created_at, updated_at
           ) VALUES (
             @id, @videoProjectId, @workspaceId, @evaluationId, @baseScenePlanId,
             @baseScenePlanRevision, @baseEdlRevision, @cycleKey, @attemptNumber,
             @maxAttemptsPerCycle, @idempotencyKey, @requestHash, @status,
             @operationsJson, @beforeAfterDiffJson, @proposedScenePlanJson,
             @candidateEdlJson, @candidateEdlHash, @validationErrorsJson,
             @decisionNotes, 1, @createdBy, @now, @now
           );`
        )
        .run({
          id,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          evaluationId: params.evaluationId,
          baseScenePlanId: params.baseScenePlanId,
          baseScenePlanRevision: params.baseScenePlanRevision,
          baseEdlRevision: params.baseEdlRevision,
          cycleKey: params.cycleKey,
          attemptNumber: nextAttempt,
          maxAttemptsPerCycle: params.maxAttemptsPerCycle,
          idempotencyKey: params.idempotencyKey ?? null,
          requestHash: params.requestHash,
          status: params.status,
          operationsJson: JSON.stringify(params.operations),
          beforeAfterDiffJson: JSON.stringify(params.beforeAfterDiff),
          proposedScenePlanJson: JSON.stringify(params.proposedScenePlan),
          candidateEdlJson: params.candidateEdlJson ? JSON.stringify(params.candidateEdlJson) : null,
          candidateEdlHash: params.candidateEdlHash,
          validationErrorsJson: params.validationErrors ? JSON.stringify(params.validationErrors) : null,
          decisionNotes: params.notes ?? null,
          createdBy: params.createdBy,
          now,
        });

      this.appendEventInTx(
        {
          proposalId: id,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          eventType:
            params.status === 'VALIDATED'
              ? 'REVISION_PROPOSAL_VALIDATED'
              : params.status === 'VALIDATION_FAILED'
                ? 'REVISION_PROPOSAL_VALIDATION_FAILED'
                : 'REVISION_PROPOSAL_CREATED',
          actorSubject: params.createdBy,
          previousStatus: null,
          newStatus: params.status,
          details: {
            cycleKey: params.cycleKey,
            attemptNumber: nextAttempt,
            operationCount: params.operations.length,
          },
        },
        now
      );

      const inserted = this.sqlite
        .prepare('SELECT * FROM video_revision_proposals WHERE id = ?;')
        .get(id);
      return { proposal: this.mapRow(inserted), idempotentReplay: false };
    });

    return tx.immediate();
  }

  async approveProposal(params: {
    proposalId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    expectedEdlRevision?: number | undefined;
    decisionNotes?: string | undefined;
    idempotencyKey?: string | undefined;
    requestHash?: string | undefined;
    actorSubject: string;
  }): Promise<ApproveRevisionProposalResult> {
    const tx = this.sqlite.transaction((): ApproveRevisionProposalResult => {
      const now = this.clock();

      const row = this.sqlite
        .prepare('SELECT * FROM video_revision_proposals WHERE id = ? AND workspace_id = ?;')
        .get(params.proposalId, params.workspaceId) as any | undefined;
      if (!row) {
        throw new VideoRevisionProposalNotFoundError(params.proposalId, params.workspaceId);
      }

      if (params.idempotencyKey) {
        const priorApproval = this.sqlite
          .prepare(
            `SELECT proposal_id, details_json
             FROM video_revision_proposal_events
             WHERE workspace_id = ?
               AND event_type = 'REVISION_PROPOSAL_APPROVED'
               AND json_extract(details_json, '$.idempotencyKey') = ?
             LIMIT 1;`
          )
          .get(params.workspaceId, params.idempotencyKey) as
          | { proposal_id: string; details_json: string }
          | undefined;

        if (priorApproval) {
          const priorDetails = JSON.parse(priorApproval.details_json) as {
            requestHash?: string | null;
          };
          if (
            priorApproval.proposal_id !== params.proposalId ||
            (priorDetails.requestHash ?? null) !== (params.requestHash ?? null)
          ) {
            throw new VideoRevisionProposalIdempotencyConflictError(params.idempotencyKey);
          }
          if (
            row.status === 'APPROVED' &&
            typeof row.approved_scene_plan_revision === 'number' &&
            typeof row.approved_edl_revision === 'number'
          ) {
            return {
              proposal: this.mapRow(row),
              approvedScenePlanRevision: row.approved_scene_plan_revision,
              approvedEdlRevision: row.approved_edl_revision,
              idempotentReplay: true,
            };
          }
        }
      }

      if (row.status === 'APPROVED') {
        throw new VideoRevisionProposalStateConflictError(
          `Revision proposal "${params.proposalId}" is already APPROVED.`
        );
      }
      if (params.expectedVersion !== undefined && row.version !== params.expectedVersion) {
        throw new VideoRevisionProposalStateConflictError(
          `Proposal version conflict: expected ${params.expectedVersion}, actual ${row.version}.`
        );
      }
      if (row.status !== 'VALIDATED' || !row.candidate_edl_json) {
        throw new VideoRevisionProposalStateConflictError(
          `Cannot approve revision proposal in status "${row.status}". Must be VALIDATED.`
        );
      }

      const project = this.sqlite
        .prepare('SELECT status FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(row.video_project_id, params.workspaceId) as { status: string } | undefined;
      if (!project || project.status === 'ARCHIVED') {
        throw new VideoProjectStateConflictError('Cannot approve revision for archived or missing project.');
      }

      const currentEdlRow = this.sqlite
        .prepare(
          'SELECT revision FROM video_project_edls WHERE video_project_id = ? AND workspace_id = ? AND is_current = 1;'
        )
        .get(row.video_project_id, params.workspaceId) as { revision: number } | undefined;
      const currentEdlRev = currentEdlRow?.revision ?? 0;

      if (params.expectedEdlRevision !== undefined && params.expectedEdlRevision !== currentEdlRev) {
        throw new VideoEdlRevisionConflictError(
          `EDL revision conflict: expected ${params.expectedEdlRevision}, current is ${currentEdlRev}.`
        );
      }

      const nextEdlRev = currentEdlRev + 1;
      const parsedEdl = VideoEdlV1Schema.parse({
        ...JSON.parse(row.candidate_edl_json),
        edlRevision: nextEdlRev,
      });

      const assetIds = new Set<string>();
      for (const clip of parsedEdl.videoClips) assetIds.add(clip.assetId);
      for (const track of parsedEdl.audioTracks) assetIds.add(track.assetId);
      if (parsedEdl.subtitles.enabled && parsedEdl.subtitles.source?.kind === 'ASSET') {
        assetIds.add(parsedEdl.subtitles.source.assetId);
      }
      this.verifyLinkedValidatedAssetsInTx(row.video_project_id, params.workspaceId, assetIds);

      // Persist new immutable ScenePlan revision marked ACCEPTED
      const maxPlanRow = this.sqlite
        .prepare(
          'SELECT COALESCE(MAX(plan_revision), 0) AS max_rev FROM video_scene_plans WHERE video_project_id = ? AND workspace_id = ?;'
        )
        .get(row.video_project_id, params.workspaceId) as { max_rev: number };
      const basePlanRow = this.sqlite
        .prepare('SELECT planning_job_id, model_id FROM video_scene_plans WHERE id = ? AND workspace_id = ?;')
        .get(row.base_scene_plan_id, params.workspaceId) as { planning_job_id: string; model_id: string | null };
      const nextPlanRev = maxPlanRow.max_rev + 1;
      const parsedPlan = ScenePlanV1Schema.parse({
        ...JSON.parse(row.proposed_scene_plan_json),
        planRevision: nextPlanRev,
      });
      const planHash = computeCanonicalScenePlanHash(parsedPlan);

      this.sqlite
        .prepare(
          `UPDATE video_scene_plans
           SET status = 'SUPERSEDED', updated_at = @now
           WHERE video_project_id = @videoProjectId AND workspace_id = @workspaceId AND status = 'PROPOSED';`
        )
        .run({ videoProjectId: row.video_project_id, workspaceId: params.workspaceId, now });

      const newPlanId = `vspl_${crypto.randomUUID()}`;
      this.sqlite
        .prepare(
          `INSERT INTO video_scene_plans (
             id, video_project_id, workspace_id, planning_job_id, plan_revision, status,
             prompt_version, model_id, scene_plan_json, plan_hash, accepted_edl_revision,
             created_by, created_at, updated_at
           ) VALUES (
             @id, @videoProjectId, @workspaceId, @planningJobId, @planRevision, 'ACCEPTED',
             @promptVersion, @modelId, @scenePlanJson, @planHash, @acceptedEdlRevision,
             @createdBy, @now, @now
           );`
        )
        .run({
          id: newPlanId,
          videoProjectId: row.video_project_id,
          workspaceId: params.workspaceId,
          planningJobId: basePlanRow.planning_job_id,
          planRevision: nextPlanRev,
          promptVersion: parsedPlan.promptVersion,
          modelId: basePlanRow.model_id ?? null,
          scenePlanJson: JSON.stringify(parsedPlan),
          planHash,
          acceptedEdlRevision: nextEdlRev,
          createdBy: params.actorSubject,
          now,
        });

      if (currentEdlRev > 0) {
        this.sqlite
          .prepare(
            'UPDATE video_project_edls SET is_current = 0 WHERE video_project_id = ? AND workspace_id = ? AND is_current = 1;'
          )
          .run(row.video_project_id, params.workspaceId);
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
          videoProjectId: row.video_project_id,
          workspaceId: params.workspaceId,
          revision: nextEdlRev,
          edlJson: JSON.stringify(parsedEdl),
          edlHash,
          createdBy: params.actorSubject,
          now,
        });

      const upd = this.sqlite
        .prepare(
          `UPDATE video_revision_proposals
           SET status = 'APPROVED',
               approved_edl_revision = @nextEdlRev,
               approved_scene_plan_revision = @nextPlanRev,
               decided_by = @actorSubject,
               decision_notes = COALESCE(@decisionNotes, decision_notes),
               version = version + 1,
               updated_at = @now
           WHERE id = @id AND version = @version;`
        )
        .run({
          id: row.id,
          version: row.version,
          nextEdlRev,
          nextPlanRev,
          actorSubject: params.actorSubject,
          decisionNotes: params.decisionNotes ?? null,
          now,
        });
      if (upd.changes !== 1) {
        throw new VideoRevisionProposalStateConflictError('Concurrent modification on revision proposal.');
      }

      this.appendEventInTx(
        {
          proposalId: row.id,
          videoProjectId: row.video_project_id,
          workspaceId: params.workspaceId,
          eventType: 'REVISION_PROPOSAL_APPROVED',
          actorSubject: params.actorSubject,
          previousStatus: 'VALIDATED',
          newStatus: 'APPROVED',
          details: {
            approvedEdlRevision: nextEdlRev,
            approvedScenePlanRevision: nextPlanRev,
            edlHash,
            ...(params.idempotencyKey
              ? { idempotencyKey: params.idempotencyKey, requestHash: params.requestHash ?? null }
              : {}),
          },
        },
        now
      );

      const updated = this.sqlite
        .prepare('SELECT * FROM video_revision_proposals WHERE id = ?;')
        .get(row.id);
      return {
        proposal: this.mapRow(updated),
        approvedScenePlanRevision: nextPlanRev,
        approvedEdlRevision: nextEdlRev,
        idempotentReplay: false,
      };
    });

    return tx.immediate();
  }

  private transitionTerminalInTx(params: {
    proposalId: string;
    workspaceId: string;
    targetStatus: 'REJECTED' | 'CANCELLED';
    expectedVersion?: number | undefined;
    decisionNotes?: string | undefined;
    actorSubject: string;
  }): VideoRevisionProposalRecord {
    const now = this.clock();
    const row = this.sqlite
      .prepare('SELECT * FROM video_revision_proposals WHERE id = ? AND workspace_id = ?;')
      .get(params.proposalId, params.workspaceId) as any | undefined;
    if (!row) {
      throw new VideoRevisionProposalNotFoundError(params.proposalId, params.workspaceId);
    }
    if (params.expectedVersion !== undefined && row.version !== params.expectedVersion) {
      throw new VideoRevisionProposalStateConflictError(
        `Proposal version conflict: expected ${params.expectedVersion}, actual ${row.version}.`
      );
    }
    if (row.status === 'APPROVED' || row.status === 'REJECTED' || row.status === 'CANCELLED') {
      throw new VideoRevisionProposalStateConflictError(
        `Cannot transition proposal in terminal status "${row.status}" to "${params.targetStatus}".`
      );
    }

    const upd = this.sqlite
      .prepare(
        `UPDATE video_revision_proposals
         SET status = @targetStatus,
             decided_by = @actorSubject,
             decision_notes = COALESCE(@decisionNotes, decision_notes),
             version = version + 1,
             updated_at = @now
         WHERE id = @id AND version = @version;`
      )
      .run({
        id: row.id,
        version: row.version,
        targetStatus: params.targetStatus,
        actorSubject: params.actorSubject,
        decisionNotes: params.decisionNotes ?? null,
        now,
      });
    if (upd.changes !== 1) {
      throw new VideoRevisionProposalStateConflictError('Concurrent modification on revision proposal.');
    }

    this.appendEventInTx(
      {
        proposalId: row.id,
        videoProjectId: row.video_project_id,
        workspaceId: params.workspaceId,
        eventType:
          params.targetStatus === 'REJECTED'
            ? 'REVISION_PROPOSAL_REJECTED'
            : 'REVISION_PROPOSAL_CANCELLED',
        actorSubject: params.actorSubject,
        previousStatus: row.status as RevisionProposalStatus,
        newStatus: params.targetStatus,
        details: params.decisionNotes ? { decisionNotes: params.decisionNotes } : undefined,
      },
      now
    );

    const updated = this.sqlite
      .prepare('SELECT * FROM video_revision_proposals WHERE id = ?;')
      .get(row.id);
    return this.mapRow(updated);
  }

  async rejectProposal(params: {
    proposalId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    decisionNotes?: string | undefined;
    actorSubject: string;
  }): Promise<VideoRevisionProposalRecord> {
    return this.sqlite
      .transaction(() =>
        this.transitionTerminalInTx({ ...params, targetStatus: 'REJECTED' })
      )
      .immediate();
  }

  async cancelProposal(params: {
    proposalId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    decisionNotes?: string | undefined;
    actorSubject: string;
  }): Promise<VideoRevisionProposalRecord> {
    return this.sqlite
      .transaction(() =>
        this.transitionTerminalInTx({ ...params, targetStatus: 'CANCELLED' })
      )
      .immediate();
  }

  async getByIdInWorkspace(
    proposalId: string,
    workspaceId: string
  ): Promise<VideoRevisionProposalRecord | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM video_revision_proposals WHERE id = ? AND workspace_id = ?;')
      .get(proposalId, workspaceId);
    return row ? this.mapRow(row) : null;
  }

  async listByProjectInWorkspace(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoRevisionProposalRecord[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM video_revision_proposals
         WHERE video_project_id = ? AND workspace_id = ?
         ORDER BY created_at DESC;`
      )
      .all(videoProjectId, workspaceId);
    return rows.map((r) => this.mapRow(r));
  }

  async listEventsInWorkspace(
    proposalId: string,
    workspaceId: string
  ): Promise<VideoRevisionProposalEvent[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM video_revision_proposal_events
         WHERE proposal_id = ? AND workspace_id = ?
         ORDER BY created_at ASC;`
      )
      .all(proposalId, workspaceId) as any[];
    return rows.map((r) => ({
      id: r.id,
      proposalId: r.proposal_id,
      videoProjectId: r.video_project_id,
      workspaceId: r.workspace_id,
      eventType: r.event_type,
      actorSubject: r.actor_subject,
      previousStatus: r.previous_status ?? null,
      newStatus: r.new_status,
      detailsJson: r.details_json ? JSON.parse(r.details_json) : null,
      createdAt: r.created_at,
    }));
  }
}
