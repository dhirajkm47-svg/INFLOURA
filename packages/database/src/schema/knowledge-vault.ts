import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Knowledge Vault Canonical Documents Table
 * Stores original crawled/curated marketing intelligence documents.
 */
export const knowledgeVaultDocuments = sqliteTable(
  'knowledge_vault_documents',
  {
    id: text('id').primaryKey(), // UUIDv4
    url: text('url').notNull(),
    canonicalUrl: text('canonical_url').notNull(),
    domain: text('domain').notNull(),
    title: text('title').notNull(),
    author: text('author'),
    publishedAt: text('published_at'),
    retrievedAt: text('retrieved_at').notNull(),
    contentHash: text('content_hash').notNull(),
    bodyText: text('body_text').notNull(),
    summary: text('summary'),
    tags: text('tags'), // JSON array string
    metadata: text('metadata'), // JSON object string
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('knowledge_vault_doc_canonical_url_uniq_idx').on(table.canonicalUrl),
    index('knowledge_vault_doc_content_hash_idx').on(table.contentHash),
    index('knowledge_vault_doc_domain_idx').on(table.domain),
    index('knowledge_vault_doc_retrieved_idx').on(table.retrievedAt),
  ]
);

export type KnowledgeVaultDocumentRow = typeof knowledgeVaultDocuments.$inferSelect;
export type InsertKnowledgeVaultDocumentRow = typeof knowledgeVaultDocuments.$inferInsert;

/**
 * Knowledge Vault Canonical Document Chunks Table
 * Stores passage-level chunks for granular semantic search and citation.
 */
export const knowledgeVaultChunks = sqliteTable(
  'knowledge_vault_chunks',
  {
    id: text('id').primaryKey(), // UUIDv4
    documentId: text('document_id')
      .notNull()
      .references(() => knowledgeVaultDocuments.id, { onDelete: 'cascade' }),
    chunkIndex: integer('chunk_index').notNull(),
    charOffsetStart: integer('char_offset_start').notNull(),
    charOffsetEnd: integer('char_offset_end').notNull(),
    chunkHash: text('chunk_hash').notNull(),
    chunkText: text('chunk_text').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('knowledge_vault_chunks_doc_chunk_uniq_idx').on(table.documentId, table.chunkIndex),
    index('knowledge_vault_chunks_doc_idx').on(table.documentId),
    index('knowledge_vault_chunks_hash_idx').on(table.chunkHash),
  ]
);

export type KnowledgeVaultChunkRow = typeof knowledgeVaultChunks.$inferSelect;
export type InsertKnowledgeVaultChunkRow = typeof knowledgeVaultChunks.$inferInsert;
