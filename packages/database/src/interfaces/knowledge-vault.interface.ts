import type {
  KnowledgeVaultDocument,
  KnowledgeVaultChunk,
  KnowledgeVaultSearchOptions,
} from '@infloura/schemas';

export interface SnippetSegment {
  text: string; // Raw unescaped text string. Native React text node contract ({segment.text})
  isHighlighted: boolean;
}

export interface SearchExecutionMetadata {
  isDegradedSearch: boolean;
  rankingEngine: 'FTS5_BM25' | 'LIKE_FALLBACK';
  queryExecutionMs: number;
  returnedHits: number;
  hasMore: boolean;
}

export interface KnowledgeVaultDocumentSearchResult {
  id: string;
  canonicalUrl: string;
  domain: string;
  title: string;
  snippetSegments: SnippetSegment[];
  score: number | null;
  publishedAt: string | null;
  tags: string[];
}

export interface KnowledgeVaultChunkSearchResult {
  id: string;
  documentId: string;
  documentTitle: string;
  canonicalUrl: string;
  chunkIndex: number;
  charOffsetStart: number;
  charOffsetEnd: number;
  chunkText: string;
  snippetSegments: SnippetSegment[];
  score: number | null;
}

export interface KnowledgeVaultIntegrityStatus {
  isValid: boolean;
  docFtsValid: boolean;
  chunkFtsValid: boolean;
  error?: string;
}

export interface KnowledgeVaultRepairResult {
  target: 'all' | 'documents' | 'chunks';
  docsRepaired: boolean;
  chunksRepaired: boolean;
  verified: boolean;
  durationMs: number;
}

export interface FtsStorageOverheadMetrics {
  isDbstatAvailable: boolean;
  canonicalPayloadBytes: number;
  ftsAllocatedBytes: number;
  ftsPayloadBytes: number;
  ftsUnusedBytes: number;
  overheadRatio: number;
  shadowTableBreakdown: Record<string, { allocatedBytes: number; payloadBytes: number; unusedBytes: number }>;
}

/**
 * Knowledge Vault Repository Interface
 * Defines persistence, FTS5 BM25 search, integrity verification, and repair contracts.
 */
export interface IKnowledgeVaultRepository {
  insertDocument(doc: KnowledgeVaultDocument): Promise<KnowledgeVaultDocument>;
  getDocumentById(id: string): Promise<KnowledgeVaultDocument | null>;
  getDocumentByCanonicalUrl(canonicalUrl: string): Promise<KnowledgeVaultDocument | null>;
  updateDocument(id: string, updates: Partial<KnowledgeVaultDocument>): Promise<KnowledgeVaultDocument>;
  deleteDocument(id: string): Promise<boolean>;

  insertChunks(chunks: KnowledgeVaultChunk[]): Promise<KnowledgeVaultChunk[]>;
  getChunksByDocumentId(documentId: string): Promise<KnowledgeVaultChunk[]>;
  deleteChunksByDocumentId(documentId: string): Promise<number>;

  searchDocuments(
    query: string,
    options?: KnowledgeVaultSearchOptions
  ): Promise<{ results: KnowledgeVaultDocumentSearchResult[]; metadata: SearchExecutionMetadata }>;

  searchChunks(
    query: string,
    options?: KnowledgeVaultSearchOptions
  ): Promise<{ results: KnowledgeVaultChunkSearchResult[]; metadata: SearchExecutionMetadata }>;

  checkIntegrity(): Promise<KnowledgeVaultIntegrityStatus>;
  repair(target?: 'all' | 'documents' | 'chunks'): Promise<KnowledgeVaultRepairResult>;
  measureStorageOverhead(): Promise<FtsStorageOverheadMetrics>;
}
