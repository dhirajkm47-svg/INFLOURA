/**
 * INFLOURA — Recursive Deep Research Controller (Step 71 Unit 5)
 *
 * Implements IterativeDeepResearchEngine, mapConcurrent bounded worker pool,
 * DeepResearchResultSchema, and multi-condition bounded iteration.
 *
 * Reference: docs/architecture/step-71-unit-5-recursive-controller-architecture-plan.md — Revision 1.1.0
 */

import { z } from 'zod';
import {
  WebResearchResultSchema,
} from '../schemas.js';
import type {
  WebSearchResultItem,
  WebResearchEvidenceItem,
  RawSearchResult,
} from '../types.js';
import type { IWebResearchProvider } from '../provider.interface.js';
import {
  filterResultsByDomain,
  deduplicateSearchResults,
  sanitizeAndNormalizeUrl,
  normalizePublicationDate,
} from '../normalization.js';
import {
  DeepResearchInputSchema,
  ExtractedArticleSchema,
  DeepResearchSynthesisSchema,
  type DeepResearchInput,
  type ExtractedArticle,
  type DeepResearchSynthesis,
} from './schemas.js';
import {
  DeepResearchError,
  ResearchConfigurationError,
  ResearchDeadlineExceededError,
  CycleExecutionAbortedError,
} from './errors.js';
import {
  MAX_CONCURRENT_PAGE_FETCHES,
  resolveEffectiveDeadlineMs,
} from './config.js';
import { SafePageFetcher, type FetchedPageResult } from './safe-fetcher.js';
import { HtmlArticleExtractor } from './html-extractor.js';
import {
  type IResearchSynthesisModel,
  sliceWithSurrogateSafety,
} from './synthesis-model.js';

// ============================================================================
// Constants & Configuration
// ============================================================================

export const MAX_CUMULATIVE_ARTICLES = 10;
export const MAX_CUMULATIVE_PAGES = 10;
export const EARLY_SYNTHESIS_WINDOW_MS = 15_000;

export const LATIN_ARTICLE_CHAR_BUDGET = 5_000;
export const LATIN_TOTAL_CHAR_BUDGET = 15_000;
export const MULTILINGUAL_ARTICLE_CHAR_BUDGET = 1_500;
export const MULTILINGUAL_TOTAL_CHAR_BUDGET = 4_000;
export const MULTILINGUAL_RATIO_THRESHOLD = 0.10;

// ============================================================================
// Domain Schemas & Inferred Types
// ============================================================================

export const DeepResearchExecutionMetricsSchema = z.object({
  depthReached: z.number().int().nonnegative(),
  totalQueriesExecuted: z.number().int().nonnegative(),
  totalPagesAttempted: z.number().int().nonnegative(),
  totalPagesFetched: z.number().int().nonnegative(),
  totalArticlesExtracted: z.number().int().nonnegative(),
  duplicateArticlesFiltered: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  isMultilingual: z.boolean(),
  synthesisCompleted: z.boolean(),
  usedSnippetFallback: z.boolean(),
});
export type DeepResearchExecutionMetrics = z.infer<typeof DeepResearchExecutionMetricsSchema>;

export const DeepResearchIterationDetailSchema = z.object({
  depth: z.number().int().nonnegative(),
  query: z.string().min(1),
  queryType: z.enum(['ROOT', 'GAP_FOLLOW_UP']),
  resultsFound: z.number().int().nonnegative(),
  urlsAttempted: z.array(z.string()),
  articlesExtracted: z.number().int().nonnegative(),
  identifiedGaps: z.array(z.string()).optional(),
});
export type DeepResearchIterationDetail = z.infer<typeof DeepResearchIterationDetailSchema>;

/**
 * DeepResearchResultSchema — Strict superset extending WebResearchResultSchema.
 * Guarantees 100% downstream compatibility with TrendIntelligenceEngine and StageRunner.
 */
export const DeepResearchResultSchema = WebResearchResultSchema.extend({
  topic: z.string().min(1),
  synthesis: DeepResearchSynthesisSchema.optional(),
  articles: z.array(ExtractedArticleSchema),
  iterations: z.array(DeepResearchIterationDetailSchema),
  metrics: DeepResearchExecutionMetricsSchema,
});
export type DeepResearchResult = z.infer<typeof DeepResearchResultSchema>;

export interface IterativeDeepResearchEngineOptions {
  provider: IWebResearchProvider;
  synthesisModel: IResearchSynthesisModel;
  fetcher?: SafePageFetcher | undefined;
  extractor?: HtmlArticleExtractor | undefined;
  maxConcurrentFetches?: number | undefined;
  maxCumulativeArticles?: number | undefined;
  maxCumulativePages?: number | undefined;
  clock?: (() => number) | undefined;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Calculates the ratio of UTF-16 code units exceeding Latin Extended-B (0x024F).
 * Operates uniformly across BMP and supplementary surrogate pairs in O(N) time.
 * Note: This produces a heuristic character ratio, not a token count.
 */
export function calculateNonLatinRatio(text: string): number {
  if (!text || text.length === 0) return 0;
  let nonLatinCodeUnits = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x024f) {
      nonLatinCodeUnits++;
    }
  }
  return nonLatinCodeUnits / text.length;
}

/**
 * Computes Jaccard word-set similarity between two query strings.
 */
export function computeJaccardSimilarity(strA: string, strB: string): number {
  const wordsA = new Set(
    strA.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).filter(Boolean)
  );
  const wordsB = new Set(
    strB.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).filter(Boolean)
  );
  if (wordsA.size === 0 && wordsB.size === 0) return 1.0;
  if (wordsA.size === 0 || wordsB.size === 0) return 0.0;
  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) intersection++;
  }
  const union = new Set([...wordsA, ...wordsB]).size;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Native dependency-free concurrent map helper executing tasks with bounded concurrency.
 * Drains active workers and aborts new scheduling immediately upon error or cancellation.
 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  workerFn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  if (items.length === 0) return [];

  const effectiveConcurrency = Math.max(1, Math.min(concurrency, items.length));
  const results: R[] = new Array(items.length);
  let currentIndex = 0;
  let hasError = false;
  let firstError: unknown = null;

  const workers = Array.from({ length: effectiveConcurrency }, async () => {
    while (currentIndex < items.length && !hasError && !signal?.aborted) {
      const index = currentIndex++;
      const item = items[index];
      if (item !== undefined) {
        try {
          results[index] = await workerFn(item, index);
        } catch (err) {
          hasError = true;
          firstError = err;
          break;
        }
      }
    }
  });

  await Promise.all(workers);

  if (signal?.aborted) {
    throw new CycleExecutionAbortedError('Concurrent execution aborted by caller signal');
  }

  if (hasError) {
    throw firstError;
  }

  return results;
}

// ============================================================================
// Core Controller Implementation
// ============================================================================

export class IterativeDeepResearchEngine {
  private readonly provider: IWebResearchProvider;
  private readonly synthesisModel: IResearchSynthesisModel;
  private readonly fetcher: SafePageFetcher;
  private readonly extractor: HtmlArticleExtractor;
  private readonly maxConcurrentFetches: number;
  private readonly maxCumulativeArticles: number;
  private readonly maxCumulativePages: number;
  private readonly clock: () => number;

  constructor(options: IterativeDeepResearchEngineOptions) {
    if (!options || typeof options !== 'object') {
      throw new ResearchConfigurationError('IterativeDeepResearchEngine requires options object.');
    }
    if (!options.provider) {
      throw new ResearchConfigurationError('IterativeDeepResearchEngine requires a valid IWebResearchProvider.');
    }
    if (!options.synthesisModel) {
      throw new ResearchConfigurationError('IterativeDeepResearchEngine requires a valid IResearchSynthesisModel.');
    }

    this.provider = options.provider;
    this.synthesisModel = options.synthesisModel;
    this.fetcher = options.fetcher ?? new SafePageFetcher();
    this.extractor = options.extractor ?? new HtmlArticleExtractor();
    this.maxConcurrentFetches = Math.min(
      MAX_CONCURRENT_PAGE_FETCHES,
      options.maxConcurrentFetches ?? MAX_CONCURRENT_PAGE_FETCHES
    );
    this.maxCumulativeArticles = options.maxCumulativeArticles ?? MAX_CUMULATIVE_ARTICLES;
    this.maxCumulativePages = options.maxCumulativePages ?? MAX_CUMULATIVE_PAGES;
    this.clock = options.clock ?? (() => performance.now());
  }

  /**
   * Executes the full bounded iterative deep research loop.
   */
  public async execute(
    rawInput: DeepResearchInput,
    options?: { abortSignal?: AbortSignal | undefined }
  ): Promise<DeepResearchResult> {
    const startClock = this.clock();
    const executedAt = new Date().toISOString();

    // 1. Pre-flight Cancellation Check
    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError('Research execution aborted prior to initiation');
    }

    // 2. Input Validation via Zod Schema
    const input = DeepResearchInputSchema.parse(rawInput);

    // 3. Monotonic Deadline Resolution
    const cycleBudgetMs = resolveEffectiveDeadlineMs(input.timeoutMs);
    const deadlineTimestamp = startClock + cycleBudgetMs;

    // Check pre-flight deadline budget
    if (this.clock() >= deadlineTimestamp) {
      throw new ResearchDeadlineExceededError('Research deadline exceeded prior to initiation');
    }

    // State Tracking Across Iterations
    let totalFetchAttempts = 0;
    let totalPagesFetched = 0;
    let duplicateArticlesFiltered = 0;
    const accumulatedArticles = new Map<string, ExtractedArticle>();
    const visitedUrls = new Set<string>();
    const executedQueries = new Set<string>();
    const seenContentHashes = new Set<string>();
    const warnings: string[] = [];
    const structuredResults: WebSearchResultItem[] = [];
    const iterations: DeepResearchIterationDetail[] = [];
    let initialSearchResults: RawSearchResult[] = [];

    // Helper: Remaining deadline budget
    const getRemainingMs = () => deadlineTimestamp - this.clock();

    // ------------------------------------------------------------------------
    // Main Iteration Loop (Depth 0: Root Query; Depth 1: Gap Follow-ups)
    // ------------------------------------------------------------------------
    let currentDepth = 0;
    let queriesToExecute: Array<{ query: string; type: 'ROOT' | 'GAP_FOLLOW_UP' }> = [
      { query: input.query, type: 'ROOT' },
    ];

    while (currentDepth < input.maxDepth && queriesToExecute.length > 0) {
      // Check caller cancellation
      if (options?.abortSignal?.aborted) {
        throw new CycleExecutionAbortedError('Research execution aborted via caller signal');
      }

      // Check monotonic deadline
      if (getRemainingMs() <= 0) {
        break; // Terminal deadline reached
      }

      const currentQueryBatch = [...queriesToExecute];
      queriesToExecute = [];

      for (const queryItem of currentQueryBatch) {
        if (options?.abortSignal?.aborted) {
          throw new CycleExecutionAbortedError('Research execution aborted via caller signal');
        }

        const remainingMs = getRemainingMs();
        if (remainingMs <= 0) {
          break;
        }

        const normalizedQuery = queryItem.query.trim().toLowerCase();
        if (executedQueries.has(normalizedQuery)) {
          continue; // Skip exact duplicate query
        }
        executedQueries.add(normalizedQuery);

        // Check dual limit before searching
        const currentAllowance = Math.min(
          this.maxCumulativeArticles - accumulatedArticles.size,
          this.maxCumulativePages - totalFetchAttempts
        );
        if (currentAllowance <= 0) {
          break; // Hard limits reached
        }

        // Execute Search via Provider
        let searchResponse;
        try {
          searchResponse = await this.provider.search(queryItem.query, {
            maxResults: Math.min(input.maxResults, currentAllowance),
            freshness: input.freshness,
            locale: input.locale,
            abortSignal: options?.abortSignal,
            timeoutMs: Math.min(remainingMs, cycleBudgetMs),
          });
        } catch (err: unknown) {
          if (options?.abortSignal?.aborted || err instanceof CycleExecutionAbortedError) {
            throw new CycleExecutionAbortedError('Search query aborted by caller signal');
          }
          warnings.push(`Search query failed for "${queryItem.query}": ${(err as Error)?.message || String(err)}`);
          continue;
        }

        if (searchResponse.warnings && searchResponse.warnings.length > 0) {
          warnings.push(...searchResponse.warnings);
        }

        if (queryItem.type === 'ROOT') {
          initialSearchResults = searchResponse.results;
        }

        // Filter by Domain (Allowlist & Blocklist)
        const { passed: domainFiltered, warnings: domainWarnings } = filterResultsByDomain(
          searchResponse.results,
          input.allowedDomains,
          input.excludedDomains
        );
        warnings.push(...domainWarnings);

        // Deduplicate Search Results
        const deduplicatedResults = deduplicateSearchResults(domainFiltered);

        // Populate downstream WebSearchResultItem records
        for (const raw of deduplicatedResults) {
          const urlCheck = sanitizeAndNormalizeUrl(raw.url);
          if (!urlCheck.valid || !urlCheck.normalizedUrl || !urlCheck.domain) {
            continue;
          }
          const alreadyInResults = structuredResults.some((r) => r.url === urlCheck.normalizedUrl);
          if (!alreadyInResults) {
            structuredResults.push({
              title: raw.title,
              url: urlCheck.normalizedUrl,
              snippet: raw.snippet,
              domain: urlCheck.domain,
              publishedAt: normalizePublicationDate(raw.publishedDate),
              ...(typeof raw.score === 'number' ? { relevanceScore: raw.score } : {}),
            });
          }
        }

        // Identify unvisited candidate URLs
        const candidateUrls: string[] = [];
        for (const raw of deduplicatedResults) {
          const urlCheck = sanitizeAndNormalizeUrl(raw.url);
          if (urlCheck.valid && urlCheck.normalizedUrl && !visitedUrls.has(urlCheck.normalizedUrl)) {
            candidateUrls.push(urlCheck.normalizedUrl);
          }
        }

        // Dual limit pre-clamping formula: Math.min(maxArticles - size, maxPages - attempts)
        const remainingAllowance = Math.min(
          this.maxCumulativeArticles - accumulatedArticles.size,
          this.maxCumulativePages - totalFetchAttempts
        );

        if (remainingAllowance <= 0) {
          break; // Stop fetching
        }

        const urlsToFetch = candidateUrls.slice(0, remainingAllowance);

        // Mark URLs as visited and reserve fetch attempts BEFORE concurrent dispatch
        for (const url of urlsToFetch) {
          visitedUrls.add(url);
        }
        totalFetchAttempts += urlsToFetch.length;

        // Fetch pages concurrently with bounded concurrency (<= 2)
        const iterationUrlsAttempted = [...urlsToFetch];
        let iterationArticlesExtracted = 0;

        try {
          await mapConcurrent(
            urlsToFetch,
            this.maxConcurrentFetches,
            async (targetUrl) => {
              if (options?.abortSignal?.aborted) {
                throw new CycleExecutionAbortedError('Fetch worker aborted by caller signal');
              }

              const hopRemainingMs = getRemainingMs();
              if (hopRemainingMs <= 0) {
                return null;
              }

              let pageResult: FetchedPageResult;
              try {
                pageResult = await this.fetcher.fetch(targetUrl, {
                  deadlineTimestamp,
                  ...(options?.abortSignal ? { signal: options.abortSignal } : {}),
                });
                totalPagesFetched++;
              } catch (fetchErr: unknown) {
                if (options?.abortSignal?.aborted || fetchErr instanceof CycleExecutionAbortedError) {
                  throw new CycleExecutionAbortedError('Page fetch aborted via caller signal');
                }
                warnings.push(`Fetch failed for URL "${targetUrl}": ${(fetchErr as Error)?.message || String(fetchErr)}`);
                return null;
              }

              // Extract article content synchronously
              let extracted: ExtractedArticle;
              try {
                extracted = this.extractor.extract(pageResult);
              } catch (extractErr: unknown) {
                warnings.push(
                  `Extraction failed for URL "${targetUrl}": ${(extractErr as Error)?.message || String(extractErr)}`
                );
                return null;
              }

              // Content hash deduplication check
              if (seenContentHashes.has(extracted.fullContentHash)) {
                duplicateArticlesFiltered++;
                const syndicatedCopy: ExtractedArticle = {
                  ...extracted,
                  duplicateContentScore: 1.0,
                  syndicationStatus: 'SYNDICATED',
                };
                accumulatedArticles.set(syndicatedCopy.canonicalUrl, syndicatedCopy);
              } else {
                seenContentHashes.add(extracted.fullContentHash);
                accumulatedArticles.set(extracted.canonicalUrl, extracted);
              }

              iterationArticlesExtracted++;
              return extracted;
            },
            options?.abortSignal
          );
        } catch (err: unknown) {
          if (options?.abortSignal?.aborted || err instanceof CycleExecutionAbortedError) {
            throw new CycleExecutionAbortedError('Fetch batch execution aborted by caller signal');
          }
          throw err;
        }

        iterations.push({
          depth: currentDepth,
          query: queryItem.query,
          queryType: queryItem.type,
          resultsFound: deduplicatedResults.length,
          urlsAttempted: iterationUrlsAttempted,
          articlesExtracted: iterationArticlesExtracted,
        });

        // Check if limits reached mid-batch
        if (
          accumulatedArticles.size >= this.maxCumulativeArticles ||
          totalFetchAttempts >= this.maxCumulativePages ||
          getRemainingMs() <= EARLY_SYNTHESIS_WINDOW_MS
        ) {
          break;
        }
      }

      // Check Stopping Criteria for Next Iteration
      currentDepth++;

      // Guard: Skip gap evaluation if at terminal depth, saturation reached, or low budget
      const nextRemainingMs = getRemainingMs();
      const reachedMaxDepth = currentDepth >= input.maxDepth;
      const reachedArticleLimit = accumulatedArticles.size >= this.maxCumulativeArticles;
      const reachedPageLimit = totalFetchAttempts >= this.maxCumulativePages;
      const inEarlySynthesisWindow = nextRemainingMs <= EARLY_SYNTHESIS_WINDOW_MS;

      if (reachedMaxDepth || reachedArticleLimit || reachedPageLimit || inEarlySynthesisWindow) {
        break; // Transition directly to SYNTHESIZING_BRIEF
      }

      // EVALUATING_GAPS state: Generate gap queries for next depth
      if (accumulatedArticles.size > 0 && currentDepth < input.maxDepth) {
        const learnings: string[] = [];
        for (const article of accumulatedArticles.values()) {
          learnings.push(`${article.title}: ${article.normalizedFullText.slice(0, 200)}`);
        }

        try {
          const gapResult = await this.synthesisModel.generateGapQueries(
            {
              topic: input.query,
              learnings,
              previousQueries: Array.from(executedQueries),
              maxQueries: input.maxBreadth,
            },
            {
              deadlineTimestamp,
              abortSignal: options?.abortSignal,
            }
          );

          if (iterations[iterations.length - 1]) {
            iterations[iterations.length - 1]!.identifiedGaps = gapResult.gaps;
          }

          // Deduplicate gap queries
          for (const q of gapResult.queries) {
            const cleanQ = q.trim();
            const normalizedQ = cleanQ.toLowerCase();
            if (!cleanQ || executedQueries.has(normalizedQ)) {
              continue;
            }

            // Semantic Jaccard deduplication (threshold: 0.80)
            let isRedundant = false;
            for (const existingQ of executedQueries) {
              if (computeJaccardSimilarity(cleanQ, existingQ) >= 0.80) {
                isRedundant = true;
                break;
              }
            }

            if (!isRedundant) {
              queriesToExecute.push({ query: cleanQ, type: 'GAP_FOLLOW_UP' });
            }

            if (queriesToExecute.length >= input.maxBreadth) {
              break;
            }
          }
        } catch (gapErr: unknown) {
          if (options?.abortSignal?.aborted || gapErr instanceof CycleExecutionAbortedError) {
            throw new CycleExecutionAbortedError('Gap query evaluation aborted by caller signal');
          }
          warnings.push(`Gap query generation failed: ${(gapErr as Error)?.message || String(gapErr)}`);
          break; // Fall through directly to synthesis
        }
      }
    }

    // ------------------------------------------------------------------------
    // SYNTHESIZING_BRIEF State & Decoupled Fallback
    // ------------------------------------------------------------------------
    const finalRemainingMs = getRemainingMs();

    // Check pre-synthesis cancellation
    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError('Research execution aborted before synthesis');
    }

    // Tier 2: Terminal Deadline Expiry (remainingMs <= 0)
    if (finalRemainingMs <= 0) {
      if (accumulatedArticles.size > 0) {
        warnings.push('RESEARCH_DEADLINE_EXCEEDED: Monotonic deadline reached; extracted full-page evidence preserved without AI brief.');
        return this.assembleResult({
          input,
          executedAt,
          startClock,
          structuredResults,
          accumulatedArticles,
          warnings,
          iterations,
          synthesis: undefined,
          isMultilingual: false,
          synthesisCompleted: false,
          usedSnippetFallback: false,
          totalFetchAttempts,
          totalPagesFetched,
          duplicateArticlesFiltered,
        });
      } else {
        throw new ResearchDeadlineExceededError('Deep research deadline exceeded with zero extractable articles.');
      }
    }

    // Zero-Page Handling
    if (accumulatedArticles.size === 0) {
      if (initialSearchResults.length > 0) {
        // Scenario C: Zero-page snippet fallback
        warnings.push('EXTRACTED_PAGES_UNAVAILABLE: All target URLs failed or were blocked; falling back to search snippets.');
        return this.assembleResult({
          input,
          executedAt,
          startClock,
          structuredResults,
          accumulatedArticles,
          warnings,
          iterations,
          synthesis: undefined,
          isMultilingual: false,
          synthesisCompleted: false,
          usedSnippetFallback: true,
          initialSearchResults,
          totalFetchAttempts,
          totalPagesFetched,
          duplicateArticlesFiltered,
        });
      } else {
        // Scenario D: 0 pages AND 0 search results
        throw new DeepResearchError('Deep research failed: zero search results and zero extractable pages found.');
      }
    }

    // Multilingual Heuristic Budgeting
    const articlesList = Array.from(accumulatedArticles.values());
    let combinedText = '';
    for (const a of articlesList) {
      combinedText += a.normalizedFullText;
    }
    const nonLatinRatio = calculateNonLatinRatio(combinedText);
    const isMultilingual = nonLatinRatio > MULTILINGUAL_RATIO_THRESHOLD;
    const articleCharBudget = isMultilingual ? MULTILINGUAL_ARTICLE_CHAR_BUDGET : LATIN_ARTICLE_CHAR_BUDGET;
    const totalCharBudget = isMultilingual ? MULTILINGUAL_TOTAL_CHAR_BUDGET : LATIN_TOTAL_CHAR_BUDGET;

    // Filter out wire-service duplicates from synthesis prompt to preserve token budget
    const uniqueArticlesForPrompt = articlesList.filter(
      (a) => a.duplicateContentScore !== 1.0 || a.syndicationStatus !== 'SYNDICATED'
    );

    // Apply heuristic character limits for prompt construction (preserving full text on records)
    let currentTotalBudget = 0;
    const budgetedArticlesForPrompt: ExtractedArticle[] = [];
    for (const art of uniqueArticlesForPrompt) {
      if (currentTotalBudget >= totalCharBudget) break;
      const sliced = sliceWithSurrogateSafety(
        art.normalizedFullText,
        Math.min(articleCharBudget, totalCharBudget - currentTotalBudget)
      );
      currentTotalBudget += sliced.length;
      budgetedArticlesForPrompt.push({
        ...art,
        normalizedFullText: sliced,
      });
    }

    // Dispatch Synthesis Inference
    let synthesisResult: DeepResearchSynthesis | undefined;
    let synthesisCompleted = false;

    try {
      synthesisResult = await this.synthesisModel.synthesizeResearch(
        {
          topic: input.query,
          articles: budgetedArticlesForPrompt,
        },
        {
          deadlineTimestamp,
          abortSignal: options?.abortSignal,
        }
      );
      synthesisCompleted = true;
    } catch (synthErr: unknown) {
      if (options?.abortSignal?.aborted || synthErr instanceof CycleExecutionAbortedError) {
        throw new CycleExecutionAbortedError('Synthesis operation aborted by caller signal');
      }
      warnings.push(`OLLAMA_SYNTHESIS_FAILED: Model unreachable or timed out; full page evidence preserved without AI brief. Details: ${(synthErr as Error)?.message || String(synthErr)}`);
      synthesisResult = undefined;
      synthesisCompleted = false;
    }

    // Assemble and Return Final DeepResearchResult (Superset of WebResearchResult)
    return this.assembleResult({
      input,
      executedAt,
      startClock,
      structuredResults,
      accumulatedArticles,
      warnings,
      iterations,
      synthesis: synthesisResult,
      isMultilingual,
      synthesisCompleted,
      usedSnippetFallback: false,
      totalFetchAttempts,
      totalPagesFetched,
      duplicateArticlesFiltered,
    });
  }

  // --------------------------------------------------------------------------
  // Output Assembly Helper
  // --------------------------------------------------------------------------
  private assembleResult(params: {
    input: DeepResearchInput;
    executedAt: string;
    startClock: number;
    structuredResults: WebSearchResultItem[];
    accumulatedArticles: Map<string, ExtractedArticle>;
    warnings: string[];
    iterations: DeepResearchIterationDetail[];
    synthesis?: DeepResearchSynthesis | undefined;
    isMultilingual: boolean;
    synthesisCompleted: boolean;
    usedSnippetFallback: boolean;
    initialSearchResults?: RawSearchResult[] | undefined;
    totalFetchAttempts: number;
    totalPagesFetched: number;
    duplicateArticlesFiltered: number;
  }): DeepResearchResult {
    const durationMs = Math.max(0, this.clock() - params.startClock);
    const articlesArray = Array.from(params.accumulatedArticles.values());

    // Construct evidence items
    const evidenceItems: WebResearchEvidenceItem[] = [];

    if (params.usedSnippetFallback && params.initialSearchResults) {
      // Snippet fallback evidence citations
      for (const raw of params.initialSearchResults) {
        const urlCheck = sanitizeAndNormalizeUrl(raw.url);
        if (urlCheck.valid && urlCheck.normalizedUrl && urlCheck.domain) {
          evidenceItems.push({
            sourceUrl: urlCheck.normalizedUrl,
            domain: urlCheck.domain,
            title: raw.title,
            evidenceSnippet: raw.snippet,
            retrievedAt: params.executedAt,
            publishedAt: normalizePublicationDate(raw.publishedDate),
          });
        }
      }
    } else {
      // Full-page article evidence citations
      for (const art of articlesArray) {
        evidenceItems.push({
          sourceUrl: art.url,
          domain: art.domain,
          title: art.title,
          evidenceSnippet: art.normalizedFullText.slice(0, 300),
          retrievedAt: art.retrievalTimestamp,
          publishedAt: art.publishedDate ?? undefined,
        });
      }
    }

    const metrics: DeepResearchExecutionMetrics = {
      depthReached: params.iterations.length > 0 ? params.iterations[params.iterations.length - 1]!.depth : 0,
      totalQueriesExecuted: params.iterations.length,
      totalPagesAttempted: params.totalFetchAttempts,
      totalPagesFetched: params.totalPagesFetched,
      totalArticlesExtracted: articlesArray.length,
      duplicateArticlesFiltered: params.duplicateArticlesFiltered,
      durationMs,
      isMultilingual: params.isMultilingual,
      synthesisCompleted: params.synthesisCompleted,
      usedSnippetFallback: params.usedSnippetFallback,
    };

    return {
      query: params.input.query,
      intent: params.input.intent,
      executedAt: params.executedAt,
      provider: {
        name: this.provider.name,
        version: this.provider.version,
      },
      results: params.structuredResults,
      evidence: evidenceItems,
      warnings: params.warnings,
      metadata: {
        totalResultsFound: params.structuredResults.length,
        resultsReturned: params.structuredResults.length,
        durationMs,
        appliedFilters: {
          freshness: params.input.freshness,
          allowedDomainsCount: params.input.allowedDomains?.length ?? 0,
          excludedDomainsCount: params.input.excludedDomains?.length ?? 0,
          locale: params.input.locale,
        },
      },
      // Deep Research Superset Fields
      topic: params.input.query,
      synthesis: params.synthesis,
      articles: articlesArray,
      iterations: params.iterations,
      metrics,
    };
  }
}
