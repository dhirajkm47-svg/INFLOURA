import { z } from 'zod';
import { WebResearchResultSchema } from '../web-research/schemas.js';

/**
 * Trend Intelligence Taxonomy
 */
export const TrendCategorySchema = z.enum([
  'CREATOR_ECONOMY',
  'INSTAGRAM',
  'SOCIAL_MEDIA',
  'AI_MARKETING',
  'DM_AUTOMATION',
  'LEAD_GENERATION',
  'CONTENT_FORMAT',
  'PLATFORM_FEATURE',
  'CREATOR_BEHAVIOR',
  'AUDIENCE_BEHAVIOR',
  'COMPETITOR_ACTIVITY',
  'INDUSTRY_EVENT',
  'GENERAL_MARKETING',
]);

/**
 * Evidence-backed lifecycle states
 */
export const TrendLifecycleSchema = z.enum([
  'EMERGING',
  'GROWING',
  'STABLE',
  'DECLINING',
  'UNKNOWN',
]);

/**
 * Explainable mathematical scoring breakdown
 */
export const TrendScoreBreakdownSchema = z.object({
  evidenceStrength: z.number().min(0).max(1),
  sourceDiversity: z.number().min(0).max(1),
  recencyScore: z.number().min(0).max(1),
  instaFlowRelevance: z.number().min(0).max(1),
  confidenceScore: z.number().min(0).max(1),
});

/**
 * Traceable evidence reference attached to a trend signal
 */
export const TrendEvidenceReferenceSchema = z.object({
  sourceUrl: z.string().url(),
  domain: z.string(),
  title: z.string(),
  snippet: z.string(),
  retrievedAt: z.string(),
  publishedAt: z.string().nullable().optional(),
  isPrimarySource: z.boolean().default(false),
  isSyndicated: z.boolean().default(false),
});

/**
 * Synthesized, evidence-grounded TrendSignal
 */
export const TrendSignalSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  summary: z.string().min(1),
  category: TrendCategorySchema,
  lifecycle: TrendLifecycleSchema,
  keywords: z.array(z.string()).min(1),
  score: TrendScoreBreakdownSchema,
  evidence: z.array(TrendEvidenceReferenceSchema).min(1),
  sourceCount: z.number().int().positive(),
  uniqueDomainCount: z.number().int().positive(),
  explanation: z.string(),
  observedAt: z.string(),
  warnings: z.array(z.string()).default([]),
});

/**
 * Input schema for Trend Intelligence Engine
 */
export const TrendIntelligenceInputSchema = z.object({
  researchResults: z.array(WebResearchResultSchema).min(1, 'At least one WebResearchResult is required'),
  targetBrandContext: z
    .object({
      brandName: z.string().default('InstaFlow'),
      corePillars: z.array(z.string()).default([
        'Instagram DM Automation',
        'Creator Funnel Optimization',
        'B2B Lead Generation',
        'Autonomous Marketing Loops',
      ]),
    })
    .default({}),
  minConfidenceThreshold: z.number().min(0).max(1).default(0.4),
});

/**
 * Result schema returned by Trend Intelligence Engine
 */
export const TrendIntelligenceResultSchema = z.object({
  analyzedAt: z.string(),
  trends: z.array(TrendSignalSchema),
  summary: z.object({
    totalResearchResultsIngested: z.number().int().nonnegative(),
    totalRawEvidenceItems: z.number().int().nonnegative(),
    trendsIdentified: z.number().int().nonnegative(),
    rejectedLowConfidenceCount: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  }),
  warnings: z.array(z.string()),
});
