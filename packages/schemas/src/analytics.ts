import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';

/**
 * Controlled Taxonomy of Metric Categories
 */
export const MetricCategorySchema = z.enum([
  'AWARENESS',
  'ENGAGEMENT',
  'TRAFFIC',
  'FUNNEL',
  'BUSINESS',
]);

/**
 * Controlled Taxonomy of Metric Measurement Units
 */
export const MetricUnitSchema = z.enum([
  'COUNT',
  'PERCENTAGE',
  'CURRENCY_INR',
  'CURRENCY_USD',
  'DURATION_MS',
  'RATIO',
]);

/**
 * Metric Observation Data Quality Status
 */
export const MetricQualityStatusSchema = z.enum([
  'VALID',
  'INVALID_IMPOSSIBLE_VALUE',
  'INVALID_RANGE',
  'NOT_AVAILABLE',
  'STALE_OBSERVATION',
  'CONFLICTING_OBSERVATION',
]);

/**
 * Supported Telemetry and Measurement Providers (Mock and Extensible)
 */
export const MeasurementProviderSchema = z.enum([
  'INSTAGRAM_INSIGHTS',
  'LINKEDIN_ANALYTICS',
  'YOUTUBE_ANALYTICS',
  'INSTAFLOW_TELEMETRY',
  'GOOGLE_ANALYTICS',
  'MOCK_TEST_PROVIDER',
  'MANUAL_INPUT',
]);

/**
 * Provenance Source Types
 */
export const ProvenanceSourceTypeSchema = z.enum([
  'PLATFORM_API',
  'INTERNAL_TELEMETRY',
  'ANALYTICS_EXPORT',
  'MANUAL_ENTRY',
  'MOCK_ADAPTER',
]);

/**
 * Reliability Tiers for External Telemetry
 */
export const ReliabilityTierSchema = z.enum([
  'AUTHORITATIVE_VERIFIED',
  'ESTIMATED_PLATFORM',
  'SAMPLE_BASED',
  'UNVERIFIED_SELF_REPORTED',
]);

/**
 * Measurement Provenance Envelope
 */
export const MeasurementProvenanceSchema = z.object({
  sourceType: ProvenanceSourceTypeSchema,
  provider: MeasurementProviderSchema,
  sourceReferenceId: z.string().min(1),
  retrievedAt: IsoDateTimeSchema,
  observationPeriodStart: IsoDateTimeSchema,
  observationPeriodEnd: IsoDateTimeSchema,
  reliabilityTier: ReliabilityTierSchema,
  isDerived: z.boolean().default(false),
  rawPayloadHash: z.string().min(1),
});

/**
 * Raw Measurement Observation Schema
 */
export const MeasurementObservationSchema = z.object({
  id: IdSchema,
  idempotencyKey: z.string().min(1),
  actionId: z.string().optional(),
  externalReferenceId: z.string().optional(),
  channel: z.string().min(1),
  metricName: z.string().min(1),
  metricCategory: MetricCategorySchema,
  metricValue: z.number().nullable(), // Null when NOT_AVAILABLE
  unit: MetricUnitSchema,
  provenance: MeasurementProvenanceSchema,
  qualityStatus: MetricQualityStatusSchema,
  qualityReason: z.string().optional(),
  rawPayload: z.record(z.unknown()).default({}),
  recordedAt: IsoDateTimeSchema,
});

export const CreateMeasurementObservationInputSchema = z.object({
  actionId: z.string().optional(),
  externalReferenceId: z.string().optional(),
  channel: z.string().min(1),
  metricName: z.string().min(1),
  metricCategory: MetricCategorySchema,
  metricValue: z.number().nullable(),
  unit: MetricUnitSchema,
  provenance: MeasurementProvenanceSchema,
  qualityStatus: MetricQualityStatusSchema.default('VALID'),
  qualityReason: z.string().optional(),
  rawPayload: z.record(z.unknown()).default({}),
});

/**
 * Controlled Taxonomy of Attribution Types
 */
export const AttributionTypeSchema = z.enum([
  'DIRECTLY_OBSERVED',
  'ATTRIBUTED',
  'CORRELATED',
  'UNKNOWN',
]);

/**
 * Attribution Evidence Strength
 */
export const AttributionEvidenceStrengthSchema = z.enum([
  'HIGH',
  'MEDIUM',
  'LOW',
  'INSUFFICIENT',
]);

/**
 * Attribution Record Schema
 */
export const AttributionRecordSchema = z.object({
  id: IdSchema,
  actionId: z.string().optional(),
  contentId: z.string().optional(),
  conversionEvent: z.string().min(1), // e.g., 'SIGNUP', 'FREE_TRIAL_START', 'INSTAGRAM_CONNECT'
  attributionType: AttributionTypeSchema,
  evidenceStrength: AttributionEvidenceStrengthSchema,
  attributionModel: z.enum(['DIRECT_UTM_MATCH', 'KEYWORD_CTA_TRIGGER', 'LAST_TOUCH_24H', 'TEMPORAL_CORRELATION', 'UNATTRIBUTED']),
  supportingObservationIds: z.array(z.string()).default([]),
  conversionTimestamp: IsoDateTimeSchema,
  metadata: z.record(z.unknown()).default({}),
});

/**
 * Baseline Cohort Benchmark Schema
 */
export const BaselineTypeSchema = z.enum([
  'CHANNEL_OVERALL',
  'CONTENT_PILLAR',
  'FORMAT_SPECIFIC',
  'FUNNEL_STAGE',
  'CONTROL_VARIANT',
]);

export const BaselineBenchmarkSchema = z.object({
  id: IdSchema,
  baselineType: BaselineTypeSchema,
  channel: z.string().min(1),
  cohortKey: z.string().min(1), // e.g. "INSTAGRAM::SHORT_FORM_VIDEO::EDUCATIONAL"
  sampleCount: z.number().int().nonnegative(),
  windowDays: z.number().int().positive().default(30),
  metrics: z.object({
    medianEngagementRate: z.number().nullable().optional(),
    medianClickThroughRate: z.number().nullable().optional(),
    medianViews: z.number().nullable().optional(),
    medianConversionRate: z.number().nullable().optional(),
    p75EngagementRate: z.number().nullable().optional(),
    p25EngagementRate: z.number().nullable().optional(),
  }),
  calculatedAt: IsoDateTimeSchema,
});

/**
 * Marketing Experiment & A/B Testing Schemas
 */
export const ExperimentStatusSchema = z.enum([
  'DRAFT',
  'RUNNING',
  'INSUFFICIENT_DATA',
  'CONCLUDED_WINNER',
  'CONCLUDED_NO_DIFFERENCE',
  'FAILED_ABORTED',
]);

export const ExperimentVariantSchema = z.object({
  variantId: z.string().min(1),
  name: z.string().min(1),
  contentId: z.string().min(1),
  actionId: z.string().optional(),
  isControl: z.boolean().default(false),
});

export const MarketingExperimentSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  hypothesis: z.string().min(1),
  primaryMetric: z.string().min(1),
  secondaryMetrics: z.array(z.string()).default([]),
  funnelStage: z.string().min(1),
  channel: z.string().min(1),
  minimumSampleSize: z.number().int().positive().default(30),
  variants: z.array(ExperimentVariantSchema).min(2),
  status: ExperimentStatusSchema.default('DRAFT'),
  winnerVariantId: z.string().nullable().optional(),
  outcomeConfidence: z.enum(['HIGH_CONFIDENCE', 'MODERATE_CONFIDENCE', 'DIRECTIONAL_ONLY', 'INSUFFICIENT_DATA']).default('INSUFFICIENT_DATA'),
  summary: z.record(z.unknown()).default({}),
  startDate: IsoDateTimeSchema.optional(),
  endDate: IsoDateTimeSchema.optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

export const CreateMarketingExperimentInputSchema = z.object({
  name: z.string().min(1),
  hypothesis: z.string().min(1),
  primaryMetric: z.string().min(1),
  secondaryMetrics: z.array(z.string()).default([]),
  funnelStage: z.string().min(1),
  channel: z.string().min(1),
  minimumSampleSize: z.number().int().positive().default(30),
  variants: z.array(ExperimentVariantSchema).min(2),
});

/**
 * Performance Evaluation Schemas
 */
export const PerformanceGradeSchema = z.enum([
  'STRONG_OUTPERFORMER',
  'MODERATE_OUTPERFORMER',
  'BENCHMARK_ALIGNED',
  'UNDERPERFORMING',
  'INSUFFICIENT_EVIDENCE',
]);

export const PerformanceEvaluationSchema = z.object({
  id: IdSchema,
  actionId: z.string().min(1),
  contentId: z.string().optional(),
  contentVersion: z.number().int().optional(),
  strategyId: z.string().optional(),
  opportunityId: z.string().optional(),
  funnelStage: z.string().min(1),
  primaryMetric: z.string().min(1),
  primaryMetricValue: z.number().nullable(),
  baselineValue: z.number().nullable(),
  relativeLift: z.number().nullable(), // Null when baseline is 0 or missing
  performanceGrade: PerformanceGradeSchema,
  evidenceStrength: z.enum(['STRONG', 'MODERATE', 'WEAK', 'INSUFFICIENT']),
  supportingObservationIds: z.array(z.string()).min(1),
  evaluatedAt: IsoDateTimeSchema,
});

export const CreatePerformanceEvaluationInputSchema = z.object({
  actionId: z.string().min(1),
  contentId: z.string().optional(),
  contentVersion: z.number().int().optional(),
  strategyId: z.string().optional(),
  opportunityId: z.string().optional(),
  funnelStage: z.string().min(1),
  primaryMetric: z.string().min(1),
  primaryMetricValue: z.number().nullable(),
  baselineValue: z.number().nullable(),
  relativeLift: z.number().nullable(),
  performanceGrade: PerformanceGradeSchema,
  evidenceStrength: z.enum(['STRONG', 'MODERATE', 'WEAK', 'INSUFFICIENT']),
  supportingObservationIds: z.array(z.string()).min(1),
});

/**
 * Marketing Learning Record Schemas
 */
export const LearningCategorySchema = z.enum([
  'HOOK_EFFECTIVENESS',
  'FORMAT_RESONANCE',
  'AUDIENCE_PAIN_POINT',
  'CTA_CONVERSION',
  'CHANNEL_TIMING',
]);

export const LearningScopeSchema = z.object({
  channel: z.string().optional(),
  contentFormat: z.string().optional(),
  contentPillar: z.string().optional(),
  targetAudience: z.string().optional(),
  funnelStage: z.string().optional(),
});

export const LearningStatusSchema = z.enum([
  'ACTIVE',
  'CONFIRMED',
  'CONTESTED',
  'SUPERSEDED',
  'EXPIRED',
  'ARCHIVED',
]);

export const EvidenceGradeSchema = z.enum([
  'STRONG',
  'MODERATE',
  'DIRECTIONAL_ONLY',
  'INSUFFICIENT',
]);

export const MarketingLearningRecordSchema = z.object({
  id: IdSchema,
  learningCategory: LearningCategorySchema,
  scope: LearningScopeSchema,
  observationSummary: z.string().min(1),
  insightStatement: z.string().min(1),
  recommendationStatement: z.string().min(1),
  confidenceLevel: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  sampleSize: z.number().int().positive(),
  supportingEvaluationIds: z.array(z.string()).min(1),
  learningStatus: LearningStatusSchema.optional(),
  evidenceGrade: EvidenceGradeSchema.optional(),
  supersededByLearningId: z.string().optional(),
  contradictedByLearningId: z.string().optional(),
  validUntil: IsoDateTimeSchema.optional(),
  createdAt: IsoDateTimeSchema,
});

export const CreateMarketingLearningInputSchema = z.object({
  learningCategory: LearningCategorySchema,
  scope: LearningScopeSchema,
  observationSummary: z.string().min(1),
  insightStatement: z.string().min(1),
  recommendationStatement: z.string().min(1),
  confidenceLevel: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  sampleSize: z.number().int().positive(),
  supportingEvaluationIds: z.array(z.string()).min(1),
  learningStatus: LearningStatusSchema.optional(),
  evidenceGrade: EvidenceGradeSchema.optional(),
  supersededByLearningId: z.string().optional(),
  contradictedByLearningId: z.string().optional(),
  validUntil: IsoDateTimeSchema.optional(),
});

// Inferred TypeScript Types
export type MetricCategory = z.infer<typeof MetricCategorySchema>;
export type MetricUnit = z.infer<typeof MetricUnitSchema>;
export type MetricQualityStatus = z.infer<typeof MetricQualityStatusSchema>;
export type MeasurementProvider = z.infer<typeof MeasurementProviderSchema>;
export type ProvenanceSourceType = z.infer<typeof ProvenanceSourceTypeSchema>;
export type ReliabilityTier = z.infer<typeof ReliabilityTierSchema>;
export type MeasurementProvenance = z.infer<typeof MeasurementProvenanceSchema>;
export type MeasurementObservation = z.infer<typeof MeasurementObservationSchema>;
export type CreateMeasurementObservationInput = z.infer<typeof CreateMeasurementObservationInputSchema>;

export type AttributionType = z.infer<typeof AttributionTypeSchema>;
export type AttributionEvidenceStrength = z.infer<typeof AttributionEvidenceStrengthSchema>;
export type AttributionRecord = z.infer<typeof AttributionRecordSchema>;

export type BaselineType = z.infer<typeof BaselineTypeSchema>;
export type BaselineBenchmark = z.infer<typeof BaselineBenchmarkSchema>;

export type ExperimentStatus = z.infer<typeof ExperimentStatusSchema>;
export type ExperimentVariant = z.infer<typeof ExperimentVariantSchema>;
export type MarketingExperiment = z.infer<typeof MarketingExperimentSchema>;
export type CreateMarketingExperimentInput = z.infer<typeof CreateMarketingExperimentInputSchema>;

export type PerformanceGrade = z.infer<typeof PerformanceGradeSchema>;
export type PerformanceEvaluation = z.infer<typeof PerformanceEvaluationSchema>;
export type CreatePerformanceEvaluationInput = z.infer<typeof CreatePerformanceEvaluationInputSchema>;

export type LearningCategory = z.infer<typeof LearningCategorySchema>;
export type LearningScope = z.infer<typeof LearningScopeSchema>;
export type LearningStatus = z.infer<typeof LearningStatusSchema>;
export type EvidenceGrade = z.infer<typeof EvidenceGradeSchema>;
export type MarketingLearningRecord = z.infer<typeof MarketingLearningRecordSchema>;
export type CreateMarketingLearningInput = z.infer<typeof CreateMarketingLearningInputSchema>;
