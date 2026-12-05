import type {
  SocialAccount,
  SocialAccountStatus,
  CreateSocialAccountInput,
  UpdateSocialAccountInput,
  OAuthCredentialRecord,
  InsertCredentialInput,
  CredentialStatus,
  RevocationReconciliationRecord,
  InsertRevocationReconciliationInput,
  SocialPlatform,
  QuarantineReasonCode,
  SocialAccountSummary,
} from '@infloura/schemas';

export interface ListSocialAccountsOptions {
  status?: string;
  provider?: string;
  limit?: number;
  offset?: number;
}

export interface FencedRefreshLeaseRef {
  credentialId: string;
  workspaceId: string;
  heldLeaseToken: string;
  expectedLeaseEpoch: number;
  expectedVersion: number;
}

export type RefreshLeaseAcquisitionResult =
  | {
      acquired: true;
      credential: OAuthCredentialRecord;
      provider: SocialPlatform;
      leaseToken: string;
      leaseEpoch: number;
      version: number;
      leaseExpiresAt: string;
    }
  | {
      acquired: false;
      reason: 'NOT_FOUND' | 'NOT_ELIGIBLE_OR_ALREADY_LEASED' | 'NO_REFRESH_TOKEN';
    };

export interface CommitRefreshedTokensInput extends FencedRefreshLeaseRef {
  keyVersion: number;
  encryptedAccessToken: string;
  accessTokenIv: string;
  accessTokenTag: string;
  encryptedRefreshToken?: string | null | undefined;
  refreshTokenIv?: string | null | undefined;
  refreshTokenTag?: string | null | undefined;
  tokenExpiresAt: string;
  nowMs?: number | undefined;
}

export type CommitRefreshedTokensResult =
  | {
      committed: true;
      credential: OAuthCredentialRecord;
    }
  | {
      committed: false;
      reason:
        | 'SUPERSEDED_BY_RECONNECT'
        | 'SUPERSEDED_BY_REVOCATION'
        | 'STALE_WORKER_SUPERSEDED_BY_SUCCESSOR'
        | 'LEASE_EXPIRED_UNCLAIMED';
    };

export interface MarkRefreshDesyncQuarantineInput extends FencedRefreshLeaseRef {
  quarantineReason: QuarantineReasonCode;
}

export type RevocationLeaseAcquisitionResult =
  | {
      acquired: true;
      credential: OAuthCredentialRecord;
      provider: SocialPlatform;
      leaseToken: string;
      leaseEpoch: number;
      version: number;
      leaseExpiresAt: string;
    }
  | {
      acquired: false;
      reason: 'NOT_FOUND' | 'NOT_ELIGIBLE_OR_ALREADY_LEASED';
    };

export interface CompleteRevocationInput {
  credentialId: string;
  workspaceId: string;
  heldLeaseToken: string;
  expectedLeaseEpoch: number;
  expectedVersion: number;
  providerStatus:
    | 'REVOKED_AT_PROVIDER'
    | 'ALREADY_INVALID_OR_REVOKED'
    | 'PROVIDER_REVOCATION_UNSUPPORTED';
  providerRevocationSupported: boolean;
  remoteRevoked: boolean;
  tokenRemainsActiveUntilExpiry: boolean;
  nowMs?: number | undefined;
}

export interface ScheduleRevocationRetryInput {
  credentialId: string;
  workspaceId: string;
  heldLeaseToken: string;
  expectedLeaseEpoch: number;
  expectedVersion: number;
  nextAttemptAt: string | null;
  exhausted: boolean;
  quarantineReasonCode: QuarantineReasonCode | null;
  providerRevocationSupported: boolean;
  errorCodeSummary: string;
}

export type InitiateRevocationResult =
  | { state: 'ACCOUNT_NOT_FOUND' }
  | { state: 'NO_CREDENTIAL'; provider: SocialPlatform }
  | { state: 'ALREADY_REVOKED'; credentialId: string; provider: SocialPlatform }
  | { state: 'PENDING_REVOCATION'; credentialId: string; provider: SocialPlatform }
  | { state: 'INITIATED'; credentialId: string; provider: SocialPlatform; targetVersion: number };

export type RearmRevocationResult =
  | { rearmed: true; credentialId: string; provider: SocialPlatform; version: number }
  | { rearmed: false; reason: 'ACCOUNT_NOT_FOUND' | 'CREDENTIAL_NOT_FOUND' | 'NOT_PENDING_REVOCATION' };

export interface ISocialAccountRepository {
  createAccount(input: CreateSocialAccountInput): Promise<SocialAccount>;
  getById(id: string, workspaceId: string): Promise<SocialAccount | null>;
  getByProviderAccountId(
    provider: string,
    providerAccountId: string,
    workspaceId: string
  ): Promise<SocialAccount | null>;
  listByWorkspace(
    workspaceId: string,
    options?: ListSocialAccountsOptions
  ): Promise<SocialAccount[]>;
  updateAccount(
    id: string,
    workspaceId: string,
    updates: UpdateSocialAccountInput
  ): Promise<SocialAccount>;
  deleteAccount(id: string, workspaceId: string): Promise<boolean>;
}

export interface ICredentialVaultRepository {
  insertCredential(input: InsertCredentialInput): Promise<OAuthCredentialRecord>;
  getBySocialAccountId(
    socialAccountId: string,
    workspaceId: string
  ): Promise<OAuthCredentialRecord | null>;
  getById(id: string, workspaceId: string): Promise<OAuthCredentialRecord | null>;
  updateStatus(
    id: string,
    workspaceId: string,
    status: CredentialStatus,
    expectedVersion: number
  ): Promise<boolean>;
  deleteCredential(id: string, workspaceId: string): Promise<boolean>;

  // Revocation Reconciliations (Permanent Audit Log)
  inscribeRevocationReconciliation(
    input: InsertRevocationReconciliationInput
  ): Promise<RevocationReconciliationRecord>;
  listRevocationReconciliations(
    workspaceId: string,
    credentialId?: string
  ): Promise<RevocationReconciliationRecord[]>;

  // Phase 4 Lifecycle, Lease Fencing & Account Management
  listDueForRefresh(params: {
    refreshBeforeIso: string;
    nowIso?: string | undefined;
    limit?: number | undefined;
  }): Promise<Array<{ credential: OAuthCredentialRecord; provider: SocialPlatform }>>;
  sweepExpiredRefreshlessCredentials(params?: {
    nowIso?: string | undefined;
    limit?: number | undefined;
  }): Promise<number>;
  acquireRefreshLease(params: {
    credentialId: string;
    workspaceId: string;
    leaseDurationMs: number;
    nowMs?: number | undefined;
  }): Promise<RefreshLeaseAcquisitionResult>;
  commitRefreshedTokens(input: CommitRefreshedTokensInput): Promise<CommitRefreshedTokensResult>;
  markRefreshDesyncQuarantine(
    input: MarkRefreshDesyncQuarantineInput
  ): Promise<{ transitioned: boolean }>;
  releaseRefreshLeaseToActive(input: FencedRefreshLeaseRef): Promise<{ released: boolean }>;
  markCredentialExpiredOnInvalidGrant(
    input: FencedRefreshLeaseRef
  ): Promise<{ transitioned: boolean }>;

  initiateRevocation(input: {
    accountId: string;
    workspaceId: string;
    actorId: string;
  }): Promise<InitiateRevocationResult>;
  rearmRevocationRetry(input: {
    accountId: string;
    workspaceId: string;
  }): Promise<RearmRevocationResult>;
  listDueForRevocation(params: {
    nowIso?: string | undefined;
    maxAttempts: number;
    limit?: number | undefined;
  }): Promise<Array<{ credential: OAuthCredentialRecord; provider: SocialPlatform }>>;
  acquireRevocationLease(params: {
    credentialId: string;
    workspaceId: string;
    leaseDurationMs: number;
    maxAttempts: number;
    nowMs?: number | undefined;
  }): Promise<RevocationLeaseAcquisitionResult>;
  completeRevocationCAS(input: CompleteRevocationInput): Promise<{ finalized: boolean }>;
  scheduleRevocationRetryOrExhaust(
    input: ScheduleRevocationRetryInput
  ): Promise<{ updated: boolean; exhausted: boolean }>;
  listAccountSummariesByWorkspace(
    workspaceId: string,
    filters?: { provider?: SocialPlatform | undefined; status?: SocialAccountStatus | undefined }
  ): Promise<SocialAccountSummary[]>;
}
