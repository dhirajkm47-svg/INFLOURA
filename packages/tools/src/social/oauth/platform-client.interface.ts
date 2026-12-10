/**
 * INFLOURA — OAuth Platform Client Contract & Shared HTTP Helpers
 * Single-attempt bounded provider HTTP helpers shared by YouTube and LinkedIn clients.
 */

import type { SocialPlatform } from '@infloura/schemas';
import { z } from 'zod';
import {
  OAuthClientValidationError,
  OAuthProviderAuthError,
  OAuthProviderRateLimitError,
  OAuthProviderTimeoutError,
  OAuthProviderUnavailableError,
  OAuthResponseValidationError,
  OAuthTokenGrantInvalidError,
  sanitizeOAuthErrorText,
} from './errors.js';

export interface BuildAuthorizationUrlInput {
  redirectUri: string;
  state: string;
  codeChallenge?: string | undefined;
  codeChallengeMethod?: 'S256' | undefined;
}

export interface ExchangeAuthorizationCodeInput {
  code: string;
  redirectUri: string;
  codeVerifier?: string | undefined;
}

export interface OAuthTokenResult {
  accessToken: string;
  refreshToken?: string | undefined;
  tokenExpiresAt: string;
  scope?: string | undefined;
  tokenType?: string | undefined;
}

export interface SocialAccountIdentity {
  providerAccountId: string;
  displayName: string;
  channelCount?: number | undefined;
}

export type OAuthRevocationStatus =
  | 'REVOKED_AT_PROVIDER'
  | 'ALREADY_INVALID_OR_REVOKED'
  | 'PROVIDER_REVOCATION_UNSUPPORTED';

export interface OAuthRevocationResult {
  supportedAtProvider: boolean;
  providerRevoked: boolean;
  status: OAuthRevocationStatus;
  tokenRemainsActiveUntilExpiry: boolean;
  detail: string;
}

export interface IOAuthPlatformClient {
  readonly provider: SocialPlatform;
  readonly isMock: boolean;

  buildAuthorizationUrl(input: BuildAuthorizationUrlInput): string;

  exchangeAuthorizationCode(
    input: ExchangeAuthorizationCodeInput,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult>;

  resolveIdentity(
    accessToken: string,
    abortSignal?: AbortSignal
  ): Promise<SocialAccountIdentity>;

  refreshAccessToken(
    refreshToken: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult>;

  revokeToken(
    token: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthRevocationResult>;
}

/**
 * Strict finite positive numeric schema rejecting booleans, strings, null, NaN, <=0, and Infinity.
 */
export const StrictPositiveFiniteNumberSchema = z.number().finite().positive();

export const ProviderTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: StrictPositiveFiniteNumberSchema.optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: StrictPositiveFiniteNumberSchema.optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
});

/**
 * Pre-dispatch non-empty trimmed string assertion preventing empty/whitespace payloads
 * from hitting remote endpoints (such as empty Google revoke tokens triggering invalid_token).
 */
export function assertNonEmptyTrimmed(
  value: string | undefined | null,
  fieldName: string,
  provider: SocialPlatform,
  operation: string
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new OAuthClientValidationError(
      provider,
      operation,
      `${provider} ${operation} requires a non-empty "${fieldName}".`
    );
  }
  return value.trim();
}

/**
 * Validates that redirectUri is non-empty and parses as an absolute http(s) URL.
 */
export function assertValidRedirectUri(
  redirectUri: string | undefined | null,
  provider: SocialPlatform,
  operation: string
): string {
  const trimmed = assertNonEmptyTrimmed(redirectUri, 'redirectUri', provider, operation);
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OAuthClientValidationError(
      provider,
      operation,
      `${provider} ${operation} received an invalid redirectUri URL.`
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OAuthClientValidationError(
      provider,
      operation,
      `${provider} ${operation} redirectUri must use http or https protocol.`
    );
  }
  return trimmed;
}

export interface RawHttpResponse {
  status: number;
  ok: boolean;
  statusText: string;
  text: string;
  headers: Headers;
}

/**
 * Single-attempt bounded HTTP execution helper.
 * Never attaches raw transport error causes or outgoing secrets to thrown errors.
 */
export async function executeOAuthHttpRequest(params: {
  provider: SocialPlatform;
  operation: string;
  url: string;
  init: RequestInit;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  abortSignal?: AbortSignal | undefined;
  knownSecrets?: ReadonlyArray<string | undefined | null> | undefined;
}): Promise<RawHttpResponse> {
  const { provider, operation, url, init, timeoutMs, fetchImpl, abortSignal, knownSecrets } = params;

  if (abortSignal?.aborted) {
    throw new OAuthProviderUnavailableError(
      provider,
      operation,
      `${provider} ${operation} aborted prior to dispatch.`
    );
  }

  const controller = new AbortController();
  let timeoutTriggered = false;

  const timer = setTimeout(() => {
    timeoutTriggered = true;
    controller.abort();
  }, timeoutMs);

  const onCallerAbort = () => {
    controller.abort();
  };

  if (abortSignal) {
    abortSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  try {
    const response = await fetchImpl(url, {
      ...init,
      redirect: 'error',
      signal: controller.signal,
    });

    let bodyText = '';
    try {
      bodyText = await response.text();
    } catch {
      bodyText = '';
    }

    return {
      status: response.status,
      ok: response.ok,
      statusText: response.statusText,
      text: bodyText,
      headers: response.headers,
    };
  } catch (err: unknown) {
    if (timeoutTriggered) {
      throw new OAuthProviderTimeoutError(provider, operation, timeoutMs);
    }

    if (abortSignal?.aborted) {
      throw new OAuthProviderUnavailableError(
        provider,
        operation,
        `${provider} ${operation} was aborted by caller.`
      );
    }

    const rawMsg = err instanceof Error ? err.message : 'Unknown network failure';
    const scrubbedMsg = sanitizeOAuthErrorText(rawMsg, knownSecrets);
    throw new OAuthProviderUnavailableError(
      provider,
      operation,
      `${provider} ${operation} transport failure: ${scrubbedMsg || 'network error'}`
    );
  } finally {
    clearTimeout(timer);
    if (abortSignal) {
      abortSignal.removeEventListener('abort', onCallerAbort);
    }
  }
}

export function extractOAuthErrorCode(bodyText: string): string | undefined {
  if (!bodyText || bodyText.trim().length === 0) return undefined;
  try {
    const parsed = JSON.parse(bodyText) as { error?: unknown };
    return typeof parsed?.error === 'string' && parsed.error.trim().length > 0
      ? parsed.error.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Classifies non-OK provider HTTP status codes deterministically without leaking token secrets.
 */
export function throwMappedOAuthHttpError(params: {
  provider: SocialPlatform;
  operation: string;
  response: RawHttpResponse;
  knownSecrets?: ReadonlyArray<string | undefined | null> | undefined;
}): never {
  const { provider, operation, response, knownSecrets } = params;
  const oauthError = extractOAuthErrorCode(response.text);
  const scrubbedBody = sanitizeOAuthErrorText(response.text.slice(0, 400), knownSecrets);

  if (response.status === 400 && oauthError === 'invalid_grant') {
    throw new OAuthTokenGrantInvalidError(
      provider,
      operation,
      `${provider} ${operation} rejected grant (invalid_grant): re-authorization required.`,
      400
    );
  }

  if (response.status === 429) {
    const retryAfterRaw = response.headers.get('Retry-After');
    const parsedRetry = retryAfterRaw ? Number(retryAfterRaw) : NaN;
    const retryAfterSeconds =
      Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : undefined;

    throw new OAuthProviderRateLimitError(
      provider,
      operation,
      `${provider} ${operation} rate limited (HTTP 429).`,
      retryAfterSeconds
    );
  }

  if (
    response.status === 500 ||
    response.status === 502 ||
    response.status === 503 ||
    response.status === 504
  ) {
    throw new OAuthProviderUnavailableError(
      provider,
      operation,
      `${provider} ${operation} upstream service error (HTTP ${response.status}).`,
      response.status,
      'OAUTH_PROVIDER_UNAVAILABLE'
    );
  }

  const errorDetail = oauthError ? `error=${oauthError}` : scrubbedBody || response.statusText;
  throw new OAuthProviderAuthError(
    provider,
    operation,
    `${provider} ${operation} failed with HTTP ${response.status}${errorDetail ? `: ${errorDetail}` : ''}.`,
    response.status
  );
}

/**
 * Parses JSON response body and validates strictly against supplied Zod schema.
 */
export function parseValidatedJson<T>(params: {
  provider: SocialPlatform;
  operation: string;
  response: RawHttpResponse;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  knownSecrets?: ReadonlyArray<string | undefined | null> | undefined;
}): T {
  let jsonValue: unknown;
  try {
    jsonValue = JSON.parse(params.response.text);
  } catch {
    throw new OAuthResponseValidationError(
      params.provider,
      params.operation,
      `${params.provider} ${params.operation} returned malformed or non-JSON HTTP ${params.response.status} response.`,
      params.response.status
    );
  }

  const parsed = params.schema.safeParse(jsonValue);
  if (!parsed.success) {
    const issueSummary = sanitizeOAuthErrorText(
      parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}:${i.code}`).join(', '),
      params.knownSecrets
    );
    throw new OAuthResponseValidationError(
      params.provider,
      params.operation,
      `${params.provider} ${params.operation} response failed schema validation (${issueSummary}).`,
      params.response.status
    );
  }

  return parsed.data;
}

/**
 * Shared token-endpoint exchange / refresh helper computing deterministic UTC expiry.
 */
export async function executeTokenEndpointPost(params: {
  provider: SocialPlatform;
  operation: 'exchangeAuthorizationCode' | 'refreshAccessToken';
  endpointUrl: string;
  formParams: URLSearchParams;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  abortSignal?: AbortSignal | undefined;
  knownSecrets?: ReadonlyArray<string | undefined | null> | undefined;
}): Promise<OAuthTokenResult> {
  const response = await executeOAuthHttpRequest({
    provider: params.provider,
    operation: params.operation,
    url: params.endpointUrl,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: params.formParams,
    },
    timeoutMs: params.timeoutMs,
    fetchImpl: params.fetchImpl,
    abortSignal: params.abortSignal,
    knownSecrets: params.knownSecrets,
  });

  if (!response.ok) {
    throwMappedOAuthHttpError({
      provider: params.provider,
      operation: params.operation,
      response,
      knownSecrets: params.knownSecrets,
    });
  }

  const tokenPayload = parseValidatedJson({
    provider: params.provider,
    operation: params.operation,
    response,
    schema: ProviderTokenResponseSchema,
    knownSecrets: params.knownSecrets,
  });

  const expiresInSeconds = tokenPayload.expires_in ?? 3600;
  const expiresAtIso = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

  return {
    accessToken: tokenPayload.access_token,
    refreshToken: tokenPayload.refresh_token,
    tokenExpiresAt: expiresAtIso,
    scope: tokenPayload.scope,
    tokenType: tokenPayload.token_type,
  };
}
