import type { ToolAvailabilityStatus } from '../types/index.js';
import type { IWebResearchProvider } from './provider.interface.js';
import type { RawSearchResponse, RawSearchResult, ProviderSearchOptions } from './types.js';

export interface MockWebResearchProviderOptions {
  name?: string | undefined;
  version?: string | undefined;
  availability?: ToolAvailabilityStatus | undefined;
  fixtures?: Record<string, RawSearchResult[]> | undefined;
  defaultResults?: RawSearchResult[] | undefined;
  simulatedDelayMs?: number | undefined;
  forceUnavailable?: boolean | undefined;
  forceMalformedResponse?: boolean | undefined;
  forceFailure?: boolean | undefined;
  warnings?: string[] | undefined;
}

/**
 * In-memory Mock Provider for Web Research testing
 * Completely offline, deterministic, zero network dependencies.
 */
export class MockWebResearchProvider implements IWebResearchProvider {
  public readonly name: string;
  public readonly version: string;
  private availability: ToolAvailabilityStatus;
  private fixtures: Map<string, RawSearchResult[]>;
  private defaultResults: RawSearchResult[];
  private simulatedDelayMs: number;
  private forceUnavailable: boolean;
  private forceMalformedResponse: boolean;
  private forceFailure: boolean;
  private warnings: string[];

  constructor(options?: MockWebResearchProviderOptions) {
    this.name = options?.name ?? 'mock-web-provider';
    this.version = options?.version ?? '1.0.0-mock';
    this.availability = options?.availability ?? 'AVAILABLE';
    this.fixtures = new Map(Object.entries(options?.fixtures ?? {}));
    const now = Date.now();
    this.defaultResults = options?.defaultResults ?? [
      {
        title: 'Instagram DM Automation Transforms Creator Sales Funnels',
        url: 'https://techgrowth.io/articles/instagram-dm-automation-2026',
        snippet: 'Comprehensive report on Instagram comment-to-DM funnels and automated lead capture for creators.',
        publishedDate: new Date(now - 24 * 3600 * 1000).toISOString(),
        score: 0.95,
      },
      {
        title: 'B2B Creator Growth with Instagram Direct Message Automation',
        url: 'https://saasgrowth.com/creator-dm-automation',
        snippet: 'Case study showing B2B SaaS creators scaling pipeline via Instagram direct message workflows and keyword automation.',
        publishedDate: new Date(now - 48 * 3600 * 1000).toISOString(),
        score: 0.92,
      },
      {
        title: 'Influencer Marketing Benchmarks Report',
        url: 'https://influencermarketinghub.com/benchmark-report',
        snippet: 'Industry benchmark survey revealing 3.5x ROI on micro-influencer product campaigns.',
        publishedDate: new Date(now - 72 * 3600 * 1000).toISOString(),
        score: 0.82,
      },
    ];
    this.simulatedDelayMs = options?.simulatedDelayMs ?? 0;
    this.forceUnavailable = options?.forceUnavailable ?? false;
    this.forceMalformedResponse = options?.forceMalformedResponse ?? false;
    this.forceFailure = options?.forceFailure ?? false;
    this.warnings = options?.warnings ?? [];
  }

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    if (this.forceUnavailable) {
      return 'UNAVAILABLE';
    }
    return this.availability;
  }

  async search(query: string, options: ProviderSearchOptions): Promise<RawSearchResponse> {
    if (this.forceUnavailable || this.availability !== 'AVAILABLE') {
      throw new Error(`Provider '${this.name}' is currently unavailable`);
    }

    if (this.forceFailure) {
      throw new Error(`Simulated provider backend failure for query: '${query}'`);
    }

    // Handle cancellation or simulated delay
    if (this.simulatedDelayMs > 0) {
      await this.sleepWithAbort(this.simulatedDelayMs, options.abortSignal);
    }

    if (options.abortSignal?.aborted) {
      throw new Error('Provider search was aborted');
    }

    if (this.forceMalformedResponse) {
      return {
        results: [{ title: 'Malformed Item', url: 'invalid-url-no-protocol', snippet: '' }],
      };
    }

    // Lookup fixture or fallback to default results
    const matchedFixture = this.fixtures.get(query.toLowerCase().trim());
    const rawResults = matchedFixture ? [...matchedFixture] : [...this.defaultResults];

    return {
      results: rawResults,
      totalResults: rawResults.length,
      warnings: this.warnings.length > 0 ? [...this.warnings] : undefined,
    };
  }

  private sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;

      const abortHandler = () => {
        if (timer) clearTimeout(timer);
        reject(new Error('Provider search cancelled via AbortSignal'));
      };

      if (signal?.aborted) {
        abortHandler();
        return;
      }

      signal?.addEventListener('abort', abortHandler, { once: true });

      timer = setTimeout(() => {
        signal?.removeEventListener('abort', abortHandler);
        resolve();
      }, ms);
    });
  }
}
