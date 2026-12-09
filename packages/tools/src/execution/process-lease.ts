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

  /**
   * Acquires the process lease. Throws DatabaseProcessConflictError if active lease held by another process.
   */
  public async acquire(): Promise<void> {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + this.leaseDurationMs).toISOString();

    const stmt = this.sqlite.prepare(`
      INSERT INTO worker_process_leases (
        role, owner_instance_id, process_id, hostname,
        lease_expires_at, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?,
        ?, ?, ?
      )
      ON CONFLICT(role) DO UPDATE SET
        owner_instance_id = CASE
          WHEN worker_process_leases.lease_expires_at <= ? OR worker_process_leases.owner_instance_id = ?
          THEN ?
          ELSE worker_process_leases.owner_instance_id
        END,
        process_id = CASE
          WHEN worker_process_leases.lease_expires_at <= ? OR worker_process_leases.owner_instance_id = ?
          THEN ?
          ELSE worker_process_leases.process_id
        END,
        hostname = CASE
          WHEN worker_process_leases.lease_expires_at <= ? OR worker_process_leases.owner_instance_id = ?
          THEN ?
          ELSE worker_process_leases.hostname
        END,
        lease_expires_at = CASE
          WHEN worker_process_leases.lease_expires_at <= ? OR worker_process_leases.owner_instance_id = ?
          THEN ?
          ELSE worker_process_leases.lease_expires_at
        END,
        updated_at = ?
      WHERE worker_process_leases.role = ?
        AND (worker_process_leases.lease_expires_at <= ? OR worker_process_leases.owner_instance_id = ?);
    `);

    const result = stmt.run(
      this.role,
      this.identity.instanceId,
      this.identity.processId,
      this.identity.hostname,
      expiresAt,
      now,
      now,
      // ON CONFLICT parameters:
      now, this.identity.instanceId, this.identity.instanceId,
      now, this.identity.instanceId, this.identity.processId,
      now, this.identity.instanceId, this.identity.hostname,
      now, this.identity.instanceId, expiresAt,
      now,
      // WHERE conditions:
      this.role,
      now, this.identity.instanceId
    );

    if (result.changes === 0) {
      const selectStmt = this.sqlite.prepare(`
        SELECT owner_instance_id, process_id, hostname, lease_expires_at
        FROM worker_process_leases
        WHERE role = ?
      `);
      const row = selectStmt.get(this.role) as any;
      const currentHolder = row
        ? {
            ownerInstanceId: row.owner_instance_id,
            processId: row.process_id,
            hostname: row.hostname,
            leaseExpiresAt: row.lease_expires_at,
          }
        : null;

      throw new DatabaseProcessConflictError(this.role, currentHolder);
    }

    this.isFenced = false;
    this.isStopped = false;
    this.startHeartbeat();
  }

  /**
   * Strictly conditional lease renewal. Fences immediately if unrenewed or owned by successor.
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
        AND lease_expires_at > ?;
    `);

    const result = stmt.run(
      expiresAt,
      now,
      this.role,
      this.identity.instanceId,
      now
    );

    if (result.changes === 0) {
      // Lease lost or expired before renewal
      this.handleFencing();
      return false;
    }

    return true;
  }

  /**
   * Strictly conditional lease release on clean shutdown.
   */
  public async release(): Promise<boolean> {
    this.stopHeartbeat();
    this.isStopped = true;

    const now = new Date().toISOString();
    const stmt = this.sqlite.prepare(`
      DELETE FROM worker_process_leases
      WHERE role = ?
        AND owner_instance_id = ?
        AND lease_expires_at > ?;
    `);

    const result = stmt.run(this.role, this.identity.instanceId, now);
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
