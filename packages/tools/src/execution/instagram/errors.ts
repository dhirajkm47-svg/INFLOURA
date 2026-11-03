/**
 * INFLOURA — Typed Errors for Instagram / Meta Execution (Step 28)
 */

export class InstagramExecutionError extends Error {
  public readonly isRetryable: boolean;
  public readonly errorCategory: string;

  constructor(message: string, errorCategory: string = 'UNKNOWN_ERROR', isRetryable: boolean = false) {
    super(message);
    this.name = 'InstagramExecutionError';
    this.errorCategory = errorCategory;
    this.isRetryable = isRetryable;
  }
}

export class InstagramExecutionDisabledError extends InstagramExecutionError {
  constructor(message: string = 'Instagram execution is disabled by configuration (Kill Switch is active).') {
    super(message, 'POLICY_VIOLATION', false);
    this.name = 'InstagramExecutionDisabledError';
  }
}

export class InstagramSSRFError extends InstagramExecutionError {
  constructor(message: string = 'Media URL failed SSRF security validation.') {
    super(message, 'INVALID_PAYLOAD', false);
    this.name = 'InstagramSSRFError';
  }
}

export class InstagramCaptionLengthExceededError extends InstagramExecutionError {
  constructor(length: number, max: number = 2200) {
    super(`Instagram caption length (${length}) exceeds maximum allowable limit of ${max} characters.`, 'INVALID_PAYLOAD', false);
    this.name = 'InstagramCaptionLengthExceededError';
  }
}

export class InstagramUnauthorizedAccountError extends InstagramExecutionError {
  constructor(accountId: string) {
    super(`Target Instagram account "${accountId}" is not authorized for the active workspace context.`, 'POLICY_VIOLATION', false);
    this.name = 'InstagramUnauthorizedAccountError';
  }
}

export class InstagramAmbiguousOutcomeError extends InstagramExecutionError {
  constructor(message: string = 'Ambiguous external network outcome: request may have reached Meta, post-send response timed out.') {
    super(message, 'NETWORK_TIMEOUT', false);
    this.name = 'InstagramAmbiguousOutcomeError';
  }
}
