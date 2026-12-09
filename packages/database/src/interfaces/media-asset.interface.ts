import type {
  MediaAsset,
  MediaAssetEvent,
  MediaAssetKind,
  MediaAssetStatus,
  ProjectAssetRole,
  VerifiedMediaMetadata,
  VideoProjectAsset,
  WorkspaceStorageQuota,
} from '@infloura/schemas';
import type { ClockFn } from './oauth-credential.interface.js';

export interface InitiateMediaUploadParams {
  id?: string | undefined;
  workspaceId: string;
  mediaKind: MediaAssetKind;
  originalFilename: string;
  declaredMimeType: string;
  expectedSizeBytes: number;
  idempotencyKey: string;
  requestHash: string;
  createdBy: string;
  uploadTtlMs?: number | undefined;
}

export interface InitiateMediaUploadResult {
  asset: MediaAsset;
  quota: WorkspaceStorageQuota;
  idempotentReplay: boolean;
}

export interface ClaimMediaUploadPutParams {
  assetId: string;
  workspaceId: string;
  writerInstanceId: string;
  uploadAttemptToken: string;
  actorSubject: string;
}

export interface ClaimMediaUploadPutHooks {
  /**
   * Invoked synchronously inside the SQLite .immediate() transaction right after claiming
   * UPLOAD_IN_PROGRESS and before SQLite releases the write lock.
   */
  onClaimedInTx?: ((claimed: ClaimMediaUploadResult) => void) | undefined;
}

export interface ClaimMediaUploadResult {
  asset: MediaAsset;
  stagingKey: string;
  storageKey: string;
  uploadVersion: number;
}

export interface CompleteMediaUploadPutParams {
  assetId: string;
  workspaceId: string;
  uploadAttemptToken: string;
  expectedUploadVersion: number;
  actualSizeBytes: number;
  sha256Hex: string;
  detectedMimeType?: string | null | undefined;
  actorSubject: string;
}

export interface AbortMediaUploadPutParams {
  assetId: string;
  workspaceId: string;
  uploadAttemptToken: string;
  expectedUploadVersion: number;
  reason: string;
  actorSubject: string;
  physicalAbsenceVerified: boolean;
}

export interface MarkImageValidatedParams {
  assetId: string;
  workspaceId: string;
  detectedMimeType: string;
  metadata: VerifiedMediaMetadata;
  actorSubject: string;
}

export interface MarkPostCommitRejectedParams {
  assetId: string;
  workspaceId: string;
  reason: string;
  actorSubject: string;
  detectedMimeType?: string | null | undefined;
}

export interface FinishAssetValidationSuccessParams {
  assetId: string;
  workspaceId: string;
  validationEpoch: number;
  detectedMimeType: string;
  metadata: VerifiedMediaMetadata;
  actorSubject: string;
}

export interface FinishAssetValidationFailureParams {
  assetId: string;
  workspaceId: string;
  validationEpoch: number;
  reason: string;
  retryable: boolean;
  maxValidationAttempts?: number | undefined;
  actorSubject: string;
}

export interface FencedExpiredUploadResult {
  asset: MediaAsset;
  preFenceStatus: 'UPLOAD_INITIATED' | 'UPLOAD_IN_PROGRESS';
  preFenceUploadVersion: number;
  uploadAttemptToken: string | null;
  writerInstanceId: string | null;
  stagingKey: string | null;
  committedKey: string | null;
  quotaReservedBytes: number;
  slotReleased: boolean;
}

export interface RequestDeleteAssetResult {
  asset: MediaAsset;
  purgeRequired: boolean;
  alreadyDeleted: boolean;
}

export interface FinalizePurgeAndReleaseQuotaParams {
  assetId: string;
  workspaceId: string;
  actorSubject: string;
  physicalAbsenceVerified: boolean;
  beforeQuotaReleaseHook?: (() => void) | undefined;
}

export interface WorkspaceQuotaAggregateParity {
  workspaceId: string;
  quota: WorkspaceStorageQuota | null;
  sumReservedBytes: number;
  sumUsedBytes: number;
  sumUploadSlotsHeld: number;
  inParity: boolean;
}

export interface IMediaAssetRepository {
  getWorkspaceQuota(workspaceId: string): Promise<WorkspaceStorageQuota | null>;
  setWorkspaceQuotaLimits(params: {
    workspaceId: string;
    maxTotalBytes: number;
    maxConcurrentUploads: number;
  }): Promise<WorkspaceStorageQuota>;
  getWorkspaceQuotaAggregateParity(workspaceId: string): Promise<WorkspaceQuotaAggregateParity>;

  initiateUpload(params: InitiateMediaUploadParams): Promise<InitiateMediaUploadResult>;
  claimUploadPut(
    params: ClaimMediaUploadPutParams,
    hooks?: ClaimMediaUploadPutHooks
  ): Promise<ClaimMediaUploadResult>;
  assertUploadAttemptActiveSync(params: {
    assetId: string;
    workspaceId: string;
    uploadAttemptToken: string;
    expectedUploadVersion: number;
  }): void;
  completeUploadPut(params: CompleteMediaUploadPutParams): Promise<MediaAsset>;
  abortUploadPut(params: AbortMediaUploadPutParams): Promise<MediaAsset>;

  transitionCompletedToValidationPending(
    assetId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<MediaAsset>;
  markCompletedImageValidated(params: MarkImageValidatedParams): Promise<MediaAsset>;
  markCompletedPostCommitRejected(params: MarkPostCommitRejectedParams): Promise<MediaAsset>;

  claimForValidation(
    assetId: string,
    workspaceId: string,
    actorSubject: string,
    options?: { leaseDurationMs?: number | undefined; maxValidationAttempts?: number | undefined }
  ): Promise<MediaAsset | null>;
  finishValidationSuccess(params: FinishAssetValidationSuccessParams): Promise<MediaAsset>;
  finishValidationFailure(params: FinishAssetValidationFailureParams): Promise<MediaAsset>;

  fenceExpiredUpload(
    assetId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<FencedExpiredUploadResult | null>;
  listExpiredUploadCandidates(limit?: number): Promise<MediaAsset[]>;
  listPendingPurgeCandidates(limit?: number): Promise<MediaAsset[]>;
  listValidationRecoveryCandidates(limit?: number): Promise<MediaAsset[]>;

  requestDeleteAsset(
    assetId: string,
    workspaceId: string,
    actorSubject: string
  ): Promise<RequestDeleteAssetResult>;
  finalizePurgeAndReleaseQuota(params: FinalizePurgeAndReleaseQuotaParams): Promise<MediaAsset>;

  getByIdInWorkspace(assetId: string, workspaceId: string): Promise<MediaAsset | null>;
  listByWorkspace(workspaceId: string, status?: MediaAssetStatus): Promise<MediaAsset[]>;
  listEventsByAssetInWorkspace(assetId: string, workspaceId: string): Promise<MediaAssetEvent[]>;

  linkAssetToProject(params: {
    videoProjectId: string;
    assetId: string;
    workspaceId: string;
    role?: ProjectAssetRole | undefined;
    sortOrder?: number | undefined;
  }): Promise<VideoProjectAsset>;
  unlinkAssetFromProject(params: {
    videoProjectId: string;
    assetId: string;
    workspaceId: string;
  }): Promise<boolean>;
  listAssetsByProject(videoProjectId: string, workspaceId: string): Promise<Array<VideoProjectAsset & { asset: MediaAsset }>>;
}

export type MediaAssetClockFn = ClockFn;
