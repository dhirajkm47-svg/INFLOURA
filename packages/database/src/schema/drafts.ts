import { sqliteTable, text, index } from 'drizzle-orm/sqlite-core';
import type { RenderedMediaAsset } from '@infloura/schemas';
import { marketingOpportunities } from './opportunities.js';

/**
 * Content Drafts Table
 * Generated marketing copy and assets linked to opportunities
 */
export const contentDrafts = sqliteTable(
  'content_drafts',
  {
    id: text('id').primaryKey(),
    opportunityId: text('opportunity_id').references(() => marketingOpportunities.id),
    platform: text('platform').notNull(),
    format: text('format').notNull(),
    status: text('status').notNull(),
    hook: text('hook', { mode: 'json' })
      .$type<{ hookText: string; hookPattern?: string | undefined; targetEmotion?: string | undefined }>()
      .notNull(),
    body: text('body').notNull(),
    callToAction: text('call_to_action'),
    hashtags: text('hashtags', { mode: 'json' }).$type<string[]>().notNull(),
    visualSuggestions: text('visual_suggestions', { mode: 'json' }).$type<string[]>().notNull(),
    mediaAsset: text('media_asset', { mode: 'json' }).$type<RenderedMediaAsset>(),
    mediaFilename: text('media_filename'),
    payloadHash: text('payload_hash').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('content_drafts_status_idx').on(table.status),
    index('content_drafts_platform_idx').on(table.platform),
    index('content_drafts_created_at_idx').on(table.createdAt),
    index('content_drafts_media_filename_idx').on(table.mediaFilename),
  ]
);

export type ContentDraftRow = typeof contentDrafts.$inferSelect;
export type InsertContentDraftRow = typeof contentDrafts.$inferInsert;
