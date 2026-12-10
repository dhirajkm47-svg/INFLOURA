/**
 * INFLOURA — Deep Research Configuration & Invariants (Step 71)
 *
 * Defines constants and validation rules governing iterative deep research execution.
 */

/**
 * Hard global deadline maximum ceiling (120 seconds).
 * Callers may request shorter timeouts, but never exceed this ceiling.
 */
export const MAX_RESEARCH_DEADLINE_MS = 120_000;

/**
 * Default global deadline applied when caller does not specify timeoutMs.
 */
export const DEFAULT_RESEARCH_DEADLINE_MS = 120_000;

/**
 * Maximum timeout permitted for an individual HTTP page fetch request (10 seconds).
 */
export const PER_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Maximum allowed HTTP redirect hops (hops 1, 2, 3 permitted; 4th hop rejected).
 */
export const MAX_REDIRECT_HOPS = 3;

/**
 * Maximum streaming response size cutoff (2 MB = 2,097,152 bytes).
 */
export const MAX_RESPONSE_SIZE_BYTES = 2_097_152;

/**
 * Maximum extracted plain text characters retained from a single HTML page (50,000 characters).
 */
export const MAX_EXTRACTED_CHARACTERS = 50_000;

/**
 * Maximum recursive search depth (Depth 0 = initial root search; Depth 1 = gap follow-up).
 */
export const MAX_SEARCH_DEPTH = 2;

/**
 * Maximum search breadth (max 3 follow-up queries generated per recursive iteration).
 */
export const MAX_SEARCH_BREADTH = 3;

/**
 * Maximum concurrent HTTP page fetches executed in parallel.
 */
export const MAX_CONCURRENT_PAGE_FETCHES = 2;

/**
 * Resolves the effective monotonic deadline for deep research execution.
 *
 * Enforces strict integer millisecond numeric contract:
 * - Omitted or null: Returns default ceiling (120_000 ms).
 * - Non-number or non-finite (NaN, Infinity, -Infinity, strings, etc.): Throws TypeError.
 * - Non-positive (<= 0): Throws RangeError.
 * - Positive fractional values (e.g. 0.5, 100.25): Throws RangeError (rejected, never silently floored).
 * - Positive integer <= 120_000: Honored verbatim (never lengthened).
 * - Integer > 120_000: Clamped down strictly to MAX_RESEARCH_DEADLINE_MS (120_000 ms).
 *
 * @param requestedTimeoutMs - The requested timeout in milliseconds.
 * @returns The effective deadline in milliseconds.
 * @throws {TypeError} When input is not a finite number.
 * @throws {RangeError} When input is non-positive or non-integer.
 */
export function resolveEffectiveDeadlineMs(requestedTimeoutMs?: unknown): number {
  if (requestedTimeoutMs === undefined || requestedTimeoutMs === null) {
    return DEFAULT_RESEARCH_DEADLINE_MS;
  }

  if (typeof requestedTimeoutMs !== 'number' || !Number.isFinite(requestedTimeoutMs)) {
    throw new TypeError('timeoutMs must be a finite integer number.');
  }

  if (requestedTimeoutMs <= 0) {
    throw new RangeError('timeoutMs must be greater than 0.');
  }

  if (!Number.isInteger(requestedTimeoutMs)) {
    throw new RangeError('timeoutMs must be an integer number of milliseconds.');
  }

  return Math.min(requestedTimeoutMs, MAX_RESEARCH_DEADLINE_MS);
}
