import crypto from 'node:crypto';
import {
  VideoQualityEvaluationReportV1Schema,
  type VideoQualityEvaluationRecord,
} from '@infloura/schemas';
import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  IVideoQualityEvaluationRepository,
  SaveVideoQualityEvaluationParams,
  SaveVideoQualityEvaluationResult,
} from '../interfaces/video-quality-evaluation.interface.js';
import { VideoProjectNotFoundError } from './video-editing.repository.js';

export class VideoQualityEvaluationNotFoundError extends Error {
  constructor(evaluationId: string, workspaceId: string) {
    super(`Video quality evaluation "${evaluationId}" not found in workspace "${workspaceId}".`);
    this.name = 'VideoQualityEvaluationNotFoundError';
  }
}

export class VideoQualityEvaluationIdempotencyConflictError extends Error {
  constructor(idempotencyKey: string) {
    super(`Idempotency key "${idempotencyKey}" already used with a different quality evaluation request.`);
    this.name = 'VideoQualityEvaluationIdempotencyConflictError';
  }
}

function resolveSqlite(dbOrInstance: DatabaseInstance | SqliteDatabase): SqliteDatabase {
  return 'sqlite' in dbOrInstance ? dbOrInstance.sqlite : dbOrInstance;
}

function sortCanonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortCanonical);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = sortCanonical((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

export function computeCanonicalQualityReportHash(report: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(sortCanonical(report)), 'utf-8')
    .digest('hex');
}

export class SqliteVideoQualityEvaluationRepository implements IVideoQualityEvaluationRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: () => string;

  constructor(
    dbOrInstance: DatabaseInstance | SqliteDatabase,
    options?: { clock?: (() => string) | undefined }
  ) {
    this.sqlite = resolveSqlite(dbOrInstance);
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  private mapRow(row: any): VideoQualityEvaluationRecord {
    return {
      id: row.id,
      videoProjectId: row.video_project_id,
      workspaceId: row.workspace_id,
      idempotencyKey: row.idempotency_key ?? null,
      requestHash: row.request_hash,
      targetKind: row.target_kind,
      targetId: row.target_id,
      reportRevision: row.report_revision,
      overallScore: row.overall_score,
      reportJson: JSON.parse(row.report_json),
      reportHash: row.report_hash,
      createdBy: row.created_by,
      createdAt: row.created_at,
    };
  }

  async saveEvaluation(
    params: SaveVideoQualityEvaluationParams
  ): Promise<SaveVideoQualityEvaluationResult> {
    const tx = this.sqlite.transaction((): SaveVideoQualityEvaluationResult => {
      const now = this.clock();

      const project = this.sqlite
        .prepare('SELECT id FROM video_projects WHERE id = ? AND workspace_id = ?;')
        .get(params.videoProjectId, params.workspaceId);
      if (!project) {
        throw new VideoProjectNotFoundError(params.videoProjectId, params.workspaceId);
      }

      if (params.idempotencyKey) {
        const existing = this.sqlite
          .prepare(
            `SELECT * FROM video_quality_evaluations
             WHERE workspace_id = ? AND idempotency_key = ?;`
          )
          .get(params.workspaceId, params.idempotencyKey) as any | undefined;

        if (existing) {
          if (
            existing.video_project_id !== params.videoProjectId ||
            existing.request_hash !== params.requestHash
          ) {
            throw new VideoQualityEvaluationIdempotencyConflictError(params.idempotencyKey);
          }
          return { record: this.mapRow(existing), idempotentReplay: true };
        }
      }

      const maxRow = this.sqlite
        .prepare(
          `SELECT COALESCE(MAX(report_revision), 0) AS max_rev
           FROM video_quality_evaluations
           WHERE video_project_id = ? AND workspace_id = ?;`
        )
        .get(params.videoProjectId, params.workspaceId) as { max_rev: number };

      const nextRev = maxRow.max_rev + 1;
      const validated = VideoQualityEvaluationReportV1Schema.parse(params.report);
      const reportHash = computeCanonicalQualityReportHash(validated);
      const id = `vqev_${crypto.randomUUID()}`;

      this.sqlite
        .prepare(
          `INSERT INTO video_quality_evaluations (
             id, video_project_id, workspace_id, idempotency_key, request_hash,
             target_kind, target_id, report_revision, overall_score, report_json,
             report_hash, created_by, created_at
           ) VALUES (
             @id, @videoProjectId, @workspaceId, @idempotencyKey, @requestHash,
             @targetKind, @targetId, @reportRevision, @overallScore, @reportJson,
             @reportHash, @createdBy, @now
           );`
        )
        .run({
          id,
          videoProjectId: params.videoProjectId,
          workspaceId: params.workspaceId,
          idempotencyKey: params.idempotencyKey ?? null,
          requestHash: params.requestHash,
          targetKind: params.targetKind,
          targetId: params.targetId,
          reportRevision: nextRev,
          overallScore: validated.overallScore,
          reportJson: JSON.stringify(validated),
          reportHash,
          createdBy: params.createdBy,
          now,
        });

      const inserted = this.sqlite
        .prepare('SELECT * FROM video_quality_evaluations WHERE id = ?;')
        .get(id);
      return { record: this.mapRow(inserted), idempotentReplay: false };
    });

    return tx.immediate();
  }

  async getByIdInWorkspace(
    evaluationId: string,
    workspaceId: string
  ): Promise<VideoQualityEvaluationRecord | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM video_quality_evaluations WHERE id = ? AND workspace_id = ?;')
      .get(evaluationId, workspaceId);
    return row ? this.mapRow(row) : null;
  }

  async listByProjectInWorkspace(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoQualityEvaluationRecord[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM video_quality_evaluations
         WHERE video_project_id = ? AND workspace_id = ?
         ORDER BY report_revision DESC;`
      )
      .all(videoProjectId, workspaceId);
    return rows.map((r) => this.mapRow(r));
  }
}
