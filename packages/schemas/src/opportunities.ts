import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema, NormalizedScoreSchema } from './common.js';

/**
 * Marketing Opportunity Engine Schemas
 */

export const OpportunityStatusSchema = z.enum([
  'IDENTIFIED',
  'SELECTED',
  'DRAFTED',
  'ARCHIVED',
]);

export const ContentPillarSchema = z.enum([
  'EDUCATIONAL',
  'PRODUCT_LED_GROWTH',
  'THOUGHT_LEADERSHIP',
  'DIRECT_CONVERSION',
]);

export const OpportunityScoreBreakdownSchema = z.object({
  relevance: NormalizedScoreSchema,
  instaFlowAlignment: NormalizedScoreSchema,
  viralityPotential: NormalizedScoreSchema,
  executionFeasibility: NormalizedScoreSchema,
  compositeScore: NormalizedScoreSchema,
});

export const MarketingOpportunitySchema = z.object({
  id: IdSchema,
  trendId: IdSchema.optional().nullable(),
  status: OpportunityStatusSchema,
  title: z.string().min(1, 'Title cannot be empty'),
  angle: z.string().min(1, 'Angle cannot be empty'),
  targetAudience: z.string().min(1, 'Target audience cannot be empty'),
  contentPillar: ContentPillarSchema,
  scoring: OpportunityScoreBreakdownSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

export const CreateMarketingOpportunityInputSchema = MarketingOpportunitySchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type OpportunityStatus = z.infer<typeof OpportunityStatusSchema>;
export type ContentPillar = z.infer<typeof ContentPillarSchema>;
export type OpportunityScoreBreakdown = z.infer<typeof OpportunityScoreBreakdownSchema>;
export type MarketingOpportunity = z.infer<typeof MarketingOpportunitySchema>;
export type CreateMarketingOpportunityInput = z.infer<typeof CreateMarketingOpportunityInputSchema>;
