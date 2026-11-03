import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';
import { PolicyScopeSchema } from './optimization.js';
import { CycleTriggerTypeSchema } from './orchestrator.js';

/**
 * Marketing Schedule Schema
 */
export const MarketingScheduleSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(200),
  enabled: z.boolean().default(true),
  intervalMs: z.number().int().positive().nullable().default(null),
  cronExpression: z.string().nullable().default(null),
  scope: PolicyScopeSchema,
  triggerType: CycleTriggerTypeSchema.default('SCHEDULED_CRON'),
  maxStageAttempts: z.number().int().positive().default(3),
  metadata: z.record(z.unknown()).default({}),
  lastRunAt: IsoDateTimeSchema.nullable().default(null),
  nextRunAt: IsoDateTimeSchema.nullable().default(null),
  lastCycleId: IdSchema.nullable().default(null),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type MarketingSchedule = z.infer<typeof MarketingScheduleSchema>;

/**
 * Create Schedule Input Schema
 */
export const CreateScheduleInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(200),
  enabled: z.boolean().optional().default(true),
  intervalMs: z.number().int().positive().optional(),
  cronExpression: z.string().optional(),
  scope: PolicyScopeSchema,
  triggerType: CycleTriggerTypeSchema.optional().default('SCHEDULED_CRON'),
  maxStageAttempts: z.number().int().positive().max(10).optional().default(3),
  metadata: z.record(z.unknown()).optional().default({}),
});
export type CreateScheduleInput = z.input<typeof CreateScheduleInputSchema>;

/**
 * Update Schedule Input Schema
 */
export const UpdateScheduleInputSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  enabled: z.boolean().optional(),
  intervalMs: z.number().int().positive().nullable().optional(),
  cronExpression: z.string().nullable().optional(),
  scope: PolicyScopeSchema.optional(),
  maxStageAttempts: z.number().int().positive().max(10).optional(),
  metadata: z.record(z.unknown()).optional(),
  nextRunAt: IsoDateTimeSchema.nullable().optional(),
});
export type UpdateScheduleInput = z.input<typeof UpdateScheduleInputSchema>;

/**
 * Worker Process Types
 */
export const WorkerTypeSchema = z.enum([
  'CYCLE_WORKER',
  'OUTBOX_WORKER',
  'UNIFIED_WORKER',
]);
export type WorkerType = z.infer<typeof WorkerTypeSchema>;

/**
 * Worker Liveness Statuses
 */
export const WorkerStatusSchema = z.enum([
  'ONLINE',
  'SHUTTING_DOWN',
  'DEAD',
]);
export type WorkerStatus = z.infer<typeof WorkerStatusSchema>;

/**
 * Worker Heartbeat Schema
 */
export const WorkerHeartbeatSchema = z.object({
  workerId: z.string().min(1),
  workerType: WorkerTypeSchema,
  hostname: z.string().min(1),
  pid: z.number().int().nonnegative(),
  status: WorkerStatusSchema,
  startedAt: IsoDateTimeSchema,
  lastHeartbeatAt: IsoDateTimeSchema,
  activeCycleIds: z.array(z.string()).default([]),
  activeJobsCount: z.number().int().nonnegative().default(0),
  concurrencyLimit: z.number().int().positive().default(2),
  metadata: z.record(z.unknown()).default({}),
});
export type WorkerHeartbeat = z.infer<typeof WorkerHeartbeatSchema>;

/**
 * Aggregated Worker Status Report (Returned by GET /v1/worker/status)
 */
export const WorkerStatusReportSchema = z.object({
  overallStatus: z.enum(['ONLINE', 'DEGRADED', 'OFFLINE']),
  activeWorkersCount: z.number().int().nonnegative(),
  totalActiveJobs: z.number().int().nonnegative(),
  workers: z.array(WorkerHeartbeatSchema),
  timestamp: IsoDateTimeSchema,
});
export type WorkerStatusReport = z.infer<typeof WorkerStatusReportSchema>;
