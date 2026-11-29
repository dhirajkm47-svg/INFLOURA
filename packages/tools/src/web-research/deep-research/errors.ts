/**
 * INFLOURA — Deep Research Domain Errors (Step 71)
 *
 * Defines the unified typed error hierarchy for iterative deep web research,
 * network boundary enforcement, content extraction, and recursive synthesis.
 */

import { CycleExecutionAbortedError } from '../../orchestrator/errors.js';

// Re-export existing CycleExecutionAbortedError directly; zero duplication
export { CycleExecutionAbortedError };

/**
 * Base error class for all Deep Research domain errors.
 * Extends standard Error with explicit prototype chaining.
 */
export class DeepResearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeepResearchError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when deep research configuration invariants are violated
 * (e.g., forbidden test seam activation in production/staging).
 */
export class ResearchConfigurationError extends DeepResearchError {
  constructor(message: string) {
    super(message);
    this.name = 'ResearchConfigurationError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when target URL contains embedded user credentials (e.g. http://user:pass@host).
 */
export class EmbeddedCredentialsRejectedError extends DeepResearchError {
  constructor(message: string = 'Target URL contains embedded credentials which are strictly prohibited') {
    super(message);
    this.name = 'EmbeddedCredentialsRejectedError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when target URL scheme is not supported (only http: and https: are allowed).
 */
export class UnsupportedSchemeError extends DeepResearchError {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedSchemeError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when a destination IP address falls into a blacklisted private, loopback,
 * link-local, carrier-grade NAT, or cloud metadata range (SSRF defense).
 */
export class SsrfBlockedError extends DeepResearchError {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when a remote HTTP response stream exceeds the maximum allowed byte limit (2 MB).
 */
export class ResponseSizeLimitExceededError extends DeepResearchError {
  constructor(message: string = 'HTTP response stream exceeded maximum allowed size (2 MB)') {
    super(message);
    this.name = 'ResponseSizeLimitExceededError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when remote Content-Type is not supported (only HTML and plain text allowed).
 */
export class UnsupportedContentTypeError extends DeepResearchError {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedContentTypeError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when an individual page fetch operation exceeds its allocated timeout.
 */
export class PageFetchTimeoutError extends DeepResearchError {
  constructor(message: string) {
    super(message);
    this.name = 'PageFetchTimeoutError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when an HTTP redirect chain exceeds the maximum allowed hop limit (3 redirects).
 */
export class MaxRedirectsExceededError extends DeepResearchError {
  constructor(message: string = 'HTTP redirect chain exceeded maximum allowed hop limit (3 redirects)') {
    super(message);
    this.name = 'MaxRedirectsExceededError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when the total iterative deep research monotonic deadline is exceeded.
 */
export class ResearchDeadlineExceededError extends DeepResearchError {
  constructor(message: string) {
    super(message);
    this.name = 'ResearchDeadlineExceededError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when article extraction or content parsing encounters an unrecoverable failure.
 */
export class ExtractionError extends DeepResearchError {
  constructor(message: string) {
    super(message);
    this.name = 'ExtractionError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when synthesis model encounters an unrecoverable inference, transport, or validation error.
 */
export class SynthesisModelError extends DeepResearchError {
  public readonly isRetryable: boolean;
  public readonly statusCode?: number | undefined;

  constructor(message: string, isRetryable: boolean = false, statusCode?: number | undefined) {
    super(message);
    this.name = 'SynthesisModelError';
    this.isRetryable = isRetryable;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when a synthesis operation exceeds its allocated timeout.
 */
export class SynthesisModelTimeoutError extends SynthesisModelError {
  constructor(message: string = 'Synthesis model operation timed out') {
    super(message, true, 408);
    this.name = 'SynthesisModelTimeoutError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}


