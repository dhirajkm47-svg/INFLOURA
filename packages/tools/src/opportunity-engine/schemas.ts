import { z } from 'zod';
import { TrendEvidenceReferenceSchema, TrendSignalSchema } from '../trend-intelligence/schemas.js';

/**
 * Controlled taxonomy of marketing opportunity types
 */
export const OpportunityTypeSchema = z.enum([
  'TREND_JACKING',
  'PAIN_POINT_SOLUTION',
  'EDUCATIONAL_AUTHORITY',
  'FEATURE_SPOTLIGHT',
  'INDUSTRY_COMMENTARY',
  'CONTRAST_POSITIONING',
  'CONTENT',
  'POSITIONING',
  'DISTRIBUTION',
  'AUDIENCE',
  'PRODUCT_MARKETING',
  'DEMAND_CAPTURE',
  'EXPERIMENT',
]);

/**
 * InstaFlow target business outcomes
 */
export const TargetOutcomeSchema = z.enum([
  'QUALIFIED_AWARENESS',
  'WEBSITE_TRAFFIC',
  'SIGNUPS',
  'INSTAGRAM_CONNECTIONS',
  'ACTIVATED_USERS',
  'PAID_CONVERSIONS',
]);

/**
 * Target audience segments for InstaFlow marketing
 */
export const TargetAudienceSchema = z.enum([
  'CREATORS',
  'COACHES_CONSULTANTS',
  'MARKETING_AGENCIES',
  'SMALL_BUSINESSES',
  'SERVICE_PROVIDERS',
  'GROWTH_MARKETERS',
]);

/**
 * Recommended strategic directions for downstream content generation
 */
export const RecommendedDirectionSchema = z.enum([
  'CREATE_EDUCATIONAL_CONTENT',
  'CREATE_PROBLEM_AWARENESS_CONTENT',
  'POSITION_INSTAFLOW_AROUND_TREND',
  'TEST_NEW_AUDIENCE_SEGMENT',
  'TEST_DISTRIBUTION_CHANNEL',
  'CAPTURE_EXISTING_DEMAND',
  'MONITOR_ONLY',
]);

/**
 * Opportunity lifecycle states
 */
export const OpportunityLifecycleSchema = z.enum([
  'IDENTIFIED',
  'QUALIFIED',
  'MONITORING',
  'READY_FOR_STRATEGY',
  'EXPIRED',
  'REJECTED',
]);

/**
 * Discrete qualitative rating levels
 */
export const QualitativeLevelSchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'UNKNOWN']);

/**
 * Structured score breakdown for full explainability
 */
export const OpportunityScoreBreakdownSchema = z.object({
  relevance: z.number().min(0).max(1),
  audienceFit: z.number().min(0).max(1),
  trendConfidence: z.number().min(0).max(1),
  urgency: z.number().min(0).max(1),
  feasibility: z.number().min(0).max(1),
  compositeScore: z.number().min(0).max(1),
  total: z.number().min(0).max(100),
  rationale: z.string(),
});

/**
 * Structured rationale explaining why an opportunity exists
 */
export const OpportunityRationaleSchema = z.object({
  whyNow: z.string(),
  businessImpactThesis: z.string(),
  strategicFitExplanation: z.string(),
  evidenceSummary: z.string(),
  identifiedUncertainties: z.array(z.string()).default([]),
});

/**
 * Strategic direction hypotheses for downstream planning (Step 12+)
 */
export const RecommendedDirectionDetailsSchema = z.object({
  strategicDirection: RecommendedDirectionSchema,
  contentAngle: z.string(),
  positioningPillars: z.array(z.string()).default([]),
  suggestedFormats: z.array(z.string()).default([]),
  hookHypotheses: z.array(z.string()).default([]),
  callToActionType: z.string().default('DM_KEYWORD'),
  cautionNotes: z.array(z.string()).default([]),
});

/**
 * Synthesized Marketing Opportunity domain record
 */
export const MarketingOpportunitySchema = z.object({
  id: z.string(),
  trendId: z.string(),
  title: z.string().min(1),
  description: z.string().min(1),
  opportunityType: OpportunityTypeSchema,
  targetOutcome: TargetOutcomeSchema,
  primaryOutcome: TargetOutcomeSchema,
  secondaryOutcomes: z.array(TargetOutcomeSchema).default([]),
  targetAudience: TargetAudienceSchema,
  rationale: OpportunityRationaleSchema,
  supportingEvidence: z.array(TrendEvidenceReferenceSchema).default([]),
  supportingEvidenceUrls: z.array(z.string().url()).min(1),
  confidence: z.number().min(0).max(1),
  opportunityScore: z.number().min(0).max(100),
  urgency: QualitativeLevelSchema,
  expectedImpact: QualitativeLevelSchema,
  effort: QualitativeLevelSchema,
  risk: QualitativeLevelSchema,
  recommendedDirection: RecommendedDirectionDetailsSchema,
  lifecycle: OpportunityLifecycleSchema,
  scoring: OpportunityScoreBreakdownSchema,
  createdAt: z.string(),
  expiresAt: z.string().optional(),
  warnings: z.array(z.string()).default([]),
});

/**
 * Input schema for Marketing Opportunity Engine
 */
export const OpportunityEngineInputSchema = z.object({
  trendSignals: z.array(TrendSignalSchema).min(1, 'At least one TrendSignal is required'),
  targetBrandContext: z
    .object({
      brandName: z.string().default('InstaFlow'),
      primaryFocus: z.string().default('Instagram DM Automation & Lead Generation'),
      supportedAudiences: z.array(TargetAudienceSchema).default([
        'CREATORS',
        'COACHES_CONSULTANTS',
        'MARKETING_AGENCIES',
        'GROWTH_MARKETERS',
        'SMALL_BUSINESSES',
        'SERVICE_PROVIDERS',
      ]),
    })
    .default({}),
  minOpportunityThreshold: z.number().min(0).max(100).default(50),
  evaluatedAt: z.string().optional(),
});

/**
 * Result schema returned by Marketing Opportunity Engine
 */
export const OpportunityEngineResultSchema = z.object({
  analyzedAt: z.string(),
  opportunities: z.array(MarketingOpportunitySchema),
  summary: z.object({
    totalTrendsIngested: z.number().int().nonnegative(),
    opportunitiesIdentified: z.number().int().nonnegative(),
    qualifiedOpportunities: z.number().int().nonnegative(),
    rejectedCount: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  }),
  warnings: z.array(z.string()),
});
