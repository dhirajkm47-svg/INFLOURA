import { z } from 'zod';
import { IdSchema, UtcIsoTimestampSchema } from './common.js';

export const VideoProjectStatusSchema = z.enum(['DRAFT', 'READY', 'ARCHIVED']);
export type VideoProjectStatus = z.infer<typeof VideoProjectStatusSchema>;

export const VideoEditingJobStatusSchema = z.enum([
  'QUEUED',
  'RUNNING',
  'RETRY_WAIT',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
]);
export type VideoEditingJobStatus = z.infer<typeof VideoEditingJobStatusSchema>;

export const VideoProjectSchema = z.object({
  id: IdSchema,
  workspaceId: IdSchema,
  contentDraftId: IdSchema.nullable().optional(),
  title: z.string().min(1, 'Project title cannot be empty').max(200),
  status: VideoProjectStatusSchema,
  version: z.number().int().min(1),
  createdBy: z.string().min(1),
  metadataJson: z.record(z.unknown()).nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type VideoProject = z.infer<typeof VideoProjectSchema>;

export const VideoEditingJobSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  status: VideoEditingJobStatusSchema,
  idempotencyKey: z.string().regex(/^[a-zA-Z0-9._-]{8,128}$/, 'Invalid idempotency key'),
  requestHash: z.string().min(1),
  attemptCount: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  totalAttempts: z.number().int().min(0),
  retryGeneration: z.number().int().min(0),
  leaseOwner: z.string().nullable().optional(),
  leaseExpiresAt: UtcIsoTimestampSchema.nullable().optional(),
  leaseEpoch: z.number().int().min(0),
  version: z.number().int().min(1),
  availableAt: UtcIsoTimestampSchema,
  startedAt: UtcIsoTimestampSchema.nullable().optional(),
  completedAt: UtcIsoTimestampSchema.nullable().optional(),
  lastErrorCode: z.string().nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type VideoEditingJob = z.infer<typeof VideoEditingJobSchema>;

export const VideoEditingJobEventSchema = z.object({
  id: IdSchema,
  jobId: IdSchema,
  workspaceId: IdSchema,
  eventType: z.string().min(1),
  actorSubject: z.string().min(1),
  retryGeneration: z.number().int().min(0),
  previousStatus: VideoEditingJobStatusSchema,
  newStatus: VideoEditingJobStatusSchema,
  createdAt: UtcIsoTimestampSchema,
});
export type VideoEditingJobEvent = z.infer<typeof VideoEditingJobEventSchema>;

export const CreateVideoProjectInputSchema = z.object({
  title: z.string().trim().min(1, 'Project title cannot be empty').max(200),
  contentDraftId: IdSchema.nullable().optional(),
  metadataJson: z.record(z.unknown()).nullable().optional(),
});
export type CreateVideoProjectInput = z.infer<typeof CreateVideoProjectInputSchema>;

export const UpdateVideoProjectInputSchema = z.object({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1, 'Project title cannot be empty').max(200).optional(),
  contentDraftId: IdSchema.nullable().optional(),
  metadataJson: z.record(z.unknown()).nullable().optional(),
});
export type UpdateVideoProjectInput = z.infer<typeof UpdateVideoProjectInputSchema>;

export const TransitionVideoProjectInputSchema = z.object({
  expectedVersion: z.number().int().min(1),
});
export type TransitionVideoProjectInput = z.infer<typeof TransitionVideoProjectInputSchema>;

export const RenderVideoProjectInputSchema = z.object({
  profile: z.enum(['REEL_9_16', 'SHORT_9_16', 'LINKEDIN_4_5', 'YOUTUBE_16_9']).optional().default('REEL_9_16'),
  maxAttempts: z.number().int().min(1).max(10).optional().default(5),
  notes: z.string().max(500).optional(),
});
export type RenderVideoProjectInput = z.infer<typeof RenderVideoProjectInputSchema>;

export const PublicVideoEditingJobDtoSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  status: VideoEditingJobStatusSchema,
  attemptCount: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  totalAttempts: z.number().int().min(0),
  retryGeneration: z.number().int().min(0),
  availableAt: UtcIsoTimestampSchema,
  startedAt: UtcIsoTimestampSchema.nullable().optional(),
  completedAt: UtcIsoTimestampSchema.nullable().optional(),
  lastErrorCode: z.string().nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type PublicVideoEditingJobDto = z.infer<typeof PublicVideoEditingJobDtoSchema>;
