/**
 * Bounded Retry Utility for Web Research Providers
 * Explicitly distinguishes retryable transient network/HTTP errors from non-retryable client errors.
 */

export interface RetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  abortSignal?: AbortSignal | undefined;
}

export class ProviderHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly statusText: string,
    message?: string
  ) {
    super(message || `HTTP ${statusCode}: ${statusText}`);
    this.name = 'ProviderHttpError';
  }

  get isRetryable(): boolean {
    return isRetryableHttpStatus(this.statusCode);
  }
}

/**
 * Determines if an HTTP status code represents a transient retryable failure.
 * - 429: Rate Limit Exceeded (Transient)
 * - 500: Internal Server Error (Transient)
 * - 502: Bad Gateway (Transient)
 * - 503: Service Unavailable (Transient)
 * - 504: Gateway Timeout (Transient)
 *
 * Permanent client errors (400, 401, 403, 404, etc.) are strictly NOT retryable.
 */
export function isRetryableHttpStatus(statusCode: number): boolean {
  return (
    statusCode === 429 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504
  );
}

/**
 * Determines if a thrown error represents a transient network/connection failure.
 */
export function isRetryableNetworkError(error: unknown): boolean {
  if (!error) return false;

  if (error instanceof ProviderHttpError) {
    return error.isRetryable;
  }

  if (error instanceof Error) {
    // Check for AbortError (timeout-induced) or network failure
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return true;
    }

    const code = (error as { code?: string }).code;
    if (
      code === 'ECONNRESET' ||
      code === 'ECONNREFUSED' ||
      code === 'ETIMEDOUT' ||
      code === 'EAI_AGAIN' ||
      code === 'UND_ERR_CONNECT_TIMEOUT' ||
      code === 'UND_ERR_SOCKET'
    ) {
      return true;
    }

    const msg = error.message.toLowerCase();
    if (
      msg.includes('network') ||
      msg.includes('fetch failed') ||
      msg.includes('socket hung up') ||
      msg.includes('connection reset') ||
      msg.includes('timeout')
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Executes an asynchronous operation with bounded exponential backoff and jitter.
 * Never performs infinite retries.
 */
export async function executeWithRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries);
  const baseDelayMs = Math.max(10, options.baseDelayMs);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs);

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    // Respect external cancellation before attempting
    if (options.abortSignal?.aborted) {
      throw new Error('Operation aborted prior to execution attempt');
    }

    try {
      return await operation(attempt);
    } catch (err: unknown) {
      lastError = err;

      // Check if attempt can be retried
      const isRetryable = isRetryableNetworkError(err);
      if (!isRetryable || attempt >= maxRetries) {
        throw err;
      }

      // Check if external abort signal was triggered
      if (options.abortSignal?.aborted) {
        throw err;
      }

      // Compute exponential backoff with random jitter: min(maxDelay, baseDelay * 2^attempt + jitter)
      const exponentialDelay = baseDelayMs * Math.pow(2, attempt);
      const jitter = Math.floor(Math.random() * 100);
      const delayMs = Math.min(maxDelayMs, exponentialDelay + jitter);

      await sleepWithAbort(delayMs, options.abortSignal);
    }
  }

  throw lastError;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;

    const onAbort = () => {
      if (timer) clearTimeout(timer);
      reject(new Error('Retry delay aborted via AbortSignal'));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }

    signal?.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
  });
}
