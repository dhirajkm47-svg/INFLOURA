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
    uniqueIndex('outbox_idempotency_key_uniq_idx')
      .on(table.idempotencyKey)
      .where(sql`${table.eventType} = 'EXECUTE_MARKETING_ACTION' AND ${table.idempotencyKey} IS NOT NULL`),
  ]
);

export type InstaFlowOutboxEventRow = typeof instaflowOutboxEvents.$inferSelect;
export type InsertInstaFlowOutboxEventRow = typeof instaflowOutboxEvents.$inferInsert;
