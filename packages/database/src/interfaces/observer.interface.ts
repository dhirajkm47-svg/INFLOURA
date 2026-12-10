import type { WorkerFencingContext, WriterTestHooks } from './cycle.interface.js';

export type CheckpointWindow = '24H' | '48H' | '7D' | 'IMMEDIATE_DEV';
export type ObservationScheduleStatus = 'SCHEDULED' | 'COLLECTING' | 'COMPLETED' | 'FAILED' | 'SKIPPED';

export interface TelemetryObservationSchedule {
  id: string;
  cycleId?: string | null;
  actionId: string;
  outboxEventId: string;
  channel: string;
  checkpointWindow: CheckpointWindow;
  windowStart: string;
  windowEnd: string;
  dueAt: string;
  status: ObservationScheduleStatus;
  leaseOwner?: string | null;
  leaseExpiresAt?: string | null;
  leaseGeneration: number;
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt?: string | null;
  nextAttemptAt?: string | null;
  observationIds?: string[] | null;
  errorLog?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateScheduleInput {
  id?: string;
  cycleId?: string | null;
  actionId: string;
  outboxEventId: string;
  channel: string;
  checkpointWindow: CheckpointWindow;
  windowStart: string;
  windowEnd: string;
  dueAt: string;
  status?: ObservationScheduleStatus;
  maxAttempts?: number;
}

export interface ClaimCheckpointsOptions {
  workerId: string;
  leaseDurationMs: number;
  batchSize: number;
  nowIso?: string;
}

export type CreateTelemetryObservationScheduleInput = CreateScheduleInput;

export interface ITelemetryObservationRepository {
  scheduleCheckpoints(
    schedules: CreateScheduleInput[],
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<TelemetryObservationSchedule[]>;
  claimEligibleCheckpoints(options: ClaimCheckpointsOptions): Promise<TelemetryObservationSchedule[]>;
  completeCheckpoint(
    id: string,
    workerId: string,
    generation: number,
    observationIds: string[]
  ): Promise<boolean>;
  rescheduleRetry(
    id: string,
    workerId: string,
    generation: number,
    nextAttemptAt: string,
    errorLog: string
  ): Promise<boolean>;
  markFailed(
    id: string,
    workerId: string,
    generation: number,
    errorLog: string
  ): Promise<boolean>;
  recoverExhaustedExpiredLeases(nowIso?: string): Promise<number>;
  getCheckpointsByActionId(actionId: string): Promise<TelemetryObservationSchedule[]>;
  listSchedulesForAction(actionId: string): Promise<TelemetryObservationSchedule[]>;
  getById(id: string): Promise<TelemetryObservationSchedule | null>;
}
