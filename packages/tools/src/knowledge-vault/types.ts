import type {
  KnowledgeVaultDocument,
  InsertKnowledgeVaultDocument,
  KnowledgeVaultChunk,
  InsertKnowledgeVaultChunk,
  KnowledgeVaultSearchOptions,
} from '@infloura/schemas';
import type {
  IKnowledgeVaultRepository,
  KnowledgeVaultDocumentSearchResult,
  KnowledgeVaultChunkSearchResult,
  SnippetSegment,
  SearchExecutionMetadata,
  KnowledgeVaultIntegrityStatus,
  KnowledgeVaultRepairResult,
  FtsStorageOverheadMetrics,
} from '@infloura/database';

export type {
  KnowledgeVaultDocument,
  InsertKnowledgeVaultDocument,
  KnowledgeVaultChunk,
  InsertKnowledgeVaultChunk,
  KnowledgeVaultSearchOptions,
  IKnowledgeVaultRepository,
  KnowledgeVaultDocumentSearchResult,
  KnowledgeVaultChunkSearchResult,
  SnippetSegment,
  SearchExecutionMetadata,
  KnowledgeVaultIntegrityStatus,
  KnowledgeVaultRepairResult,
  FtsStorageOverheadMetrics,
};

export interface KnowledgeVaultServiceConfig {
  chunkSize?: number; // Target chunk size in characters (default 500)
  chunkOverlap?: number; // Overlap in characters (default 50)
}

export interface IngestDocumentInput {
  url: string;
  canonicalUrl: string;
  domain: string;
  title: string;
  author?: string | null;
  publishedAt?: string | null;
  bodyText: string;
  summary?: string | null;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface IngestDocumentResult {
  document: KnowledgeVaultDocument;
  chunks: KnowledgeVaultChunk[];
  deduplicated: boolean;
}
