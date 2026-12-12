import crypto from 'node:crypto';
import type {
  IKnowledgeVaultRepository,
  KnowledgeVaultDocument,
  KnowledgeVaultChunk,
  KnowledgeVaultSearchOptions,
  KnowledgeVaultDocumentSearchResult,
  KnowledgeVaultChunkSearchResult,
  SearchExecutionMetadata,
  KnowledgeVaultIntegrityStatus,
  KnowledgeVaultRepairResult,
  FtsStorageOverheadMetrics,
  KnowledgeVaultServiceConfig,
  IngestDocumentInput,
  IngestDocumentResult,
} from './types.js';
import { chunkDocumentText } from './snippet-formatter.js';
import { validateSearchInput } from '@infloura/database';

function computeSha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Strips highlight control characters U+0002 and U+0003 from raw text during ingestion
 * to prevent forged highlight delimiters.
 */
function sanitizeIngestionText(text: string): string {
  if (!text) return '';
  return text.replace(/[\u0002\u0003]/g, '');
}

/**
 * Knowledge Vault Service
 * Orchestrates document crawling ingestion, passage chunking, semantic FTS search,
 * and background integrity verification for ₹0/mo marketing intelligence.
 */
export class KnowledgeVaultService {
  private readonly chunkSize: number;
  private readonly chunkOverlap: number;

  constructor(
    private readonly repository: IKnowledgeVaultRepository,
    config?: KnowledgeVaultServiceConfig
  ) {
    this.chunkSize = config?.chunkSize ?? 500;
    this.chunkOverlap = config?.chunkOverlap ?? 50;
  }

  /**
   * Ingests a crawled marketing knowledge document into the Knowledge Vault.
   * Chunks text into passages and ensures synchronized indexing.
   */
  async ingestDocument(input: IngestDocumentInput): Promise<IngestDocumentResult> {
    const canonicalUrl = input.canonicalUrl.trim();
    const cleanTitle = sanitizeIngestionText(input.title.trim());
    const cleanBodyText = sanitizeIngestionText(input.bodyText.trim());
    const cleanSummary = input.summary ? sanitizeIngestionText(input.summary.trim()) : null;
    const contentHash = computeSha256(cleanBodyText);
    const now = new Date().toISOString();

    // Check for duplicate by canonical URL
    const existing = await this.repository.getDocumentByCanonicalUrl(canonicalUrl);
    if (existing && existing.contentHash === contentHash) {
      const existingChunks = await this.repository.getChunksByDocumentId(existing.id);
      return {
        document: existing,
        chunks: existingChunks,
        deduplicated: true,
      };
    }

    let document: KnowledgeVaultDocument;

    if (existing) {
      // Update existing document and refresh chunks
      document = await this.repository.updateDocument(existing.id, {
        url: input.url,
        domain: input.domain,
        title: cleanTitle,
        author: input.author ?? null,
        publishedAt: input.publishedAt ?? null,
        retrievedAt: now,
        contentHash,
        bodyText: cleanBodyText,
        summary: cleanSummary,
        tags: input.tags ?? [],
        metadata: input.metadata ?? {},
        updatedAt: now,
      });

      // Clear old chunks before regenerating
      await this.repository.deleteChunksByDocumentId(existing.id);
    } else {
      const docId = crypto.randomUUID();
      document = await this.repository.insertDocument({
        id: docId,
        url: input.url,
        canonicalUrl,
        domain: input.domain,
        title: cleanTitle,
        author: input.author ?? null,
        publishedAt: input.publishedAt ?? null,
        retrievedAt: now,
        contentHash,
        bodyText: cleanBodyText,
        summary: cleanSummary,
        tags: input.tags ?? [],
        metadata: input.metadata ?? {},
        createdAt: now,
        updatedAt: now,
      });
    }

    // Split body text into passage chunks
    const rawChunks = chunkDocumentText(cleanBodyText, {
      chunkSize: this.chunkSize,
      chunkOverlap: this.chunkOverlap,
    });

    const chunksToInsert: KnowledgeVaultChunk[] = rawChunks.map((c) => ({
      id: crypto.randomUUID(),
      documentId: document.id,
      chunkIndex: c.chunkIndex,
      charOffsetStart: c.charOffsetStart,
      charOffsetEnd: c.charOffsetEnd,
      chunkHash: computeSha256(c.chunkText),
      chunkText: c.chunkText,
      createdAt: now,
    }));

    const insertedChunks = await this.repository.insertChunks(chunksToInsert);

    return {
      document,
      chunks: insertedChunks,
      deduplicated: false,
    };
  }

  async searchDocuments(
    query: string,
    options?: KnowledgeVaultSearchOptions
  ): Promise<{ results: KnowledgeVaultDocumentSearchResult[]; metadata: SearchExecutionMetadata }> {
    validateSearchInput(query, options);
    return this.repository.searchDocuments(query, options);
  }

  async searchChunks(
    query: string,
    options?: KnowledgeVaultSearchOptions
  ): Promise<{ results: KnowledgeVaultChunkSearchResult[]; metadata: SearchExecutionMetadata }> {
    validateSearchInput(query, options);
    return this.repository.searchChunks(query, options);
  }

  async getDocumentById(id: string): Promise<KnowledgeVaultDocument | null> {
    return this.repository.getDocumentById(id);
  }

  async deleteDocument(id: string): Promise<boolean> {
    return this.repository.deleteDocument(id);
  }

  async checkIntegrity(): Promise<KnowledgeVaultIntegrityStatus> {
    return this.repository.checkIntegrity();
  }

  async repair(
    target: 'all' | 'documents' | 'chunks' = 'all'
  ): Promise<KnowledgeVaultRepairResult> {
    return this.repository.repair(target);
  }

  async measureStorageOverhead(): Promise<FtsStorageOverheadMetrics> {
    return this.repository.measureStorageOverhead();
  }
}
