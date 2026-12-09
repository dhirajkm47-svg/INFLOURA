import type { VideoEdlV1, VideoProjectEdlRecord, VideoRenderOutput } from '@infloura/schemas';
import type { ClockFn } from './oauth-credential.interface.js';

export interface SaveProjectEdlParams {
  videoProjectId: string;
  workspaceId: string;
  edl: VideoEdlV1;
  expectedRevision?: number | undefined;
  createdBy: string;
}

export interface ReserveRenderOutputParams {
  id?: string | undefined;
  videoProjectId: string;
  videoEditingJobId: string;
  workspaceId: string;
  edlRevision: number;
  compilerVersion: string;
  compilerPlanHash: string;
  leaseEpoch: number;
  attemptNumber: number;
  estimatedBytes: number;
  stagingKey: string;
  storageKey: string;
}

export interface CommitRenderOutputParams {
  outputId: string;
  workspaceId: string;
  videoEditingJobId: string;
  expectedLeaseEpoch: number;
  fileSizeBytes: number;
  sha256Hex: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string;
}

export interface AbortRenderOutputParams {
  outputId: string;
  workspaceId: string;
  physicalAbsenceVerified: boolean;
}

export interface RequestDeleteRenderOutputResult {
  output: VideoRenderOutput;
  purgeRequired: boolean;
  alreadyDeleted: boolean;
}

export interface IVideoEdlRepository {
  saveRevision(params: SaveProjectEdlParams): Promise<VideoProjectEdlRecord>;
  getCurrentRevision(videoProjectId: string, workspaceId: string): Promise<VideoProjectEdlRecord | null>;
  getRevision(
    videoProjectId: string,
    workspaceId: string,
    revision: number
  ): Promise<VideoProjectEdlRecord | null>;
  listRevisions(videoProjectId: string, workspaceId: string): Promise<VideoProjectEdlRecord[]>;
}

export interface IVideoRenderOutputRepository {
  reserveStagingOutput(params: ReserveRenderOutputParams): Promise<VideoRenderOutput>;
  commitRenderOutput(params: CommitRenderOutputParams): Promise<VideoRenderOutput>;
  abortStagingOutput(params: AbortRenderOutputParams): Promise<VideoRenderOutput>;
  requestDeleteOutput(outputId: string, workspaceId: string): Promise<RequestDeleteRenderOutputResult>;
  finalizePurgeAndReleaseQuota(params: {
    outputId: string;
    workspaceId: string;
    physicalAbsenceVerified: boolean;
  }): Promise<VideoRenderOutput>;
  getByIdInWorkspace(outputId: string, workspaceId: string): Promise<VideoRenderOutput | null>;
  listByProject(videoProjectId: string, workspaceId: string): Promise<VideoRenderOutput[]>;
  listPendingPurges(limit?: number): Promise<VideoRenderOutput[]>;
  listAbandonedStagingCandidates(limit?: number): Promise<VideoRenderOutput[]>;
  fenceAbandonedStagingOutput(
    outputId: string,
    workspaceId: string,
    expectedLeaseEpoch: number
  ): Promise<VideoRenderOutput | null>;
}

export type VideoEdlClockFn = ClockFn;
