import type { OAuthPlatform, OAuthVaultCredentialRow, OAuthCredentialStatus } from '../schema/oauth.js';

export type ClockFn = () => string;

export interface UpsertCredentialParams {
  workspaceId: string;
  platform: OAuthPlatform;
  accountReference: string;
  accountName: string | null;
  authType: 'OAUTH_2_CODE' | 'OAUTH_2_EXCHANGE';
  freshAccessToken: string;
  freshRefreshToken: string | null;
  expiresInSeconds: number;
  refreshTokenExpiresInSeconds?: number | null | undefined;
  scopes: string[];
  now: string;
}

export interface CommitRefreshedTokensParams {
  workspaceId: string;
  platform: OAuthPlatform;
  accountReference: string;
  expectedVersion: number;
  workerId: string;
  newEncryptedAccessToken: string;
  newAccessTokenIv: string;
  newAccessTokenAuthTag: string;
  newEncryptedRefreshToken?: string | null;
  newRefreshTokenIv?: string | null;
  newRefreshTokenAuthTag?: string | null;
  newRefreshTokenExpiresAt?: string | null;
  activeKeyVersion: number;
  newExpiresAt: string;
}

export interface AcquireRefreshLeaseResult {
  acquired: boolean;
  credential?: OAuthVaultCredentialRow;
}

export interface IOAuthCredentialRepository {
  upsertCredentialWithPreservation(params: UpsertCredentialParams, options?: any): Promise<OAuthVaultCredentialRow>;
  findByAccount(workspaceId: string, platform: OAuthPlatform, accountReference: string): Promise<OAuthVaultCredentialRow | null>;
  listByWorkspace(workspaceId: string, platform?: OAuthPlatform): Promise<OAuthVaultCredentialRow[]>;
  updateStatus(id: string, status: OAuthCredentialStatus, error?: string): Promise<boolean>;

  acquireRefreshLease(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string,
    workerId: string,
    leaseDurationMs?: number
  ): Promise<AcquireRefreshLeaseResult>;

  releaseRefreshLease(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string,
    workerId: string
  ): Promise<boolean>;

  commitRefreshedTokens(params: CommitRefreshedTokensParams): Promise<boolean>;

  markRevocationPending(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string,
    expectedVersion: number
  ): Promise<{ success: boolean; credential?: OAuthVaultCredentialRow }>;

  markDisconnectedLocal(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string,
    expectedVersion: number
  ): Promise<{ success: boolean; credential?: OAuthVaultCredentialRow }>;

  listCredentialsDueForRefresh(
    platform: OAuthPlatform,
    refreshBeforeTimestamp: string
  ): Promise<OAuthVaultCredentialRow[]>;

  cleanupExpiredTerminalRetention(): Promise<number>;
}
