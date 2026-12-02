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
  'QUARANTINED',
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
  claimToken: z.string().optional().nullable(),
  claimEpoch: z.number().int().min(0).default(0).optional(),
  ownerInstanceId: z.string().default('').optional(),
  leaseExpiresAt: IsoDateTimeSchema.optional().nullable(),
  quarantinedAt: IsoDateTimeSchema.optional().nullable(),
  quarantineReason: z.string().optional().nullable(),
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
  claimToken: true,
  claimEpoch: true,
  ownerInstanceId: true,
  leaseExpiresAt: true,
  quarantinedAt: true,
  quarantineReason: true,
}).extend({
  status: OutboxStatusSchema.default('PENDING').optional(),
  retryCount: z.number().int().min(0).default(0).optional(),
  maxRetries: z.number().int().min(1).default(5).optional(),
});

/**
 * Step 70 Unit 5: Durable Orphaned Receipts & Quarantine Reconciliation Schemas
 */

export const OutboxOrphanedReceiptSchema = z.object({
  id: IdSchema,
  outboxEventId: IdSchema,
  claimToken: z.string(),
  claimEpoch: z.number().int().min(0),
  workerId: z.string(),
  processInstanceId: z.string(),
  externalReferenceId: z.string(),
  correlationId: z.string(),
  receiptPayload: z.string(),
  detectedAt: IsoDateTimeSchema,
});

export const OutboxQuarantineResolutionSchema = z.enum([
  'CONFIRMED_EXTERNAL_SUCCESS',
  'CONFIRMED_EXTERNAL_ABSENCE',
  'PERMANENT_ABORT',
]);

export const OutboxQuarantineReconciliationSchema = z.object({
  id: IdSchema,
  outboxEventId: IdSchema,
  resolutionType: OutboxQuarantineResolutionSchema,
  operatorId: z.string(),
  verificationMethod: z.string(),
  verificationReference: z.string(),
  verificationEvidence: z.string(),
  verificationHash: z.string(),
  originalDispatchCorrelationId: z.string(),
  originalIdempotencyKey: z.string(),
  notes: z.string(),
  reconciledAt: IsoDateTimeSchema,
});

export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;
export type OutboxEventType = z.infer<typeof OutboxEventTypeSchema>;
export type InstaFlowOutboxEvent = z.infer<typeof InstaFlowOutboxEventSchema>;
export type CreateOutboxEventInput = z.infer<typeof CreateOutboxEventInputSchema>;
export type OutboxOrphanedReceipt = z.infer<typeof OutboxOrphanedReceiptSchema>;
export type OutboxQuarantineResolution = z.infer<typeof OutboxQuarantineResolutionSchema>;
export type OutboxQuarantineReconciliation = z.infer<typeof OutboxQuarantineReconciliationSchema>;
