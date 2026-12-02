import { sql } from 'drizzle-orm';
import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * InstaFlow Outbox Events Table
 * Durable queue for asynchronous and offline-resilient communication
 */
export const instaflowOutboxEvents = sqliteTable(
  'instaflow_outbox_events',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull(),
    idempotencyKey: text('idempotency_key'),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull(),
    claimToken: text('claim_token'),
    claimEpoch: integer('claim_epoch').notNull().default(0),
    ownerInstanceId: text('owner_instance_id').notNull().default(''),
    leaseExpiresAt: text('lease_expires_at'),
    quarantinedAt: text('quarantined_at'),
    quarantineReason: text('quarantine_reason'),
    retryCount: integer('retry_count').notNull().default(0),
    maxRetries: integer('max_retries').notNull().default(5),
    lastAttemptAt: text('last_attempt_at'),
    nextAttemptAt: text('next_attempt_at'),
    errorLog: text('error_log'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('outbox_status_next_attempt_idx').on(table.status, table.nextAttemptAt),
    index('outbox_created_at_idx').on(table.createdAt),
    index('outbox_claim_fence_idx').on(table.id, table.claimToken, table.claimEpoch),
    index('outbox_lease_exp_idx').on(table.leaseExpiresAt),
    index('outbox_quarantine_idx').on(table.quarantinedAt),
    uniqueIndex('outbox_idempotency_key_uniq_idx')
      .on(table.idempotencyKey)
      .where(sql`${table.eventType} = 'EXECUTE_MARKETING_ACTION' AND ${table.idempotencyKey} IS NOT NULL`),
  ]
);

export type InstaFlowOutboxEventRow = typeof instaflowOutboxEvents.$inferSelect;
export type InsertInstaFlowOutboxEventRow = typeof instaflowOutboxEvents.$inferInsert;

/**
 * Step 70 Unit 5: Durable Diagnostic Orphaned Receipts Table
 * Append-only diagnostic recording of late-arriving receipts when successor claim has superseded
 */
export const outboxOrphanedReceipts = sqliteTable(
  'outbox_orphaned_receipts',
  {
    id: text('id').primaryKey(),
    outboxEventId: text('outbox_event_id')
      .notNull()
      .references(() => instaflowOutboxEvents.id, { onDelete: 'restrict' }),
    claimToken: text('claim_token').notNull(),
    claimEpoch: integer('claim_epoch').notNull(),
    workerId: text('worker_id').notNull(),
    processInstanceId: text('process_instance_id').notNull(),
    externalReferenceId: text('external_reference_id').notNull(),
    correlationId: text('correlation_id').notNull(),
    receiptPayload: text('receipt_payload').notNull(),
    detectedAt: text('detected_at').notNull(),
  },
  (table) => [
    index('outbox_orphaned_event_idx').on(table.outboxEventId),
  ]
);

export type OutboxOrphanedReceiptRow = typeof outboxOrphanedReceipts.$inferSelect;
export type InsertOutboxOrphanedReceiptRow = typeof outboxOrphanedReceipts.$inferInsert;

/**
 * Step 70 Unit 5: Durable Quarantine Reconciliations Table
 * Append-only audit record of operator or automated resolutions for quarantined events
 */
export const outboxQuarantineReconciliations = sqliteTable(
  'outbox_quarantine_reconciliations',
  {
    id: text('id').primaryKey(),
    outboxEventId: text('outbox_event_id')
      .notNull()
      .references(() => instaflowOutboxEvents.id, { onDelete: 'restrict' }),
    resolutionType: text('resolution_type').notNull(),
    operatorId: text('operator_id').notNull(),
    verificationMethod: text('verification_method').notNull(),
    verificationReference: text('verification_reference').notNull(),
    verificationEvidence: text('verification_evidence').notNull(),
    verificationHash: text('verification_hash').notNull(),
    originalDispatchCorrelationId: text('original_dispatch_correlation_id').notNull(),
    originalIdempotencyKey: text('original_idempotency_key').notNull(),
    notes: text('notes').notNull(),
    reconciledAt: text('reconciled_at').notNull(),
  },
  (table) => [
    index('outbox_reconciliation_event_idx').on(table.outboxEventId),
  ]
);

export type OutboxQuarantineReconciliationRow = typeof outboxQuarantineReconciliations.$inferSelect;
export type InsertOutboxQuarantineReconciliationRow = typeof outboxQuarantineReconciliations.$inferInsert;
