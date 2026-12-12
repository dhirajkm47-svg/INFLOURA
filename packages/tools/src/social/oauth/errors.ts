/**
 * INFLOURA — Social OAuth Platform Errors & Secret Scrubbing
 * Typed error taxonomy for Google/YouTube, LinkedIn, Mock OAuth clients, and credential resolution.
 */

import type { SocialPlatform } from '@infloura/schemas';
import { SecretSanitizer } from '@infloura/shared';

/**
 * Private unexported cross-realm brand verifying errors originated from OAuthPlatformError.
 * Combined with strict own-property checks and a closed registry so arbitrary errors
 * carrying `.code` and `.provider` can never be promoted into trusted OAuth errors.
 */
const OAUTH_PLATFORM_ERROR_BRAND = Symbol.for(
  '__infloura_internal_oauth_platform_error_brand_v1__'
);

const BOTH_OAUTH_PROVIDERS: ReadonlySet<SocialPlatform> = new Set(['YOUTUBE', 'LINKEDIN']);
const YOUTUBE_OAUTH_ONLY: ReadonlySet<SocialPlatform> = new Set(['YOUTUBE']);

export const APPROVED_OAUTH_ERROR_REGISTRY: Readonly<
  Record<string, { readonly allowedProviders: ReadonlySet<SocialPlatform> }>
> = Object.freeze({
  OAUTH_CLIENT_VALIDATION_FAILED: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_CLIENT_MISCONFIGURED: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_MOCK_FORBIDDEN_IN_PROD: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_PROVIDER_TIMEOUT: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_PROVIDER_NETWORK_ERROR: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_PROVIDER_UNAVAILABLE: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_PROVIDER_RATE_LIMITED: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_INVALID_GRANT: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_PROVIDER_REJECTED: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_RESPONSE_INVALID: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  YOUTUBE_CHANNEL_NOT_FOUND: Object.freeze({ allowedProviders: YOUTUBE_OAUTH_ONLY }),
  OAUTH_IDENTITY_INVALID: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_REVOCATION_IN_PROGRESS: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_CREDENTIAL_LEASE_CONFLICT: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
  OAUTH_REFRESH_DESYNC_QUARANTINED: Object.freeze({ allowedProviders: BOTH_OAUTH_PROVIDERS }),
});

export type OAuthRouteErrorStage =
  | 'configuration'
  | 'token_exchange'
  | 'identity_resolution';

export interface NormalizedRouteOAuthError {
  readonly trusted: boolean;
  readonly code: string;
  readonly httpStatus: 422 | 500 | 502;
  readonly logErrorCode?: string | undefined;
}

/**
 * Explicit route normalization boundary validating error brand, own properties,
 * closed error-code registry membership, and route provider compatibility.
 */
export function normalizeOAuthErrorForRoute(
  err: unknown,
  expectedProvider: SocialPlatform,
  stage: OAuthRouteErrorStage
): NormalizedRouteOAuthError {
  const fallback =
    stage === 'configuration'
      ? { code: 'OAUTH_PROVIDER_NOT_CONFIGURED', httpStatus: 500 as const }
      : stage === 'token_exchange'
        ? { code: 'PROVIDER_TOKEN_EXCHANGE_FAILED', httpStatus: 502 as const }
        : { code: 'PROVIDER_IDENTITY_RESOLUTION_FAILED', httpStatus: 502 as const };

  if (!(err instanceof Error)) {
    return { trusted: false, ...fallback, logErrorCode: undefined };
  }

  const hasOwnBrand =
    Object.prototype.hasOwnProperty.call(err, OAUTH_PLATFORM_ERROR_BRAND) &&
    (err as unknown as Record<symbol, unknown>)[OAUTH_PLATFORM_ERROR_BRAND] === true;

  if (!(err instanceof OAuthPlatformError) && !hasOwnBrand) {
    return { trusted: false, ...fallback, logErrorCode: undefined };
  }

  if (
    !Object.prototype.hasOwnProperty.call(err, 'code') ||
    !Object.prototype.hasOwnProperty.call(err, 'provider')
  ) {
    return { trusted: false, ...fallback, logErrorCode: undefined };
  }

  const rawCode = (err as { code?: unknown }).code;
  const rawProvider = (err as { provider?: unknown }).provider;

  if (
    typeof rawCode !== 'string' ||
    !Object.prototype.hasOwnProperty.call(APPROVED_OAUTH_ERROR_REGISTRY, rawCode)
  ) {
    return { trusted: false, ...fallback, logErrorCode: undefined };
  }

  if (rawProvider !== 'YOUTUBE' && rawProvider !== 'LINKEDIN') {
    return { trusted: false, ...fallback, logErrorCode: undefined };
  }

  if (rawProvider !== expectedProvider) {
    return { trusted: false, ...fallback, logErrorCode: undefined };
  }

  const registryEntry = APPROVED_OAUTH_ERROR_REGISTRY[rawCode];
  if (!registryEntry || !registryEntry.allowedProviders.has(expectedProvider)) {
    return { trusted: false, ...fallback, logErrorCode: undefined };
  }

  if (stage === 'configuration') {
    if (rawCode === 'OAUTH_MOCK_FORBIDDEN_IN_PROD') {
      return {
        trusted: true,
        code: 'OAUTH_MOCK_FORBIDDEN_IN_PROD',
        httpStatus: 500,
        logErrorCode: rawCode,
      };
    }
    return {
      trusted: true,
      code: 'OAUTH_PROVIDER_NOT_CONFIGURED',
      httpStatus: 500,
      logErrorCode: rawCode,
    };
  }

  if (
    stage === 'identity_resolution' &&
    expectedProvider === 'YOUTUBE' &&
    rawCode === 'YOUTUBE_CHANNEL_NOT_FOUND'
  ) {
    return {
      trusted: true,
      code: 'YOUTUBE_CHANNEL_NOT_FOUND',
      httpStatus: 422,
      logErrorCode: 'YOUTUBE_CHANNEL_NOT_FOUND',
    };
  }

  return {
    trusted: true,
    code: fallback.code,
    httpStatus: 502,
    logErrorCode: rawCode,
  };
}

const EXTRA_OAUTH_SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  {
    pattern: /(["'\\]*(?:refresh[_-]?token|refreshToken|code[_-]?verifier|codeVerifier|id[_-]?token|idToken|client[_-]?secret|access[_-]?token|accessToken)["'\\]*\s*[:=]\s*["'\\]*)(?!\s*\[REDACTED)([^"'\r\n\\,&}\s]{3,})(["'\\]*)/gi,
    replacement: '$1[REDACTED_OAUTH_SECRET]$3',
  },
  {
    pattern: /(\b(?:refresh_token|code_verifier|id_token|access_token|client_secret|code)=)([^&\s"']+)/gi,
    replacement: '$1[REDACTED_OAUTH_SECRET]',
  },
];

/**
 * Scrubs sensitive OAuth secrets (tokens, client secrets, verifiers, authorization codes)
 * from untrusted error strings and provider HTTP error bodies before logging or throwing.
 */
export function sanitizeOAuthErrorText(
  input: string | undefined | null,
  knownSecrets?: ReadonlyArray<string | undefined | null>
): string {
  if (!input || typeof input !== 'string') {
    return '';
  }

  let sanitized = input;

  // 1. Strip exact secret substrings first so echoed token fragments cannot survive partial regexes
  if (knownSecrets) {
    for (const secret of knownSecrets) {
      if (typeof secret === 'string' && secret.trim().length > 0) {
        const trimmed = secret.trim();
        if (trimmed.length >= 4 && sanitized.includes(trimmed)) {
          sanitized = sanitized.split(trimmed).join('[REDACTED_SECRET]');
        }
      }
    }
  }

  // 2. Scrub OAuth-specific parameters/fields missing from generic SecretSanitizer
  for (const rule of EXTRA_OAUTH_SECRET_PATTERNS) {
    sanitized = sanitized.replace(rule.pattern, rule.replacement);
  }

  // 3. Apply shared SecretSanitizer hygiene rules
  sanitized = SecretSanitizer.sanitizeString(sanitized);

  // 4. Remove ASCII control chars and enforce bounded output length
  sanitized = sanitized.replace(/[\r\n\0\t]+/g, ' ').trim();
  if (sanitized.length > 300) {
    return `${sanitized.slice(0, 297)}...`;
  }
  return sanitized;
}

export interface OAuthPlatformErrorOptions {
  provider: SocialPlatform;
  operation: string;
  code: string;
  message: string;
  statusCode?: number | undefined;
  isRetryable: boolean;
  requiresReauth?: boolean | undefined;
}

/**
 * Base prototype-safe error for all Step 5D Phase 3 OAuth platform client operations.
 */
export class OAuthPlatformError extends Error {
  public readonly provider: SocialPlatform;
  public readonly operation: string;
  public readonly code: string;
  public readonly statusCode?: number | undefined;
  public readonly isRetryable: boolean;
  public readonly requiresReauth: boolean;

  constructor(options: OAuthPlatformErrorOptions) {
    super(sanitizeOAuthErrorText(options.message));
    this.name = new.target.name;
    this.provider = options.provider;
    this.operation = options.operation;
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.isRetryable = options.isRetryable;
    this.requiresReauth = options.requiresReauth ?? false;
    Object.defineProperty(this, OAUTH_PLATFORM_ERROR_BRAND, {
      value: true,
      enumerable: false,
      writable: false,
      configurable: false,
    });
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class OAuthClientValidationError extends OAuthPlatformError {
  constructor(provider: SocialPlatform, operation: string, message: string) {
    super({
      provider,
      operation,
      code: 'OAUTH_CLIENT_VALIDATION_FAILED',
      message,
      isRetryable: false,
      requiresReauth: false,
    });
  }
}

export class OAuthClientConfigurationError extends OAuthPlatformError {
  constructor(provider: SocialPlatform, operation: string, message: string) {
    super({
      provider,
      operation,
      code: 'OAUTH_CLIENT_MISCONFIGURED',
      message,
      isRetryable: false,
      requiresReauth: false,
    });
  }
}

export class OAuthMockForbiddenInProductionError extends OAuthPlatformError {
  constructor(
    provider: SocialPlatform,
    operation: string = 'factory',
    message: string = `Mock OAuth client is strictly forbidden in production mode for provider ${provider}.`
  ) {
    super({
      provider,
      operation,
      code: 'OAUTH_MOCK_FORBIDDEN_IN_PROD',
      message,
      isRetryable: false,
      requiresReauth: false,
    });
  }
}

export class OAuthProviderTimeoutError extends OAuthPlatformError {
  constructor(provider: SocialPlatform, operation: string, timeoutMs: number) {
    super({
      provider,
      operation,
      code: 'OAUTH_PROVIDER_TIMEOUT',
      message: `${provider} OAuth request (${operation}) timed out after ${timeoutMs}ms.`,
      isRetryable: true,
      requiresReauth: false,
    });
  }
}

export class OAuthProviderUnavailableError extends OAuthPlatformError {
  constructor(
    provider: SocialPlatform,
    operation: string,
    message: string,
    statusCode?: number,
    code: 'OAUTH_PROVIDER_NETWORK_ERROR' | 'OAUTH_PROVIDER_UNAVAILABLE' = statusCode
      ? 'OAUTH_PROVIDER_UNAVAILABLE'
      : 'OAUTH_PROVIDER_NETWORK_ERROR'
  ) {
    super({
      provider,
      operation,
      code,
      message,
      statusCode,
      isRetryable: true,
      requiresReauth: false,
    });
  }
}

export class OAuthProviderRateLimitError extends OAuthPlatformError {
  public readonly retryAfterSeconds?: number | undefined;

  constructor(
    provider: SocialPlatform,
    operation: string,
    message: string,
    retryAfterSeconds?: number
  ) {
    super({
      provider,
      operation,
      code: 'OAUTH_PROVIDER_RATE_LIMITED',
      message,
      statusCode: 429,
      isRetryable: true,
      requiresReauth: false,
    });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class OAuthTokenGrantInvalidError extends OAuthPlatformError {
  constructor(
    provider: SocialPlatform,
    operation: string,
    message: string,
    statusCode: number = 400
  ) {
    super({
      provider,
      operation,
      code: 'OAUTH_INVALID_GRANT',
      message,
      statusCode,
      isRetryable: false,
      requiresReauth: true,
    });
  }
}

export class OAuthProviderAuthError extends OAuthPlatformError {
  constructor(
    provider: SocialPlatform,
    operation: string,
    message: string,
    statusCode?: number
  ) {
    super({
      provider,
      operation,
      code: 'OAUTH_PROVIDER_REJECTED',
      message,
      statusCode,
      isRetryable: false,
      requiresReauth: false,
    });
  }
}

export class OAuthResponseValidationError extends OAuthPlatformError {
  constructor(provider: SocialPlatform, operation: string, message: string, statusCode?: number) {
    super({
      provider,
      operation,
      code: 'OAUTH_RESPONSE_INVALID',
      message,
      statusCode,
      isRetryable: false,
      requiresReauth: false,
    });
  }
}

export class YouTubeChannelNotFoundError extends OAuthPlatformError {
  constructor(
    message: string = 'The authorized Google account does not have an active YouTube channel.'
  ) {
    super({
      provider: 'YOUTUBE',
      operation: 'resolveIdentity',
      code: 'YOUTUBE_CHANNEL_NOT_FOUND',
      message,
      statusCode: 422,
      isRetryable: false,
      requiresReauth: false,
    });
  }
}

export class OAuthIdentityValidationError extends OAuthPlatformError {
  constructor(provider: SocialPlatform, message: string) {
    super({
      provider,
      operation: 'resolveIdentity',
      code: 'OAUTH_IDENTITY_INVALID',
      message,
      isRetryable: false,
      requiresReauth: false,
    });
  }
}

export class OAuthRevocationInProgressError extends OAuthPlatformError {
  public readonly socialAccountId: string;

  constructor(provider: SocialPlatform, socialAccountId: string) {
    super({
      provider,
      operation: 'callbackReconnect',
      code: 'OAUTH_REVOCATION_IN_PROGRESS',
      message:
        'Account revocation is currently in progress. Please wait a few seconds for revocation to complete before reconnecting.',
      statusCode: 409,
      isRetryable: true,
      requiresReauth: false,
    });
    this.socialAccountId = socialAccountId;
  }
}

export class OAuthCredentialLeaseConflictError extends OAuthPlatformError {
  constructor(provider: SocialPlatform, operation: string, message: string) {
    super({
      provider,
      operation,
      code: 'OAUTH_CREDENTIAL_LEASE_CONFLICT',
      message,
      statusCode: 409,
      isRetryable: true,
      requiresReauth: false,
    });
  }
}

export class OAuthRefreshDesyncQuarantineError extends OAuthPlatformError {
  constructor(provider: SocialPlatform, message: string) {
    super({
      provider,
      operation: 'refreshAccessToken',
      code: 'OAUTH_REFRESH_DESYNC_QUARANTINED',
      message,
      statusCode: 409,
      isRetryable: false,
      requiresReauth: true,
    });
  }
}
