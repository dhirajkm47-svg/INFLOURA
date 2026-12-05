/**
 * INFLOURA — YouTube (Google OAuth 2.0 + YouTube Data API v3) Platform Client
 */

import { z } from 'zod';
import {
  OAuthClientConfigurationError,
  OAuthClientValidationError,
  OAuthIdentityValidationError,
  YouTubeChannelNotFoundError,
} from './errors.js';
import {
  assertNonEmptyTrimmed,
  assertValidRedirectUri,
  executeOAuthHttpRequest,
  executeTokenEndpointPost,
  extractOAuthErrorCode,
  parseValidatedJson,
  throwMappedOAuthHttpError,
  type BuildAuthorizationUrlInput,
  type ExchangeAuthorizationCodeInput,
  type IOAuthPlatformClient,
  type OAuthRevocationResult,
  type OAuthTokenResult,
  type SocialAccountIdentity,
} from './platform-client.interface.js';

export const YOUTUBE_AUTHORIZE_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const YOUTUBE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const YOUTUBE_CHANNELS_ENDPOINT = 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true';
export const YOUTUBE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

export const DEFAULT_YOUTUBE_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.upload',
];

const YOUTUBE_CHANNEL_ID_REGEX = /^UC[A-Za-z0-9_-]+$/;

const YouTubeChannelListResponseSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().optional(),
        snippet: z
          .object({
            title: z.string().optional(),
          })
          .optional(),
      })
    )
    .optional(),
});

export interface YouTubeOAuthClientOptions {
  clientId: string;
  clientSecret: string;
  scopes?: ReadonlyArray<string> | undefined;
  timeoutMs?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
}

/**
 * Production YouTube OAuth 2.0 client enforcing PKCE S256 and strict UC channel verification.
 */
export class YouTubeOAuthClient implements IOAuthPlatformClient {
  public readonly provider = 'YOUTUBE' as const;
  public readonly isMock = false as const;

  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly scopes: readonly string[];
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: YouTubeOAuthClientOptions) {
    if (typeof options.clientId !== 'string' || options.clientId.trim().length === 0) {
      throw new OAuthClientConfigurationError(
        'YOUTUBE',
        'constructor',
        'YouTube OAuth client requires a non-empty GOOGLE_CLIENT_ID / clientId.'
      );
    }
    if (typeof options.clientSecret !== 'string' || options.clientSecret.trim().length === 0) {
      throw new OAuthClientConfigurationError(
        'YOUTUBE',
        'constructor',
        'YouTube OAuth client requires a non-empty GOOGLE_CLIENT_SECRET / clientSecret.'
      );
    }

    const timeoutMs = options.timeoutMs ?? 15_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new OAuthClientConfigurationError(
        'YOUTUBE',
        'constructor',
        'YouTube OAuth client timeoutMs must be a positive finite number.'
      );
    }

    const scopes = options.scopes
      ? options.scopes.map((s) => s.trim()).filter((s) => s.length > 0)
      : DEFAULT_YOUTUBE_SCOPES;
    if (scopes.length === 0) {
      throw new OAuthClientConfigurationError(
        'YOUTUBE',
        'constructor',
        'YouTube OAuth client requires at least one non-empty OAuth scope.'
      );
    }

    this.clientId = options.clientId.trim();
    this.clientSecret = options.clientSecret.trim();
    this.scopes = scopes;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  public buildAuthorizationUrl(input: BuildAuthorizationUrlInput): string {
    const redirectUri = assertValidRedirectUri(
      input.redirectUri,
      'YOUTUBE',
      'buildAuthorizationUrl'
    );
    const state = assertNonEmptyTrimmed(input.state, 'state', 'YOUTUBE', 'buildAuthorizationUrl');
    const codeChallenge = assertNonEmptyTrimmed(
      input.codeChallenge,
      'codeChallenge',
      'YOUTUBE',
      'buildAuthorizationUrl'
    );

    if (input.codeChallengeMethod && input.codeChallengeMethod !== 'S256') {
      throw new OAuthClientValidationError(
        'YOUTUBE',
        'buildAuthorizationUrl',
        'YouTube OAuth requires PKCE codeChallengeMethod "S256".'
      );
    }

    const url = new URL(YOUTUBE_AUTHORIZE_ENDPOINT);
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', this.scopes.join(' '));
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('include_granted_scopes', 'true');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  public async exchangeAuthorizationCode(
    input: ExchangeAuthorizationCodeInput,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult> {
    const code = assertNonEmptyTrimmed(
      input.code,
      'code',
      'YOUTUBE',
      'exchangeAuthorizationCode'
    );
    const redirectUri = assertValidRedirectUri(
      input.redirectUri,
      'YOUTUBE',
      'exchangeAuthorizationCode'
    );
    const codeVerifier = assertNonEmptyTrimmed(
      input.codeVerifier,
      'codeVerifier',
      'YOUTUBE',
      'exchangeAuthorizationCode'
    );

    const formParams = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code_verifier: codeVerifier,
    });

    return executeTokenEndpointPost({
      provider: 'YOUTUBE',
      operation: 'exchangeAuthorizationCode',
      endpointUrl: YOUTUBE_TOKEN_ENDPOINT,
      formParams,
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
      abortSignal,
      knownSecrets: [this.clientSecret, codeVerifier, code],
    });
  }

  public async resolveIdentity(
    accessToken: string,
    abortSignal?: AbortSignal
  ): Promise<SocialAccountIdentity> {
    const token = assertNonEmptyTrimmed(accessToken, 'accessToken', 'YOUTUBE', 'resolveIdentity');

    const response = await executeOAuthHttpRequest({
      provider: 'YOUTUBE',
      operation: 'resolveIdentity',
      url: YOUTUBE_CHANNELS_ENDPOINT,
      init: {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      },
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
      abortSignal,
      knownSecrets: [token, this.clientSecret],
    });

    if (!response.ok) {
      throwMappedOAuthHttpError({
        provider: 'YOUTUBE',
        operation: 'resolveIdentity',
        response,
        knownSecrets: [token, this.clientSecret],
      });
    }

    const payload = parseValidatedJson({
      provider: 'YOUTUBE',
      operation: 'resolveIdentity',
      response,
      schema: YouTubeChannelListResponseSchema,
      knownSecrets: [token, this.clientSecret],
    });

    const items = payload.items ?? [];
    if (items.length === 0) {
      throw new YouTubeChannelNotFoundError();
    }

    const primaryChannel = items[0]!;
    const rawChannelId = typeof primaryChannel.id === 'string' ? primaryChannel.id.trim() : '';
    if (!YOUTUBE_CHANNEL_ID_REGEX.test(rawChannelId)) {
      throw new OAuthIdentityValidationError(
        'YOUTUBE',
        'YouTube channel identity must begin with canonical "UC" channel identifier prefix.'
      );
    }

    const title =
      typeof primaryChannel.snippet?.title === 'string'
        ? primaryChannel.snippet.title.trim()
        : '';

    return {
      providerAccountId: rawChannelId,
      displayName: title.length > 0 ? title : rawChannelId,
      channelCount: items.length,
    };
  }

  public async refreshAccessToken(
    refreshToken: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult> {
    const token = assertNonEmptyTrimmed(
      refreshToken,
      'refreshToken',
      'YOUTUBE',
      'refreshAccessToken'
    );

    const formParams = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: token,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });

    return executeTokenEndpointPost({
      provider: 'YOUTUBE',
      operation: 'refreshAccessToken',
      endpointUrl: YOUTUBE_TOKEN_ENDPOINT,
      formParams,
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
      abortSignal,
      knownSecrets: [this.clientSecret, token],
    });
  }

  public async revokeToken(
    token: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthRevocationResult> {
    const trimmedToken = assertNonEmptyTrimmed(token, 'token', 'YOUTUBE', 'revokeToken');

    const response = await executeOAuthHttpRequest({
      provider: 'YOUTUBE',
      operation: 'revokeToken',
      url: YOUTUBE_REVOKE_ENDPOINT,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({ token: trimmedToken }),
      },
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
      abortSignal,
      knownSecrets: [trimmedToken, this.clientSecret],
    });

    if (response.status === 200) {
      return {
        supportedAtProvider: true,
        providerRevoked: true,
        status: 'REVOKED_AT_PROVIDER',
        tokenRemainsActiveUntilExpiry: false,
        detail: 'Token revoked at Google OAuth revocation endpoint.',
      };
    }

    if (response.status === 400 && extractOAuthErrorCode(response.text) === 'invalid_token') {
      return {
        supportedAtProvider: true,
        providerRevoked: false,
        status: 'ALREADY_INVALID_OR_REVOKED',
        tokenRemainsActiveUntilExpiry: false,
        detail: 'Google OAuth revocation endpoint reported token already invalid or revoked.',
      };
    }

    throwMappedOAuthHttpError({
      provider: 'YOUTUBE',
      operation: 'revokeToken',
      response,
      knownSecrets: [trimmedToken, this.clientSecret],
    });
  }
}
