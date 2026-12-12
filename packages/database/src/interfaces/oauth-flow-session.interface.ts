import type { OAuthPlatform, OAuthVaultFlowSessionRow } from '../schema/oauth.js';

export class OAuthFlowQuotaExceededError extends Error {
  public readonly code = 'OAUTH_FLOW_QUOTA_EXCEEDED';

  constructor(_limit = 5) {
    super('Maximum concurrent authorization flow limit reached. Please complete or wait for existing flows to expire.');
    this.name = 'OAuthFlowQuotaExceededError';
  }
}

export interface CreateFlowSessionParams {
  stateToken: string;
  workspaceId: string;
  principalSubject: string;
  platform: OAuthPlatform;
  redirectUri: string;
  encryptedCodeVerifier: string | null;
  codeVerifierIv: string | null;
  codeVerifierAuthTag: string | null;
  keyVersion: number;
  expectedScopes: string[];
  sessionCookieHash: string;
  expiresAt: string;
  now: string;
  maxActiveLimit?: number;
}

export interface ClaimFlowSessionParams {
  stateToken: string;
  sessionCookieHash: string;
  platform: OAuthPlatform;
  now: string;
}

export interface ClaimedFlowSession {
  stateToken: string;
  workspaceId: string;
  principalSubject: string;
  platform: OAuthPlatform;
  redirectUri: string;
  encryptedCodeVerifier: string | null;
  codeVerifierIv: string | null;
  codeVerifierAuthTag: string | null;
  keyVersion: number;
  expectedScopes: string[];
}

export interface IOAuthFlowSessionRepository {
  createSessionWithAtomicQuota(params: CreateFlowSessionParams): void;
  claimAndConsumeSession(params: ClaimFlowSessionParams): Promise<ClaimedFlowSession | null>;
  consumeSessionForDenial(params: ClaimFlowSessionParams): Promise<boolean>;
  findSession(stateToken: string): Promise<OAuthVaultFlowSessionRow | null>;
}
