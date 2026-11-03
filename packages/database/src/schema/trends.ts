import { sqliteTable, text, real, index } from 'drizzle-orm/sqlite-core';
import { rawSignals } from './signals.js';

/**
 * Trends Table
 * Normalized and scored marketing trends
 */
export const trends = sqliteTable(
  'trends',
  {
    id: text('id').primaryKey(),
    signalId: text('signal_id')
      .notNull()
      .references(() => rawSignals.id),
    status: text('status').notNull(),
    topic: text('topic').notNull(),
    summary: text('summary').notNull(),
    keywords: text('keywords', { mode: 'json' }).$type<string[]>().notNull(),
    keywordVelocity: real('keyword_velocity').notNull(),
    audienceRelevance: real('audience_relevance').notNull(),
    freshnessDecay: real('freshness_decay').notNull(),
    compositeScore: real('composite_score').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('trends_status_idx').on(table.status),
    index('trends_composite_score_idx').on(table.compositeScore),
    index('trends_created_at_idx').on(table.createdAt),
  ]
);

export type TrendRow = typeof trends.$inferSelect;
export type InsertTrendRow = typeof trends.$inferInsert;
