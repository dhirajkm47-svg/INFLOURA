import crypto from 'node:crypto';
import type {
  OAuthPlatform,
  IOAuthFlowSessionRepository,
  IOAuthCredentialRepository,
  OAuthVaultCredentialRow,
} from '@infloura/database';
import {
  VaultCipher,
  buildVaultTokenAad,
  buildPkceVerifierAad,
  zeroBuffer,
} from '../crypto/index.js';
import type { IOAuthProviderClient } from './provider-client.interface.js';

export class OAuthVaultInvalidStateError extends Error {
  public readonly code = 'INVALID_OAUTH_STATE_FORMAT';
  constructor(message: string) {
    super(message);
    this.name = 'OAuthVaultInvalidStateError';
  }
}

export class MissingOrInvalidTransactionCookieError extends Error {
  public readonly code = 'MISSING_OR_INVALID_TRANSACTION_COOKIE';
  constructor() {
    super('Missing or invalid OAuth transaction-binding cookie.');
    this.name = 'MissingOrInvalidTransactionCookieError';
  }
}

export class OAuthSecurityBreachError extends Error {
  public readonly code = 'OAUTH_SECURITY_BREACH';
  constructor(message = 'OAuth state expired, already consumed, or cookie hash mismatch.') {
    super(message);
    this.name = 'OAuthSecurityBreachError';
  }
}

export class OAuthProviderNormalizedError extends Error {
  public readonly httpStatus: number;
  public readonly normalizedCode: string;
  public readonly providerError: string;
  public readonly sanitizedDescription: string | null;

  constructor(params: {
    normalizedCode: string;
    message: string;
    httpStatus: number;
    providerError: string;
    sanitizedDescription: string | null;
  }) {
    super(params.message);
    this.name = 'OAuthProviderNormalizedError';
    this.httpStatus = params.httpStatus;
    this.normalizedCode = params.normalizedCode;
    this.providerError = params.providerError;
    this.sanitizedDescription = params.sanitizedDescription;
  }
}

const EXACT_STATE_REGEX = /^[a-zA-Z0-9_-]{43}$/;

export function validateExactOAuthState(rawQueryState: unknown): string {
  if (typeof rawQueryState !== 'string') {
    throw new OAuthVaultInvalidStateError('Invalid OAuth state: state parameter must be a single string.');
  }
  if (Array.isArray(rawQueryState)) {
    throw new OAuthVaultInvalidStateError('Invalid OAuth state: duplicate state query parameters are forbidden.');
  }
  if (rawQueryState.length !== 43) {
    throw new OAuthVaultInvalidStateError(
      `Invalid OAuth state length: expected exactly 43 characters, received ${rawQueryState.length}.`
    );
  }
  if (!EXACT_STATE_REGEX.test(rawQueryState)) {
    throw new OAuthVaultInvalidStateError('Invalid OAuth state: state contains invalid characters or whitespace.');
  }
  return rawQueryState;
}

export function sanitizeErrorDescription(rawDesc: unknown): string | null {
  if (typeof rawDesc !== 'string' || rawDesc.trim().length === 0) return null;
  // Allow only alphanumeric, spaces, and basic safe punctuation; truncate to 120 chars
  const sanitized = rawDesc.replace(/[^a-zA-Z0-9 .,_'-]/g, '').trim().slice(0, 120);
  return sanitized.length > 0 ? sanitized : null;
}

export function normalizeProviderError(rawError: string, rawDesc?: unknown): OAuthProviderNormalizedError {
  const sanitizedDesc = sanitizeErrorDescription(rawDesc);
  const errKey = rawError.trim().toLowerCase();

  switch (errKey) {
    case 'access_denied':
      return new OAuthProviderNormalizedError({
        normalizedCode: 'OAUTH_ACCESS_DENIED',
        message: 'User or provider denied authorization.',
        httpStatus: 400,
        providerError: rawError,
        sanitizedDescription: sanitizedDesc,
      });
    case 'invalid_request':
      return new OAuthProviderNormalizedError({
        normalizedCode: 'OAUTH_INVALID_REQUEST',
        message: 'The authorization request was malformed or missing parameters.',
        httpStatus: 400,
        providerError: rawError,
        sanitizedDescription: sanitizedDesc,
      });
    case 'unauthorized_client':
      return new OAuthProviderNormalizedError({
        normalizedCode: 'OAUTH_UNAUTHORIZED_CLIENT',
        message: 'The client is not authorized to request an authorization code using this method.',
        httpStatus: 400,
        providerError: rawError,
        sanitizedDescription: sanitizedDesc,
      });
    case 'unsupported_response_type':
      return new OAuthProviderNormalizedError({
        normalizedCode: 'OAUTH_UNSUPPORTED_RESPONSE_TYPE',
        message: 'The authorization server does not support this response type.',
        httpStatus: 400,
        providerError: rawError,
        sanitizedDescription: sanitizedDesc,
      });
    case 'invalid_scope':
      return new OAuthProviderNormalizedError({
        normalizedCode: 'OAUTH_INVALID_SCOPE',
        message: 'The requested scope is invalid, unknown, or malformed.',
        httpStatus: 400,
        providerError: rawError,
        sanitizedDescription: sanitizedDesc,
      });
    case 'server_error':
      return new OAuthProviderNormalizedError({
        normalizedCode: 'OAUTH_PROVIDER_SERVER_ERROR',
        message: 'The authorization server encountered an unexpected error.',
        httpStatus: 502,
        providerError: rawError,
        sanitizedDescription: sanitizedDesc,
      });
    case 'temporarily_unavailable':
      return new OAuthProviderNormalizedError({
        normalizedCode: 'OAUTH_PROVIDER_TEMPORARILY_UNAVAILABLE',
        message: 'The authorization server is temporarily unavailable.',
        httpStatus: 503,
        providerError: rawError,
        sanitizedDescription: sanitizedDesc,
      });
    default:
      return new OAuthProviderNormalizedError({
        normalizedCode: 'OAUTH_UNKNOWN_PROVIDER_ERROR',
        message: 'The provider returned an unrecognized authorization error.',
        httpStatus: 400,
        providerError: rawError,
        sanitizedDescription: sanitizedDesc,
      });
  }
}

export interface InitiateAuthorizationParams {
  workspaceId: string;
  principalSubject: string;
  platform: OAuthPlatform;
  redirectUri: string;
  clientId: string;
  scopes?: string[];
  now?: string;
}

export interface InitiateAuthorizationResult {
  authorizationUrl: string;
  cookieName: string;
  cookieValue: string;
  flowKey: string;
  stateToken: string;
}

export interface ProcessCallbackParams {
  platform: OAuthPlatform;
  rawQueryState: unknown;
  rawQueryCode?: unknown;
  rawQueryError?: unknown;
  rawQueryErrorDescription?: unknown;
  incomingCookies: Record<string, string | undefined>;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  now?: string;
}

export interface ProcessCallbackResult {
  success: boolean;
  credential?: OAuthVaultCredentialRow;
  clearCookieName: string;
}

export class OAuthVaultService {
  private readonly providerClients = new Map<OAuthPlatform, IOAuthProviderClient>();

  constructor(
    private readonly flowSessionRepo: IOAuthFlowSessionRepository,
    private readonly credentialRepo: IOAuthCredentialRepository,
    private readonly vaultCipher: VaultCipher
  ) {}

  registerProviderClient(client: IOAuthProviderClient): void {
    this.providerClients.set(client.platform, client);
  }

  getProviderClient(platform: OAuthPlatform): IOAuthProviderClient {
    const client = this.providerClients.get(platform);
    if (!client) {
      throw new Error(`Unsupported OAuth platform: ${platform}`);
    }
    return client;
  }

  initiateAuthorizationFlow(params: InitiateAuthorizationParams): InitiateAuthorizationResult {
    const now = params.now || new Date().toISOString();
    const activeKeyVersion = this.vaultCipher.getDefaultKeyVersion();
    const providerClient = this.getProviderClient(params.platform);

    // 1. Generate 32 bytes cryptographically secure random base64url state (exactly 43 chars)
    const stateToken = crypto.randomBytes(32).toString('base64url');

    // 2. Generate per-flow transaction cookie secret (32 bytes base64url)
    const rawCookieSecret = crypto.randomBytes(32).toString('base64url');
    const flowCookieSuffix = crypto.createHash('sha256').update(stateToken).digest('hex');
    const cookieName = `__Host-infloura_oauth_${flowCookieSuffix}`;
    const sessionCookieHash = crypto.createHash('sha256').update(rawCookieSecret).digest('hex');

    // 3. 10-minute expiry
    const baseTimeMs = new Date(now).getTime();
    const expiresAt = new Date(baseTimeMs + 600 * 1000).toISOString();

    // 4. PKCE setup for supported platforms (YouTube)
    let codeChallenge: string | undefined;
    let encryptedCodeVerifier: string | null = null;
    let codeVerifierIv: string | null = null;
    let codeVerifierAuthTag: string | null = null;

    if (params.platform === 'YOUTUBE') {
      const codeVerifier = crypto.randomBytes(64).toString('base64url');
      codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

      const pkceAad = buildPkceVerifierAad({
        workspaceId: params.workspaceId,
        platform: params.platform,
        stateToken,
        principalSubject: params.principalSubject,
        keyVersion: activeKeyVersion,
      });

      const verifierBundle = this.vaultCipher.encrypt(codeVerifier, pkceAad, activeKeyVersion);
      encryptedCodeVerifier = verifierBundle.ciphertext;
      codeVerifierIv = verifierBundle.iv;
      codeVerifierAuthTag = verifierBundle.authTag;
    }

    // 5. Atomic Quota Check & Flow Session Creation in SQLite
    this.flowSessionRepo.createSessionWithAtomicQuota({
      stateToken,
      workspaceId: params.workspaceId,
      principalSubject: params.principalSubject,
      platform: params.platform,
      redirectUri: params.redirectUri,
      encryptedCodeVerifier,
      codeVerifierIv,
      codeVerifierAuthTag,
      keyVersion: activeKeyVersion,
      expectedScopes: params.scopes || [],
      sessionCookieHash,
      expiresAt,
      now,
    });

    // 6. Build Provider Authorization URL
    const authorizationUrl = providerClient.getAuthorizationUrl({
      clientId: params.clientId,
      redirectUri: params.redirectUri,
      state: stateToken,
      codeChallenge,
      scopes: params.scopes,
    });

    return {
      authorizationUrl,
      cookieName,
      cookieValue: rawCookieSecret,
      flowKey: flowCookieSuffix,
      stateToken,
    };
  }

  async processCallback(params: ProcessCallbackParams): Promise<ProcessCallbackResult> {
    const now = params.now || new Date().toISOString();
    const providerClient = this.getProviderClient(params.platform);

    // 1. Non-normalizing exact state validation
    const validatedState = validateExactOAuthState(params.rawQueryState);

    // 2. Derive per-flow cookie name
    const flowCookieSuffix = crypto.createHash('sha256').update(validatedState).digest('hex');
    const cookieName = `__Host-infloura_oauth_${flowCookieSuffix}`;

    // 3. Extract and validate transaction-binding cookie
    const cookieSecret = params.incomingCookies[cookieName];
    if (!cookieSecret || typeof cookieSecret !== 'string' || cookieSecret.trim().length === 0) {
      throw new MissingOrInvalidTransactionCookieError();
    }
    const sessionCookieHash = crypto.createHash('sha256').update(cookieSecret).digest('hex');

    // 4. Handle Provider Denial / Error Parameter
    if (params.rawQueryError !== undefined && params.rawQueryError !== null) {
      const rawErrorStr = String(params.rawQueryError);
      // Consume state atomically to prevent replay
      const consumed = await this.flowSessionRepo.consumeSessionForDenial({
        stateToken: validatedState,
        sessionCookieHash,
        platform: params.platform,
        now,
      });

      if (!consumed) {
        throw new OAuthSecurityBreachError();
      }

      throw normalizeProviderError(rawErrorStr, params.rawQueryErrorDescription);
    }

    // 5. Require code for successful exchange
    if (!params.rawQueryCode || typeof params.rawQueryCode !== 'string' || params.rawQueryCode.trim().length === 0) {
      throw new Error('OAuth callback request missing valid code parameter.');
    }
    const code = params.rawQueryCode;

    // 6. Stage 1: Atomic State Consumption in SQLite (<2ms)
    const claimedSession = await this.flowSessionRepo.claimAndConsumeSession({
      stateToken: validatedState,
      sessionCookieHash,
      platform: params.platform,
      now,
    });

    if (!claimedSession) {
      throw new OAuthSecurityBreachError();
    }

    // 7. Stage 1.5: Decrypt PKCE verifier if present
    let decryptedCodeVerifier: string | undefined;
    if (claimedSession.encryptedCodeVerifier) {
      const pkceAad = buildPkceVerifierAad({
        workspaceId: claimedSession.workspaceId,
        platform: claimedSession.platform,
        stateToken: claimedSession.stateToken,
        principalSubject: claimedSession.principalSubject,
        keyVersion: claimedSession.keyVersion,
      });

      let verifierBuf: Buffer | null = null;
      try {
        verifierBuf = this.vaultCipher.decrypt(
          {
            ciphertext: claimedSession.encryptedCodeVerifier,
            iv: claimedSession.codeVerifierIv!,
            authTag: claimedSession.codeVerifierAuthTag!,
            keyVersion: claimedSession.keyVersion,
          },
          pkceAad
        );
        decryptedCodeVerifier = verifierBuf.toString('utf8');
      } finally {
        if (verifierBuf) {
          zeroBuffer(verifierBuf);
        }
      }
    }

    // 8. Stage 2: External HTTP Token Exchange (OUTSIDE ALL SQLITE LOCKS)
    const tokens = await providerClient.exchangeCodeForTokens({
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      redirectUri: params.redirectUri,
      code,
      codeVerifier: decryptedCodeVerifier,
    });

    // Fetch account profile identity
    const identity = await providerClient.fetchProfileIdentity(tokens.accessToken);

    // 9. Stage 3: Atomic Credential Persistence & Refresh-Token Re-Encryption
    const credential = await this.credentialRepo.upsertCredentialWithPreservation(
      {
        workspaceId: claimedSession.workspaceId,
        platform: params.platform,
        accountReference: identity.accountReference,
        accountName: identity.accountName,
        authType: 'OAUTH_2_CODE',
        freshAccessToken: tokens.accessToken,
        freshRefreshToken: tokens.refreshToken,
        expiresInSeconds: tokens.expiresInSeconds,
        refreshTokenExpiresInSeconds: tokens.refreshTokenExpiresInSeconds,
        scopes: tokens.scopes,
        now,
      },
      {
        cipher: this.vaultCipher,
        buildAad: buildVaultTokenAad,
        zeroBuffer,
      }
    );

    return {
      success: true,
      credential,
      clearCookieName: cookieName,
    };
  }
}
