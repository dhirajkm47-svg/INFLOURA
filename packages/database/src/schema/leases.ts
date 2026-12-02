import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

/**
 * Worker Process Leases Table
 * Provides single-process execution mutex across concurrent background daemon instances.
 */
export const workerProcessLeases = sqliteTable(
  'worker_process_leases',
  {
    role: text('role').primaryKey(),
    ownerInstanceId: text('owner_instance_id').notNull(),
    processId: integer('process_id').notNull(),
    hostname: text('hostname').notNull(),
    leaseEpoch: integer('lease_epoch').notNull().default(1),
    leaseExpiresAt: text('lease_expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('worker_process_leases_role_exp_idx').on(table.role, table.leaseExpiresAt),
  ]
);

export type WorkerProcessLeaseRow = typeof workerProcessLeases.$inferSelect;
export type InsertWorkerProcessLeaseRow = typeof workerProcessLeases.$inferInsert;
