import type {
  InstaFlowOutboxEvent,
  CreateOutboxEventInput,
  OutboxStatus,
  OutboxEventType,
  OutboxOrphanedReceipt,
} from '@infloura/schemas';
import type { WorkerFencingContext, WriterTestHooks } from './cycle.interface.js';

export interface ActionDispatchState {
  readonly attempt: number;
  readonly initiatedAt: string;
  readonly correlationId: string;
}

export interface OutboxFilterOptions {
  status?: OutboxStatus | undefined;
  eventType?: OutboxEventType | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface ClaimOutboxOptions {
  batchSize: number;
  workerId?: string | undefined;
  ownerInstanceId?: string | undefined;
  leaseDurationMs?: number | undefined;
  maxRetries?: number | undefined;
}

export interface InscribeDispatchStateOptions {
  jobId: string;
  claimToken?: string | undefined;
  expectedClaimEpoch?: number | undefined;
  workerId: string;
  ownerInstanceId?: string | undefined;
  processInstanceId: string;
  dispatchState: ActionDispatchState;
  expectedApprovalId: string;
  expectedDraftId: string;
  expectedVersion: number;
  expectedPayloadHash: string;
}

export interface InscribeDispatchResult {
  success: boolean;
  refusalReason?:
    | 'JOB_NOT_FOUND'
    | 'STATUS_NOT_PENDING'
    | 'CLAIM_TOKEN_MISMATCH'
    | 'CLAIM_EPOCH_MISMATCH'
    | 'OWNER_INSTANCE_MISMATCH'
    | 'WORKER_ID_MISMATCH'
    | 'LEASE_MISMATCH_OR_EXPIRED'
    | 'DISPATCH_STATE_ALREADY_INSCRIBED'
    | 'PROCESS_LEASE_LOST_OR_EXPIRED'
    | 'APPROVAL_REVOKED_OR_EXPIRED'
    | 'HASH_MISMATCH'
    | undefined;
}

// ---------------------------------------------------------------------------
// Strict All-or-None Fencing Types (No Partial<OutboxClaimFencing>)
// ---------------------------------------------------------------------------

export interface OutboxClaimFencing {
  readonly claimToken: string;
  readonly expectedClaimEpoch: number;
  readonly ownerInstanceId?: string | undefined;
  readonly workerId?: string | undefined;
}

export type UnfencedMutation = {
  readonly claimToken?: never | undefined;
  readonly expectedClaimEpoch?: never | undefined;
  readonly ownerInstanceId?: never | undefined;
  readonly workerId?: never | undefined;
};

export interface BaseMarkSentOptions {
  readonly externalReferenceId?: string | undefined;
  readonly correlationId?: string | undefined;
  readonly executedAt?: string | undefined;
  readonly isLateSuccess?: boolean | undefined;
  readonly safeMetadata?: Record<string, unknown> | undefined;
  readonly payloadUpdates?: Record<string, unknown> | undefined;
}
export type FencedMarkSentOptions = BaseMarkSentOptions & (OutboxClaimFencing | UnfencedMutation);

export interface BaseMarkFailedOptions {
  readonly errorLog: string;
  readonly nextAttemptAt?: string | null | undefined;
  readonly payloadUpdates?: Record<string, unknown> | undefined;
}
export type FencedMarkFailedOptions = BaseMarkFailedOptions & (OutboxClaimFencing | UnfencedMutation);

export interface BaseMarkQuarantinedOptions {
  readonly quarantineReason: string;
  readonly errorLog: string;
  readonly payloadUpdates?: Record<string, unknown> | undefined;
}
export type FencedMarkQuarantinedOptions = BaseMarkQuarantinedOptions & OutboxClaimFencing;

export interface BaseMarkDeadLetterOptions {
  readonly errorLog: string;
  readonly payloadUpdates?: Record<string, unknown> | undefined;
}
export type FencedMarkDeadLetterOptions = BaseMarkDeadLetterOptions & (OutboxClaimFencing | UnfencedMutation);

export interface BaseRescheduleRetryOptions {
  readonly nextAttemptAt: string;
  readonly errorLog?: string | undefined;
  readonly payloadUpdates?: Record<string, unknown> | undefined;
}
export type FencedRescheduleRetryOptions = BaseRescheduleRetryOptions & (OutboxClaimFencing | UnfencedMutation);

export interface BaseUpdateEventOptions {
  readonly status?: OutboxStatus | undefined;
  readonly retryCount?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly lastAttemptAt?: string | null | undefined;
  readonly nextAttemptAt?: string | null | undefined;
  readonly errorLog?: string | null | undefined;
  readonly payload?: Record<string, unknown> | undefined;
}
export type FencedUpdateEventOptions = BaseUpdateEventOptions & (OutboxClaimFencing | UnfencedMutation);

export interface RecordOrphanedReceiptInput {
  readonly id?: string | undefined;
  readonly outboxEventId: string;
  readonly claimToken: string;
  readonly claimEpoch: number;
  readonly workerId: string;
  readonly processInstanceId: string;
  readonly externalReferenceId: string;
  readonly correlationId: string;
  readonly receiptPayload: string | Record<string, unknown>;
  readonly detectedAt?: string | undefined;
}

export interface RecoverPreDispatchClaimOptions {
  readonly jobId: string;
  readonly claimToken: string;
  readonly expectedClaimEpoch: number;
}

export interface SweepPreDispatchRecoveryResult {
  readonly recoveredCount: number;
  readonly quarantinedCount: number;
}

// ---------------------------------------------------------------------------
// Unified Repository Interfaces
// ---------------------------------------------------------------------------

export interface IOutboxRepository {
  enqueue(
    input: CreateOutboxEventInput & { id?: string },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<InstaFlowOutboxEvent>;
  getById(id: string): Promise<InstaFlowOutboxEvent | null>;
  getByIdempotencyKey(key: string, eventType?: string): Promise<InstaFlowOutboxEvent | null>;
  list(options?: OutboxFilterOptions): Promise<InstaFlowOutboxEvent[]>;
  claimEligibleEvents(options: ClaimOutboxOptions): Promise<InstaFlowOutboxEvent[]>;
  inscribeDispatchState(options: InscribeDispatchStateOptions): Promise<InscribeDispatchResult>;

  // Fenced & Backwards-Compatible Mutations:
  markSent(id: string, options?: FencedMarkSentOptions): Promise<InstaFlowOutboxEvent | null>;

  markFailed(id: string, options: FencedMarkFailedOptions): Promise<InstaFlowOutboxEvent | null>;
  markFailed(id: string, errorLog: string, nextAttemptAt?: string | null, fencing?: OutboxClaimFencing): Promise<InstaFlowOutboxEvent | null>;

  markQuarantined(id: string, options: FencedMarkQuarantinedOptions): Promise<InstaFlowOutboxEvent | null>;

  markDeadLetter(id: string, options: FencedMarkDeadLetterOptions): Promise<InstaFlowOutboxEvent | null>;
  markDeadLetter(id: string, errorLog: string, fencing?: OutboxClaimFencing): Promise<InstaFlowOutboxEvent | null>;

  rescheduleRetry(id: string, options: FencedRescheduleRetryOptions): Promise<InstaFlowOutboxEvent | null>;
  rescheduleRetry(id: string, nextAttemptAt: string, fencing?: OutboxClaimFencing): Promise<InstaFlowOutboxEvent | null>;

  // Mandatory updateEvent on IOutboxRepository:
  updateEvent(id: string, options: FencedUpdateEventOptions): Promise<InstaFlowOutboxEvent | null>;
  updateEvent(id: string, updates: Partial<InstaFlowOutboxEvent>, fencing?: OutboxClaimFencing): Promise<InstaFlowOutboxEvent | null>;

  // Recovery & Diagnostics:
  recoverExpiredPreDispatchClaim(options: RecoverPreDispatchClaimOptions): Promise<boolean>;
  sweepExpiredPreDispatchClaims(nowIso?: string): Promise<SweepPreDispatchRecoveryResult>;
  recordOrphanedReceipt(input: RecordOrphanedReceiptInput): Promise<OutboxOrphanedReceipt>;
}
