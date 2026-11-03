import { sqliteTable, text, real, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type {
  MetricCategory,
  MetricQualityStatus,
  MetricUnit,
  MeasurementProvenance,
  ExperimentVariant,
  ExperimentStatus,
  PerformanceGrade,
  LearningCategory,
  LearningScope,
  LearningStatus,
  EvidenceGrade,
  BaselineType,
  AttributionType,
  AttributionEvidenceStrength,
} from '@infloura/schemas';

/**
 * Raw Measurement Observations Table
 * Stores immutable facts reported by telemetry providers or manual input
 */
export const measurementObservations = sqliteTable(
  'measurement_observations',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    actionId: text('action_id'),
    externalReferenceId: text('external_reference_id'),
    channel: text('channel').notNull(),
    metricName: text('metric_name').notNull(),
    metricCategory: text('metric_category').$type<MetricCategory>().notNull(),
    metricValue: real('metric_value'), // Nullable when NOT_AVAILABLE
    unit: text('unit').$type<MetricUnit>().notNull(),
    provenance: text('provenance', { mode: 'json' }).$type<MeasurementProvenance>().notNull(),
    qualityStatus: text('quality_status').$type<MetricQualityStatus>().notNull().default('VALID'),
    qualityReason: text('quality_reason'),
    rawPayload: text('raw_payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [
    index('measurement_obs_idempotency_idx').on(table.idempotencyKey),
    index('measurement_obs_action_id_idx').on(table.actionId),
    index('measurement_obs_channel_metric_idx').on(table.channel, table.metricName),
    index('measurement_obs_recorded_at_idx').on(table.recordedAt),
  ]
);

/**
 * Marketing Experiments Table
 * A/B and multivariant testing frameworks
 */
export const marketingExperiments = sqliteTable(
  'marketing_experiments',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    hypothesis: text('hypothesis').notNull(),
    primaryMetric: text('primary_metric').notNull(),
    secondaryMetrics: text('secondary_metrics', { mode: 'json' }).$type<string[]>().notNull(),
    funnelStage: text('funnel_stage').notNull(),
    channel: text('channel').notNull(),
    minimumSampleSize: integer('minimum_sample_size').notNull().default(30),
    variants: text('variants', { mode: 'json' }).$type<ExperimentVariant[]>().notNull(),
    status: text('status').$type<ExperimentStatus>().notNull().default('DRAFT'),
    winnerVariantId: text('winner_variant_id'),
    outcomeConfidence: text('outcome_confidence').notNull().default('INSUFFICIENT_DATA'),
    summary: text('summary', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    startDate: text('start_date'),
    endDate: text('end_date'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('experiments_status_idx').on(table.status),
    index('experiments_channel_idx').on(table.channel),
  ]
);

/**
 * Baseline Cohort Benchmarks Table
 */
export const baselineBenchmarks = sqliteTable(
  'baseline_benchmarks',
  {
    id: text('id').primaryKey(),
    baselineType: text('baseline_type').$type<BaselineType>().notNull(),
    channel: text('channel').notNull(),
    cohortKey: text('cohort_key').notNull(),
    sampleCount: integer('sample_count').notNull().default(0),
    windowDays: integer('window_days').notNull().default(30),
    metrics: text('metrics', { mode: 'json' }).$type<Record<string, number | null>>().notNull(),
    calculatedAt: text('calculated_at').notNull(),
  },
  (table) => [
    uniqueIndex('baselines_channel_cohort_uniq_idx').on(table.channel, table.cohortKey),
  ]
);

/**
 * Performance Evaluations Table
 * Objective-aligned evaluation against baselines
 */
export const performanceEvaluations = sqliteTable(
  'performance_evaluations',
  {
    id: text('id').primaryKey(),
    actionId: text('action_id').notNull(),
    contentId: text('content_id'),
    contentVersion: integer('content_version'),
    strategyId: text('strategy_id'),
    opportunityId: text('opportunity_id'),
    funnelStage: text('funnel_stage').notNull(),
    primaryMetric: text('primary_metric').notNull(),
    primaryMetricValue: real('primary_metric_value'),
    baselineValue: real('baseline_value'),
    relativeLift: real('relative_lift'),
    performanceGrade: text('performance_grade').$type<PerformanceGrade>().notNull(),
    evidenceStrength: text('evidence_strength').notNull(),
    supportingObservationIds: text('supporting_observation_ids', { mode: 'json' }).$type<string[]>().notNull(),
    evaluatedAt: text('evaluated_at').notNull(),
  },
  (table) => [
    index('perf_eval_action_id_idx').on(table.actionId),
    index('perf_eval_strategy_id_idx').on(table.strategyId),
    index('perf_eval_grade_idx').on(table.performanceGrade),
  ]
);

/**
 * Marketing Learnings Table
 * Evidence-backed reusable knowledge
 */
export const marketingLearnings = sqliteTable(
  'marketing_learnings',
  {
    id: text('id').primaryKey(),
    learningCategory: text('learning_category').$type<LearningCategory>().notNull(),
    scope: text('scope', { mode: 'json' }).$type<LearningScope>().notNull(),
    observationSummary: text('observation_summary').notNull(),
    insightStatement: text('insight_statement').notNull(),
    recommendationStatement: text('recommendation_statement').notNull(),
    confidenceLevel: text('confidence_level').notNull(),
    sampleSize: integer('sample_size').notNull(),
    supportingEvaluationIds: text('supporting_evaluation_ids', { mode: 'json' }).$type<string[]>().notNull(),
    learningStatus: text('learning_status').$type<LearningStatus>().notNull().default('ACTIVE'),
    evidenceGrade: text('evidence_grade').$type<EvidenceGrade>(),
    supersededByLearningId: text('superseded_by_learning_id'),
    contradictedByLearningId: text('contradicted_by_learning_id'),
    validUntil: text('valid_until'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('marketing_learnings_category_idx').on(table.learningCategory),
    index('marketing_learnings_status_idx').on(table.learningStatus),
    index('marketing_learnings_created_at_idx').on(table.createdAt),
  ]
);

export type MeasurementObservationRow = typeof measurementObservations.$inferSelect;
export type InsertMeasurementObservationRow = typeof measurementObservations.$inferInsert;

export type MarketingExperimentRow = typeof marketingExperiments.$inferSelect;
export type InsertMarketingExperimentRow = typeof marketingExperiments.$inferInsert;

export type BaselineBenchmarkRow = typeof baselineBenchmarks.$inferSelect;
export type InsertBaselineBenchmarkRow = typeof baselineBenchmarks.$inferInsert;

export type PerformanceEvaluationRow = typeof performanceEvaluations.$inferSelect;
export type InsertPerformanceEvaluationRow = typeof performanceEvaluations.$inferInsert;

export type MarketingLearningRow = typeof marketingLearnings.$inferSelect;
export type InsertMarketingLearningRow = typeof marketingLearnings.$inferInsert;

/**
 * Attribution Records Table
 * Maps conversions back to specific actions, content, and models
 */
export const attributionRecords = sqliteTable(
  'attribution_records',
  {
    id: text('id').primaryKey(),
    actionId: text('action_id'),
    contentId: text('content_id'),
    conversionEvent: text('conversion_event').notNull(),
    attributionType: text('attribution_type').$type<AttributionType>().notNull(),
    evidenceStrength: text('evidence_strength').$type<AttributionEvidenceStrength>().notNull(),
    attributionModel: text('attribution_model').$type<'DIRECT_UTM_MATCH' | 'KEYWORD_CTA_TRIGGER' | 'LAST_TOUCH_24H' | 'TEMPORAL_CORRELATION' | 'UNATTRIBUTED'>().notNull(),
    supportingObservationIds: text('supporting_observation_ids', { mode: 'json' }).$type<string[]>().notNull(),
    conversionTimestamp: text('conversion_timestamp').notNull(),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    index('attr_records_action_id_idx').on(table.actionId),
    index('attr_records_content_id_idx').on(table.contentId),
    index('attr_records_conversion_timestamp_idx').on(table.conversionTimestamp),
  ]
);

export type AttributionRecordRow = typeof attributionRecords.$inferSelect;
export type InsertAttributionRecordRow = typeof attributionRecords.$inferInsert;

/**
 * Telemetry Observation Schedules Table
 * Tracks durable multi-window measurement checkpoints (24h, 48h, 7d)
 */
export const telemetryObservationSchedules = sqliteTable(
  'telemetry_observation_schedules',
  {
    id: text('id').primaryKey(),
    cycleId: text('cycle_id'),
    actionId: text('action_id').notNull(),
    outboxEventId: text('outbox_event_id').notNull(),
    channel: text('channel').notNull(),
    checkpointWindow: text('checkpoint_window').notNull(), // '24H' | '48H' | '7D' | 'IMMEDIATE_DEV'
    windowStart: text('window_start').notNull(),
    windowEnd: text('window_end').notNull(),
    dueAt: text('due_at').notNull(),
    status: text('status').notNull().default('SCHEDULED'), // 'SCHEDULED' | 'COLLECTING' | 'COMPLETED' | 'FAILED' | 'SKIPPED'
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: text('lease_expires_at'),
    leaseGeneration: integer('lease_generation').notNull().default(0),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    lastAttemptAt: text('last_attempt_at'),
    nextAttemptAt: text('next_attempt_at'),
    observationIds: text('observation_ids', { mode: 'json' }).$type<string[]>(),
    errorLog: text('error_log'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('obs_sched_status_due_idx').on(table.status, table.dueAt),
    index('obs_sched_cycle_action_idx').on(table.cycleId, table.actionId),
    uniqueIndex('obs_sched_action_window_uniq_idx').on(table.actionId, table.checkpointWindow),
  ]
);

export type TelemetryObservationScheduleRow = typeof telemetryObservationSchedules.$inferSelect;
export type InsertTelemetryObservationScheduleRow = typeof telemetryObservationSchedules.$inferInsert;
