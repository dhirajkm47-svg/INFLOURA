import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import type { PolicyScope, CycleTriggerType } from '@infloura/schemas';

/**
 * Marketing Schedules Table
 * Persists recurring cycle configurations, interval/cron rules, and execution tracking
 */
export const marketingSchedules = sqliteTable(
  'marketing_schedules',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    intervalMs: integer('interval_ms'),
    cronExpression: text('cron_expression'),
    scope: text('scope', { mode: 'json' }).$type<PolicyScope>().notNull(),
    triggerType: text('trigger_type').$type<CycleTriggerType>().notNull().default('SCHEDULED_CRON'),
    maxStageAttempts: integer('max_stage_attempts').notNull().default(3),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    lastRunAt: text('last_run_at'),
    nextRunAt: text('next_run_at'),
    lastCycleId: text('last_cycle_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('marketing_schedules_enabled_next_idx').on(table.enabled, table.nextRunAt),
    index('marketing_schedules_created_at_idx').on(table.createdAt),
  ]
);

export type MarketingScheduleRow = typeof marketingSchedules.$inferSelect;
export type InsertMarketingScheduleRow = typeof marketingSchedules.$inferInsert;
