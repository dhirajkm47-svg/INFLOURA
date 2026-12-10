import crypto from 'node:crypto';
import { eq, asc, and } from 'drizzle-orm';
import type {
  InstaFlowOutboxEvent,
  CreateOutboxEventInput,
  OutboxStatus,
  OutboxEventType,
  OutboxOrphanedReceipt,
} from '@infloura/schemas';
import type {
  IOutboxRepository,
  OutboxFilterOptions,
  ClaimOutboxOptions,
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
} from '../interfaces/outbox.interface.js';
import type { WorkerFencingContext, WriterTestHooks } from '../interfaces/cycle.interface.js';
import { assertWorkerFencingValid } from './fencing-assertions.js';
import type { DatabaseInstance } from '../client.js';
import * as schema from '../schema/index.js';
import {
  OutboxEventNotFoundError,
  OutboxClaimFencedError,
  OutboxMutationFencedError,
  OutboxIllegalDispatchResetError,
  OutboxLateSuccessSupersededError,
} from '../errors.js';

interface NormalizedFencing {
  isFenced: boolean;
  claimToken?: string;
  expectedClaimEpoch?: number;
  ownerInstanceId?: string;
  workerId?: string;
}

export class SqliteOutboxRepository implements IOutboxRepository {
  constructor(private readonly instance: DatabaseInstance) {}

  private get db() {
    return this.instance.db;
  }

  async enqueue(
    input: CreateOutboxEventInput & { id?: string },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<InstaFlowOutboxEvent> {
    if (testHooks?.beforeTransactionEntry) {
      await testHooks.beforeTransactionEntry();
    }

    const id = input.id || `obx_${crypto.randomUUID()}`;

    const insertTx = this.instance.sqlite.transaction(() => {
      const now = new Date().toISOString();

      if (workerFencing) {
        assertWorkerFencingValid(this.instance.sqlite, workerFencing, now);
      }

      const stmt = this.instance.sqlite.prepare(`
        INSERT INTO instaflow_outbox_events (
          id, event_type, idempotency_key, payload, status,
          retry_count, max_retries, last_attempt_at, next_attempt_at,
          error_log, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?
        )
      `);

      stmt.run(
        id,
        input.eventType,
        input.idempotencyKey || null,
        typeof input.payload === 'string' ? input.payload : JSON.stringify(input.payload),
        input.status || 'PENDING',
        input.retryCount ?? 0,
        input.maxRetries ?? 5,
        input.lastAttemptAt || null,
        input.nextAttemptAt || null,
        input.errorLog || null,
        now,
        now
      );

      const row = this.instance.sqlite
        .prepare('SELECT * FROM instaflow_outbox_events WHERE id = ?')
        .get(id);

      return this.mapFromRawSqlite(row);
    });

    return insertTx.immediate();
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
   * Enforces three-branch sweeping (1A, 1B, 1C), unguessable cryptographic claim tokens,
   * monotonically increasing claim epochs, and exact owner-instance validation.
   */
  async claimEligibleEvents(options: ClaimOutboxOptions): Promise<InstaFlowOutboxEvent[]> {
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
    const leaseDurationMs = options.leaseDurationMs ?? 30_000;
    const leaseExpiresAt = new Date(nowMs + leaseDurationMs).toISOString();
    const workerId = (options.workerId && options.workerId.trim()) || 'default_worker';
    const ownerInstanceId = (options.ownerInstanceId && options.ownerInstanceId.trim()) || workerId;
    const batchSize = Math.max(1, options.batchSize);

    try {
      const claimTx = this.instance.sqlite.transaction(() => {
        // 1. Transactionally sweep exhausted/expired rows whose lock window has elapsed
        // Branch 1A: Clean rows (dispatchState IS NULL) retry-exhausted -> DEAD_LETTER
        // Active claims (lease_expires_at > now) are strictly protected from premature dead-letter
        const sweepCleanStmt = this.instance.sqlite.prepare(`
          UPDATE instaflow_outbox_events
          SET status = 'DEAD_LETTER',
              error_log = COALESCE(error_log, 'RETRY_EXHAUSTED: Maximum attempt limit reached (' || retry_count || '/' || max_retries || '). Transitioned to DEAD_LETTER.'),
              claim_token = NULL,
              owner_instance_id = '',
              lease_expires_at = NULL,
              next_attempt_at = NULL,
              payload = json_set(payload, '$.lease', json('null')),
              updated_at = ?
          WHERE status = 'PENDING'
            AND retry_count >= max_retries
            AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
            AND json_extract(payload, '$.dispatchState') IS NULL
        `);
        sweepCleanStmt.run(now, now);

        // Branch 1B: In-flight dispatch lease expired -> QUARANTINED (zero auto-retries)
        const sweepQuarantineStmt = this.instance.sqlite.prepare(`
          UPDATE instaflow_outbox_events
          SET status = 'QUARANTINED',
              quarantined_at = ?,
              quarantine_reason = 'DISPATCH_TIMEOUT_UNCONFIRMED',
              error_log = COALESCE(error_log, 'AMBIGUOUS_DISPATCH_TIMEOUT: Job reached lease expiration with an active dispatch marker inscribed. Quarantined for manual reconciliation.'),
              claim_token = NULL,
              owner_instance_id = '',
              lease_expires_at = NULL,
              next_attempt_at = NULL,
              payload = json_remove(payload, '$.lease'),
              updated_at = ?
          WHERE status = 'PENDING'
            AND json_extract(payload, '$.dispatchState') IS NOT NULL
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at <= ?
        `);
        sweepQuarantineStmt.run(now, now, now);

        // Branch 1C: Pre-dispatch crashed claims (dispatchState IS NULL, lease expired) -> restored to unclaimed
        const sweepCrashStmt = this.instance.sqlite.prepare(`
          UPDATE instaflow_outbox_events
          SET claim_token = NULL,
              claim_epoch = claim_epoch + 1,
              owner_instance_id = '',
              lease_expires_at = NULL,
              next_attempt_at = ?,
              payload = json_remove(payload, '$.lease'),
              updated_at = ?
          WHERE status = 'PENDING'
            AND claim_token IS NOT NULL
            AND lease_expires_at <= ?
            AND json_extract(payload, '$.dispatchState') IS NULL
        `);
        sweepCrashStmt.run(now, now, now);

        // 2. Select eligible PENDING candidates
        const selectStmt = this.instance.sqlite.prepare(`
          SELECT * FROM instaflow_outbox_events
          WHERE status = 'PENDING'
            AND claim_token IS NULL
            AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            AND retry_count < max_retries
          ORDER BY created_at ASC
          LIMIT ?
        `);

        const eligibleRows = selectStmt.all(now, batchSize) as any[];
        if (eligibleRows.length === 0) {
          return [];
        }

        // 3. Atomically claim eligible rows with unguessable cryptographic token and incremented claim epoch
        const updateStmt = this.instance.sqlite.prepare(`
          UPDATE instaflow_outbox_events
          SET claim_token = @freshToken,
              claim_epoch = claim_epoch + 1,
              owner_instance_id = @ownerInstanceId,
              lease_expires_at = @leaseExpiresAt,
              retry_count = retry_count + 1,
              last_attempt_at = @now,
              next_attempt_at = @leaseExpiresAt,
              payload = json_set(payload, '$.lease', json(@leaseJson)),
              updated_at = @now
          WHERE id = @candidateId
            AND status = 'PENDING'
            AND claim_token IS NULL
            AND (next_attempt_at IS NULL OR next_attempt_at <= @now)
            AND retry_count < max_retries
        `);

        const claimed: any[] = [];
        for (const row of eligibleRows) {
          const freshToken = crypto.randomUUID();
          const leaseData = JSON.stringify({
            ownerId: workerId,
            expiresAt: leaseExpiresAt,
          });

          const updateRes = updateStmt.run({
            freshToken,
            ownerInstanceId,
            leaseExpiresAt,
            leaseJson: leaseData,
            now,
            candidateId: row.id,
          });

          if (updateRes.changes === 1) {
            row.claim_token = freshToken;
            row.claim_epoch += 1;
            row.owner_instance_id = ownerInstanceId;
            row.lease_expires_at = leaseExpiresAt;
            row.retry_count += 1;
            row.last_attempt_at = now;
            row.next_attempt_at = leaseExpiresAt;
            row.updated_at = now;
            if (typeof row.payload === 'string') {
              try {
                const parsed = JSON.parse(row.payload);
                parsed.lease = { ownerId: workerId, expiresAt: leaseExpiresAt };
                row.payload = JSON.stringify(parsed);
              } catch {}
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

    // Dynamic SQL builder to enforce claim token/epoch and exact owner-instance validation when provided
    const conditions = [
      'id = @jobId',
      "status = 'PENDING'",
      "json_extract(payload, '$.lease.ownerId') = @workerId",
      '(lease_expires_at IS NULL OR lease_expires_at > @now)',
      "(json_extract(payload, '$.lease.expiresAt') IS NULL OR json_extract(payload, '$.lease.expiresAt') > @now)",
      "json_extract(payload, '$.dispatchState') IS NULL",
    ];

    if (options.claimToken !== undefined) {
      conditions.push('claim_token = @claimToken');
    }
    if (options.expectedClaimEpoch !== undefined) {
      conditions.push('claim_epoch = @expectedClaimEpoch');
    }
    if (options.ownerInstanceId !== undefined) {
      conditions.push('owner_instance_id = @ownerInstanceId');
    }

    const processLeaseCheck = `
      AND (
        @processInstanceId = 'unconfigured' OR
        EXISTS (
          SELECT 1 FROM worker_process_leases
          WHERE role = 'EXECUTION_WORKER'
            AND owner_instance_id = @processInstanceId
            AND lease_expires_at > @now
        )
      )
    `;

    const approvalCheck = `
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
    `;

    const sql = `
      UPDATE instaflow_outbox_events
      SET payload = json_set(payload, '$.dispatchState', json(@dispatchStateJson)),
          updated_at = @now
      WHERE ${conditions.join(' AND ')}
      ${processLeaseCheck}
      ${approvalCheck}
    `;

    const stmt = this.instance.sqlite.prepare(sql);
    const params: Record<string, unknown> = {
      dispatchStateJson,
      now,
      jobId: options.jobId,
      workerId: options.workerId,
      processInstanceId: options.processInstanceId,
      expectedPayloadHash: options.expectedPayloadHash,
    };
    if (options.claimToken !== undefined) params['claimToken'] = options.claimToken;
    if (options.expectedClaimEpoch !== undefined) params['expectedClaimEpoch'] = options.expectedClaimEpoch;
    if (options.ownerInstanceId !== undefined) params['ownerInstanceId'] = options.ownerInstanceId;

    const result = stmt.run(params);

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

    if (options.claimToken !== undefined && rawEvent.claim_token !== options.claimToken) {
      return { success: false, refusalReason: 'CLAIM_TOKEN_MISMATCH' };
    }
    if (options.expectedClaimEpoch !== undefined && rawEvent.claim_epoch !== options.expectedClaimEpoch) {
      return { success: false, refusalReason: 'CLAIM_EPOCH_MISMATCH' };
    }
    if (options.ownerInstanceId !== undefined && rawEvent.owner_instance_id !== options.ownerInstanceId) {
      return { success: false, refusalReason: 'OWNER_INSTANCE_MISMATCH' };
    }

    let payload: any = {};
    try {
      payload = typeof rawEvent.payload === 'string' ? JSON.parse(rawEvent.payload) : rawEvent.payload;
    } catch {}

    if (
      !payload?.lease ||
      payload.lease.ownerId !== options.workerId ||
      (payload.lease.expiresAt && payload.lease.expiresAt <= now) ||
      (rawEvent.lease_expires_at && rawEvent.lease_expires_at <= now)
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

  /**
   * Fenced markSent with commit-before-notification semantics and atomic duplicate handling.
   * Runs in one synchronous .immediate() SQLite transaction.
   */
  async markSent(id: string, options?: FencedMarkSentOptions): Promise<InstaFlowOutboxEvent | null> {
    const fencing = this.normalizeFencing(options);
    const now = new Date().toISOString();
    const executedAt = options?.executedAt || now;
    const lateSuccessJson = options?.isLateSuccess ? 'true' : 'false';
    const externalReferenceId = options?.externalReferenceId;

    if (fencing.isFenced) {
      let txOutcome:
        | { outcome: 'SENT' }
        | { outcome: 'IDEMPOTENT_REPLAY'; row: any }
        | {
            outcome: 'SUPERSEDED_RECEIPT_PERSISTED';
            orphanId: string;
            externalReferenceId: string;
            isDuplicateConflict: boolean;
            parentRow: any;
          };

      const markSentTx = this.instance.sqlite.transaction(() => {
        // Build CAS query with exact ownerInstanceId and workerId validation
        const conditions = [
          'id = @id',
          "status = 'PENDING'",
          'claim_token = @claimToken',
          'claim_epoch = @expectedClaimEpoch',
        ];
        if (fencing.ownerInstanceId !== undefined) {
          conditions.push('owner_instance_id = @ownerInstanceId');
        }
        if (fencing.workerId !== undefined) {
          conditions.push("json_extract(payload, '$.lease.ownerId') = @workerId");
        }

        // Handle safeMetadata initialization and sanitization via SQLite json_type
        let payloadSql = `
          json_set(
            json_set(
              json_set(
                json_remove(payload, '$.dispatchState'),
                '$.lease',
                json('null')
              ),
              '$.safeMetadata',
              CASE
                WHEN json_type(payload, '$.safeMetadata') = 'object'
                THEN json(json_extract(payload, '$.safeMetadata'))
                ELSE json('{}')
              END
            ),
            '$.safeMetadata.executedAt', @executedAt,
            '$.safeMetadata.lateSuccess', json(@lateSuccessJson)
          )
        `;
        if (externalReferenceId) {
          payloadSql = `json_set(${payloadSql}, '$.safeMetadata.externalReferenceId', @externalReferenceId)`;
        }

        const casSql = `
          UPDATE instaflow_outbox_events
          SET status = 'SENT',
              claim_token = NULL,
              lease_expires_at = NULL,
              next_attempt_at = NULL,
              error_log = NULL,
              payload = ${payloadSql},
              updated_at = @now
          WHERE ${conditions.join(' AND ')};
        `;

        const params: Record<string, unknown> = {
          id,
          now,
          executedAt,
          lateSuccessJson,
          claimToken: fencing.claimToken,
          expectedClaimEpoch: fencing.expectedClaimEpoch,
        };
        if (externalReferenceId) params['externalReferenceId'] = externalReferenceId;
        if (fencing.ownerInstanceId !== undefined) params['ownerInstanceId'] = fencing.ownerInstanceId;
        if (fencing.workerId !== undefined) params['workerId'] = fencing.workerId;

        const res = this.instance.sqlite.prepare(casSql).run(params);

        if (res.changes === 1) {
          return { outcome: 'SENT' as const };
        }

        // CAS returned 0 changes - diagnose current row state within the same transaction
        const row = this.instance.sqlite
          .prepare('SELECT * FROM instaflow_outbox_events WHERE id = ?')
          .get(id) as any;

        if (!row) {
          throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
        }

        let parsedPayload: any = {};
        try {
          parsedPayload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
        } catch {}

        // Case 2: Already SENT
        if (row.status === 'SENT') {
          const existingRef =
            parsedPayload?.safeMetadata?.externalReferenceId ?? parsedPayload?.externalReferenceId;

          if (externalReferenceId && existingRef === externalReferenceId) {
            // Idempotent replay: return existing event cleanly without duplicate writes
            return { outcome: 'IDEMPOTENT_REPLAY' as const, row };
          }

          if (externalReferenceId && existingRef && existingRef !== externalReferenceId) {
            // Duplicate delivery conflict: 2 distinct external references exist for the same event
            const orphanId = `orph_${crypto
              .createHash('sha256')
              .update(`${id}:${fencing.claimToken}:${externalReferenceId}`)
              .digest('hex')
              .slice(0, 32)}`;

            const insStmt = this.instance.sqlite.prepare(`
              INSERT INTO outbox_orphaned_receipts (
                id, outbox_event_id, claim_token, claim_epoch, worker_id,
                process_instance_id, external_reference_id, correlation_id, receipt_payload, detected_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO NOTHING;
            `);

            insStmt.run(
              orphanId,
              id,
              fencing.claimToken,
              fencing.expectedClaimEpoch,
              fencing.workerId || 'unknown_worker',
              'worker_process',
              externalReferenceId,
              options?.correlationId || `corr_${id}`,
              JSON.stringify(options?.safeMetadata || {}),
              now
            );

            return {
              outcome: 'SUPERSEDED_RECEIPT_PERSISTED' as const,
              orphanId,
              externalReferenceId,
              isDuplicateConflict: true,
              parentRow: row,
            };
          }
        }

        // Case 4: Stale-claim late success (genuinely superseded claim or post-quarantine late success)
        const isSuperseded =
          row.claim_epoch > fencing.expectedClaimEpoch! ||
          row.claim_token !== fencing.claimToken ||
          row.status === 'QUARANTINED' ||
          row.status === 'DEAD_LETTER';

        if (isSuperseded) {
          if (externalReferenceId) {
            const orphanId = `orph_${crypto
              .createHash('sha256')
              .update(`${id}:${fencing.claimToken}:${externalReferenceId}`)
              .digest('hex')
              .slice(0, 32)}`;

            const insStmt = this.instance.sqlite.prepare(`
              INSERT INTO outbox_orphaned_receipts (
                id, outbox_event_id, claim_token, claim_epoch, worker_id,
                process_instance_id, external_reference_id, correlation_id, receipt_payload, detected_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO NOTHING;
            `);

            insStmt.run(
              orphanId,
              id,
              fencing.claimToken,
              fencing.expectedClaimEpoch,
              fencing.workerId || 'unknown_worker',
              'worker_process',
              externalReferenceId,
              options?.correlationId || `corr_${id}`,
              JSON.stringify(options?.safeMetadata || {}),
              now
            );

            return {
              outcome: 'SUPERSEDED_RECEIPT_PERSISTED' as const,
              orphanId,
              externalReferenceId,
              isDuplicateConflict: false,
              parentRow: row,
            };
          }

          throw new OutboxMutationFencedError(
            `Fenced markSent rejected: claim has been superseded (current epoch: ${row.claim_epoch}, expected: ${fencing.expectedClaimEpoch}) and no externalReferenceId was provided.`
          );
        }

        // Other CAS failure (e.g. lease expired or owner mismatch)
        if (fencing.ownerInstanceId !== undefined && row.owner_instance_id !== fencing.ownerInstanceId) {
          throw new OutboxMutationFencedError(
            `Fenced markSent rejected: ownerInstanceId mismatch (found "${row.owner_instance_id}", expected "${fencing.ownerInstanceId}").`
          );
        }
        if (fencing.workerId !== undefined && parsedPayload?.lease?.ownerId !== fencing.workerId) {
          throw new OutboxMutationFencedError(
            `Fenced markSent rejected: workerId mismatch (found "${parsedPayload?.lease?.ownerId}", expected "${fencing.workerId}").`
          );
        }

        throw new OutboxMutationFencedError(`Fenced markSent CAS precondition failed for event "${id}".`);
      });

      txOutcome = markSentTx.immediate();

      if (txOutcome.outcome === 'SENT') {
        return this.getById(id);
      }
      if (txOutcome.outcome === 'IDEMPOTENT_REPLAY') {
        return this.mapFromRawSqlite(txOutcome.row);
      }
      if (txOutcome.outcome === 'SUPERSEDED_RECEIPT_PERSISTED') {
        // Transaction has committed the receipt to disk. Now raise the notification error outside the tx.
        const msg = txOutcome.isDuplicateConflict
          ? `Outbox event "${id}" was already marked SENT with a different external reference. Conflicting receipt "${txOutcome.externalReferenceId}" recorded to outbox_orphaned_receipts.`
          : `Outbox event "${id}" claim was superseded before completion. Late success receipt "${txOutcome.externalReferenceId}" recorded to outbox_orphaned_receipts.`;

        throw new OutboxLateSuccessSupersededError(msg, {
          outboxEventId: id,
          claimToken: fencing.claimToken!,
          claimEpoch: fencing.expectedClaimEpoch!,
          externalReferenceId: txOutcome.externalReferenceId,
          orphanedReceiptId: txOutcome.orphanId,
        });
      }
    }

    // Unfenced markSent: enforces atomic claim_token IS NULL predicate
    let payloadSql = `
      json_set(
        json_set(
          json_set(
            json_remove(payload, '$.dispatchState'),
            '$.lease',
            json('null')
          ),
          '$.safeMetadata',
          CASE
            WHEN json_type(payload, '$.safeMetadata') = 'object'
            THEN json(json_extract(payload, '$.safeMetadata'))
            ELSE json('{}')
          END
        ),
        '$.safeMetadata.executedAt', @executedAt,
        '$.safeMetadata.lateSuccess', json(@lateSuccessJson)
      )
    `;
    if (externalReferenceId) {
      payloadSql = `json_set(${payloadSql}, '$.safeMetadata.externalReferenceId', @externalReferenceId)`;
    }

    const unfencedSql = `
      UPDATE instaflow_outbox_events
      SET status = 'SENT',
          next_attempt_at = NULL,
          error_log = NULL,
          payload = ${payloadSql},
          updated_at = @now
      WHERE id = @id
        AND claim_token IS NULL;
    `;

    const unfencedParams: Record<string, unknown> = {
      id,
      now,
      executedAt,
      lateSuccessJson,
    };
    if (externalReferenceId) unfencedParams['externalReferenceId'] = externalReferenceId;

    const unfencedRes = this.instance.sqlite.prepare(unfencedSql).run(unfencedParams);

    if (unfencedRes.changes === 0) {
      this.diagnoseUnfencedFailure(id);
    }

    return this.getById(id);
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
    const now = new Date().toISOString();

    if (fencing.isFenced) {
      const conditions = [
        'id = @id',
        "status = 'PENDING'",
        'claim_token = @claimToken',
        'claim_epoch = @expectedClaimEpoch',
      ];
      if (fencing.ownerInstanceId !== undefined) {
        conditions.push('owner_instance_id = @ownerInstanceId');
      }
      if (fencing.workerId !== undefined) {
        conditions.push("json_extract(payload, '$.lease.ownerId') = @workerId");
      }

      const sql = `
        UPDATE instaflow_outbox_events
        SET status = 'FAILED',
            error_log = @errorLog,
            next_attempt_at = @nextAttemptAt,
            claim_token = NULL,
            lease_expires_at = NULL,
            payload = json_set(payload, '$.lease', json('null')),
            updated_at = @now
        WHERE ${conditions.join(' AND ')};
      `;

      const params: Record<string, unknown> = {
        id,
        now,
        errorLog,
        nextAttemptAt,
        claimToken: fencing.claimToken,
        expectedClaimEpoch: fencing.expectedClaimEpoch,
      };
      if (fencing.ownerInstanceId !== undefined) params['ownerInstanceId'] = fencing.ownerInstanceId;
      if (fencing.workerId !== undefined) params['workerId'] = fencing.workerId;

      const res = this.instance.sqlite.prepare(sql).run(params);
      if (res.changes === 0) {
        this.diagnoseFencedFailure(id, fencing);
      }
      return this.getById(id);
    }

    // Unfenced markFailed: atomic claim_token IS NULL predicate
    const unfencedSql = `
      UPDATE instaflow_outbox_events
      SET status = 'FAILED',
          error_log = @errorLog,
          next_attempt_at = @nextAttemptAt,
          updated_at = @now
      WHERE id = @id
        AND claim_token IS NULL;
    `;

    const res = this.instance.sqlite.prepare(unfencedSql).run({
      id,
      now,
      errorLog,
      nextAttemptAt,
    });

    if (res.changes === 0) {
      this.diagnoseUnfencedFailure(id);
    }

    return this.getById(id);
  }

  async markQuarantined(id: string, options: FencedMarkQuarantinedOptions): Promise<InstaFlowOutboxEvent | null> {
    const fencing = this.normalizeFencing(options);
    if (!fencing.isFenced) {
      throw new OutboxMutationFencedError('markQuarantined requires mandatory claim fencing (claimToken and expectedClaimEpoch).');
    }

    const now = new Date().toISOString();
    const conditions = [
      'id = @id',
      "status = 'PENDING'",
      'claim_token = @claimToken',
      'claim_epoch = @expectedClaimEpoch',
    ];
    if (fencing.ownerInstanceId !== undefined) {
      conditions.push('owner_instance_id = @ownerInstanceId');
    }
    if (fencing.workerId !== undefined) {
      conditions.push("json_extract(payload, '$.lease.ownerId') = @workerId");
    }

    const sql = `
      UPDATE instaflow_outbox_events
      SET status = 'QUARANTINED',
          quarantined_at = @now,
          quarantine_reason = @quarantineReason,
          error_log = @errorLog,
          claim_token = NULL,
          owner_instance_id = '',
          lease_expires_at = NULL,
          next_attempt_at = NULL,
          payload = json_remove(payload, '$.lease'),
          updated_at = @now
      WHERE ${conditions.join(' AND ')};
    `;

    const params: Record<string, unknown> = {
      id,
      now,
      quarantineReason: options.quarantineReason,
      errorLog: options.errorLog,
      claimToken: fencing.claimToken,
      expectedClaimEpoch: fencing.expectedClaimEpoch,
    };
    if (fencing.ownerInstanceId !== undefined) params['ownerInstanceId'] = fencing.ownerInstanceId;
    if (fencing.workerId !== undefined) params['workerId'] = fencing.workerId;

    const res = this.instance.sqlite.prepare(sql).run(params);
    if (res.changes === 0) {
      this.diagnoseFencedFailure(id, fencing);
    }

    return this.getById(id);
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
    const now = new Date().toISOString();

    if (fencing.isFenced) {
      const conditions = [
        'id = @id',
        "status = 'PENDING'",
        'claim_token = @claimToken',
        'claim_epoch = @expectedClaimEpoch',
      ];
      if (fencing.ownerInstanceId !== undefined) {
        conditions.push('owner_instance_id = @ownerInstanceId');
      }
      if (fencing.workerId !== undefined) {
        conditions.push("json_extract(payload, '$.lease.ownerId') = @workerId");
      }

      const sql = `
        UPDATE instaflow_outbox_events
        SET status = 'DEAD_LETTER',
            error_log = @errorLog,
            next_attempt_at = NULL,
            claim_token = NULL,
            owner_instance_id = '',
            lease_expires_at = NULL,
            payload = CASE
              WHEN @errorLog LIKE '%AMBIGUOUS_CRASH_RECOVERY%'
                THEN json_set(payload, '$.lease', json('null'))
              ELSE json_set(json_remove(payload, '$.dispatchState'), '$.lease', json('null'))
            END,
            updated_at = @now
        WHERE ${conditions.join(' AND ')};
      `;

      const params: Record<string, unknown> = {
        id,
        now,
        errorLog,
        claimToken: fencing.claimToken,
        expectedClaimEpoch: fencing.expectedClaimEpoch,
      };
      if (fencing.ownerInstanceId !== undefined) params['ownerInstanceId'] = fencing.ownerInstanceId;
      if (fencing.workerId !== undefined) params['workerId'] = fencing.workerId;

      const res = this.instance.sqlite.prepare(sql).run(params);
      if (res.changes === 0) {
        this.diagnoseFencedFailure(id, fencing);
      }
      return this.getById(id);
    }

    // Unfenced markDeadLetter: atomic claim_token IS NULL predicate
    const unfencedSql = `
      UPDATE instaflow_outbox_events
      SET status = 'DEAD_LETTER',
          error_log = @errorLog,
          next_attempt_at = NULL,
          payload = CASE
            WHEN @errorLog LIKE '%AMBIGUOUS_CRASH_RECOVERY%'
              THEN json_set(payload, '$.lease', json('null'))
            ELSE json_set(json_remove(payload, '$.dispatchState'), '$.lease', json('null'))
          END,
          updated_at = @now
      WHERE id = @id
        AND claim_token IS NULL;
    `;

    const res = this.instance.sqlite.prepare(unfencedSql).run({
      id,
      now,
      errorLog,
    });

    if (res.changes === 0) {
      this.diagnoseUnfencedFailure(id);
    }

    return this.getById(id);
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
    const now = new Date().toISOString();

    if (fencing.isFenced) {
      const conditions = [
        'id = @id',
        "status = 'PENDING'",
        'claim_token = @claimToken',
        'claim_epoch = @expectedClaimEpoch',
      ];
      if (fencing.ownerInstanceId !== undefined) {
        conditions.push('owner_instance_id = @ownerInstanceId');
      }
      if (fencing.workerId !== undefined) {
        conditions.push("json_extract(payload, '$.lease.ownerId') = @workerId");
      }

      let setSql = `
        status = 'PENDING',
        next_attempt_at = @nextAttemptAt,
        claim_token = NULL,
        owner_instance_id = '',
        lease_expires_at = NULL,
        payload = json_set(json_remove(payload, '$.dispatchState'), '$.lease', json('null')),
        updated_at = @now
      `;
      if (errorLog !== undefined) {
        setSql += ', error_log = @errorLog';
      }

      const sql = `
        UPDATE instaflow_outbox_events
        SET ${setSql}
        WHERE ${conditions.join(' AND ')};
      `;

      const params: Record<string, unknown> = {
        id,
        now,
        nextAttemptAt,
        claimToken: fencing.claimToken,
        expectedClaimEpoch: fencing.expectedClaimEpoch,
      };
      if (errorLog !== undefined) params['errorLog'] = errorLog;
      if (fencing.ownerInstanceId !== undefined) params['ownerInstanceId'] = fencing.ownerInstanceId;
      if (fencing.workerId !== undefined) params['workerId'] = fencing.workerId;

      const res = this.instance.sqlite.prepare(sql).run(params);
      if (res.changes === 0) {
        this.diagnoseFencedFailure(id, fencing);
      }
      return this.getById(id);
    }

    // Unfenced rescheduleRetry: atomic claim_token IS NULL predicate
    let unfencedSet = `
      status = 'PENDING',
      next_attempt_at = @nextAttemptAt,
      updated_at = @now
    `;
    if (errorLog !== undefined) {
      unfencedSet += ', error_log = @errorLog';
    }

    const unfencedSql = `
      UPDATE instaflow_outbox_events
      SET ${unfencedSet}
      WHERE id = @id
        AND claim_token IS NULL
        AND json_extract(payload, '$.dispatchState') IS NULL;
    `;

    const unfencedParams: Record<string, unknown> = {
      id,
      now,
      nextAttemptAt,
    };
    if (errorLog !== undefined) unfencedParams['errorLog'] = errorLog;

    const res = this.instance.sqlite.prepare(unfencedSql).run(unfencedParams);
    if (res.changes === 0) {
      this.diagnoseUnfencedFailure(id);
    }

    return this.getById(id);
  }

  /**
   * Mandatory updateEvent enforcing field whitelist, status transitions,
   * top-level payload shallow-merge, and nested protected path boundaries.
   */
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

    const now = new Date().toISOString();

    // Query current row for status check and payload merge
    const currentRow = this.instance.sqlite
      .prepare('SELECT * FROM instaflow_outbox_events WHERE id = ?')
      .get(id) as any;

    if (!currentRow) {
      throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
    }

    let existingPayload: any = {};
    try {
      existingPayload = typeof currentRow.payload === 'string' ? JSON.parse(currentRow.payload) : currentRow.payload;
    } catch {}

    // 3. Prohibited nested payload paths validation
    if (updates.payload !== undefined) {
      if (typeof updates.payload !== 'object' || updates.payload === null || Array.isArray(updates.payload)) {
        throw new OutboxMutationFencedError('updateEvent rejected: payload must be a non-null object.');
      }
      const isClaimedRow = currentRow.claim_token !== null;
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

    // 5. Shallow merge payload
    const mergedPayload = updates.payload ? { ...existingPayload, ...updates.payload } : existingPayload;
    const mergedPayloadJson = JSON.stringify(mergedPayload);

    // Build update statements
    const setClauses: string[] = ['updated_at = @now', 'payload = json(@mergedPayloadJson)'];
    const params: Record<string, unknown> = {
      id,
      now,
      mergedPayloadJson,
    };

    if (updates.status !== undefined) {
      setClauses.push('status = @status');
      params['status'] = updates.status;
    }
    if (updates.retryCount !== undefined) {
      setClauses.push('retry_count = @retryCount');
      params['retryCount'] = updates.retryCount;
    }
    if (updates.maxRetries !== undefined) {
      setClauses.push('max_retries = @maxRetries');
      params['maxRetries'] = updates.maxRetries;
    }
    if (updates.lastAttemptAt !== undefined) {
      setClauses.push('last_attempt_at = @lastAttemptAt');
      params['lastAttemptAt'] = updates.lastAttemptAt;
    }
    if (updates.nextAttemptAt !== undefined) {
      setClauses.push('next_attempt_at = @nextAttemptAt');
      params['nextAttemptAt'] = updates.nextAttemptAt;
    }
    if (updates.errorLog !== undefined) {
      setClauses.push('error_log = @errorLog');
      params['errorLog'] = updates.errorLog;
    }

    if (fencing.isFenced) {
      const conditions = [
        'id = @id',
        'claim_token = @claimToken',
        'claim_epoch = @expectedClaimEpoch',
      ];
      if (fencing.ownerInstanceId !== undefined) {
        conditions.push('owner_instance_id = @ownerInstanceId');
      }
      if (fencing.workerId !== undefined) {
        conditions.push("json_extract(payload, '$.lease.ownerId') = @workerId");
      }

      params['claimToken'] = fencing.claimToken;
      params['expectedClaimEpoch'] = fencing.expectedClaimEpoch;
      if (fencing.ownerInstanceId !== undefined) params['ownerInstanceId'] = fencing.ownerInstanceId;
      if (fencing.workerId !== undefined) params['workerId'] = fencing.workerId;

      const sql = `
        UPDATE instaflow_outbox_events
        SET ${setClauses.join(', ')}
        WHERE ${conditions.join(' AND ')};
      `;

      const res = this.instance.sqlite.prepare(sql).run(params);
      if (res.changes === 0) {
        this.diagnoseFencedFailure(id, fencing);
      }
      return this.getById(id);
    }

    // Unfenced updateEvent: atomic claim_token IS NULL predicate
    const unfencedSql = `
      UPDATE instaflow_outbox_events
      SET ${setClauses.join(', ')}
      WHERE id = @id
        AND claim_token IS NULL;
    `;

    const res = this.instance.sqlite.prepare(unfencedSql).run(params);
    if (res.changes === 0) {
      this.diagnoseUnfencedFailure(id);
    }

    return this.getById(id);
  }

  async recoverExpiredPreDispatchClaim(options: RecoverPreDispatchClaimOptions): Promise<boolean> {
    const now = new Date().toISOString();
    const stmt = this.instance.sqlite.prepare(`
      UPDATE instaflow_outbox_events
      SET claim_token = NULL,
          claim_epoch = claim_epoch + 1,
          owner_instance_id = '',
          lease_expires_at = NULL,
          next_attempt_at = @now,
          payload = json_remove(payload, '$.lease'),
          updated_at = @now
      WHERE id = @jobId
        AND status = 'PENDING'
        AND claim_token = @claimToken
        AND claim_epoch = @expectedClaimEpoch
        AND lease_expires_at <= @now
        AND json_extract(payload, '$.dispatchState') IS NULL;
    `);

    const res = stmt.run({
      jobId: options.jobId,
      claimToken: options.claimToken,
      expectedClaimEpoch: options.expectedClaimEpoch,
      now,
    });

    return res.changes === 1;
  }

  async sweepExpiredPreDispatchClaims(nowIso?: string): Promise<SweepPreDispatchRecoveryResult> {
    const now = nowIso || new Date().toISOString();

    const sweepTx = this.instance.sqlite.transaction(() => {
      // 1. Recover pre-dispatch crashed rows
      const recoverStmt = this.instance.sqlite.prepare(`
        UPDATE instaflow_outbox_events
        SET claim_token = NULL,
            claim_epoch = claim_epoch + 1,
            owner_instance_id = '',
            lease_expires_at = NULL,
            next_attempt_at = ?,
            payload = json_set(payload, '$.lease', json('null')),
            updated_at = ?
        WHERE status = 'PENDING'
          AND claim_token IS NOT NULL
          AND lease_expires_at <= ?
          AND json_extract(payload, '$.dispatchState') IS NULL;
      `);
      const recoverRes = recoverStmt.run(now, now, now);

      // 2. Quarantine in-flight dispatch expired rows
      const quarantineStmt = this.instance.sqlite.prepare(`
        UPDATE instaflow_outbox_events
        SET status = 'QUARANTINED',
            quarantined_at = ?,
            quarantine_reason = 'DISPATCH_TIMEOUT_UNCONFIRMED',
            error_log = COALESCE(error_log, 'AMBIGUOUS_DISPATCH_TIMEOUT: Job reached lease expiration with an active dispatch marker inscribed. Quarantined for manual reconciliation.'),
            claim_token = NULL,
            owner_instance_id = '',
            lease_expires_at = NULL,
            next_attempt_at = NULL,
            payload = json_remove(payload, '$.lease'),
            updated_at = ?
        WHERE status = 'PENDING'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at <= ?
          AND json_extract(payload, '$.dispatchState') IS NOT NULL;
      `);
      const quarantineRes = quarantineStmt.run(now, now, now);

      return {
        recoveredCount: recoverRes.changes,
        quarantinedCount: quarantineRes.changes,
      };
    });

    return sweepTx.immediate();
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

    const stmt = this.instance.sqlite.prepare(`
      INSERT INTO outbox_orphaned_receipts (
        id, outbox_event_id, claim_token, claim_epoch, worker_id,
        process_instance_id, external_reference_id, correlation_id, receipt_payload, detected_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    `);

    stmt.run(
      id,
      input.outboxEventId,
      input.claimToken,
      input.claimEpoch,
      input.workerId,
      input.processInstanceId,
      input.externalReferenceId,
      input.correlationId,
      payloadStr,
      detectedAt
    );

    return {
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
  }

  // ---------------------------------------------------------------------------
  // Internal Helpers & Diagnostic Failure Classifiers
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

    // All-or-none fencing contract: require complete pair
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

  private diagnoseUnfencedFailure(id: string): never {
    const row = this.instance.sqlite
      .prepare('SELECT * FROM instaflow_outbox_events WHERE id = ?')
      .get(id) as any;

    if (!row) {
      throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
    }

    if (row.claim_token !== null) {
      throw new OutboxMutationFencedError(
        `Unfenced mutation rejected: row "${id}" has an active claim token.`
      );
    }

    let parsedPayload: any = {};
    try {
      parsedPayload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
    } catch {}

    if (parsedPayload?.dispatchState != null) {
      throw new OutboxIllegalDispatchResetError(
        'IllegalStateError: Cannot reset outbox event with in-flight or ambiguous dispatchState.'
      );
    }

    throw new OutboxMutationFencedError(`Unfenced mutation precondition failed for event "${id}".`);
  }

  private diagnoseFencedFailure(id: string, fencing: NormalizedFencing): never {
    const row = this.instance.sqlite
      .prepare('SELECT * FROM instaflow_outbox_events WHERE id = ?')
      .get(id) as any;

    if (!row) {
      throw new OutboxEventNotFoundError(`Outbox event "${id}" not found.`);
    }

    if (row.claim_token !== fencing.claimToken) {
      throw new OutboxMutationFencedError(
        `Fenced mutation rejected: claimToken mismatch on event "${id}".`
      );
    }

    if (row.claim_epoch !== fencing.expectedClaimEpoch) {
      throw new OutboxMutationFencedError(
        `Fenced mutation rejected: claimEpoch mismatch on event "${id}" (expected ${fencing.expectedClaimEpoch}, found ${row.claim_epoch}).`
      );
    }

    if (fencing.ownerInstanceId !== undefined && row.owner_instance_id !== fencing.ownerInstanceId) {
      throw new OutboxMutationFencedError(
        `Fenced mutation rejected: ownerInstanceId mismatch on event "${id}" (expected "${fencing.ownerInstanceId}", found "${row.owner_instance_id}").`
      );
    }

    let payload: any = {};
    try {
      payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
    } catch {}

    if (fencing.workerId !== undefined && payload?.lease?.ownerId !== fencing.workerId) {
      throw new OutboxMutationFencedError(
        `Fenced mutation rejected: workerId mismatch on event "${id}" (expected "${fencing.workerId}", found "${payload?.lease?.ownerId}").`
      );
    }

    if (row.status !== 'PENDING') {
      throw new OutboxMutationFencedError(
        `Fenced mutation rejected: event "${id}" has status "${row.status}", expected "PENDING".`
      );
    }

    throw new OutboxMutationFencedError(`Fenced mutation precondition failed for event "${id}".`);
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
      claimToken: row.claimToken ?? null,
      claimEpoch: row.claimEpoch ?? 0,
      ownerInstanceId: row.ownerInstanceId ?? '',
      leaseExpiresAt: row.leaseExpiresAt ?? null,
      quarantinedAt: row.quarantinedAt ?? null,
      quarantineReason: row.quarantineReason ?? null,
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
      claimToken: raw.claim_token ?? null,
      claimEpoch: raw.claim_epoch ?? 0,
      ownerInstanceId: raw.owner_instance_id ?? '',
      leaseExpiresAt: raw.lease_expires_at ?? null,
      quarantinedAt: raw.quarantined_at ?? null,
      quarantineReason: raw.quarantine_reason ?? null,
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
