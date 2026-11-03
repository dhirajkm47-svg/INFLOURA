import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema, NormalizedScoreSchema } from './common.js';

/**
 * Trend Intelligence & Signal Ingestion Schemas
 */

export const TrendSourceTypeSchema = z.enum([
  'RSS',
  'SEARCH',
  'COMPETITOR_FEED',
  'SOCIAL_LISTENING',
  'MANUAL',
]);

export const TrendStatusSchema = z.enum([
  'RAW',
  'ANALYZED',
  'CONVERTED',
  'DISCARDED',
]);

export const TrendScoreBreakdownSchema = z.object({
  keywordVelocity: NormalizedScoreSchema,
  audienceRelevance: NormalizedScoreSchema,
  freshnessDecay: NormalizedScoreSchema,
  compositeScore: NormalizedScoreSchema,
});

export const RawSignalSchema = z.object({
  id: IdSchema,
  sourceType: TrendSourceTypeSchema,
  sourceUrl: z.string().url().optional(),
  title: z.string().min(1, 'Title cannot be empty'),
  content: z.string().min(1, 'Content cannot be empty'),
  capturedAt: IsoDateTimeSchema,
  metadata: z.record(z.unknown()).optional(),
});

export const TrendRecordSchema = z.object({
  id: IdSchema,
  signalId: IdSchema,
  status: TrendStatusSchema,
  topic: z.string().min(1, 'Topic cannot be empty'),
  summary: z.string().min(1, 'Summary cannot be empty'),
  keywords: z.array(z.string()).min(1, 'At least one keyword is required'),
  score: TrendScoreBreakdownSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

export const CreateRawSignalInputSchema = RawSignalSchema.omit({ id: true, capturedAt: true }).extend({
  capturedAt: IsoDateTimeSchema.optional(),
});

export const CreateTrendRecordInputSchema = TrendRecordSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type TrendSourceType = z.infer<typeof TrendSourceTypeSchema>;
export type TrendStatus = z.infer<typeof TrendStatusSchema>;
export type TrendScoreBreakdown = z.infer<typeof TrendScoreBreakdownSchema>;
export type RawSignal = z.infer<typeof RawSignalSchema>;
export type TrendRecord = z.infer<typeof TrendRecordSchema>;
export type CreateRawSignalInput = z.infer<typeof CreateRawSignalInputSchema>;
export type CreateTrendRecordInput = z.infer<typeof CreateTrendRecordInputSchema>;
