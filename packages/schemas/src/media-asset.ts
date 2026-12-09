import { z } from 'zod';
import { IdSchema, UtcIsoTimestampSchema } from './common.js';

export const DEFAULT_WORKSPACE_STORAGE_MAX_BYTES = 262_144_000; // 250 MiB provisional finite default
export const DEFAULT_WORKSPACE_MAX_CONCURRENT_UPLOADS = 2;
export const DEFAULT_VALIDATION_MAX_ATTEMPTS = 3;

export const MEDIA_ASSET_STATUSES = [
  'UPLOAD_INITIATED',
  'UPLOAD_IN_PROGRESS',
  'UPLOAD_COMPLETED',
  'VALIDATION_PENDING',
  'VALIDATING',
  'VALIDATED',
  'REJECTED',
  'EXPIRED',
  'DELETION_REQUESTED',
  'DELETED',
] as const;

export const MediaAssetStatusSchema = z.enum(MEDIA_ASSET_STATUSES);
export type MediaAssetStatus = z.infer<typeof MediaAssetStatusSchema>;

export const MEDIA_ASSET_STORAGE_STATES = [
  'NONE',
  'STAGING',
  'COMMITTED',
  'DELETION_PENDING',
  'DELETED',
] as const;

export const MediaAssetStorageStateSchema = z.enum(MEDIA_ASSET_STORAGE_STATES);
export type MediaAssetStorageState = z.infer<typeof MediaAssetStorageStateSchema>;

export const MEDIA_ASSET_KINDS = ['VIDEO', 'AUDIO', 'IMAGE'] as const;
export const MediaAssetKindSchema = z.enum(MEDIA_ASSET_KINDS);
export type MediaAssetKind = z.infer<typeof MediaAssetKindSchema>;

export const PROJECT_ASSET_ROLES = [
  'SOURCE',
  'AUDIO_TRACK',
  'OVERLAY_IMAGE',
  'SUBTITLE_TRACK',
] as const;
export const ProjectAssetRoleSchema = z.enum(PROJECT_ASSET_ROLES);
export type ProjectAssetRole = z.infer<typeof ProjectAssetRoleSchema>;

export const VerifiedMediaMetadataSchema = z.object({
  containerFormat: z.string().min(1),
  mediaKind: MediaAssetKindSchema,
  durationMs: z.number().int().nonnegative().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  fps: z.number().positive().optional(),
  bitRate: z.number().int().nonnegative().optional(),
  videoCodec: z.string().min(1).optional(),
  audioCodec: z.string().min(1).optional(),
  audioChannels: z.number().int().nonnegative().optional(),
  sampleRate: z.number().int().positive().optional(),
  rotationDeg: z.number().int().optional(),
  sizeBytes: z.number().int().positive(),
  sha256Hex: z.string().regex(/^[a-f0-9]{64}$/),
});
export type VerifiedMediaMetadata = z.infer<typeof VerifiedMediaMetadataSchema>;

export const WorkspaceStorageQuotaSchema = z
  .object({
    workspaceId: IdSchema,
    maxTotalBytes: z.number().int().positive(),
    usedBytes: z.number().int().min(0),
    reservedBytes: z.number().int().min(0),
    maxConcurrentUploads: z.number().int().min(1),
    activeUploads: z.number().int().min(0),
    createdAt: UtcIsoTimestampSchema,
    updatedAt: UtcIsoTimestampSchema,
  })
  .refine((q) => q.usedBytes + q.reservedBytes <= q.maxTotalBytes, {
    message: 'usedBytes + reservedBytes cannot exceed maxTotalBytes',
  })
  .refine((q) => q.activeUploads <= q.maxConcurrentUploads, {
    message: 'activeUploads cannot exceed maxConcurrentUploads',
  });
export type WorkspaceStorageQuota = z.infer<typeof WorkspaceStorageQuotaSchema>;

export const MediaAssetSchema = z.object({
  id: IdSchema,
  workspaceId: IdSchema,
  status: MediaAssetStatusSchema,
  storageState: MediaAssetStorageStateSchema,
  mediaKind: MediaAssetKindSchema,
  originalFilename: z.string().min(1).max(255),
  declaredMimeType: z.string().min(1).max(128),
  detectedMimeType: z.string().min(1).max(128).nullable().optional(),
  stagingKey: z.string().nullable().optional(),
  storageKey: z.string().nullable().optional(),
  sha256Hex: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  expectedSizeBytes: z.number().int().positive(),
  actualSizeBytes: z.number().int().positive().nullable().optional(),
  quotaReservedBytes: z.number().int().min(0),
  quotaUsedBytes: z.number().int().min(0),
  uploadSlotHeld: z.union([z.literal(0), z.literal(1)]),
  idempotencyKey: z.string().regex(/^[a-zA-Z0-9._-]{8,128}$/),
  requestHash: z.string().min(1),
  writerInstanceId: z.string().nullable().optional(),
  uploadAttemptToken: z.string().nullable().optional(),
  uploadVersion: z.number().int().min(1),
  activeWriterVersion: z.number().int().min(1).nullable().optional(),
  uploadExpiresAt: UtcIsoTimestampSchema,
  validationEpoch: z.number().int().min(0),
  validationAttempts: z.number().int().min(0),
  validationLeaseExpiresAt: UtcIsoTimestampSchema.nullable().optional(),
  metadataJson: VerifiedMediaMetadataSchema.nullable().optional(),
  rejectionReason: z.string().nullable().optional(),
  objectDeletedAt: UtcIsoTimestampSchema.nullable().optional(),
  createdBy: z.string().min(1),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type MediaAsset = z.infer<typeof MediaAssetSchema>;

export const PublicMediaAssetDtoSchema = z.object({
  id: IdSchema,
  workspaceId: IdSchema,
  status: MediaAssetStatusSchema,
  storageState: MediaAssetStorageStateSchema,
  mediaKind: MediaAssetKindSchema,
  originalFilename: z.string().min(1).max(255),
  declaredMimeType: z.string().min(1).max(128),
  detectedMimeType: z.string().min(1).max(128).nullable().optional(),
  sha256Hex: z.string().nullable().optional(),
  expectedSizeBytes: z.number().int().positive(),
  actualSizeBytes: z.number().int().positive().nullable().optional(),
  uploadExpiresAt: UtcIsoTimestampSchema,
  validationAttempts: z.number().int().min(0),
  metadataJson: VerifiedMediaMetadataSchema.nullable().optional(),
  rejectionReason: z.string().nullable().optional(),
  objectDeletedAt: UtcIsoTimestampSchema.nullable().optional(),
  createdBy: z.string().min(1),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type PublicMediaAssetDto = z.infer<typeof PublicMediaAssetDtoSchema>;

export const VideoProjectAssetSchema = z.object({
  videoProjectId: IdSchema,
  assetId: IdSchema,
  workspaceId: IdSchema,
  role: ProjectAssetRoleSchema,
  sortOrder: z.number().int().min(0),
  createdAt: UtcIsoTimestampSchema,
});
export type VideoProjectAsset = z.infer<typeof VideoProjectAssetSchema>;

export const MediaAssetEventSchema = z.object({
  id: IdSchema,
  assetId: IdSchema,
  workspaceId: IdSchema,
  eventType: z.string().min(1),
  actorSubject: z.string().min(1),
  uploadVersion: z.number().int().min(1),
  previousStatus: MediaAssetStatusSchema.nullable(),
  newStatus: MediaAssetStatusSchema,
  previousStorageState: MediaAssetStorageStateSchema.nullable(),
  newStorageState: MediaAssetStorageStateSchema,
  detailsJson: z.record(z.unknown()).nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
});
export type MediaAssetEvent = z.infer<typeof MediaAssetEventSchema>;

export const InitiateMediaAssetUploadInputSchema = z.object({
  originalFilename: z.string().trim().min(1).max(255),
  declaredMimeType: z.string().trim().min(3).max(128),
  mediaKind: MediaAssetKindSchema,
  expectedSizeBytes: z.number().int().positive(),
});
export type InitiateMediaAssetUploadInput = z.infer<typeof InitiateMediaAssetUploadInputSchema>;

export const LinkProjectAssetInputSchema = z.object({
  assetId: IdSchema,
  role: ProjectAssetRoleSchema.optional().default('SOURCE'),
  sortOrder: z.number().int().min(0).max(1000).optional().default(0),
});
export type LinkProjectAssetInput = z.infer<typeof LinkProjectAssetInputSchema>;

/**
 * Verifies exact canonical legal combination of (status, storageState, quotaReservedBytes, quotaUsedBytes, uploadSlotHeld)
 * matching SQLite Migration 62 CHECK constraints.
 */
export function isLegalMediaAssetStateCombination(
  status: MediaAssetStatus,
  storageState: MediaAssetStorageState,
  quotaReservedBytes: number,
  quotaUsedBytes: number,
  uploadSlotHeld: 0 | 1
): boolean {
  switch (status) {
    case 'UPLOAD_INITIATED':
      return storageState === 'NONE' && quotaReservedBytes > 0 && quotaUsedBytes === 0 && uploadSlotHeld === 0;
    case 'UPLOAD_IN_PROGRESS':
      return storageState === 'STAGING' && quotaReservedBytes > 0 && quotaUsedBytes === 0 && uploadSlotHeld === 1;
    case 'UPLOAD_COMPLETED':
    case 'VALIDATION_PENDING':
    case 'VALIDATING':
    case 'VALIDATED':
      return storageState === 'COMMITTED' && quotaReservedBytes === 0 && quotaUsedBytes > 0 && uploadSlotHeld === 0;
    case 'REJECTED':
      return (
        uploadSlotHeld === 0 &&
        quotaReservedBytes === 0 &&
        ((storageState === 'DELETION_PENDING' && quotaUsedBytes > 0) ||
          (storageState === 'DELETED' && quotaUsedBytes === 0))
      );
    case 'EXPIRED':
      return (
        uploadSlotHeld === 0 &&
        quotaUsedBytes === 0 &&
        ((storageState === 'DELETION_PENDING' && quotaReservedBytes > 0) ||
          (storageState === 'DELETED' && quotaReservedBytes === 0))
      );
    case 'DELETION_REQUESTED':
      return (
        storageState === 'DELETION_PENDING' &&
        uploadSlotHeld === 0 &&
        ((quotaUsedBytes > 0 && quotaReservedBytes === 0) ||
          (quotaReservedBytes > 0 && quotaUsedBytes === 0))
      );
    case 'DELETED':
      return storageState === 'DELETED' && quotaReservedBytes === 0 && quotaUsedBytes === 0 && uploadSlotHeld === 0;
  }
}
