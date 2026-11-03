import os from 'node:os';
import type { ITelemetryObservationRepository, TelemetryObservationSchedule } from '@infloura/database';
import type { AnalyticsEngine } from '../analytics/analytics-engine.js';
import type { ITelemetryObserverProvider } from './provider.interface.js';
import type { TelemetryObserverWorkerOptions } from './types.js';

export class TelemetryObserverWorker {
  public readonly workerId: string;
  private readonly pollIntervalMs: number;
  private readonly leaseDurationMs: number;
  private readonly batchSize: number;

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private isPolling = false;
  private startedAt: number | null = null;
  private lastPollAt: string | null = null;

  constructor(
    private readonly observationRepo: ITelemetryObservationRepository,
    private readonly analyticsEngine: AnalyticsEngine,
    private readonly provider: ITelemetryObserverProvider,
    options?: TelemetryObserverWorkerOptions
  ) {
    this.workerId =
      options?.workerId ??
      `observer_worker_${os.hostname()}_${process.pid}_${Math.random().toString(36).substring(2, 6)}`;
    this.pollIntervalMs = options?.pollIntervalMs ?? 5000;
    this.leaseDurationMs = options?.leaseDurationMs ?? 300_000;
    this.batchSize = options?.batchSize ?? 5;

    if (options?.autoStart) {
      this.start();
    }
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();
    this.lastPollAt = new Date().toISOString();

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
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getLastPollAt(): string | null {
    return this.lastPollAt;
  }

  public markStarted(): void {
    this.running = true;
    this.startedAt = Date.now();
    this.lastPollAt = new Date().toISOString();
  }

  public markStopped(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async runOnce(): Promise<{ claimed: number; completed: number; failed: number }> {
    return this.tick();
  }

  public recordPoll(): void {
    this.lastPollAt = new Date().toISOString();
  }

  public isStalled(maxStallMs = 60_000): boolean {
    if (!this.running) return false;
    if (this.startedAt && Date.now() - this.startedAt < 30_000) {
      return false;
    }
    if (!this.lastPollAt) return true;
    return Date.now() - new Date(this.lastPollAt).getTime() > maxStallMs;
  }

  /**
   * Main observer execution tick.
   * 1. Reaps expired exhausted leases to FAILED
   * 2. Claims due checkpoints atomically with lease_generation fencing
   * 3. Collects provider telemetry OUTSIDE any database transaction
   * 4. Ingests observations and completes checkpoint atomically
   */
  public async tick(): Promise<{ claimed: number; completed: number; failed: number }> {
    if (this.isPolling) {
      return { claimed: 0, completed: 0, failed: 0 };
    }

    this.isPolling = true;
    this.recordPoll();

    let claimedCount = 0;
    let completedCount = 0;
    let failedCount = 0;

    try {
      // Step 1: Zombie Lease Recovery Sweep
      await this.observationRepo.recoverExhaustedExpiredLeases();

      // Step 2: Claim Eligible Due Checkpoints
      const claimedSchedules = await this.observationRepo.claimEligibleCheckpoints({
        workerId: this.workerId,
        leaseDurationMs: this.leaseDurationMs,
        batchSize: this.batchSize,
      });

      claimedCount = claimedSchedules.length;

      // Step 3: Process each claimed schedule
      for (const schedule of claimedSchedules) {
        try {
          const res = await this.processSchedule(schedule);
          if (res) {
            completedCount++;
          } else {
            failedCount++;
          }
        } catch {
          failedCount++;
        }
      }

      return { claimed: claimedCount, completed: completedCount, failed: failedCount };
    } finally {
      this.isPolling = false;
      this.recordPoll();
    }
  }

  private async processSchedule(schedule: TelemetryObservationSchedule): Promise<boolean> {
    try {
      // 1. Fetch metrics from provider OUTSIDE any SQLite transaction
      const rawMetrics = await this.provider.collectMetrics({
        actionId: schedule.actionId,
        channel: schedule.channel,
        checkpointWindow: schedule.checkpointWindow,
        windowStart: schedule.windowStart,
        windowEnd: schedule.windowEnd,
      });

      // 2. Ingest observations through AnalyticsEngine
      const observationIds: string[] = [];
      const retrievedAt = new Date().toISOString();

      for (const metric of rawMetrics) {
        const ingestRes = await this.analyticsEngine.ingestObservation({
          actionId: schedule.actionId,
          channel: schedule.channel,
          metricName: metric.metricName,
          metricCategory: metric.metricCategory,
          metricValue: metric.metricValue,
          unit: metric.unit,
          qualityStatus: metric.qualityStatus,
          qualityReason: metric.qualityReason,
          rawPayload: metric.rawPayload || {},
          provenance: {
            sourceType: metric.sourceType || 'MOCK_ADAPTER',
            provider: metric.provider || 'MOCK_TEST_PROVIDER',
            reliabilityTier: metric.reliabilityTier || 'UNVERIFIED_SELF_REPORTED',
            sourceReferenceId: `obs_src_${schedule.actionId}`,
            retrievedAt,
            observationPeriodStart: schedule.windowStart,
            observationPeriodEnd: schedule.windowEnd,
            isDerived: false,
            rawPayloadHash: `hash_${metric.metricName}_${schedule.checkpointWindow}`,
          },
        });

        observationIds.push(ingestRes.observation.id);
      }

      // 3. Atomically complete checkpoint with fencing check
      const completed = await this.observationRepo.completeCheckpoint(
        schedule.id,
        this.workerId,
        schedule.leaseGeneration,
        observationIds
      );

      return completed;
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);

      if (schedule.attemptCount < schedule.maxAttempts) {
        const delaySeconds = Math.min(3600, 5 * Math.pow(2, schedule.attemptCount - 1));
        const nextAttemptAt = new Date(Date.now() + delaySeconds * 1000).toISOString();

        await this.observationRepo.rescheduleRetry(
          schedule.id,
          this.workerId,
          schedule.leaseGeneration,
          nextAttemptAt,
          errorMsg
        );
      } else {
        await this.observationRepo.markFailed(
          schedule.id,
          this.workerId,
          schedule.leaseGeneration,
          `Retry limit exhausted: ${errorMsg}`
        );
      }

      return false;
    }
  }
}
