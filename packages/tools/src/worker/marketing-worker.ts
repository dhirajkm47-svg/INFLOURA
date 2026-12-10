import os from 'node:os';
import type { MarketingCycle, PolicyScope } from '@infloura/schemas';
import {
  computeCanonicalScopeLockKey,
  type AcquireLockOptions,
  type CycleStateMutationFencingContext,
  type ICycleRepository,
  type ReleaseLockOptions,
  type RenewLockOptions,
} from '@infloura/database';
import type { MarketingOrchestrator } from '../orchestrator/marketing-orchestrator.js';
import type { IMarketingCycleWorker, WorkerOptions } from './types.js';
import { WorkerHeartbeatService } from './heartbeat-service.js';
import type { DatabaseProcessLeaseManager } from '../execution/process-lease.js';

interface ActiveCycleHeartbeatState {
  timer: NodeJS.Timeout | null;
  abortController: AbortController;
  isRenewing: boolean;
  isAborted: boolean;
}

export class MarketingCycleWorker implements IMarketingCycleWorker {
  public readonly workerId: string;
  public readonly concurrencyLimit: number;
  private readonly pollIntervalMs: number;
  private readonly leaseDurationMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private isPolling = false;
  private activeJobs = new Map<string, Promise<void>>();
  private activeCycleHeartbeats = new Map<string, ActiveCycleHeartbeatState>();
  private activeCycleLockEpochs = new Map<string, number>();
  private activeCycleLockKeys = new Map<string, string>();
  private processLeaseManager?: DatabaseProcessLeaseManager | undefined;

  private getWorkerIdentity(): { instanceId: string; processEpoch: number; daemonRole: string } {
    return {
      instanceId: this.processLeaseManager?.instanceId ?? this.workerId,
      processEpoch: this.processLeaseManager?.leaseEpoch ?? 1,
      daemonRole: this.processLeaseManager?.role ?? 'EXECUTION_WORKER',
    };
  }

  private startedAt: number | null = null;
  private lastTickAt: string | null = null;

  constructor(
    private readonly cycleRepo: ICycleRepository,
    private readonly orchestrator: MarketingOrchestrator,
    private readonly heartbeatService?: WorkerHeartbeatService | undefined,
    options?: (WorkerOptions & { processLeaseManager?: DatabaseProcessLeaseManager | undefined }) | undefined
  ) {
    this.workerId = options?.workerId ?? `cycle_worker_${os.hostname()}_${process.pid}_${Math.random().toString(36).substring(2, 6)}`;
    this.concurrencyLimit = options?.concurrencyLimit ?? 2;
    this.pollIntervalMs = options?.pollIntervalMs ?? 5000; // 5s
    this.leaseDurationMs = options?.leaseDurationMs ?? 300_000; // 5 min
    this.processLeaseManager = options?.processLeaseManager ?? orchestrator.getProcessLeaseManager?.();
    if (options?.autoStart) {
      this.start();
    }
  }

  public setProcessLeaseManager(manager: DatabaseProcessLeaseManager): void {
    this.processLeaseManager = manager;
  }

  public getProcessLeaseManager(): DatabaseProcessLeaseManager | undefined {
    return this.processLeaseManager;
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

    // Clear all cycle heartbeat renewal timers and abort running cycles
    for (const state of this.activeCycleHeartbeats.values()) {
      if (state.timer) {
        clearInterval(state.timer);
        state.timer = null;
      }
      state.isAborted = true;
      state.abortController.abort();
    }
    this.activeCycleHeartbeats.clear();
    this.activeCycleLockEpochs.clear();
    this.activeCycleLockKeys.clear();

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

      // 3. Atomically acquire lock detailed
      const identity = this.getWorkerIdentity();
      const acquireFencingOptions: AcquireLockOptions = {
        ...identity,
      };

      const outcome = await this.cycleRepo.acquireLockDetailed(
        lockKey,
        candidate.id,
        this.leaseDurationMs,
        acquireFencingOptions
      );
      if (!outcome.acquired) {
        continue; // Lost race to another worker or active lock unexpired
      }

      const claimedLockEpoch = outcome.lockEpoch;
      const releaseUnusedClaim = async (): Promise<void> => {
        this.activeCycleLockEpochs.delete(candidate.id);
        this.activeCycleLockKeys.delete(candidate.id);
        try {
          await this.cycleRepo.releaseLock(lockKey, candidate.id, {
            ...identity,
            lockEpoch: claimedLockEpoch,
          });
        } catch {
          // Best-effort cleanup if CAS skipped
        }
      };

      this.activeCycleLockEpochs.set(candidate.id, claimedLockEpoch);
      this.activeCycleLockKeys.set(candidate.id, lockKey);

      // Check fresh state from DB to prevent race condition where multiple workers saw the same candidate
      const freshCycle = await this.cycleRepo.getCycleById(candidate.id);
      if (!freshCycle) {
        await releaseUnusedClaim();
        continue;
      }

      if (candidate.state === 'CREATED' && freshCycle.state !== 'CREATED') {
        await releaseUnusedClaim();
        continue; // Another worker already claimed and transitioned this created cycle
      }
      if (candidate.state === 'WAITING_FOR_DEPENDENCY' && freshCycle.state !== 'WAITING_FOR_DEPENDENCY') {
        await releaseUnusedClaim();
        continue; // Another worker already claimed and resumed this waiting cycle
      }
      if (candidate.state === 'RUNNING') {
        const lastClaimedAt = freshCycle.metadata?.lastClaimedAt as string | undefined;
        const lastClaimedBy = freshCycle.metadata?.lastClaimedByWorkerId as string | undefined;
        if (lastClaimedAt && lastClaimedBy && lastClaimedBy !== this.workerId) {
          const claimAgeMs = nowMs - new Date(lastClaimedAt).getTime();
          if (claimAgeMs < this.leaseDurationMs) {
            await releaseUnusedClaim();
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
      const mutationFencingOptions: CycleStateMutationFencingContext = {
        ...identity,
        lockKey,
        expectedPriorState: candidate.state,
        expectedLockEpoch: claimedLockEpoch,
      };

      try {
        claimableCycle = await this.cycleRepo.updateCycleState(
          candidate.id,
          'RUNNING',
          {
            startedAt: freshCycle.startedAt ?? nowIso,
            failureReason: null,
            metadata: updatedMetadata,
          },
          mutationFencingOptions
        );
      } catch {
        // Lost CAS race or lock/lease invalidated - release lock if held by us and skip candidate
        await releaseUnusedClaim();
        continue;
      }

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
    const lockKey = this.activeCycleLockKeys.get(cycle.id) ?? this.computeScopeLockKey(cycle.scope);
    const identity = this.getWorkerIdentity();
    const abortController = new AbortController();
    const heartbeatState: ActiveCycleHeartbeatState = {
      timer: null,
      abortController,
      isRenewing: false,
      isAborted: false,
    };

    // Setup periodic lease renewal heartbeat while cycle is actively running
    const heartbeatTimer = setInterval(async () => {
      if (heartbeatState.isAborted || heartbeatState.isRenewing) {
        return;
      }
      heartbeatState.isRenewing = true;
      try {
        const currentLockEpoch = this.activeCycleLockEpochs.get(cycle.id) ?? 1;
        const renewOptions: RenewLockOptions = {
          ...identity,
          lockEpoch: currentLockEpoch,
        };

        let renewed = false;
        if ('renewLock' in this.cycleRepo && typeof (this.cycleRepo as any).renewLock === 'function') {
          renewed = await (this.cycleRepo as any).renewLock(lockKey, cycle.id, this.leaseDurationMs, renewOptions);
        } else {
          renewed = await this.cycleRepo.acquireLock(lockKey, cycle.id, this.leaseDurationMs, renewOptions);
        }

        if (!renewed) {
          heartbeatState.isAborted = true;
          if (heartbeatState.timer) {
            clearInterval(heartbeatState.timer);
            heartbeatState.timer = null;
          }
          abortController.abort();
        }
      } catch {
        heartbeatState.isAborted = true;
        if (heartbeatState.timer) {
          clearInterval(heartbeatState.timer);
          heartbeatState.timer = null;
        }
        abortController.abort();
      } finally {
        heartbeatState.isRenewing = false;
      }
    }, 30_000); // Renew every 30s

    heartbeatState.timer = heartbeatTimer;
    this.activeCycleHeartbeats.set(cycle.id, heartbeatState);

    // Spawn background promise
    const executionPromise = (async () => {
      try {
        const currentLockEpoch = this.activeCycleLockEpochs.get(cycle.id) ?? 1;
        await this.orchestrator.resumeCycle({
          cycleId: cycle.id,
          actorId: this.workerId,
          actorType: 'SYSTEM',
          reason: `Autonomous worker ${this.workerId} cycle execution`,
          fencingContext: {
            ...identity,
            lockKey,
          },
          expectedLockEpoch: currentLockEpoch,
          abortSignal: abortController.signal,
        });
      } catch (err: unknown) {
        // Error is logged and captured in stage/cycle state machine
      } finally {
        // Stop heartbeat timer and prevent any further callbacks
        const state = this.activeCycleHeartbeats.get(cycle.id);
        const wasAbortedByHeartbeat = heartbeatState.isAborted;
        if (state) {
          state.isAborted = true;
          if (state.timer) {
            clearInterval(state.timer);
            state.timer = null;
          }
          this.activeCycleHeartbeats.delete(cycle.id);
        }

        // Check if lock needs to be released (only release if NOT aborted by heartbeat/stop)
        try {
          if (!wasAbortedByHeartbeat) {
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
              const currentLockEpoch = this.activeCycleLockEpochs.get(cycle.id) ?? 1;
              const releaseOptions: ReleaseLockOptions = {
                ...identity,
                lockEpoch: currentLockEpoch,
              };

              await this.cycleRepo.releaseLock(lockKey, cycle.id, releaseOptions);
            }
          }
        } catch {
          // Best-effort lock release; local maps must still be cleaned deterministically
        } finally {
          this.activeCycleLockEpochs.delete(cycle.id);
          this.activeCycleLockKeys.delete(cycle.id);
          // Free concurrency slot
          this.activeJobs.delete(cycle.id);
          if (this.heartbeatService) {
            this.heartbeatService.setActiveCycleIds(this.getActiveCycleIds());
          }
        }
      }
    })();

    this.activeJobs.set(cycle.id, executionPromise);
    if (this.heartbeatService) {
      this.heartbeatService.setActiveCycleIds(this.getActiveCycleIds());
    }
  }

  public computeScopeLockKey(scope: PolicyScope): string {
    return computeCanonicalScopeLockKey(scope);
  }
}
