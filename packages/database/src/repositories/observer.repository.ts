import crypto from 'node:crypto';
import { eq, asc } from 'drizzle-orm';
import type { DatabaseInstance } from '../client.js';
import * as schema from '../schema/index.js';
import type {
  ITelemetryObservationRepository,
  TelemetryObservationSchedule,
  CreateScheduleInput,
  ClaimCheckpointsOptions,
  CheckpointWindow,
  ObservationScheduleStatus,
} from '../interfaces/observer.interface.js';
import type { WorkerFencingContext, WriterTestHooks } from '../interfaces/cycle.interface.js';
import { assertWorkerFencingValid } from './fencing-assertions.js';

export class SqliteTelemetryObservationRepository implements ITelemetryObservationRepository {
  constructor(private readonly instance: DatabaseInstance) {}

  private get db() {
    return this.instance.db;
  }

  private get sqlite() {
    return this.instance.sqlite;
  }

  private executeWithRetry<T>(fn: () => T, maxAttempts = 5): T {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return fn();
      } catch (err: any) {
        const isBusy =
          err?.code === 'SQLITE_BUSY' ||
          err?.code === 'SQLITE_BUSY_SNAPSHOT' ||
          err?.message?.includes('database is locked') ||
          err?.message?.includes('database table is locked');

        if (isBusy && attempt < maxAttempts) {
          const delayMs = 25 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 20);
          const start = Date.now();
          while (Date.now() - start < delayMs) {
            // Synchronous backoff for better-sqlite3
          }
          continue;
        }
        throw err;
      }
    }
    throw new Error('executeWithRetry: exhausted max retries');
  }

  async scheduleCheckpoints(
    inputs: CreateScheduleInput[],
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<TelemetryObservationSchedule[]> {
    if (testHooks?.beforeTransactionEntry) {
      await testHooks.beforeTransactionEntry();
    }

    const created: TelemetryObservationSchedule[] = [];
    const insertedIds: string[] = [];

    this.executeWithRetry(() => {
      const stmt = this.sqlite.prepare(`
        INSERT INTO telemetry_observation_schedules (
          id, cycle_id, action_id, outbox_event_id, channel, checkpoint_window,
          window_start, window_end, due_at, status, lease_owner, lease_expires_at,
          lease_generation, attempt_count, max_attempts, last_attempt_at, next_attempt_at,
          observation_ids, error_log, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, NULL, NULL,
          0, 0, ?, NULL, NULL,
          NULL, NULL, ?, ?
        )
        ON CONFLICT(action_id, checkpoint_window) DO NOTHING;
      `);

      const tx = this.sqlite.transaction(() => {
        const now = new Date().toISOString();

        if (workerFencing) {
          assertWorkerFencingValid(this.sqlite, workerFencing, now);
        }

        for (const input of inputs) {
          const id = input.id || `obs_sch_${crypto.randomUUID()}`;
          const maxAttempts = input.maxAttempts ?? 5;
          const status = input.status || 'SCHEDULED';

          const res = stmt.run(
            id,
            input.cycleId ?? null,
            input.actionId,
            input.outboxEventId,
            input.channel,
            input.checkpointWindow,
            input.windowStart,
            input.windowEnd,
            input.dueAt,
            status,
            maxAttempts,
            now,
            now
          );

          if (res.changes > 0) {
            insertedIds.push(id);
          }
        }
      });

      tx.immediate();
    });

    for (const id of insertedIds) {
      const row = await this.getById(id);
      if (row) {
        created.push(row);
      }
    }

    return created;
  }

  async claimEligibleCheckpoints(
    options: ClaimCheckpointsOptions
  ): Promise<TelemetryObservationSchedule[]> {
    const now = options.nowIso || new Date().toISOString();
    const batchSize = Math.max(1, options.batchSize);
    const leaseExpiresAt = new Date(Date.now() + options.leaseDurationMs).toISOString();

    return this.executeWithRetry(() => {
      const tx = this.sqlite.transaction(() => {
        // 1. Select candidate IDs with due_at <= now and backoff check
        const candidates = this.sqlite
          .prepare(`
            SELECT id FROM telemetry_observation_schedules
            WHERE (
              (status = 'SCHEDULED' AND due_at <= ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
              OR
              (status = 'COLLECTING' AND lease_expires_at < ?)
            )
            AND attempt_count < max_attempts
            ORDER BY due_at ASC
            LIMIT ?;
          `)
          .all(now, now, now, batchSize) as Array<{ id: string }>;

        const claimed: TelemetryObservationSchedule[] = [];
        const updateStmt = this.sqlite.prepare(`
          UPDATE telemetry_observation_schedules
          SET status = 'COLLECTING',
              lease_owner = ?,
              lease_expires_at = ?,
              lease_generation = lease_generation + 1,
              attempt_count = attempt_count + 1,
              last_attempt_at = ?,
              updated_at = ?
          WHERE id = ?
            AND (
              (status = 'SCHEDULED' AND due_at <= ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
              OR
              (status = 'COLLECTING' AND lease_expires_at < ?)
            )
            AND attempt_count < max_attempts;
        `);

        const selectOne = this.sqlite.prepare(`
          SELECT * FROM telemetry_observation_schedules WHERE id = ?;
        `);

        for (const candidate of candidates) {
          const res = updateStmt.run(
            options.workerId,
            leaseExpiresAt,
            now,
            now,
            candidate.id,
            now,
            now,
            now
          );

          if (res.changes > 0) {
            const row = selectOne.get(candidate.id) as any;
            if (row) {
              claimed.push(this.mapRawToDomain(row));
            }
          }
        }

        return claimed;
      });

      return tx();
    });
  }

  async completeCheckpoint(
    id: string,
    workerId: string,
    generation: number,
    observationIds: string[]
  ): Promise<boolean> {
    const now = new Date().toISOString();
    const obsJson = JSON.stringify(observationIds);

    return this.executeWithRetry(() => {
      const stmt = this.sqlite.prepare(`
        UPDATE telemetry_observation_schedules
        SET status = 'COMPLETED',
            observation_ids = ?,
            lease_owner = NULL,
            lease_expires_at = NULL,
            updated_at = ?
        WHERE id = ?
          AND lease_owner = ?
          AND lease_generation = ?
          AND lease_expires_at >= ?;
      `);

      const res = stmt.run(obsJson, now, id, workerId, generation, now);
      return res.changes > 0;
    });
  }

  async rescheduleRetry(
    id: string,
    workerId: string,
    generation: number,
    nextAttemptAt: string,
    errorLog: string
  ): Promise<boolean> {
    const now = new Date().toISOString();

    return this.executeWithRetry(() => {
      const stmt = this.sqlite.prepare(`
        UPDATE telemetry_observation_schedules
        SET status = 'SCHEDULED',
            next_attempt_at = ?,
            lease_owner = NULL,
            lease_expires_at = NULL,
            error_log = ?,
            updated_at = ?
        WHERE id = ?
          AND lease_owner = ?
          AND lease_generation = ?
          AND lease_expires_at >= ?;
      `);

      const res = stmt.run(nextAttemptAt, errorLog, now, id, workerId, generation, now);
      return res.changes > 0;
    });
  }

  async markFailed(
    id: string,
    workerId: string,
    generation: number,
    errorLog: string
  ): Promise<boolean> {
    const now = new Date().toISOString();

    return this.executeWithRetry(() => {
      const stmt = this.sqlite.prepare(`
        UPDATE telemetry_observation_schedules
        SET status = 'FAILED',
            lease_owner = NULL,
            lease_expires_at = NULL,
            error_log = ?,
            updated_at = ?
        WHERE id = ?
          AND lease_owner = ?
          AND lease_generation = ?
          AND lease_expires_at >= ?;
      `);

      const res = stmt.run(errorLog, now, id, workerId, generation, now);
      return res.changes > 0;
    });
  }

  async recoverExhaustedExpiredLeases(nowIso?: string): Promise<number> {
    const now = nowIso || new Date().toISOString();

    return this.executeWithRetry(() => {
      const stmt = this.sqlite.prepare(`
        UPDATE telemetry_observation_schedules
        SET status = 'FAILED',
            lease_owner = NULL,
            lease_expires_at = NULL,
            lease_generation = lease_generation + 1,
            error_log = COALESCE(error_log, '') || ' [Lease expired on final attempt ' || attempt_count || '/' || max_attempts || ' without worker completion; recovered and marked FAILED by lease recovery sweep]',
            updated_at = ?
        WHERE status = 'COLLECTING'
          AND lease_expires_at < ?
          AND attempt_count >= max_attempts;
      `);

      const res = stmt.run(now, now);
      return res.changes;
    });
  }

  async getCheckpointsByActionId(actionId: string): Promise<TelemetryObservationSchedule[]> {
    const rows = await this.db
      .select()
      .from(schema.telemetryObservationSchedules)
      .where(eq(schema.telemetryObservationSchedules.actionId, actionId))
      .orderBy(asc(schema.telemetryObservationSchedules.dueAt));

    return rows.map((r) => this.mapToDomain(r));
  }

  async listSchedulesForAction(actionId: string): Promise<TelemetryObservationSchedule[]> {
    return this.getCheckpointsByActionId(actionId);
  }

  async getById(id: string): Promise<TelemetryObservationSchedule | null> {
    const [row] = await this.db
      .select()
      .from(schema.telemetryObservationSchedules)
      .where(eq(schema.telemetryObservationSchedules.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  private mapToDomain(row: schema.TelemetryObservationScheduleRow): TelemetryObservationSchedule {
    return {
      id: row.id,
      cycleId: row.cycleId,
      actionId: row.actionId,
      outboxEventId: row.outboxEventId,
      channel: row.channel,
      checkpointWindow: row.checkpointWindow as CheckpointWindow,
      windowStart: row.windowStart,
      windowEnd: row.windowEnd,
      dueAt: row.dueAt,
      status: row.status as ObservationScheduleStatus,
      leaseOwner: row.leaseOwner,
      leaseExpiresAt: row.leaseExpiresAt,
      leaseGeneration: row.leaseGeneration,
      attemptCount: row.attemptCount,
      maxAttempts: row.maxAttempts,
      lastAttemptAt: row.lastAttemptAt,
      nextAttemptAt: row.nextAttemptAt,
      observationIds: row.observationIds,
      errorLog: row.errorLog,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapRawToDomain(row: any): TelemetryObservationSchedule {
    let obsIds: string[] | null = null;
    if (typeof row.observation_ids === 'string') {
      try {
        obsIds = JSON.parse(row.observation_ids);
      } catch {
        obsIds = null;
      }
    } else if (Array.isArray(row.observation_ids)) {
      obsIds = row.observation_ids;
    }

    return {
      id: row.id,
      cycleId: row.cycle_id,
      actionId: row.action_id,
      outboxEventId: row.outbox_event_id,
      channel: row.channel,
      checkpointWindow: row.checkpoint_window as CheckpointWindow,
      windowStart: row.window_start,
      windowEnd: row.window_end,
      dueAt: row.due_at,
      status: row.status as ObservationScheduleStatus,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
      leaseGeneration: row.lease_generation,
      attemptCount: row.attempt_count,
      maxAttempts: row.max_attempts,
      lastAttemptAt: row.last_attempt_at,
      nextAttemptAt: row.next_attempt_at,
      observationIds: obsIds,
      errorLog: row.error_log,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
