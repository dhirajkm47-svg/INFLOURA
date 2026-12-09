import type {
  QualityTargetKind,
  VideoQualityEvaluationRecord,
  VideoQualityEvaluationReportV1,
} from '@infloura/schemas';

export interface SaveVideoQualityEvaluationParams {
  videoProjectId: string;
  workspaceId: string;
  idempotencyKey?: string | undefined;
  requestHash: string;
  targetKind: QualityTargetKind;
  targetId: string;
  report: VideoQualityEvaluationReportV1;
  createdBy: string;
}

export interface SaveVideoQualityEvaluationResult {
  record: VideoQualityEvaluationRecord;
  idempotentReplay: boolean;
}

export interface IVideoQualityEvaluationRepository {
  saveEvaluation(
    params: SaveVideoQualityEvaluationParams
  ): Promise<SaveVideoQualityEvaluationResult>;
  getByIdInWorkspace(
    evaluationId: string,
    workspaceId: string
  ): Promise<VideoQualityEvaluationRecord | null>;
  listByProjectInWorkspace(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoQualityEvaluationRecord[]>;
}
