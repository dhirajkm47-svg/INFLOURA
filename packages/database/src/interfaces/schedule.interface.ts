import type {
  MarketingSchedule,
  CreateScheduleInput,
  UpdateScheduleInput,
  WorkerHeartbeat,
  WorkerStatus,
} from '@infloura/schemas';

export interface ScheduleFilterOptions {
  enabled?: boolean | undefined;
  dueBefore?: string | undefined; // ISO timestamp
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface IScheduleRepository {
  createSchedule(input: CreateScheduleInput): Promise<MarketingSchedule>;
  getScheduleById(id: string): Promise<MarketingSchedule | null>;
  updateSchedule(id: string, input: UpdateScheduleInput): Promise<MarketingSchedule>;
  deleteSchedule(id: string): Promise<boolean>;
  listSchedules(filter?: ScheduleFilterOptions): Promise<MarketingSchedule[]>;
  recordScheduleExecution(
    id: string,
    cycleId: string,
    executedAt: string,
    nextRunAt: string | null
  ): Promise<MarketingSchedule>;
}

export interface IWorkerHeartbeatRepository {
  upsertHeartbeat(heartbeat: WorkerHeartbeat): Promise<WorkerHeartbeat>;
  getHeartbeat(workerId: string): Promise<WorkerHeartbeat | null>;
  listHeartbeats(options?: {
    workerType?: string | undefined;
    status?: WorkerStatus | undefined;
    activeAfter?: string | undefined; // ISO timestamp
  }): Promise<WorkerHeartbeat[]>;
  updateStatus(workerId: string, status: WorkerStatus): Promise<boolean>;
  reapDeadWorkers(cutoffIso: string): Promise<number>;
  pruneStaleHeartbeats(cutoffIso: string, excludeWorkerId?: string): Promise<number>;
}
