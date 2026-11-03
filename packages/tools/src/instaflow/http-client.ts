import type { IInstaFlowClient } from './provider.interface.js';
import type {
  AttributionQuery,
  InstaFlowAttributionData,
  InstaFlowGrowthMetrics,
  InstaFlowHealthStatus,
  InstaFlowProductInfo,
  MetricsQuery,
  PublishInstagramPostCommand,
  PublishInstagramPostResponse,
} from './types.js';
import {
  InstaFlowAttributionResponseSchema,
  InstaFlowGrowthMetricsResponseSchema,
  InstaFlowHealthResponseSchema,
  InstaFlowProductInfoSchema,
  PublishInstagramPostResponseSchema,
} from './schemas.js';
import {
  InstaFlowAuthError,
  InstaFlowForbiddenError,
  InstaFlowRateLimitedError,
  InstaFlowResponseValidationError,
  InstaFlowTimeoutError,
  InstaFlowUnavailableError,
} from './errors.js';
import { executeWithRetry, ProviderHttpError } from '../web-research/retry.js';

export interface HttpInstaFlowClientOptions {
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Production HTTPS Client for InstaFlow REST API Integration.
 * Strictly communicates over versioned HTTPS endpoints (/v1/...) with M2M authentication.
 */
export class HttpInstaFlowClient implements IInstaFlowClient {
  public readonly name: string = 'http-instaflow-client-v1';
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly customFetchFn: typeof fetch | undefined;

  constructor(options: HttpInstaFlowClientOptions = {}) {
    const rawUrl = options.baseUrl || 'http://localhost:3000';
    this.baseUrl = rawUrl.trim().replace(/\/+$/, '');
    this.apiKey = options.apiKey?.trim();
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 3000;
    this.customFetchFn = options.fetchFn;

    // Validate URL scheme
    if (!this.baseUrl.startsWith('http://') && !this.baseUrl.startsWith('https://')) {
      throw new Error(`Invalid InstaFlow base URL scheme: "${this.baseUrl}". Must use http:// or https://.`);
    }
  }

  private get fetchImpl(): typeof fetch {
    return this.customFetchFn ?? globalThis.fetch;
  }

  public async checkHealth(abortSignal?: AbortSignal): Promise<InstaFlowHealthStatus> {
    const rawData = await this.request('/v1/marketing/health', {
      method: 'GET',
      abortSignal,
    });

    const parsed = InstaFlowHealthResponseSchema.safeParse(rawData);
    if (!parsed.success) {
      throw new InstaFlowResponseValidationError(
        'InstaFlow health response failed schema validation.',
        parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`)
      );
    }

    return parsed.data;
  }

  public async getProductInfo(abortSignal?: AbortSignal): Promise<InstaFlowProductInfo> {
    const rawData = await this.request('/v1/marketing/product-info', {
      method: 'GET',
      abortSignal,
    });

    const parsed = InstaFlowProductInfoSchema.safeParse(rawData);
    if (!parsed.success) {
      throw new InstaFlowResponseValidationError(
        'InstaFlow product info response failed schema validation.',
        parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`)
      );
    }

    return parsed.data;
  }

  public async getGrowthMetrics(
    query: MetricsQuery,
    abortSignal?: AbortSignal
  ): Promise<InstaFlowGrowthMetrics> {
    const rawData = await this.request('/v1/marketing/growth-metrics', {
      method: 'POST',
      body: query,
      abortSignal,
    });

    const parsed = InstaFlowGrowthMetricsResponseSchema.safeParse(rawData);
    if (!parsed.success) {
      throw new InstaFlowResponseValidationError(
        'InstaFlow growth metrics response failed schema validation.',
        parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`)
      );
    }

    return parsed.data;
  }

  public async getAttributionMetrics(
    query: AttributionQuery,
    abortSignal?: AbortSignal
  ): Promise<InstaFlowAttributionData> {
    const rawData = await this.request('/v1/marketing/attribution', {
      method: 'POST',
      body: query,
      abortSignal,
    });

    const parsed = InstaFlowAttributionResponseSchema.safeParse(rawData);
    if (!parsed.success) {
      throw new InstaFlowResponseValidationError(
        'InstaFlow attribution response failed schema validation.',
        parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`)
      );
    }

    return parsed.data;
  }

  public async publishInstagramPost(
    command: PublishInstagramPostCommand,
    abortSignal?: AbortSignal
  ): Promise<PublishInstagramPostResponse> {
    const rawData = await this.request('/v1/channels/instagram/publish', {
      method: 'POST',
      body: command,
      abortSignal,
    });

    const parsed = PublishInstagramPostResponseSchema.safeParse(rawData);
    if (!parsed.success) {
      throw new InstaFlowResponseValidationError(
        'InstaFlow Instagram publish response failed schema validation.',
        parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`)
      );
    }

    return parsed.data;
  }

  /**
   * Internal Request Dispatcher with Bounded Retries & Error Mapping
   */
  private async request(
    endpoint: string,
    options: {
      method: 'GET' | 'POST';
      body?: unknown;
      abortSignal?: AbortSignal | undefined;
    }
  ): Promise<unknown> {
    const url = `${this.baseUrl}${endpoint}`;

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'INFLOURA-Marketing-OS/1.0',
    };

    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
      headers['X-InstaFlow-Service-Key'] = this.apiKey;
    }

    return executeWithRetry(
      async () => {
        const controller = new AbortController();
        let timeoutTriggered = false;

        const timer = setTimeout(() => {
          timeoutTriggered = true;
          controller.abort(new Error(`InstaFlow API request timed out after ${this.timeoutMs}ms`));
        }, this.timeoutMs);

        // Chain caller's abortSignal if provided
        if (options.abortSignal) {
          if (options.abortSignal.aborted) {
            controller.abort(options.abortSignal.reason);
          } else {
            options.abortSignal.addEventListener('abort', () => {
              controller.abort(options.abortSignal?.reason);
            });
          }
        }

        if (controller.signal.aborted) {
          const err = new Error(
            typeof controller.signal.reason === 'object' && controller.signal.reason?.message
              ? controller.signal.reason.message
              : 'Request was aborted prior to execution.'
          );
          err.name = 'AbortError';
          throw err;
        }

        try {
          const requestInit: RequestInit = {
            method: options.method,
            headers,
            signal: controller.signal,
          };
          if (options.body !== undefined) {
            requestInit.body = JSON.stringify(options.body);
          }

          const response = await this.fetchImpl(url, requestInit);

          if (!response.ok) {
            let errorText = '';
            try {
              errorText = await response.text();
            } catch {
              errorText = response.statusText;
            }

            if (response.status === 401) {
              throw new InstaFlowAuthError(`InstaFlow API 401 Unauthorized: ${errorText.substring(0, 200)}`);
            }
            if (response.status === 403) {
              throw new InstaFlowForbiddenError(`InstaFlow API 403 Forbidden: ${errorText.substring(0, 200)}`);
            }
            if (response.status === 429) {
              const retryAfter = Number(response.headers.get('Retry-After')) || undefined;
              throw new InstaFlowRateLimitedError(
                `InstaFlow API 429 Rate Limited: ${errorText.substring(0, 200)}`,
                retryAfter
              );
            }
            if (response.status === 503) {
              throw new InstaFlowUnavailableError(`InstaFlow API 503 Service Unavailable: ${errorText.substring(0, 200)}`);
            }

            throw new ProviderHttpError(
              response.status,
              response.statusText,
              `InstaFlow API responded with HTTP ${response.status} (${response.statusText}): ${errorText.substring(0, 200)}`
            );
          }

          try {
            return await response.json();
          } catch {
            throw new InstaFlowResponseValidationError('InstaFlow API returned malformed or non-JSON HTTP response.');
          }
        } catch (err: unknown) {
          if (timeoutTriggered) {
            throw new InstaFlowTimeoutError(`InstaFlow API request to "${endpoint}" timed out after ${this.timeoutMs}ms`);
          }
          throw err;
        } finally {
          clearTimeout(timer);
        }
      },
      {
        maxRetries: this.maxRetries,
        baseDelayMs: this.retryBaseDelayMs,
        maxDelayMs: this.retryMaxDelayMs,
      }
    );
  }
}
