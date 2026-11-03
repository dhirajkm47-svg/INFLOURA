import type { ITool } from '../interfaces/index.js';
import type {
  ToolCategory,
  ToolRiskLevel,
  ToolAvailabilityStatus,
  ToolContext,
} from '../types/index.js';
import {
  WebResearchInputSchema,
  WebResearchResultSchema,
} from './schemas.js';
import type {
  WebResearchInput,
  WebResearchResult,
  WebSearchResultItem,
} from './types.js';
import type { IWebResearchProvider } from './provider.interface.js';
import {
  filterResultsByDomain,
  deduplicateSearchResults,
  sanitizeAndNormalizeUrl,
  constructEvidenceItems,
  normalizePublicationDate,
} from './normalization.js';

export interface WebResearchToolOptions {
  provider: IWebResearchProvider;
}

/**
 * WebResearchTool — Governed tool implementing ITool for public web intelligence
 */
export class WebResearchTool implements ITool<WebResearchInput, WebResearchResult> {
  public readonly name = 'web_research';
  public readonly description =
    'Gathers public web intelligence, trend evidence, and market data for specified queries';
  public readonly version = '1.0.0';
  public readonly category: ToolCategory = 'WEB_RESEARCH';
  public readonly riskLevel: ToolRiskLevel = 'READ_ONLY';
  public readonly requiredScopes = ['research:web:read'];
  public readonly requiresApproval = false;
  public readonly inputSchema = WebResearchInputSchema;
  public readonly outputSchema = WebResearchResultSchema;

  private readonly provider: IWebResearchProvider;

  constructor(options: WebResearchToolOptions) {
    this.provider = options.provider;
  }

  public getProvider(): IWebResearchProvider {
    return this.provider;
  }

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    return this.provider.checkAvailability();
  }

  async execute(input: WebResearchInput, context: ToolContext): Promise<WebResearchResult> {
    const startTime = Date.now();
    const executedAt = new Date().toISOString();

    // 1. Execute search against the provider abstraction
    const searchResponse = await this.provider.search(input.query, {
      maxResults: input.maxResults,
      freshness: input.freshness,
      locale: input.locale,
      abortSignal: context.abortSignal,
      timeoutMs: context.timeoutMs,
    });

    const warnings: string[] = searchResponse.warnings ? [...searchResponse.warnings] : [];

    // 2. Apply Domain Filters (Allowed & Excluded)
    const { passed: domainFiltered, warnings: domainWarnings } = filterResultsByDomain(
      searchResponse.results,
      input.allowedDomains,
      input.excludedDomains
    );
    warnings.push(...domainWarnings);

    // 3. Deduplicate Search Results
    const deduplicated = deduplicateSearchResults(domainFiltered);

    // 4. Enforce maxResults limit
    const limitedResults = deduplicated.slice(0, input.maxResults);

    // 5. Transform to WebSearchResultItem (Zero fabrication of missing metadata)
    const structuredResults: WebSearchResultItem[] = [];

    for (const raw of limitedResults) {
      const urlCheck = sanitizeAndNormalizeUrl(raw.url);
      if (!urlCheck.valid || !urlCheck.normalizedUrl || !urlCheck.domain) {
        continue;
      }

      structuredResults.push({
        title: raw.title,
        url: urlCheck.normalizedUrl,
        snippet: raw.snippet,
        domain: urlCheck.domain,
        publishedAt: normalizePublicationDate(raw.publishedDate),
        ...(typeof raw.score === 'number' ? { relevanceScore: raw.score } : {}),
      });
    }

    // 6. Construct Evidence Citations
    const evidence = constructEvidenceItems(structuredResults, executedAt);
    const durationMs = Date.now() - startTime;

    // 7. Return Final Structured Result
    return {
      query: input.query,
      intent: input.intent,
      executedAt,
      provider: {
        name: this.provider.name,
        version: this.provider.version,
      },
      results: structuredResults,
      evidence,
      warnings,
      metadata: {
        totalResultsFound: searchResponse.totalResults ?? searchResponse.results.length,
        resultsReturned: structuredResults.length,
        durationMs,
        appliedFilters: {
          freshness: input.freshness,
          allowedDomainsCount: input.allowedDomains?.length ?? 0,
          excludedDomainsCount: input.excludedDomains?.length ?? 0,
          locale: input.locale,
        },
      },
    };
  }
}
