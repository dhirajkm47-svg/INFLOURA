import type { ToolAvailabilityStatus } from '../types/index.js';
import type { IWebResearchProvider } from './provider.interface.js';
import type { RawSearchResponse, RawSearchResult, ProviderSearchOptions, FreshnessFilter } from './types.js';
import { executeWithRetry, ProviderHttpError } from './retry.js';

export interface SearxngProviderOptions {
  instanceUrl: string;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

interface SearxngResultItem {
  title?: string;
  url?: string;
  content?: string;
  publishedDate?: string;
  score?: number;
  engine?: string;
}

interface SearxngSearchResponsePayload {
  query?: string;
  results?: SearxngResultItem[];
  unresponsive_engines?: string[];
}

/**
 * SearXNG Web Research Provider
 * Queries an open-source SearXNG metasearch instance JSON endpoint with bounded retries.
 * Note: SearXNG aggregates upstream search engines (e.g. Google, Bing, DuckDuckGo) which may execute external web queries.
 */
export class SearxngWebResearchProvider implements IWebResearchProvider {
  public readonly name = 'searxng-provider';
  public readonly version = '1.0.0';

  private readonly instanceUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: SearxngProviderOptions) {
    if (!options.instanceUrl || typeof options.instanceUrl !== 'string' || options.instanceUrl.trim().length === 0) {
      throw new Error('SearxngWebResearchProvider initialization error: instanceUrl must be a non-empty string.');
    }

    // Ensure valid URL format
    try {
      new URL(options.instanceUrl.trim());
    } catch {
      throw new Error(`SearxngWebResearchProvider initialization error: '${options.instanceUrl}' is not a valid URL.`);
    }

    this.instanceUrl = options.instanceUrl.trim().replace(/\/+$/, '');
    this.defaultTimeoutMs = options.timeoutMs ?? 10000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 3000;
    this.fetchImpl = options.fetchFn ?? globalThis.fetch;
  }

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    if (!this.instanceUrl || this.instanceUrl.length === 0) {
      return 'UNAVAILABLE';
    }
    return 'AVAILABLE';
  }

  async search(query: string, options: ProviderSearchOptions): Promise<RawSearchResponse> {
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const timeRange = this.mapFreshnessToTimeRange(options.freshness);

    const searchUrl = new URL(`${this.instanceUrl}/search`);
    searchUrl.searchParams.set('q', query.trim());
    searchUrl.searchParams.set('format', 'json');
    searchUrl.searchParams.set('categories', 'general');
    searchUrl.searchParams.set('language', options.locale || 'en-US');

    if (timeRange) {
      searchUrl.searchParams.set('time_range', timeRange);
    }

    return executeWithRetry(
      async () => {
        const controller = new AbortController();
        const timeoutTimer = setTimeout(() => {
          controller.abort(new Error(`SearXNG search request timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        const onCallerAbort = () => {
          controller.abort(options.abortSignal?.reason || new Error('SearXNG search aborted by caller'));
        };

        if (options.abortSignal) {
          options.abortSignal.addEventListener('abort', onCallerAbort, { once: true });
        }

        try {
          const response = await this.fetchImpl(searchUrl.toString(), {
            method: 'GET',
            headers: {
              Accept: 'application/json',
            },
            signal: controller.signal,
          });

          if (!response.ok) {
            let errorDetails = '';
            try {
              errorDetails = await response.text();
            } catch {
              errorDetails = response.statusText;
            }

            throw new ProviderHttpError(
              response.status,
              response.statusText,
              `SearXNG API responded with HTTP ${response.status} (${response.statusText}): ${errorDetails.substring(0, 200)}`
            );
          }

          let json: SearxngSearchResponsePayload;
          try {
            json = (await response.json()) as SearxngSearchResponsePayload;
          } catch {
            throw new Error('SearXNG API returned malformed or non-JSON response payload.');
          }

          if (!json || typeof json !== 'object') {
            throw new Error('SearXNG API response is malformed: expected object response.');
          }

          const rawResults = Array.isArray(json.results) ? json.results : [];
          const transformedResults: RawSearchResult[] = [];

          for (const item of rawResults) {
            if (!item || typeof item !== 'object') continue;
            if (!item.url || typeof item.url !== 'string') continue;

            transformedResults.push({
              title: (item.title && typeof item.title === 'string') ? item.title : 'Untitled',
              url: item.url.trim(),
              snippet: (item.content && typeof item.content === 'string') ? item.content : '',
              publishedDate: (item.publishedDate && typeof item.publishedDate === 'string') ? item.publishedDate : undefined,
              score: typeof item.score === 'number' ? item.score : undefined,
            });
          }

          const warnings: string[] = [];
          if (json.unresponsive_engines && json.unresponsive_engines.length > 0) {
            warnings.push(`SearXNG unresponsive engines: ${json.unresponsive_engines.join(', ')}`);
          }

          return {
            results: transformedResults,
            totalResults: transformedResults.length,
            warnings: warnings.length > 0 ? warnings : undefined,
          };
        } finally {
          clearTimeout(timeoutTimer);
          if (options.abortSignal) {
            options.abortSignal.removeEventListener('abort', onCallerAbort);
          }
        }
      },
      {
        maxRetries: this.maxRetries,
        baseDelayMs: this.retryBaseDelayMs,
        maxDelayMs: this.retryMaxDelayMs,
        abortSignal: options.abortSignal,
      }
    );
  }

  private mapFreshnessToTimeRange(freshness?: FreshnessFilter): string | undefined {
    switch (freshness) {
      case 'DAY':
        return 'day';
      case 'WEEK':
        return 'week';
      case 'MONTH':
        return 'month';
      case 'YEAR':
        return 'year';
      default:
        return undefined;
    }
  }
}
