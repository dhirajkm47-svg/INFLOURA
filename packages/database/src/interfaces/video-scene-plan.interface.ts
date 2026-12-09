import type {
  AiPlanningTokenUsage,
  EditScenePlanInput,
  EnqueueAiPlanningJobInput,
  ScenePlanV1,
  VideoAiPlanningJob,
  VideoAiPlanningJobStatus,
  VideoScenePlanAuditEvent,
  VideoScenePlanRecord,
  VideoScenePlanReview,
} from '@infloura/schemas';
import type { ClockFn } from './oauth-credential.interface.js';

export interface EnqueueVideoAiPlanningJobParams {
  id?: string | undefined;
  videoProjectId: string;
  workspaceId: string;
  idempotencyKey: string;
  requestHash: string;
  brief: EnqueueAiPlanningJobInput;
  promptVersion: string;
  correlationId: string;
  actorSubject: string;
  maxAttempts?: number | undefined;
}

export interface EnqueueVideoAiPlanningJobResult {
  job: VideoAiPlanningJob;
  idempotentReplay: boolean;
}

export interface VideoAiPlanningJobEvent {
  id: string;
  jobId: string;
  workspaceId: string;
  eventType: string;
  actorSubject: string;
  retryGeneration: number;
  previousStatus: VideoAiPlanningJobStatus;
  newStatus: VideoAiPlanningJobStatus;
  createdAt: string;
}

export interface SaveProposedScenePlanParams {
  videoProjectId: string;
  workspaceId: string;
  planningJobId: string;
  scenePlan: ScenePlanV1;
  expectedRevision?: number | undefined;
  modelId?: string | null | undefined;
  createdBy: string;
}

export interface IVideoAiPlanningJobRepository {
  enqueueJob(params: EnqueueVideoAiPlanningJobParams): Promise<EnqueueVideoAiPlanningJobResult>;
  claimNextDueJob(workerId: string, leaseDurationMs?: number): Promise<VideoAiPlanningJob | null>;
  claimJobById?(
    jobId: string,
    workerId: string,
    leaseDurationMs?: number
  ): Promise<VideoAiPlanningJob | null>;
  renewLease(
    jobId: string,
    workerId: string,
    leaseEpoch: number,
    leaseDurationMs?: number
  ): Promise<VideoAiPlanningJob>;
  completeJob(
    jobId: string,
    workerId: string,
    leaseEpoch: number,
    details?: {
      modelId?: string | undefined;
      providerName?: string | undefined;
      tokenUsage?: AiPlanningTokenUsage | undefined;
    }
  ): Promise<VideoAiPlanningJob>;
  failOrRetryJob(
    jobId: string,
    workerId: string,
    leaseEpoch: number,
    errorCode: string,
    retryable: boolean,
    retryDelayMs?: number
  ): Promise<VideoAiPlanningJob>;
  cancelJob(jobId: string, workspaceId: string, actorSubject: string): Promise<VideoAiPlanningJob>;
  retryFailedJob(
    jobId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<VideoAiPlanningJob>;
  getByIdInWorkspace(jobId: string, workspaceId: string): Promise<VideoAiPlanningJob | null>;
  listByProjectInWorkspace(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoAiPlanningJob[]>;
  listEventsByJobInWorkspace(
    jobId: string,
    workspaceId: string
  ): Promise<VideoAiPlanningJobEvent[]>;
}

export interface IVideoScenePlanRepository {
  saveProposedPlan(params: SaveProposedScenePlanParams): Promise<VideoScenePlanRecord>;
  getByIdInWorkspace(planId: string, workspaceId: string): Promise<VideoScenePlanRecord | null>;
  getLatestByProject(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoScenePlanRecord | null>;
  listByProject(videoProjectId: string, workspaceId: string): Promise<VideoScenePlanRecord[]>;
}

export interface IVideoScenePlanReviewRepository {
  getOrInitReview(
    scenePlanId: string,
    workspaceId: string,
    actorSubject?: string
  ): Promise<VideoScenePlanReview>;
  editScenePlanRevision(params: {
    videoProjectId: string;
    workspaceId: string;
    sourcePlanId: string;
    input: EditScenePlanInput;
    actorSubject: string;
  }): Promise<{ plan: VideoScenePlanRecord; review: VideoScenePlanReview }>;
  recordRejectProposal(params: {
    scenePlanId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    decisionNotes?: string | undefined;
    actorSubject: string;
  }): Promise<VideoScenePlanReview>;
  recordCandidateEdlValidation(params: {
    scenePlanId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    candidateEdlJson: Record<string, unknown> | null;
    candidateEdlHash: string | null;
    validationErrors: string[] | null;
    decisionNotes?: string | undefined;
    actorSubject: string;
  }): Promise<VideoScenePlanReview>;
  approveCandidateEdl(params: {
    scenePlanId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    expectedEdlRevision?: number | undefined;
    decisionNotes?: string | undefined;
    idempotencyKey?: string | undefined;
    requestHash?: string | undefined;
    actorSubject: string;
  }): Promise<{ review: VideoScenePlanReview; approvedEdlRevision: number; idempotentReplay?: boolean }>;
  listAuditEvents(scenePlanId: string, workspaceId: string): Promise<VideoScenePlanAuditEvent[]>;
}

export type VideoScenePlanClockFn = ClockFn;
