/**
 * INFLOURA — Social Credential Resolver & Origin-Pinned Authorized Session Boundary
 *
 * Security Invariants:
 * 1. Plaintext bearer tokens are never returned from this module.
 * 2. Decryption uses Aes256GcmVault.decrypt(...) with Canonical AAD (credentialId, provider, workspaceId, keyVersion).
 * 3. Token lifetime is strictly scoped to withAuthorizedSession():
 *    - Accepts only runtime string | URL inputs; normalizes once via WHATWG URL and passes parsedUrl.href.
 *    - Enforces HTTPS + default port (parsed.port === '') + no userinfo + exact origin allowlist.
 *    - Enforces HTTP method allowlist (GET, POST, PUT, PATCH, DELETE).
 *    - Validates header names against RFC 9110, rejects CRLF/NUL injection, and prohibits caller
 *      authorization, proxy-authorization, cookie, cookie2, and host headers (never silently overwritten).
 *    - Forces credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', plus runtime 3xx block.
 *    - Enforces bounded per-request timeoutMs, tracks inFlightCount, aborts lingering fetches on exit,
 *      sanitizes transport failures without raw .cause, and fills tokenBuffer with 0 in finally.
 *
 * Runtime Memory Caveat (V8 / Node.js):
 * While `tokenBuffer.fill(0)` deterministically erases the native backing slab on session exit,
 * short-lived UTF-8 strings materialized for `Authorization: Bearer ...` inside JS / fetch headers
 * remain immutable in the V8 heap until garbage collected.
 */

import type {
  ICredentialVaultRepository,
  ISocialAccountRepository,
} from '@infloura/database';
import type { SocialPlatform } from '@infloura/schemas';
import { INTERNAL_TEST_SEAM_TOKEN } from '../../web-research/deep-research/safe-fetcher.js';
import { Aes256GcmVault, buildCanonicalAad } from '../crypto/aes-gcm-vault.js';
import { sanitizeOAuthErrorText } from '../oauth/errors.js';

export const DEFAULT_ALLOWED_ORIGINS_BY_PLATFORM: Record<SocialPlatform, readonly string[]> =
  Object.freeze({
    YOUTUBE: Object.freeze([
      'https://www.googleapis.com',
      'https://upload.googleapis.com',
      'https://youtube.googleapis.com',
      'https://oauth2.googleapis.com',
    ]),
    LINKEDIN: Object.freeze(['https://api.linkedin.com']),
  });

export const ALLOWED_AUTHORIZED_FETCH_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
] as const;

const ALLOWED_METHODS_SET: ReadonlySet<string> = new Set(ALLOWED_AUTHORIZED_FETCH_METHODS);

const RFC_9110_TOKEN_REGEX = /^[a-zA-Z0-9!#$%&'*+\-.^_`|~]+$/;
const CONTROL_CHAR_REGEX = /[\r\n\0]/;

const PROHIBITED_CALLER_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'cookie2',
  'host',
]);

const DEFAULT_AUTHORIZED_FETCH_TIMEOUT_MS = 30_000;
const MIN_AUTHORIZED_FETCH_TIMEOUT_MS = 1_000;
const MAX_AUTHORIZED_FETCH_TIMEOUT_MS = 120_000;

export class SocialCredentialError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number = 500) {
    super(sanitizeOAuthErrorText(message));
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class SocialCredentialConfigurationError extends SocialCredentialError {
  constructor(message: string) {
    super('SOCIAL_CREDENTIAL_CONFIGURATION_ERROR', message, 500);
  }
}

export class SocialAccountNotFoundError extends SocialCredentialError {
  constructor(socialAccountId: string, workspaceId: string) {
    super(
      'SOCIAL_ACCOUNT_NOT_FOUND',
      `Social account "${socialAccountId}" not found in workspace "${workspaceId}".`,
      404
    );
  }
}

export class SocialAccountWorkspaceMismatchError extends SocialCredentialError {
  constructor(expectedWorkspaceId: string, actualWorkspaceId: string) {
    super(
      'SOCIAL_ACCOUNT_WORKSPACE_MISMATCH',
      `Workspace isolation violation: expected "${expectedWorkspaceId}", found "${actualWorkspaceId}".`,
      403
    );
  }
}

export class SocialAccountInactiveError extends SocialCredentialError {
  constructor(socialAccountId: string, status: string) {
    super(
      'SOCIAL_ACCOUNT_INACTIVE',
      `Social account "${socialAccountId}" is not ACTIVE (status=${status}).`,
      403
    );
  }
}

export class SocialAccountProviderMismatchError extends SocialCredentialError {
  constructor(expectedProvider: SocialPlatform, actualProvider: SocialPlatform) {
    super(
      'SOCIAL_ACCOUNT_PROVIDER_MISMATCH',
      `Social account provider mismatch: expected "${expectedProvider}", found "${actualProvider}".`,
      400
    );
  }
}

export class SocialCredentialNotFoundError extends SocialCredentialError {
  constructor(socialAccountId: string) {
    super(
      'SOCIAL_CREDENTIAL_NOT_FOUND',
      `No credential vault record exists for social account "${socialAccountId}".`,
      404
    );
  }
}

export class SocialCredentialInactiveError extends SocialCredentialError {
  constructor(credentialId: string, status: string) {
    super(
      'SOCIAL_CREDENTIAL_INACTIVE',
      `Credential "${credentialId}" cannot be used for authorized sessions (status=${status}).`,
      401
    );
  }
}

export class SocialCredentialExpiredError extends SocialCredentialError {
  constructor(credentialId: string, expiredAt: string) {
    super(
      'SOCIAL_CREDENTIAL_EXPIRED',
      `Credential "${credentialId}" expired or within safety clock skew window (${expiredAt}).`,
      401
    );
  }
}

export class SocialCredentialDecryptionError extends SocialCredentialError {
  constructor(message: string) {
    super('SOCIAL_CREDENTIAL_DECRYPTION_ERROR', message, 500);
  }
}

export class CrossOriginCredentialLeakError extends SocialCredentialError {
  constructor(provider: SocialPlatform, attemptedOrigin: string) {
    super(
      'CROSS_ORIGIN_CREDENTIAL_LEAK_BLOCKED',
      `Blocked cross-origin bearer token injection for ${provider} target "${attemptedOrigin}".`,
      403
    );
  }
}

export class DisallowedHttpMethodError extends SocialCredentialError {
  constructor(method: string) {
    super(
      'DISALLOWED_HTTP_METHOD',
      `HTTP method "${method}" is not permitted by authorizedFetch.`,
      400
    );
  }
}

export class DisallowedAuthorizationOverrideError extends SocialCredentialError {
  constructor() {
    super(
      'DISALLOWED_AUTHORIZATION_OVERRIDE',
      'Caller-supplied Authorization header is strictly forbidden on authorizedFetch.',
      403
    );
  }
}

export class DisallowedHeaderError extends SocialCredentialError {
  constructor(message: string) {
    super('DISALLOWED_HEADER', message, 400);
  }
}

export class OAuthRedirectProhibitedError extends SocialCredentialError {
  constructor(provider: SocialPlatform, status: number) {
    super(
      'OAUTH_REDIRECT_PROHIBITED',
      `Upstream ${provider} response attempted HTTP ${status} redirect, which is strictly forbidden.`,
      403
    );
  }
}

export class SocialCredentialTimeoutError extends SocialCredentialError {
  constructor(provider: SocialPlatform, timeoutMs: number) {
    super(
      'AUTHORIZED_FETCH_TIMEOUT',
      `Authorized ${provider} request timed out after ${timeoutMs}ms.`,
      504
    );
  }
}

export class AuthorizedSessionClosedError extends SocialCredentialError {
  constructor(
    message: string = 'Authorized social session has been disposed and can no longer execute requests.'
  ) {
    super('AUTHORIZED_SESSION_CLOSED', message, 409);
  }
}

export class SocialCredentialInFlightLeakError extends SocialCredentialError {
  constructor(inFlightCount: number) {
    super(
      'SOCIAL_CREDENTIAL_IN_FLIGHT_LEAK',
      `withAuthorizedSession exited with ${inFlightCount} unawaited authorizedFetch call(s); lingering requests were aborted.`,
      409
    );
  }
}

export interface ResolveSocialSessionRequest {
  socialAccountId: string;
  workspaceId: string;
  expectedProvider?: SocialPlatform | undefined;
  minimumValiditySeconds?: number | undefined;
  abortSignal?: AbortSignal | undefined;
}

export interface AuthorizedSocialSession {
  readonly socialAccountId: string;
  readonly workspaceId: string;
  readonly provider: SocialPlatform;
  readonly providerAccountId: string;
  readonly displayName: string;
  readonly credentialId: string;
  readonly tokenExpiresAt: string;
  readonly allowedOrigins: readonly string[];
  authorizedFetch(input: string | URL, init?: RequestInit): Promise<Response>;
}

export interface ISocialCredentialResolver {
  withAuthorizedSession<T>(
    request: ResolveSocialSessionRequest,
    fn: (session: AuthorizedSocialSession) => Promise<T>
  ): Promise<T>;
}

export interface SocialCredentialSessionDisposalTelemetry {
  readonly bufferLength: number;
  readonly bufferZeroed: boolean;
  readonly leakedInFlight: number;
}

export interface SocialCredentialResolverTestSeams {
  readonly testSeamToken: symbol;
  readonly overrideAllowedOrigins?: Partial<Record<SocialPlatform, readonly string[]>> | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly onSessionDisposed?:
    | ((telemetry: SocialCredentialSessionDisposalTelemetry) => void)
    | undefined;
}

export interface SocialCredentialResolverOptions {
  socialAccountRepo: ISocialAccountRepository;
  credentialVaultRepo: ICredentialVaultRepository;
  vault: Aes256GcmVault;
  nodeEnv?: string | undefined;
  clockSkewSeconds?: number | undefined;
  timeoutMs?: number | undefined;
  /** Rejected outside non-production INTERNAL_TEST_SEAM_TOKEN testSeams. */
  allowedOriginsByPlatform?: Partial<Record<SocialPlatform, readonly string[]>> | undefined;
  /** Rejected outside non-production INTERNAL_TEST_SEAM_TOKEN testSeams. */
  fetchImpl?: typeof fetch | undefined;
  testSeams?: SocialCredentialResolverTestSeams | undefined;
}

function normalizeAllowedOrigins(
  origins: readonly string[],
  provider: SocialPlatform,
  isTestSeamOverride: boolean
): readonly string[] {
  if (!Array.isArray(origins) || origins.length === 0) {
    throw new SocialCredentialConfigurationError(
      `Allowed origins list for ${provider} cannot be empty.`
    );
  }

  return Object.freeze(
    origins.map((raw) => {
      if (typeof raw !== 'string' || raw.trim().length === 0 || raw !== raw.trim()) {
        throw new SocialCredentialConfigurationError(
          `Invalid allowed origin entry configured for ${provider}.`
        );
      }

      let parsed: URL;
      try {
        parsed = new URL(raw);
      } catch {
        throw new SocialCredentialConfigurationError(
          `Invalid allowed origin URL configured for ${provider}.`
        );
      }

      if (parsed.username || parsed.password) {
        throw new SocialCredentialConfigurationError(
          `Allowed origin for ${provider} must not embed URL credentials.`
        );
      }

      if (parsed.origin !== raw) {
        throw new SocialCredentialConfigurationError(
          `Allowed origin "${raw}" for ${provider} must be canonical origin only (no path, query, fragment, or trailing slash).`
        );
      }

      if (isTestSeamOverride) {
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new SocialCredentialConfigurationError(
            `Test allowed origin for ${provider} must use http or https protocol.`
          );
        }
      } else {
        if (parsed.protocol !== 'https:') {
          throw new SocialCredentialConfigurationError(
            `Allowed origin for ${provider} must use https protocol (received ${parsed.protocol}).`
          );
        }
        if (parsed.port !== '') {
          throw new SocialCredentialConfigurationError(
            `Allowed origin for ${provider} must not specify a non-default port.`
          );
        }
      }

      return parsed.origin;
    })
  );
}

function validateAndNormalizeMethod(rawMethod: RequestInit['method']): string {
  const method = rawMethod === undefined ? 'GET' : rawMethod;
  if (typeof method !== 'string' || method.length === 0 || /[\r\n\0\s]/.test(method)) {
    throw new DisallowedHttpMethodError(String(rawMethod));
  }
  const normalized = method.toUpperCase();
  if (!ALLOWED_METHODS_SET.has(normalized)) {
    throw new DisallowedHttpMethodError(normalized);
  }
  return normalized;
}

function validateAndBuildAuthorizedHeaders(
  callerHeaders: RequestInit['headers'],
  accessTokenUtf8: string
): Headers {
  const result = new Headers();

  if (callerHeaders !== undefined) {
    let entries: Array<[unknown, unknown]>;

    if (callerHeaders instanceof Headers) {
      entries = Array.from(callerHeaders.entries());
    } else if (Array.isArray(callerHeaders)) {
      entries = callerHeaders.map((pair): [unknown, unknown] => {
        if (!Array.isArray(pair) || pair.length !== 2) {
          throw new DisallowedHeaderError('Invalid header tuple supplied to authorizedFetch.');
        }
        return [pair[0], pair[1]];
      });
    } else if (typeof callerHeaders === 'object' && callerHeaders !== null) {
      entries = Object.entries(callerHeaders);
    } else {
      throw new DisallowedHeaderError('Unsupported headers container supplied to authorizedFetch.');
    }

    for (const [rawName, rawValue] of entries) {
      if (typeof rawName !== 'string' || rawName.length === 0) {
        throw new DisallowedHeaderError('Header name must be a non-empty string.');
      }
      if (CONTROL_CHAR_REGEX.test(rawName) || !RFC_9110_TOKEN_REGEX.test(rawName)) {
        throw new DisallowedHeaderError(
          `Header name "${sanitizeOAuthErrorText(rawName)}" violates RFC 9110 token syntax.`
        );
      }
      if (typeof rawValue !== 'string') {
        throw new DisallowedHeaderError(`Header "${rawName}" value must be a string.`);
      }
      if (CONTROL_CHAR_REGEX.test(rawValue)) {
        throw new DisallowedHeaderError(
          `Header "${rawName}" contains prohibited control characters (CR/LF/NUL).`
        );
      }

      const lower = rawName.toLowerCase();
      if (lower === 'authorization') {
        throw new DisallowedAuthorizationOverrideError();
      }
      if (PROHIBITED_CALLER_HEADERS.has(lower)) {
        throw new DisallowedHeaderError(
          `Caller-supplied header "${lower}" is strictly prohibited on authorizedFetch.`
        );
      }

      result.append(rawName, rawValue);
    }
  }

  result.set('Authorization', `Bearer ${accessTokenUtf8}`);
  return result;
}

function linkRequestAbortSignals(
  sessionSignal: AbortSignal,
  timeoutSignal: AbortSignal,
  callerSignal?: AbortSignal | null
): { signal: AbortSignal; cleanup: () => void } {
  const combined = new AbortController();

  const onSessionAbort = () => combined.abort(sessionSignal.reason);
  const onTimeoutAbort = () => combined.abort(timeoutSignal.reason);
  const onCallerAbort = () => combined.abort(callerSignal?.reason);

  if (sessionSignal.aborted) {
    combined.abort(sessionSignal.reason);
    return { signal: combined.signal, cleanup: () => {} };
  }
  if (timeoutSignal.aborted) {
    combined.abort(timeoutSignal.reason);
    return { signal: combined.signal, cleanup: () => {} };
  }
  if (callerSignal?.aborted) {
    combined.abort(callerSignal.reason);
    return { signal: combined.signal, cleanup: () => {} };
  }

  sessionSignal.addEventListener('abort', onSessionAbort, { once: true });
  timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

  return {
    signal: combined.signal,
    cleanup: () => {
      sessionSignal.removeEventListener('abort', onSessionAbort);
      timeoutSignal.removeEventListener('abort', onTimeoutAbort);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

/**
 * Resolves workspace-scoped social credentials from SQLite vault and provides bounded,
 * origin-pinned authorized HTTP sessions for future publishing/telemetry adapters.
 */
export class SocialCredentialResolver implements ISocialCredentialResolver {
  private readonly socialAccountRepo: ISocialAccountRepository;
  private readonly credentialVaultRepo: ICredentialVaultRepository;
  private readonly vault: Aes256GcmVault;
  private readonly clockSkewSeconds: number;
  private readonly timeoutMs: number;
  private readonly usingTestSeamOrigins: boolean;
  private readonly allowedOriginsByPlatform: Record<SocialPlatform, readonly string[]>;
  private readonly fetchImpl: typeof fetch;
  private readonly onSessionDisposed?:
    | ((telemetry: SocialCredentialSessionDisposalTelemetry) => void)
    | undefined;

  constructor(options: SocialCredentialResolverOptions) {
    // Production lock checks both injected options.nodeEnv and live process.env.NODE_ENV.
    const isProduction =
      options.nodeEnv === 'production' || process.env.NODE_ENV === 'production';

    const hasTestSeamToken =
      options.testSeams !== undefined &&
      options.testSeams.testSeamToken === INTERNAL_TEST_SEAM_TOKEN;

    if (options.testSeams !== undefined) {
      if (isProduction) {
        throw new SocialCredentialConfigurationError(
          'SocialCredentialResolver testSeams are strictly forbidden in production mode.'
        );
      }
      if (!hasTestSeamToken) {
        throw new SocialCredentialConfigurationError(
          'SocialCredentialResolver testSeams require valid INTERNAL_TEST_SEAM_TOKEN.'
        );
      }
    }

    if (options.allowedOriginsByPlatform !== undefined) {
      throw new SocialCredentialConfigurationError(
        isProduction
          ? 'SocialCredentialResolver allowedOriginsByPlatform overrides are strictly forbidden in production mode.'
          : 'Origin overrides must be supplied via non-production testSeams with INTERNAL_TEST_SEAM_TOKEN.'
      );
    }

    if (options.fetchImpl !== undefined) {
      throw new SocialCredentialConfigurationError(
        isProduction
          ? 'SocialCredentialResolver custom fetchImpl overrides are strictly forbidden in production mode.'
          : 'Custom fetchImpl overrides must be supplied via non-production testSeams with INTERNAL_TEST_SEAM_TOKEN.'
      );
    }

    const clockSkewSeconds = options.clockSkewSeconds ?? 60;
    if (!Number.isFinite(clockSkewSeconds) || clockSkewSeconds < 0) {
      throw new SocialCredentialConfigurationError(
        'clockSkewSeconds must be a finite non-negative number.'
      );
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_AUTHORIZED_FETCH_TIMEOUT_MS;
    if (
      !Number.isFinite(timeoutMs) ||
      timeoutMs < MIN_AUTHORIZED_FETCH_TIMEOUT_MS ||
      timeoutMs > MAX_AUTHORIZED_FETCH_TIMEOUT_MS
    ) {
      throw new SocialCredentialConfigurationError(
        `timeoutMs must be finite between ${MIN_AUTHORIZED_FETCH_TIMEOUT_MS} and ${MAX_AUTHORIZED_FETCH_TIMEOUT_MS}.`
      );
    }

    const overrideOrigins = hasTestSeamToken
      ? options.testSeams?.overrideAllowedOrigins
      : undefined;
    this.usingTestSeamOrigins = !isProduction && hasTestSeamToken && overrideOrigins !== undefined;

    const rawYoutubeOrigins =
      overrideOrigins?.YOUTUBE ?? DEFAULT_ALLOWED_ORIGINS_BY_PLATFORM.YOUTUBE;
    const rawLinkedInOrigins =
      overrideOrigins?.LINKEDIN ?? DEFAULT_ALLOWED_ORIGINS_BY_PLATFORM.LINKEDIN;

    this.socialAccountRepo = options.socialAccountRepo;
    this.credentialVaultRepo = options.credentialVaultRepo;
    this.vault = options.vault;
    this.clockSkewSeconds = clockSkewSeconds;
    this.timeoutMs = timeoutMs;
    this.allowedOriginsByPlatform = {
      YOUTUBE: normalizeAllowedOrigins(rawYoutubeOrigins, 'YOUTUBE', this.usingTestSeamOrigins),
      LINKEDIN: normalizeAllowedOrigins(
        rawLinkedInOrigins,
        'LINKEDIN',
        this.usingTestSeamOrigins
      ),
    };
    this.fetchImpl =
      (hasTestSeamToken ? options.testSeams?.fetchImpl : undefined) ??
      globalThis.fetch.bind(globalThis);
    this.onSessionDisposed = hasTestSeamToken ? options.testSeams?.onSessionDisposed : undefined;
  }

  public async withAuthorizedSession<T>(
    request: ResolveSocialSessionRequest,
    fn: (session: AuthorizedSocialSession) => Promise<T>
  ): Promise<T> {
    if (request.abortSignal?.aborted) {
      throw new AuthorizedSessionClosedError('Authorized session request aborted before start.');
    }

    const account = await this.socialAccountRepo.getById(
      request.socialAccountId,
      request.workspaceId
    );
    if (!account) {
      throw new SocialAccountNotFoundError(request.socialAccountId, request.workspaceId);
    }
    if (account.workspaceId !== request.workspaceId) {
      throw new SocialAccountWorkspaceMismatchError(request.workspaceId, account.workspaceId);
    }
    if (request.expectedProvider && account.provider !== request.expectedProvider) {
      throw new SocialAccountProviderMismatchError(request.expectedProvider, account.provider);
    }
    if (account.status !== 'ACTIVE') {
      throw new SocialAccountInactiveError(account.id, account.status);
    }

    const credential = await this.credentialVaultRepo.getBySocialAccountId(
      account.id,
      request.workspaceId
    );
    if (!credential) {
      throw new SocialCredentialNotFoundError(account.id);
    }
    if (credential.workspaceId !== request.workspaceId) {
      throw new SocialAccountWorkspaceMismatchError(request.workspaceId, credential.workspaceId);
    }
    if (credential.status === 'EXPIRED') {
      throw new SocialCredentialExpiredError(credential.id, credential.tokenExpiresAt);
    }
    if (credential.status !== 'ACTIVE') {
      throw new SocialCredentialInactiveError(credential.id, credential.status);
    }

    const skewSeconds = request.minimumValiditySeconds ?? this.clockSkewSeconds;
    if (!Number.isFinite(skewSeconds) || skewSeconds < 0) {
      throw new SocialCredentialConfigurationError(
        'minimumValiditySeconds must be a finite non-negative number.'
      );
    }

    const expiresAtMs = Date.parse(credential.tokenExpiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now() + skewSeconds * 1000) {
      throw new SocialCredentialExpiredError(credential.id, credential.tokenExpiresAt);
    }

    const aad = buildCanonicalAad({
      id: credential.id,
      provider: account.provider,
      workspaceId: credential.workspaceId,
      keyVersion: credential.keyVersion,
    });

    const tokenBuffer = this.vault.decrypt(
      {
        ciphertext: credential.encryptedAccessToken,
        iv: credential.accessTokenIv,
        tag: credential.accessTokenTag,
        keyVersion: credential.keyVersion,
      },
      aad
    );

    if (tokenBuffer.length === 0 || tokenBuffer.toString('utf8').trim().length === 0) {
      tokenBuffer.fill(0);
      throw new SocialCredentialDecryptionError(
        'Decrypted access token payload is unexpectedly empty.'
      );
    }

    const allowedOrigins = this.allowedOriginsByPlatform[account.provider];
    const sessionAbortController = new AbortController();
    let disposed = false;
    let inFlightCount = 0;

    const onRequestAbort = () => {
      sessionAbortController.abort(
        new AuthorizedSessionClosedError('Caller aborted authorized session.')
      );
    };
    if (request.abortSignal) {
      request.abortSignal.addEventListener('abort', onRequestAbort, { once: true });
    }

    const authorizedFetch = async (
      input: string | URL,
      init?: RequestInit
    ): Promise<Response> => {
      if (disposed || sessionAbortController.signal.aborted || tokenBuffer.length === 0) {
        throw new AuthorizedSessionClosedError();
      }

      if (typeof input !== 'string' && !(input instanceof URL)) {
        throw new SocialCredentialError(
          'INVALID_TARGET_URL',
          'authorizedFetch accepts only string or URL targets.',
          400
        );
      }

      let parsedUrl: URL;
      try {
        const rawHref = typeof input === 'string' ? input : input.href;
        parsedUrl = new URL(rawHref);
      } catch {
        throw new SocialCredentialError(
          'INVALID_TARGET_URL',
          'authorizedFetch received a malformed target URL.',
          400
        );
      }

      if (parsedUrl.username || parsedUrl.password) {
        throw new CrossOriginCredentialLeakError(account.provider, parsedUrl.origin);
      }

      if (!this.usingTestSeamOrigins) {
        if (parsedUrl.protocol !== 'https:' || parsedUrl.port !== '') {
          throw new CrossOriginCredentialLeakError(account.provider, parsedUrl.origin);
        }
      }

      if (!allowedOrigins.includes(parsedUrl.origin)) {
        throw new CrossOriginCredentialLeakError(account.provider, parsedUrl.origin);
      }

      const normalizedMethod = validateAndNormalizeMethod(init?.method);
      const tokenUtf8 = tokenBuffer.toString('utf8');
      const headers = validateAndBuildAuthorizedHeaders(init?.headers, tokenUtf8);

      const timeoutController = new AbortController();
      let timeoutTriggered = false;
      const { signal, cleanup } = linkRequestAbortSignals(
        sessionAbortController.signal,
        timeoutController.signal,
        init?.signal
      );

      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      let onSessionExitAbort: (() => void) | undefined;
      const cancelPromise = new Promise<never>((_resolve, reject) => {
        timeoutTimer = setTimeout(() => {
          timeoutTriggered = true;
          const err = new SocialCredentialTimeoutError(account.provider, this.timeoutMs);
          timeoutController.abort(err);
          reject(err);
        }, this.timeoutMs);

        onSessionExitAbort = () => reject(new AuthorizedSessionClosedError());
        sessionAbortController.signal.addEventListener('abort', onSessionExitAbort, {
          once: true,
        });
      });
      // Prevent unhandled rejection if fetch settles before cancelPromise or timeout fires after settle.
      cancelPromise.catch(() => {});

      if (disposed || sessionAbortController.signal.aborted) {
        clearTimeout(timeoutTimer);
        if (onSessionExitAbort) {
          sessionAbortController.signal.removeEventListener('abort', onSessionExitAbort);
        }
        cleanup();
        headers.delete('authorization');
        throw new AuthorizedSessionClosedError();
      }

      const safeInit: RequestInit = {
        method: normalizedMethod,
        headers,
        ...(init?.body !== undefined ? { body: init.body } : {}),
        ...(init?.integrity !== undefined ? { integrity: init.integrity } : {}),
        ...(init?.keepalive !== undefined ? { keepalive: init.keepalive } : {}),
        ...(init?.mode !== undefined ? { mode: init.mode } : {}),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal,
      };

      inFlightCount += 1;
      try {
        const fetchPromise = Promise.resolve().then(() =>
          this.fetchImpl(parsedUrl.href, safeInit)
        );
        fetchPromise.catch(() => {});

        const response = await Promise.race([fetchPromise, cancelPromise]);

        if (disposed || sessionAbortController.signal.aborted) {
          throw new AuthorizedSessionClosedError();
        }

        if (response.status >= 300 && response.status < 400) {
          throw new OAuthRedirectProhibitedError(account.provider, response.status);
        }

        return response;
      } catch (err: unknown) {
        if (err instanceof OAuthRedirectProhibitedError) {
          throw err;
        }
        if (disposed || sessionAbortController.signal.aborted) {
          throw new AuthorizedSessionClosedError();
        }
        if (timeoutTriggered || err instanceof SocialCredentialTimeoutError) {
          throw new SocialCredentialTimeoutError(account.provider, this.timeoutMs);
        }
        if (init?.signal?.aborted) {
          throw new SocialCredentialError(
            'AUTHORIZED_FETCH_ABORTED',
            'Authorized request was aborted by caller signal.',
            499
          );
        }

        const msg = err instanceof Error ? err.message : 'Unknown HTTP transport failure';
        const safeMsg = sanitizeOAuthErrorText(msg, [tokenUtf8]);
        // Omit raw transport cause to prevent unredacted request headers or tokens leaking upward.
        throw new SocialCredentialError(
          'AUTHORIZED_FETCH_FAILED',
          `Authorized ${account.provider} request failed: ${safeMsg || 'transport error'}`,
          502
        );
      } finally {
        clearTimeout(timeoutTimer);
        if (onSessionExitAbort) {
          sessionAbortController.signal.removeEventListener('abort', onSessionExitAbort);
        }
        headers.delete('authorization');
        inFlightCount -= 1;
        cleanup();
      }
    };

    const session: AuthorizedSocialSession = {
      socialAccountId: account.id,
      workspaceId: account.workspaceId,
      provider: account.provider,
      providerAccountId: account.providerAccountId,
      displayName: account.displayName,
      credentialId: credential.id,
      tokenExpiresAt: credential.tokenExpiresAt,
      allowedOrigins,
      authorizedFetch,
    };

    let result!: T;
    let callbackError: unknown;
    let hasCallbackError = false;

    try {
      result = await fn(session);
    } catch (err) {
      callbackError = err;
      hasCallbackError = true;
    } finally {
      disposed = true;
      const leakedInFlight = inFlightCount;
      if (leakedInFlight > 0) {
        sessionAbortController.abort(new SocialCredentialInFlightLeakError(leakedInFlight));
      } else {
        sessionAbortController.abort(new AuthorizedSessionClosedError());
      }

      if (request.abortSignal) {
        request.abortSignal.removeEventListener('abort', onRequestAbort);
      }

      tokenBuffer.fill(0);

      const bufferZeroed = tokenBuffer.every((byte) => byte === 0);
      this.onSessionDisposed?.({
        bufferLength: tokenBuffer.length,
        bufferZeroed,
        leakedInFlight,
      });

      if (!hasCallbackError && leakedInFlight > 0) {
        // Defer throw until buffer erasure and abort cleanup finish above.
        callbackError = new SocialCredentialInFlightLeakError(leakedInFlight);
        hasCallbackError = true;
      }
    }

    if (hasCallbackError) {
      throw callbackError;
    }
    return result;
  }
}
