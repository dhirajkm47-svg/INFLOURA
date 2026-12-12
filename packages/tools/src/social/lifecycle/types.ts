/**
 * INFLOURA — Step 5D Phase 4 Social Credential Lifecycle Contracts
 */

import type { ICredentialVaultRepository } from '@infloura/database';
import type { QuarantineReasonCode, SocialPlatform } from '@infloura/schemas';
import type { Aes256GcmVault } from '../crypto/aes-gcm-vault.js';
import type { IOAuthPlatformClient } from '../oauth/platform-client.interface.js';

export const DEFAULT_SOCIAL_LIFECYCLE_POLL_INTERVAL_MS = 30_000;
export const DEFAULT_SOCIAL_REFRESH_WINDOW_MS = 900_000; // 15 minutes
export const DEFAULT_SOCIAL_REFRESH_LEASE_DURATION_MS = 60_000; // 60 seconds
export const DEFAULT_SOCIAL_REVOCATION_LEASE_DURATION_MS = 60_000; // 60 seconds
export const DEFAULT_SOCIAL_OAUTH_HTTP_TIMEOUT_MS = 10_000; // 10 seconds
export const DEFAULT_SOCIAL_REVOCATION_MAX_ATTEMPTS = 5;

export interface SocialLifecycleLogger {
  info?: (obj: unknown, msg: string) => void;
  warn?: (obj: unknown, msg: string) => void;
  error?: (obj: unknown, msg: string) => void;
}

export interface SocialLifecycleWorkerDrainResult {
  drained: boolean;
  timedOutCount: number;
  activeCredentialIds: string[];
}

export type CredentialRefreshOutcome =
  | { outcome: 'REFRESHED'; credentialId: string; version: number; tokenExpiresAt: string }
  | {
      outcome: 'LEASE_NOT_ACQUIRED';
      credentialId: string;
      reason: 'NOT_FOUND' | 'NOT_ELIGIBLE_OR_ALREADY_LEASED' | 'NO_REFRESH_TOKEN';
    }
  | { outcome: 'RELEASED_PRE_DISPATCH_ERROR'; credentialId: string; reasonCode: string }
  | {
      outcome: 'RELEASED_RATE_LIMITED';
      credentialId: string;
      retryAfterSeconds?: number | undefined;
    }
  | { outcome: 'RELEASED_UPSTREAM_503'; credentialId: string }
  | { outcome: 'EXPIRED_INVALID_GRANT'; credentialId: string }
  | {
      outcome: 'QUARANTINED_AMBIGUOUS_FAILURE' | 'QUARANTINED_CLIENT_AUTH' | 'QUARANTINED_LOCAL_CAS';
      credentialId: string;
      quarantineReason: QuarantineReasonCode;
    }
  | {
      outcome: 'STALE_WORKER_FENCED' | 'SUPERSEDED';
      credentialId: string;
      detail: string;
    };

export interface CredentialRefreshLeaseManagerOptions {
  credentialVaultRepo: ICredentialVaultRepository;
  vaultProvider: () => Aes256GcmVault;
  platformClientResolver: (provider: SocialPlatform) => IOAuthPlatformClient;
  refreshLeaseDurationMs?: number | undefined;
  logger?: SocialLifecycleLogger | undefined;
}

export interface CredentialRefreshWorkerOptions {
  credentialVaultRepo: ICredentialVaultRepository;
  leaseManager: {
    refreshCredential: (
      credentialId: string,
      workspaceId: string,
      abortSignal?: AbortSignal
    ) => Promise<CredentialRefreshOutcome>;
  };
  pollIntervalMs?: number | undefined;
  refreshWindowMs?: number | undefined;
  batchLimit?: number | undefined;
  logger?: SocialLifecycleLogger | undefined;
}

export type CredentialRevocationAttemptOutcome =
  | {
      outcome: 'REVOKED';
      credentialId: string;
      provider: SocialPlatform;
      providerRevocationSupported: boolean;
      remoteRevoked: boolean;
      tokenRemainsActiveUntilExpiry: boolean;
    }
  | {
      outcome: 'LEASE_NOT_ACQUIRED' | 'STALE_WORKER_FENCED';
      credentialId: string;
    }
  | {
      outcome: 'RETRY_SCHEDULED' | 'RETRY_EXHAUSTED_QUARANTINED';
      credentialId: string;
      quarantineReasonCode: QuarantineReasonCode | null;
      nextAttemptAt: string | null;
    };

export interface CredentialRevocationWorkerOptions {
  credentialVaultRepo: ICredentialVaultRepository;
  vaultProvider: () => Aes256GcmVault;
  platformClientResolver: (provider: SocialPlatform) => IOAuthPlatformClient;
  pollIntervalMs?: number | undefined;
  leaseDurationMs?: number | undefined;
  maxAttempts?: number | undefined;
  batchLimit?: number | undefined;
  logger?: SocialLifecycleLogger | undefined;
}
