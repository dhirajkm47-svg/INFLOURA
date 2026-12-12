import type { OAuthPlatform, OAuthVaultRevocationJobRow } from '../schema/oauth.js';

export interface EnqueueRevocationJobParams {
  id?: string;
  credentialId: string;
  workspaceId: string;
  platform: OAuthPlatform;
  accountReference: string;
  expectedCredentialVersion: number;
  encryptedTokenToRevoke: string;
  tokenIv: string;
  tokenAuthTag: string;
  tokenKeyVersion: number;
  tokenType: 'REFRESH_TOKEN' | 'ACCESS_TOKEN';
  attempts?: number;
  maxAttempts?: number;
  nextRetryAt?: string;
}

export interface RevocationCompletionResult {
  outcome:
    | 'CREDENTIAL_REVOKED_AND_SCRUBBED'
    | 'RECONNECTED_PRESERVED_JOB_COMPLETED'
    | 'RECONCILIATION_VERSION_MISMATCH_TERMINATED'
    | 'ORPHANED_JOB_COMPLETED_SAFELY';
  jobId: string;
  credentialId: string;
  details?: Record<string, unknown>;
}

export interface IOAuthRevocationJobRepository {
  enqueueJob(params: EnqueueRevocationJobParams): Promise<OAuthVaultRevocationJobRow>;
  claimNextDueJob(workerId: string, leaseDurationMs?: number): Promise<OAuthVaultRevocationJobRow | null>;
  completeJobAtomic(job: OAuthVaultRevocationJobRow, workerId: string): Promise<RevocationCompletionResult>;
  retryJob(job: OAuthVaultRevocationJobRow, workerId: string, nextRetryAt: string, errorMessage: string): Promise<boolean>;
  failTerminalJob(job: OAuthVaultRevocationJobRow, workerId: string, errorMessage: string, retentionDurationDays?: number): Promise<boolean>;
  recoverStrandedJobs(): Promise<number>;
  cleanupExpiredTerminalJobs(): Promise<number>;
  findById(jobId: string): Promise<OAuthVaultRevocationJobRow | null>;
  listByWorkspace(workspaceId: string): Promise<OAuthVaultRevocationJobRow[]>;
}
