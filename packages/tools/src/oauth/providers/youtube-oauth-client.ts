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

export class OAuthVaultYouTubeClient implements IOAuthProviderClient {
  public readonly platform = 'YOUTUBE' as const;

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
      : ['https://www.googleapis.com/auth/youtube.readonly'];

    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', params.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scopes.join(' '));
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', params.state);

    if (params.codeChallenge) {
      url.searchParams.set('code_challenge', params.codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
    }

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
    bodyParams.set('client_id', params.clientId);
    bodyParams.set('client_secret', params.clientSecret);
    bodyParams.set('code', params.code);
    bodyParams.set('grant_type', 'authorization_code');
    bodyParams.set('redirect_uri', params.redirectUri);

    if (params.codeVerifier) {
      bodyParams.set('code_verifier', params.codeVerifier);
    }

    const res = await this.customFetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
      },
      body: bodyParams.toString(),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`Google token exchange failed with status ${res.status}: ${errText.slice(0, 120)}`);
    }

    const json = (await res.json()) as any;
    if (!json || typeof json !== 'object') {
      throw new OAuthProviderPayloadError('Google token exchange returned non-object response');
    }

    if (!json.access_token || typeof json.access_token !== 'string') {
      throw new OAuthProviderPayloadError('Google token response missing access_token');
    }

    const expiresInSeconds = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 3600;
    const refreshToken = typeof json.refresh_token === 'string' && json.refresh_token.length > 0 ? json.refresh_token : null;
    const scopes = typeof json.scope === 'string' ? json.scope.split(' ') : ['https://www.googleapis.com/auth/youtube.readonly'];

    return {
      accessToken: json.access_token,
      expiresInSeconds,
      refreshToken,
      refreshTokenExpiresInSeconds: null, // Google does not supply refresh token expiry
      tokenType: json.token_type || 'Bearer',
      scopes,
    };
  }

  async fetchProfileIdentity(accessToken: string): Promise<OAuthProfileIdentity> {
    const res = await this.customFetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`YouTube channel identity lookup failed with status ${res.status}: ${errText.slice(0, 120)}`);
    }

    const json = (await res.json()) as any;
    if (!json || !Array.isArray(json.items) || json.items.length === 0) {
      throw new OAuthProviderPayloadError('YouTube channel identity returned no channel items');
    }

    const channel = json.items[0];
    if (!channel.id || typeof channel.id !== 'string') {
      throw new OAuthProviderPayloadError('YouTube channel item missing valid channel id');
    }

    const title = channel.snippet?.title ? String(channel.snippet.title) : null;

    return {
      accountReference: channel.id,
      accountName: title,
      rawPayload: json,
    };
  }

  async refreshTokens(params: RefreshTokensParams): Promise<TokenRefreshResult> {
    if (!params.refreshToken) {
      throw new OAuthProviderPayloadError('Google refresh token exchange requires a valid refresh_token.');
    }

    const bodyParams = new URLSearchParams();
    bodyParams.set('client_id', params.clientId);
    bodyParams.set('client_secret', params.clientSecret);
    bodyParams.set('refresh_token', params.refreshToken);
    bodyParams.set('grant_type', 'refresh_token');

    const res = await this.customFetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
      },
      body: bodyParams.toString(),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`Google token refresh failed with status ${res.status}: ${errText.slice(0, 120)}`);
    }

    const json = (await res.json()) as any;
    if (!json || typeof json !== 'object' || !json.access_token) {
      throw new OAuthProviderPayloadError('Google token refresh returned invalid payload.');
    }

    const expiresInSeconds = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 3600;
    const refreshToken = typeof json.refresh_token === 'string' && json.refresh_token.length > 0 ? json.refresh_token : null;
    const scopes = typeof json.scope === 'string' ? json.scope.split(' ') : undefined;

    return {
      accessToken: json.access_token,
      expiresInSeconds,
      refreshToken,
      refreshTokenExpiresInSeconds: null,
      scopes,
      tokenType: json.token_type || 'Bearer',
    };
  }

  async revokeToken(params: RevokeTokenParams): Promise<RevokeTokenResult> {
    if (!params.token) {
      throw new OAuthProviderPayloadError('Token revocation requires a valid token.');
    }

    const bodyParams = new URLSearchParams();
    bodyParams.set('token', params.token);

    const res = await this.customFetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: bodyParams.toString(),
    });

    if (res.status === 200) {
      return {
        confirmed: true,
        supported: true,
        statusCode: 200,
      };
    }

    const errText = await res.text().catch(() => '');
    return {
      confirmed: false,
      supported: true,
      statusCode: res.status,
      rawResponse: errText.slice(0, 200),
    };
  }
}
