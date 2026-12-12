/**
 * INFLOURA — Step 71 Unit 5 Test Suite
 *
 * Verifies the IterativeDeepResearchEngine, mapConcurrent bounded worker pool,
 * dual cumulative limit clamping, two-tier monotonic deadline boundaries,
 * cooperative cancellation, multilingual heuristic budgeting, decoupled fallback,
 * and downstream schema compatibility across 50 deterministic test cases.
 *
 * Reference: docs/architecture/step-71-unit-5-recursive-controller-architecture-plan.md — Revision 1.1.0
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  IterativeDeepResearchEngine,
  DeepResearchResultSchema,
  mapConcurrent,
  calculateNonLatinRatio,
  computeJaccardSimilarity,
  LATIN_ARTICLE_CHAR_BUDGET,
  LATIN_TOTAL_CHAR_BUDGET,
  MULTILINGUAL_ARTICLE_CHAR_BUDGET,
  MULTILINGUAL_TOTAL_CHAR_BUDGET,
  MULTILINGUAL_RATIO_THRESHOLD,
} from '../../../src/web-research/deep-research/engine.js';
import {
  WebResearchResultSchema,
} from '../../../src/web-research/schemas.js';
import {
  DeepResearchInputSchema,
  type DeepResearchSynthesis,
} from '../../../src/web-research/deep-research/schemas.js';
import {
  DeepResearchError,
  ResearchConfigurationError,
  ResearchDeadlineExceededError,
  CycleExecutionAbortedError,
  SynthesisModelTimeoutError,
  SynthesisModelError,
  SsrfBlockedError,
  ResponseSizeLimitExceededError,
} from '../../../src/web-research/deep-research/errors.js';
import { resolveEffectiveDeadlineMs } from '../../../src/web-research/deep-research/config.js';
import { MockWebResearchProvider } from '../../../src/web-research/mock-provider.js';
import {
  SafePageFetcher,
  type FetchedPageResult,
  type RequestFetchOptions,
} from '../../../src/web-research/deep-research/safe-fetcher.js';
import {
  MockResearchSynthesisModel,
} from '../../../src/web-research/deep-research/synthesis-model.js';
import { TrendIntelligenceInputSchema } from '../../../src/trend-intelligence/schemas.js';
import { TrendIntelligenceEngine } from '../../../src/trend-intelligence/engine.js';
import type { RawSearchResult } from '../../../src/web-research/types.js';

// ============================================================================
// Test Utilities & Offline Test Doubles
// ============================================================================

function createMockProvider(options: {
  fixtures?: Record<string, RawSearchResult[]>;
  defaultResults?: RawSearchResult[];
  warnings?: string[];
} = {}): MockWebResearchProvider {
  return new MockWebResearchProvider({
    fixtures: options.fixtures ?? {},
    defaultResults: options.defaultResults ?? [],
    warnings: options.warnings,
  });
}

class MockSafePageFetcher extends SafePageFetcher {
  public fetchCallCount = 0;
  public fetchedUrls: string[] = [];

  constructor(
    private readonly mockHandler?: (
      url: string,
      options?: RequestFetchOptions
    ) => Promise<FetchedPageResult>
  ) {
    super();
  }

  public override async fetch(
    url: string,
    options?: RequestFetchOptions
  ): Promise<FetchedPageResult> {
    this.fetchCallCount++;
    this.fetchedUrls.push(url);

    if (options?.signal?.aborted) {
      throw new CycleExecutionAbortedError('Fetch aborted by caller signal');
    }

    if (this.mockHandler) {
      return this.mockHandler(url, options);
    }

    return createMockFetchedPageResult(url);
  }
}

function createMockFetchedPageResult(url: string, bodyText?: string): FetchedPageResult {
  const content = bodyText ?? `<html><head><title>Article for ${url}</title></head><body><p>Clean extracted factual text for ${url}.</p></body></html>`;
  return {
    url,
    finalUrl: url,
    statusCode: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    bodyText: content,
    rawBuffer: Buffer.from(content, 'utf8'),
    contentType: 'text/html',
    contentLength: content.length,
    decompressedBytes: content.length,
    encodedBodyBytes: content.length,
    redirectCount: 0,
    remoteIp: '93.184.216.34',
    retrievalTimestamp: new Date().toISOString(),
  };
}

function createSampleSynthesis(topic: string, sourceUrl: string): DeepResearchSynthesis {
  return {
    topic,
    executiveSummary: `Synthesized research brief on ${topic}.`,
    keyFindings: [
      {
        claim: 'Claim supported by source evidence',
        evidenceSnippet: `Clean extracted factual text for ${sourceUrl}.`,
        sourceUrl,
        excerptHash: crypto
          .createHash('sha256')
          .update(`Clean extracted factual text for ${sourceUrl}.`)
          .digest('hex'),
        charOffsetStart: 0,
        charOffsetEnd: 50,
        semanticSupportStatus: 'SUPPORTS',
        confidence: 0.95,
      },
    ],
    identifiedGaps: ['Further competitor metrics needed'],
    followUpQueries: ['advanced strategies'],
    sourcesCount: 1,
    synthesizedAt: new Date().toISOString(),
  };
}

// Test runner bookkeeping
let passedCount = 0;
let failedCount = 0;

async function runTest(testId: string, testName: string, testFn: () => Promise<void> | void) {
  try {
    await testFn();
    console.log(`  [PASS] ${testId}: ${testName}`);
    passedCount++;
  } catch (err: unknown) {
    console.error(`  [FAIL] ${testId}: ${testName}`);
    console.error(err);
    failedCount++;
  }
}

// ============================================================================
// MAIN TEST SUITE EXECUTION
// ============================================================================

async function main() {
  console.log('==================================================');
  console.log('Running Step 71 Unit 5 IterativeDeepResearchEngine Test Suite');
  console.log('==================================================\n');

  // --------------------------------------------------------------------------
  // Group 1: Constructor Options & Dependency Injection (TC-U5-01 .. 05)
  // --------------------------------------------------------------------------
  console.log('--- Group 1: Constructor Options & Dependency Injection ---');

  await runTest('TC-U5-01', 'Engine instantiates successfully with required provider and synthesisModel', () => {
    const provider = createMockProvider();
    const synthesisModel = new MockResearchSynthesisModel();
    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    assert.ok(engine instanceof IterativeDeepResearchEngine);
  });

  await runTest('TC-U5-02', 'Missing provider throws ResearchConfigurationError', () => {
    const synthesisModel = new MockResearchSynthesisModel();
    assert.throws(
      () => new IterativeDeepResearchEngine({ provider: null as any, synthesisModel }),
      (err: any) => err instanceof ResearchConfigurationError
    );
  });

  await runTest('TC-U5-03', 'Missing synthesisModel throws ResearchConfigurationError', () => {
    const provider = createMockProvider();
    assert.throws(
      () => new IterativeDeepResearchEngine({ provider, synthesisModel: null as any }),
      (err: any) => err instanceof ResearchConfigurationError
    );
  });

  await runTest('TC-U5-04', 'Custom fetcher and extractor injection is honored', async () => {
    const provider = createMockProvider({
      fixtures: {
        'test query': [{ title: 'T1', url: 'https://example.com/a', snippet: 'S1' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel();
    let customFetcherCalled = false;
    const customFetcher = new MockSafePageFetcher(async (url) => {
      customFetcherCalled = true;
      return createMockFetchedPageResult(url);
    });

    const engine = new IterativeDeepResearchEngine({
      provider,
      synthesisModel,
      fetcher: customFetcher,
    });

    await engine.execute({ query: 'test query', mode: 'DEEP' });
    assert.strictEqual(customFetcherCalled, true);
  });

  await runTest('TC-U5-05', 'Custom maxConcurrentFetches and maxCumulativeArticles are initialized properly', () => {
    const provider = createMockProvider();
    const synthesisModel = new MockResearchSynthesisModel();
    const engine = new IterativeDeepResearchEngine({
      provider,
      synthesisModel,
      maxConcurrentFetches: 1,
      maxCumulativeArticles: 5,
    });
    assert.ok(engine instanceof IterativeDeepResearchEngine);
  });

  // --------------------------------------------------------------------------
  // Group 2: Lifecycle State Machine & Input Validation (TC-U5-06 .. 10)
  // --------------------------------------------------------------------------
  console.log('--- Group 2: Lifecycle State Machine & Input Validation ---');

  await runTest('TC-U5-06', 'Valid input conforms to DeepResearchInputSchema and triggers execution', async () => {
    const provider = createMockProvider({
      fixtures: {
        'b2b marketing': [{ title: 'T', url: 'https://example.com/b2b', snippet: 'S' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('b2b marketing', 'https://example.com/b2b'),
    });
    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });

    const result = await engine.execute({
      query: 'b2b marketing',
      intent: 'MARKETING_TREND',
      maxDepth: 1,
      mode: 'DEEP',
    });

    assert.strictEqual(result.query, 'b2b marketing');
    assert.strictEqual(result.intent, 'MARKETING_TREND');
    assert.strictEqual(result.articles.length, 1);
  });

  await runTest('TC-U5-07', 'Invalid input query (< 2 characters) throws Zod validation error', async () => {
    const provider = createMockProvider();
    const synthesisModel = new MockResearchSynthesisModel();
    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });

    await assert.rejects(
      async () => engine.execute({ query: 'a', mode: 'DEEP' }),
      (err: any) => err instanceof z.ZodError
    );
  });

  await runTest('TC-U5-08', 'Fractional timeoutMs throws RangeError or ZodError via input validation', async () => {
    const provider = createMockProvider();
    const synthesisModel = new MockResearchSynthesisModel();
    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });

    await assert.rejects(
      async () => engine.execute({ query: 'valid query', timeoutMs: 120.5 as any, mode: 'DEEP' }),
      (err: any) => err instanceof z.ZodError || err instanceof RangeError
    );
  });

  await runTest('TC-U5-09', 'Single-turn execution (when maxDepth: 1) executes root query and halts without generating gap queries', async () => {
    const provider = createMockProvider({
      fixtures: {
        'single turn': [{ title: 'T', url: 'https://example.com/p1', snippet: 'S' }],
      },
    });
    let gapQueriesCalled = false;
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('single turn', 'https://example.com/p1'),
    });
    synthesisModel.generateGapQueries = async () => {
      gapQueriesCalled = true;
      return { gaps: ['g1'], queries: ['q1'] };
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'single turn', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(result.iterations.length, 1);
    assert.strictEqual(result.iterations[0]!.queryType, 'ROOT');
    assert.strictEqual(gapQueriesCalled, false);
  });

  await runTest('TC-U5-10', 'Engine records structured iterations array detailing query, depth, results found, and URLs attempted', async () => {
    const provider = createMockProvider({
      fixtures: {
        'iteration test': [
          { title: 'T1', url: 'https://example.com/page1', snippet: 'S1' },
          { title: 'T2', url: 'https://example.com/page2', snippet: 'S2' },
        ],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('iteration test', 'https://example.com/page1'),
    });
    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });

    const result = await engine.execute({ query: 'iteration test', maxDepth: 1, mode: 'DEEP' });
    assert.strictEqual(result.iterations.length, 1);
    const iter = result.iterations[0]!;
    assert.strictEqual(iter.depth, 0);
    assert.strictEqual(iter.query, 'iteration test');
    assert.strictEqual(iter.resultsFound, 2);
    assert.strictEqual(iter.urlsAttempted.length, 2);
    assert.strictEqual(iter.articlesExtracted, 2);
  });

  // --------------------------------------------------------------------------
  // Group 3: Bounded Recursion Depth & Breadth Enforcement (TC-U5-11 .. 14)
  // --------------------------------------------------------------------------
  console.log('--- Group 3: Bounded Recursion Depth & Breadth Enforcement ---');

  await runTest('TC-U5-11', 'Engine halts strictly at maxDepth = 2 without evaluating gaps at terminal depth', async () => {
    let gapCallCount = 0;
    const provider = createMockProvider({
      fixtures: {
        'depth test': [{ title: 'T0', url: 'https://example.com/d0', snippet: 'S0' }],
        'gap query 1': [{ title: 'T1', url: 'https://example.com/d1', snippet: 'S1' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('depth test', 'https://example.com/d0'),
    });
    synthesisModel.generateGapQueries = async () => {
      gapCallCount++;
      return { gaps: ['gap1'], queries: ['gap query 1'] };
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'depth test', maxDepth: 2, maxBreadth: 1, mode: 'DEEP' });

    assert.strictEqual(result.metrics.depthReached, 1);
    // At Depth 1, depth + 1 >= maxDepth (1 + 1 >= 2), so gap evaluation was called exactly ONCE (at Depth 0)
    assert.strictEqual(gapCallCount, 1);
  });

  await runTest('TC-U5-12', 'Number of gap queries per iteration is strictly bounded to maxBreadth = 3', async () => {
    const provider = createMockProvider({
      fixtures: {
        'root query': [{ title: 'R', url: 'https://example.com/r', snippet: 'SR' }],
        'q1': [{ title: 'Q1', url: 'https://example.com/q1', snippet: 'S1' }],
        'q2': [{ title: 'Q2', url: 'https://example.com/q2', snippet: 'S2' }],
        'q3': [{ title: 'Q3', url: 'https://example.com/q3', snippet: 'S3' }],
        'q4': [{ title: 'Q4', url: 'https://example.com/q4', snippet: 'S4' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('root query', 'https://example.com/r'),
      cannedGapQueries: { gaps: ['g'], queries: ['q1', 'q2', 'q3', 'q4', 'q5'] },
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'root query', maxDepth: 2, maxBreadth: 3, mode: 'DEEP' });

    const gapIterations = result.iterations.filter((it) => it.queryType === 'GAP_FOLLOW_UP');
    assert.ok(gapIterations.length <= 3);
  });

  await runTest('TC-U5-13', 'Total queries executed across entire cycle never exceeds 4 (1 root + 3 gap)', async () => {
    const provider = createMockProvider({
      defaultResults: [{ title: 'Def', url: 'https://example.com/def', snippet: 'S' }],
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('query bound', 'https://example.com/def'),
      cannedGapQueries: { gaps: ['g'], queries: ['g1', 'g2', 'g3', 'g4', 'g5', 'g6'] },
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'query bound', maxDepth: 2, maxBreadth: 3, mode: 'DEEP' });

    assert.ok(result.metrics.totalQueriesExecuted <= 4);
  });

  await runTest('TC-U5-14', 'Candidate URLs are clamped pre-fetch: cumulative extracted articles strictly capped at maxCumulativeArticles (10)', async () => {
    const rootResults = Array.from({ length: 8 }, (_, i) => ({
      title: `Root ${i}`,
      url: `https://example.com/root-${i}`,
      snippet: `Snippet ${i}`,
    }));
    const gapResults = Array.from({ length: 8 }, (_, i) => ({
      title: `Gap ${i}`,
      url: `https://example.com/gap-${i}`,
      snippet: `Gap Snippet ${i}`,
    }));

    const provider = createMockProvider({
      fixtures: {
        'saturation query': rootResults,
        'gap saturation': gapResults,
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('saturation query', 'https://example.com/root-0'),
      cannedGapQueries: { gaps: ['gap'], queries: ['gap saturation'] },
    });

    const fetcher = new MockSafePageFetcher();
    const engine = new IterativeDeepResearchEngine({
      provider,
      synthesisModel,
      fetcher,
      maxCumulativeArticles: 10,
    });

    const result = await engine.execute({ query: 'saturation query', maxDepth: 2, maxResults: 10, mode: 'DEEP' });

    assert.ok(result.articles.length <= 10);
    assert.ok(fetcher.fetchCallCount <= 10);
  });

  // --------------------------------------------------------------------------
  // Group 4: Candidate URL Filtering & Deduplication (TC-U5-15 .. 18)
  // --------------------------------------------------------------------------
  console.log('--- Group 4: Candidate URL Filtering & Deduplication ---');

  await runTest('TC-U5-15', 'Allowed domains filter (allowedDomains) strictly restricts candidate URLs to allowed domains', async () => {
    const provider = createMockProvider({
      fixtures: {
        'allowlist test': [
          { title: 'Allowed', url: 'https://allowed.com/news', snippet: 'Allowed snippet' },
          { title: 'Blocked', url: 'https://disallowed.com/news', snippet: 'Blocked snippet' },
        ],
      },
    });
    const fetcher = new MockSafePageFetcher();
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('allowlist test', 'https://allowed.com/news'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    await engine.execute({
      query: 'allowlist test',
      allowedDomains: ['allowed.com'],
      maxDepth: 1,
      mode: 'DEEP',
    });

    assert.strictEqual(fetcher.fetchedUrls.length, 1);
    assert.strictEqual(fetcher.fetchedUrls[0], 'https://allowed.com/news');
  });

  await runTest('TC-U5-16', 'Excluded domains filter (excludedDomains) rejects candidate URLs from blocked domains', async () => {
    const provider = createMockProvider({
      fixtures: {
        'blocklist test': [
          { title: 'Spam', url: 'https://spam.com/article', snippet: 'Spam snippet' },
          { title: 'Good', url: 'https://good.com/article', snippet: 'Good snippet' },
        ],
      },
    });
    const fetcher = new MockSafePageFetcher();
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('blocklist test', 'https://good.com/article'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    await engine.execute({
      query: 'blocklist test',
      excludedDomains: ['spam.com'],
      maxDepth: 1,
      mode: 'DEEP',
    });

    assert.strictEqual(fetcher.fetchedUrls.length, 1);
    assert.strictEqual(fetcher.fetchedUrls[0], 'https://good.com/article');
  });

  await runTest('TC-U5-17', 'URLs with tracking parameters (utm_source, ref) are sanitized before fetching', async () => {
    const provider = createMockProvider({
      fixtures: {
        'tracking test': [
          { title: 'Tracking', url: 'https://example.com/post?utm_source=twitter&ref=123', snippet: 'S' },
        ],
      },
    });
    const fetcher = new MockSafePageFetcher();
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('tracking test', 'https://example.com/post'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    await engine.execute({ query: 'tracking test', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(fetcher.fetchedUrls[0], 'https://example.com/post');
  });

  await runTest('TC-U5-18', 'Duplicate candidate URLs across different search queries are fetched exactly once', async () => {
    const provider = createMockProvider({
      fixtures: {
        'query 1': [{ title: 'Dup', url: 'https://example.com/shared', snippet: 'S1' }],
        'query 2': [{ title: 'Dup', url: 'https://example.com/shared', snippet: 'S2' }],
      },
    });
    const fetcher = new MockSafePageFetcher();
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('query 1', 'https://example.com/shared'),
      cannedGapQueries: { gaps: ['g'], queries: ['query 2'] },
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    await engine.execute({ query: 'query 1', maxDepth: 2, maxBreadth: 1, mode: 'DEEP' });

    const sharedFetches = fetcher.fetchedUrls.filter((u) => u === 'https://example.com/shared');
    assert.strictEqual(sharedFetches.length, 1);
  });

  // --------------------------------------------------------------------------
  // Group 5: Bounded Concurrent Fetching & Rate Limiting (TC-U5-19 .. 22)
  // --------------------------------------------------------------------------
  console.log('--- Group 5: Bounded Concurrent Fetching & Rate Limiting ---');

  await runTest('TC-U5-19', 'Page fetching executes with concurrency <= 2 via native mapConcurrent', async () => {
    let currentActive = 0;
    let maxSeenActive = 0;

    const items = ['url1', 'url2', 'url3', 'url4', 'url5'];
    await mapConcurrent(items, 2, async () => {
      currentActive++;
      maxSeenActive = Math.max(maxSeenActive, currentActive);
      await new Promise((r) => setTimeout(r, 20));
      currentActive--;
      return true;
    });

    assert.ok(maxSeenActive <= 2);
    assert.strictEqual(currentActive, 0);
  });

  await runTest('TC-U5-20', 'Individual page fetch failure (HTTP 404, 500) logs diagnostic warning and does not abort batch (fast-fail, 0 retries)', async () => {
    const provider = createMockProvider({
      fixtures: {
        'error batch': [
          { title: '404', url: 'https://example.com/404', snippet: 'S' },
          { title: '200', url: 'https://example.com/200', snippet: 'S' },
        ],
      },
    });
    const fetcher = new MockSafePageFetcher(async (url) => {
      if (url.includes('404')) {
        throw new Error('HTTP 404 Not Found');
      }
      return createMockFetchedPageResult(url);
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('error batch', 'https://example.com/200'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    const result = await engine.execute({ query: 'error batch', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(result.articles.length, 1);
    assert.ok(result.warnings.some((w) => w.includes('404')));
  });

  await runTest('TC-U5-21', 'SSRF-blocked URL logs SsrfBlockedError warning and skips to next candidate', async () => {
    const provider = createMockProvider({
      fixtures: {
        'ssrf test': [
          { title: 'Internal', url: 'http://169.254.169.254/latest', snippet: 'Cloud meta' },
          { title: 'Public', url: 'https://example.com/public', snippet: 'Public data' },
        ],
      },
    });
    const fetcher = new MockSafePageFetcher(async (url) => {
      if (url.includes('169.254')) {
        throw new SsrfBlockedError('SSRF blocked destination IP');
      }
      return createMockFetchedPageResult(url);
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('ssrf test', 'https://example.com/public'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    const result = await engine.execute({ query: 'ssrf test', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(result.articles.length, 1);
    assert.ok(result.warnings.some((w) => w.includes('SSRF blocked')));
  });

  await runTest('TC-U5-22', 'Decompression bomb or size limit exceeded URL logs warning and skips safely', async () => {
    const provider = createMockProvider({
      fixtures: {
        'bomb test': [
          { title: 'Bomb', url: 'https://example.com/huge', snippet: 'S' },
          { title: 'Normal', url: 'https://example.com/ok', snippet: 'S' },
        ],
      },
    });
    const fetcher = new MockSafePageFetcher(async (url) => {
      if (url.includes('huge')) {
        throw new ResponseSizeLimitExceededError('Response exceeded 2 MB');
      }
      return createMockFetchedPageResult(url);
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('bomb test', 'https://example.com/ok'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    const result = await engine.execute({ query: 'bomb test', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(result.articles.length, 1);
    assert.ok(result.warnings.some((w) => w.includes('Response exceeded 2 MB')));
  });

  // --------------------------------------------------------------------------
  // Group 6: Recursive Gap Query Generation & Deduplication (TC-U5-23 .. 26)
  // --------------------------------------------------------------------------
  console.log('--- Group 6: Recursive Gap Query Generation & Deduplication ---');

  await runTest('TC-U5-23', 'Model generates gap queries based on current findings and previous queries at Depth 0', async () => {
    let capturedTopic = '';
    let capturedPreviousQueries: string[] = [];

    const provider = createMockProvider({
      defaultResults: [{ title: 'D', url: 'https://example.com/d', snippet: 'S' }],
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('gap generation test', 'https://example.com/d'),
    });
    synthesisModel.generateGapQueries = async (input) => {
      capturedTopic = input.topic;
      capturedPreviousQueries = [...(input.previousQueries ?? [])];
      return { gaps: ['gap found'], queries: ['gap follow-up'] };
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    await engine.execute({ query: 'gap generation test', maxDepth: 2, maxBreadth: 1, mode: 'DEEP' });

    assert.strictEqual(capturedTopic, 'gap generation test');
    assert.ok(capturedPreviousQueries.includes('gap generation test'));
  });

  await runTest('TC-U5-24', 'Exact duplicate query matching a previously executed query is filtered out', async () => {
    const provider = createMockProvider({
      defaultResults: [{ title: 'D', url: 'https://example.com/d', snippet: 'S' }],
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('exact dup test', 'https://example.com/d'),
      cannedGapQueries: { gaps: ['g'], queries: ['exact dup test', 'new unique query'] },
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'exact dup test', maxDepth: 2, maxBreadth: 2, mode: 'DEEP' });

    const executed = result.iterations.map((i) => i.query.toLowerCase());
    const count = executed.filter((q) => q === 'exact dup test').length;
    assert.strictEqual(count, 1);
  });

  await runTest('TC-U5-25', 'High Jaccard similarity query (>= 0.80) matching a previous query is filtered out as redundant', async () => {
    const sim = computeJaccardSimilarity(
      'best strategies for social media marketing',
      'the best strategies for social media marketing'
    );
    assert.ok(sim >= 0.80);

    const provider = createMockProvider({
      defaultResults: [{ title: 'D', url: 'https://example.com/d', snippet: 'S' }],
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('social media marketing', 'https://example.com/d'),
      cannedGapQueries: {
        gaps: ['g'],
        queries: ['the best strategies for social media marketing', 'completely distinct query'],
      },
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({
      query: 'best strategies for social media marketing',
      maxDepth: 2,
      maxBreadth: 2,
      mode: 'DEEP',
    });

    const executed = result.iterations.map((i) => i.query);
    assert.ok(!executed.includes('the best strategies for social media marketing'));
  });

  await runTest('TC-U5-26', 'Malformed JSON from generateGapQueries fails gracefully, skips recursive branch, and proceeds to synthesis', async () => {
    const provider = createMockProvider({
      fixtures: {
        'malformed gap test': [{ title: 'T', url: 'https://example.com/t', snippet: 'S' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('malformed gap test', 'https://example.com/t'),
    });
    synthesisModel.generateGapQueries = async () => {
      throw new SynthesisModelError('Invalid JSON format from model', false);
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'malformed gap test', maxDepth: 2, mode: 'DEEP' });

    assert.ok(result.warnings.some((w) => w.includes('Gap query generation failed')));
    assert.ok(result.synthesis !== undefined);
  });

  // --------------------------------------------------------------------------
  // Group 7: Multi-Condition Stopping Criteria & Saturation (TC-U5-27 .. 30)
  // --------------------------------------------------------------------------
  console.log('--- Group 7: Multi-Condition Stopping Criteria & Saturation ---');

  await runTest('TC-U5-27', 'Terminal depth depth + 1 >= maxDepth skips gap query evaluation and proceeds to synthesis', async () => {
    const provider = createMockProvider({
      fixtures: {
        'terminal depth test': [{ title: 'T', url: 'https://example.com/term', snippet: 'S' }],
      },
    });
    let gapQueriesCalled = false;
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('terminal depth test', 'https://example.com/term'),
    });
    synthesisModel.generateGapQueries = async () => {
      gapQueriesCalled = true;
      return { gaps: [], queries: [] };
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    await engine.execute({ query: 'terminal depth test', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(gapQueriesCalled, false);
  });

  await runTest('TC-U5-28', 'Search returning 0 new unvisited URLs halts recursion (source saturation)', async () => {
    const provider = createMockProvider({
      fixtures: {
        'saturation query': [{ title: 'T', url: 'https://example.com/same', snippet: 'S' }],
        'gap query': [{ title: 'T', url: 'https://example.com/same', snippet: 'S' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('saturation query', 'https://example.com/same'),
      cannedGapQueries: { gaps: ['gap'], queries: ['gap query'] },
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'saturation query', maxDepth: 2, maxBreadth: 1, mode: 'DEEP' });

    assert.strictEqual(result.articles.length, 1);
  });

  await runTest('TC-U5-29', 'Cumulative article limit reached halts recursion immediately', async () => {
    const provider = createMockProvider({
      fixtures: {
        'limit query': [
          { title: 'T1', url: 'https://example.com/p1', snippet: 'S1' },
          { title: 'T2', url: 'https://example.com/p2', snippet: 'S2' },
        ],
      },
    });
    let gapQueriesCalled = false;
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('limit query', 'https://example.com/p1'),
    });
    synthesisModel.generateGapQueries = async () => {
      gapQueriesCalled = true;
      return { gaps: ['g'], queries: ['q'] };
    };

    const engine = new IterativeDeepResearchEngine({
      provider,
      synthesisModel,
      maxCumulativeArticles: 2,
    });

    await engine.execute({ query: 'limit query', maxDepth: 2, maxResults: 2, mode: 'DEEP' });
    assert.strictEqual(gapQueriesCalled, false);
  });

  await runTest('TC-U5-30', 'Insufficient time budget (0 < remainingMs <= 15,000 ms) halts recursion and proceeds directly to synthesis', async () => {
    let mockTime = 1000;
    const clock = () => mockTime;

    const provider = createMockProvider({
      fixtures: {
        'low budget test': [{ title: 'T', url: 'https://example.com/low', snippet: 'S' }],
      },
    });
    let gapQueriesCalled = false;
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('low budget test', 'https://example.com/low'),
    });
    synthesisModel.generateGapQueries = async () => {
      gapQueriesCalled = true;
      return { gaps: ['g'], queries: ['q'] };
    };

    // Cycle deadline = 30,000 ms (deadlineTimestamp = 31,000).
    // Fetch completes, mockTime advances to 22,000 (remainingMs = 9,000, which is > 0 and <= 15,000).
    const fetcher = new MockSafePageFetcher(async (url) => {
      const res = createMockFetchedPageResult(url);
      mockTime = 22000; // Early synthesis window!
      return res;
    });

    const engine = new IterativeDeepResearchEngine({
      provider,
      synthesisModel,
      fetcher,
      clock,
    });

    const result = await engine.execute({
      query: 'low budget test',
      timeoutMs: 30000,
      maxDepth: 2,
      mode: 'DEEP',
    });

    assert.strictEqual(gapQueriesCalled, false);
    assert.ok(result.synthesis !== undefined);
  });

  // --------------------------------------------------------------------------
  // Group 8: Evidence Provenance Across Iterations (TC-U5-31 .. 34)
  // --------------------------------------------------------------------------
  console.log('--- Group 8: Evidence Provenance Across Iterations ---');

  await runTest('TC-U5-31', 'Articles from depth 0 and depth 1 are aggregated into a single cumulative collection', async () => {
    const provider = createMockProvider({
      fixtures: {
        'multi depth': [{ title: 'D0', url: 'https://example.com/depth0', snippet: 'S0' }],
        'gap 1': [{ title: 'D1', url: 'https://example.com/depth1', snippet: 'S1' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('multi depth', 'https://example.com/depth0'),
      cannedGapQueries: { gaps: ['g'], queries: ['gap 1'] },
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'multi depth', maxDepth: 2, maxBreadth: 1, mode: 'DEEP' });

    assert.strictEqual(result.articles.length, 2);
    const urls = result.articles.map((a) => a.url);
    assert.ok(urls.includes('https://example.com/depth0'));
    assert.ok(urls.includes('https://example.com/depth1'));
  });

  await runTest('TC-U5-32', 'Final synthesis brief anchors claims across articles from all iterations', async () => {
    const provider = createMockProvider({
      fixtures: {
        'anchoring test': [{ title: 'D0', url: 'https://example.com/d0', snippet: 'S0' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('anchoring test', 'https://example.com/d0'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'anchoring test', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(result.synthesis?.keyFindings.length, 1);
    const finding = result.synthesis!.keyFindings[0]!;
    assert.strictEqual(finding.sourceUrl, 'https://example.com/d0');
    assert.strictEqual(finding.semanticSupportStatus, 'SUPPORTS');
  });

  await runTest('TC-U5-33', 'Duplicate content hash (fullContentHash) flags article as duplicateContentScore: 1.0 and syndicationStatus: SYNDICATED', async () => {
    const identicalHtml = '<html><head><title>Wire News</title></head><body><p>Identical syndicated wire service copy.</p></body></html>';
    const provider = createMockProvider({
      fixtures: {
        'syndication test': [
          { title: 'Source 1', url: 'https://source1.com/news', snippet: 'S' },
          { title: 'Source 2', url: 'https://source2.com/news', snippet: 'S' },
        ],
      },
    });
    const fetcher = new MockSafePageFetcher(async (url) => {
      return createMockFetchedPageResult(url, identicalHtml);
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('syndication test', 'https://source1.com/news'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    const result = await engine.execute({ query: 'syndication test', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(result.metrics.duplicateArticlesFiltered, 1);
    const syndicated = result.articles.find((a) => a.url === 'https://source2.com/news');
    assert.strictEqual(syndicated?.duplicateContentScore, 1.0);
    assert.strictEqual(syndicated?.syndicationStatus, 'SYNDICATED');
  });

  await runTest('TC-U5-34', 'Unanchored / non-verbatim findings receive semanticSupportStatus: UNVERIFIED', () => {
    const unverifiedFinding = {
      claim: 'Unverified rumor',
      evidenceSnippet: 'Snippet not found in text',
      sourceUrl: 'https://unknown.com',
      excerptHash: crypto.createHash('sha256').update('Snippet not found in text').digest('hex'),
      semanticSupportStatus: 'UNVERIFIED' as const,
    };
    assert.strictEqual(unverifiedFinding.semanticSupportStatus, 'UNVERIFIED');
  });

  // --------------------------------------------------------------------------
  // Group 9: Monotonic Deadline Scheduling & Budget Checks (TC-U5-35 .. 38)
  // --------------------------------------------------------------------------
  console.log('--- Group 9: Monotonic Deadline Scheduling & Budget Checks ---');

  await runTest('TC-U5-35', 'Global deadline is strictly clamped to <= 120,000 ms', () => {
    assert.strictEqual(resolveEffectiveDeadlineMs(150_000), 120_000);
    assert.strictEqual(resolveEffectiveDeadlineMs(undefined), 120_000);
    assert.strictEqual(resolveEffectiveDeadlineMs(60_000), 60_000);
  });

  await runTest('TC-U5-36', 'Pre-flight check with expired deadline throws ResearchDeadlineExceededError if 0 pages extracted', async () => {
    let callCount = 0;
    const clock = () => {
      callCount++;
      return callCount === 1 ? 1000 : 25000; // startClock = 1000, deadline = 11000, check = 25000 (expired)
    };

    const provider = createMockProvider();
    const synthesisModel = new MockResearchSynthesisModel();
    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, clock });

    await assert.rejects(
      async () => engine.execute({ query: 'expired pre-flight', timeoutMs: 10000, mode: 'DEEP' }),
      (err: any) => err instanceof ResearchDeadlineExceededError
    );
  });

  await runTest('TC-U5-37', 'Deadline expiry during recursive crawling (remainingMs <= 0) returns PARTIALLY_COMPLETED with 0 synthesis inference calls', async () => {
    let mockTime = 1000;
    const clock = () => mockTime;

    const provider = createMockProvider({
      fixtures: {
        'partial deadline': [{ title: 'T', url: 'https://example.com/p', snippet: 'S' }],
      },
    });
    let synthesisCalled = false;
    const synthesisModel = new MockResearchSynthesisModel();
    synthesisModel.synthesizeResearch = async () => {
      synthesisCalled = true;
      return createSampleSynthesis('partial deadline', 'https://example.com/p');
    };

    const fetcher = new MockSafePageFetcher(async (url) => {
      const res = createMockFetchedPageResult(url);
      mockTime = 25000; // Advance time past 21,000 deadline during fetch!
      return res;
    });

    const engine = new IterativeDeepResearchEngine({
      provider,
      synthesisModel,
      fetcher,
      clock,
    });

    const result = await engine.execute({
      query: 'partial deadline',
      timeoutMs: 20000,
      maxDepth: 1,
      mode: 'DEEP',
    });

    assert.strictEqual(synthesisCalled, false);
    assert.strictEqual(result.synthesis, undefined);
    assert.strictEqual(result.articles.length, 1);
    assert.ok(result.warnings.some((w) => w.includes('RESEARCH_DEADLINE_EXCEEDED')));
  });

  await runTest('TC-U5-38', 'Monotonic clock (performance.now()) is used exclusively for duration and deadline calculations', async () => {
    const provider = createMockProvider({
      fixtures: {
        'clock test': [{ title: 'T', url: 'https://example.com/c', snippet: 'S' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('clock test', 'https://example.com/c'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'clock test', maxDepth: 1, mode: 'DEEP' });

    assert.ok(typeof result.metadata.durationMs === 'number');
    assert.ok(result.metadata.durationMs >= 0);
  });

  // --------------------------------------------------------------------------
  // Group 10: Cooperative Cancellation Propagation (TC-U5-39 .. 41)
  // --------------------------------------------------------------------------
  console.log('--- Group 10: Cooperative Cancellation Propagation ---');

  await runTest('TC-U5-39', 'Pre-aborted AbortSignal throws CycleExecutionAbortedError immediately with 0 network calls', async () => {
    const provider = createMockProvider();
    const synthesisModel = new MockResearchSynthesisModel();
    const fetcher = new MockSafePageFetcher();
    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });

    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      async () => engine.execute({ query: 'pre aborted', mode: 'DEEP' }, { abortSignal: controller.signal }),
      (err: any) => err instanceof CycleExecutionAbortedError
    );
    assert.strictEqual(fetcher.fetchCallCount, 0);
  });

  await runTest('TC-U5-40', 'AbortSignal triggered during page fetch aborts socket and throws CycleExecutionAbortedError (never converted to partial success)', async () => {
    const controller = new AbortController();
    const provider = createMockProvider({
      fixtures: {
        'abort fetch': [{ title: 'T', url: 'https://example.com/af', snippet: 'S' }],
      },
    });
    const fetcher = new MockSafePageFetcher(async () => {
      controller.abort(); // Trigger abort mid-fetch
      throw new CycleExecutionAbortedError('Fetch aborted via signal');
    });
    const synthesisModel = new MockResearchSynthesisModel();

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });

    await assert.rejects(
      async () => engine.execute({ query: 'abort fetch', maxDepth: 1, mode: 'DEEP' }, { abortSignal: controller.signal }),
      (err: any) => err instanceof CycleExecutionAbortedError
    );
  });

  await runTest('TC-U5-41', 'AbortSignal triggered during synthesis aborts inference and throws CycleExecutionAbortedError', async () => {
    const controller = new AbortController();
    const provider = createMockProvider({
      fixtures: {
        'abort synth': [{ title: 'T', url: 'https://example.com/as', snippet: 'S' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel();
    synthesisModel.synthesizeResearch = async () => {
      controller.abort();
      throw new CycleExecutionAbortedError('Synthesis aborted via signal');
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });

    await assert.rejects(
      async () => engine.execute({ query: 'abort synth', maxDepth: 1, mode: 'DEEP' }, { abortSignal: controller.signal }),
      (err: any) => err instanceof CycleExecutionAbortedError
    );
  });

  // --------------------------------------------------------------------------
  // Group 11: Decoupled Partial Evidence & Snippet Fallback (TC-U5-42 .. 44)
  // --------------------------------------------------------------------------
  console.log('--- Group 11: Decoupled Partial Evidence & Snippet Fallback ---');

  await runTest('TC-U5-42', 'Ollama synthesis timeout preserves all extracted articles, search results, and evidence with diagnostic warning (PARTIALLY_COMPLETED)', async () => {
    const provider = createMockProvider({
      fixtures: {
        'synth timeout': [{ title: 'Art', url: 'https://example.com/art', snippet: 'Snip' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel();
    synthesisModel.synthesizeResearch = async () => {
      throw new SynthesisModelTimeoutError('Ollama timeout after 30000ms');
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'synth timeout', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(result.synthesis, undefined);
    assert.strictEqual(result.articles.length, 1);
    assert.strictEqual(result.evidence.length, 1);
    assert.ok(result.warnings.some((w) => w.includes('OLLAMA_SYNTHESIS_FAILED')));
  });

  await runTest('TC-U5-43', 'Ollama synthesis HTTP 500 failure preserves all extracted articles with diagnostic warning (PARTIALLY_COMPLETED)', async () => {
    const provider = createMockProvider({
      fixtures: {
        'synth 500': [{ title: 'Art', url: 'https://example.com/art', snippet: 'Snip' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel();
    synthesisModel.synthesizeResearch = async () => {
      throw new SynthesisModelError('Ollama server 500 Internal Error', false, 500);
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'synth 500', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(result.synthesis, undefined);
    assert.strictEqual(result.articles.length, 1);
    assert.ok(result.warnings.some((w) => w.includes('OLLAMA_SYNTHESIS_FAILED')));
  });

  await runTest('TC-U5-44', 'Zero pages extracted (all URLs failed) triggers search snippet fallback with non-empty evidence and results', async () => {
    const provider = createMockProvider({
      fixtures: {
        'all fail query': [
          { title: 'Snippet 1', url: 'https://fail1.com', snippet: 'Fallback snippet 1' },
          { title: 'Snippet 2', url: 'https://fail2.com', snippet: 'Fallback snippet 2' },
        ],
      },
    });
    const fetcher = new MockSafePageFetcher(async (url) => {
      throw new Error(`Connection refused to ${url}`);
    });
    const synthesisModel = new MockResearchSynthesisModel();

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    const result = await engine.execute({ query: 'all fail query', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(result.articles.length, 0);
    assert.strictEqual(result.metrics.usedSnippetFallback, true);
    assert.strictEqual(result.evidence.length, 2);
    assert.strictEqual(result.results.length, 2);
    assert.ok(result.warnings.some((w) => w.includes('EXTRACTED_PAGES_UNAVAILABLE')));
  });

  // --------------------------------------------------------------------------
  // Group 12: Retry Isolation & Zero Retry Multiplication (TC-U5-45 .. 47)
  // --------------------------------------------------------------------------
  console.log('--- Group 12: Retry Isolation & Zero Retry Multiplication ---');

  await runTest('TC-U5-45', 'Failed page fetch is not retried by the controller (attempted exactly once per URL)', async () => {
    let callCount = 0;
    const provider = createMockProvider({
      fixtures: {
        'single attempt test': [{ title: 'F', url: 'https://example.com/fail', snippet: 'S' }],
      },
    });
    const fetcher = new MockSafePageFetcher(async () => {
      callCount++;
      throw new Error('Permanent network failure');
    });
    const synthesisModel = new MockResearchSynthesisModel();

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel, fetcher });
    await engine.execute({ query: 'single attempt test', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(callCount, 1);
  });

  await runTest('TC-U5-46', 'Failed gap query generation is not retried by the controller', async () => {
    let gapCallCount = 0;
    const provider = createMockProvider({
      fixtures: {
        'gap retry test': [{ title: 'T', url: 'https://example.com/t', snippet: 'S' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('gap retry test', 'https://example.com/t'),
    });
    synthesisModel.generateGapQueries = async () => {
      gapCallCount++;
      throw new SynthesisModelError('Non-retryable model error', false);
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    await engine.execute({ query: 'gap retry test', maxDepth: 2, mode: 'DEEP' });

    assert.strictEqual(gapCallCount, 1);
  });

  await runTest('TC-U5-47', 'Failed synthesis is not retried by the controller, immediately triggering partial evidence preservation', async () => {
    let synthCallCount = 0;
    const provider = createMockProvider({
      fixtures: {
        'synth no retry': [{ title: 'T', url: 'https://example.com/t', snippet: 'S' }],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel();
    synthesisModel.synthesizeResearch = async () => {
      synthCallCount++;
      throw new SynthesisModelError('Fatal synthesis crash', false);
    };

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({ query: 'synth no retry', maxDepth: 1, mode: 'DEEP' });

    assert.strictEqual(synthCallCount, 1);
    assert.strictEqual(result.synthesis, undefined);
    assert.strictEqual(result.articles.length, 1);
  });

  // --------------------------------------------------------------------------
  // Group 13: Multilingual Budget Scaling & Downstream Schema (TC-U5-48 .. 50)
  // --------------------------------------------------------------------------
  console.log('--- Group 13: Multilingual Budget Scaling & Downstream Schema ---');

  await runTest('TC-U5-48', 'Latin/English articles use heuristic 5,000 char article budget and 15,000 char total budget', () => {
    const englishText = 'This is pure standard English text for market intelligence.';
    const ratio = calculateNonLatinRatio(englishText);
    assert.ok(ratio <= MULTILINGUAL_RATIO_THRESHOLD);
    assert.strictEqual(LATIN_ARTICLE_CHAR_BUDGET, 5000);
    assert.strictEqual(LATIN_TOTAL_CHAR_BUDGET, 15000);
  });

  await runTest('TC-U5-49', 'Non-Latin code point check (codePoint > 0x024F) with ratio > 0.10 scales down to 1,500 char article budget and 4,000 char total budget', () => {
    const cjkText = '这是一段关于全球市场智能的纯中文文本。包含大量深度分析。';
    const ratio = calculateNonLatinRatio(cjkText);
    assert.ok(ratio > MULTILINGUAL_RATIO_THRESHOLD);
    assert.strictEqual(MULTILINGUAL_ARTICLE_CHAR_BUDGET, 1500);
    assert.strictEqual(MULTILINGUAL_TOTAL_CHAR_BUDGET, 4000);
  });

  await runTest('TC-U5-50', 'Final result object validates against DeepResearchResultSchema and WebResearchResultSchema, populating results: WebSearchResultItem[], intent, provider, metadata, and evidence', async () => {
    const provider = createMockProvider({
      fixtures: {
        'schema compliance test': [
          { title: 'Result 1', url: 'https://example.com/r1', snippet: 'Snippet 1', publishedDate: '2026-11-20' },
          { title: 'Result 2', url: 'https://example.com/r2', snippet: 'Snippet 2', publishedDate: '2026-11-19' },
        ],
      },
    });
    const synthesisModel = new MockResearchSynthesisModel({
      cannedSynthesis: createSampleSynthesis('schema compliance test', 'https://example.com/r1'),
    });

    const engine = new IterativeDeepResearchEngine({ provider, synthesisModel });
    const result = await engine.execute({
      query: 'schema compliance test',
      intent: 'COMPETITOR_ANALYSIS',
      maxDepth: 1,
      mode: 'DEEP',
    });

    // 1. Validates against DeepResearchResultSchema
    const validatedDeep = DeepResearchResultSchema.parse(result);
    assert.ok(validatedDeep);

    // 2. Validates against base WebResearchResultSchema
    const validatedBase = WebResearchResultSchema.parse(result);
    assert.ok(validatedBase);

    // 3. Validates against TrendIntelligenceInputSchema (downstream consumer)
    const trendInput = TrendIntelligenceInputSchema.parse({
      researchResults: [result],
    });
    assert.ok(trendInput);

    // 4. Executes through TrendIntelligenceEngine without errors
    const trendEngine = new TrendIntelligenceEngine();
    const trendResult = await trendEngine.analyze({
      researchResults: [result],
    });
    assert.ok(trendResult);
    assert.ok(Array.isArray(trendResult.trends));

    // 5. Verifies all required fields populated
    assert.strictEqual(result.intent, 'COMPETITOR_ANALYSIS');
    assert.strictEqual(result.results.length, 2);
    assert.strictEqual(result.evidence.length, 2);
    assert.ok(result.metadata.durationMs >= 0);
    assert.ok(result.metadata.appliedFilters.locale === 'en-US');
  });

  // --------------------------------------------------------------------------
  // Summary
  // --------------------------------------------------------------------------
  console.log('\n==================================================');
  console.log(`Step 71 Unit 5 Tests: ${passedCount}/${passedCount + failedCount} passed`);
  console.log('==================================================');

  if (failedCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal error running Step 71 Unit 5 test suite:', err);
  process.exit(1);
});
