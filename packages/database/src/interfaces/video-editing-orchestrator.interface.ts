import type {
  IntelligentWorkflowState,
  StartIntelligentWorkflowInput,
  VideoIntelligentWorkflow,
  VideoIntelligentWorkflowEvent,
} from '@infloura/schemas';

export interface EnqueueIntelligentWorkflowParams {
  videoProjectId: string;
  workspaceId: string;
  idempotencyKey: string;
  requestHash: string;
  input: StartIntelligentWorkflowInput;
  correlationId: string;
  createdBy: string;
}

export interface EnqueueIntelligentWorkflowResult {
  workflow: VideoIntelligentWorkflow;
  idempotentReplay: boolean;
}

export interface CheckpointWorkflowStageParams {
  workflowId: string;
  workerId: string;
  leaseEpoch: number;
  newStatus: IntelligentWorkflowState;
  planningJobId?: string | undefined;
  scenePlanId?: string | undefined;
  scenePlanRevision?: number | undefined;
  qualityEvaluationId?: string | undefined;
  revisionProposalId?: string | undefined;
  details?: Record<string, unknown> | undefined;
}

export interface IVideoIntelligentWorkflowRepository {
  enqueueWorkflow(
    params: EnqueueIntelligentWorkflowParams
  ): Promise<EnqueueIntelligentWorkflowResult>;
  claimNextDueWorkflow(
    workerId: string,
    leaseDurationMs?: number
  ): Promise<VideoIntelligentWorkflow | null>;
  renewLease(
    workflowId: string,
    workerId: string,
    leaseEpoch: number,
    leaseDurationMs?: number
  ): Promise<VideoIntelligentWorkflow>;
  recoverStaleLeases(): Promise<{ recoveredToRetry: number; movedToFailed: number }>;
  checkpointStage(params: CheckpointWorkflowStageParams): Promise<VideoIntelligentWorkflow>;
  failOrRetryWorkflow(
    workflowId: string,
    workerId: string,
    leaseEpoch: number,
    errorCode: string,
    retryable: boolean,
    retryDelayMs?: number
  ): Promise<VideoIntelligentWorkflow>;
  cancelWorkflow(
    workflowId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<VideoIntelligentWorkflow>;
  retryFailedWorkflow(
    workflowId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<VideoIntelligentWorkflow>;
  markHumanDecision(params: {
    workflowId: string;
    workspaceId: string;
    decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED';
    approvedEdlRevision?: number | undefined;
    actorSubject: string;
  }): Promise<VideoIntelligentWorkflow>;
  recordExplicitRenderAuthorization(params: {
    workflowId: string;
    workspaceId: string;
    renderJobId: string;
    actorSubject: string;
  }): Promise<VideoIntelligentWorkflow>;
  getByIdInWorkspace(
    workflowId: string,
    workspaceId: string
  ): Promise<VideoIntelligentWorkflow | null>;
  listByProjectInWorkspace(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoIntelligentWorkflow[]>;
  listEventsInWorkspace(
    workflowId: string,
    workspaceId: string
  ): Promise<VideoIntelligentWorkflowEvent[]>;
}
