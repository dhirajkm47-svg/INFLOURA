import { sqliteTable, text, real, index } from 'drizzle-orm/sqlite-core';
import { trends } from './trends.js';

/**
 * Marketing Opportunities Table
 * Prioritized campaign angles mapped to content pillars
 */
export const marketingOpportunities = sqliteTable(
  'marketing_opportunities',
  {
    id: text('id').primaryKey(),
    trendId: text('trend_id').references(() => trends.id),
    status: text('status').notNull(),
    title: text('title').notNull(),
    angle: text('angle').notNull(),
    targetAudience: text('target_audience').notNull(),
    contentPillar: text('content_pillar').notNull(),
    relevance: real('relevance').notNull(),
    instaFlowAlignment: real('instaflow_alignment').notNull(),
    viralityPotential: real('virality_potential').notNull(),
    executionFeasibility: real('execution_feasibility').notNull(),
    compositeScore: real('composite_score').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('opportunities_status_idx').on(table.status),
    index('opportunities_composite_score_idx').on(table.compositeScore),
    index('opportunities_created_at_idx').on(table.createdAt),
  ]
);

export type MarketingOpportunityRow = typeof marketingOpportunities.$inferSelect;
export type InsertMarketingOpportunityRow = typeof marketingOpportunities.$inferInsert;
