import assert from 'node:assert';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteCycleRepository,
  type DatabaseInstance,
} from './index.js';

export async function runStep70Unit3ScopeLockTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  console.log('\n======================================================');
  console.log('Running Step 70 Unit 3 Scope Lock Lifecycle Tests...');
  console.log('======================================================\n');

  const testDir = path.join(os.tmpdir(), `infloura-unit3-${Date.now()}`);
  fs.mkdirSync(testDir, { recursive: true });
  let passed = 0;
  let total = 0;

  function createTestDb(name: string): { dbInstance: DatabaseInstance; cycleRepo: SqliteCycleRepository } {
    const dbPath = path.join(testDir, `${name}-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath, wal: true });
    initializeSchema(dbInstance);
    const cycleRepo = new SqliteCycleRepository(dbInstance);
    return { dbInstance, cycleRepo };
  }

  function seedProcessLease(
    dbInstance: DatabaseInstance,
    role: string,
    instanceId: string,
    processEpoch: number,
    durationMs: number = 300_000
  ): void {
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + durationMs).toISOString();
    dbInstance.sqlite.prepare(`
      INSERT INTO worker_process_leases (
        role, owner_instance_id, process_id, hostname,
        lease_epoch, lease_expires_at, created_at, updated_at
      ) VALUES (?, ?, 1234, 'localhost', ?, ?, ?, ?)
      ON CONFLICT(role) DO UPDATE SET
        owner_instance_id = excluded.owner_instance_id,
        lease_epoch = excluded.lease_epoch,
        lease_expires_at = excluded.lease_expires_at,
        updated_at = excluded.updated_at
    `).run(role, instanceId, processEpoch, expiresAt, now, now);
  }

  try {
    // --------------------------------------------------------------------------
    // Test 1: Initial scope-lock acquisition with correct process identity and epoch
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-01');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_1', 1);

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      const acquired = await cycleRepo.acquireLock(lockKey, 'cyc_001', 300_000, {
        instanceId: 'inst_worker_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      assert.strictEqual(acquired, true, 'Initial acquisition must succeed');

      // Assert resulting database state
      const row = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;

      assert.ok(row, 'Lock row must exist in database');
      assert.strictEqual(row.lock_key, lockKey);
      assert.strictEqual(row.cycle_id, 'cyc_001');
      assert.strictEqual(row.owner_instance_id, 'inst_worker_1');
      assert.strictEqual(row.owner_process_epoch, 1);
      assert.strictEqual(row.lock_epoch, 1);
      assert.strictEqual(row.is_held, 1);
      assert.ok(new Date(row.expires_at).getTime() > Date.now(), 'Lock must have future expiry');

      // Assert domain getLock and getLockDetails
      const activeLock = await cycleRepo.getLock(lockKey);
      assert.ok(activeLock, 'getLock must return active lock');
      assert.strictEqual(activeLock?.lockEpoch, 1);
      assert.strictEqual(activeLock?.isHeld, true);

      dbInstance.close();
      passed++;
      console.log('• Test 1 Passed: Initial scope-lock acquisition with correct process identity and epoch.');
    }

    // --------------------------------------------------------------------------
    // Test 2: Conflicting active ownership rejection
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-02');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_1', 1);

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      await cycleRepo.acquireLock(lockKey, 'cyc_001', 300_000, {
        instanceId: 'inst_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Different instance attempts to acquire active lock for rival cycle
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_2', 1);
      const rivalAcquired = await cycleRepo.acquireLock(lockKey, 'cyc_rival_002', 300_000, {
        instanceId: 'inst_2',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      assert.strictEqual(rivalAcquired, false, 'Rival acquisition of active unexpired lock must be rejected');

      // Assert resulting database state is strictly untouched
      const row = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;

      assert.strictEqual(row.cycle_id, 'cyc_001');
      assert.strictEqual(row.owner_instance_id, 'inst_1');
      assert.strictEqual(row.lock_epoch, 1);
      assert.strictEqual(row.is_held, 1);

      dbInstance.close();
      passed++;
      console.log('• Test 2 Passed: Conflicting active ownership rejection.');
    }

    // --------------------------------------------------------------------------
    // Test 3: Renewal preserving lock_epoch
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-03');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_1', 1);

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      await cycleRepo.acquireLock(lockKey, 'cyc_001', 300_000, {
        instanceId: 'inst_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      const initialRow = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;

      // Active renewal via renewLock
      const renewed = await cycleRepo.renewLock(lockKey, 'cyc_001', 600_000, {
        instanceId: 'inst_1',
        processEpoch: 1,
        lockEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      assert.strictEqual(renewed, true, 'Legitimate renewal must succeed');

      // Assert resulting database state
      const rowAfter = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;

      assert.strictEqual(rowAfter.lock_epoch, 1, 'lock_epoch MUST be strictly invariant across renewal');
      assert.strictEqual(rowAfter.is_held, 1);
      assert.strictEqual(rowAfter.owner_instance_id, 'inst_1');
      assert.ok(
        new Date(rowAfter.expires_at).getTime() > new Date(initialRow.expires_at).getTime(),
        'Renewal must extend expiry'
      );

      dbInstance.close();
      passed++;
      console.log('• Test 3 Passed: Renewal preserving lock_epoch.');
    }

    // --------------------------------------------------------------------------
    // Test 4: Renewal rejection after process lease expiry or takeover
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-04');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_1', 1);

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      await cycleRepo.acquireLock(lockKey, 'cyc_001', 300_000, {
        instanceId: 'inst_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // 1. Simulate process lease expiration
      dbInstance.sqlite.prepare(`
        UPDATE worker_process_leases
        SET lease_expires_at = datetime('now', '-10 seconds')
        WHERE role = 'EXECUTION_WORKER'
      `).run();

      const expiredLeaseRenew = await cycleRepo.renewLock(lockKey, 'cyc_001', 300_000, {
        instanceId: 'inst_1',
        processEpoch: 1,
        lockEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      assert.strictEqual(expiredLeaseRenew, false, 'Renewal must fail closed if process lease is expired');

      // 2. Simulate process lease takeover by inst_2 with lease_epoch = 2
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_2', 2);

      // inst_1 attempts renewal with stale processEpoch = 1
      const staleEpochRenew = await cycleRepo.renewLock(lockKey, 'cyc_001', 300_000, {
        instanceId: 'inst_1',
        processEpoch: 1,
        lockEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      assert.strictEqual(staleEpochRenew, false, 'Renewal must fail closed if process epoch is stale');

      dbInstance.close();
      passed++;
      console.log('• Test 4 Passed: Renewal rejection after process lease expiry or takeover.');
    }

    // --------------------------------------------------------------------------
    // Test 5: Expired eligible lock recovery incrementing lock_epoch exactly once
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-05');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_1', 1);

      // Create cycle in RUNNING state
      await cycleRepo.createCycle({
        id: 'cyc_recoverable',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_05',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        state: 'RUNNING',
        idempotencyKey: 'idem_05',
      });

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      await cycleRepo.acquireLock(lockKey, 'cyc_recoverable', 300_000, {
        instanceId: 'inst_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Force lock to expire
      dbInstance.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET expires_at = datetime('now', '-10 seconds')
        WHERE lock_key = ?
      `).run(lockKey);

      // New worker inst_recovery recovers expired lock for the active cycle
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_recovery', 2);
      const recovered = await cycleRepo.recoverExpiredLock!(lockKey, 'cyc_recoverable', 300_000, {
        instanceId: 'inst_recovery',
        processEpoch: 2,
        daemonRole: 'EXECUTION_WORKER',
        expectedLockEpoch: 1,
      });

      assert.strictEqual(recovered, true, 'Recovery of eligible expired lock must succeed');

      // Assert database state
      const row = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;

      assert.strictEqual(row.owner_instance_id, 'inst_recovery');
      assert.strictEqual(row.owner_process_epoch, 2);
      assert.strictEqual(row.lock_epoch, 2, 'Recovery must advance lock_epoch by exactly +1');
      assert.strictEqual(row.is_held, 1);
      assert.ok(new Date(row.expires_at).getTime() > Date.now());

      dbInstance.close();
      passed++;
      console.log('• Test 5 Passed: Expired eligible lock recovery incrementing lock_epoch exactly once.');
    }

    // --------------------------------------------------------------------------
    // Test 6: Concurrent recovery producing exactly one winner
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-06');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_seed', 1);

      await cycleRepo.createCycle({
        id: 'cyc_race',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_06',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        state: 'RUNNING',
        idempotencyKey: 'idem_06',
      });

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      await cycleRepo.acquireLock(lockKey, 'cyc_race', 300_000, {
        instanceId: 'inst_seed',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Force lock to expire
      dbInstance.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET expires_at = datetime('now', '-5 seconds')
        WHERE lock_key = ?
      `).run(lockKey);

      // Two candidate workers concurrently attempt recovery with identical expected lock_epoch = 1
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_race_A', 1);
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_race_B', 1);

      const [resA, resB] = await Promise.all([
        cycleRepo.recoverExpiredLock!(lockKey, 'cyc_race', 300_000, {
          instanceId: 'inst_race_A',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          expectedLockEpoch: 1,
        }),
        cycleRepo.recoverExpiredLock!(lockKey, 'cyc_race', 300_000, {
          instanceId: 'inst_race_B',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          expectedLockEpoch: 1,
        }),
      ]);

      assert.ok(
        (resA && !resB) || (!resA && resB),
        `Concurrent recovery must produce exactly 1 winner (resA=${resA}, resB=${resB})`
      );

      // Assert lock_epoch was incremented by exactly 1 (to 2, not 3)
      const row = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;

      assert.strictEqual(row.lock_epoch, 2, 'Concurrent race must advance lock_epoch exactly once');
      assert.strictEqual(row.is_held, 1);

      dbInstance.close();
      passed++;
      console.log('• Test 6 Passed: Concurrent recovery producing exactly one winner.');
    }

    // --------------------------------------------------------------------------
    // Test 7: Stale owner renewal rejection
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-07');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_original', 1);

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      // Lock acquired at lock_epoch = 1
      const initialAcquired = await cycleRepo.acquireLock(lockKey, 'cyc_007', 300_000, {
        instanceId: 'inst_original',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      assert.strictEqual(initialAcquired, true, 'Initial acquisition must succeed');

      // Now winner takes over process lease or lock at lock_epoch = 2
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_winner', 2);
      dbInstance.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET owner_instance_id = 'inst_winner', owner_process_epoch = 2, lock_epoch = 2
        WHERE lock_key = ?
      `).run(lockKey);

      // Original owner attempts to renew with stale lockEpoch = 1
      const staleRenewal = await cycleRepo.renewLock(lockKey, 'cyc_007', 300_000, {
        instanceId: 'inst_original',
        processEpoch: 1,
        lockEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      assert.strictEqual(staleRenewal, false, 'Stale owner renewal must be rejected');

      // Assert winner ownership is undisturbed
      const row = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;
      assert.strictEqual(row.owner_instance_id, 'inst_winner');
      assert.strictEqual(row.lock_epoch, 2);

      dbInstance.close();
      passed++;
      console.log('• Test 7 Passed: Stale owner renewal rejection.');
    }

    // --------------------------------------------------------------------------
    // Test 8: Stale owner release rejection without modifying successor ownership
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-08');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_original', 1);

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      const initialAcquired = await cycleRepo.acquireLock(lockKey, 'cyc_008', 300_000, {
        instanceId: 'inst_original',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      assert.strictEqual(initialAcquired, true, 'Initial acquisition must succeed');

      // Winner overtakes lock at lock_epoch = 2
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_winner', 2);
      dbInstance.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET owner_instance_id = 'inst_winner', owner_process_epoch = 2, lock_epoch = 2, is_held = 1
        WHERE lock_key = ?
      `).run(lockKey);

      // Stale original owner calls releaseLock with stale lockEpoch = 1
      const staleRelease = await cycleRepo.releaseLock(lockKey, 'cyc_008', {
        instanceId: 'inst_original',
        processEpoch: 1,
        lockEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      assert.strictEqual(staleRelease, false, 'Stale owner release must be rejected');

      // Assert successor lock is still held with lock_epoch = 2
      const row = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;

      assert.strictEqual(row.owner_instance_id, 'inst_winner');
      assert.strictEqual(row.lock_epoch, 2);
      assert.strictEqual(row.is_held, 1, 'Successor lock must remain held');

      dbInstance.close();
      passed++;
      console.log('• Test 8 Passed: Stale owner release rejection without modifying successor ownership.');
    }

    // --------------------------------------------------------------------------
    // Test 9: Successful release preserving the row and advancing generation
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-09');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_clean', 1);

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      await cycleRepo.acquireLock(lockKey, 'cyc_009', 300_000, {
        instanceId: 'inst_clean',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      const released = await cycleRepo.releaseLock(lockKey, 'cyc_009', {
        instanceId: 'inst_clean',
        processEpoch: 1,
        lockEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      assert.strictEqual(released, true, 'Clean release must succeed');

      // Assert row still exists in database (NO physical DELETE!)
      const row = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;

      assert.ok(row, 'Lock row must be preserved in SQLite (no DELETE)');
      assert.strictEqual(row.is_held, 0, 'Lock must be tombstoned (is_held = 0)');
      assert.strictEqual(row.lock_epoch, 2, 'Release must advance lock_epoch to invalidate stale operations');

      // getLock returns null (unheld), getLockDetails returns full state
      assert.strictEqual(await cycleRepo.getLock(lockKey), null);
      const details = await cycleRepo.getLockDetails!(lockKey);
      assert.ok(details);
      assert.strictEqual(details?.isHeld, false);
      assert.strictEqual(details?.lockEpoch, 2);

      dbInstance.close();
      passed++;
      console.log('• Test 9 Passed: Successful release preserving the row and advancing generation.');
    }

    // --------------------------------------------------------------------------
    // Test 10: Active CREATED/RUNNING cycle not being displaced by a new cycle
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-10');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_active', 1);

      // Cycle in RUNNING state
      await cycleRepo.createCycle({
        id: 'cyc_active_running',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_10',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        state: 'RUNNING',
        idempotencyKey: 'idem_10',
      });

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      await cycleRepo.acquireLock(lockKey, 'cyc_active_running', 300_000, {
        instanceId: 'inst_active',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Force lock to expire
      dbInstance.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET expires_at = datetime('now', '-10 seconds')
        WHERE lock_key = ?
      `).run(lockKey);

      // New cycle cyc_intruder attempts to acquire the lock
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_intruder', 1);
      const displaced = await cycleRepo.acquireLock(lockKey, 'cyc_intruder', 300_000, {
        instanceId: 'inst_intruder',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      assert.strictEqual(
        displaced,
        false,
        'New cycle MUST NOT displace active RUNNING cycle merely because lock expired'
      );

      // Verify lock still belongs to cyc_active_running
      const row = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;
      assert.strictEqual(row.cycle_id, 'cyc_active_running');

      // Now transition active cycle to COMPLETED
      await cycleRepo.maintenanceUpdateCycleStateUnfenced!('cyc_active_running', 'COMPLETED');

      // Now new cycle acquires lock
      const acquiredAfterCompletion = await cycleRepo.acquireLock(lockKey, 'cyc_intruder', 300_000, {
        instanceId: 'inst_intruder',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      assert.strictEqual(acquiredAfterCompletion, true, 'New cycle can acquire lock once previous cycle is terminal');

      const rowAfter = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;
      assert.strictEqual(rowAfter.cycle_id, 'cyc_intruder');
      assert.strictEqual(rowAfter.lock_epoch, 2);

      dbInstance.close();
      passed++;
      console.log('• Test 10 Passed: Active CREATED/RUNNING cycle not being displaced by a new cycle.');
    }

    // --------------------------------------------------------------------------
    // Test 11: Same-cycle recovery/resumption following established eligibility rules
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-11');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_resumer', 1);

      // Create cycle in PAUSED state
      await cycleRepo.createCycle({
        id: 'cyc_paused_11',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_11',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        state: 'PAUSED',
        idempotencyKey: 'idem_11',
      });

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      // Create initial unheld lock for cyc_paused_11
      dbInstance.sqlite.prepare(`
        INSERT INTO marketing_cycle_locks (
          lock_key, cycle_id, owner_instance_id, owner_process_epoch,
          lock_epoch, is_held, acquired_at, expires_at
        ) VALUES (?, 'cyc_paused_11', '', 1, 1, 0, datetime('now'), datetime('now'))
      `).run(lockKey);

      // Resuming PAUSED cycle
      const resumed = await cycleRepo.resumeCycleLock!(lockKey, 'cyc_paused_11', 300_000, {
        instanceId: 'inst_resumer',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
        expectedLockEpoch: 1,
      });

      assert.strictEqual(resumed, true, 'Same-cycle resumption of PAUSED cycle must succeed');

      const row = dbInstance.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as any;

      assert.strictEqual(row.cycle_id, 'cyc_paused_11');
      assert.strictEqual(row.owner_instance_id, 'inst_resumer');
      assert.strictEqual(row.lock_epoch, 2);
      assert.strictEqual(row.is_held, 1);

      // Resumption of terminal cycle (e.g. FAILED) must be rejected
      await cycleRepo.maintenanceUpdateCycleStateUnfenced!('cyc_paused_11', 'FAILED');
      // Release lock
      dbInstance.sqlite.prepare(`
        UPDATE marketing_cycle_locks SET is_held = 0 WHERE lock_key = ?
      `).run(lockKey);

      const failedResumption = await cycleRepo.resumeCycleLock!(lockKey, 'cyc_paused_11', 300_000, {
        instanceId: 'inst_resumer',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      assert.strictEqual(failedResumption, false, 'Resumption of terminal FAILED cycle must be rejected');

      dbInstance.close();
      passed++;
      console.log('• Test 11 Passed: Same-cycle recovery/resumption following established eligibility rules.');
    }

    console.log('\n======================================================');
    console.log(`Step 70 Unit 3 Scope Lock Tests PASSED:`);
    console.log(`Passed: ${passed} / ${total}`);
    console.log('======================================================\n');

    return {
      success: true,
      testsPassed: passed,
      totalTests: total,
    };
  } finally {
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {}
  }
}

// Direct execution support
if (process.argv[1]?.endsWith('test-step70-unit3-scope-lock.ts') || process.argv[1]?.endsWith('test-step70-unit3-scope-lock.js')) {
  runStep70Unit3ScopeLockTests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
