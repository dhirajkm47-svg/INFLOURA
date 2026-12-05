/**
 * INFLOURA — Deterministic Offline Mock OAuth Platform Client
 * Strictly blocked in production mode by ProviderFactory and Fastify route registration.
 */

import type { SocialPlatform } from '@infloura/schemas';
import {
  OAuthClientValidationError,
  OAuthProviderUnavailableError,
} from './errors.js';
import {
  assertNonEmptyTrimmed,
  assertValidRedirectUri,
  type BuildAuthorizationUrlInput,
  type ExchangeAuthorizationCodeInput,
  type IOAuthPlatformClient,
  type OAuthRevocationResult,
  type OAuthTokenResult,
  type SocialAccountIdentity,
} from './platform-client.interface.js';
import { DEFAULT_YOUTUBE_SCOPES, YOUTUBE_AUTHORIZE_ENDPOINT } from './youtube-oauth-client.js';
import { DEFAULT_LINKEDIN_SCOPES, LINKEDIN_AUTHORIZE_ENDPOINT } from './linkedin-oauth-client.js';

export interface MockOAuthClientHooks {
  buildAuthorizationUrl?: (input: BuildAuthorizationUrlInput) => string;
  exchangeAuthorizationCode?: (
    input: ExchangeAuthorizationCodeInput,
    abortSignal?: AbortSignal
  ) => Promise<OAuthTokenResult>;
  resolveIdentity?: (
    accessToken: string,
    abortSignal?: AbortSignal
  ) => Promise<SocialAccountIdentity>;
  refreshAccessToken?: (
    refreshToken: string,
    abortSignal?: AbortSignal
  ) => Promise<OAuthTokenResult>;
  revokeToken?: (
    token: string,
    abortSignal?: AbortSignal
  ) => Promise<OAuthRevocationResult>;
}

export interface MockOAuthClientOptions {
  provider: SocialPlatform;
  clientId?: string | undefined;
  scopes?: ReadonlyArray<string> | undefined;
  hooks?: MockOAuthClientHooks | undefined;
}

/**
 * Deterministic in-memory mock implementation of IOAuthPlatformClient for non-production workflows.
 */
export class MockOAuthClient implements IOAuthPlatformClient {
  public readonly provider: SocialPlatform;
  public readonly isMock = true as const;

  private readonly clientId: string;
  private readonly scopes: readonly string[];
  private readonly hooks?: MockOAuthClientHooks | undefined;

  constructor(options: MockOAuthClientOptions) {
    if (options.provider !== 'YOUTUBE' && options.provider !== 'LINKEDIN') {
      throw new OAuthClientValidationError(
        'YOUTUBE',
        'constructor',
        `Unsupported mock OAuth provider "${String(options.provider)}".`
      );
    }

    this.provider = options.provider;
    this.clientId =
      options.clientId && options.clientId.trim().length > 0
        ? options.clientId.trim()
        : options.provider === 'YOUTUBE'
          ? 'mock-youtube-client-id'
          : 'mock-linkedin-client-id';
    this.scopes =
      options.scopes && options.scopes.length > 0
        ? options.scopes.map((s) => s.trim()).filter((s) => s.length > 0)
        : options.provider === 'YOUTUBE'
          ? DEFAULT_YOUTUBE_SCOPES
          : DEFAULT_LINKEDIN_SCOPES;
    this.hooks = options.hooks;
  }

  public buildAuthorizationUrl(input: BuildAuthorizationUrlInput): string {
    const redirectUri = assertValidRedirectUri(
      input.redirectUri,
      this.provider,
      'buildAuthorizationUrl'
    );
    const state = assertNonEmptyTrimmed(
      input.state,
      'state',
      this.provider,
      'buildAuthorizationUrl'
    );

    let codeChallenge: string | undefined;
    if (this.provider === 'YOUTUBE') {
      codeChallenge = assertNonEmptyTrimmed(
        input.codeChallenge,
        'codeChallenge',
        this.provider,
        'buildAuthorizationUrl'
      );
      if (input.codeChallengeMethod && input.codeChallengeMethod !== 'S256') {
        throw new OAuthClientValidationError(
          'YOUTUBE',
          'buildAuthorizationUrl',
          'YouTube OAuth requires PKCE codeChallengeMethod "S256".'
        );
      }
    }

    if (this.hooks?.buildAuthorizationUrl) {
      return this.hooks.buildAuthorizationUrl({
        redirectUri,
        state,
        codeChallenge,
        codeChallengeMethod: codeChallenge ? 'S256' : undefined,
      });
    }

    if (this.provider === 'YOUTUBE') {
      const url = new URL(YOUTUBE_AUTHORIZE_ENDPOINT);
      url.searchParams.set('client_id', this.clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', this.scopes.join(' '));
      url.searchParams.set('access_type', 'offline');
      url.searchParams.set('prompt', 'consent');
      url.searchParams.set('include_granted_scopes', 'true');
      url.searchParams.set('state', state);
      url.searchParams.set('code_challenge', codeChallenge!);
      url.searchParams.set('code_challenge_method', 'S256');
      return url.toString();
    }

    const url = new URL(LINKEDIN_AUTHORIZE_ENDPOINT);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', this.scopes.join(' '));
    url.searchParams.set('state', state);
    return url.toString();
  }

  public async exchangeAuthorizationCode(
    input: ExchangeAuthorizationCodeInput,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult> {
    const code = assertNonEmptyTrimmed(
      input.code,
      'code',
      this.provider,
      'exchangeAuthorizationCode'
    );
    const redirectUri = assertValidRedirectUri(
      input.redirectUri,
      this.provider,
      'exchangeAuthorizationCode'
    );

    let codeVerifier: string | undefined;
    if (this.provider === 'YOUTUBE') {
      codeVerifier = assertNonEmptyTrimmed(
        input.codeVerifier,
        'codeVerifier',
        'YOUTUBE',
        'exchangeAuthorizationCode'
      );
    }

    if (abortSignal?.aborted) {
      throw new OAuthProviderUnavailableError(
        this.provider,
        'exchangeAuthorizationCode',
        `${this.provider} mock exchangeAuthorizationCode aborted prior to dispatch.`
      );
    }

    if (this.hooks?.exchangeAuthorizationCode) {
      return this.hooks.exchangeAuthorizationCode(
        { code, redirectUri, codeVerifier },
        abortSignal
      );
    }

    const suffix = code.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'code';
    const expiresAtIso = new Date(Date.now() + 3600 * 1000).toISOString();
    return {
      accessToken: `mock_${this.provider.toLowerCase()}_access_${suffix}`,
      refreshToken: `mock_${this.provider.toLowerCase()}_refresh_${suffix}`,
      tokenExpiresAt: expiresAtIso,
      scope: this.scopes.join(' '),
      tokenType: 'Bearer',
    };
  }

  public async resolveIdentity(
    accessToken: string,
    abortSignal?: AbortSignal
  ): Promise<SocialAccountIdentity> {
    const token = assertNonEmptyTrimmed(
      accessToken,
      'accessToken',
      this.provider,
      'resolveIdentity'
    );

    if (abortSignal?.aborted) {
      throw new OAuthProviderUnavailableError(
        this.provider,
        'resolveIdentity',
        `${this.provider} mock resolveIdentity aborted prior to dispatch.`
      );
    }

    if (this.hooks?.resolveIdentity) {
      return this.hooks.resolveIdentity(token, abortSignal);
    }

    if (this.provider === 'YOUTUBE') {
      return {
        providerAccountId: 'UC_mock_channel_001',
        displayName: 'Mock YouTube Channel',
        channelCount: 1,
      };
    }

    return {
      providerAccountId: 'urn:li:person:mock_001',
      displayName: 'Mock LinkedIn Profile',
    };
  }

  public async refreshAccessToken(
    refreshToken: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult> {
    const token = assertNonEmptyTrimmed(
      refreshToken,
      'refreshToken',
      this.provider,
      'refreshAccessToken'
    );

    if (abortSignal?.aborted) {
      throw new OAuthProviderUnavailableError(
        this.provider,
        'refreshAccessToken',
        `${this.provider} mock refreshAccessToken aborted prior to dispatch.`
      );
    }

    if (this.hooks?.refreshAccessToken) {
      return this.hooks.refreshAccessToken(token, abortSignal);
    }

    const expiresAtIso = new Date(Date.now() + 3600 * 1000).toISOString();
    return {
      accessToken: `mock_${this.provider.toLowerCase()}_refreshed_access`,
      refreshToken: token,
      tokenExpiresAt: expiresAtIso,
      scope: this.scopes.join(' '),
      tokenType: 'Bearer',
    };
  }

  public async revokeToken(
    token: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthRevocationResult> {
    const trimmedToken = assertNonEmptyTrimmed(token, 'token', this.provider, 'revokeToken');

    if (abortSignal?.aborted) {
      throw new OAuthProviderUnavailableError(
        this.provider,
        'revokeToken',
        `${this.provider} mock revokeToken aborted prior to dispatch.`
      );
    }

    if (this.hooks?.revokeToken) {
      return this.hooks.revokeToken(trimmedToken, abortSignal);
    }

    if (this.provider === 'LINKEDIN') {
      return {
        supportedAtProvider: false,
        providerRevoked: false,
        status: 'PROVIDER_REVOCATION_UNSUPPORTED',
        tokenRemainsActiveUntilExpiry: true,
        detail:
          'Mock LinkedIn revocation mirrors production behavior: provider revocation unsupported; token remains active until natural expiry.',
      };
    }

    return {
      supportedAtProvider: true,
      providerRevoked: true,
      status: 'REVOKED_AT_PROVIDER',
      tokenRemainsActiveUntilExpiry: false,
      detail: 'Mock YouTube token revoked.',
    };
  }
}
