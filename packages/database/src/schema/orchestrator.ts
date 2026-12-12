import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import type {
  CycleTriggerType,
  CycleState,
  CycleStageType,
  StageStatus,
  CycleEventType,
  PolicyScope,
} from '@infloura/schemas';

/**
 * Marketing Cycles Table
 */
export const marketingCycles = sqliteTable(
  'marketing_cycles',
  {
    id: text('id').primaryKey(),
    triggerType: text('trigger_type').$type<CycleTriggerType>().notNull(),
    correlationId: text('correlation_id').notNull(),
    scope: text('scope', { mode: 'json' }).$type<PolicyScope>().notNull(),
    state: text('state').$type<CycleState>().notNull().default('CREATED'),
    currentStage: text('current_stage').$type<CycleStageType>().notNull().default('RESEARCH'),
    activePolicyVersionId: text('active_policy_version_id'),
    idempotencyKey: text('idempotency_key').notNull().unique(),

    // Artifact Lineage
    researchSignalIds: text('research_signal_ids', { mode: 'json' }).$type<string[]>().notNull(),
    trendSignalIds: text('trend_signal_ids', { mode: 'json' }).$type<string[]>().notNull(),
    opportunityIds: text('opportunity_ids', { mode: 'json' }).$type<string[]>().notNull(),
    strategyPlanId: text('strategy_plan_id'),
    generatedContentDraftIds: text('generated_content_draft_ids', { mode: 'json' }).$type<string[]>().notNull(),
    approvalRequestIds: text('approval_request_ids', { mode: 'json' }).$type<string[]>().notNull(),
    outboxMessageIds: text('outbox_message_ids', { mode: 'json' }).$type<string[]>().notNull(),
    observationIds: text('observation_ids', { mode: 'json' }).$type<string[]>().notNull(),
    evaluationIds: text('evaluation_ids', { mode: 'json' }).$type<string[]>().notNull(),
    learningIds: text('learning_ids', { mode: 'json' }).$type<string[]>().notNull(),
    proposalIds: text('proposal_ids', { mode: 'json' }).$type<string[]>().notNull(),

    // Operational Timestamps
    createdAt: text('created_at').notNull(),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    pausedAt: text('paused_at'),
    failureReason: text('failure_reason'),
    retryCount: integer('retry_count').notNull().default(0),
    streamEpoch: integer('stream_epoch').notNull().default(1),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    index('marketing_cycles_state_idx').on(table.state),
    index('marketing_cycles_current_stage_idx').on(table.currentStage),
    index('marketing_cycles_correlation_id_idx').on(table.correlationId),
    index('marketing_cycles_created_at_idx').on(table.createdAt),
  ]
);

/**
 * Cycle Stages Table (Durable Checkpoints)
 */
export const cycleStages = sqliteTable(
  'cycle_stages',
  {
    id: text('id').primaryKey(),
    cycleId: text('cycle_id').notNull(),
    stageType: text('stage_type').$type<CycleStageType>().notNull(),
    sequenceOrder: integer('sequence_order').notNull(),
    status: text('status').$type<StageStatus>().notNull().default('PENDING'),
    idempotencyKey: text('idempotency_key').notNull(),
    inputReferences: text('input_references', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    outputReferences: text('output_references', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    lastHeartbeatAt: text('last_heartbeat_at'),
    errorName: text('error_name'),
    errorMessage: text('error_message'),
    isRetryable: integer('is_retryable', { mode: 'boolean' }).notNull().default(true),
  },
  (table) => [
    index('cycle_stages_cycle_id_idx').on(table.cycleId),
    index('cycle_stages_stage_type_idx').on(table.stageType),
    index('cycle_stages_status_idx').on(table.status),
    index('cycle_stages_idempotency_key_idx').on(table.idempotencyKey),
  ]
);

/**
 * Cycle Events Table (Tamper-evident audit ledger)
 */
export const cycleEvents = sqliteTable(
  'cycle_events',
  {
    id: text('id').primaryKey(),
    cycleId: text('cycle_id').notNull(),
    stageType: text('stage_type').$type<CycleStageType>(),
    eventType: text('event_type').$type<CycleEventType>().notNull(),
    correlationId: text('correlation_id').notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    timestamp: text('timestamp').notNull(),
  },
  (table) => [
    index('cycle_events_cycle_id_idx').on(table.cycleId),
    index('cycle_events_event_type_idx').on(table.eventType),
    index('cycle_events_correlation_id_idx').on(table.correlationId),
    index('cycle_events_timestamp_idx').on(table.timestamp),
  ]
);

/**
 * Marketing Cycle Concurrency Locks Table
 */
export const marketingCycleLocks = sqliteTable(
  'marketing_cycle_locks',
  {
    lockKey: text('lock_key').primaryKey(),
    cycleId: text('cycle_id').notNull(),
    ownerInstanceId: text('owner_instance_id').notNull().default(''),
    ownerProcessEpoch: integer('owner_process_epoch').notNull().default(1),
    lockEpoch: integer('lock_epoch').notNull().default(1),
    isHeld: integer('is_held').notNull().default(0),
    acquiredAt: text('acquired_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [
    index('marketing_cycle_locks_cycle_id_idx').on(table.cycleId),
    index('marketing_cycle_locks_expires_at_idx').on(table.expiresAt),
    index('marketing_cycle_locks_held_exp_idx').on(table.isHeld, table.expiresAt),
  ]
);
