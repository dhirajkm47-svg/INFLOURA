import assert from 'node:assert/strict';
import {
  MAX_RESEARCH_DEADLINE_MS,
  DEFAULT_RESEARCH_DEADLINE_MS,
  PER_REQUEST_TIMEOUT_MS,
  MAX_REDIRECT_HOPS,
  MAX_RESPONSE_SIZE_BYTES,
  MAX_EXTRACTED_CHARACTERS,
  MAX_SEARCH_DEPTH,
  MAX_SEARCH_BREADTH,
  MAX_CONCURRENT_PAGE_FETCHES,
  resolveEffectiveDeadlineMs,
} from './config.js';
import {
  DeepResearchError,
  ResearchConfigurationError,
  EmbeddedCredentialsRejectedError,
  UnsupportedSchemeError,
  SsrfBlockedError,
  ResponseSizeLimitExceededError,
  UnsupportedContentTypeError,
  PageFetchTimeoutError,
  MaxRedirectsExceededError,
  ResearchDeadlineExceededError,
  CycleExecutionAbortedError,
} from './errors.js';
import { CycleExecutionAbortedError as OrchestratorCycleExecutionAbortedError } from '../../orchestrator/errors.js';
import {
  DeepResearchInputSchema,
  ExtractedArticleSchema,
  DeepResearchSynthesisSchema,
  SynthesisClaimItemSchema,
  PublisherIndependenceSchema,
  SyndicationStatusSchema,
  SemanticSupportStatusSchema,
  EvidenceProvenanceExtensionSchema,
  DeepResearchTimeoutSchema,
} from './schemas.js';

/**
 * Step 71 Unit 1 Deterministic Test Suite:
 * Domain Schemas, Error Hierarchy & Deadline Configuration
 */
export async function runStep71Unit1Tests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
}> {
  let passed = 0;
  let total = 0;

  const test = (name: string, fn: () => void | Promise<void>) => {
    total++;
    try {
      fn();
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  // =========================================================================
  // Group 1: Deadline Configuration & Boundary Validation
  // =========================================================================

  test('TC-U1-01: resolveEffectiveDeadlineMs defaults to 120_000 when undefined', () => {
    assert.equal(resolveEffectiveDeadlineMs(undefined), 120_000);
    assert.equal(resolveEffectiveDeadlineMs(), 120_000);
  });

  test('TC-U1-02: resolveEffectiveDeadlineMs defaults to 120_000 when null', () => {
    assert.equal(resolveEffectiveDeadlineMs(null), 120_000);
  });

  test('TC-U1-03: resolveEffectiveDeadlineMs honors positive integers <= 120_000 verbatim', () => {
    assert.equal(resolveEffectiveDeadlineMs(1), 1);
    assert.equal(resolveEffectiveDeadlineMs(500), 500);
    assert.equal(resolveEffectiveDeadlineMs(10_000), 10_000);
    assert.equal(resolveEffectiveDeadlineMs(60_000), 60_000);
    assert.equal(resolveEffectiveDeadlineMs(120_000), 120_000);
  });

  test('TC-U1-04: resolveEffectiveDeadlineMs clamps integers > 120_000 down to 120_000', () => {
    assert.equal(resolveEffectiveDeadlineMs(120_001), 120_000);
    assert.equal(resolveEffectiveDeadlineMs(180_000), 120_000);
    assert.equal(resolveEffectiveDeadlineMs(1_000_000), 120_000);
  });

  test('TC-U1-05: resolveEffectiveDeadlineMs rejects positive fractional values with RangeError', () => {
    assert.throws(
      () => resolveEffectiveDeadlineMs(0.5),
      (err: unknown) => err instanceof RangeError && /integer/.test((err as Error).message)
    );
    assert.throws(
      () => resolveEffectiveDeadlineMs(100.25),
      (err: unknown) => err instanceof RangeError && /integer/.test((err as Error).message)
    );
    assert.throws(
      () => resolveEffectiveDeadlineMs(119_999.9),
      (err: unknown) => err instanceof RangeError && /integer/.test((err as Error).message)
    );
  });

  test('TC-U1-06: resolveEffectiveDeadlineMs rejects zero with RangeError', () => {
    assert.throws(
      () => resolveEffectiveDeadlineMs(0),
      (err: unknown) => err instanceof RangeError && /greater than 0/.test((err as Error).message)
    );
  });

  test('TC-U1-07: resolveEffectiveDeadlineMs rejects negative numbers with RangeError', () => {
    assert.throws(
      () => resolveEffectiveDeadlineMs(-1),
      (err: unknown) => err instanceof RangeError && /greater than 0/.test((err as Error).message)
    );
    assert.throws(
      () => resolveEffectiveDeadlineMs(-500),
      (err: unknown) => err instanceof RangeError && /greater than 0/.test((err as Error).message)
    );
    assert.throws(
      () => resolveEffectiveDeadlineMs(-0.5),
      (err: unknown) => err instanceof RangeError && /greater than 0/.test((err as Error).message)
    );
  });

  test('TC-U1-08: resolveEffectiveDeadlineMs rejects NaN and Infinity with TypeError', () => {
    assert.throws(
      () => resolveEffectiveDeadlineMs(NaN),
      (err: unknown) => err instanceof TypeError && /finite/.test((err as Error).message)
    );
    assert.throws(
      () => resolveEffectiveDeadlineMs(Infinity),
      (err: unknown) => err instanceof TypeError && /finite/.test((err as Error).message)
    );
    assert.throws(
      () => resolveEffectiveDeadlineMs(-Infinity),
      (err: unknown) => err instanceof TypeError && /finite/.test((err as Error).message)
    );
  });

  test('TC-U1-09: resolveEffectiveDeadlineMs rejects non-number types with TypeError', () => {
    assert.throws(() => resolveEffectiveDeadlineMs('120000'), TypeError);
    assert.throws(() => resolveEffectiveDeadlineMs(true), TypeError);
    assert.throws(() => resolveEffectiveDeadlineMs(false), TypeError);
    assert.throws(() => resolveEffectiveDeadlineMs({}), TypeError);
    assert.throws(() => resolveEffectiveDeadlineMs([]), TypeError);
  });

  test('TC-U1-10: Configuration constants match architectural invariants', () => {
    assert.equal(MAX_RESEARCH_DEADLINE_MS, 120_000);
    assert.equal(DEFAULT_RESEARCH_DEADLINE_MS, 120_000);
    assert.equal(PER_REQUEST_TIMEOUT_MS, 10_000);
    assert.equal(MAX_REDIRECT_HOPS, 3);
    assert.equal(MAX_RESPONSE_SIZE_BYTES, 2_097_152);
    assert.equal(MAX_EXTRACTED_CHARACTERS, 50_000);
    assert.equal(MAX_SEARCH_DEPTH, 2);
    assert.equal(MAX_SEARCH_BREADTH, 3);
    assert.equal(MAX_CONCURRENT_PAGE_FETCHES, 2);
  });

  // =========================================================================
  // Group 2: Error Hierarchy & Prototype Inheritance
  // =========================================================================

  test('TC-U1-11: DeepResearchError inherits from standard Error', () => {
    const err = new DeepResearchError('Test base error');
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.equal(err.name, 'DeepResearchError');
    assert.equal(err.message, 'Test base error');
  });

  test('TC-U1-12: ResearchConfigurationError inherits from DeepResearchError', () => {
    const err = new ResearchConfigurationError('Config error');
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.ok(err instanceof ResearchConfigurationError);
    assert.equal(err.name, 'ResearchConfigurationError');
  });

  test('TC-U1-13: EmbeddedCredentialsRejectedError inherits from DeepResearchError', () => {
    const err = new EmbeddedCredentialsRejectedError();
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.ok(err instanceof EmbeddedCredentialsRejectedError);
    assert.equal(err.name, 'EmbeddedCredentialsRejectedError');
    assert.ok(/credentials/.test(err.message));
  });

  test('TC-U1-14: UnsupportedSchemeError inherits from DeepResearchError', () => {
    const err = new UnsupportedSchemeError('Unsupported scheme ftp:');
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.ok(err instanceof UnsupportedSchemeError);
    assert.equal(err.name, 'UnsupportedSchemeError');
  });

  test('TC-U1-15: SsrfBlockedError inherits from DeepResearchError', () => {
    const err = new SsrfBlockedError('SSRF blocked destination 127.0.0.1');
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.ok(err instanceof SsrfBlockedError);
    assert.equal(err.name, 'SsrfBlockedError');
  });

  test('TC-U1-16: ResponseSizeLimitExceededError inherits from DeepResearchError', () => {
    const err = new ResponseSizeLimitExceededError();
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.ok(err instanceof ResponseSizeLimitExceededError);
    assert.equal(err.name, 'ResponseSizeLimitExceededError');
  });

  test('TC-U1-17: UnsupportedContentTypeError inherits from DeepResearchError', () => {
    const err = new UnsupportedContentTypeError('Content-Type application/pdf not supported');
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.ok(err instanceof UnsupportedContentTypeError);
    assert.equal(err.name, 'UnsupportedContentTypeError');
  });

  test('TC-U1-18: PageFetchTimeoutError inherits from DeepResearchError', () => {
    const err = new PageFetchTimeoutError('Fetch timed out after 10000ms');
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.ok(err instanceof PageFetchTimeoutError);
    assert.equal(err.name, 'PageFetchTimeoutError');
  });

  test('TC-U1-19: MaxRedirectsExceededError inherits from DeepResearchError', () => {
    const err = new MaxRedirectsExceededError();
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.ok(err instanceof MaxRedirectsExceededError);
    assert.equal(err.name, 'MaxRedirectsExceededError');
  });

  test('TC-U1-20: ResearchDeadlineExceededError inherits from DeepResearchError', () => {
    const err = new ResearchDeadlineExceededError('Global deadline 120000ms exceeded');
    assert.ok(err instanceof Error);
    assert.ok(err instanceof DeepResearchError);
    assert.ok(err instanceof ResearchDeadlineExceededError);
    assert.equal(err.name, 'ResearchDeadlineExceededError');
  });

  test('TC-U1-21: CycleExecutionAbortedError is reused directly from orchestrator without duplication', () => {
    assert.strictEqual(CycleExecutionAbortedError, OrchestratorCycleExecutionAbortedError);
    const instance = new CycleExecutionAbortedError('Aborted by caller');
    assert.ok(instance instanceof Error);
    assert.ok(instance instanceof OrchestratorCycleExecutionAbortedError);
    assert.equal(instance.name, 'CycleExecutionAbortedError');
    // CycleExecutionAbortedError belongs to OrchestratorDomainError, not DeepResearchError
    assert.equal(instance instanceof DeepResearchError, false);
  });

  // =========================================================================
  // Group 3: Domain Schemas Validation
  // =========================================================================

  test('TC-U1-22: DeepResearchInputSchema accepts valid minimal input and applies defaults', () => {
    const parsed = DeepResearchInputSchema.parse({
      query: 'AI agents marketing workflows 2026',
    });

    assert.equal(parsed.query, 'AI agents marketing workflows 2026');
    assert.equal(parsed.intent, 'GENERAL');
    assert.equal(parsed.maxDepth, 2);
    assert.equal(parsed.maxBreadth, 3);
    assert.equal(parsed.maxResults, 5);
    assert.equal(parsed.freshness, 'ALL');
    assert.equal(parsed.locale, 'en-US');
    assert.equal(parsed.mode, 'DEEP');
    assert.equal(parsed.timeoutMs, 120_000);
  });

  test('TC-U1-23: DeepResearchInputSchema accepts valid full input with overrides', () => {
    const parsed = DeepResearchInputSchema.parse({
      query: 'B2B SaaS growth tactics',
      intent: 'COMPETITOR_ANALYSIS',
      maxDepth: 1,
      maxBreadth: 2,
      timeoutMs: 60_000,
      maxResults: 10,
      allowedDomains: ['techgrowth.io', 'saasgrowth.com'],
      excludedDomains: ['spamnetwork.biz'],
      freshness: 'MONTH',
      locale: 'en-GB',
      mode: 'DEEP',
    });

    assert.equal(parsed.intent, 'COMPETITOR_ANALYSIS');
    assert.equal(parsed.maxDepth, 1);
    assert.equal(parsed.maxBreadth, 2);
    assert.equal(parsed.timeoutMs, 60_000);
    assert.equal(parsed.maxResults, 10);
    assert.deepEqual(parsed.allowedDomains, ['techgrowth.io', 'saasgrowth.com']);
    assert.equal(parsed.freshness, 'MONTH');
    assert.equal(parsed.locale, 'en-GB');
  });

  test('TC-U1-24: DeepResearchInputSchema rejects invalid queries and constraints', () => {
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'x' })); // < 2 chars
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'a'.repeat(301) })); // > 300 chars
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'valid', maxDepth: 0 })); // < 1
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'valid', maxDepth: 3 })); // > 2
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'valid', maxBreadth: 4 })); // > 3
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'valid', locale: 'INVALID_LOCALE' }));
  });

  test('TC-U1-25: Provenance enums validate permitted values and reject invalid values', () => {
    assert.equal(PublisherIndependenceSchema.parse('INDEPENDENT'), 'INDEPENDENT');
    assert.equal(PublisherIndependenceSchema.parse('COMMONLY_OWNED'), 'COMMONLY_OWNED');
    assert.equal(PublisherIndependenceSchema.parse('AFFILIATED'), 'AFFILIATED');
    assert.equal(PublisherIndependenceSchema.parse('UNKNOWN'), 'UNKNOWN');
    assert.throws(() => PublisherIndependenceSchema.parse('FOREIGN_OWNED'));

    assert.equal(SyndicationStatusSchema.parse('SYNDICATED'), 'SYNDICATED');
    assert.equal(SyndicationStatusSchema.parse('NON_SYNDICATED'), 'NON_SYNDICATED');
    assert.equal(SyndicationStatusSchema.parse('UNKNOWN'), 'UNKNOWN');
    assert.throws(() => SyndicationStatusSchema.parse('PARTIALLY_SYNDICATED'));

    assert.equal(SemanticSupportStatusSchema.parse('SUPPORTS'), 'SUPPORTS');
    assert.equal(SemanticSupportStatusSchema.parse('CONTRADICTS'), 'CONTRADICTS');
    assert.equal(SemanticSupportStatusSchema.parse('NEUTRAL'), 'NEUTRAL');
    assert.equal(SemanticSupportStatusSchema.parse('UNVERIFIED'), 'UNVERIFIED');
    assert.throws(() => SemanticSupportStatusSchema.parse('AMBIGUOUS'));
  });

  test('TC-U1-26: ExtractedArticleSchema accepts valid article payload and sets defaults', () => {
    const validHash = 'a'.repeat(64);
    const parsed = ExtractedArticleSchema.parse({
      url: 'https://example.com/research/ai-marketing',
      canonicalUrl: 'https://example.com/research/ai-marketing',
      title: 'AI Marketing Trends',
      author: 'Jane Doe',
      publishedDate: '2026-11-01T00:00:00Z',
      normalizedFullText: 'Article content paragraph 1.\n\nParagraph 2.',
      fullContentHash: validHash,
      retrievalTimestamp: '2026-11-16T12:00:00Z',
      domain: 'example.com',
      normalizedDomain: 'example.com',
    });

    assert.equal(parsed.httpStatus, 200);
    assert.equal(parsed.publisherIndependence, 'UNKNOWN');
    assert.equal(parsed.syndicationStatus, 'UNKNOWN');
    assert.equal(parsed.duplicateContentScore, undefined);
  });

  test('TC-U1-27: ExtractedArticleSchema rejects invalid hashes, URLs, and lengths', () => {
    assert.throws(() =>
      ExtractedArticleSchema.parse({
        url: 'not-a-url',
        canonicalUrl: 'https://example.com',
        title: 'Title',
        normalizedFullText: 'Text',
        fullContentHash: 'a'.repeat(64),
        retrievalTimestamp: '2026-11-16T12:00:00Z',
        domain: 'example.com',
        normalizedDomain: 'example.com',
      })
    );

    assert.throws(() =>
      ExtractedArticleSchema.parse({
        url: 'https://example.com',
        canonicalUrl: 'https://example.com',
        title: 'Title',
        normalizedFullText: 'Text',
        fullContentHash: 'invalid-hash-too-short',
        retrievalTimestamp: '2026-11-16T12:00:00Z',
        domain: 'example.com',
        normalizedDomain: 'example.com',
      })
    );

    assert.throws(() =>
      ExtractedArticleSchema.parse({
        url: 'https://example.com',
        canonicalUrl: 'https://example.com',
        title: 'Title',
        normalizedFullText: 'x'.repeat(50_001), // > 50,000 characters
        fullContentHash: 'a'.repeat(64),
        retrievalTimestamp: '2026-11-16T12:00:00Z',
        domain: 'example.com',
        normalizedDomain: 'example.com',
      })
    );
  });

  test('TC-U1-28: SynthesisClaimItemSchema validates citation offsets and hashes', () => {
    const validHash = 'b'.repeat(64);
    const parsed = SynthesisClaimItemSchema.parse({
      claim: 'Autonomous marketing loops improve ROI by 35%',
      evidenceSnippet: 'We observed a 35% ROI increase across enterprise deployments.',
      sourceUrl: 'https://example.com/case-study',
      excerptHash: validHash,
      charOffsetStart: 120,
      charOffsetEnd: 185,
      semanticSupportStatus: 'SUPPORTS',
      confidence: 0.95,
    });

    assert.equal(parsed.charOffsetStart, 120);
    assert.equal(parsed.charOffsetEnd, 185);
    assert.equal(parsed.semanticSupportStatus, 'SUPPORTS');
    assert.equal(parsed.confidence, 0.95);
  });

  test('TC-U1-29: DeepResearchSynthesisSchema accepts complete synthesis payload', () => {
    const validHash = 'c'.repeat(64);
    const parsed = DeepResearchSynthesisSchema.parse({
      topic: 'Agentic Workflows in 2026',
      executiveSummary: 'Comprehensive overview of autonomous marketing agents.',
      keyFindings: [
        {
          claim: 'Multi-agent orchestration reduces review latency.',
          evidenceSnippet: 'Latency reduced from 4 hours to 15 minutes.',
          sourceUrl: 'https://benchmark.io/agents-2026',
          excerptHash: validHash,
        },
      ],
      identifiedGaps: ['Long-term memory retention across multiple seasons'],
      followUpQueries: ['SQLite WAL long-term memory agent benchmarks'],
      sourcesCount: 1,
      synthesizedAt: '2026-11-16T12:30:00Z',
    });

    assert.equal(parsed.topic, 'Agentic Workflows in 2026');
    assert.equal(parsed.keyFindings.length, 1);
    assert.equal(parsed.keyFindings[0]?.semanticSupportStatus, 'UNVERIFIED');
    assert.equal(parsed.identifiedGaps.length, 1);
    assert.equal(parsed.followUpQueries.length, 1);
    assert.equal(parsed.sourcesCount, 1);
  });

  test('TC-U1-30: EvidenceProvenanceExtensionSchema validates optional backward-compatible fields', () => {
    const validHash = 'd'.repeat(64);
    const emptyParsed = EvidenceProvenanceExtensionSchema.parse({});
    assert.deepEqual(emptyParsed, {});

    const fullParsed = EvidenceProvenanceExtensionSchema.parse({
      excerptHash: validHash,
      canonicalUrl: 'https://example.com/article',
      charOffsetStart: 10,
      charOffsetEnd: 50,
      publisherIndependence: 'INDEPENDENT',
      syndicationStatus: 'NON_SYNDICATED',
      semanticSupportStatus: 'SUPPORTS',
      duplicateContentScore: 0.12,
    });

    assert.equal(fullParsed.excerptHash, validHash);
    assert.equal(fullParsed.publisherIndependence, 'INDEPENDENT');
    assert.equal(fullParsed.syndicationStatus, 'NON_SYNDICATED');
    assert.equal(fullParsed.semanticSupportStatus, 'SUPPORTS');
    assert.equal(fullParsed.duplicateContentScore, 0.12);
  });

  // =========================================================================
  // Group 4: Schema-Level Timeout Contract Alignment
  // =========================================================================

  test('TC-U1-31: DeepResearchInputSchema.shape.timeoutMs normalizes undefined and null to 120_000', () => {
    assert.equal(DeepResearchInputSchema.shape.timeoutMs.parse(undefined), 120_000);
    assert.equal(DeepResearchInputSchema.shape.timeoutMs.parse(null), 120_000);
    assert.equal(DeepResearchTimeoutSchema.parse(undefined), 120_000);
    assert.equal(DeepResearchTimeoutSchema.parse(null), 120_000);
  });

  test('TC-U1-32: DeepResearchInputSchema.shape.timeoutMs preserves valid positive integers up to 120_000', () => {
    assert.equal(DeepResearchInputSchema.shape.timeoutMs.parse(500), 500);
    assert.equal(DeepResearchInputSchema.shape.timeoutMs.parse(60_000), 60_000);
    assert.equal(DeepResearchInputSchema.shape.timeoutMs.parse(120_000), 120_000);
  });

  test('TC-U1-33: DeepResearchInputSchema.shape.timeoutMs clamps positive integers above 120_000 to 120_000', () => {
    assert.equal(DeepResearchInputSchema.shape.timeoutMs.parse(120_001), 120_000);
    assert.equal(DeepResearchInputSchema.shape.timeoutMs.parse(180_000), 120_000);
    assert.equal(DeepResearchInputSchema.shape.timeoutMs.parse(1_000_000), 120_000);
  });

  test('TC-U1-34: DeepResearchInputSchema.shape.timeoutMs rejects non-positive numbers (0, -10)', () => {
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse(0));
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse(-10));
  });

  test('TC-U1-35: DeepResearchInputSchema.shape.timeoutMs rejects positive fractions (0.5, 100.25)', () => {
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse(0.5));
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse(100.25));
  });

  test('TC-U1-36: DeepResearchInputSchema.shape.timeoutMs rejects NaN, Infinity, -Infinity, strings, and booleans', () => {
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse(NaN));
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse(Infinity));
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse(-Infinity));
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse('120000'));
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse(true));
    assert.throws(() => DeepResearchInputSchema.shape.timeoutMs.parse({}));
  });

  test('TC-U1-37: DeepResearchInputSchema object-level parsing verifies full timeoutMs matrix', () => {
    // 1. undefined (omitted) -> 120000
    assert.equal(DeepResearchInputSchema.parse({ query: 'test query' }).timeoutMs, 120_000);
    assert.equal(DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: undefined }).timeoutMs, 120_000);

    // 2. null -> 120000
    assert.equal(DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: null }).timeoutMs, 120_000);

    // 3. 500 -> 500
    assert.equal(DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: 500 }).timeoutMs, 500);

    // 4. 60000 -> 60000
    assert.equal(DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: 60_000 }).timeoutMs, 60_000);

    // 5. 120000 -> 120000
    assert.equal(DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: 120_000 }).timeoutMs, 120_000);

    // 6. 120001 -> 120000 (clamped)
    assert.equal(DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: 120_001 }).timeoutMs, 120_000);

    // 7. 180000 -> 120000 (clamped)
    assert.equal(DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: 180_000 }).timeoutMs, 120_000);

    // 8. 0 -> Reject
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: 0 }));

    // 9. -10 -> Reject
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: -10 }));

    // 10. 0.5 -> Reject
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: 0.5 }));

    // 11. 100.25 -> Reject
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: 100.25 }));

    // 12. NaN -> Reject
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: NaN }));

    // 13. Infinity -> Reject
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: Infinity }));

    // 14. "120000" -> Reject
    assert.throws(() => DeepResearchInputSchema.parse({ query: 'test query', timeoutMs: '120000' }));
  });

  return { success: passed === total, passed, total };
}

// Support direct execution via tsx
if (
  process.argv[1] &&
  (process.argv[1].endsWith('test-step71-unit1.ts') || process.argv[1].endsWith('test-step71-unit1.js'))
) {
  runStep71Unit1Tests()
    .then((results) => {
      console.log(`\n========================================`);
      console.log(`Step 71 Unit 1 Tests: ${results.passed}/${results.total} passed`);
      console.log(`========================================\n`);
      if (!results.success) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
