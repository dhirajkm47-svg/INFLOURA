import crypto from 'node:crypto';
import type {
  CreateOutboxEventInput,
  InstaFlowOutboxEvent,
  OutboxEventType,
  OutboxStatus,
  OutboxOrphanedReceipt,
} from '@infloura/schemas';
import type {
  ClaimExecutionOutboxOptions,
  ExecutionOutboxFilterOptions,
  IExecutionOutboxRepository,
  InscribeDispatchStateOptions,
  InscribeDispatchResult,
  OutboxClaimFencing,
  FencedMarkSentOptions,
  FencedMarkFailedOptions,
  FencedMarkQuarantinedOptions,
  FencedMarkDeadLetterOptions,
  FencedRescheduleRetryOptions,
  FencedUpdateEventOptions,
  RecordOrphanedReceiptInput,
  RecoverPreDispatchClaimOptions,
  SweepPreDispatchRecoveryResult,
} from './repository.interface.js';
import {
  OutboxEventNotFoundError,
  OutboxClaimFencedError,
  OutboxMutationFencedError,
  OutboxIllegalDispatchResetError,
  OutboxLateSuccessSupersededError,
} from '@infloura/database';

interface NormalizedFencing {
  isFenced: boolean;
  claimToken?: string;
  expectedClaimEpoch?: number;
  ownerInstanceId?: string;
  workerId?: string;
}

/**
 * Deterministic In-Memory Outbox Repository for local unit testing and standalone execution evaluation.
 * Guarantees behavioral parity with SqliteOutboxRepository.
 */
export class InMemoryOutboxRepository implements IExecutionOutboxRepository {
  private events: Map<string, InstaFlowOutboxEvent> = new Map();
  private orphanedReceipts: Map<string, OutboxOrphanedReceipt> = new Map();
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
      claimToken: null,
      claimEpoch: 0,
      ownerInstanceId: '',
      leaseExpiresAt: null,
      quarantinedAt: null,
      quarantineReason: null,
      retryCount: input.retryCount ?? 0,
      maxRetries: input.maxRetries ?? 5,
      lastAttemptAt: input.lastAttemptAt || null,
      nextAttemptAt: input.nextAttemptAt || null,
      errorLog: input.errorLog || null,
      createdAt: now,
      updatedAt: now,
    };

    this.events.set(id, record);
    return this.cloneEvent(record);
  }

  private cloneEvent(event: InstaFlowOutboxEvent): InstaFlowOutboxEvent {
    return JSON.parse(JSON.stringify(event));
  }

  async getById(id: string): Promise<InstaFlowOutboxEvent | null> {
    const record = this.events.get(id);
    return record ? this.cloneEvent(record) : null;
  }

  async getByIdempotencyKey(
    key: string,
    eventType: string = 'EXECUTE_MARKETING_ACTION'
  ): Promise<InstaFlowOutboxEvent | null> {
    const match = Array.from(this.events.values()).find(
      (e) => e.eventType === eventType && e.idempotencyKey === key
    );
    return match ? this.cloneEvent(match) : null;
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

    return items.slice(offset, offset + limit).map((e) => this.cloneEvent(e));
  }

  async claimEligibleEvents(options: ClaimExecutionOutboxOptions): Promise<InstaFlowOutboxEvent[]> {
    // Identity validation guard: reject empty or whitespace-only workerId and supplied ownerInstanceId
    if (options.workerId !== undefined) {
      if (typeof options.workerId !== 'string' || options.workerId.trim() === '') {
        throw new OutboxClaimFencedError('Invalid claim options: workerId must not be empty or whitespace-only.');
      }
    }
    if (options.ownerInstanceId !== undefined) {
      if (typeof options.ownerInstanceId !== 'string' || options.ownerInstanceId.trim() === '') {
        throw new OutboxClaimFencedError('Invalid claim options: supplied ownerInstanceId must not be empty or whitespace-only.');
      }
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const batchSize = Math.max(1, options.batchSize);
    const leaseDurationMs = options.leaseDurationMs ?? 30_000;
    const leaseExpiresAt = new Date(nowMs + leaseDurationMs).toISOString();
    const workerId = (options.workerId && options.workerId.trim()) || 'default_worker';
    const ownerInstanceId = (options.ownerInstanceId && options.ownerInstanceId.trim()) || workerId;

    // 1. Sweeper branches
    for (const evt of this.events.values()) {
      if (evt.status !== 'PENDING') continue;
      const isExpired = !evt.leaseExpiresAt || new Date(evt.leaseExpiresAt).getTime() <= nowMs;
      const payload = (evt.payload || {}) as any;

      // Branch 1A: Clean rows retry-exhausted -> DEAD_LETTER
      if (
        evt.retryCount >= evt.maxRetries &&
        isExpired &&
        payload?.dispatchState == null
      ) {
        evt.status = 'DEAD_LETTER';
        evt.claimToken = null;
        evt.ownerInstanceId = '';
        evt.leaseExpiresAt = null;
        evt.nextAttemptAt = null;
        evt.updatedAt = now;
        if (payload?.lease) payload.lease = null;
        evt.errorLog =
          evt.errorLog ||
          `RETRY_EXHAUSTED: Maximum attempt limit reached (${evt.retryCount}/${evt.maxRetries}). Transitioned to DEAD_LETTER.`;
        continue;
      }

      // Branch 1B: In-flight dispatch lease expired -> QUARANTINED
      const isDispatchExpired =
        payload?.dispatchState != null &&
        evt.leaseExpiresAt != null &&
        new Date(evt.leaseExpiresAt).getTime() <= nowMs;

      if (isDispatchExpired) {
        evt.status = 'QUARANTINED';
        evt.quarantinedAt = now;
        evt.quarantineReason = 'DISPATCH_TIMEOUT_UNCONFIRMED';
        evt.claimToken = null;
        evt.ownerInstanceId = '';
        evt.leaseExpiresAt = null;
        evt.nextAttemptAt = null;
        evt.updatedAt = now;
        if (payload?.lease) payload.lease = null;
        evt.errorLog =
          evt.errorLog ||
          `AMBIGUOUS_DISPATCH_TIMEOUT: Job reached lease expiration with an active dispatch marker inscribed. Quarantined for manual reconciliation.`;
        continue;
      }

      // Branch 1C: Pre-dispatch crash claims -> restored to unclaimed
      if (evt.claimToken !== null && isExpired && payload?.dispatchState == null) {
        evt.claimToken = null;
        evt.claimEpoch = (evt.claimEpoch ?? 0) + 1;
        evt.ownerInstanceId = '';
        evt.leaseExpiresAt = null;
        evt.nextAttemptAt = now;
        evt.updatedAt = now;
        if (payload?.lease) payload.lease = null;
      }
    }

    // 2. Select eligible candidates
    const pending = Array.from(this.events.values())
      .filter((e) => {
        if (e.status !== 'PENDING') return false;
        if (e.claimToken !== null) return false;
        if (e.nextAttemptAt && new Date(e.nextAttemptAt).getTime() > nowMs) return false;
        if (e.retryCount >= e.maxRetries) return false;
        return true;
      })
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    // 3. Atomically claim
    const claimed: InstaFlowOutboxEvent[] = [];
    for (const evt of pending.slice(0, batchSize)) {
      evt.claimToken = crypto.randomUUID();
      evt.claimEpoch = (evt.claimEpoch ?? 0) + 1;
      evt.ownerInstanceId = ownerInstanceId;
      evt.leaseExpiresAt = leaseExpiresAt;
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
      claimed.push(this.cloneEvent(evt));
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

    if (options.claimToken !== undefined && event.claimToken !== options.claimToken) {
      return { success: false, refusalReason: 'CLAIM_TOKEN_MISMATCH' };
    }
    if (options.expectedClaimEpoch !== undefined && event.claimEpoch !== options.expectedClaimEpoch) {
      return { success: false, refusalReason: 'CLAIM_EPOCH_MISMATCH' };
    }
    if (options.ownerInstanceId !== undefined && event.ownerInstanceId !== options.ownerInstanceId) {
      return { success: false, refusalReason: 'OWNER_INSTANCE_MISMATCH' };
    }

    const payload = event.payload as any;
    const nowMs = Date.now();

    if (
      !payload?.lease ||
      payload.lease.ownerId !== options.workerId ||
      (payload.lease.expiresAt && new Date(payload.lease.expiresAt).getTime() <= nowMs) ||
      (event.leaseExpiresAt && new Date(event.leaseExpiresAt).getTime() <= nowMs)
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

  async markSent(id: string, options?: FencedMarkSentOptions): Promise<InstaFlowOutboxEvent | null> {
    const fencing = this.normalizeFencing(options);
    const record = this.events.get(id);
    if (!record) {
      throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
    }

    const now = new Date().toISOString();
    const executedAt = options?.executedAt || now;
    const isLateSuccess = options?.isLateSuccess ? true : false;
    const externalReferenceId = options?.externalReferenceId;

    if (fencing.isFenced) {
      const payload = (record.payload || {}) as any;

      // Check for Idempotent Replay on already-SENT event
      if (record.status === 'SENT') {
        const existingRef = payload?.safeMetadata?.externalReferenceId ?? payload?.externalReferenceId;
        if (externalReferenceId && existingRef === externalReferenceId) {
          return { ...record };
        }
        if (externalReferenceId && existingRef && existingRef !== externalReferenceId) {
          // Duplicate conflict
          const orphanId = `orph_${crypto
            .createHash('sha256')
            .update(`${id}:${fencing.claimToken}:${externalReferenceId}`)
            .digest('hex')
            .slice(0, 32)}`;

          this.orphanedReceipts.set(orphanId, {
            id: orphanId,
            outboxEventId: id,
            claimToken: fencing.claimToken!,
            claimEpoch: fencing.expectedClaimEpoch!,
            workerId: fencing.workerId || 'unknown_worker',
            processInstanceId: 'worker_process',
            externalReferenceId,
            correlationId: options?.correlationId || `corr_${id}`,
            receiptPayload: JSON.stringify(options?.safeMetadata || {}),
            detectedAt: now,
          });

          throw new OutboxLateSuccessSupersededError(
            `Outbox event "${id}" was already marked SENT with a different external reference. Conflicting receipt "${externalReferenceId}" recorded to outbox_orphaned_receipts.`,
            {
              outboxEventId: id,
              claimToken: fencing.claimToken!,
              claimEpoch: fencing.expectedClaimEpoch!,
              externalReferenceId,
              orphanedReceiptId: orphanId,
            }
          );
        }
      }

      // Check if superseded
      const isSuperseded =
        (record.claimEpoch ?? 0) > fencing.expectedClaimEpoch! ||
        record.claimToken !== fencing.claimToken ||
        record.status === 'QUARANTINED' ||
        record.status === 'DEAD_LETTER';

      if (isSuperseded) {
        if (externalReferenceId) {
          const orphanId = `orph_${crypto
            .createHash('sha256')
            .update(`${id}:${fencing.claimToken}:${externalReferenceId}`)
            .digest('hex')
            .slice(0, 32)}`;

          this.orphanedReceipts.set(orphanId, {
            id: orphanId,
            outboxEventId: id,
            claimToken: fencing.claimToken!,
            claimEpoch: fencing.expectedClaimEpoch!,
            workerId: fencing.workerId || 'unknown_worker',
            processInstanceId: 'worker_process',
            externalReferenceId,
            correlationId: options?.correlationId || `corr_${id}`,
            receiptPayload: JSON.stringify(options?.safeMetadata || {}),
            detectedAt: now,
          });

          throw new OutboxLateSuccessSupersededError(
            `Outbox event "${id}" claim was superseded before completion. Late success receipt "${externalReferenceId}" recorded to outbox_orphaned_receipts.`,
            {
              outboxEventId: id,
              claimToken: fencing.claimToken!,
              claimEpoch: fencing.expectedClaimEpoch!,
              externalReferenceId,
              orphanedReceiptId: orphanId,
            }
          );
        }

        throw new OutboxMutationFencedError(
          `Fenced markSent rejected: claim has been superseded (current epoch: ${record.claimEpoch}, expected: ${fencing.expectedClaimEpoch}) and no externalReferenceId was provided.`
        );
      }

      // Check token and epoch matches
      if (record.claimToken !== fencing.claimToken) {
        throw new OutboxMutationFencedError(`Fenced markSent rejected: claimToken mismatch on event "${id}".`);
      }
      if (record.claimEpoch !== fencing.expectedClaimEpoch) {
        throw new OutboxMutationFencedError(`Fenced markSent rejected: claimEpoch mismatch on event "${id}".`);
      }
      if (fencing.ownerInstanceId !== undefined && record.ownerInstanceId !== fencing.ownerInstanceId) {
        throw new OutboxMutationFencedError(`Fenced markSent rejected: ownerInstanceId mismatch on event "${id}".`);
      }
      if (fencing.workerId !== undefined && payload?.lease?.ownerId !== fencing.workerId) {
        throw new OutboxMutationFencedError(
          `Fenced markSent rejected: workerId mismatch on event "${id}" (expected "${fencing.workerId}", found "${payload?.lease?.ownerId}").`
        );
      }
      if (record.status !== 'PENDING') {
        throw new OutboxMutationFencedError(`Fenced markSent rejected: event "${id}" is not in PENDING status.`);
      }

      // Successful fenced markSent
      record.status = 'SENT';
      record.claimToken = null;
      record.leaseExpiresAt = null;
      record.nextAttemptAt = null;
      record.errorLog = null;
      record.updatedAt = now;

      // Safe metadata sanitization
      const existingMeta =
        typeof payload.safeMetadata === 'object' && payload.safeMetadata !== null && !Array.isArray(payload.safeMetadata)
          ? payload.safeMetadata
          : {};

      payload.lease = null;
      payload.dispatchState = null;
      payload.safeMetadata = {
        ...existingMeta,
        ...(externalReferenceId ? { externalReferenceId } : {}),
        executedAt,
        lateSuccess: isLateSuccess,
      };
      record.payload = payload;

      this.events.set(id, record);
      return this.cloneEvent(record);
    }

    // Unfenced markSent: atomic claim_token IS NULL
    if (record.claimToken !== null) {
      throw new OutboxMutationFencedError(`Unfenced mutation rejected: row "${id}" has an active claim token.`);
    }

    record.status = 'SENT';
    record.nextAttemptAt = null;
    record.errorLog = null;
    record.updatedAt = now;

    const payload = (record.payload || {}) as any;
    payload.lease = null;
    payload.dispatchState = null;
    const existingMeta =
      typeof payload.safeMetadata === 'object' && payload.safeMetadata !== null && !Array.isArray(payload.safeMetadata)
        ? payload.safeMetadata
        : {};
    payload.safeMetadata = {
      ...existingMeta,
      ...(externalReferenceId ? { externalReferenceId } : {}),
      executedAt,
      lateSuccess: isLateSuccess,
    };
    record.payload = payload;

    this.events.set(id, record);
    return this.cloneEvent(record);
  }

  async markFailed(id: string, options: FencedMarkFailedOptions): Promise<InstaFlowOutboxEvent | null>;
  async markFailed(id: string, errorLog: string, nextAttemptAt?: string | null, fencing?: OutboxClaimFencing): Promise<InstaFlowOutboxEvent | null>;
  async markFailed(
    id: string,
    optionsOrError: FencedMarkFailedOptions | string,
    maybeNextAttemptAt?: string | null,
    maybeFencing?: OutboxClaimFencing
  ): Promise<InstaFlowOutboxEvent | null> {
    let errorLog: string;
    let nextAttemptAt: string | null = null;
    let fencingInput: any;

    if (typeof optionsOrError === 'string') {
      errorLog = optionsOrError;
      nextAttemptAt = maybeNextAttemptAt || null;
      fencingInput = maybeFencing;
    } else {
      errorLog = optionsOrError.errorLog;
      nextAttemptAt = optionsOrError.nextAttemptAt || null;
      fencingInput = optionsOrError;
    }

    const fencing = this.normalizeFencing(fencingInput);
    const record = this.events.get(id);
    if (!record) {
      throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
    }

    const now = new Date().toISOString();

    if (fencing.isFenced) {
      this.assertFencedMatch(record, fencing);
      record.status = 'FAILED';
      record.errorLog = errorLog;
      record.nextAttemptAt = nextAttemptAt;
      record.claimToken = null;
      record.leaseExpiresAt = null;
      if ((record.payload as any)?.lease) {
        (record.payload as any).lease = null;
      }
      if (!errorLog.includes('AMBIGUOUS_CRASH_RECOVERY') && (record.payload as any)?.dispatchState) {
        (record.payload as any).dispatchState = null;
      }
      record.updatedAt = now;
      this.events.set(id, record);
      return this.cloneEvent(record);
    }

    if (record.claimToken !== null) {
      throw new OutboxMutationFencedError(`Unfenced mutation rejected: row "${id}" has an active claim token.`);
    }

    record.status = 'FAILED';
    record.errorLog = errorLog;
    record.nextAttemptAt = nextAttemptAt;
    record.updatedAt = now;
    this.events.set(id, record);
    return this.cloneEvent(record);
  }

  async markQuarantined(id: string, options: FencedMarkQuarantinedOptions): Promise<InstaFlowOutboxEvent | null> {
    const fencing = this.normalizeFencing(options);
    if (!fencing.isFenced) {
      throw new OutboxMutationFencedError('markQuarantined requires mandatory claim fencing (claimToken and expectedClaimEpoch).');
    }

    const record = this.events.get(id);
    if (!record) {
      throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
    }

    this.assertFencedMatch(record, fencing);

    const now = new Date().toISOString();
    record.status = 'QUARANTINED';
    record.quarantinedAt = now;
    record.quarantineReason = options.quarantineReason;
    record.errorLog = options.errorLog;
    record.claimToken = null;
    record.ownerInstanceId = '';
    record.leaseExpiresAt = null;
    record.nextAttemptAt = null;
    if ((record.payload as any)?.lease) {
      (record.payload as any).lease = null;
    }
    record.updatedAt = now;
    this.events.set(id, record);
    return this.cloneEvent(record);
  }

  async markDeadLetter(id: string, options: FencedMarkDeadLetterOptions): Promise<InstaFlowOutboxEvent | null>;
  async markDeadLetter(id: string, errorLog: string, fencing?: OutboxClaimFencing): Promise<InstaFlowOutboxEvent | null>;
  async markDeadLetter(
    id: string,
    optionsOrError: FencedMarkDeadLetterOptions | string,
    maybeFencing?: OutboxClaimFencing
  ): Promise<InstaFlowOutboxEvent | null> {
    let errorLog: string;
    let fencingInput: any;

    if (typeof optionsOrError === 'string') {
      errorLog = optionsOrError;
      fencingInput = maybeFencing;
    } else {
      errorLog = optionsOrError.errorLog;
      fencingInput = optionsOrError;
    }

    const fencing = this.normalizeFencing(fencingInput);
    const record = this.events.get(id);
    if (!record) {
      throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
    }

    const now = new Date().toISOString();

    if (fencing.isFenced) {
      this.assertFencedMatch(record, fencing);
      record.status = 'DEAD_LETTER';
      record.errorLog = errorLog;
      record.nextAttemptAt = null;
      record.claimToken = null;
      record.ownerInstanceId = '';
      record.leaseExpiresAt = null;
      if ((record.payload as any)?.lease) {
        (record.payload as any).lease = null;
      }
      if (!errorLog.includes('AMBIGUOUS_CRASH_RECOVERY') && (record.payload as any)?.dispatchState) {
        (record.payload as any).dispatchState = null;
      }
      record.updatedAt = now;
      this.events.set(id, record);
      return this.cloneEvent(record);
    }

    if (record.claimToken !== null) {
      throw new OutboxMutationFencedError(`Unfenced mutation rejected: row "${id}" has an active claim token.`);
    }

    record.status = 'DEAD_LETTER';
    record.errorLog = errorLog;
    record.nextAttemptAt = null;
    record.updatedAt = now;
    this.events.set(id, record);
    return this.cloneEvent(record);
  }

  async rescheduleRetry(id: string, options: FencedRescheduleRetryOptions): Promise<InstaFlowOutboxEvent | null>;
  async rescheduleRetry(id: string, nextAttemptAt: string, fencing?: OutboxClaimFencing): Promise<InstaFlowOutboxEvent | null>;
  async rescheduleRetry(
    id: string,
    optionsOrNext: FencedRescheduleRetryOptions | string,
    maybeFencing?: OutboxClaimFencing
  ): Promise<InstaFlowOutboxEvent | null> {
    let nextAttemptAt: string;
    let errorLog: string | undefined;
    let fencingInput: any;

    if (typeof optionsOrNext === 'string') {
      nextAttemptAt = optionsOrNext;
      fencingInput = maybeFencing;
    } else {
      nextAttemptAt = optionsOrNext.nextAttemptAt;
      errorLog = optionsOrNext.errorLog;
      fencingInput = optionsOrNext;
    }

    const fencing = this.normalizeFencing(fencingInput);
    const record = this.events.get(id);
    if (!record) {
      throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
    }

    const payload = (record.payload || {}) as any;
    const now = new Date().toISOString();

    if (fencing.isFenced) {
      this.assertFencedMatch(record, fencing);
      record.status = 'PENDING';
      record.nextAttemptAt = nextAttemptAt;
      if (errorLog !== undefined) record.errorLog = errorLog;
      record.claimToken = null;
      record.ownerInstanceId = '';
      record.leaseExpiresAt = null;
      if (payload?.lease) payload.lease = null;
      if (payload?.dispatchState) payload.dispatchState = null;
      record.payload = payload;
      record.updatedAt = now;
      this.events.set(id, record);
      return this.cloneEvent(record);
    }

    if (payload?.dispatchState != null) {
      throw new OutboxIllegalDispatchResetError(
        'IllegalStateError: Cannot reset outbox event with in-flight or ambiguous dispatchState.'
      );
    }

    if (record.claimToken !== null) {
      throw new OutboxMutationFencedError(`Unfenced mutation rejected: row "${id}" has an active claim token.`);
    }

    record.status = 'PENDING';
    record.nextAttemptAt = nextAttemptAt;
    if (errorLog !== undefined) record.errorLog = errorLog;
    record.updatedAt = now;
    this.events.set(id, record);
    return this.cloneEvent(record);
  }

  async updateEvent(id: string, options: FencedUpdateEventOptions): Promise<InstaFlowOutboxEvent | null>;
  async updateEvent(id: string, updates: Partial<InstaFlowOutboxEvent>, fencing?: OutboxClaimFencing): Promise<InstaFlowOutboxEvent | null>;
  async updateEvent(
    id: string,
    optionsOrUpdates: FencedUpdateEventOptions | Partial<InstaFlowOutboxEvent>,
    maybeFencing?: OutboxClaimFencing
  ): Promise<InstaFlowOutboxEvent | null> {
    const fencing = this.normalizeFencing(maybeFencing || optionsOrUpdates);
    const updates = optionsOrUpdates as any;

    // 1. Prohibited top-level fields validation
    const hasExplicitFencingArg = maybeFencing !== undefined;
    const isClaimFieldMutated =
      updates.claimEpoch !== undefined ||
      updates.claim_epoch !== undefined ||
      (hasExplicitFencingArg && (updates.claimToken !== undefined || updates.claim_token !== undefined)) ||
      (!fencing.isFenced && (updates.claimToken !== undefined || updates.claim_token !== undefined));

    if (isClaimFieldMutated) {
      throw new OutboxMutationFencedError('updateEvent rejected: direct mutation of claim control fields is prohibited.');
    }

    const isLeaseFieldMutated =
      updates.leaseExpiresAt !== undefined ||
      updates.lease_expires_at !== undefined ||
      (hasExplicitFencingArg && (updates.ownerInstanceId !== undefined || updates.owner_instance_id !== undefined)) ||
      (!fencing.isFenced && (updates.ownerInstanceId !== undefined || updates.owner_instance_id !== undefined));

    if (isLeaseFieldMutated) {
      throw new OutboxMutationFencedError('updateEvent rejected: direct mutation of lease fields is prohibited.');
    }

    if (
      updates.quarantinedAt !== undefined ||
      updates.quarantined_at !== undefined ||
      updates.quarantineReason !== undefined ||
      updates.quarantine_reason !== undefined
    ) {
      throw new OutboxMutationFencedError('updateEvent rejected: direct mutation of quarantine fields is prohibited.');
    }

    // 2. Prohibited status transition validation
    if (updates.status !== undefined) {
      if (updates.status === 'SENT') {
        throw new OutboxMutationFencedError("updateEvent rejected: direct transition to 'SENT' is prohibited. Use markSent.");
      }
      if (updates.status === 'QUARANTINED') {
        throw new OutboxMutationFencedError("updateEvent rejected: direct transition to 'QUARANTINED' is prohibited. Use markQuarantined.");
      }
    }

    const record = this.events.get(id);
    if (!record) {
      throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
    }

    const existingPayload = (record.payload || {}) as any;

    // 3. Prohibited nested payload paths validation
    if (updates.payload !== undefined) {
      if (typeof updates.payload !== 'object' || updates.payload === null || Array.isArray(updates.payload)) {
        throw new OutboxMutationFencedError('updateEvent rejected: payload must be a non-null object.');
      }
      const isClaimedRow = record.claimToken !== null;
      const protectedPaths = [
        'lease',
        'dispatchState',
        'claimToken',
        'claimEpoch',
        'claim',
        'quarantine',
        'quarantinedAt',
        'quarantineReason',
        'safeMetadata',
        'receipt',
        'externalReferenceId',
        'executionReceipt',
      ];
      for (const key of protectedPaths) {
        if (Object.prototype.hasOwnProperty.call(updates.payload, key)) {
          if (isClaimedRow) {
            throw new OutboxMutationFencedError(`updateEvent rejected: attempted modification of protected nested path '${key}'.`);
          }
          if (key === 'lease' && updates.payload.lease === null && existingPayload?.lease == null) {
            continue;
          }
          if (key === 'dispatchState') {
            continue;
          }
          throw new OutboxMutationFencedError(`updateEvent rejected: attempted modification of protected nested path '${key}'.`);
        }
      }
    }

    // 4. Illegal dispatchState reset check
    if (updates.status === 'PENDING' && existingPayload?.dispatchState != null) {
      throw new OutboxIllegalDispatchResetError(
        'IllegalStateError: Cannot reset outbox event with in-flight or ambiguous dispatchState.'
      );
    }

    const now = new Date().toISOString();

    if (fencing.isFenced) {
      this.assertFencedMatch(record, fencing);
    } else {
      if (record.claimToken !== null) {
        throw new OutboxMutationFencedError(`Unfenced mutation rejected: row "${id}" has an active claim token.`);
      }
    }

    // 5. Shallow merge payload
    const mergedPayload = updates.payload ? { ...existingPayload, ...updates.payload } : existingPayload;

    if (updates.status !== undefined) record.status = updates.status;
    if (updates.retryCount !== undefined) record.retryCount = updates.retryCount;
    if (updates.maxRetries !== undefined) record.maxRetries = updates.maxRetries;
    if (updates.lastAttemptAt !== undefined) record.lastAttemptAt = updates.lastAttemptAt;
    if (updates.nextAttemptAt !== undefined) record.nextAttemptAt = updates.nextAttemptAt;
    if (updates.errorLog !== undefined) record.errorLog = updates.errorLog;
    record.payload = mergedPayload;
    record.updatedAt = now;

    this.events.set(id, record);
    return this.cloneEvent(record);
  }

  async recoverExpiredPreDispatchClaim(options: RecoverPreDispatchClaimOptions): Promise<boolean> {
    const record = this.events.get(options.jobId);
    if (!record) return false;

    const nowMs = Date.now();
    const isExpired = !record.leaseExpiresAt || new Date(record.leaseExpiresAt).getTime() <= nowMs;
    const payload = (record.payload || {}) as any;

    if (
      record.status === 'PENDING' &&
      record.claimToken === options.claimToken &&
      record.claimEpoch === options.expectedClaimEpoch &&
      isExpired &&
      payload?.dispatchState == null
    ) {
      const now = new Date().toISOString();
      record.claimToken = null;
      record.claimEpoch = (record.claimEpoch ?? 0) + 1;
      record.ownerInstanceId = '';
      record.leaseExpiresAt = null;
      record.nextAttemptAt = now;
      record.updatedAt = now;
      if (payload?.lease) payload.lease = null;
      this.events.set(options.jobId, record);
      return true;
    }

    return false;
  }

  async sweepExpiredPreDispatchClaims(nowIso?: string): Promise<SweepPreDispatchRecoveryResult> {
    const now = nowIso || new Date().toISOString();
    const nowMs = new Date(now).getTime();

    let recoveredCount = 0;
    let quarantinedCount = 0;

    for (const record of this.events.values()) {
      if (record.status !== 'PENDING') continue;
      const isExpired = !record.leaseExpiresAt || new Date(record.leaseExpiresAt).getTime() <= nowMs;
      const payload = (record.payload || {}) as any;

      if (record.claimToken !== null && isExpired && payload?.dispatchState == null) {
        record.claimToken = null;
        record.claimEpoch = (record.claimEpoch ?? 0) + 1;
        record.ownerInstanceId = '';
        record.leaseExpiresAt = null;
        record.nextAttemptAt = now;
        record.updatedAt = now;
        if (payload?.lease) payload.lease = null;
        recoveredCount += 1;
      } else if (record.leaseExpiresAt != null && new Date(record.leaseExpiresAt).getTime() <= nowMs && payload?.dispatchState != null) {
        record.status = 'QUARANTINED';
        record.quarantinedAt = now;
        record.quarantineReason = 'DISPATCH_TIMEOUT_UNCONFIRMED';
        record.errorLog =
          record.errorLog ||
          `AMBIGUOUS_DISPATCH_TIMEOUT: Job reached lease expiration with an active dispatch marker inscribed. Quarantined for manual reconciliation.`;
        record.claimToken = null;
        record.ownerInstanceId = '';
        record.leaseExpiresAt = null;
        record.nextAttemptAt = null;
        record.updatedAt = now;
        if (payload?.lease) payload.lease = null;
        quarantinedCount += 1;
      }
    }

    return { recoveredCount, quarantinedCount };
  }

  async recordOrphanedReceipt(input: RecordOrphanedReceiptInput): Promise<OutboxOrphanedReceipt> {
    const id =
      input.id ||
      `orph_${crypto
        .createHash('sha256')
        .update(`${input.outboxEventId}:${input.claimToken}:${input.externalReferenceId}`)
        .digest('hex')
        .slice(0, 32)}`;

    const detectedAt = input.detectedAt || new Date().toISOString();
    const payloadStr =
      typeof input.receiptPayload === 'string'
        ? input.receiptPayload
        : JSON.stringify(input.receiptPayload);

    const receipt: OutboxOrphanedReceipt = {
      id,
      outboxEventId: input.outboxEventId,
      claimToken: input.claimToken,
      claimEpoch: input.claimEpoch,
      workerId: input.workerId,
      processInstanceId: input.processInstanceId,
      externalReferenceId: input.externalReferenceId,
      correlationId: input.correlationId,
      receiptPayload: payloadStr,
      detectedAt,
    };

    this.orphanedReceipts.set(id, receipt);
    return { ...receipt };
  }

  // ---------------------------------------------------------------------------
  // Internal Helpers
  // ---------------------------------------------------------------------------

  private normalizeFencing(options?: any): NormalizedFencing {
    if (!options) {
      return { isFenced: false };
    }

    const hasClaimToken = options.claimToken !== undefined;
    const hasClaimEpoch = options.expectedClaimEpoch !== undefined;
    const hasOwner = options.ownerInstanceId !== undefined;
    const hasWorker = options.workerId !== undefined;

    if (!hasClaimToken && !hasClaimEpoch && !hasOwner && !hasWorker) {
      return { isFenced: false };
    }

    if (!hasClaimToken || !hasClaimEpoch) {
      throw new OutboxMutationFencedError(
        'Fencing contract violation: both claimToken and expectedClaimEpoch must be provided together.'
      );
    }

    if (
      typeof options.expectedClaimEpoch !== 'number' ||
      !Number.isInteger(options.expectedClaimEpoch) ||
      options.expectedClaimEpoch < 0
    ) {
      throw new OutboxMutationFencedError(
        'Fencing contract violation: expectedClaimEpoch must be a non-negative integer.'
      );
    }

    if (typeof options.claimToken !== 'string' || options.claimToken.trim() === '') {
      throw new OutboxMutationFencedError(
        'Fencing contract violation: claimToken must be a non-empty string.'
      );
    }

    if (hasOwner && (typeof options.ownerInstanceId !== 'string' || options.ownerInstanceId.trim() === '')) {
      throw new OutboxMutationFencedError(
        'Fencing contract violation: supplied ownerInstanceId must not be empty or whitespace-only.'
      );
    }

    if (hasWorker && (typeof options.workerId !== 'string' || options.workerId.trim() === '')) {
      throw new OutboxMutationFencedError(
        'Fencing contract violation: supplied workerId must not be empty or whitespace-only.'
      );
    }

    return {
      isFenced: true,
      claimToken: options.claimToken,
      expectedClaimEpoch: options.expectedClaimEpoch,
      ownerInstanceId: options.ownerInstanceId !== undefined ? options.ownerInstanceId.trim() : undefined,
      workerId: options.workerId !== undefined ? options.workerId.trim() : undefined,
    };
  }

  private assertFencedMatch(record: InstaFlowOutboxEvent, fencing: NormalizedFencing): void {
    if (record.claimToken !== fencing.claimToken) {
      throw new OutboxMutationFencedError(`Fenced mutation rejected: claimToken mismatch on event "${record.id}".`);
    }
    if (record.claimEpoch !== fencing.expectedClaimEpoch) {
      throw new OutboxMutationFencedError(
        `Fenced mutation rejected: claimEpoch mismatch on event "${record.id}" (expected ${fencing.expectedClaimEpoch}, found ${record.claimEpoch}).`
      );
    }
    if (fencing.ownerInstanceId !== undefined && record.ownerInstanceId !== fencing.ownerInstanceId) {
      throw new OutboxMutationFencedError(
        `Fenced mutation rejected: ownerInstanceId mismatch on event "${record.id}" (expected "${fencing.ownerInstanceId}", found "${record.ownerInstanceId}").`
      );
    }
    const payload = (record.payload || {}) as any;
    if (fencing.workerId !== undefined && payload?.lease?.ownerId !== fencing.workerId) {
      throw new OutboxMutationFencedError(
        `Fenced mutation rejected: workerId mismatch on event "${record.id}" (expected "${fencing.workerId}", found "${payload?.lease?.ownerId}").`
      );
    }
    if (record.status !== 'PENDING') {
      throw new OutboxMutationFencedError(
        `Fenced mutation rejected: event "${record.id}" has status "${record.status}", expected "PENDING".`
      );
    }
  }
}
