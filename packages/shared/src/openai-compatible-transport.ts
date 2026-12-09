import { SecretSanitizer } from './secret-sanitizer.js';

export type OpenAICompatibleErrorType =
  | 'AUTH'
  | 'VALIDATION'
  | 'RATE_LIMIT'
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'MALFORMED'
  | 'CONTEXT_LIMIT'
  | 'HTTP';

export class OpenAICompatibleTransportError extends Error {
  public readonly statusCode?: number | undefined;
  public readonly isRetryable: boolean;
  public readonly errorType: OpenAICompatibleErrorType;
  public readonly retryAfterMs?: number | undefined;

  constructor(
    message: string,
    options: {
      statusCode?: number | undefined;
      isRetryable: boolean;
      errorType: OpenAICompatibleErrorType;
      retryAfterMs?: number | undefined;
    }
  ) {
    super(message);
    this.name = 'OpenAICompatibleTransportError';
    this.statusCode = options.statusCode;
    this.isRetryable = options.isRetryable;
    this.errorType = options.errorType;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export interface OpenAICompatibleTransportOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
  extraHeaders?: Record<string, string> | undefined;
  fetchFn?: typeof fetch | undefined;
  /** Maximum response body size in bytes. Responses exceeding this are rejected. Default 2 MiB. */
  maxResponseBytes?: number | undefined;
  /**
   * When true, reject non-HTTPS URLs for non-loopback hosts.
   * Automatically enabled when NODE_ENV=production unless explicitly set to false.
   */
  enforceHttps?: boolean | undefined;
}

export interface OpenAIChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  name?: string | undefined;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string;
    };
  }> | undefined;
  tool_call_id?: string | undefined;
}

export interface OpenAIToolDefinition {
  type: 'function';
  function: {
    name: string;
    description?: string | undefined;
    parameters?: Record<string, unknown> | undefined;
  };
}

export interface OpenAIChatCompletionRequest {
  model?: string | undefined;
  messages: OpenAIChatMessage[];
  temperature?: number | undefined;
  max_tokens?: number | undefined;
  tools?: OpenAIToolDefinition[] | undefined;
  response_format?: { type: 'text' | 'json_object' } | undefined;
  stream?: false | undefined;
}

export interface OpenAIChatCompletionResponse {
  id?: string | undefined;
  model?: string | undefined;
  choices: Array<{
    index?: number | undefined;
    message: {
      role?: string | undefined;
      content?: string | null | undefined;
      tool_calls?: Array<{
        id?: string | undefined;
        type?: string | undefined;
        function: {
          name: string;
          arguments: string | Record<string, unknown>;
        };
      }> | undefined;
    };
    finish_reason?: string | null | undefined;
  }>;
  usage?: {
    prompt_tokens?: number | undefined;
    completion_tokens?: number | undefined;
    total_tokens?: number | undefined;
  } | undefined;
}

const MAX_ERROR_BODY_PREVIEW = 300;
const MAX_ERROR_BODY_READ_BYTES = 64 * 1024; // 64 KiB cap for upstream error bodies
const MAX_RETRY_AFTER_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB

const LOOPBACK_HOSTS = new Set(['localhost', '::1', '[::1]', '[0:0:0:0:0:0:0:1]', '0:0:0:0:0:0:0:1']);
const IPV4_LOOPBACK_REGEX = /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

/**
 * Returns true if the hostname is an explicit loopback address (safe over plain HTTP).
 * Rejects lookalike hostnames such as "127.evil.com" or "localhost.evil.com".
 */
function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return LOOPBACK_HOSTS.has(lower) || IPV4_LOOPBACK_REGEX.test(lower);
}

/**
 * Reads an HTTP Response body as UTF-8 text while strictly enforcing a byte limit
 * during stream consumption. Cancels the reader immediately if maxBytes is exceeded.
 */
async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
  callerSignal?: AbortSignal
): Promise<string> {
  const contentLengthHeader = response.headers?.get?.('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    const trimmedLen = contentLengthHeader.trim();
    if (/^\d+$/.test(trimmedLen)) {
      const declaredBytes = Number(trimmedLen);
      if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore stream cancellation errors
        }
        throw new OpenAICompatibleTransportError(
          `Gateway response body exceeds maximum size (${declaredBytes} bytes > ${maxBytes} limit).`,
          { isRetryable: false, errorType: 'MALFORMED' }
        );
      }
    }
  }

  if (!response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new OpenAICompatibleTransportError(
        `Gateway response body exceeds maximum size (${buffer.byteLength} bytes > ${maxBytes} limit).`,
        { isRetryable: false, errorType: 'MALFORMED' }
      );
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      if (callerSignal?.aborted) {
        try {
          await reader.cancel();
        } catch {
          // Ignore
        }
        throw new OpenAICompatibleTransportError('Request cancelled by caller AbortSignal.', {
          isRetryable: false,
          errorType: 'CANCELLED',
        });
      }

      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore stream cancellation errors
          }
          throw new OpenAICompatibleTransportError(
            `Gateway response body exceeds maximum size (${totalBytes} bytes > ${maxBytes} limit).`,
            { isRetryable: false, errorType: 'MALFORMED' }
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors if stream already closed/cancelled
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

/**
 * Validates and normalizes an OpenAI-compatible gateway base URL.
 * Requires http:// or https:// and strips trailing slashes.
 */
export function normalizeGatewayBaseUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new OpenAICompatibleTransportError('Gateway baseUrl must be a non-empty URL string.', {
      isRetryable: false,
      errorType: 'VALIDATION',
    });
  }

  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OpenAICompatibleTransportError(`Invalid gateway baseUrl: "${SecretSanitizer.sanitizeString(trimmed)}"`, {
      isRetryable: false,
      errorType: 'VALIDATION',
    });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OpenAICompatibleTransportError(
      `Unsupported gateway baseUrl protocol "${parsed.protocol}". Expected http: or https:.`,
      {
        isRetryable: false,
        errorType: 'VALIDATION',
      }
    );
  }

  if (parsed.username || parsed.password) {
    throw new OpenAICompatibleTransportError(
      'Gateway baseUrl must not embed credentials in the URL. Use apiKey instead.',
      {
        isRetryable: false,
        errorType: 'VALIDATION',
      }
    );
  }

  if (parsed.search || parsed.hash) {
    throw new OpenAICompatibleTransportError(
      'Gateway baseUrl must not contain query parameters or URL fragments.',
      {
        isRetryable: false,
        errorType: 'VALIDATION',
      }
    );
  }

  return trimmed.replace(/\/+$/, '');
}

/**
 * Sanitizes upstream error text by redacting the configured apiKey, applying SecretSanitizer,
 * and bounding preview length.
 */
export function sanitizeUpstreamErrorText(rawText: string, apiKey: string, maxLength = MAX_ERROR_BODY_PREVIEW): string {
  let scrubbed = rawText || '';
  if (apiKey && apiKey.length >= 4) {
    scrubbed = scrubbed.split(apiKey).join('[REDACTED_API_KEY]');
  }
  scrubbed = SecretSanitizer.sanitizeString(scrubbed);
  if (scrubbed.length > maxLength) {
    return `${scrubbed.slice(0, maxLength)}...`;
  }
  return scrubbed;
}

/**
 * Parses an HTTP Retry-After header value (seconds or HTTP-date) into milliseconds.
 */
export function parseRetryAfterMs(headerValue: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!headerValue || typeof headerValue !== 'string') {
    return undefined;
  }

  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.round(seconds * 1000), MAX_RETRY_AFTER_MS);
    }
    return undefined;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const deltaMs = parsedDateMs - nowMs;
    if (deltaMs > 0) {
      return Math.min(deltaMs, MAX_RETRY_AFTER_MS);
    }
    return 0;
  }

  return undefined;
}

function isContextLimitMessage(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('context length') ||
    lower.includes('context_length') ||
    lower.includes('maximum context') ||
    lower.includes('too many tokens') ||
    lower.includes('token limit')
  );
}

function isRetryableNetworkFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: string }).code;
  if (
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'ENOTFOUND' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_SOCKET'
  ) {
    return true;
  }

  const msg = error.message.toLowerCase();
  return (
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('socket hung up') ||
    msg.includes('econnrefused') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('timed out')
  );
}

async function sleepWithAbort(ms: number, abortSignal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (abortSignal?.aborted) {
    throw new OpenAICompatibleTransportError('Request cancelled by caller AbortSignal.', {
      isRetryable: false,
      errorType: 'CANCELLED',
    });
  }

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new OpenAICompatibleTransportError('Request cancelled by caller AbortSignal.', {
          isRetryable: false,
          errorType: 'CANCELLED',
        })
      );
    };

    abortSignal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Shared HTTP Transport for OpenAI-Compatible AI Gateways (e.g., OmniRoute, Groq, Gemini OpenAI endpoint).
 */
export class OpenAICompatibleTransport {
  public readonly baseUrl: string;
  public readonly model: string;
  private readonly apiKey: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly extraHeaders: Record<string, string>;
  private readonly customFetchFn: typeof fetch | undefined;
  private readonly isNgrokHost: boolean;
  private readonly maxResponseBytes: number;
  private readonly enforceHttps: boolean;

  constructor(options: OpenAICompatibleTransportOptions) {
    this.baseUrl = normalizeGatewayBaseUrl(options.baseUrl);

    if (!options.apiKey || typeof options.apiKey !== 'string' || options.apiKey.trim().length === 0) {
      throw new OpenAICompatibleTransportError('Gateway apiKey must be a non-empty string.', {
        isRetryable: false,
        errorType: 'VALIDATION',
      });
    }
    this.apiKey = options.apiKey.trim();

    if (!options.model || typeof options.model !== 'string' || options.model.trim().length === 0) {
      throw new OpenAICompatibleTransportError('Gateway model must be a non-empty string.', {
        isRetryable: false,
        errorType: 'VALIDATION',
      });
    }
    this.model = options.model.trim();

    this.defaultTimeoutMs = options.timeoutMs ?? 60_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1_000;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 10_000;
    this.extraHeaders = options.extraHeaders ? { ...options.extraHeaders } : {};
    this.customFetchFn = options.fetchFn;

    const hostname = new URL(this.baseUrl).hostname.toLowerCase();
    this.isNgrokHost = hostname.includes('ngrok');

    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

    // Determine HTTPS enforcement: explicit option wins, else production means enforced.
    const isProduction = typeof process !== 'undefined' && process.env?.NODE_ENV === 'production';
    this.enforceHttps = options.enforceHttps ?? isProduction;

    // Reject non-HTTPS for non-loopback hosts when enforcement is active.
    const parsedUrl = new URL(this.baseUrl);
    if (this.enforceHttps && parsedUrl.protocol !== 'https:' && !isLoopbackHost(parsedUrl.hostname)) {
      throw new OpenAICompatibleTransportError(
        `Production HTTPS enforcement: gateway baseUrl "${SecretSanitizer.sanitizeString(this.baseUrl)}" ` +
        'uses plain HTTP for a non-loopback host. Use https:// or set enforceHttps=false for development.',
        { isRetryable: false, errorType: 'VALIDATION' }
      );
    }
  }

  private get fetchImpl(): typeof fetch {
    return this.customFetchFn ?? globalThis.fetch;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
      ...this.extraHeaders,
    };

    if (this.isNgrokHost) {
      headers['ngrok-skip-browser-warning'] = 'true';
    }

    return headers;
  }

  /**
   * Probes GET ${baseUrl}/models with Bearer auth. Returns availability status and model IDs if listed.
   */
  public async checkModelsAvailability(options?: {
    timeoutMs?: number | undefined;
    abortSignal?: AbortSignal | undefined;
  }): Promise<{ available: boolean; models?: string[] | undefined }> {
    if (options?.abortSignal?.aborted) {
      return { available: false };
    }

    const timeoutMs = options?.timeoutMs ?? Math.min(this.defaultTimeoutMs, 5_000);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Availability check timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const onCallerAbort = () => controller.abort(options?.abortSignal?.reason);
    options?.abortSignal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: this.buildHeaders(),
        redirect: 'manual',
        signal: controller.signal,
      });

      if (!response.ok || (response.status >= 300 && response.status < 400)) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore
        }
        return { available: false };
      }

      const rawModelsBody = await readBoundedResponseText(response, this.maxResponseBytes, options?.abortSignal);
      const json = JSON.parse(rawModelsBody) as { data?: Array<{ id?: unknown }> };
      const models = Array.isArray(json?.data)
        ? json.data
            .map((item) => (typeof item?.id === 'string' ? item.id : null))
            .filter((id): id is string => id !== null)
        : undefined;

      return { available: true, models };
    } catch {
      return { available: false };
    } finally {
      clearTimeout(timer);
      options?.abortSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /**
   * Executes POST ${baseUrl}/chat/completions with bounded retries, timeout control, and secret-safe error mapping.
   */
  public async createChatCompletion(
    request: OpenAIChatCompletionRequest,
    options?: {
      timeoutMs?: number | undefined;
      abortSignal?: AbortSignal | undefined;
    }
  ): Promise<OpenAIChatCompletionResponse> {
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const payload: OpenAIChatCompletionRequest = {
      ...request,
      model: request.model?.trim() || this.model,
      stream: false,
    };

    let lastError: OpenAICompatibleTransportError | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (options?.abortSignal?.aborted) {
        throw new OpenAICompatibleTransportError('Request cancelled by caller AbortSignal.', {
          isRetryable: false,
          errorType: 'CANCELLED',
        });
      }

      try {
        return await this.executeSingleChatAttempt(payload, timeoutMs, options?.abortSignal);
      } catch (err: unknown) {
        const transportErr = this.normalizeError(err, timeoutMs);
        lastError = transportErr;

        if (!transportErr.isRetryable || attempt >= this.maxRetries) {
          throw transportErr;
        }

        const exponentialDelay = Math.min(
          this.retryBaseDelayMs * Math.pow(2, attempt),
          this.retryMaxDelayMs
        );
        const delayMs =
          transportErr.retryAfterMs !== undefined
            ? Math.max(transportErr.retryAfterMs, 0)
            : exponentialDelay;

        await sleepWithAbort(delayMs, options?.abortSignal);
      }
    }

    throw lastError ?? new OpenAICompatibleTransportError('Gateway request failed.', {
      isRetryable: false,
      errorType: 'HTTP',
    });
  }

  private async executeSingleChatAttempt(
    payload: OpenAIChatCompletionRequest,
    timeoutMs: number,
    callerSignal?: AbortSignal
  ): Promise<OpenAIChatCompletionResponse> {
    const controller = new AbortController();
    let timeoutTriggered = false;

    const timeoutTimer = setTimeout(() => {
      timeoutTriggered = true;
      controller.abort(new Error(`Gateway request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const onCallerAbort = () => {
      controller.abort(callerSignal?.reason ?? new Error('Cancelled by caller'));
    };
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore
        }
        throw new OpenAICompatibleTransportError(
          `Gateway returned HTTP redirect (${response.status}), which is blocked to prevent credential leakage.`,
          { statusCode: response.status, isRetryable: false, errorType: 'VALIDATION' }
        );
      }

      if (!response.ok) {
        let rawErrorText = '';
        try {
          rawErrorText = await readBoundedResponseText(
            response,
            Math.min(this.maxResponseBytes, MAX_ERROR_BODY_READ_BYTES),
            callerSignal
          );
        } catch {
          rawErrorText = response.statusText || '';
        }

        const safePreview = sanitizeUpstreamErrorText(rawErrorText, this.apiKey);
        const status = response.status;
        const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));

        if (status === 401 || status === 403) {
          throw new OpenAICompatibleTransportError(
            `Gateway authentication failed (HTTP ${status}): ${safePreview || 'Unauthorized'}`,
            { statusCode: status, isRetryable: false, errorType: 'AUTH' }
          );
        }

        if (status === 400 || status === 422) {
          const errorType: OpenAICompatibleErrorType = isContextLimitMessage(safePreview)
            ? 'CONTEXT_LIMIT'
            : 'VALIDATION';
          throw new OpenAICompatibleTransportError(
            `Gateway rejected request (HTTP ${status}): ${safePreview || response.statusText}`,
            { statusCode: status, isRetryable: false, errorType }
          );
        }

        if (status === 404) {
          throw new OpenAICompatibleTransportError(
            `Gateway endpoint or model not found (HTTP 404): ${safePreview || response.statusText}`,
            { statusCode: 404, isRetryable: false, errorType: 'VALIDATION' }
          );
        }

        if (status === 429) {
          throw new OpenAICompatibleTransportError(
            `Gateway rate limit exceeded (HTTP 429): ${safePreview || 'Too Many Requests'}`,
            { statusCode: 429, isRetryable: true, errorType: 'RATE_LIMIT', retryAfterMs }
          );
        }

        if (status === 500 || status === 502 || status === 503 || status === 504) {
          throw new OpenAICompatibleTransportError(
            `Gateway temporarily unavailable (HTTP ${status}): ${safePreview || response.statusText}`,
            { statusCode: status, isRetryable: true, errorType: 'UNAVAILABLE', retryAfterMs }
          );
        }

        throw new OpenAICompatibleTransportError(
          `Gateway HTTP error ${status}: ${safePreview || response.statusText}`,
          { statusCode: status, isRetryable: false, errorType: 'HTTP' }
        );
      }

      const rawBody = await readBoundedResponseText(response, this.maxResponseBytes, callerSignal);

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        throw new OpenAICompatibleTransportError('Gateway returned invalid or non-JSON HTTP response.', {
          isRetryable: false,
          errorType: 'MALFORMED',
        });
      }

      if (
        !parsedJson ||
        typeof parsedJson !== 'object' ||
        !Array.isArray((parsedJson as { choices?: unknown }).choices) ||
        (parsedJson as { choices: unknown[] }).choices.length === 0
      ) {
        throw new OpenAICompatibleTransportError(
          'Gateway response is malformed: missing non-empty "choices" array.',
          { isRetryable: false, errorType: 'MALFORMED' }
        );
      }

      return parsedJson as OpenAIChatCompletionResponse;
    } catch (err: unknown) {
      if (err instanceof OpenAICompatibleTransportError) {
        throw err;
      }

      if (callerSignal?.aborted && !timeoutTriggered) {
        throw new OpenAICompatibleTransportError('Request cancelled by caller AbortSignal.', {
          isRetryable: false,
          errorType: 'CANCELLED',
        });
      }

      if (timeoutTriggered || (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'))) {
        throw new OpenAICompatibleTransportError(`Gateway request timed out after ${timeoutMs}ms.`, {
          statusCode: 504,
          isRetryable: true,
          errorType: 'TIMEOUT',
        });
      }

      throw err;
    } finally {
      clearTimeout(timeoutTimer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  private normalizeError(err: unknown, timeoutMs: number): OpenAICompatibleTransportError {
    if (err instanceof OpenAICompatibleTransportError) {
      return err;
    }

    if (isRetryableNetworkFailure(err)) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      return new OpenAICompatibleTransportError(
        `Gateway network error: ${sanitizeUpstreamErrorText(rawMsg, this.apiKey)}`,
        { statusCode: 503, isRetryable: true, errorType: 'UNAVAILABLE' }
      );
    }

    const rawMsg = err instanceof Error ? err.message : String(err);
    return new OpenAICompatibleTransportError(
      `Gateway request failed (timeout=${timeoutMs}ms): ${sanitizeUpstreamErrorText(rawMsg, this.apiKey)}`,
      { isRetryable: false, errorType: 'HTTP' }
    );
  }
}
