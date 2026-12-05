/**
 * INFLOURA — OAuth Provider Configuration & Fail-Closed Factory
 */

import type { SocialPlatform } from '@infloura/schemas';
import { z } from 'zod';
import { StrictBooleanEnvSchema } from '../../web-research/config.js';
import {
  OAuthClientConfigurationError,
  OAuthClientValidationError,
  OAuthMockForbiddenInProductionError,
} from './errors.js';
import type {
  BuildAuthorizationUrlInput,
  ExchangeAuthorizationCodeInput,
  IOAuthPlatformClient,
  OAuthRevocationResult,
  OAuthTokenResult,
  SocialAccountIdentity,
} from './platform-client.interface.js';
import { YouTubeOAuthClient } from './youtube-oauth-client.js';
import { LinkedInOAuthClient } from './linkedin-oauth-client.js';
import { MockOAuthClient, type MockOAuthClientHooks } from './mock-oauth-client.js';

export type OAuthProviderMode = 'auto' | 'live' | 'mock';

const AllowMockOAuthInProdEnvSchema = z.preprocess((v) => {
  if (v === undefined || v === '') return 'false';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return v;
}, StrictBooleanEnvSchema);

const OptionalTrimmedStringSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined),
  z.string().optional()
);

const OAuthProviderModeEnvSchema = z.preprocess(
  (v) => (v === undefined || v === '' ? 'auto' : typeof v === 'string' ? v.trim().toLowerCase() : v),
  z.enum(['auto', 'live', 'mock'])
);

const TimeoutMsEnvSchema = z.preprocess((v) => {
  if (v === undefined || v === '') return 15_000;
  if (typeof v === 'string') return Number(v);
  return v;
}, z.number().finite().positive());

export const OAuthProviderConfigSchema = z.object({
  NODE_ENV: OptionalTrimmedStringSchema,
  INFLOURA_OAUTH_PROVIDER: OAuthProviderModeEnvSchema,
  INFLOURA_ALLOW_MOCK_OAUTH_IN_PROD: AllowMockOAuthInProdEnvSchema,
  GOOGLE_CLIENT_ID: OptionalTrimmedStringSchema,
  GOOGLE_CLIENT_SECRET: OptionalTrimmedStringSchema,
  LINKEDIN_CLIENT_ID: OptionalTrimmedStringSchema,
  LINKEDIN_CLIENT_SECRET: OptionalTrimmedStringSchema,
  OAUTH_HTTP_TIMEOUT_MS: TimeoutMsEnvSchema,
});

export interface OAuthProviderConfig {
  nodeEnv?: string | undefined;
  oauthProviderMode: OAuthProviderMode;
  allowMockOAuthInProd: boolean;
  googleClientId?: string | undefined;
  googleClientSecret?: string | undefined;
  linkedinClientId?: string | undefined;
  linkedinClientSecret?: string | undefined;
  timeoutMs: number;
}

/**
 * Parses and validates OAuth provider environment configuration strictly using Zod + StrictBooleanEnvSchema.
 */
export function loadOAuthProviderConfig(
  env: Record<string, unknown> = process.env
): OAuthProviderConfig {
  const parsed = OAuthProviderConfigSchema.safeParse(env);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}:${i.message}`)
      .join('; ');
    throw new OAuthClientConfigurationError(
      'YOUTUBE',
      'loadOAuthProviderConfig',
      `Invalid OAuth provider configuration: ${issueSummary}`
    );
  }

  return {
    nodeEnv: parsed.data.NODE_ENV,
    oauthProviderMode: parsed.data.INFLOURA_OAUTH_PROVIDER,
    allowMockOAuthInProd: parsed.data.INFLOURA_ALLOW_MOCK_OAUTH_IN_PROD,
    googleClientId: parsed.data.GOOGLE_CLIENT_ID,
    googleClientSecret: parsed.data.GOOGLE_CLIENT_SECRET,
    linkedinClientId: parsed.data.LINKEDIN_CLIENT_ID,
    linkedinClientSecret: parsed.data.LINKEDIN_CLIENT_SECRET,
    timeoutMs: parsed.data.OAUTH_HTTP_TIMEOUT_MS,
  };
}

export interface LiveOAuthPlatformClientOptions {
  provider: SocialPlatform;
  clientId: string;
  clientSecret: string;
  scopes?: ReadonlyArray<string> | undefined;
  timeoutMs?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
}

/**
 * Unified live provider client facade delegating to YouTubeOAuthClient or LinkedInOAuthClient.
 */
export class LiveOAuthPlatformClient implements IOAuthPlatformClient {
  public readonly provider: SocialPlatform;
  public readonly isMock = false as const;
  private readonly delegate: YouTubeOAuthClient | LinkedInOAuthClient;

  constructor(options: LiveOAuthPlatformClientOptions) {
    if (options.provider === 'YOUTUBE') {
      this.provider = 'YOUTUBE';
      this.delegate = new YouTubeOAuthClient({
        clientId: options.clientId,
        clientSecret: options.clientSecret,
        scopes: options.scopes,
        timeoutMs: options.timeoutMs,
        fetchImpl: options.fetchImpl,
      });
      return;
    }

    if (options.provider === 'LINKEDIN') {
      this.provider = 'LINKEDIN';
      this.delegate = new LinkedInOAuthClient({
        clientId: options.clientId,
        clientSecret: options.clientSecret,
        scopes: options.scopes,
        timeoutMs: options.timeoutMs,
        fetchImpl: options.fetchImpl,
      });
      return;
    }

    throw new OAuthClientValidationError(
      'YOUTUBE',
      'LiveOAuthPlatformClient',
      `Unsupported OAuth provider "${String(options.provider)}".`
    );
  }

  public unwrap(): YouTubeOAuthClient | LinkedInOAuthClient {
    return this.delegate;
  }

  public buildAuthorizationUrl(input: BuildAuthorizationUrlInput): string {
    return this.delegate.buildAuthorizationUrl(input);
  }

  public exchangeAuthorizationCode(
    input: ExchangeAuthorizationCodeInput,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult> {
    return this.delegate.exchangeAuthorizationCode(input, abortSignal);
  }

  public resolveIdentity(
    accessToken: string,
    abortSignal?: AbortSignal
  ): Promise<SocialAccountIdentity> {
    return this.delegate.resolveIdentity(accessToken, abortSignal);
  }

  public refreshAccessToken(
    refreshToken: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthTokenResult> {
    return this.delegate.refreshAccessToken(refreshToken, abortSignal);
  }

  public revokeToken(
    token: string,
    abortSignal?: AbortSignal
  ): Promise<OAuthRevocationResult> {
    return this.delegate.revokeToken(token, abortSignal);
  }
}

export interface CreateOAuthPlatformClientOptions {
  config?: Partial<OAuthProviderConfig> | undefined;
  env?: Record<string, unknown> | undefined;
  fetchImpl?: typeof fetch | undefined;
  youtubeScopes?: ReadonlyArray<string> | undefined;
  linkedinScopes?: ReadonlyArray<string> | undefined;
  mockHooks?: MockOAuthClientHooks | undefined;
}

/**
 * Factory resolving live or mock IOAuthPlatformClient with strict fail-closed production invariants.
 */
export function createOAuthPlatformClient(
  provider: SocialPlatform,
  options: CreateOAuthPlatformClientOptions = {}
): IOAuthPlatformClient {
  if (provider !== 'YOUTUBE' && provider !== 'LINKEDIN') {
    throw new OAuthClientValidationError(
      'YOUTUBE',
      'createOAuthPlatformClient',
      `Unsupported social platform "${String(provider)}".`
    );
  }

  const baseConfig = options.env
    ? loadOAuthProviderConfig(options.env)
    : options.config
      ? {
          nodeEnv: undefined,
          oauthProviderMode: 'auto' as OAuthProviderMode,
          allowMockOAuthInProd: false,
          timeoutMs: 15_000,
          ...options.config,
        }
      : loadOAuthProviderConfig(process.env);

  const effectiveConfig: OAuthProviderConfig = {
    ...baseConfig,
    ...(options.config ?? {}),
  };

  // Production status honors both injected config/server nodeEnv and live process.env.NODE_ENV.
  const isProduction =
    effectiveConfig.nodeEnv === 'production' || process.env.NODE_ENV === 'production';

  const mode = effectiveConfig.oauthProviderMode;

  if (mode === 'mock') {
    if (isProduction && !effectiveConfig.allowMockOAuthInProd) {
      throw new OAuthMockForbiddenInProductionError(provider, 'createOAuthPlatformClient');
    }
    return new MockOAuthClient({
      provider,
      scopes: provider === 'YOUTUBE' ? options.youtubeScopes : options.linkedinScopes,
      hooks: options.mockHooks,
    });
  }

  const clientId =
    provider === 'YOUTUBE' ? effectiveConfig.googleClientId : effectiveConfig.linkedinClientId;
  const clientSecret =
    provider === 'YOUTUBE'
      ? effectiveConfig.googleClientSecret
      : effectiveConfig.linkedinClientSecret;

  const hasClientId = typeof clientId === 'string' && clientId.trim().length > 0;
  const hasClientSecret = typeof clientSecret === 'string' && clientSecret.trim().length > 0;

  if (isProduction || mode === 'live') {
    if (!hasClientId || !hasClientSecret) {
      throw new OAuthClientConfigurationError(
        provider,
        'createOAuthPlatformClient',
        `${provider} live OAuth client requires both clientId and clientSecret${
          isProduction ? ' in production mode' : ''
        }.`
      );
    }

    return new LiveOAuthPlatformClient({
      provider,
      clientId: clientId!,
      clientSecret: clientSecret!,
      scopes: provider === 'YOUTUBE' ? options.youtubeScopes : options.linkedinScopes,
      timeoutMs: effectiveConfig.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
  }

  // Non-production 'auto' mode uses live client when both credentials exist, otherwise deterministic mock.
  if (hasClientId && hasClientSecret) {
    return new LiveOAuthPlatformClient({
      provider,
      clientId: clientId!,
      clientSecret: clientSecret!,
      scopes: provider === 'YOUTUBE' ? options.youtubeScopes : options.linkedinScopes,
      timeoutMs: effectiveConfig.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
  }

  return new MockOAuthClient({
    provider,
    scopes: provider === 'YOUTUBE' ? options.youtubeScopes : options.linkedinScopes,
    hooks: options.mockHooks,
  });
}
