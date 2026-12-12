import type {
  IOAuthProviderClient,
  OAuthTokens,
  OAuthProfileIdentity,
  RefreshTokensParams,
  TokenRefreshResult,
  RevokeTokenParams,
  RevokeTokenResult,
} from '../provider-client.interface.js';
import { OAuthProviderPayloadError } from '../provider-client.interface.js';

export class OAuthVaultLinkedInClient implements IOAuthProviderClient {
  public readonly platform = 'LINKEDIN' as const;

  constructor(private readonly customFetch: typeof fetch = fetch) {}

  getAuthorizationUrl(params: {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge?: string | undefined;
    scopes?: string[] | undefined;
  }): string {
    const scopes = params.scopes && params.scopes.length > 0
      ? params.scopes
      : ['openid', 'profile'];

    const url = new URL('https://www.linkedin.com/oauth/v2/authorization');
    url.searchParams.set('client_id', params.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scopes.join(' '));
    url.searchParams.set('state', params.state);

    return url.toString();
  }

  async exchangeCodeForTokens(params: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
    codeVerifier?: string | undefined;
  }): Promise<OAuthTokens> {
    const bodyParams = new URLSearchParams();
    bodyParams.set('grant_type', 'authorization_code');
    bodyParams.set('code', params.code);
    bodyParams.set('client_id', params.clientId);
    bodyParams.set('client_secret', params.clientSecret);
    bodyParams.set('redirect_uri', params.redirectUri);

    const res = await this.customFetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
      },
      body: bodyParams.toString(),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`LinkedIn token exchange failed with status ${res.status}: ${errText.slice(0, 120)}`);
    }

    const json = (await res.json()) as any;
    if (!json || typeof json !== 'object') {
      throw new OAuthProviderPayloadError('LinkedIn token exchange returned non-object response');
    }

    if (!json.access_token || typeof json.access_token !== 'string') {
      throw new OAuthProviderPayloadError('LinkedIn token response missing access_token');
    }

    const expiresInSeconds = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 5184000;
    const refreshToken = typeof json.refresh_token === 'string' && json.refresh_token.length > 0 ? json.refresh_token : null;
    const refreshTokenExpiresInSeconds = typeof json.refresh_token_expires_in === 'number' && json.refresh_token_expires_in > 0
      ? json.refresh_token_expires_in
      : null;

    const scopes = typeof json.scope === 'string' ? json.scope.split(' ') : ['openid', 'profile'];

    return {
      accessToken: json.access_token,
      expiresInSeconds,
      refreshToken,
      refreshTokenExpiresInSeconds,
      tokenType: json.token_type || 'Bearer',
      scopes,
    };
  }

  async fetchProfileIdentity(accessToken: string): Promise<OAuthProfileIdentity> {
    const res = await this.customFetch('https://api.linkedin.com/v2/userinfo', {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`LinkedIn profile identity lookup failed with status ${res.status}: ${errText.slice(0, 120)}`);
    }

    const json = (await res.json()) as any;
    if (!json || typeof json !== 'object') {
      throw new OAuthProviderPayloadError('LinkedIn profile lookup returned non-object response');
    }

    const memberId = json.sub;
    if (!memberId || typeof memberId !== 'string') {
      throw new OAuthProviderPayloadError('LinkedIn profile lookup response missing sub/memberId');
    }

    const name = json.name ? String(json.name) : null;

    return {
      accountReference: memberId,
      accountName: name,
      rawPayload: json,
    };
  }

  async refreshTokens(params: RefreshTokensParams): Promise<TokenRefreshResult> {
    if (!params.refreshToken) {
      throw new OAuthProviderPayloadError('LinkedIn refresh token flow requires a valid refresh_token.');
    }

    const bodyParams = new URLSearchParams();
    bodyParams.set('grant_type', 'refresh_token');
    bodyParams.set('refresh_token', params.refreshToken);
    bodyParams.set('client_id', params.clientId);
    bodyParams.set('client_secret', params.clientSecret);

    const res = await this.customFetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
      },
      body: bodyParams.toString(),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`LinkedIn token refresh failed with status ${res.status}: ${errText.slice(0, 120)}`);
    }

    const json = (await res.json()) as any;
    if (!json || typeof json !== 'object' || !json.access_token) {
      throw new OAuthProviderPayloadError('LinkedIn token refresh returned invalid payload.');
    }

    const expiresInSeconds = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 5184000;
    const refreshToken = typeof json.refresh_token === 'string' && json.refresh_token.length > 0 ? json.refresh_token : null;
    const refreshTokenExpiresInSeconds = typeof json.refresh_token_expires_in === 'number' && json.refresh_token_expires_in > 0
      ? json.refresh_token_expires_in
      : null;
    const scopes = typeof json.scope === 'string' ? json.scope.split(' ') : undefined;

    return {
      accessToken: json.access_token,
      expiresInSeconds,
      refreshToken,
      refreshTokenExpiresInSeconds,
      scopes,
      tokenType: json.token_type || 'Bearer',
    };
  }

  async revokeToken(_params: RevokeTokenParams): Promise<RevokeTokenResult> {
    // LinkedIn does not provide a programmatic RFC 7009 token revocation API.
    // Disconnect requires manual member action in LinkedIn Settings.
    return {
      confirmed: false,
      supported: false,
      manualActionRequired: true,
    };
  }
}
