import type { MarketingCycle } from '@infloura/schemas';

export interface SchedulerOptions {
  checkIntervalMs?: number; // How often to check for due schedules (default: 10_000 ms)
  autoStart?: boolean;
}

export interface ScheduleTickResult {
  scheduleId: string;
  cycleId?: string | undefined;
  status: 'TRIGGERED' | 'SKIPPED' | 'ALREADY_RUN' | 'ERROR';
  reason?: string | undefined;
}

export interface IScheduler {
  start(): void;
  stop(): void;
  isRunning(): boolean;
  triggerSchedule(scheduleId: string): Promise<MarketingCycle>;
  tick(): Promise<ScheduleTickResult[]>;
}
