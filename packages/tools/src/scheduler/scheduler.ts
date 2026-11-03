import type { MarketingCycle, MarketingSchedule } from '@infloura/schemas';
import type { IScheduleRepository } from '@infloura/database';
import type { MarketingOrchestrator } from '../orchestrator/marketing-orchestrator.js';
import type { IScheduler, SchedulerOptions, ScheduleTickResult } from './types.js';

/**
 * Calculates a deterministic UTC bucket string based on the schedule interval.
 * Rounds the timestamp to the nearest interval bucket to prevent duplicate cycle creation.
 */
export function computeScheduleBucketKey(scheduleId: string, intervalMs: number, dateMs = Date.now()): string {
  const bucket = Math.floor(dateMs / Math.max(intervalMs, 60_000));
  return `sched_${scheduleId}_${bucket}`;
}

export class IntervalScheduler implements IScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private isTicking = false;
  private readonly checkIntervalMs: number;
  private startedAt: number | null = null;
  private lastTickAt: string | null = null;

  constructor(
    private readonly scheduleRepo: IScheduleRepository,
    private readonly orchestrator: MarketingOrchestrator,
    options?: SchedulerOptions
  ) {
    this.checkIntervalMs = options?.checkIntervalMs ?? 10_000; // 10 seconds
    if (options?.autoStart) {
      this.start();
    }
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();
    this.lastTickAt = new Date().toISOString();
    this.timer = setInterval(() => {
      void this.tick().catch(() => {
        // Safe unhandled error absorption in timer loop
      });
    }, this.checkIntervalMs);
  }

  public stop(): void {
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

  /**
   * Executes a single scheduler tick, scanning due schedules and creating cycles idempotently.
   */
  public async tick(): Promise<ScheduleTickResult[]> {
    if (this.isTicking) return [];
    this.isTicking = true;

    const results: ScheduleTickResult[] = [];
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    try {
      // Find all enabled schedules that are due
      const dueSchedules = await this.scheduleRepo.listSchedules({
        enabled: true,
        dueBefore: nowIso,
      });

      for (const schedule of dueSchedules) {
        try {
          const res = await this.executeScheduleTick(schedule, nowMs);
          results.push(res);
        } catch (err: unknown) {
          results.push({
            scheduleId: schedule.id,
            status: 'ERROR',
            reason: (err as Error)?.message || String(err),
          });
        }
      }
    } finally {
      this.isTicking = false;
      this.lastTickAt = new Date().toISOString();
    }

    return results;
  }

  /**
   * Manually triggers a schedule immediately outside of its regular interval.
   */
  public async triggerSchedule(scheduleId: string): Promise<MarketingCycle> {
    const schedule = await this.scheduleRepo.getScheduleById(scheduleId);
    if (!schedule) {
      throw new Error(`Schedule with ID "${scheduleId}" not found.`);
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const idempotencyKey = `sched_manual_${schedule.id}_${now.getTime()}_${Math.random().toString(36).substring(2, 6)}`;
    const correlationId = `corr_sched_manual_${schedule.id}_${now.getTime()}`;

    const cycle = await this.orchestrator.startCycle({
      triggerType: schedule.triggerType,
      scope: schedule.scope,
      correlationId,
      idempotencyKey,
      maxStageAttempts: schedule.maxStageAttempts,
      metadata: {
        ...schedule.metadata,
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        triggeredManually: true,
      },
    });

    let nextRunAt: string | null = schedule.nextRunAt;
    if (schedule.intervalMs) {
      nextRunAt = new Date(now.getTime() + schedule.intervalMs).toISOString();
    }

    await this.scheduleRepo.recordScheduleExecution(
      schedule.id,
      cycle.id,
      nowIso,
      nextRunAt
    );

    return cycle;
  }

  private async executeScheduleTick(
    schedule: MarketingSchedule,
    nowMs: number
  ): Promise<ScheduleTickResult> {
    const interval = schedule.intervalMs ?? 3600_000; // default 1 hour if unspecified
    const idempotencyKey = computeScheduleBucketKey(schedule.id, interval, nowMs);
    const correlationId = `corr_sched_${schedule.id}_${nowMs}`;

    const cycle = await this.orchestrator.startCycle({
      triggerType: schedule.triggerType,
      scope: schedule.scope,
      correlationId,
      idempotencyKey,
      maxStageAttempts: schedule.maxStageAttempts,
      metadata: {
        ...schedule.metadata,
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        scheduledTickAt: new Date(nowMs).toISOString(),
      },
    });

    // Compute next future run
    const nextRunAt = new Date(nowMs + interval).toISOString();

    await this.scheduleRepo.recordScheduleExecution(
      schedule.id,
      cycle.id,
      new Date(nowMs).toISOString(),
      nextRunAt
    );

    return {
      scheduleId: schedule.id,
      cycleId: cycle.id,
      status: 'TRIGGERED',
    };
  }
}
