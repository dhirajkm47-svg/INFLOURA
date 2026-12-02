import { z } from 'zod';

/**
 * Constants governing query validation and bounded pagination.
 */
export const MAX_QUERY_LENGTH = 500; // UTF-16 code units
export const MAX_QUERY_TOKENS = 20;
export const MAX_SANITIZED_QUERY_LENGTH = 1000;
export const MAX_SEARCH_LIMIT = 100;
export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_OFFSET = 10_000;

/**
 * Knowledge Vault Document Schema representing crawled/retrieved marketing knowledge.
 */
export const KnowledgeVaultDocumentSchema = z.object({
  id: z.string().trim().min(1, 'Document id cannot be empty'),
  url: z.string().url('Invalid document URL'),
  canonicalUrl: z.string().trim().min(1, 'Canonical URL cannot be empty'),
  domain: z.string().trim().min(1, 'Domain cannot be empty'),
  title: z.string().trim().min(1, 'Title cannot be empty'),
  author: z.string().trim().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  retrievedAt: z.string().datetime(),
  contentHash: z.string().trim().min(1, 'Content hash cannot be empty'),
  bodyText: z.string().min(1, 'Body text cannot be empty'),
  summary: z.string().trim().nullable().optional(),
  tags: z.array(z.string().trim()).default([]),
  metadata: z.record(z.unknown()).default({}),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type KnowledgeVaultDocument = z.infer<typeof KnowledgeVaultDocumentSchema>;

export const InsertKnowledgeVaultDocumentSchema = KnowledgeVaultDocumentSchema.omit({
  createdAt: true,
  updatedAt: true,
}).extend({
  id: z.string().trim().optional(),
  retrievedAt: z.string().datetime().optional(),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
});

export type InsertKnowledgeVaultDocument = z.infer<typeof InsertKnowledgeVaultDocumentSchema>;

/**
 * Knowledge Vault Chunk Schema for passage retrieval.
 */
export const KnowledgeVaultChunkSchema = z.object({
  id: z.string().trim().min(1, 'Chunk id cannot be empty'),
  documentId: z.string().trim().min(1, 'Parent document ID cannot be empty'),
  chunkIndex: z.number().int().nonnegative(),
  charOffsetStart: z.number().int().nonnegative(),
  charOffsetEnd: z.number().int().nonnegative(),
  chunkHash: z.string().trim().min(1, 'Chunk hash cannot be empty'),
  chunkText: z.string().min(1, 'Chunk text cannot be empty'),
  createdAt: z.string().datetime(),
});

export type KnowledgeVaultChunk = z.infer<typeof KnowledgeVaultChunkSchema>;

export const InsertKnowledgeVaultChunkSchema = KnowledgeVaultChunkSchema.omit({
  createdAt: true,
}).extend({
  id: z.string().trim().optional(),
  createdAt: z.string().datetime().optional(),
});

export type InsertKnowledgeVaultChunk = z.infer<typeof InsertKnowledgeVaultChunkSchema>;

/**
 * Search options schema with strict pagination safety bounds.
 */
export const KnowledgeVaultSearchOptionsSchema = z.object({
  limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional().default(DEFAULT_SEARCH_LIMIT),
  offset: z.number().int().min(0).max(MAX_SEARCH_OFFSET).optional().default(0),
  domain: z.string().trim().optional(),
  tags: z.array(z.string().trim()).optional(),
});

export type KnowledgeVaultSearchOptions = z.input<typeof KnowledgeVaultSearchOptionsSchema>;
