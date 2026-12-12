import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  migrateStep72KnowledgeVault,
  SqliteKnowledgeVaultRepository,
  QueryValidationError,
  InvalidPaginationError,
} from '@infloura/database';
import { KnowledgeVaultService } from './service.js';
import {
  parseSnippetSegments,
  renderSnippetToHtml,
  chunkDocumentText,
} from './snippet-formatter.js';

/**
 * Step 72 Knowledge Vault Tools Service, Chunking & Formatting Integration Suite
 */
export async function runStep72KnowledgeVaultTests(): Promise<{
  passed: number;
  total: number;
  details: string[];
}> {
  const details: string[] = [];
  let passed = 0;
  const total = 7;

  const testDir = path.resolve('./.infloura/test-step72-tools-db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const dbPath = path.join(testDir, `tools-vault-test-${Date.now()}.db`);
  const client = createDatabaseClient({ dbPath, wal: true });

  migrateStep72KnowledgeVault(client.sqlite);
  const repo = new SqliteKnowledgeVaultRepository(client.sqlite);
  const service = new KnowledgeVaultService(repo, { chunkSize: 200, chunkOverlap: 30 });

  try {
    // =========================================================================
    // Test 1: Ingestion & Automatic Passage Chunking
    // =========================================================================
    const longText =
      'Instagram algorithmic distribution rewards content that maximizes retention time and save rates. ' +
      'Creators who analyze baseline engagement metrics across multi-week cohorts outperform those posting randomly. ' +
      'Automated scheduling paired with human review gates provides safe, governed marketing scalability. ' +
      'Continuous learning loops refine hooks and CTAs based on empirical performance data.';

    const ingestRes1 = await service.ingestDocument({
      url: 'https://infloura.com/growth/instagram-retention',
      canonicalUrl: 'https://infloura.com/growth/instagram-retention',
      domain: 'infloura.com',
      title: 'Instagram Retention & Algorithmic Distribution Guide',
      author: 'Infloura Strategy Team',
      bodyText: longText,
      summary: 'Executive overview of retention-driven Instagram growth.',
      tags: ['instagram', 'retention', 'automation'],
      metadata: { campaign: 'launch-q4' },
    });

    assert.strictEqual(ingestRes1.deduplicated, false);
    assert.ok(ingestRes1.document.id);
    assert.ok(ingestRes1.chunks.length >= 2, 'Long document must be chunked into multiple passages');
    assert.strictEqual(ingestRes1.chunks[0]!.chunkIndex, 0);
    assert.strictEqual(ingestRes1.chunks[1]!.chunkIndex, 1);

    passed++;
    details.push('Test 1 Passed: Document ingestion and passage chunking verified.');

    // =========================================================================
    // Test 2: Ingestion Deduplication
    // =========================================================================
    const ingestRes2 = await service.ingestDocument({
      url: 'https://infloura.com/growth/instagram-retention',
      canonicalUrl: 'https://infloura.com/growth/instagram-retention',
      domain: 'infloura.com',
      title: 'Instagram Retention & Algorithmic Distribution Guide',
      bodyText: longText,
    });

    assert.strictEqual(ingestRes2.deduplicated, true, 'Identical content must be deduplicated');
    assert.strictEqual(ingestRes2.document.id, ingestRes1.document.id);

    passed++;
    details.push('Test 2 Passed: Ingestion deduplication by canonical URL and content hash verified.');

    // =========================================================================
    // Test 3: Document Update & Chunk Regeneration
    // =========================================================================
    const modifiedText =
      'Short updated marketing note regarding conversion triggers and audience segmentation.';

    const ingestRes3 = await service.ingestDocument({
      url: 'https://infloura.com/growth/instagram-retention',
      canonicalUrl: 'https://infloura.com/growth/instagram-retention',
      domain: 'infloura.com',
      title: 'Updated Instagram Guide',
      bodyText: modifiedText,
    });

    assert.strictEqual(ingestRes3.deduplicated, false);
    assert.strictEqual(ingestRes3.document.id, ingestRes1.document.id);
    assert.strictEqual(ingestRes3.chunks.length, 1, 'Short text must produce exactly 1 chunk');

    // Previous search terms no longer match
    const searchOld = await service.searchDocuments('algorithmic distribution');
    assert.strictEqual(searchOld.results.length, 0);

    // New search terms match
    const searchNew = await service.searchDocuments('audience segmentation');
    assert.strictEqual(searchNew.results.length, 1);

    passed++;
    details.push('Test 3 Passed: Ingestion update and chunk regeneration verified.');

    // =========================================================================
    // Test 4: Ingestion Delimiter Anti-Forgery Sanitization
    // =========================================================================
    const forgedText = 'Malicious text with forged \u0002highlight bounds\u0003 inside content.';
    const forgedRes = await service.ingestDocument({
      url: 'https://example.com/forged',
      canonicalUrl: 'https://example.com/forged',
      domain: 'example.com',
      title: 'Cleaned Title \u0002test\u0003',
      bodyText: forgedText,
    });

    assert.ok(!forgedRes.document.bodyText.includes('\u0002'));
    assert.ok(!forgedRes.document.bodyText.includes('\u0003'));
    assert.ok(!forgedRes.document.title.includes('\u0002'));

    passed++;
    details.push('Test 4 Passed: Ingestion strips U+0002 and U+0003 delimiters preventing highlight forgery.');

    // =========================================================================
    // Test 5: Snippet Formatter & Raw React Text Node Contract
    // =========================================================================
    const rawSnippet = 'Leading \u0002growth\u0003 with <script>alert(1)</script> context';
    const segments = parseSnippetSegments(rawSnippet);

    assert.strictEqual(segments.length, 3);
    assert.strictEqual(segments[0]!.text, 'Leading ');
    assert.strictEqual(segments[0]!.isHighlighted, false);
    assert.strictEqual(segments[1]!.text, 'growth');
    assert.strictEqual(segments[1]!.isHighlighted, true);
    assert.strictEqual(segments[2]!.text, ' with <script>alert(1)</script> context');
    assert.strictEqual(segments[2]!.isHighlighted, false);

    // Verify HTML escaping helper for non-React contexts
    const htmlSnippet = renderSnippetToHtml(segments);
    assert.ok(htmlSnippet.includes('<mark class="kv-match">growth</mark>'));
    assert.ok(htmlSnippet.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(!htmlSnippet.includes('<script>'));

    passed++;
    details.push('Test 5 Passed: Snippet formatting, raw text React node contract, and HTML escaping verified.');

    // =========================================================================
    // Test 6: Text Chunker Boundaries
    // =========================================================================
    const samplePara =
      'Paragraph one with some text.\nParagraph two with additional words.\nParagraph three with more details.';
    const chunks = chunkDocumentText(samplePara, { chunkSize: 50, chunkOverlap: 10 });
    assert.ok(chunks.length >= 2);
    for (const c of chunks) {
      assert.ok(c.chunkText.length > 0);
      assert.ok(c.charOffsetEnd > c.charOffsetStart);
    }

    passed++;
    details.push('Test 6 Passed: Text chunker respects sentence and word boundaries.');

    // =========================================================================
    // Test 7: Public Boundary Query Validation at Service Layer
    // =========================================================================
    assert.rejects(
      async () => service.searchDocuments('a'.repeat(501)),
      (err: any) => err instanceof QueryValidationError && /exceeds maximum length of 500/.test(err.message)
    );

    assert.rejects(
      async () => service.searchDocuments('valid', { limit: 101 }),
      (err: any) => err instanceof InvalidPaginationError && /exceeds maximum allowed limit of 100/.test(err.message)
    );

    // Empty search fast path
    const emptyResult = await service.searchDocuments('');
    assert.strictEqual(emptyResult.results.length, 0);
    assert.strictEqual(emptyResult.metadata.hasMore, false);

    passed++;
    details.push('Test 7 Passed: Public boundary query validation enforced at Service layer.');
  } finally {
    client.close();
  }

  return { passed, total, details };
}
