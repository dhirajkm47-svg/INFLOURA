/**
 * INFLOURA — LinkedIn (OAuth 2.0 + OpenID Connect /v2/userinfo) Platform Client
 */

import { z } from 'zod';
import {
  OAuthClientConfigurationError,
  OAuthIdentityValidationError,
} from './errors.js';
import {
  assertNonEmptyTrimmed,
  assertValidRedirectUri,
  executeOAuthHttpRequest,
  executeTokenEndpointPost,
  parseValidatedJson,
  throwMappedOAuthHttpError,
  type BuildAuthorizationUrlInput,
  type ExchangeAuthorizationCodeInput,
  type IOAuthPlatformClient,
  type OAuthRevocationResult,
  type OAuthTokenResult,
  type SocialAccountIdentity,
} from './platform-client.interface.js';

export const LINKEDIN_AUTHORIZE_ENDPOINT = 'https://www.linkedin.com/oauth/v2/authorization';
export const LINKEDIN_TOKEN_ENDPOINT = 'https://www.linkedin.com/oauth/v2/accessToken';
export const LINKEDIN_USERINFO_ENDPOINT = 'https://api.linkedin.com/v2/userinfo';

export const DEFAULT_LINKEDIN_SCOPES: readonly string[] = [
  'openid',
  'profile',
  'email',
  'w_member_social',
];

const LinkedInUserInfoSchema = z.object({
  sub: z.unknown().optional(),
  name: z.unknown().optional(),
  given_name: z.unknown().optional(),
  family_name: z.unknown().optional(),
  email: z.unknown().optional(),
});

export interface LinkedInOAuthClientOptions {
  clientId: string;
  clientSecret: string;
  scopes?: ReadonlyArray<string> | undefined;
  timeoutMs?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
}

/**
 * Production LinkedIn OAuth 2.0 client using OIDC /v2/userinfo and explicit unsupported-revocation contract.
 */
export class LinkedInOAuthClient implements IOAuthPlatformClient {
  public readonly provider = 'LINKEDIN' as const;
  public readonly isMock = false as const;

  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly scopes: readonly string[];
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: LinkedInOAuthClientOptions) {
    if (typeof options.clientId !== 'string' || options.clientId.trim().length === 0) {
      throw new OAuthClientConfigurationError(
        'LINKEDIN',
        'constructor',
        'LinkedIn OAuth client requires a non-empty LINKEDIN_CLIENT_ID / clientId.'
      );
    }
    if (typeof options.clientSecret !== 'string' || options.clientSecret.trim().length === 0) {
      throw new OAuthClientConfigurationError(
        'LINKEDIN',
        'constructor',
        'LinkedIn OAuth client requires a non-empty LINKEDIN_CLIENT_SECRET / clientSecret.'
      );
    }

    const timeoutMs = options.timeoutMs ?? 15_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new OAuthClientConfigurationError(
        'LINKEDIN',
        'constructor',
        'LinkedIn OAuth client timeoutMs must be a positive finite number.'
      );
    }

    const scopes = options.scopes
      ? options.scopes.map((s) => s.trim()).filter((s) => s.length > 0)
      : DEFAULT_LINKEDIN_SCOPES;
    if (scopes.length === 0) {
      throw new OAuthClientConfigurationError(
        'LINKEDIN',
        'constructor',
        'LinkedIn OAuth client requires at least one non-empty OAuth scope.'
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
      'LINKEDIN',
      'buildAuthorizationUrl'
    );
    const state = assertNonEmptyTrimmed(input.state, 'state', 'LINKEDIN', 'buildAuthorizationUrl');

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
      'LINKEDIN',
      'exchangeAuthorizationCode'
    );
    const redirectUri = assertValidRedirectUri(
      input.redirectUri,
      'LINKEDIN',
      'exchangeAuthorizationCode'
    );

    // LinkedIn standard confidential-client code exchange omits unsolicited code_verifier.
    const formParams = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });

    return executeTokenEndpointPost({
      provider: 'LINKEDIN',
      operation: 'exchangeAuthorizationCode',
      endpointUrl: LINKEDIN_TOKEN_ENDPOINT,
      formParams,
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
      abortSignal,
      knownSecrets: [this.clientSecret, code],
    });
  }

  public async resolveIdentity(
    accessToken: string,
    abortSignal?: AbortSignal
  ): Promise<SocialAccountIdentity> {
    const token = assertNonEmptyTrimmed(accessToken, 'accessToken', 'LINKEDIN', 'resolveIdentity');

    const response = await executeOAuthHttpRequest({
      provider: 'LINKEDIN',
      operation: 'resolveIdentity',
      url: LINKEDIN_USERINFO_ENDPOINT,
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
        provider: 'LINKEDIN',
        operation: 'resolveIdentity',
        response,
        knownSecrets: [token, this.clientSecret],
      });
    }

    const payload = parseValidatedJson({
      provider: 'LINKEDIN',
      operation: 'resolveIdentity',
      response,
      schema: LinkedInUserInfoSchema,
      knownSecrets: [token, this.clientSecret],
    });

    const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (sub.length === 0) {
      throw new OAuthIdentityValidationError(
        'LINKEDIN',
        'LinkedIn /v2/userinfo response is missing a non-empty "sub" identity claim.'
      );
    }

    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    const givenName = typeof payload.given_name === 'string' ? payload.given_name.trim() : '';
    const familyName = typeof payload.family_name === 'string' ? payload.family_name.trim() : '';
    const email = typeof payload.email === 'string' ? payload.email.trim() : '';
    const combinedName = [givenName, familyName].filter((s) => s.length > 0).join(' ');

    const displayName = name || combinedName || email || sub;

    return {
      providerAccountId: sub,
      displayName,
    };
  }

  public async refreshAccessToken(
    refreshToken: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult> {
    const token = assertNonEmptyTrimmed(
      refreshToken,
      'refreshToken',
      'LINKEDIN',
      'refreshAccessToken'
    );

    const formParams = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: token,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });

    return executeTokenEndpointPost({
      provider: 'LINKEDIN',
      operation: 'refreshAccessToken',
      endpointUrl: LINKEDIN_TOKEN_ENDPOINT,
      formParams,
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
      abortSignal,
      knownSecrets: [this.clientSecret, token],
    });
  }

  public async revokeToken(
    token: string,
    _abortSignal?: AbortSignal
  ): Promise<OAuthRevocationResult> {
    assertNonEmptyTrimmed(token, 'token', 'LINKEDIN', 'revokeToken');

    // LinkedIn self-serve OAuth applications do not expose RFC 7009 token revocation.
    return {
      supportedAtProvider: false,
      providerRevoked: false,
      status: 'PROVIDER_REVOCATION_UNSUPPORTED',
      tokenRemainsActiveUntilExpiry: true,
      detail:
        'LinkedIn does not expose RFC 7009 token revocation; local credential disposal succeeded while token remains active until natural expiry.',
    };
  }
}
