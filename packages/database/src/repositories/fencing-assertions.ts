import type Database from 'better-sqlite3';
import type { WorkerFencingContext } from '../interfaces/cycle.interface.js';
import {
  CycleNotFoundError,
  CycleStreamEpochMismatchError,
  StageMutationFencedError,
} from '../errors.js';

/**
 * Validates all three worker fencing dimensions atomically inside an active SQLite transaction:
 * 1. Worker Process Lease in `worker_process_leases`
 * 2. Cycle Scope Lock in `marketing_cycle_locks`
 * 3. Marketing Cycle Stream Epoch in `marketing_cycles`
 *
 * @param sqlite Active better-sqlite3 database instance holding immediate write lock
 * @param fencing Caller's worker fencing credentials
 * @param nowIso Authoritative timestamp captured inside the transaction after lock acquisition
 */
export function assertWorkerFencingValid(
  sqlite: Database.Database,
  fencing: WorkerFencingContext,
  nowIso: string
): void {
  const role = fencing.daemonRole || 'EXECUTION_WORKER';

  if (!fencing.lockKey || typeof fencing.lockKey !== 'string' || fencing.lockKey.trim() === '') {
    throw new StageMutationFencedError(
      `Scope lock identity missing in fencing context for cycle "${fencing.cycleId}".`
    );
  }

  // 1. Validate Process Lease
  const leaseRow = sqlite
    .prepare(`
      SELECT 1 FROM worker_process_leases
      WHERE role = ?
        AND owner_instance_id = ?
        AND lease_epoch = ?
        AND lease_expires_at > ?
    `)
    .get(role, fencing.ownerInstanceId, fencing.processEpoch, nowIso);

  if (!leaseRow) {
    throw new StageMutationFencedError(
      `Worker process lease expired or invalid for instance "${fencing.ownerInstanceId}" (role "${role}", epoch ${fencing.processEpoch}).`
    );
  }

  // 2. Validate Scope Lock
  const lockRow = sqlite
    .prepare(`
      SELECT 1 FROM marketing_cycle_locks
      WHERE cycle_id = ?
        AND lock_key = ?
        AND owner_instance_id = ?
        AND owner_process_epoch = ?
        AND lock_epoch = ?
        AND is_held = 1
        AND expires_at > ?
    `)
    .get(
      fencing.cycleId,
      fencing.lockKey,
      fencing.ownerInstanceId,
      fencing.processEpoch,
      fencing.expectedLockEpoch,
      nowIso
    );

  if (!lockRow) {
    throw new StageMutationFencedError(
      `Scope lock invalid, unheld, expired, or superseded for cycle "${fencing.cycleId}" (expected epoch ${fencing.expectedLockEpoch}).`
    );
  }

  // 3. Validate Cycle Stream Epoch
  const cycleRow = sqlite
    .prepare('SELECT stream_epoch FROM marketing_cycles WHERE id = ?')
    .get(fencing.cycleId) as { stream_epoch: number } | undefined;

  if (!cycleRow) {
    throw new CycleNotFoundError(`Cycle "${fencing.cycleId}" not found.`);
  }

  if (cycleRow.stream_epoch !== fencing.expectedStreamEpoch) {
    throw new CycleStreamEpochMismatchError(
      `Cycle stream epoch mismatch for cycle "${fencing.cycleId}": expected ${fencing.expectedStreamEpoch}, found ${cycleRow.stream_epoch}.`
    );
  }
}
