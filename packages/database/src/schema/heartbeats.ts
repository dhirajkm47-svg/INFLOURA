import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import type { WorkerType, WorkerStatus } from '@infloura/schemas';

/**
 * Worker Heartbeats Table
 * Durable multi-process worker liveness ledger. Allows Fastify API and Operator Console
 * to inspect real background worker processes without inspecting process memory.
 */
export const workerHeartbeats = sqliteTable(
  'worker_heartbeats',
  {
    workerId: text('worker_id').primaryKey(),
    workerType: text('worker_type').$type<WorkerType>().notNull(),
    hostname: text('hostname').notNull(),
    pid: integer('pid').notNull(),
    status: text('status').$type<WorkerStatus>().notNull().default('ONLINE'),
    startedAt: text('started_at').notNull(),
    lastHeartbeatAt: text('last_heartbeat_at').notNull(),
    activeCycleIds: text('active_cycle_ids', { mode: 'json' }).$type<string[]>().notNull(),
    activeJobsCount: integer('active_jobs_count').notNull().default(0),
    concurrencyLimit: integer('concurrency_limit').notNull().default(2),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    index('worker_heartbeats_type_status_idx').on(table.workerType, table.status),
    index('worker_heartbeats_last_heartbeat_idx').on(table.lastHeartbeatAt),
  ]
);

export type WorkerHeartbeatRow = typeof workerHeartbeats.$inferSelect;
export type InsertWorkerHeartbeatRow = typeof workerHeartbeats.$inferInsert;
