import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { migrateStep72KnowledgeVault } from './repositories/knowledge-vault-trigger-validator.js';
import {
  SqliteKnowledgeVaultRepository,
  safeParseStoredTags,
  parseSnippetSegmentsRobust,
  sanitizeFtsQuery,
  validateSearchInput,
  QueryValidationError,
  InvalidPaginationError,
} from './repositories/knowledge-vault.repository.js';
import type { KnowledgeVaultDocument, KnowledgeVaultChunk } from '@infloura/schemas';

/**
 * Step 72 Knowledge Vault Repository & Query Integration Test Suite
 */
export async function runStep72KnowledgeVaultRepositoryTests(): Promise<{
  passed: number;
  total: number;
  details: string[];
}> {
  const details: string[] = [];
  let passed = 0;
  const total = 7;

  const testDir = path.resolve('./.infloura/test-step72-db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const dbPath = path.join(testDir, `repo-test-${Date.now()}.db`);
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');

  // Initialize schema & FTS5 virtual tables
  migrateStep72KnowledgeVault(sqlite);
  const repo = new SqliteKnowledgeVaultRepository(sqlite);

  try {
    // =========================================================================
    // Test 1: Document CRUD Operations
    // =========================================================================
    const now = new Date().toISOString();
    const doc1: KnowledgeVaultDocument = {
      id: 'doc-uuid-1',
      url: 'https://example.com/marketing-growth',
      canonicalUrl: 'https://example.com/marketing-growth',
      domain: 'example.com',
      title: 'B2B SaaS Content Marketing Playbook',
      author: 'Jane Doe',
      publishedAt: '2026-11-20T10:00:00.000Z',
      retrievedAt: now,
      contentHash: 'hash-doc-1',
      bodyText:
        'This playbook covers conversion rate optimization, organic reach, and social distribution workflows for high-growth SaaS startups.',
      summary: 'Comprehensive guide to organic SaaS distribution.',
      tags: ['saas', 'content-strategy', 'growth'],
      metadata: { readingTimeMinutes: 5, qualityScore: 0.95 },
      createdAt: now,
      updatedAt: now,
    };

    await repo.insertDocument(doc1);
    const fetchedById = await repo.getDocumentById('doc-uuid-1');
    assert.ok(fetchedById, 'Document must be retrieved by ID');
    assert.strictEqual(fetchedById.title, doc1.title);
    assert.deepStrictEqual(fetchedById.tags, ['saas', 'content-strategy', 'growth']);

    const fetchedByUrl = await repo.getDocumentByCanonicalUrl(
      'https://example.com/marketing-growth'
    );
    assert.ok(fetchedByUrl, 'Document must be retrieved by canonical URL');
    assert.strictEqual(fetchedByUrl.id, 'doc-uuid-1');

    await repo.updateDocument('doc-uuid-1', { title: 'Updated B2B SaaS Playbook' });
    const updatedDoc = await repo.getDocumentById('doc-uuid-1');
    assert.strictEqual(updatedDoc?.title, 'Updated B2B SaaS Playbook');

    passed++;
    details.push('Test 1 Passed: Document CRUD operations verified.');

    // =========================================================================
    // Test 2: Chunk CRUD Operations
    // =========================================================================
    const chunk1: KnowledgeVaultChunk = {
      id: 'chunk-uuid-1',
      documentId: 'doc-uuid-1',
      chunkIndex: 0,
      charOffsetStart: 0,
      charOffsetEnd: 60,
      chunkHash: 'hash-chunk-1',
      chunkText: 'This playbook covers conversion rate optimization workflows.',
      createdAt: now,
    };
    const chunk2: KnowledgeVaultChunk = {
      id: 'chunk-uuid-2',
      documentId: 'doc-uuid-1',
      chunkIndex: 1,
      charOffsetStart: 61,
      charOffsetEnd: 130,
      chunkHash: 'hash-chunk-2',
      chunkText: 'Organic reach and social distribution strategies for startups.',
      createdAt: now,
    };

    await repo.insertChunks([chunk1, chunk2]);
    const chunks = await repo.getChunksByDocumentId('doc-uuid-1');
    assert.strictEqual(chunks.length, 2);
    assert.strictEqual(chunks[0]!.chunkIndex, 0);
    assert.strictEqual(chunks[1]!.chunkIndex, 1);

    passed++;
    details.push('Test 2 Passed: Chunk bulk insertion and ordered retrieval verified.');

    // =========================================================================
    // Test 3: Automatic FTS5 Synchronization via Database Triggers
    // =========================================================================
    // Document search immediately finds inserted document
    const searchRes1 = await repo.searchDocuments('SaaS Playbook');
    assert.strictEqual(searchRes1.results.length, 1);
    assert.strictEqual(searchRes1.results[0]!.id, 'doc-uuid-1');
    assert.strictEqual(searchRes1.metadata.rankingEngine, 'FTS5_BM25');

    // Chunk search finds specific passage
    const chunkSearchRes1 = await repo.searchChunks('conversion rate optimization');
    assert.strictEqual(chunkSearchRes1.results.length, 1);
    assert.strictEqual(chunkSearchRes1.results[0]!.id, 'chunk-uuid-1');
    assert.strictEqual(chunkSearchRes1.results[0]!.documentId, 'doc-uuid-1');

    // Update document and assert FTS reflects change immediately
    await repo.updateDocument('doc-uuid-1', {
      bodyText: 'Completely renewed vocabulary focusing on viral acquisition loops.',
    });
    const searchRenewed = await repo.searchDocuments('viral acquisition');
    assert.strictEqual(searchRenewed.results.length, 1);

    // Old vocabulary no longer matches
    const searchOld = await repo.searchDocuments('social distribution');
    assert.strictEqual(searchOld.results.length, 0);

    // Delete document and assert cascade / FTS purge
    await repo.deleteDocument('doc-uuid-1');
    const searchAfterDelete = await repo.searchDocuments('viral acquisition');
    assert.strictEqual(searchAfterDelete.results.length, 0);

    passed++;
    details.push('Test 3 Passed: Automatic FTS5 synchronization via database triggers verified on insert, update, and delete.');

    // =========================================================================
    // Test 4: BM25 Column Weighting (Title vs Body)
    // =========================================================================
    const docTitleMatch: KnowledgeVaultDocument = {
      id: 'doc-title-match',
      url: 'https://example.com/growth-playbook',
      canonicalUrl: 'https://example.com/growth-playbook',
      domain: 'example.com',
      title: 'Growth Engineering Guide',
      retrievedAt: now,
      contentHash: 'hash-title',
      bodyText: 'General overview of business operations and tooling.',
      tags: ['growth'],
      metadata: {},
      createdAt: now,
      updatedAt: now,
    };

    const docBodyMatch: KnowledgeVaultDocument = {
      id: 'doc-body-match',
      url: 'https://example.com/tooling-guide',
      canonicalUrl: 'https://example.com/tooling-guide',
      domain: 'example.com',
      title: 'Software Tooling Overview',
      retrievedAt: now,
      contentHash: 'hash-body',
      bodyText:
        'Contains a short section mentioning growth engineering as an emerging operational practice.',
      tags: ['tooling'],
      metadata: {},
      createdAt: now,
      updatedAt: now,
    };

    await repo.insertDocument(docTitleMatch);
    await repo.insertDocument(docBodyMatch);

    // In SQLite FTS5 bm25(), lower score = higher relevance
    const rankResults = await repo.searchDocuments('Growth Engineering');
    assert.strictEqual(rankResults.results.length, 2);
    assert.strictEqual(
      rankResults.results[0]!.id,
      'doc-title-match',
      'Title match must rank first due to higher BM25 weight (5.0 vs 1.0)'
    );

    passed++;
    details.push('Test 4 Passed: BM25 column weighting verified (title match ranks above body match).');

    // =========================================================================
    // Test 5: Strict Boundary Query Validation & Pagination Limits
    // =========================================================================
    // Empty query fast path
    const emptyRes = await repo.searchDocuments('   ');
    assert.strictEqual(emptyRes.results.length, 0);
    assert.strictEqual(emptyRes.metadata.queryExecutionMs, 0);

    // Query exceeding 500 characters rejected
    assert.throws(() => {
      validateSearchInput('a'.repeat(501));
    }, (err: any) => err instanceof QueryValidationError && /exceeds maximum length of 500/.test(err.message));

    // Query at exact limit of 20 tokens accepted
    const exactly20Query = 'token '.repeat(20).trim();
    const sanitization20 = sanitizeFtsQuery(exactly20Query);
    assert.strictEqual(sanitization20.isValid, true);
    assert.strictEqual(sanitization20.tokenCount, 20);

    const valid20Input = validateSearchInput(exactly20Query);
    assert.strictEqual(valid20Input.isEmpty, false);
    assert.strictEqual(valid20Input.rawQuery, exactly20Query);
    assert.strictEqual(
      valid20Input.sanitizedQuery.split(/\s+/).length,
      20
    );

    // Query exceeding 20 tokens rejected (boundary + 1)
    assert.throws(() => {
      validateSearchInput('word '.repeat(21));
    }, (err: any) => err instanceof QueryValidationError && /exceeds maximum allowed tokens/.test(err.message));

    // Limit out of bounds rejected
    assert.throws(() => {
      validateSearchInput('valid query', { limit: 101 });
    }, (err: any) => err instanceof InvalidPaginationError && /exceeds maximum allowed limit of 100/.test(err.message));

    // Offset out of bounds rejected
    assert.throws(() => {
      validateSearchInput('valid query', { offset: 10001 });
    }, (err: any) => err instanceof InvalidPaginationError && /exceeds maximum allowed offset of 10000/.test(err.message));

    passed++;
    details.push('Test 5 Passed: Public boundary query validation and safe integer pagination bounds verified.');

    // =========================================================================
    // Test 6: Snippet Delimiters & Safe Stored Tags Parsing
    // =========================================================================
    // Robust snippet parsing
    const sampleSnippet = 'Leading \u0002Growth Engineering\u0003 strategies \u0002nested\u0003\u0003 stray';
    const parsedSegments = parseSnippetSegmentsRobust(sampleSnippet);
    assert.strictEqual(parsedSegments.length, 5);
    assert.strictEqual(parsedSegments[0]!.isHighlighted, false);
    assert.strictEqual(parsedSegments[1]!.isHighlighted, true);
    assert.strictEqual(parsedSegments[1]!.text, 'Growth Engineering');
    assert.strictEqual(parsedSegments[2]!.isHighlighted, false);
    assert.strictEqual(parsedSegments[3]!.isHighlighted, true);
    assert.strictEqual(parsedSegments[3]!.text, 'nested');
    assert.strictEqual(parsedSegments[4]!.isHighlighted, false);
    assert.strictEqual(parsedSegments[4]!.text, ' stray');

    // Safe tags non-logging
    const validTags = safeParseStoredTags('["growth", "saas"]', 'test-doc');
    assert.deepStrictEqual(validTags, ['growth', 'saas']);

    const malformedTags = safeParseStoredTags('{bad:json', 'test-doc-bad');
    assert.deepStrictEqual(malformedTags, []);

    passed++;
    details.push('Test 6 Passed: Snippet delimiter robustness and safe tags parsing verified.');

    // =========================================================================
    // Test 7: Storage Overhead Measurement via dbstat & octet_length()
    // =========================================================================
    const storageMetrics = await repo.measureStorageOverhead();
    assert.ok(typeof storageMetrics.canonicalPayloadBytes === 'number');
    assert.ok(storageMetrics.canonicalPayloadBytes > 0);
    assert.ok(typeof storageMetrics.isDbstatAvailable === 'boolean');

    passed++;
    details.push('Test 7 Passed: Storage overhead measurement via octet_length() and dbstat verified.');
  } finally {
    sqlite.close();
  }

  return { passed, total, details };
}
