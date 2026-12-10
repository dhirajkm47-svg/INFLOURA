import crypto from 'node:crypto';
import type {
  OAuthPlatform,
  IOAuthRevocationJobRepository,
  IOAuthCredentialRepository,
  RevocationCompletionResult,
} from '@infloura/database';
import {
  VaultCipher,
  buildRevocationJobTokenAad,
  zeroBuffer,
} from '../crypto/index.js';
import type { IOAuthProviderClient, RevokeTokenResult } from './provider-client.interface.js';
import { OAuthVaultYouTubeClient } from './providers/youtube-oauth-client.js';
import { OAuthVaultLinkedInClient } from './providers/linkedin-oauth-client.js';
import { InstagramOAuthClient } from './providers/instagram-oauth-client.js';
import { getClientCredentials } from './oauth-lifecycle-service.js';

export interface OAuthRevocationWorkerOptions {
  revocationJobRepo: IOAuthRevocationJobRepository;
  credentialRepo: IOAuthCredentialRepository;
  vaultCipher: VaultCipher;
  customClients?: Partial<Record<OAuthPlatform, IOAuthProviderClient>>;
  clientCredentials?: Partial<Record<OAuthPlatform, { clientId: string; clientSecret: string }>>;
  workerId?: string;
  leaseDurationMs?: number;
  pollIntervalMs?: number;
  clock?: () => string;
}

export interface ProcessJobOutcome {
  action: 'COMPLETED' | 'RETRY_SCHEDULED' | 'FAILED_TERMINAL' | 'NO_JOB';
  jobId?: string;
  completionResult?: RevocationCompletionResult;
  error?: string;
}

export class OAuthRevocationWorker {
  public readonly workerId: string;
  private readonly revocationJobRepo: IOAuthRevocationJobRepository;
  private readonly credentialRepo: IOAuthCredentialRepository;
  private readonly vaultCipher: VaultCipher;
  private readonly clients: Map<OAuthPlatform, IOAuthProviderClient>;
  private readonly clientCredentials?: Partial<Record<OAuthPlatform, { clientId: string; clientSecret: string }>> | undefined;
  private readonly leaseDurationMs: number;
  private readonly pollIntervalMs: number;
  private readonly clock: () => string;

  private pollTimer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isProcessing = false;

  constructor(options: OAuthRevocationWorkerOptions) {
    this.workerId = options.workerId || `revocation_worker_${crypto.randomUUID()}`;
    this.revocationJobRepo = options.revocationJobRepo;
    this.credentialRepo = options.credentialRepo;
    this.vaultCipher = options.vaultCipher;
    this.clientCredentials = options.clientCredentials;
    this.leaseDurationMs = options.leaseDurationMs || 60_000;
    this.pollIntervalMs = options.pollIntervalMs || 5000;
    this.clock = options.clock ?? (() => new Date().toISOString());

    this.clients = new Map();
    this.clients.set('YOUTUBE', options.customClients?.['YOUTUBE'] || new OAuthVaultYouTubeClient());
    this.clients.set('LINKEDIN', options.customClients?.['LINKEDIN'] || new OAuthVaultLinkedInClient());
    this.clients.set(
      'INSTAGRAM_BUSINESS',
      options.customClients?.['INSTAGRAM_BUSINESS'] || new InstagramOAuthClient()
    );
    this.clients.set(
      'INSTAGRAM_FACEBOOK_LEGACY',
      options.customClients?.['INSTAGRAM_FACEBOOK_LEGACY'] || new InstagramOAuthClient()
    );
  }

  public getProviderClient(platform: OAuthPlatform): IOAuthProviderClient {
    const client = this.clients.get(platform);
    if (!client) {
      throw new Error(`Unsupported OAuth platform: ${platform}`);
    }
    return client;
  }

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    // Run recovery check for stranded jobs on startup
    this.recoverStrandedJobs().catch(() => {});

    // Schedule periodic polling
    this.scheduleNextPoll();
  }

  public async stop(): Promise<void> {
    this.isRunning = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }

    // Wait if a job is actively being processed
    while (this.isProcessing) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  private scheduleNextPoll(): void {
    if (!this.isRunning) return;
    this.pollTimer = setTimeout(async () => {
      try {
        await this.pollOnce();
      } catch {
        // Suppress top-level poll errors
      } finally {
        this.scheduleNextPoll();
      }
    }, this.pollIntervalMs);
  }

  public async pollOnce(): Promise<ProcessJobOutcome> {
    if (this.isProcessing) {
      return { action: 'NO_JOB' };
    }

    this.isProcessing = true;
    try {
      return await this.processNextJob();
    } finally {
      this.isProcessing = false;
    }
  }

  public async processNextJob(): Promise<ProcessJobOutcome> {
    // 1. Atomic claim of next due job (fenced in SQLite via tx.immediate())
    const job = await this.revocationJobRepo.claimNextDueJob(this.workerId, this.leaseDurationMs);
    if (!job) {
      return { action: 'NO_JOB' };
    }

    // 2. Decrypt token to revoke using canonical AAD
    const jobAad = buildRevocationJobTokenAad({
      workspaceId: job.workspaceId,
      platform: job.platform,
      accountReference: job.accountReference,
      credentialId: job.credentialId,
      tokenType: job.tokenType,
      keyVersion: job.tokenKeyVersion,
    });

    let decryptedTokenBuf: Buffer | null = null;
    let tokenToRevoke: string;

    try {
      decryptedTokenBuf = this.vaultCipher.decrypt(
        {
          ciphertext: job.encryptedTokenToRevoke,
          iv: job.tokenIv,
          authTag: job.tokenAuthTag,
          keyVersion: job.tokenKeyVersion,
        },
        jobAad
      );
      tokenToRevoke = decryptedTokenBuf.toString('utf8');
    } finally {
      if (decryptedTokenBuf) {
        zeroBuffer(decryptedTokenBuf);
      }
    }

    // 3. Provider Remote Revocation Call (outside all SQLite locks)
    const providerClient = this.getProviderClient(job.platform);
    const creds = getClientCredentials(job.platform, this.clientCredentials);

    let revokeResult: RevokeTokenResult;
    try {
      revokeResult = await providerClient.revokeToken({
        token: tokenToRevoke,
        tokenTypeHint: job.tokenType === 'REFRESH_TOKEN' ? 'refresh_token' : 'access_token',
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
      });
    } catch (err: any) {
      revokeResult = {
        confirmed: false,
        supported: true,
        rawResponse: err?.message || 'Network error during revocation call',
      };
    }

    // 4. Branch on confirmed provider outcome (Google HTTP 200)
    if (revokeResult.confirmed) {
      // Confirmed: unified atomic completion, immediate token snapshot scrubbing, and outcome resolution
      const completionResult = await this.revocationJobRepo.completeJobAtomic(job, this.workerId);

      return {
        action: 'COMPLETED',
        jobId: job.id,
        completionResult,
      };
    }

    // 5. Failure Handling (Retries & Terminal Transition)
    const nextAttempt = job.attempts + 1;
    const errorMessage = revokeResult.rawResponse || `Provider rejected revocation (statusCode: ${revokeResult.statusCode ?? 'unknown'})`;

    if (nextAttempt >= job.maxAttempts) {
      // Transition to FAILED_TERMINAL with 30-day retention window
      await this.revocationJobRepo.failTerminalJob(job, this.workerId, errorMessage, 30);
      return {
        action: 'FAILED_TERMINAL',
        jobId: job.id,
        error: errorMessage,
      };
    }

    // Retry with exponential backoff: 5s, 10s, 20s, 40s (derived from fresh post-HTTP return time)
    const baseDelayMs = 5000;
    const backoffMs = baseDelayMs * Math.pow(2, job.attempts);
    const freshNowMs = new Date(this.clock()).getTime();
    const nextRetryAt = new Date(freshNowMs + backoffMs).toISOString();

    await this.revocationJobRepo.retryJob(job, this.workerId, nextRetryAt, errorMessage);

    return {
      action: 'RETRY_SCHEDULED',
      jobId: job.id,
      error: errorMessage,
    };
  }

  public async recoverStrandedJobs(): Promise<number> {
    return this.revocationJobRepo.recoverStrandedJobs();
  }

  public async cleanupExpiredTerminalRetention(): Promise<{ jobsCleaned: number; credentialsCleaned: number }> {
    const jobsCleaned = await this.revocationJobRepo.cleanupExpiredTerminalJobs();
    const credentialsCleaned = await this.credentialRepo.cleanupExpiredTerminalRetention();
    return { jobsCleaned, credentialsCleaned };
  }
}
