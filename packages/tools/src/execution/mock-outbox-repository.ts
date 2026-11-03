import crypto from 'node:crypto';
import type {
  CreateOutboxEventInput,
  InstaFlowOutboxEvent,
  OutboxEventType,
  OutboxStatus,
} from '@infloura/schemas';
import type {
  ClaimExecutionOutboxOptions,
  ExecutionOutboxFilterOptions,
  IExecutionOutboxRepository,
  InscribeDispatchStateOptions,
  InscribeDispatchResult,
} from './repository.interface.js';

/**
 * Deterministic In-Memory Outbox Repository for local unit testing and standalone execution evaluation.
 */
export class InMemoryOutboxRepository implements IExecutionOutboxRepository {
  private events: Map<string, InstaFlowOutboxEvent> = new Map();
  public mockProcessLeaseManager?: { isOwnerValid: (instanceId: string) => boolean } | undefined;
  public mockApprovalRepo?: { getById: (id: string) => Promise<any> } | undefined;

  async enqueue(input: CreateOutboxEventInput & { id?: string }): Promise<InstaFlowOutboxEvent> {
    const id = input.id || `obx_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    // Enforce execution-scoped partial unique constraint
    if (input.eventType === 'EXECUTE_MARKETING_ACTION' && input.idempotencyKey) {
      for (const existing of this.events.values()) {
        if (
          existing.eventType === 'EXECUTE_MARKETING_ACTION' &&
          existing.idempotencyKey === input.idempotencyKey
        ) {
          const err = new Error(
            `UNIQUE constraint failed: instaflow_outbox_events.idempotency_key (outbox_idempotency_key_uniq_idx)`
          );
          (err as any).code = 'SQLITE_CONSTRAINT_UNIQUE';
          throw err;
        }
      }
    }

    const record: InstaFlowOutboxEvent = {
      id,
      eventType: input.eventType as OutboxEventType,
      idempotencyKey: input.idempotencyKey || null,
      payload: input.payload,
      status: (input.status as OutboxStatus) || 'PENDING',
      retryCount: input.retryCount ?? 0,
      maxRetries: input.maxRetries ?? 5,
      lastAttemptAt: input.lastAttemptAt || null,
      nextAttemptAt: input.nextAttemptAt || null,
      errorLog: input.errorLog || null,
      createdAt: now,
      updatedAt: now,
    };

    this.events.set(id, record);
    return { ...record };
  }

  async getById(id: string): Promise<InstaFlowOutboxEvent | null> {
    const record = this.events.get(id);
    return record ? { ...record } : null;
  }

  async getByIdempotencyKey(
    key: string,
    eventType: string = 'EXECUTE_MARKETING_ACTION'
  ): Promise<InstaFlowOutboxEvent | null> {
    const match = Array.from(this.events.values()).find(
      (e) => e.eventType === eventType && e.idempotencyKey === key
    );
    return match ? { ...match } : null;
  }

  async list(options?: ExecutionOutboxFilterOptions): Promise<InstaFlowOutboxEvent[]> {
    let items = Array.from(this.events.values());

    if (options?.status) {
      items = items.filter((e) => e.status === options.status);
    }
    if (options?.eventType) {
      items = items.filter((e) => e.eventType === options.eventType);
    }

    items.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    const offset = options?.offset || 0;
    const limit = options?.limit || items.length;

    return items.slice(offset, offset + limit).map((e) => ({ ...e }));
  }

  async claimEligibleEvents(options: ClaimExecutionOutboxOptions): Promise<InstaFlowOutboxEvent[]> {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const batchSize = Math.max(1, options.batchSize);
    const leaseDurationMs = options.leaseDurationMs ?? 30_000;
    const leaseExpiresAt = new Date(nowMs + leaseDurationMs).toISOString();
    const workerId = options.workerId || 'default_worker';

    // 1. Sweeper for exhausted rows
    for (const evt of this.events.values()) {
      if (
        evt.status === 'PENDING' &&
        (evt.nextAttemptAt == null || new Date(evt.nextAttemptAt).getTime() <= nowMs) &&
        evt.retryCount >= evt.maxRetries
      ) {
        const payload = evt.payload as any;
        evt.status = 'DEAD_LETTER';
        evt.nextAttemptAt = null;
        evt.updatedAt = now;
        if (payload?.lease) {
          payload.lease = null;
        }
        if (payload?.dispatchState != null) {
          evt.errorLog =
            evt.errorLog ||
            `AMBIGUOUS_DISPATCH_TIMEOUT: Job reached retry exhaustion (${evt.retryCount}/${evt.maxRetries}) with an active dispatch marker inscribed. Retain marker for manual reconciliation.`;
        } else {
          evt.errorLog =
            evt.errorLog ||
            `RETRY_EXHAUSTED: Maximum attempt limit reached (${evt.retryCount}/${evt.maxRetries}). Transitioned to DEAD_LETTER.`;
        }
      }
    }

    // 2. Select eligible PENDING events based on authoritative max_retries column
    const pending = Array.from(this.events.values())
      .filter((e) => {
        if (e.status !== 'PENDING') return false;
        if (e.nextAttemptAt && new Date(e.nextAttemptAt).getTime() > nowMs) return false;
        if (e.retryCount >= e.maxRetries) return false;
        return true;
      })
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    const claimed: InstaFlowOutboxEvent[] = [];
    for (const evt of pending.slice(0, batchSize)) {
      evt.retryCount += 1;
      evt.lastAttemptAt = now;
      evt.nextAttemptAt = leaseExpiresAt;
      evt.updatedAt = now;
      const payload = (evt.payload || {}) as any;
      payload.lease = {
        ownerId: workerId,
        expiresAt: leaseExpiresAt,
      };
      evt.payload = payload;
      claimed.push({ ...evt });
    }

    return claimed;
  }

  async inscribeDispatchState(options: InscribeDispatchStateOptions): Promise<InscribeDispatchResult> {
    const event = this.events.get(options.jobId);
    if (!event) {
      return { success: false, refusalReason: 'JOB_NOT_FOUND' };
    }
    if (event.status !== 'PENDING') {
      return { success: false, refusalReason: 'STATUS_NOT_PENDING' };
    }

    const payload = event.payload as any;
    const nowMs = Date.now();

    if (
      !payload?.lease ||
      payload.lease.ownerId !== options.workerId ||
      new Date(payload.lease.expiresAt).getTime() <= nowMs
    ) {
      return { success: false, refusalReason: 'LEASE_MISMATCH_OR_EXPIRED' };
    }

    if (payload.dispatchState != null) {
      return { success: false, refusalReason: 'DISPATCH_STATE_ALREADY_INSCRIBED' };
    }

    if (this.mockProcessLeaseManager && !this.mockProcessLeaseManager.isOwnerValid(options.processInstanceId)) {
      return { success: false, refusalReason: 'PROCESS_LEASE_LOST_OR_EXPIRED' };
    }

    if (this.mockApprovalRepo) {
      const appr = await this.mockApprovalRepo.getById(options.expectedApprovalId);
      if (!appr || appr.status !== 'APPROVED' || (appr.expiresAt && new Date(appr.expiresAt).getTime() <= nowMs)) {
        return { success: false, refusalReason: 'APPROVAL_REVOKED_OR_EXPIRED' };
      }
      if (appr.payloadHash !== options.expectedPayloadHash) {
        return { success: false, refusalReason: 'HASH_MISMATCH' };
      }
    }

    payload.dispatchState = options.dispatchState;
    event.updatedAt = new Date().toISOString();
    return { success: true };
  }

  async markSent(id: string): Promise<InstaFlowOutboxEvent | null> {
    const record = this.events.get(id);
    if (!record) return null;

    const now = new Date().toISOString();
    record.status = 'SENT';
    record.nextAttemptAt = null;
    record.errorLog = null;
    record.updatedAt = now;

    this.events.set(id, record);
    return { ...record };
  }

  async markFailed(
    id: string,
    errorLog: string,
    nextAttemptAt?: string | null
  ): Promise<InstaFlowOutboxEvent | null> {
    const record = this.events.get(id);
    if (!record) return null;

    const now = new Date().toISOString();
    record.status = 'FAILED';
    record.errorLog = errorLog;
    record.nextAttemptAt = nextAttemptAt || null;
    record.updatedAt = now;

    this.events.set(id, record);
    return { ...record };
  }

  async markDeadLetter(id: string, errorLog: string): Promise<InstaFlowOutboxEvent | null> {
    const record = this.events.get(id);
    if (!record) return null;

    const now = new Date().toISOString();
    record.status = 'DEAD_LETTER';
    record.errorLog = errorLog;
    record.nextAttemptAt = null;
    record.updatedAt = now;

    this.events.set(id, record);
    return { ...record };
  }

  async rescheduleRetry(id: string, nextAttemptAt: string): Promise<InstaFlowOutboxEvent | null> {
    const record = this.events.get(id);
    if (!record) return null;

    const payload = record.payload as any;
    if (payload?.dispatchState != null) {
      const err = new Error('IllegalStateError: Cannot reset outbox event with in-flight or ambiguous dispatchState.');
      (err as any).code = 'ERR_ILLEGAL_DISPATCH_RESET';
      throw err;
    }

    const now = new Date().toISOString();
    record.status = 'PENDING';
    record.nextAttemptAt = nextAttemptAt;
    record.updatedAt = now;

    this.events.set(id, record);
    return { ...record };
  }

  async updateEvent(id: string, updates: Partial<InstaFlowOutboxEvent>): Promise<InstaFlowOutboxEvent | null> {
    const record = this.events.get(id);
    if (!record) return null;

    const now = new Date().toISOString();
    Object.assign(record, updates, { updatedAt: now });
    this.events.set(id, record);
    return { ...record };
  }
}
