import type { OAuthPlatform } from '@infloura/database';

export interface OAuthTokens {
  accessToken: string;
  expiresInSeconds: number;
  refreshToken: string | null;
  refreshTokenExpiresInSeconds?: number | null;
  tokenType: string;
  scopes: string[];
}

export interface OAuthProfileIdentity {
  accountReference: string;
  accountName: string | null;
  rawPayload: Record<string, unknown>;
}

export interface RefreshTokensParams {
  clientId: string;
  clientSecret: string;
  refreshToken?: string | null;
  accessToken?: string | null;
}

export interface TokenRefreshResult {
  accessToken: string;
  expiresInSeconds: number;
  refreshToken?: string | null;
  refreshTokenExpiresInSeconds?: number | null;
  scopes?: string[];
  tokenType?: string;
}

export interface RevokeTokenParams {
  token: string;
  tokenTypeHint?: 'refresh_token' | 'access_token';
  clientId?: string;
  clientSecret?: string;
}

export interface RevokeTokenResult {
  confirmed: boolean;
  supported: boolean;
  manualActionRequired?: boolean;
  statusCode?: number;
  rawResponse?: string;
}

export interface IOAuthProviderClient {
  readonly platform: OAuthPlatform;
  getAuthorizationUrl(params: {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge?: string | undefined;
    scopes?: string[] | undefined;
  }): string;

  exchangeCodeForTokens(params: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
    codeVerifier?: string | undefined;
  }): Promise<OAuthTokens>;

  fetchProfileIdentity(accessToken: string): Promise<OAuthProfileIdentity>;

  refreshTokens(params: RefreshTokensParams): Promise<TokenRefreshResult>;

  revokeToken(params: RevokeTokenParams): Promise<RevokeTokenResult>;
}

export class OAuthProviderPayloadError extends Error {
  public readonly code = 'OAUTH_PROVIDER_INVALID_PAYLOAD';

  constructor(message: string) {
    super(`OAuth Provider Payload Error: ${message}`);
    this.name = 'OAuthProviderPayloadError';
  }
}
