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

export interface InstagramOAuthClientOptions {
  metaGraphApiVersion?: string;
  customFetch?: typeof fetch;
}

export class InstagramOAuthClient implements IOAuthProviderClient {
  public readonly platform = 'INSTAGRAM_BUSINESS' as const;
  private readonly metaGraphApiVersion: string;
  private readonly customFetch: typeof fetch;

  constructor(options?: InstagramOAuthClientOptions) {
    this.metaGraphApiVersion = options?.metaGraphApiVersion || process.env.META_GRAPH_API_VERSION || 'v27.0';
    this.customFetch = options?.customFetch || fetch;
  }

  getAuthorizationUrl(params: {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge?: string | undefined;
    scopes?: string[] | undefined;
  }): string {
    const scopes = params.scopes && params.scopes.length > 0
      ? params.scopes
      : ['instagram_business_basic'];

    const url = new URL('https://www.instagram.com/oauth/authorize');
    url.searchParams.set('client_id', params.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scopes.join(','));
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
    // Step 1: Exchange authorization code for short-lived access token
    const bodyParams = new URLSearchParams();
    bodyParams.set('client_id', params.clientId);
    bodyParams.set('client_secret', params.clientSecret);
    bodyParams.set('grant_type', 'authorization_code');
    bodyParams.set('redirect_uri', params.redirectUri);
    bodyParams.set('code', params.code);

    const step1Res = await this.customFetch('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
      },
      body: bodyParams.toString(),
    });

    if (!step1Res.ok) {
      const errText = await step1Res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`Instagram short-lived token exchange failed with status ${step1Res.status}: ${errText.slice(0, 120)}`);
    }

    const step1Json = (await step1Res.json()) as any;
    if (!step1Json || typeof step1Json !== 'object') {
      throw new OAuthProviderPayloadError('Instagram short-lived token response returned non-object');
    }

    let record: any;
    if (Array.isArray(step1Json.data)) {
      if (step1Json.data.length === 0) {
        throw new OAuthProviderPayloadError("Instagram response returned empty 'data' array: no professional account available");
      }
      if (step1Json.data.length > 1) {
        throw new OAuthProviderPayloadError(`Instagram response returned multiple account records in 'data' array (found ${step1Json.data.length}): ambiguous account connection rejected`);
      }
      record = step1Json.data[0];
    } else {
      record = step1Json;
    }

    const shortLivedToken = record.access_token;
    if (!shortLivedToken || typeof shortLivedToken !== 'string') {
      throw new OAuthProviderPayloadError('Instagram token response missing access_token');
    }

    // Step 2: Exchange short-lived token for long-lived 60-day token (unversioned path /access_token)
    const longLivedUrl = new URL('https://graph.instagram.com/access_token');
    longLivedUrl.searchParams.set('grant_type', 'ig_exchange_token');
    longLivedUrl.searchParams.set('client_secret', params.clientSecret);
    longLivedUrl.searchParams.set('access_token', shortLivedToken);

    const step2Res = await this.customFetch(longLivedUrl.toString(), {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
      },
    });

    if (!step2Res.ok) {
      const errText = await step2Res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`Instagram long-lived token exchange failed with status ${step2Res.status}: ${errText.slice(0, 120)}`);
    }

    const step2Json = (await step2Res.json()) as any;
    if (!step2Json || typeof step2Json !== 'object') {
      throw new OAuthProviderPayloadError('Instagram long-lived token response returned non-object');
    }

    const longLivedToken = step2Json.access_token;
    if (!longLivedToken || typeof longLivedToken !== 'string') {
      throw new OAuthProviderPayloadError('Instagram long-lived token response missing access_token');
    }

    const expiresInSeconds = typeof step2Json.expires_in === 'number' && step2Json.expires_in > 0
      ? step2Json.expires_in
      : 5184000;

    return {
      accessToken: longLivedToken,
      expiresInSeconds,
      refreshToken: null, // Instagram Login does not issue refresh tokens
      refreshTokenExpiresInSeconds: null,
      tokenType: step2Json.token_type || 'bearer',
      scopes: ['instagram_business_basic'],
    };
  }

  async fetchProfileIdentity(accessToken: string): Promise<OAuthProfileIdentity> {
    const profileUrl = new URL(`https://graph.instagram.com/${this.metaGraphApiVersion}/me`);
    profileUrl.searchParams.set('fields', 'user_id,username,account_type');
    profileUrl.searchParams.set('access_token', accessToken);

    const res = await this.customFetch(profileUrl.toString(), {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`Instagram profile identity lookup failed with status ${res.status}: ${errText.slice(0, 120)}`);
    }

    const json = (await res.json()) as any;
    if (!json || typeof json !== 'object') {
      throw new OAuthProviderPayloadError('Instagram profile lookup returned non-object');
    }

    let record: any;
    if (Array.isArray(json.data)) {
      if (json.data.length === 0) {
        throw new OAuthProviderPayloadError("Instagram profile lookup returned empty 'data' array");
      }
      if (json.data.length > 1) {
        throw new OAuthProviderPayloadError(`Instagram profile lookup returned multiple account records in 'data' array (found ${json.data.length})`);
      }
      record = json.data[0];
    } else {
      record = json;
    }

    // Require professional user_id. NEVER substitute app-scoped id!
    const userId = record.user_id ? String(record.user_id) : null;
    if (!userId || userId.length === 0) {
      throw new OAuthProviderPayloadError("Instagram profile response missing professional 'user_id'. App-scoped id cannot be substituted.");
    }

    const username = record.username ? String(record.username) : null;

    return {
      accountReference: userId,
      accountName: username,
      rawPayload: json,
    };
  }

  async refreshTokens(params: RefreshTokensParams): Promise<TokenRefreshResult> {
    const tokenToRefresh = params.accessToken || params.refreshToken;
    if (!tokenToRefresh) {
      throw new OAuthProviderPayloadError('Instagram token refresh requires long-lived access_token.');
    }

    const refreshUrl = new URL('https://graph.instagram.com/refresh_access_token');
    refreshUrl.searchParams.set('grant_type', 'ig_refresh_token');
    refreshUrl.searchParams.set('access_token', tokenToRefresh);

    const res = await this.customFetch(refreshUrl.toString(), {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthProviderPayloadError(`Instagram token refresh failed with status ${res.status}: ${errText.slice(0, 120)}`);
    }

    const json = (await res.json()) as any;
    if (!json || typeof json !== 'object' || !json.access_token) {
      throw new OAuthProviderPayloadError('Instagram token refresh returned invalid payload.');
    }

    const expiresInSeconds = typeof json.expires_in === 'number' && json.expires_in > 0
      ? json.expires_in
      : 5184000;

    return {
      accessToken: json.access_token,
      expiresInSeconds,
      refreshToken: null,
      refreshTokenExpiresInSeconds: null,
      tokenType: json.token_type || 'bearer',
    };
  }

  async revokeToken(_params: RevokeTokenParams): Promise<RevokeTokenResult> {
    // Meta Graph API does not provide a programmatic user token revocation endpoint.
    // Disconnect requires manual member action in Instagram Settings / Accounts Center.
    return {
      confirmed: false,
      supported: false,
      manualActionRequired: true,
    };
  }
}
