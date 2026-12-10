import crypto from 'node:crypto';
import os from 'node:os';
import type { SqliteDatabase } from '@infloura/database';

export class DatabaseProcessConflictError extends Error {
  constructor(
    public readonly role: string,
    public readonly currentHolder: {
      ownerInstanceId: string;
      processId: number;
      hostname: string;
      leaseExpiresAt: string;
    } | null
  ) {
    super(
      `DatabaseProcessConflictError: Active unexpired lease for role "${role}" is held by another process ` +
        `(ownerInstanceId=${currentHolder?.ownerInstanceId}, pid=${currentHolder?.processId}, hostname=${currentHolder?.hostname}, expiresAt=${currentHolder?.leaseExpiresAt}).`
    );
    this.name = 'DatabaseProcessConflictError';
  }
}

export class WorkerFencedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerFencedError';
  }
}

export interface ProcessInstanceIdentity {
  readonly instanceId: string;
  readonly processId: number;
  readonly hostname: string;
  readonly startedAt: string;
}

export interface ProcessLeaseManagerOptions {
  role?: string | undefined;
  leaseDurationMs?: number | undefined;
  heartbeatIntervalMs?: number | undefined;
  onFenced?: (() => void) | undefined;
  instanceId?: string | undefined;
}

/**
 * SQLite-backed process lease manager enforcing single-worker execution mutex per database.
 */
export class DatabaseProcessLeaseManager {
  public readonly identity: ProcessInstanceIdentity;
  public readonly role: string;
  public readonly leaseDurationMs: number;
  public readonly heartbeatIntervalMs: number;
  private readonly onFenced?: (() => void) | undefined;

  public isFenced: boolean = false;
  public isStopped: boolean = false;
  private _leaseEpoch: number = 0;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly abortControllers: Map<string, AbortController> = new Map();

  constructor(
    private readonly sqlite: SqliteDatabase,
    options?: ProcessLeaseManagerOptions
  ) {
    this.identity = {
      instanceId: options?.instanceId || `inst_${crypto.randomUUID()}`,
      processId: process.pid,
      hostname: os.hostname(),
      startedAt: new Date().toISOString(),
    };
    this.role = options?.role || 'EXECUTION_WORKER';
    this.leaseDurationMs = options?.leaseDurationMs ?? 15_000;
    this.heartbeatIntervalMs = options?.heartbeatIntervalMs ?? 5_000;
    this.onFenced = options?.onFenced;
  }

  public get instanceId(): string {
    return this.identity.instanceId;
  }

  public get leaseEpoch(): number {
    return this._leaseEpoch;
  }

  /**
   * Acquires the process lease. Throws DatabaseProcessConflictError if active lease held by another process.
   * - Inserts new lease with lease_epoch = 1 if none exists.
   * - Extends active lease without advancing lease_epoch if re-acquired by same instance.
   * - Atomically takes over expired lease, incrementing lease_epoch exactly once.
   */
  public async acquire(): Promise<void> {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + this.leaseDurationMs).toISOString();

    const acquireTx = this.sqlite.transaction(() => {
      const selectStmt = this.sqlite.prepare(`
        SELECT owner_instance_id, process_id, hostname, lease_epoch, lease_expires_at
        FROM worker_process_leases
        WHERE role = ?
      `);
      const row = selectStmt.get(this.role) as {
        owner_instance_id: string;
        process_id: number;
        hostname: string;
        lease_epoch: number;
        lease_expires_at: string;
      } | undefined;

      // 1. Initial acquisition (no existing row for this role)
      if (!row) {
        const insertStmt = this.sqlite.prepare(`
          INSERT INTO worker_process_leases (
            role, owner_instance_id, process_id, hostname,
            lease_epoch, lease_expires_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
        `);
        insertStmt.run(
          this.role,
          this.identity.instanceId,
          this.identity.processId,
          this.identity.hostname,
          expiresAt,
          now,
          now
        );
        this._leaseEpoch = 1;
        return;
      }

      const expiresAtMs = new Date(row.lease_expires_at).getTime();
      const isUnexpired = expiresAtMs > nowMs;

      // 2. Conflict: unexpired lease actively held by another process instance
      if (isUnexpired && row.owner_instance_id !== this.identity.instanceId) {
        const currentHolder = {
          ownerInstanceId: row.owner_instance_id,
          processId: row.process_id,
          hostname: row.hostname,
          leaseExpiresAt: row.lease_expires_at,
        };
        throw new DatabaseProcessConflictError(this.role, currentHolder);
      }

      // 3. Same instance re-acquiring / extending active lease (preserves lease_epoch)
      if (isUnexpired && row.owner_instance_id === this.identity.instanceId) {
        const updateStmt = this.sqlite.prepare(`
          UPDATE worker_process_leases
          SET process_id = ?,
              hostname = ?,
              lease_expires_at = ?,
              updated_at = ?
          WHERE role = ?
            AND owner_instance_id = ?
            AND lease_epoch = ?
        `);
        const result = updateStmt.run(
          this.identity.processId,
          this.identity.hostname,
          expiresAt,
          now,
          this.role,
          this.identity.instanceId,
          row.lease_epoch
        );
        if (result.changes === 0) {
          throw new DatabaseProcessConflictError(this.role, {
            ownerInstanceId: row.owner_instance_id,
            processId: row.process_id,
            hostname: row.hostname,
            leaseExpiresAt: row.lease_expires_at,
          });
        }
        this._leaseEpoch = row.lease_epoch;
        return;
      }

      // 4. Expired takeover: lease expired or tombstoned by previous release
      // Advances lease_epoch exactly once
      const targetEpoch = (row.lease_epoch ?? 0) + 1;
      const takeoverStmt = this.sqlite.prepare(`
        UPDATE worker_process_leases
        SET owner_instance_id = ?,
            process_id = ?,
            hostname = ?,
            lease_epoch = ?,
            lease_expires_at = ?,
            updated_at = ?
        WHERE role = ?
          AND lease_epoch = ?
          AND lease_expires_at <= ?
      `);
      const takeoverRes = takeoverStmt.run(
        this.identity.instanceId,
        this.identity.processId,
        this.identity.hostname,
        targetEpoch,
        expiresAt,
        now,
        this.role,
        row.lease_epoch,
        row.lease_expires_at
      );

      if (takeoverRes.changes === 0) {
        // Lost race to concurrent takeover attempt
        const freshRow = selectStmt.get(this.role) as any;
        const currentHolder = freshRow
          ? {
              ownerInstanceId: freshRow.owner_instance_id,
              processId: freshRow.process_id,
              hostname: freshRow.hostname,
              leaseExpiresAt: freshRow.lease_expires_at,
            }
          : null;
        throw new DatabaseProcessConflictError(this.role, currentHolder);
      }

      this._leaseEpoch = targetEpoch;
    });

    acquireTx.immediate();

    this.isFenced = false;
    this.isStopped = false;
    this.startHeartbeat();
  }

  /**
   * Strictly conditional lease renewal. Fences immediately if unrenewed, superseded, or expired.
   * Never increments lease_epoch.
   */
  public async renew(): Promise<boolean> {
    if (this.isStopped || this.isFenced) {
      return false;
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + this.leaseDurationMs).toISOString();

    const stmt = this.sqlite.prepare(`
      UPDATE worker_process_leases
      SET lease_expires_at = ?,
          updated_at = ?
      WHERE role = ?
        AND owner_instance_id = ?
        AND lease_epoch = ?
        AND lease_expires_at > ?;
    `);

    const result = stmt.run(
      expiresAt,
      now,
      this.role,
      this.identity.instanceId,
      this._leaseEpoch,
      now
    );

    if (result.changes === 0) {
      // Lease lost, expired, or superseded before renewal
      this.handleFencing();
      return false;
    }

    return true;
  }

  /**
   * Strictly conditional lease release on clean shutdown.
   * Tombstones the lease by expiring it (lease_expires_at = now) without deleting the row,
   * preserving monotonic lease_epoch continuity.
   */
  public async release(): Promise<boolean> {
    this.stopHeartbeat();
    this.isStopped = true;

    const now = new Date().toISOString();
    const stmt = this.sqlite.prepare(`
      UPDATE worker_process_leases
      SET lease_expires_at = ?,
          updated_at = ?
      WHERE role = ?
        AND owner_instance_id = ?
        AND lease_epoch = ?
        AND lease_expires_at > ?;
    `);

    const result = stmt.run(
      now, // Tombstone: sets lease_expires_at to current timestamp
      now,
      this.role,
      this.identity.instanceId,
      this._leaseEpoch,
      now
    );

    return result.changes === 1;
  }

  public isLeaseHeld(): boolean {
    if (this.isFenced || this.isStopped || !this.sqlite?.open) {
      return false;
    }
    const now = new Date().toISOString();
    const row = this.sqlite
      .prepare(
        `SELECT 1 FROM worker_process_leases
         WHERE role = ? AND owner_instance_id = ? AND lease_expires_at > ?`
      )
      .get(this.role, this.identity.instanceId, now);
    return Boolean(row);
  }

  public registerAbortController(jobId: string, controller: AbortController): void {
    this.abortControllers.set(jobId, controller);
  }

  public unregisterAbortController(jobId: string): void {
    this.abortControllers.delete(jobId);
  }

  private handleFencing(): void {
    if (this.isFenced) return;
    this.isFenced = true;
    this.stopHeartbeat();

    // Abort all in-flight controllers
    for (const controller of this.abortControllers.values()) {
      try {
        controller.abort(new WorkerFencedError('Process lease lost or expired.'));
      } catch {
        // ignore
      }
    }
    this.abortControllers.clear();

    if (this.onFenced) {
      try {
        this.onFenced();
      } catch {
        // observer error must not crash
      }
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(async () => {
      try {
        await this.renew();
      } catch {
        this.handleFencing();
      }
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
