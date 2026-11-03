import type {
  InstaFlowOutboxEvent,
  CreateOutboxEventInput,
  OutboxStatus,
  OutboxEventType,
} from '@infloura/schemas';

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
  leaseDurationMs?: number | undefined;
  maxRetries?: number | undefined;
}

export interface InscribeDispatchStateOptions {
  jobId: string;
  workerId: string;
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
    | 'LEASE_MISMATCH_OR_EXPIRED'
    | 'DISPATCH_STATE_ALREADY_INSCRIBED'
    | 'PROCESS_LEASE_LOST_OR_EXPIRED'
    | 'APPROVAL_REVOKED_OR_EXPIRED'
    | 'HASH_MISMATCH'
    | undefined;
}

export interface IOutboxRepository {
  enqueue(input: CreateOutboxEventInput & { id?: string }): Promise<InstaFlowOutboxEvent>;
  getById(id: string): Promise<InstaFlowOutboxEvent | null>;
  getByIdempotencyKey(key: string, eventType?: string): Promise<InstaFlowOutboxEvent | null>;
  list(options?: OutboxFilterOptions): Promise<InstaFlowOutboxEvent[]>;
  claimEligibleEvents(options: ClaimOutboxOptions): Promise<InstaFlowOutboxEvent[]>;
  inscribeDispatchState(options: InscribeDispatchStateOptions): Promise<InscribeDispatchResult>;
  markSent(id: string): Promise<InstaFlowOutboxEvent | null>;
  markFailed(id: string, errorLog: string, nextAttemptAt?: string | null): Promise<InstaFlowOutboxEvent | null>;
  markDeadLetter(id: string, errorLog: string): Promise<InstaFlowOutboxEvent | null>;
  rescheduleRetry(id: string, nextAttemptAt: string): Promise<InstaFlowOutboxEvent | null>;
  updateEvent?(id: string, updates: Partial<InstaFlowOutboxEvent>): Promise<InstaFlowOutboxEvent | null>;
}

