import type { ToolAvailabilityStatus } from '../types/index.js';
import type { IWebResearchProvider } from './provider.interface.js';
import type { RawSearchResponse, RawSearchResult, ProviderSearchOptions, FreshnessFilter } from './types.js';
import { executeWithRetry, ProviderHttpError } from './retry.js';

export interface TavilyProviderOptions {
  apiKey: string;
  apiUrl?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

interface TavilyResultItem {
  title?: string;
  url?: string;
  content?: string;
  score?: number;
  published_date?: string;
}

interface TavilySearchResponsePayload {
  query?: string;
  results?: TavilyResultItem[];
  warnings?: string[];
  error?: string;
}

/**
 * Tavily Web Research Provider
 * Uses Tavily Search API with bounded retries and strict error classification.
 */
export class TavilyWebResearchProvider implements IWebResearchProvider {
  public readonly name = 'tavily-provider';
  public readonly version = '1.0.0';

  private readonly apiKey: string;
  private readonly apiUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: TavilyProviderOptions) {
    if (!options.apiKey || typeof options.apiKey !== 'string' || options.apiKey.trim().length === 0) {
      throw new Error('TavilyWebResearchProvider initialization error: apiKey must be a non-empty string.');
    }

    this.apiKey = options.apiKey.trim();
    this.apiUrl = options.apiUrl || 'https://api.tavily.com/search';
    this.defaultTimeoutMs = options.timeoutMs ?? 10000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 3000;
    this.fetchImpl = options.fetchFn ?? globalThis.fetch;
  }

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    if (!this.apiKey || this.apiKey.length === 0) {
      return 'UNAVAILABLE';
    }
    return 'AVAILABLE';
  }

  async search(query: string, options: ProviderSearchOptions): Promise<RawSearchResponse> {
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const timeRange = this.mapFreshnessToTimeRange(options.freshness);

    const payload: Record<string, unknown> = {
      api_key: this.apiKey,
      query: query.trim(),
      search_depth: 'basic',
      max_results: Math.min(20, Math.max(1, options.maxResults)),
      include_answer: false,
      include_raw_content: false,
    };

    if (timeRange) {
      payload.time_range = timeRange;
    }

    return executeWithRetry(
      async () => {
        const controller = new AbortController();
        const timeoutTimer = setTimeout(() => {
          controller.abort(new Error(`Tavily search request timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        // Chain caller's abortSignal if provided
        const onCallerAbort = () => {
          controller.abort(options.abortSignal?.reason || new Error('Tavily search aborted by caller'));
        };

        if (options.abortSignal) {
          options.abortSignal.addEventListener('abort', onCallerAbort, { once: true });
        }

        try {
          const response = await this.fetchImpl(this.apiUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });

          if (!response.ok) {
            let errorDetails = '';
            try {
              const errorBody = await response.text();
              // Parse error JSON if available, without leaking keys
              const parsed = JSON.parse(errorBody);
              errorDetails = parsed.error || parsed.message || errorBody.substring(0, 200);
            } catch {
              errorDetails = response.statusText;
            }

            // Sanitize error string to prevent any accidental API key leakage
            const safeErrorDetails = this.sanitizeErrorMessage(errorDetails);
            throw new ProviderHttpError(
              response.status,
              response.statusText,
              `Tavily API responded with HTTP ${response.status} (${response.statusText}): ${safeErrorDetails}`
            );
          }

          let json: TavilySearchResponsePayload;
          try {
            json = (await response.json()) as TavilySearchResponsePayload;
          } catch {
            throw new Error('Tavily API returned malformed or non-JSON response payload.');
          }

          if (!json || typeof json !== 'object') {
            throw new Error('Tavily API response is malformed: expected object response.');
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
              publishedDate: (item.published_date && typeof item.published_date === 'string') ? item.published_date : undefined,
              score: typeof item.score === 'number' ? item.score : undefined,
            });
          }

          return {
            results: transformedResults,
            totalResults: transformedResults.length,
            warnings: json.warnings && Array.isArray(json.warnings) ? json.warnings : undefined,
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
        return 'd';
      case 'WEEK':
        return 'w';
      case 'MONTH':
        return 'm';
      case 'YEAR':
        return 'y';
      default:
        return undefined;
    }
  }

  private sanitizeErrorMessage(msg: string): string {
    if (!msg) return '';
    return msg.replace(new RegExp(this.apiKey, 'g'), '[REDACTED_API_KEY]');
  }
}
