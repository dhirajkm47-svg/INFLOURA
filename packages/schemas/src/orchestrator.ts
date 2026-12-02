import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';
import { PolicyScopeSchema } from './optimization.js';

/**
 * Cycle Trigger Types
 */
export const CycleTriggerTypeSchema = z.enum([
  'SCHEDULED_CRON',
  'MANUAL_OPERATOR',
  'EVENT_TRIGGER',
  'OPTIMIZATION_FEEDBACK',
  'EXPERIMENT_RUN',
]);
export type CycleTriggerType = z.infer<typeof CycleTriggerTypeSchema>;

/**
 * Cycle Lifecycle States
 */
export const CycleStateSchema = z.enum([
  'CREATED',
  'RUNNING',
  'WAITING_FOR_APPROVAL',
  'WAITING_FOR_DEPENDENCY',
  'PAUSED',
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'FAILED',
  'CANCELLED',
]);
export type CycleState = z.infer<typeof CycleStateSchema>;

/**
 * Stage Execution Statuses
 */
export const StageStatusSchema = z.enum([
  'PENDING',
  'RUNNING',
  'WAITING',
  'COMPLETED',
  'SKIPPED',
  'FAILED',
  'CANCELLED',
]);
export type StageStatus = z.infer<typeof StageStatusSchema>;

/**
 * Ordered Stage Sequence Types
 */
export const CycleStageTypeSchema = z.enum([
  'RESEARCH',
  'TREND_ANALYSIS',
  'OPPORTUNITY_ANALYSIS',
  'CONTENT_STRATEGY',
  'CONTENT_GENERATION',
  'VALIDATION',
  'HUMAN_APPROVAL',
  'EXECUTION',
  'MEASUREMENT',
  'LEARNING',
  'OPTIMIZATION',
]);
export type CycleStageType = z.infer<typeof CycleStageTypeSchema>;

/**
 * Ordered sequence array constant for stage progression
 */
export const ORDERED_CYCLE_STAGES: readonly CycleStageType[] = [
  'RESEARCH',
  'TREND_ANALYSIS',
  'OPPORTUNITY_ANALYSIS',
  'CONTENT_STRATEGY',
  'CONTENT_GENERATION',
  'VALIDATION',
  'HUMAN_APPROVAL',
  'EXECUTION',
  'MEASUREMENT',
  'LEARNING',
  'OPTIMIZATION',
] as const;

/**
 * Cycle Stage Checkpoint Schema
 */
export const CycleStageSchema = z.object({
  id: IdSchema,
  cycleId: IdSchema,
  stageType: CycleStageTypeSchema,
  sequenceOrder: z.number().int().nonnegative(),
  status: StageStatusSchema,
  idempotencyKey: z.string().min(1),
  inputReferences: z.record(z.unknown()).default({}),
  outputReferences: z.record(z.unknown()).default({}),
  attemptCount: z.number().int().nonnegative().default(0),
  maxAttempts: z.number().int().positive().default(3),
  startedAt: IsoDateTimeSchema.nullable().default(null),
  completedAt: IsoDateTimeSchema.nullable().default(null),
  lastHeartbeatAt: IsoDateTimeSchema.nullable().default(null),
  errorName: z.string().nullable().default(null),
  errorMessage: z.string().nullable().default(null),
  isRetryable: z.boolean().default(true),
});
export type CycleStage = z.infer<typeof CycleStageSchema>;

/**
 * Marketing Cycle Schema
 */
export const MarketingCycleSchema = z.object({
  id: IdSchema,
  triggerType: CycleTriggerTypeSchema,
  correlationId: z.string().min(1),
  scope: PolicyScopeSchema,
  state: CycleStateSchema,
  currentStage: CycleStageTypeSchema,
  activePolicyVersionId: z.string().nullable().default(null),
  idempotencyKey: z.string().min(1),

  // Artifact & Lineage References
  researchSignalIds: z.array(z.string()).default([]),
  trendSignalIds: z.array(z.string()).default([]),
  opportunityIds: z.array(z.string()).default([]),
  strategyPlanId: z.string().nullable().default(null),
  generatedContentDraftIds: z.array(z.string()).default([]),
  approvalRequestIds: z.array(z.string()).default([]),
  outboxMessageIds: z.array(z.string()).default([]),
  observationIds: z.array(z.string()).default([]),
  evaluationIds: z.array(z.string()).default([]),
  learningIds: z.array(z.string()).default([]),
  proposalIds: z.array(z.string()).default([]),

  // Operational Timestamps & State
  createdAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.nullable().default(null),
  completedAt: IsoDateTimeSchema.nullable().default(null),
  pausedAt: IsoDateTimeSchema.nullable().default(null),
  failureReason: z.string().nullable().default(null),
  retryCount: z.number().int().nonnegative().default(0),
  streamEpoch: z.number().int().positive().optional(),
  metadata: z.record(z.unknown()).default({}),
});
export type MarketingCycle = z.infer<typeof MarketingCycleSchema>;

/**
 * Cycle Audit Event Types
 */
export const CycleEventTypeSchema = z.enum([
  'CYCLE_CREATED',
  'CYCLE_STARTED',
  'CYCLE_PAUSED',
  'CYCLE_RESUMED',
  'CYCLE_CANCELLED',
  'CYCLE_COMPLETED',
  'CYCLE_PARTIALLY_COMPLETED',
  'CYCLE_FAILED',
  'STAGE_STARTED',
  'STAGE_COMPLETED',
  'STAGE_FAILED',
  'STAGE_RETRY_SCHEDULED',
  'WAITING_FOR_APPROVAL',
  'APPROVAL_DECISION_RECEIVED',
  'CYCLE_APPROVAL_GRANTED',
  'WORKER_CLAIMED',
  'WAITING_FOR_DEPENDENCY',
  'DEPENDENCY_RESTORED',
  'MEASUREMENT_SCHEDULED',
]);
export type CycleEventType = z.infer<typeof CycleEventTypeSchema>;

/**
 * Cycle Audit Event Schema
 */
export const CycleEventSchema = z.object({
  id: IdSchema,
  cycleId: IdSchema,
  stageType: CycleStageTypeSchema.nullable().default(null),
  eventType: CycleEventTypeSchema,
  correlationId: z.string().min(1),
  actorType: z.enum(['SYSTEM', 'AGENT', 'HUMAN_OPERATOR']),
  actorId: z.string().min(1),
  payload: z.record(z.unknown()).default({}),
  timestamp: IsoDateTimeSchema,
});
export type CycleEvent = z.infer<typeof CycleEventSchema>;

/**
 * Concurrency Lock Record
 */
export const CycleLockSchema = z.object({
  lockKey: z.string().min(1),
  cycleId: IdSchema,
  ownerInstanceId: z.string().optional(),
  ownerProcessEpoch: z.number().int().optional(),
  lockEpoch: z.number().int().optional(),
  isHeld: z.boolean().optional(),
  acquiredAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
});
export type CycleLock = z.infer<typeof CycleLockSchema>;

/**
 * Input for creating a new marketing cycle
 */
export const CreateMarketingCycleInputSchema = z.object({
  triggerType: CycleTriggerTypeSchema,
  correlationId: z.string().optional(),
  scope: PolicyScopeSchema.default({}),
  idempotencyKey: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
});
export type CreateMarketingCycleInput = z.infer<typeof CreateMarketingCycleInputSchema>;
