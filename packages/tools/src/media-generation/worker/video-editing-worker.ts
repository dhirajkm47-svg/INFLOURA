import crypto from 'node:crypto';
import type { VideoEditingJob } from '@infloura/schemas';
import {
  VideoEditingLeaseFencedError,
  type IVideoEditingJobRepository,
} from '@infloura/database';

export class VideoEditingWorkerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoEditingWorkerConfigError';
  }
}

export type VideoEditingProcessorResult =
  | { ok: true }
  | { ok: false; errorCode: string; retryable: boolean };

export interface IVideoEditingJobProcessor {
  process(
    job: VideoEditingJob,
    context: {
      abortSignal: AbortSignal;
      renewLease: () => Promise<VideoEditingJob>;
    }
  ): Promise<VideoEditingProcessorResult>;
}

export interface VideoEditingWorkerOptions {
  jobRepo: IVideoEditingJobRepository;
  processor?: IVideoEditingJobProcessor | undefined;
  enabled?: boolean | undefined;
  workerId?: string | undefined;
  leaseDurationMs?: number | undefined;
  leaseRenewIntervalMs?: number | undefined;
  pollIntervalMs?: number | undefined;
  concurrencyLimit?: number | undefined;
  shutdownTimeoutMs?: number | undefined;
  retryBackoffBaseMs?: number | undefined;
}

export interface VideoEditingWorkerDrainResult {
  drained: boolean;
  timedOutCount: number;
}

/**
 * Disabled-by-default durable worker foundation for Milestone 2.
 * Runs within the existing API process & SQLite boundary; never claims jobs when disabled,
 * fails closed if enabled without a processor, and drains boundedly on shutdown.
 */
export class VideoEditingWorker {
  public readonly workerId: string;
  public readonly enabled: boolean;
  public readonly concurrencyLimit: number;

  private readonly jobRepo: IVideoEditingJobRepository;
  private readonly processor: IVideoEditingJobProcessor | undefined;
  private readonly leaseDurationMs: number;
  private readonly leaseRenewIntervalMs: number;
  private readonly pollIntervalMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly retryBackoffBaseMs: number;

  private pollTimer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isStopping = false;
  private readonly activeTasks = new Map<string, Promise<void>>();
  private readonly activeControllers = new Map<string, AbortController>();
  private activeStopPromise: Promise<VideoEditingWorkerDrainResult> | null = null;

  constructor(options: VideoEditingWorkerOptions) {
    this.enabled = options.enabled ?? false;
    this.processor = options.processor;
    this.jobRepo = options.jobRepo;
    this.workerId = options.workerId || `vedit_worker_${crypto.randomUUID()}`;
    this.leaseDurationMs = options.leaseDurationMs ?? 60_000;
    this.leaseRenewIntervalMs = Math.max(
      25,
      Math.floor(options.leaseRenewIntervalMs ?? Math.floor(this.leaseDurationMs / 3))
    );
    this.pollIntervalMs = options.pollIntervalMs ?? 5_000;
    this.concurrencyLimit = Math.max(1, Math.floor(options.concurrencyLimit ?? 1));
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 65_000;
    this.retryBackoffBaseMs = options.retryBackoffBaseMs ?? 5_000;

    if (this.enabled && !this.processor) {
      throw new VideoEditingWorkerConfigError(
        'VideoEditingWorker cannot be enabled without a valid IVideoEditingJobProcessor.'
      );
    }
  }

  public getStatus(): {
    enabled: boolean;
    isRunning: boolean;
    isStopping: boolean;
    activeCount: number;
    concurrencyLimit: number;
  } {
    return {
      enabled: this.enabled,
      isRunning: this.isRunning,
      isStopping: this.isStopping,
      activeCount: this.activeTasks.size,
      concurrencyLimit: this.concurrencyLimit,
    };
  }

  public start(): void {
    if (!this.enabled) {
      return;
    }
    if (!this.processor) {
      throw new VideoEditingWorkerConfigError(
        'VideoEditingWorker cannot start without a valid IVideoEditingJobProcessor.'
      );
    }
    if (this.isRunning || this.isStopping) {
      return;
    }
    this.isRunning = true;
    this.scheduleNextPoll();
  }

  private scheduleNextPoll(): void {
    if (!this.isRunning || this.isStopping) {
      return;
    }
    this.pollTimer = setTimeout(async () => {
      try {
        await this.pollOnce();
      } catch {
        // Absorb top-level poll errors to keep worker loop resilient
      } finally {
        this.scheduleNextPoll();
      }
    }, this.pollIntervalMs);
  }

  public async pollOnce(): Promise<number> {
    if (!this.enabled || !this.processor || this.isStopping) {
      return 0;
    }

    let claimedCount = 0;
    while (!this.isStopping && this.activeTasks.size < this.concurrencyLimit) {
      const job = await this.jobRepo.claimNextDueJob(this.workerId, this.leaseDurationMs);
      if (!job) {
        break;
      }
      claimedCount++;
      const taskPromise = this.executeJob(job).finally(() => {
        this.activeTasks.delete(job.id);
      });
      this.activeTasks.set(job.id, taskPromise);
    }

    return claimedCount;
  }

  private async executeJob(job: VideoEditingJob): Promise<void> {
    const controller = new AbortController();
    this.activeControllers.set(job.id, controller);
    const processor = this.processor!;
    let currentEpoch = job.leaseEpoch;
    let leaseFenced = false;
    let activeRenewPromise: Promise<VideoEditingJob> | null = null;

    const performRenew = async (): Promise<VideoEditingJob> => {
      if (leaseFenced || controller.signal.aborted) {
        throw new VideoEditingLeaseFencedError(`Lease already fenced for video job "${job.id}".`);
      }
      if (activeRenewPromise) {
        return activeRenewPromise;
      }
      activeRenewPromise = this.jobRepo
        .renewLease(job.id, this.workerId, currentEpoch, this.leaseDurationMs)
        .then((renewed) => {
          currentEpoch = renewed.leaseEpoch;
          return renewed;
        })
        .catch((err: unknown) => {
          if (err instanceof VideoEditingLeaseFencedError) {
            leaseFenced = true;
            controller.abort(err);
          }
          throw err;
        })
        .finally(() => {
          activeRenewPromise = null;
        });

      return activeRenewPromise;
    };

    const renewTimer = setInterval(() => {
      if (leaseFenced || controller.signal.aborted || this.isStopping || activeRenewPromise) {
        return;
      }
      void performRenew().catch(() => {
        // Fencing already aborts controller; transient DB busy absorbed until next interval or expiry
      });
    }, this.leaseRenewIntervalMs);

    try {
      const result = await processor.process(job, {
        abortSignal: controller.signal,
        renewLease: performRenew,
      });

      if (leaseFenced) {
        return;
      }

      if (result.ok) {
        await this.jobRepo.completeJob(job.id, this.workerId, currentEpoch);
      } else {
        const backoffMs = this.retryBackoffBaseMs * Math.pow(2, Math.max(0, job.attemptCount - 1));
        await this.jobRepo.failOrRetryJob(
          job.id,
          this.workerId,
          currentEpoch,
          result.errorCode,
          result.retryable,
          backoffMs
        );
      }
    } catch (err: unknown) {
      if (err instanceof VideoEditingLeaseFencedError || leaseFenced) {
        return;
      }
      const backoffMs = this.retryBackoffBaseMs * Math.pow(2, Math.max(0, job.attemptCount - 1));
      try {
        await this.jobRepo.failOrRetryJob(
          job.id,
          this.workerId,
          currentEpoch,
          'PROCESSOR_EXCEPTION',
          true,
          backoffMs
        );
      } catch (fenceErr: unknown) {
        if (fenceErr instanceof VideoEditingLeaseFencedError) {
          return;
        }
      }
    } finally {
      clearInterval(renewTimer);
      this.activeControllers.delete(job.id);
    }
  }

  public markStopped(): void {
    this.isStopping = true;
    this.isRunning = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public async stop(timeoutMs?: number): Promise<VideoEditingWorkerDrainResult> {
    if (this.activeStopPromise) {
      return this.activeStopPromise;
    }

    this.markStopped();

    const effectiveTimeoutMs = timeoutMs ?? this.shutdownTimeoutMs;

    this.activeStopPromise = (async (): Promise<VideoEditingWorkerDrainResult> => {
      if (this.activeTasks.size === 0) {
        return { drained: true, timedOutCount: 0 };
      }

      let timer: NodeJS.Timeout | undefined;
      const drainAll = Promise.allSettled(Array.from(this.activeTasks.values())).then(() => true);
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), effectiveTimeoutMs);
      });

      const drained = await Promise.race([drainAll, timeout]);
      if (timer) clearTimeout(timer);

      if (!drained) {
        for (const ctrl of this.activeControllers.values()) {
          if (!ctrl.signal.aborted) {
            ctrl.abort(new Error('VideoEditingWorker shutdown drain timed out.'));
          }
        }
      }

      return {
        drained,
        timedOutCount: drained ? 0 : this.activeTasks.size,
      };
    })().finally(() => {
      this.activeStopPromise = null;
    });

    return this.activeStopPromise;
  }
}
