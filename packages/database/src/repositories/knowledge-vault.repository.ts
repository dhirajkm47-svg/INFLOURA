import type Database from 'better-sqlite3';
import type {
  KnowledgeVaultDocument,
  KnowledgeVaultChunk,
  KnowledgeVaultSearchOptions,
} from '@infloura/schemas';
import {
  MAX_QUERY_LENGTH,
  MAX_QUERY_TOKENS,
  MAX_SEARCH_LIMIT,
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_OFFSET,
  MAX_SANITIZED_QUERY_LENGTH,
} from '@infloura/schemas';
import type {
  IKnowledgeVaultRepository,
  KnowledgeVaultDocumentSearchResult,
  KnowledgeVaultChunkSearchResult,
  SearchExecutionMetadata,
  SnippetSegment,
  KnowledgeVaultIntegrityStatus,
  KnowledgeVaultRepairResult,
  FtsStorageOverheadMetrics,
} from '../interfaces/knowledge-vault.interface.js';
import {
  getCachedFts5Capability,
  checkKnowledgeVaultIntegrity,
  repairKnowledgeVault,
} from './knowledge-vault-trigger-validator.js';

export class QueryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QueryValidationError';
  }
}

export class InvalidPaginationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPaginationError';
  }
}

export interface ValidatedSearchInput {
  rawQuery: string;
  sanitizedQuery: string;
  isEmpty: boolean;
  limit: number;
  offset: number;
}

/**
 * Sanitizes user query terms into safe FTS5 MATCH expressions.
 * Quotes individual terms to prevent FTS5 operator injection.
 */
export function sanitizeFtsQuery(raw: string): {
  isValid: boolean;
  sanitizedQuery: string;
  tokenCount: number;
  errorCode?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { isValid: true, sanitizedQuery: '', tokenCount: 0 };
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const sanitizedTokens: string[] = [];

  for (const token of tokens) {
    const clean = token.replace(/[\u0000-\u001F"*\^]/g, '').trim();
    if (clean) {
      sanitizedTokens.push(`"${clean}"`);
    }
  }

  if (sanitizedTokens.length === 0) {
    return {
      isValid: false,
      sanitizedQuery: '',
      tokenCount: 0,
      errorCode: 'EMPTY_AFTER_SANITIZATION',
    };
  }

  return {
    isValid: true,
    sanitizedQuery: sanitizedTokens.join(' '),
    tokenCount: sanitizedTokens.length,
  };
}

export function validatePaginationOptions(options?: {
  limit?: unknown;
  offset?: unknown;
}): { limit: number; offset: number } {
  let limit = DEFAULT_SEARCH_LIMIT;
  let offset = 0;

  if (options?.limit !== undefined) {
    if (
      typeof options.limit !== 'number' ||
      !Number.isSafeInteger(options.limit) ||
      options.limit < 1
    ) {
      throw new InvalidPaginationError(
        'limit must be a positive safe integer between 1 and 100'
      );
    }
    if (options.limit > MAX_SEARCH_LIMIT) {
      throw new InvalidPaginationError(
        `limit exceeds maximum allowed limit of ${MAX_SEARCH_LIMIT}`
      );
    }
    limit = options.limit;
  }

  if (options?.offset !== undefined) {
    if (
      typeof options.offset !== 'number' ||
      !Number.isSafeInteger(options.offset) ||
      options.offset < 0
    ) {
      throw new InvalidPaginationError('offset must be a non-negative safe integer');
    }
    if (options.offset > MAX_SEARCH_OFFSET) {
      throw new InvalidPaginationError(
        `offset exceeds maximum allowed offset of ${MAX_SEARCH_OFFSET}`
      );
    }
    offset = options.offset;
  }

  return { limit, offset };
}

export function validateSearchInput(
  rawQueryInput: unknown,
  paginationInput?: { limit?: unknown; offset?: unknown }
): ValidatedSearchInput {
  if (typeof rawQueryInput !== 'string') {
    throw new QueryValidationError('Search query must be a string');
  }

  const rawQuery = rawQueryInput;
  if (rawQuery.length > MAX_QUERY_LENGTH) {
    throw new QueryValidationError(
      `Search query exceeds maximum length of ${MAX_QUERY_LENGTH} UTF-16 code units`
    );
  }

  const { limit, offset } = validatePaginationOptions(paginationInput);
  const trimmed = rawQuery.trim();

  if (trimmed.length === 0) {
    return {
      rawQuery,
      sanitizedQuery: '',
      isEmpty: true,
      limit,
      offset,
    };
  }

  const sanitizationResult = sanitizeFtsQuery(trimmed);
  if (!sanitizationResult.isValid) {
    throw new QueryValidationError(
      `Invalid search query syntax: ${sanitizationResult.errorCode}`
    );
  }

  if (sanitizationResult.tokenCount > MAX_QUERY_TOKENS) {
    throw new QueryValidationError(
      `Search query exceeds maximum allowed tokens (${MAX_QUERY_TOKENS})`
    );
  }

  if (sanitizationResult.sanitizedQuery.length > MAX_SANITIZED_QUERY_LENGTH) {
    throw new QueryValidationError(
      `Sanitized query exceeds maximum length of ${MAX_SANITIZED_QUERY_LENGTH} UTF-16 code units`
    );
  }

  return {
    rawQuery,
    sanitizedQuery: sanitizationResult.sanitizedQuery,
    isEmpty: false,
    limit,
    offset,
  };
}

/**
 * Parses snippet segments delimited by U+0002 and U+0003.
 * Drops stray closing delimiters and splits nested delimiters cleanly.
 */
export function parseSnippetSegmentsRobust(rawSnippet: string): SnippetSegment[] {
  if (!rawSnippet || typeof rawSnippet !== 'string') return [];

  const segments: SnippetSegment[] = [];
  let i = 0;
  const len = rawSnippet.length;
  let currentText = '';
  let inHighlight = false;

  while (i < len) {
    const char = rawSnippet[i];
    if (!char) break;

    if (char === '\u0002') {
      if (inHighlight) {
        if (currentText.length > 0) {
          segments.push({ text: currentText, isHighlighted: true });
          currentText = '';
        }
      } else {
        if (currentText.length > 0) {
          segments.push({ text: currentText, isHighlighted: false });
          currentText = '';
        }
        inHighlight = true;
      }
      i++;
      continue;
    }

    if (char === '\u0003') {
      if (inHighlight) {
        if (currentText.length > 0) {
          segments.push({ text: currentText, isHighlighted: true });
          currentText = '';
        }
        inHighlight = false;
      }
      i++;
      continue;
    }

    // Filter out forbidden ASCII control characters (U+0000..U+0008, U+000B, U+000C, U+000E..U+001F)
    const code = char.charCodeAt(0);
    if ((code >= 0 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31)) {
      i++;
      continue;
    }

    currentText += char;
    i++;
  }

  if (currentText.length > 0) {
    segments.push({ text: currentText, isHighlighted: inHighlight });
  }

  return segments;
}

/**
 * Safely parses stored tags JSON without logging raw tags to prevent log injection or PII leakage.
 */
export function safeParseStoredTags(
  rawTags: string | null | undefined,
  documentId?: string
): string[] {
  if (!rawTags || typeof rawTags !== 'string') return [];
  try {
    const parsed = JSON.parse(rawTags);
    if (Array.isArray(parsed)) {
      return parsed.filter((t): t is string => typeof t === 'string');
    }
    console.warn(
      `[KnowledgeVault] Tags for doc '${documentId || 'unknown'}' is not an array (type: ${typeof parsed}). Sanitized to empty array.`
    );
    return [];
  } catch (err: any) {
    console.warn(
      `[KnowledgeVault] Malformed JSON in tags for doc '${documentId || 'unknown'}' (length: ${rawTags.length} chars, error: ${err.message}). Sanitized to empty array.`
    );
    return [];
  }
}

export function escapeLikePattern(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

export const KNOWLEDGE_VAULT_SHADOW_TABLES = [
  'knowledge_vault_documents_fts_data',
  'knowledge_vault_documents_fts_idx',
  'knowledge_vault_documents_fts_docsize',
  'knowledge_vault_documents_fts_config',
  'knowledge_vault_chunks_fts_data',
  'knowledge_vault_chunks_fts_idx',
  'knowledge_vault_chunks_fts_docsize',
  'knowledge_vault_chunks_fts_config',
] as const;

export function measureFtsStorageOverhead(sqlite: Database.Database): FtsStorageOverheadMetrics {
  let isDbstatAvailable = true;
  try {
    sqlite.prepare('SELECT 1 FROM dbstat LIMIT 1;').get();
  } catch {
    isDbstatAvailable = false;
  }

  const docText = sqlite
    .prepare(
      `
    SELECT sum(
      octet_length(title) + 
      octet_length(body_text) + 
      coalesce(octet_length(summary), 0) + 
      coalesce(octet_length(tags), 0)
    ) as bytes
    FROM knowledge_vault_documents;
  `
    )
    .get() as { bytes: number | null };

  const chunkText = sqlite
    .prepare(
      `
    SELECT sum(octet_length(chunk_text)) as bytes
    FROM knowledge_vault_chunks;
  `
    )
    .get() as { bytes: number | null };

  const canonicalPayloadBytes = (docText.bytes || 0) + (chunkText.bytes || 0);

  if (!isDbstatAvailable) {
    return {
      isDbstatAvailable: false,
      canonicalPayloadBytes,
      ftsAllocatedBytes: 0,
      ftsPayloadBytes: 0,
      ftsUnusedBytes: 0,
      overheadRatio: 0,
      shadowTableBreakdown: {},
    };
  }

  const placeholders = KNOWLEDGE_VAULT_SHADOW_TABLES.map(() => '?').join(', ');
  const shadowRows = sqlite
    .prepare(
      `
    SELECT 
      name, 
      sum(pgsize) as allocated_bytes,
      sum(payload) as payload_bytes,
      sum(unused) as unused_bytes
    FROM dbstat 
    WHERE name IN (${placeholders})
    GROUP BY name;
  `
    )
    .all(...KNOWLEDGE_VAULT_SHADOW_TABLES) as {
    name: string;
    allocated_bytes: number;
    payload_bytes: number;
    unused_bytes: number;
  }[];

  let ftsAllocatedBytes = 0;
  let ftsPayloadBytes = 0;
  let ftsUnusedBytes = 0;
  const shadowTableBreakdown: Record<
    string,
    { allocatedBytes: number; payloadBytes: number; unusedBytes: number }
  > = {};

  for (const row of shadowRows) {
    ftsAllocatedBytes += row.allocated_bytes;
    ftsPayloadBytes += row.payload_bytes;
    ftsUnusedBytes += row.unused_bytes;
    shadowTableBreakdown[row.name] = {
      allocatedBytes: row.allocated_bytes,
      payloadBytes: row.payload_bytes,
      unusedBytes: row.unused_bytes,
    };
  }

  const overheadRatio =
    canonicalPayloadBytes > 0 ? ftsAllocatedBytes / canonicalPayloadBytes : 0;

  return {
    isDbstatAvailable: true,
    canonicalPayloadBytes,
    ftsAllocatedBytes,
    ftsPayloadBytes,
    ftsUnusedBytes,
    overheadRatio,
    shadowTableBreakdown,
  };
}

/**
 * Concrete SQLite Knowledge Vault Repository implementation.
 */
export class SqliteKnowledgeVaultRepository implements IKnowledgeVaultRepository {
  constructor(private readonly sqlite: Database.Database) {}

  async insertDocument(doc: KnowledgeVaultDocument): Promise<KnowledgeVaultDocument> {
    const now = new Date().toISOString();
    const docToInsert = {
      ...doc,
      createdAt: doc.createdAt || now,
      updatedAt: doc.updatedAt || now,
    };

    const stmt = this.sqlite.prepare(`
      INSERT INTO knowledge_vault_documents (
        id, url, canonical_url, domain, title, author, published_at,
        retrieved_at, content_hash, body_text, summary, tags, metadata,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      docToInsert.id,
      docToInsert.url,
      docToInsert.canonicalUrl,
      docToInsert.domain,
      docToInsert.title,
      docToInsert.author ?? null,
      docToInsert.publishedAt ?? null,
      docToInsert.retrievedAt,
      docToInsert.contentHash,
      docToInsert.bodyText,
      docToInsert.summary ?? null,
      JSON.stringify(docToInsert.tags || []),
      JSON.stringify(docToInsert.metadata || {}),
      docToInsert.createdAt,
      docToInsert.updatedAt
    );

    return docToInsert;
  }

  async getDocumentById(id: string): Promise<KnowledgeVaultDocument | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM knowledge_vault_documents WHERE id = ?')
      .get(id) as any;

    if (!row) return null;

    let metadata: Record<string, unknown> = {};
    if (row.metadata) {
      try {
        metadata = JSON.parse(row.metadata);
      } catch {
        metadata = {};
      }
    }

    return {
      id: row.id,
      url: row.url,
      canonicalUrl: row.canonical_url,
      domain: row.domain,
      title: row.title,
      author: row.author ?? null,
      publishedAt: row.published_at ?? null,
      retrievedAt: row.retrieved_at,
      contentHash: row.content_hash,
      bodyText: row.body_text,
      summary: row.summary ?? null,
      tags: safeParseStoredTags(row.tags, row.id),
      metadata,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async getDocumentByCanonicalUrl(canonicalUrl: string): Promise<KnowledgeVaultDocument | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM knowledge_vault_documents WHERE canonical_url = ?')
      .get(canonicalUrl) as any;

    if (!row) return null;

    let metadata: Record<string, unknown> = {};
    if (row.metadata) {
      try {
        metadata = JSON.parse(row.metadata);
      } catch {
        metadata = {};
      }
    }

    return {
      id: row.id,
      url: row.url,
      canonicalUrl: row.canonical_url,
      domain: row.domain,
      title: row.title,
      author: row.author ?? null,
      publishedAt: row.published_at ?? null,
      retrievedAt: row.retrieved_at,
      contentHash: row.content_hash,
      bodyText: row.body_text,
      summary: row.summary ?? null,
      tags: safeParseStoredTags(row.tags, row.id),
      metadata,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async updateDocument(
    id: string,
    updates: Partial<KnowledgeVaultDocument>
  ): Promise<KnowledgeVaultDocument> {
    const existing = await this.getDocumentById(id);
    if (!existing) {
      throw new Error(`KnowledgeVault document not found for update: "${id}"`);
    }

    const updated: KnowledgeVaultDocument = {
      ...existing,
      ...updates,
      updatedAt: updates.updatedAt || new Date().toISOString(),
    };

    const stmt = this.sqlite.prepare(`
      UPDATE knowledge_vault_documents SET
        url = ?, canonical_url = ?, domain = ?, title = ?, author = ?,
        published_at = ?, retrieved_at = ?, content_hash = ?, body_text = ?,
        summary = ?, tags = ?, metadata = ?, updated_at = ?
      WHERE id = ?
    `);

    stmt.run(
      updated.url,
      updated.canonicalUrl,
      updated.domain,
      updated.title,
      updated.author ?? null,
      updated.publishedAt ?? null,
      updated.retrievedAt,
      updated.contentHash,
      updated.bodyText,
      updated.summary ?? null,
      JSON.stringify(updated.tags || []),
      JSON.stringify(updated.metadata || {}),
      updated.updatedAt,
      id
    );

    return updated;
  }

  async deleteDocument(id: string): Promise<boolean> {
    const result = this.sqlite
      .prepare('DELETE FROM knowledge_vault_documents WHERE id = ?')
      .run(id);
    return result.changes > 0;
  }

  async insertChunks(chunks: KnowledgeVaultChunk[]): Promise<KnowledgeVaultChunk[]> {
    if (chunks.length === 0) return [];
    const now = new Date().toISOString();

    const insertStmt = this.sqlite.prepare(`
      INSERT INTO knowledge_vault_chunks (
        id, document_id, chunk_index, char_offset_start, char_offset_end,
        chunk_hash, chunk_text, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const inserted: KnowledgeVaultChunk[] = [];
    const tx = this.sqlite.transaction(() => {
      for (const chunk of chunks) {
        const item: KnowledgeVaultChunk = {
          ...chunk,
          createdAt: chunk.createdAt || now,
        };
        insertStmt.run(
          item.id,
          item.documentId,
          item.chunkIndex,
          item.charOffsetStart,
          item.charOffsetEnd,
          item.chunkHash,
          item.chunkText,
          item.createdAt
        );
        inserted.push(item);
      }
    });

    tx();
    return inserted;
  }

  async getChunksByDocumentId(documentId: string): Promise<KnowledgeVaultChunk[]> {
    const rows = this.sqlite
      .prepare(
        'SELECT * FROM knowledge_vault_chunks WHERE document_id = ? ORDER BY chunk_index ASC'
      )
      .all(documentId) as any[];

    return rows.map((r) => ({
      id: r.id,
      documentId: r.document_id,
      chunkIndex: r.chunk_index,
      charOffsetStart: r.char_offset_start,
      charOffsetEnd: r.char_offset_end,
      chunkHash: r.chunk_hash,
      chunkText: r.chunk_text,
      createdAt: r.created_at,
    }));
  }

  async deleteChunksByDocumentId(documentId: string): Promise<number> {
    const result = this.sqlite
      .prepare('DELETE FROM knowledge_vault_chunks WHERE document_id = ?')
      .run(documentId);
    return result.changes;
  }

  async searchDocuments(
    query: string,
    options?: KnowledgeVaultSearchOptions
  ): Promise<{ results: KnowledgeVaultDocumentSearchResult[]; metadata: SearchExecutionMetadata }> {
    const { rawQuery, sanitizedQuery, isEmpty, limit, offset } = validateSearchInput(
      query,
      options
    );
    const start = performance.now();

    if (isEmpty) {
      return {
        results: [],
        metadata: {
          isDegradedSearch: false,
          rankingEngine: 'FTS5_BM25',
          queryExecutionMs: 0,
          returnedHits: 0,
          hasMore: false,
        },
      };
    }

    const fts5Available = getCachedFts5Capability(this.sqlite);
    const fetchLimit = limit + 1;

    if (fts5Available) {
      const rows = this.sqlite
        .prepare(
          `
        SELECT 
          d.id, d.canonical_url, d.domain, d.title, d.published_at, d.tags,
          snippet(knowledge_vault_documents_fts, 1, '\u0002', '\u0003', '...', 32) as raw_snippet,
          bm25(knowledge_vault_documents_fts, 5.0, 1.0, 2.0, 3.0) as rank_score
        FROM knowledge_vault_documents_fts fts
        JOIN knowledge_vault_documents d ON d.rowid = fts.rowid
        WHERE knowledge_vault_documents_fts MATCH ?
        ORDER BY rank_score ASC
        LIMIT ? OFFSET ?;
      `
        )
        .all(sanitizedQuery, fetchLimit, offset) as any[];

      const hasMore = rows.length > limit;
      const pagedRows = hasMore ? rows.slice(0, limit) : rows;

      return {
        results: pagedRows.map((r) => ({
          id: r.id,
          canonicalUrl: r.canonical_url,
          domain: r.domain,
          title: r.title,
          snippetSegments: parseSnippetSegmentsRobust(r.raw_snippet),
          score: r.rank_score,
          publishedAt: r.published_at,
          tags: safeParseStoredTags(r.tags, r.id),
        })),
        metadata: {
          isDegradedSearch: false,
          rankingEngine: 'FTS5_BM25',
          queryExecutionMs: performance.now() - start,
          returnedHits: pagedRows.length,
          hasMore,
        },
      };
    }

    // LIKE Fallback Mode (Explicitly Unsupported in Production - Test Shim Only)
    const escaped = escapeLikePattern(rawQuery.trim());
    const pattern = `%${escaped}%`;

    const rows = this.sqlite
      .prepare(
        `
      SELECT id, canonical_url, domain, title, published_at, tags, body_text
      FROM knowledge_vault_documents
      WHERE body_text LIKE ? ESCAPE '\\'
         OR title LIKE ? ESCAPE '\\'
         OR summary LIKE ? ESCAPE '\\'
         OR tags LIKE ? ESCAPE '\\'
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?;
    `
      )
      .all(pattern, pattern, pattern, pattern, fetchLimit, offset) as any[];

    const hasMore = rows.length > limit;
    const pagedRows = hasMore ? rows.slice(0, limit) : rows;

    return {
      results: pagedRows.map((r) => ({
        id: r.id,
        canonicalUrl: r.canonical_url,
        domain: r.domain,
        title: r.title,
        snippetSegments: [{ text: r.body_text.slice(0, 200), isHighlighted: false }],
        score: null,
        publishedAt: r.published_at,
        tags: safeParseStoredTags(r.tags, r.id),
      })),
      metadata: {
        isDegradedSearch: true,
        rankingEngine: 'LIKE_FALLBACK',
        queryExecutionMs: performance.now() - start,
        returnedHits: pagedRows.length,
        hasMore,
      },
    };
  }

  async searchChunks(
    query: string,
    options?: KnowledgeVaultSearchOptions
  ): Promise<{ results: KnowledgeVaultChunkSearchResult[]; metadata: SearchExecutionMetadata }> {
    const { rawQuery, sanitizedQuery, isEmpty, limit, offset } = validateSearchInput(
      query,
      options
    );
    const start = performance.now();

    if (isEmpty) {
      return {
        results: [],
        metadata: {
          isDegradedSearch: false,
          rankingEngine: 'FTS5_BM25',
          queryExecutionMs: 0,
          returnedHits: 0,
          hasMore: false,
        },
      };
    }

    const fts5Available = getCachedFts5Capability(this.sqlite);
    const fetchLimit = limit + 1;

    if (fts5Available) {
      const rows = this.sqlite
        .prepare(
          `
        SELECT 
          c.id, c.document_id, c.chunk_index, c.char_offset_start, c.char_offset_end, c.chunk_text,
          d.title as document_title, d.canonical_url,
          snippet(knowledge_vault_chunks_fts, 0, '\u0002', '\u0003', '...', 32) as raw_snippet,
          bm25(knowledge_vault_chunks_fts, 1.0) as rank_score
        FROM knowledge_vault_chunks_fts fts
        JOIN knowledge_vault_chunks c ON c.rowid = fts.rowid
        JOIN knowledge_vault_documents d ON d.id = c.document_id
        WHERE knowledge_vault_chunks_fts MATCH ?
        ORDER BY rank_score ASC
        LIMIT ? OFFSET ?;
      `
        )
        .all(sanitizedQuery, fetchLimit, offset) as any[];

      const hasMore = rows.length > limit;
      const pagedRows = hasMore ? rows.slice(0, limit) : rows;

      return {
        results: pagedRows.map((r) => ({
          id: r.id,
          documentId: r.document_id,
          documentTitle: r.document_title,
          canonicalUrl: r.canonical_url,
          chunkIndex: r.chunk_index,
          charOffsetStart: r.char_offset_start,
          charOffsetEnd: r.char_offset_end,
          chunkText: r.chunk_text,
          snippetSegments: parseSnippetSegmentsRobust(r.raw_snippet),
          score: r.rank_score,
        })),
        metadata: {
          isDegradedSearch: false,
          rankingEngine: 'FTS5_BM25',
          queryExecutionMs: performance.now() - start,
          returnedHits: pagedRows.length,
          hasMore,
        },
      };
    }

    // Chunk LIKE Fallback Mode (Test Shim Only)
    const escaped = escapeLikePattern(rawQuery.trim());
    const pattern = `%${escaped}%`;

    const rows = this.sqlite
      .prepare(
        `
      SELECT 
        c.id, c.document_id, c.chunk_index, c.char_offset_start, c.char_offset_end, c.chunk_text,
        d.title as document_title, d.canonical_url
      FROM knowledge_vault_chunks c
      JOIN knowledge_vault_documents d ON d.id = c.document_id
      WHERE c.chunk_text LIKE ? ESCAPE '\\'
      ORDER BY c.created_at DESC
      LIMIT ? OFFSET ?;
    `
      )
      .all(pattern, fetchLimit, offset) as any[];

    const hasMore = rows.length > limit;
    const pagedRows = hasMore ? rows.slice(0, limit) : rows;

    return {
      results: pagedRows.map((r) => ({
        id: r.id,
        documentId: r.document_id,
        documentTitle: r.document_title,
        canonicalUrl: r.canonical_url,
        chunkIndex: r.chunk_index,
        charOffsetStart: r.char_offset_start,
        charOffsetEnd: r.char_offset_end,
        chunkText: r.chunk_text,
        snippetSegments: [{ text: r.chunk_text.slice(0, 200), isHighlighted: false }],
        score: null,
      })),
      metadata: {
        isDegradedSearch: true,
        rankingEngine: 'LIKE_FALLBACK',
        queryExecutionMs: performance.now() - start,
        returnedHits: pagedRows.length,
        hasMore,
      },
    };
  }

  async checkIntegrity(): Promise<KnowledgeVaultIntegrityStatus> {
    return checkKnowledgeVaultIntegrity(this.sqlite);
  }

  async repair(target: 'all' | 'documents' | 'chunks' = 'all'): Promise<KnowledgeVaultRepairResult> {
    return repairKnowledgeVault(this.sqlite, target);
  }

  async measureStorageOverhead(): Promise<FtsStorageOverheadMetrics> {
    return measureFtsStorageOverhead(this.sqlite);
  }
}
