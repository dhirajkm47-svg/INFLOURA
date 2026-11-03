/**
 * Typed Error Hierarchy for InstaFlow Integration (Step 21)
 */

export class InstaFlowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstaFlowError';
  }
}

export class InstaFlowUnavailableError extends InstaFlowError {
  constructor(message: string = 'InstaFlow API is currently unavailable or offline.') {
    super(message);
    this.name = 'InstaFlowUnavailableError';
  }
}

export class InstaFlowAuthError extends InstaFlowError {
  constructor(message: string = 'InstaFlow API authentication failed: invalid or missing API key.') {
    super(message);
    this.name = 'InstaFlowAuthError';
  }
}

export class InstaFlowForbiddenError extends InstaFlowError {
  constructor(message: string = 'InstaFlow API access forbidden: insufficient permissions or scope.') {
    super(message);
    this.name = 'InstaFlowForbiddenError';
  }
}

export class InstaFlowRateLimitedError extends InstaFlowError {
  public readonly retryAfterSeconds?: number | undefined;

  constructor(message: string = 'InstaFlow API rate limit exceeded.', retryAfterSeconds?: number) {
    super(message);
    this.name = 'InstaFlowRateLimitedError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class InstaFlowResponseValidationError extends InstaFlowError {
  public readonly validationErrors?: string[] | undefined;

  constructor(message: string, validationErrors?: string[]) {
    super(message);
    this.name = 'InstaFlowResponseValidationError';
    this.validationErrors = validationErrors;
  }
}

export class InstaFlowTimeoutError extends InstaFlowError {
  constructor(message: string = 'InstaFlow API request timed out.') {
    super(message);
    this.name = 'InstaFlowTimeoutError';
  }
}

export class InstaFlowConfigError extends InstaFlowError {
  constructor(message: string) {
    super(message);
    this.name = 'InstaFlowConfigError';
  }
}
