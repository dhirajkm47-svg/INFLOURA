import crypto from 'node:crypto';
import { eq, asc, and } from 'drizzle-orm';
import type {
  InstaFlowOutboxEvent,
  CreateOutboxEventInput,
  OutboxStatus,
  OutboxEventType,
} from '@infloura/schemas';
import type {
  IOutboxRepository,
  OutboxFilterOptions,
  ClaimOutboxOptions,
  InscribeDispatchStateOptions,
  InscribeDispatchResult,
} from '../interfaces/outbox.interface.js';
import type { DatabaseInstance } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteOutboxRepository implements IOutboxRepository {
  constructor(private readonly instance: DatabaseInstance) {}

  private get db() {
    return this.instance.db;
  }

  async enqueue(input: CreateOutboxEventInput & { id?: string }): Promise<InstaFlowOutboxEvent> {
    const id = input.id || `obx_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const newRecord: schema.InsertInstaFlowOutboxEventRow = {
      id,
      eventType: input.eventType,
      idempotencyKey: input.idempotencyKey || null,
      payload: input.payload,
      status: input.status || 'PENDING',
      retryCount: input.retryCount ?? 0,
      maxRetries: input.maxRetries ?? 5,
      lastAttemptAt: input.lastAttemptAt || null,
      nextAttemptAt: input.nextAttemptAt || null,
      errorLog: input.errorLog || null,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.insert(schema.instaflowOutboxEvents).values(newRecord);

    return this.mapToDomain(newRecord);
  }

  async getById(id: string): Promise<InstaFlowOutboxEvent | null> {
    const [row] = await this.db
      .select()
      .from(schema.instaflowOutboxEvents)
      .where(eq(schema.instaflowOutboxEvents.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async getByIdempotencyKey(
    key: string,
    eventType: string = 'EXECUTE_MARKETING_ACTION'
  ): Promise<InstaFlowOutboxEvent | null> {
    const [row] = await this.db
      .select()
      .from(schema.instaflowOutboxEvents)
      .where(
        and(
          eq(schema.instaflowOutboxEvents.eventType, eventType),
          eq(schema.instaflowOutboxEvents.idempotencyKey, key)
        )
      )
      .limit(1);

    return row ? this.mapToDomain(row) : null;
  }

  async list(options?: OutboxFilterOptions): Promise<InstaFlowOutboxEvent[]> {
    const conditions = [];

    if (options?.status) {
      conditions.push(eq(schema.instaflowOutboxEvents.status, options.status));
    }
    if (options?.eventType) {
      conditions.push(eq(schema.instaflowOutboxEvents.eventType, options.eventType));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    let query = this.db
      .select()
      .from(schema.instaflowOutboxEvents)
      .where(whereClause)
      .orderBy(asc(schema.instaflowOutboxEvents.createdAt));

    if (options?.limit) {
      query = query.limit(options.limit) as any;
    }
    if (options?.offset) {
      query = query.offset(options.offset) as any;
    }

    const rows = await query;
    return rows.map((r) => this.mapToDomain(r));
  }

  /**
   * Atomically claims eligible pending outbox events using a synchronized immediate transaction.
   * Enforces dual-branch exhaustion sweeping, authoritative max_retries limit, and time-lock unification.
   */
  async claimEligibleEvents(options: ClaimOutboxOptions): Promise<InstaFlowOutboxEvent[]> {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const leaseDurationMs = options.leaseDurationMs ?? 30_000;
    const leaseExpiresAt = new Date(nowMs + leaseDurationMs).toISOString();
    const workerId = options.workerId || 'default_worker';
    const batchSize = Math.max(1, options.batchSize);

    try {
      // Run within a synchronized immediate transaction on the underlying SQLite connection
      const claimTx = this.instance.sqlite.transaction(() => {
        // 1. Transactionally sweep exhausted PENDING rows whose lock window has elapsed
        // Branch 1A: Clean rows (dispatchState IS NULL) -> RETRY_EXHAUSTED
        const sweepCleanStmt = this.instance.sqlite.prepare(`
          UPDATE instaflow_outbox_events
          SET status = 'DEAD_LETTER',
              error_log = COALESCE(error_log, 'RETRY_EXHAUSTED: Maximum attempt limit reached (' || retry_count || '/' || max_retries || '). Transitioned to DEAD_LETTER.'),
              next_attempt_at = NULL,
              payload = json_remove(payload, '$.lease'),
              updated_at = ?
          WHERE status = 'PENDING'
            AND retry_count >= max_retries
            AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            AND json_extract(payload, '$.dispatchState') IS NULL
        `);
        sweepCleanStmt.run(now, now);

        // Branch 1B: Rows with inscribed dispatchState -> AMBIGUOUS_DISPATCH_TIMEOUT
        const sweepAmbiguousStmt = this.instance.sqlite.prepare(`
          UPDATE instaflow_outbox_events
          SET status = 'DEAD_LETTER',
              error_log = COALESCE(error_log, 'AMBIGUOUS_DISPATCH_TIMEOUT: Job reached retry exhaustion (' || retry_count || '/' || max_retries || ') with an active dispatch marker inscribed. Retain marker for manual reconciliation.'),
              next_attempt_at = NULL,
              payload = json_remove(payload, '$.lease'),
              updated_at = ?
          WHERE status = 'PENDING'
            AND retry_count >= max_retries
            AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            AND json_extract(payload, '$.dispatchState') IS NOT NULL
        `);
        sweepAmbiguousStmt.run(now, now);

        // 2. Select eligible PENDING events based on authoritative max_retries column
        const selectStmt = this.instance.sqlite.prepare(`
          SELECT * FROM instaflow_outbox_events
          WHERE status = 'PENDING'
            AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            AND retry_count < max_retries
          ORDER BY created_at ASC
          LIMIT ?
        `);

        const eligibleRows = selectStmt.all(now, batchSize) as any[];
        if (eligibleRows.length === 0) {
          return [];
        }

        // 3. Conditionally update eligible rows verifying eligibility has not changed
        const updateStmt = this.instance.sqlite.prepare(`
          UPDATE instaflow_outbox_events
          SET retry_count = retry_count + 1,
              last_attempt_at = ?,
              next_attempt_at = ?,
              payload = json_set(payload, '$.lease', json(?)),
              updated_at = ?
          WHERE id = ?
            AND status = 'PENDING'
            AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            AND retry_count < max_retries
        `);

        const claimed: any[] = [];
        for (const row of eligibleRows) {
          const leaseData = JSON.stringify({
            ownerId: workerId,
            expiresAt: leaseExpiresAt,
          });

          const updateRes = updateStmt.run(
            now,
            leaseExpiresAt,
            leaseData,
            now,
            row.id,
            now
          );

          if (updateRes.changes === 1) {
            row.retry_count += 1;
            row.last_attempt_at = now;
            row.next_attempt_at = leaseExpiresAt;
            row.updated_at = now;
            if (typeof row.payload === 'string') {
              const parsed = JSON.parse(row.payload);
              parsed.lease = { ownerId: workerId, expiresAt: leaseExpiresAt };
              row.payload = JSON.stringify(parsed);
            } else if (row.payload && typeof row.payload === 'object') {
              row.payload.lease = { ownerId: workerId, expiresAt: leaseExpiresAt };
            }
            claimed.push(row);
          }
        }

        return claimed;
      });

      const claimedRows = claimTx.immediate();
      return claimedRows.map((r: any) => this.mapFromRawSqlite(r));
    } catch (err: any) {
      if (err?.code === 'SQLITE_BUSY' || err?.message?.includes('busy')) {
        return [];
      }
      throw err;
    }
  }

  /**
   * Atomically verifies process lease, job lease, status, approval record, and cryptographic hash,
   * then inscribes the dispatchState into payload.dispatchState.
   */
  async inscribeDispatchState(options: InscribeDispatchStateOptions): Promise<InscribeDispatchResult> {
    const now = new Date().toISOString();
    const dispatchStateJson = JSON.stringify(options.dispatchState);

    const stmt = this.instance.sqlite.prepare(`
      UPDATE instaflow_outbox_events
      SET payload = json_set(payload, '$.dispatchState', json(@dispatchStateJson)),
          updated_at = @now
      WHERE id = @jobId
        AND status = 'PENDING'
        AND json_extract(payload, '$.lease.ownerId') = @workerId
        AND json_extract(payload, '$.lease.expiresAt') > @now
        AND json_extract(payload, '$.dispatchState') IS NULL
        AND (
          @processInstanceId = 'unconfigured' OR
          EXISTS (
            SELECT 1 FROM worker_process_leases
            WHERE role = 'EXECUTION_WORKER'
              AND owner_instance_id = @processInstanceId
              AND lease_expires_at > @now
          )
        )
        AND EXISTS (
          SELECT 1 FROM approval_requests a
          WHERE a.id = json_extract(instaflow_outbox_events.payload, '$.approvalId')
            AND a.status = 'APPROVED'
            AND (a.expires_at IS NULL OR a.expires_at > @now)
            AND a.approved_by IS NOT NULL
            AND a.approved_by NOT LIKE 'agent:%'
            AND a.approved_by != ''
            AND a.draft_id = json_extract(instaflow_outbox_events.payload, '$.contentId')
            AND json_extract(a.payload, '$.version') = json_extract(instaflow_outbox_events.payload, '$.contentVersion')
            AND a.payload_hash = @expectedPayloadHash
        )
    `);

    const result = stmt.run({
      dispatchStateJson,
      now,
      jobId: options.jobId,
      workerId: options.workerId,
      processInstanceId: options.processInstanceId,
      expectedPayloadHash: options.expectedPayloadHash,
    });

    if (result.changes === 1) {
      return { success: true };
    }

    return this.diagnoseInscriptionRefusal(options, now);
  }

  private diagnoseInscriptionRefusal(
    options: InscribeDispatchStateOptions,
    now: string
  ): InscribeDispatchResult {
    const rawEvent = this.instance.sqlite
      .prepare('SELECT * FROM instaflow_outbox_events WHERE id = ?')
      .get(options.jobId) as any;

    if (!rawEvent) {
      return { success: false, refusalReason: 'JOB_NOT_FOUND' };
    }
    if (rawEvent.status !== 'PENDING') {
      return { success: false, refusalReason: 'STATUS_NOT_PENDING' };
    }

    let payload: any = {};
    try {
      payload = typeof rawEvent.payload === 'string' ? JSON.parse(rawEvent.payload) : rawEvent.payload;
    } catch {}

    if (
      !payload?.lease ||
      payload.lease.ownerId !== options.workerId ||
      payload.lease.expiresAt <= now
    ) {
      return { success: false, refusalReason: 'LEASE_MISMATCH_OR_EXPIRED' };
    }

    if (payload.dispatchState != null) {
      return { success: false, refusalReason: 'DISPATCH_STATE_ALREADY_INSCRIBED' };
    }

    // Check process lease if configured
    if (options.processInstanceId !== 'unconfigured') {
      const processLease = this.instance.sqlite
        .prepare(
          'SELECT * FROM worker_process_leases WHERE role = ? AND owner_instance_id = ? AND lease_expires_at > ?'
        )
        .get('EXECUTION_WORKER', options.processInstanceId, now);

      if (!processLease) {
        return { success: false, refusalReason: 'PROCESS_LEASE_LOST_OR_EXPIRED' };
      }
    }

    // Check approval record
    const approval = this.instance.sqlite
      .prepare('SELECT * FROM approval_requests WHERE id = ?')
      .get(options.expectedApprovalId) as any;

    if (!approval || approval.status !== 'APPROVED' || (approval.expires_at && approval.expires_at <= now)) {
      return { success: false, refusalReason: 'APPROVAL_REVOKED_OR_EXPIRED' };
    }

    if (approval.payload_hash !== options.expectedPayloadHash) {
      return { success: false, refusalReason: 'HASH_MISMATCH' };
    }

    return { success: false, refusalReason: 'APPROVAL_REVOKED_OR_EXPIRED' };
  }

  async markSent(id: string): Promise<InstaFlowOutboxEvent | null> {
    const now = new Date().toISOString();

    const result = await this.db
      .update(schema.instaflowOutboxEvents)
      .set({
        status: 'SENT',
        nextAttemptAt: null,
        errorLog: null,
        updatedAt: now,
      })
      .where(eq(schema.instaflowOutboxEvents.id, id));

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }

  async markFailed(
    id: string,
    errorLog: string,
    nextAttemptAt?: string | null
  ): Promise<InstaFlowOutboxEvent | null> {
    const now = new Date().toISOString();

    const result = await this.db
      .update(schema.instaflowOutboxEvents)
      .set({
        status: 'FAILED',
        errorLog,
        nextAttemptAt: nextAttemptAt || null,
        updatedAt: now,
      })
      .where(eq(schema.instaflowOutboxEvents.id, id));

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }

  async markDeadLetter(id: string, errorLog: string): Promise<InstaFlowOutboxEvent | null> {
    const now = new Date().toISOString();

    const result = await this.db
      .update(schema.instaflowOutboxEvents)
      .set({
        status: 'DEAD_LETTER',
        errorLog,
        nextAttemptAt: null,
        updatedAt: now,
      })
      .where(eq(schema.instaflowOutboxEvents.id, id));

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }

  async rescheduleRetry(id: string, nextAttemptAt: string): Promise<InstaFlowOutboxEvent | null> {
    const now = new Date().toISOString();

    const stmt = this.instance.sqlite.prepare(`
      UPDATE instaflow_outbox_events
      SET status = 'PENDING',
          next_attempt_at = ?,
          updated_at = ?
      WHERE id = ?
        AND json_extract(payload, '$.dispatchState') IS NULL;
    `);

    const result = stmt.run(nextAttemptAt, now, id);

    if (result.changes === 0) {
      const raw = this.instance.sqlite.prepare('SELECT payload FROM instaflow_outbox_events WHERE id = ?').get(id) as any;
      if (raw) {
        let parsed: any;
        try { parsed = typeof raw.payload === 'string' ? JSON.parse(raw.payload) : raw.payload; } catch {}
        if (parsed?.dispatchState != null) {
          const err = new Error('IllegalStateError: Cannot reset outbox event with in-flight or ambiguous dispatchState.');
          (err as any).code = 'ERR_ILLEGAL_DISPATCH_RESET';
          throw err;
        }
      }
      return null;
    }

    return this.getById(id);
  }

  async updateEvent(
    id: string,
    updates: Partial<InstaFlowOutboxEvent>
  ): Promise<InstaFlowOutboxEvent | null> {
    const now = new Date().toISOString();
    const setValues: Record<string, unknown> = {
      updatedAt: now,
    };

    if (updates.status !== undefined) setValues['status'] = updates.status;
    if (updates.retryCount !== undefined) setValues['retryCount'] = updates.retryCount;
    if (updates.maxRetries !== undefined) setValues['maxRetries'] = updates.maxRetries;
    if (updates.lastAttemptAt !== undefined) setValues['lastAttemptAt'] = updates.lastAttemptAt;
    if (updates.nextAttemptAt !== undefined) setValues['nextAttemptAt'] = updates.nextAttemptAt;
    if (updates.errorLog !== undefined) setValues['errorLog'] = updates.errorLog;
    if (updates.payload !== undefined) setValues['payload'] = updates.payload;

    const result = await this.db
      .update(schema.instaflowOutboxEvents)
      .set(setValues)
      .where(eq(schema.instaflowOutboxEvents.id, id));

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }


  private mapToDomain(
    row: schema.InstaFlowOutboxEventRow | schema.InsertInstaFlowOutboxEventRow
  ): InstaFlowOutboxEvent {
    return {
      id: row.id,
      eventType: row.eventType as OutboxEventType,
      idempotencyKey: row.idempotencyKey || null,
      payload: row.payload,
      status: row.status as OutboxStatus,
      retryCount: row.retryCount ?? 0,
      maxRetries: row.maxRetries ?? 5,
      lastAttemptAt: row.lastAttemptAt || null,
      nextAttemptAt: row.nextAttemptAt || null,
      errorLog: row.errorLog || null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapFromRawSqlite(raw: any): InstaFlowOutboxEvent {
    const payload = typeof raw.payload === 'string' ? JSON.parse(raw.payload) : raw.payload;
    return {
      id: raw.id,
      eventType: raw.event_type as OutboxEventType,
      idempotencyKey: raw.idempotency_key || null,
      payload,
      status: raw.status as OutboxStatus,
      retryCount: raw.retry_count,
      maxRetries: raw.max_retries,
      lastAttemptAt: raw.last_attempt_at || null,
      nextAttemptAt: raw.next_attempt_at || null,
      errorLog: raw.error_log || null,
      createdAt: raw.created_at,
      updatedAt: raw.updated_at,
    };
  }
}
