import os from 'node:os';
import type { MarketingCycle, PolicyScope } from '@infloura/schemas';
import type { ICycleRepository } from '@infloura/database';
import type { MarketingOrchestrator } from '../orchestrator/marketing-orchestrator.js';
import type { IMarketingCycleWorker, WorkerOptions } from './types.js';
import { WorkerHeartbeatService } from './heartbeat-service.js';

export class MarketingCycleWorker implements IMarketingCycleWorker {
  public readonly workerId: string;
  public readonly concurrencyLimit: number;
  private readonly pollIntervalMs: number;
  private readonly leaseDurationMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private isPolling = false;
  private activeJobs = new Map<string, Promise<void>>();
  private activeCycleHeartbeatTimers = new Map<string, NodeJS.Timeout>();

  private startedAt: number | null = null;
  private lastTickAt: string | null = null;

  constructor(
    private readonly cycleRepo: ICycleRepository,
    private readonly orchestrator: MarketingOrchestrator,
    private readonly heartbeatService?: WorkerHeartbeatService | undefined,
    options?: WorkerOptions
  ) {
    this.workerId = options?.workerId ?? `cycle_worker_${os.hostname()}_${process.pid}_${Math.random().toString(36).substring(2, 6)}`;
    this.concurrencyLimit = options?.concurrencyLimit ?? 2;
    this.pollIntervalMs = options?.pollIntervalMs ?? 5000; // 5s
    this.leaseDurationMs = options?.leaseDurationMs ?? 300_000; // 5 min
    if (options?.autoStart) {
      this.start();
    }
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();
    this.lastTickAt = new Date().toISOString();

    if (this.heartbeatService) {
      this.heartbeatService.start();
    }

    this.timer = setInterval(() => {
      void this.tick().catch(() => {
        // Safe unhandled error absorption in poll loop
      });
    }, this.pollIntervalMs);
  }

  public async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    // Clear all cycle heartbeat renewal timers
    for (const timer of this.activeCycleHeartbeatTimers.values()) {
      clearInterval(timer);
    }
    this.activeCycleHeartbeatTimers.clear();

    // Await all in-flight jobs to complete or pause safely
    if (this.activeJobs.size > 0) {
      await Promise.allSettled(Array.from(this.activeJobs.values()));
    }

    if (this.heartbeatService) {
      await this.heartbeatService.stop();
    }
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getLastTickAt(): string | null {
    return this.lastTickAt;
  }

  public isStalled(maxStallMs = 60_000): boolean {
    if (!this.running) return false;
    // Startup grace (30s)
    if (this.startedAt && Date.now() - this.startedAt < 30_000) {
      return false;
    }
    if (!this.lastTickAt) return true;
    return Date.now() - new Date(this.lastTickAt).getTime() > maxStallMs;
  }

  public getActiveCycleIds(): string[] {
    return Array.from(this.activeJobs.keys());
  }

  /**
   * Main polling tick. Checks concurrency capacity and claims next runnable cycle.
   */
  public async tick(): Promise<MarketingCycle | null> {
    if (!this.running || this.isPolling) return null;
    if (this.activeJobs.size >= this.concurrencyLimit) return null;

    this.isPolling = true;
    try {
      const cycle = await this.claimNextRunnableCycle();
      if (cycle) {
        this.dispatchCycleExecution(cycle);
        return cycle;
      }
      return null;
    } finally {
      this.isPolling = false;
      this.lastTickAt = new Date().toISOString();
      if (this.heartbeatService) {
        this.heartbeatService.setActiveCycleIds(this.getActiveCycleIds());
      }
    }
  }

  /**
   * Atomically claims the next eligible runnable marketing cycle.
   * Enforces the exact approved claim predicate.
   */
  public async claimNextRunnableCycle(): Promise<MarketingCycle | null> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // 1. Fetch Candidate Cycles (CREATED, RUNNING, WAITING_FOR_DEPENDENCY)
    const [createdCycles, runningCycles, waitingDepCycles] = await Promise.all([
      this.cycleRepo.listCycles({ state: 'CREATED' }),
      this.cycleRepo.listCycles({ state: 'RUNNING' }),
      this.cycleRepo.listCycles({ state: 'WAITING_FOR_DEPENDENCY' }),
    ]);

    const candidates = [...createdCycles, ...runningCycles, ...waitingDepCycles];

    for (const candidate of candidates) {
      // Avoid claiming jobs already in this worker's local execution map
      if (this.activeJobs.has(candidate.id)) {
        continue;
      }

      // Check dependency backoff condition
      if (candidate.state === 'WAITING_FOR_DEPENDENCY') {
        const nextAttemptAt = candidate.metadata?.nextAttemptAt as string | undefined;
        if (nextAttemptAt && new Date(nextAttemptAt).getTime() > nowMs) {
          continue; // Backoff hasn't elapsed
        }
      }

      // Check current stage validity (must not be exhausted non-retryable failed stage)
      const currentStage = await this.cycleRepo.getStageByType(candidate.id, candidate.currentStage);
      if (currentStage) {
        if (currentStage.status === 'FAILED' && (!currentStage.isRetryable || currentStage.attemptCount >= currentStage.maxAttempts)) {
          continue; // Non-retryable or max attempts exhausted
        }
      }

      // 2. Lock & Lease Check
      const lockKey = this.computeScopeLockKey(candidate.scope);
      const existingLock = await this.cycleRepo.getLock(lockKey);

      if (existingLock) {
        const expiresAtMs = new Date(existingLock.expiresAt).getTime();
        if (expiresAtMs > nowMs) {
          // Unexpired active lease held by another worker - MUST NOT CLAIM
          continue;
        }
      }

      // 3. Atomically acquire lock
      const leaseAcquired = await this.cycleRepo.acquireLock(lockKey, candidate.id, this.leaseDurationMs);
      if (!leaseAcquired) {
        continue; // Lost race to another worker
      }

      // Check fresh state from DB to prevent race condition where multiple workers saw the same candidate
      const freshCycle = await this.cycleRepo.getCycleById(candidate.id);
      if (!freshCycle) continue;

      if (candidate.state === 'CREATED' && freshCycle.state !== 'CREATED') {
        continue; // Another worker already claimed and transitioned this created cycle
      }
      if (candidate.state === 'WAITING_FOR_DEPENDENCY' && freshCycle.state !== 'WAITING_FOR_DEPENDENCY') {
        continue; // Another worker already claimed and resumed this waiting cycle
      }
      if (candidate.state === 'RUNNING') {
        const lastClaimedAt = freshCycle.metadata?.lastClaimedAt as string | undefined;
        const lastClaimedBy = freshCycle.metadata?.lastClaimedByWorkerId as string | undefined;
        if (lastClaimedAt && lastClaimedBy && lastClaimedBy !== this.workerId) {
          const claimAgeMs = nowMs - new Date(lastClaimedAt).getTime();
          if (claimAgeMs < this.leaseDurationMs) {
            continue; // Another worker claimed this running cycle recently
          }
        }
      }

      // 4. Transition or update claim metadata
      const updatedMetadata = {
        ...(freshCycle.metadata ?? {}),
        lastClaimedByWorkerId: this.workerId,
        lastClaimedAt: nowIso,
      };

      let claimableCycle = freshCycle;
      claimableCycle = await this.cycleRepo.updateCycleState(candidate.id, 'RUNNING', {
        startedAt: freshCycle.startedAt ?? nowIso,
        failureReason: null,
        metadata: updatedMetadata,
      });

      // 5. Record WORKER_CLAIMED audit event
      await this.cycleRepo.recordEvent({
        cycleId: claimableCycle.id,
        eventType: 'WORKER_CLAIMED',
        correlationId: claimableCycle.correlationId,
        actorType: 'SYSTEM',
        actorId: this.workerId,
        payload: {
          workerId: this.workerId,
          lockKey,
          leaseDurationMs: this.leaseDurationMs,
        },
      });

      return claimableCycle;
    }

    return null;
  }

  private dispatchCycleExecution(cycle: MarketingCycle): void {
    const lockKey = this.computeScopeLockKey(cycle.scope);

    // Setup periodic lease renewal heartbeat while cycle is actively running
    const heartbeatTimer = setInterval(() => {
      if ('renewLock' in this.cycleRepo && typeof (this.cycleRepo as any).renewLock === 'function') {
        void (this.cycleRepo as any).renewLock(lockKey, cycle.id, this.leaseDurationMs).catch(() => {});
      } else {
        void this.cycleRepo.acquireLock(lockKey, cycle.id, this.leaseDurationMs).catch(() => {});
      }
    }, 30_000); // Renew every 30s
    this.activeCycleHeartbeatTimers.set(cycle.id, heartbeatTimer);

    // Spawn background promise
    const executionPromise = (async () => {
      try {
        await this.orchestrator.resumeCycle({
          cycleId: cycle.id,
          actorId: this.workerId,
          actorType: 'SYSTEM',
          reason: `Autonomous worker ${this.workerId} cycle execution`,
        });
      } catch (err: unknown) {
        // Error is logged and captured in stage/cycle state machine
      } finally {
        // Stop heartbeat timer
        const timer = this.activeCycleHeartbeatTimers.get(cycle.id);
        if (timer) {
          clearInterval(timer);
          this.activeCycleHeartbeatTimers.delete(cycle.id);
        }

        // Check if lock needs to be released
        const latestCycle = await this.cycleRepo.getCycleById(cycle.id);
        if (
          latestCycle &&
          (latestCycle.state === 'COMPLETED' ||
            latestCycle.state === 'CANCELLED' ||
            latestCycle.state === 'FAILED' ||
            latestCycle.state === 'WAITING_FOR_APPROVAL' ||
            latestCycle.state === 'WAITING_FOR_DEPENDENCY' ||
            latestCycle.state === 'PAUSED')
        ) {
          await this.cycleRepo.releaseLock(lockKey, cycle.id);
        }

        // Free concurrency slot
        this.activeJobs.delete(cycle.id);
        if (this.heartbeatService) {
          this.heartbeatService.setActiveCycleIds(this.getActiveCycleIds());
        }
      }
    })();

    this.activeJobs.set(cycle.id, executionPromise);
    if (this.heartbeatService) {
      this.heartbeatService.setActiveCycleIds(this.getActiveCycleIds());
    }
  }

  private computeScopeLockKey(scope: PolicyScope): string {
    const ch = scope.channel ?? 'ALL';
    const aud = scope.targetAudience ?? 'ALL';
    const fun = scope.funnelStage ?? 'ALL';
    return `scope_lock_${ch}_${aud}_${fun}`;
  }
}
