import { z } from 'zod';
import {
  OpportunityLifecycleSchema,
  TargetAudienceSchema,
  TargetOutcomeSchema,
} from '../opportunity-engine/schemas.js';
import { TrendEvidenceReferenceSchema } from '../trend-intelligence/schemas.js';
import { MarketingOpportunitySchema } from '../opportunity-engine/schemas.js';
import {
  CampaignBriefSchema,
  MarketingLearningRecordSchema,
  ResearchProvenanceModeSchema,
} from '@infloura/schemas';

/**
 * Controlled Taxonomy of Content Funnel Stages
 */
export const FunnelStageSchema = z.enum([
  'AWARENESS',
  'CONSIDERATION',
  'CONVERSION',
  'ACTIVATION',
  'RETENTION',
]);

/**
 * Controlled Taxonomy of Content Pillars
 */
export const ContentPillarSchema = z.enum([
  'EDUCATION',
  'PROBLEM_AWARENESS',
  'PRODUCT_VALUE',
  'SOCIAL_PROOF',
  'INDUSTRY_INSIGHT',
  'HOW_TO',
  'COMPARISON',
  'OBJECTION_HANDLING',
]);

/**
 * Controlled Taxonomy of Positioning Approaches
 */
export const PositioningApproachSchema = z.enum([
  'PROBLEM_FIRST',
  'OUTCOME_FIRST',
  'EDUCATIONAL',
  'PRODUCT_LED',
  'CONTRAST',
  'AUTHORITY',
  'PROOF_LED',
]);

/**
 * Controlled Taxonomy of Structural Narrative Patterns
 */
export const NarrativePatternSchema = z.enum([
  'PROBLEM_INSIGHT_SOLUTION',
  'TREND_IMPLICATION_RESPONSE',
  'MISTAKE_CONSEQUENCE_BETTER_APPROACH',
  'QUESTION_EXPLANATION_ACTION',
  'BEFORE_AFTER',
  'MYTH_REALITY',
]);

/**
 * Controlled Taxonomy of Hook Types
 */
export const HookTypeSchema = z.enum([
  'PROBLEM',
  'QUESTION',
  'CONTRARIAN',
  'CURIOSITY',
  'DATA',
  'STORY',
  'HOW_TO',
]);

/**
 * Controlled Taxonomy of Content Formats
 */
export const ContentFormatSchema = z.enum([
  'SHORT_FORM_VIDEO',
  'CAROUSEL',
  'STATIC_POST',
  'STORY',
  'THREAD',
  'BLOG',
  'CASE_STUDY',
  'TUTORIAL',
]);

/**
 * Controlled Taxonomy of Distribution Channels
 */
export const DistributionChannelSchema = z.enum([
  'INSTAGRAM',
  'LINKEDIN',
  'YOUTUBE',
  'WEBSITE',
]);

/**
 * Controlled Taxonomy of Strategic Call-To-Action Types
 */
export const StrategicCtaTypeSchema = z.enum([
  'COMMENT_KEYWORD',
  'DM_KEYWORD',
  'SIGNUP_FREE_TRIAL',
  'VISIT_WEBSITE',
  'SAVE_FOR_LATER',
  'SHARE_WITH_PEER',
  'FOLLOW_FOR_MORE',
]);

/**
 * Content Strategy Lifecycle / Operational Status
 */
export const StrategyStatusSchema = z.enum([
  'DRAFTED',
  'APPROVED_FOR_DRAFTING',
  'MONITOR_ONLY',
  'REJECTED',
  'SUPERSEDED',
]);

/**
 * Testable Hypotheses Embedded in Strategy for Future Analytics
 */
export const StrategyHypothesesSchema = z.object({
  audiencePainHypothesis: z.string(),
  valuePropositionHypothesis: z.string(),
  formatEfficacyHypothesis: z.string(),
  expectedConversionMechanism: z.string(),
});

/**
 * Strategic Hook Blueprint (Hypothesis only, strictly no finished copy)
 */
export const HookStrategySchema = z.object({
  hookType: HookTypeSchema,
  psychologicalAngle: z.string(),
  painPointTargeted: z.string(),
  recommendedAngle: z.string(),
  antiPatternsToAvoid: z.array(z.string()).default([]),
});

/**
 * Strategic CTA Blueprint
 */
export const CtaStrategySchema = z.object({
  ctaType: StrategicCtaTypeSchema,
  strategicIntent: z.string(),
  suggestedKeywordTrigger: z.string().optional(),
  destinationUrlTarget: z.string().optional(),
});

/**
 * Strategy Variant (Controlled alternative angle for downstream A/B testing)
 */
export const StrategyVariantSchema = z.object({
  variantId: z.string(),
  variantName: z.string(),
  positioning: PositioningApproachSchema,
  narrativePattern: NarrativePatternSchema,
  format: ContentFormatSchema,
  channel: DistributionChannelSchema,
  hookStrategy: HookStrategySchema,
  ctaStrategy: CtaStrategySchema,
  strategicRationale: z.string(),
});

/**
 * Strategy Quality Scoring Breakdown
 */
export const StrategyScoreBreakdownSchema = z.object({
  opportunityAlignment: z.number().min(0).max(1),
  audienceFit: z.number().min(0).max(1),
  objectiveClarity: z.number().min(0).max(1),
  channelFormatSynergy: z.number().min(0).max(1),
  executionFeasibility: z.number().min(0).max(1),
  compositeScore: z.number().min(0).max(1),
  totalScore: z.number().min(0).max(100),
});

/**
 * Core Message Definition
 */
export const CoreMessageSchema = z.object({
  keyTakeaway: z.string(),
  problemHighlighted: z.string(),
  instaFlowRelevance: z.string(),
  supportedClaims: z.array(z.string()).default([]),
  proofAvailability: z.enum(['VERIFIED_EVIDENCE', 'THEORETICAL_FIT', 'UNKNOWN']).default('THEORETICAL_FIT'),
});

/**
 * Strategy Provenance Metadata (Distinguishes corroborated external research from assumption-assisted strategy)
 */
export const StrategyProvenanceSchema = z.object({
  mode: z.enum(['CORROBORATED_RESEARCH', 'ASSUMPTION_ASSISTED']),
  isAssumptionAssisted: z.boolean(),
  researchProvenance: ResearchProvenanceModeSchema,
  opportunityLifecycle: z.union([OpportunityLifecycleSchema, z.literal('BRIEF_SYNTHESIZED')]),
  assumptionsUsed: z.array(z.string()).default([]),
});

/**
 * Complete ContentStrategy Domain Schema
 */
export const ContentStrategySchema = z
  .object({
    id: z.string(),
    opportunityId: z.string(),
    trendId: z.string(),
    title: z.string().min(1),
    primaryObjective: TargetOutcomeSchema,
    secondaryObjective: TargetOutcomeSchema.optional(),
    targetAudience: TargetAudienceSchema,
    funnelStage: FunnelStageSchema,
    contentPillar: ContentPillarSchema,
    positioning: PositioningApproachSchema,
    coreMessage: CoreMessageSchema,
    narrativePattern: NarrativePatternSchema,
    primaryFormat: ContentFormatSchema,
    primaryChannel: DistributionChannelSchema,
    hookStrategy: HookStrategySchema,
    ctaStrategy: CtaStrategySchema,
    variants: z.array(StrategyVariantSchema).min(1).max(3),
    hypotheses: StrategyHypothesesSchema,
    scoring: StrategyScoreBreakdownSchema,
    status: StrategyStatusSchema,
    fingerprint: z.string(),
    supportingEvidence: z.array(TrendEvidenceReferenceSchema).default([]),
    supportingEvidenceUrls: z.array(z.string().url()).default([]),
    rationale: z.object({
      whyThisStrategy: z.string(),
      channelFormatFitExplanation: z.string(),
      expectedFunnelTransition: z.string(),
      governanceNotes: z.array(z.string()).default([]),
    }),
    appliedLearningIds: z.array(z.string()).default([]),
    experimentHypothesisLearnings: z.array(z.string()).default([]),
    strategyProvenance: StrategyProvenanceSchema.optional(),
    campaignBriefContext: CampaignBriefSchema.optional(),
    createdAt: z.string(),
    expiresAt: z.string().optional(),
    warnings: z.array(z.string()).default([]),
  })
  .superRefine((val, ctx) => {
    const isAssumptionAssisted = val.strategyProvenance?.isAssumptionAssisted === true;
    if (!isAssumptionAssisted && val.supportingEvidenceUrls.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.too_small,
        minimum: 1,
        type: 'array',
        inclusive: true,
        path: ['supportingEvidenceUrls'],
        message: 'At least one supporting evidence URL is required unless strategy is explicitly assumption-assisted.',
      });
    }
  });

/**
 * Input Schema for Content Strategy Engine
 */
export const ContentStrategyInputSchema = z
  .object({
    opportunities: z.array(MarketingOpportunitySchema),
    targetBrandContext: z
      .object({
        brandName: z.string().default('InstaFlow'),
        primaryValueProp: z.string().default('Instagram DM Automation & Creator Lead Funnels'),
        allowedChannels: z.array(DistributionChannelSchema).default(['INSTAGRAM', 'LINKEDIN', 'YOUTUBE', 'WEBSITE']),
      })
      .default({}),
    campaignBriefContext: CampaignBriefSchema.optional(),
    allowAssumptionAssistedStrategy: z.boolean().default(false),
    researchProvenance: ResearchProvenanceModeSchema.optional(),
    retrievedLearnings: z.array(MarketingLearningRecordSchema).optional(),
    evaluatedAt: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    const canSynthesizeFromBrief =
      val.allowAssumptionAssistedStrategy === true && val.campaignBriefContext !== undefined;
    if (!canSynthesizeFromBrief && val.opportunities.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.too_small,
        minimum: 1,
        type: 'array',
        inclusive: true,
        path: ['opportunities'],
        message: 'At least one MarketingOpportunity is required',
      });
    }
  });

/**
 * Output Schema for Content Strategy Engine
 */
export const ContentStrategyResultSchema = z.object({
  evaluatedAt: z.string(),
  strategies: z.array(ContentStrategySchema),
  summary: z.object({
    totalOpportunitiesIngested: z.number().int().nonnegative(),
    strategiesGenerated: z.number().int().nonnegative(),
    activeStrategiesCount: z.number().int().nonnegative(),
    rejectedOpportunitiesCount: z.number().int().nonnegative(),
    monitorOnlyStrategiesCount: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  }),
  warnings: z.array(z.string()),
});
