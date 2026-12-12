/**
 * INFLOURA — Step 5D Phase 4 Durable Social Credential Revocation Worker
 */

import type { ICredentialVaultRepository } from '@infloura/database';
import type { QuarantineReasonCode, SocialPlatform } from '@infloura/schemas';
import { buildCanonicalAad, type Aes256GcmVault } from '../crypto/aes-gcm-vault.js';
import {
  OAuthClientConfigurationError,
  OAuthMockForbiddenInProductionError,
  OAuthProviderRateLimitError,
  sanitizeOAuthErrorText,
} from '../oauth/errors.js';
import type { IOAuthPlatformClient, OAuthRevocationResult } from '../oauth/platform-client.interface.js';
import {
  DEFAULT_SOCIAL_LIFECYCLE_POLL_INTERVAL_MS,
  DEFAULT_SOCIAL_REVOCATION_LEASE_DURATION_MS,
  DEFAULT_SOCIAL_REVOCATION_MAX_ATTEMPTS,
  type CredentialRevocationAttemptOutcome,
  type CredentialRevocationWorkerOptions,
  type SocialLifecycleLogger,
  type SocialLifecycleWorkerDrainResult,
} from './types.js';

const RETRY_BACKOFF_SECONDS = [5, 15, 45, 120, 240] as const;

export class CredentialRevocationWorker {
  private readonly credentialVaultRepo: ICredentialVaultRepository;
  private readonly vaultProvider: () => Aes256GcmVault;
  private readonly platformClientResolver: (provider: SocialPlatform) => IOAuthPlatformClient;
  private readonly pollIntervalMs: number;
  private readonly leaseDurationMs: number;
  private readonly maxAttempts: number;
  private readonly batchLimit: number;
  private readonly logger?: SocialLifecycleLogger | undefined;

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopping = false;
  private isTicking = false;
  private startedAtMs: number | null = null;
  private lastPollAt: string | null = null;
  private shutdownAbortController: AbortController | null = null;
  private readonly activeJobs = new Map<string, Promise<CredentialRevocationAttemptOutcome>>();

  constructor(options: CredentialRevocationWorkerOptions) {
    this.credentialVaultRepo = options.credentialVaultRepo;
    this.vaultProvider = options.vaultProvider;
    this.platformClientResolver = options.platformClientResolver;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_SOCIAL_LIFECYCLE_POLL_INTERVAL_MS;
    this.leaseDurationMs = options.leaseDurationMs ?? DEFAULT_SOCIAL_REVOCATION_LEASE_DURATION_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_SOCIAL_REVOCATION_MAX_ATTEMPTS;
    this.batchLimit = options.batchLimit ?? 25;
    this.logger = options.logger;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.startedAtMs = Date.now();
    this.lastPollAt = new Date(this.startedAtMs).toISOString();
    this.shutdownAbortController = new AbortController();

    this.timer = setInterval(() => {
      void this.tick().catch((err: unknown) => {
        this.logger?.warn?.(
          { error: err instanceof Error ? err.message : String(err) },
          'CredentialRevocationWorker poll tick error'
        );
      });
    }, this.pollIntervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  public markStopped(): void {
    this.stopping = true;
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.shutdownAbortController && !this.shutdownAbortController.signal.aborted) {
      this.shutdownAbortController.abort(new Error('CredentialRevocationWorker shutdown initiated.'));
    }
  }

  public async stop(timeoutMs = 10_000): Promise<SocialLifecycleWorkerDrainResult> {
    this.markStopped();
    return this.drain(timeoutMs);
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getLastPollAt(): string | null {
    return this.lastPollAt;
  }

  public isStalled(maxStallMs = Math.max(this.pollIntervalMs * 3, 90_000)): boolean {
    if (!this.running) return false;
    if (this.startedAtMs && Date.now() - this.startedAtMs < 30_000) {
      return false;
    }
    if (!this.lastPollAt) return true;
    return Date.now() - Date.parse(this.lastPollAt) > maxStallMs;
  }

  public async drain(timeoutMs = 10_000): Promise<SocialLifecycleWorkerDrainResult> {
    this.markStopped();
    if (this.activeJobs.size === 0) {
      return { drained: true, timedOutCount: 0, activeCredentialIds: [] };
    }

    const pending = Promise.allSettled(Array.from(this.activeJobs.values()));
    let timerHandle: NodeJS.Timeout | null = null;
    const timeoutPromise = new Promise<'TIMEOUT'>((resolve) => {
      timerHandle = setTimeout(() => resolve('TIMEOUT'), timeoutMs);
      if (typeof timerHandle.unref === 'function') {
        timerHandle.unref();
      }
    });

    const raceResult = await Promise.race([pending.then(() => 'DRAINED' as const), timeoutPromise]);
    if (timerHandle) {
      clearTimeout(timerHandle);
    }

    if (raceResult === 'DRAINED' || this.activeJobs.size === 0) {
      return { drained: true, timedOutCount: 0, activeCredentialIds: [] };
    }

    const activeCredentialIds = Array.from(this.activeJobs.keys());
    return {
      drained: false,
      timedOutCount: activeCredentialIds.length,
      activeCredentialIds,
    };
  }

  public async tick(abortSignal?: AbortSignal): Promise<CredentialRevocationAttemptOutcome[]> {
    if (this.stopping || this.isTicking || abortSignal?.aborted) {
      return [];
    }
    this.isTicking = true;

    const outcomes: CredentialRevocationAttemptOutcome[] = [];
    const effectiveSignal = abortSignal ?? this.shutdownAbortController?.signal;

    try {
      const nowIso = new Date().toISOString();
      const due = await this.credentialVaultRepo.listDueForRevocation({
        nowIso,
        maxAttempts: this.maxAttempts,
        limit: this.batchLimit,
      });

      for (const item of due) {
        if (this.stopping || effectiveSignal?.aborted) {
          break;
        }
        const credId = item.credential.id;
        if (this.activeJobs.has(credId)) {
          continue;
        }

        const jobPromise = this.revokeCredential(
          credId,
          item.credential.workspaceId,
          effectiveSignal
        ).finally(() => {
          this.activeJobs.delete(credId);
        });

        this.activeJobs.set(credId, jobPromise);
        const res = await jobPromise;
        outcomes.push(res);
      }

      return outcomes;
    } finally {
      this.isTicking = false;
      this.lastPollAt = new Date().toISOString();
    }
  }

  public async revokeCredential(
    credentialId: string,
    workspaceId: string,
    abortSignal?: AbortSignal
  ): Promise<CredentialRevocationAttemptOutcome> {
    if (abortSignal?.aborted) {
      return { outcome: 'LEASE_NOT_ACQUIRED', credentialId };
    }

    const lease = await this.credentialVaultRepo.acquireRevocationLease({
      credentialId,
      workspaceId,
      leaseDurationMs: this.leaseDurationMs,
      maxAttempts: this.maxAttempts,
    });

    if (!lease.acquired) {
      return { outcome: 'LEASE_NOT_ACQUIRED', credentialId };
    }

    const { credential, provider, leaseToken, leaseEpoch, version } = lease;

    // Pre-flight check strictly verifying status === 'PENDING_REVOCATION' prior to remote call
    if (credential.status !== 'PENDING_REVOCATION') {
      return { outcome: 'STALE_WORKER_FENCED', credentialId };
    }

    const knownSecrets: Array<string | undefined | null> = [];
    let tokenBuf: Buffer | null = null;

    try {
      const vault = this.vaultProvider();
      const aad = buildCanonicalAad({
        id: credential.id,
        provider,
        workspaceId: credential.workspaceId,
        keyVersion: credential.keyVersion,
      });

      // Prefer refreshToken (longer-lived grant handle) if available, fallback to accessToken
      const hasRefresh =
        Boolean(credential.encryptedRefreshToken) &&
        Boolean(credential.refreshTokenIv) &&
        Boolean(credential.refreshTokenTag);

      tokenBuf = vault.decrypt(
        hasRefresh
          ? {
              ciphertext: credential.encryptedRefreshToken!,
              iv: credential.refreshTokenIv!,
              tag: credential.refreshTokenTag!,
              keyVersion: credential.keyVersion,
            }
          : {
              ciphertext: credential.encryptedAccessToken,
              iv: credential.accessTokenIv,
              tag: credential.accessTokenTag,
              keyVersion: credential.keyVersion,
            },
        aad
      );

      const tokenPlain = tokenBuf.toString('utf8');
      knownSecrets.push(tokenPlain);

      if (abortSignal?.aborted) {
        return { outcome: 'LEASE_NOT_ACQUIRED', credentialId };
      }

      const platformClient = this.platformClientResolver(provider);
      // External provider call outside any SQLite transaction (0 HTTP calls for LinkedIn)
      const revResult: OAuthRevocationResult = await platformClient.revokeToken(
        tokenPlain,
        abortSignal
      );

      const { finalized } = await this.credentialVaultRepo.completeRevocationCAS({
        credentialId: credential.id,
        workspaceId: credential.workspaceId,
        heldLeaseToken: leaseToken,
        expectedLeaseEpoch: leaseEpoch,
        expectedVersion: version,
        providerStatus: revResult.status,
        providerRevocationSupported: revResult.supportedAtProvider,
        remoteRevoked: revResult.providerRevoked,
        tokenRemainsActiveUntilExpiry: revResult.tokenRemainsActiveUntilExpiry,
      });

      if (!finalized) {
        this.logger?.warn?.(
          {
            event: 'REVOCATION_STALE_WORKER_FENCED',
            credentialId: credential.id,
            workspaceId: credential.workspaceId,
            provider,
          },
          'Revocation finalization CAS fenced; exiting cleanly without duplicate audit write'
        );
        return { outcome: 'STALE_WORKER_FENCED', credentialId: credential.id };
      }

      this.logger?.info?.(
        {
          event: 'SOCIAL_CREDENTIAL_REVOCATION_FINALIZED',
          credentialId: credential.id,
          workspaceId: credential.workspaceId,
          provider,
          providerRevocationSupported: revResult.supportedAtProvider,
          remoteRevoked: revResult.providerRevoked,
          tokenRemainsActiveUntilExpiry: revResult.tokenRemainsActiveUntilExpiry,
        },
        'Social credential finalized as REVOKED'
      );

      return {
        outcome: 'REVOKED',
        credentialId: credential.id,
        provider,
        providerRevocationSupported: revResult.supportedAtProvider,
        remoteRevoked: revResult.providerRevoked,
        tokenRemainsActiveUntilExpiry: revResult.tokenRemainsActiveUntilExpiry,
      };
    } catch (err: unknown) {
      const currentAttempts = credential.revocationAttempts ?? 0;
      const nextCount = currentAttempts + 1;
      const exhausted = nextCount >= this.maxAttempts;

      const isConfigErr =
        err instanceof OAuthClientConfigurationError ||
        err instanceof OAuthMockForbiddenInProductionError;

      const quarantineReasonCode: QuarantineReasonCode | null = exhausted
        ? isConfigErr
          ? 'OAUTH_CLIENT_MISCONFIGURED'
          : 'REVOCATION_RETRY_EXHAUSTED'
        : isConfigErr
          ? 'OAUTH_CLIENT_MISCONFIGURED'
          : null;

      let nextAttemptAt: string | null = null;
      if (!exhausted) {
        const retryAfterSec =
          err instanceof OAuthProviderRateLimitError && err.retryAfterSeconds
            ? Math.max(1, Math.min(err.retryAfterSeconds, 300))
            : RETRY_BACKOFF_SECONDS[Math.min(currentAttempts, RETRY_BACKOFF_SECONDS.length - 1)]!;
        const jitterMs = Math.floor(Math.random() * 500);
        nextAttemptAt = new Date(Date.now() + retryAfterSec * 1000 + jitterMs).toISOString();
      }

      const rawCode =
        err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : 'REVOCATION_FAILED';
      const safeErrSummary = sanitizeOAuthErrorText(rawCode, knownSecrets);

      const { updated } = await this.credentialVaultRepo.scheduleRevocationRetryOrExhaust({
        credentialId: credential.id,
        workspaceId: credential.workspaceId,
        heldLeaseToken: leaseToken,
        expectedLeaseEpoch: leaseEpoch,
        expectedVersion: version,
        nextAttemptAt,
        exhausted,
        quarantineReasonCode,
        providerRevocationSupported: provider === 'YOUTUBE',
        errorCodeSummary: safeErrSummary,
      });

      if (!updated) {
        this.logger?.warn?.(
          {
            event: 'REVOCATION_STALE_WORKER_FENCED',
            credentialId: credential.id,
            workspaceId: credential.workspaceId,
            provider,
          },
          'Revocation retry/exhaustion CAS fenced; exiting cleanly'
        );
        return { outcome: 'STALE_WORKER_FENCED', credentialId: credential.id };
      }

      this.logger?.warn?.(
        {
          event: exhausted
            ? 'SOCIAL_CREDENTIAL_REVOCATION_EXHAUSTED'
            : 'SOCIAL_CREDENTIAL_REVOCATION_RETRY_SCHEDULED',
          credentialId: credential.id,
          workspaceId: credential.workspaceId,
          provider,
          attempts: nextCount,
          maxAttempts: this.maxAttempts,
          quarantineReasonCode,
        },
        exhausted
          ? 'Revocation retries exhausted; credential quarantined in PENDING_REVOCATION until operator retry'
          : 'Revocation failed transiently; retry scheduled cleanly'
      );

      return {
        outcome: exhausted ? 'RETRY_EXHAUSTED_QUARANTINED' : 'RETRY_SCHEDULED',
        credentialId: credential.id,
        quarantineReasonCode,
        nextAttemptAt,
      };
    } finally {
      if (tokenBuf) {
        tokenBuf.fill(0);
      }
      knownSecrets.length = 0;
    }
  }
}
