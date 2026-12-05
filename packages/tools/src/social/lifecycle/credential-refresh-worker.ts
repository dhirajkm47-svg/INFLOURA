/**
 * INFLOURA — Step 5D Phase 4 Proactive Social Credential Refresh Worker
 */

import type { ICredentialVaultRepository } from '@infloura/database';
import {
  DEFAULT_SOCIAL_LIFECYCLE_POLL_INTERVAL_MS,
  DEFAULT_SOCIAL_REFRESH_WINDOW_MS,
  type CredentialRefreshOutcome,
  type CredentialRefreshWorkerOptions,
  type SocialLifecycleLogger,
  type SocialLifecycleWorkerDrainResult,
} from './types.js';

export class CredentialRefreshWorker {
  private readonly credentialVaultRepo: ICredentialVaultRepository;
  private readonly leaseManager: CredentialRefreshWorkerOptions['leaseManager'];
  private readonly pollIntervalMs: number;
  private readonly refreshWindowMs: number;
  private readonly batchLimit: number;
  private readonly logger?: SocialLifecycleLogger | undefined;

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopping = false;
  private isTicking = false;
  private startedAtMs: number | null = null;
  private lastPollAt: string | null = null;
  private shutdownAbortController: AbortController | null = null;
  private readonly activeJobs = new Map<string, Promise<CredentialRefreshOutcome>>();
  private readonly cooldownUntilMs = new Map<string, number>();

  constructor(options: CredentialRefreshWorkerOptions) {
    this.credentialVaultRepo = options.credentialVaultRepo;
    this.leaseManager = options.leaseManager;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_SOCIAL_LIFECYCLE_POLL_INTERVAL_MS;
    this.refreshWindowMs = options.refreshWindowMs ?? DEFAULT_SOCIAL_REFRESH_WINDOW_MS;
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
          'CredentialRefreshWorker poll tick error'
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
      this.shutdownAbortController.abort(new Error('CredentialRefreshWorker shutdown initiated.'));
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

  public async tick(abortSignal?: AbortSignal): Promise<CredentialRefreshOutcome[]> {
    if (this.stopping || this.isTicking || abortSignal?.aborted) {
      return [];
    }
    this.isTicking = true;

    const outcomes: CredentialRefreshOutcome[] = [];
    const effectiveSignal = abortSignal ?? this.shutdownAbortController?.signal;

    try {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const refreshBeforeIso = new Date(nowMs + this.refreshWindowMs).toISOString();

      await this.credentialVaultRepo.sweepExpiredRefreshlessCredentials({
        nowIso,
        limit: this.batchLimit,
      });

      const due = await this.credentialVaultRepo.listDueForRefresh({
        refreshBeforeIso,
        nowIso,
        limit: this.batchLimit,
      });

      for (const item of due) {
        if (this.stopping || effectiveSignal?.aborted) {
          break;
        }
        const credId = item.credential.id;
        const cooldownUntil = this.cooldownUntilMs.get(credId);
        if (cooldownUntil !== undefined && cooldownUntil > Date.now()) {
          continue;
        }
        this.cooldownUntilMs.delete(credId);

        if (this.activeJobs.has(credId)) {
          continue;
        }

        const jobPromise = this.leaseManager
          .refreshCredential(credId, item.credential.workspaceId, effectiveSignal)
          .then((res) => {
            if (res.outcome === 'RELEASED_RATE_LIMITED') {
              const sec = Math.max(1, Math.min(res.retryAfterSeconds ?? 30, 300));
              this.cooldownUntilMs.set(credId, Date.now() + sec * 1000);
            } else if (res.outcome === 'RELEASED_UPSTREAM_503') {
              this.cooldownUntilMs.set(credId, Date.now() + 15_000);
            }
            return res;
          })
          .finally(() => {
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
}
