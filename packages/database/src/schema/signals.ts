import { sqliteTable, text, index } from 'drizzle-orm/sqlite-core';

/**
 * Raw Signals Table
 * Ingested external signals before analysis
 */
export const rawSignals = sqliteTable(
  'raw_signals',
  {
    id: text('id').primaryKey(),
    sourceType: text('source_type').notNull(),
    sourceUrl: text('source_url'),
    title: text('title').notNull(),
    content: text('content').notNull(),
    capturedAt: text('captured_at').notNull(),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
  },
  (table) => [
    index('raw_signals_captured_at_idx').on(table.capturedAt),
    index('raw_signals_source_type_idx').on(table.sourceType),
  ]
);

export type RawSignalRow = typeof rawSignals.$inferSelect;
export type InsertRawSignalRow = typeof rawSignals.$inferInsert;
