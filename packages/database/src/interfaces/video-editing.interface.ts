import type { VideoProject, VideoProjectStatus, VideoEditingJob, VideoEditingJobEvent } from '@infloura/schemas';
import type { ClockFn } from './oauth-credential.interface.js';
import type { WorkspaceMembershipRole } from '../schema/video-editing.js';

export type { ClockFn };

export interface CreateVideoProjectParams {
  id?: string | undefined;
  workspaceId: string;
  contentDraftId?: string | null | undefined;
  title: string;
  createdBy: string;
  metadataJson?: Record<string, unknown> | null | undefined;
}

export interface UpdateVideoProjectParams {
  id: string;
  workspaceId: string;
  expectedVersion: number;
  title?: string | undefined;
  contentDraftId?: string | null | undefined;
  metadataJson?: Record<string, unknown> | null | undefined;
}

export interface CreateVideoEditingJobParams {
  id?: string | undefined;
  videoProjectId: string;
  workspaceId: string;
  idempotencyKey: string;
  requestHash: string;
  maxAttempts?: number | undefined;
}

export interface CreateVideoEditingJobResult {
  job: VideoEditingJob;
  idempotentReplay: boolean;
}

export interface RecordVideoJobEventParams {
  id?: string | undefined;
  jobId: string;
  workspaceId: string;
  eventType: string;
  actorSubject: string;
  retryGeneration: number;
  previousStatus: VideoEditingJob['status'];
  newStatus: VideoEditingJob['status'];
}

export interface WorkspaceMembershipRecord {
  workspaceId: string;
  principalSubject: string;
  role: WorkspaceMembershipRole;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IWorkspaceMembershipRepository {
  getActiveMembershipsForSubject(principalSubject: string): Promise<WorkspaceMembershipRecord[]>;
  getMembership(workspaceId: string, principalSubject: string): Promise<WorkspaceMembershipRecord | null>;
  upsertMembership(params: {
    workspaceId: string;
    principalSubject: string;
    role: WorkspaceMembershipRole;
    isActive?: boolean | undefined;
  }): Promise<WorkspaceMembershipRecord>;
}

export interface IVideoProjectRepository {
  createProject(params: CreateVideoProjectParams): Promise<VideoProject>;
  getByIdInWorkspace(id: string, workspaceId: string): Promise<VideoProject | null>;
  listByWorkspace(workspaceId: string, status?: VideoProjectStatus): Promise<VideoProject[]>;
  updateProject(params: UpdateVideoProjectParams): Promise<VideoProject>;
  transitionToReady(id: string, workspaceId: string, expectedVersion: number): Promise<VideoProject>;
  archiveProject(id: string, workspaceId: string, expectedVersion: number): Promise<VideoProject>;
}

export interface IVideoEditingJobRepository {
  enqueueJob(params: CreateVideoEditingJobParams): Promise<CreateVideoEditingJobResult>;
  getByIdInWorkspace(id: string, workspaceId: string): Promise<VideoEditingJob | null>;
  listByProjectInWorkspace(videoProjectId: string, workspaceId: string): Promise<VideoEditingJob[]>;
  recordEvent(params: RecordVideoJobEventParams): Promise<VideoEditingJobEvent>;
  listEventsByJobInWorkspace(jobId: string, workspaceId: string): Promise<VideoEditingJobEvent[]>;
  claimNextDueJob(workerId: string, leaseDurationMs?: number): Promise<VideoEditingJob | null>;
  renewLease(jobId: string, workerId: string, leaseEpoch: number, leaseDurationMs?: number): Promise<VideoEditingJob>;
  completeJob(jobId: string, workerId: string, leaseEpoch: number): Promise<VideoEditingJob>;
  failOrRetryJob(
    jobId: string,
    workerId: string,
    leaseEpoch: number,
    errorCode: string,
    retryable: boolean,
    retryBackoffMs?: number
  ): Promise<VideoEditingJob>;
  cancelJob(jobId: string, workspaceId: string, actorSubject: string): Promise<VideoEditingJob>;
  retryFailedJob(jobId: string, workspaceId: string, actorSubject: string): Promise<VideoEditingJob>;
}
