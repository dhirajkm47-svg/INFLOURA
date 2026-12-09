import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';
import { RenderedMediaAssetSchema } from './media.js';

/**
 * Content Strategy & Generation Schemas
 */

export const ContentPlatformSchema = z.enum([
  'X_TWITTER',
  'LINKEDIN',
  'INSTAGRAM',
  'YOUTUBE_SHORTS',
  'BLOG',
  'NEWSLETTER',
]);

export const ContentFormatSchema = z.enum([
  'THREAD',
  'POST',
  'CAROUSEL_OUTLINE',
  'SHORT_VIDEO_SCRIPT',
  'ARTICLE',
]);

export const ContentStatusSchema = z.enum([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'EXECUTING',
  'PUBLISHED',
  'FAILED',
  'CANCELLED',
]);

export const ContentHookSchema = z.object({
  hookText: z.string().min(1, 'Hook text cannot be empty'),
  hookPattern: z.string().optional(),
  targetEmotion: z.string().optional(),
});

export const ContentDraftSchema = z.object({
  id: IdSchema,
  workspaceId: IdSchema.nullable().optional(),
  cycleId: IdSchema.optional().nullable(),
  strategyId: IdSchema.optional().nullable(),
  opportunityId: IdSchema.optional().nullable(),
  platform: ContentPlatformSchema,
  format: ContentFormatSchema,
  status: ContentStatusSchema,
  title: z.string().optional().nullable(),
  hook: ContentHookSchema,
  body: z.string().min(1, 'Draft body cannot be empty'),
  caption: z.string().optional().nullable(),
  callToAction: z.string().optional(),
  hashtags: z.array(z.string()).default([]),
  visualSuggestions: z.array(z.string()).default([]),
  structuredContent: z.record(z.unknown()).optional().nullable(),
  mediaAsset: RenderedMediaAssetSchema.optional(),
  payloadHash: z.string().min(1, 'Payload hash cannot be empty'),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

export const CreateContentDraftInputSchema = ContentDraftSchema.omit({
  id: true,
  workspaceId: true,
  createdAt: true,
  updatedAt: true,
});

export type ContentPlatform = z.infer<typeof ContentPlatformSchema>;
export type ContentFormat = z.infer<typeof ContentFormatSchema>;
export type ContentStatus = z.infer<typeof ContentStatusSchema>;
export type ContentHook = z.infer<typeof ContentHookSchema>;
export type ContentDraft = z.infer<typeof ContentDraftSchema>;
export type CreateContentDraftInput = z.infer<typeof CreateContentDraftInputSchema>;
