import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';

/**
 * Durable Outbox & Offline Resilience Schemas
 */

export const OutboxStatusSchema = z.enum([
  'PENDING',
  'SENT',
  'FAILED',
  'DEAD_LETTER',
]);

export const OutboxEventTypeSchema = z.enum([
  'CAMPAIGN_CREATED',
  'REFERRAL_LINK_REGISTERED',
  'CONTENT_SYNC',
  'TELEMETRY_ACK',
  'EXECUTE_MARKETING_ACTION',
]);

export const InstaFlowOutboxEventSchema = z.object({
  id: IdSchema,
  eventType: OutboxEventTypeSchema,
  idempotencyKey: z.string().optional().nullable(),
  payload: z.record(z.unknown()),
  status: OutboxStatusSchema,
  retryCount: z.number().int().min(0).default(0),
  maxRetries: z.number().int().min(1).default(5),
  lastAttemptAt: IsoDateTimeSchema.optional().nullable(),
  nextAttemptAt: IsoDateTimeSchema.optional().nullable(),
  errorLog: z.string().optional().nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

export const CreateOutboxEventInputSchema = InstaFlowOutboxEventSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  retryCount: true,
  status: true,
}).extend({
  status: OutboxStatusSchema.default('PENDING').optional(),
  retryCount: z.number().int().min(0).default(0).optional(),
  maxRetries: z.number().int().min(1).default(5).optional(),
});

export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;
export type OutboxEventType = z.infer<typeof OutboxEventTypeSchema>;
export type InstaFlowOutboxEvent = z.infer<typeof InstaFlowOutboxEventSchema>;
export type CreateOutboxEventInput = z.infer<typeof CreateOutboxEventInputSchema>;
