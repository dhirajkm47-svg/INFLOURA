import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import {
  DatabaseProcessLeaseManager,
  DatabaseProcessConflictError,
  WorkerFencedError,
} from './process-lease.js';

/**
 * Step 70 Unit 2 Verification Suite: Process Lease Manager Hardening
 */
export async function runStep70Unit2Tests(): Promise<{ passed: number; total: number; details: string[] }> {
  const details: string[] = [];
  let passed = 0;
  const total = 10;

  const testDir = path.resolve('./.infloura/test-step70-unit2-db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const testDbPath = path.join(testDir, `unit2-process-lease-${Date.now()}.db`);
  const client = createDatabaseClient({ dbPath: testDbPath, wal: true });
  initializeSchema(client);

  try {
    // =========================================================================
    // Test 1: Initial acquisition creates epoch 1
    // =========================================================================
    const pm1 = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'EXECUTION_WORKER',
      instanceId: 'inst_unit2_pm1',
      leaseDurationMs: 500,
    });

    await pm1.acquire();
    assert.strictEqual(pm1.leaseEpoch, 1, 'Initial acquisition must create epoch 1 on manager');

    const row1 = client.sqlite.prepare('SELECT * FROM worker_process_leases WHERE role = ?').get('EXECUTION_WORKER') as any;
    assert.ok(row1, 'Lease row must exist in database');
    assert.strictEqual(row1.owner_instance_id, 'inst_unit2_pm1');
    assert.strictEqual(row1.lease_epoch, 1, 'Initial acquisition must store lease_epoch = 1 in database');
    assert.strictEqual(row1.process_id, process.pid);
    passed++;
    details.push('Test 1 Passed: Initial process lease acquisition creates lease_epoch = 1.');

    // =========================================================================
    // Test 2: Conflicting active process acquisition is rejected
    // =========================================================================
    const pmConflict = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'EXECUTION_WORKER',
      instanceId: 'inst_unit2_conflict',
      leaseDurationMs: 500,
    });

    let conflictCaught = false;
    try {
      await pmConflict.acquire();
    } catch (err) {
      if (err instanceof DatabaseProcessConflictError) {
        conflictCaught = true;
        assert.strictEqual(err.role, 'EXECUTION_WORKER');
        assert.strictEqual(err.currentHolder?.ownerInstanceId, 'inst_unit2_pm1');
      } else {
        throw err;
      }
    }
    assert.ok(conflictCaught, 'Acquiring an active lease must throw DatabaseProcessConflictError');

    const rowPostConflict = client.sqlite.prepare('SELECT owner_instance_id, lease_epoch FROM worker_process_leases WHERE role = ?').get('EXECUTION_WORKER') as any;
    assert.strictEqual(rowPostConflict.owner_instance_id, 'inst_unit2_pm1', 'Active lease owner must remain untouched');
    assert.strictEqual(rowPostConflict.lease_epoch, 1, 'Lease epoch must remain untouched after rejected conflict');
    passed++;
    details.push('Test 2 Passed: Conflicting active process acquisition is rejected with DatabaseProcessConflictError.');

    // =========================================================================
    // Test 3: Active renewal preserves the epoch
    // =========================================================================
    const prevExpiresAt = row1.lease_expires_at;
    await new Promise((r) => setTimeout(r, 20));

    const renewed = await pm1.renew();
    assert.strictEqual(renewed, true, 'Active lease renewal must return true');
    assert.strictEqual(pm1.leaseEpoch, 1, 'Manager leaseEpoch must remain 1 after renewal');

    const rowPostRenew = client.sqlite.prepare('SELECT lease_expires_at, lease_epoch FROM worker_process_leases WHERE role = ?').get('EXECUTION_WORKER') as any;
    assert.strictEqual(rowPostRenew.lease_epoch, 1, 'Database lease_epoch must remain 1 after renewal');
    assert.ok(rowPostRenew.lease_expires_at > prevExpiresAt, 'Renewal must extend lease_expires_at');
    passed++;
    details.push('Test 3 Passed: Active renewal extends expiry while strictly preserving lease_epoch.');

    // =========================================================================
    // Test 4: Expired takeover increments the epoch exactly once
    // =========================================================================
    // Configure pm1 to have a tiny lease of 30ms and let it expire
    const pmShort = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'SHORT_EXPIRY_ROLE',
      instanceId: 'inst_short_1',
      leaseDurationMs: 30,
    });
    await pmShort.acquire();
    assert.strictEqual(pmShort.leaseEpoch, 1);

    // Wait 40ms so it expires
    await new Promise((r) => setTimeout(r, 40));

    const pmTakeover = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'SHORT_EXPIRY_ROLE',
      instanceId: 'inst_takeover_2',
      leaseDurationMs: 500,
    });
    await pmTakeover.acquire();

    assert.strictEqual(pmTakeover.leaseEpoch, 2, 'Takeover of expired lease must advance leaseEpoch to 2');

    const rowPostTakeover = client.sqlite.prepare('SELECT owner_instance_id, lease_epoch FROM worker_process_leases WHERE role = ?').get('SHORT_EXPIRY_ROLE') as any;
    assert.strictEqual(rowPostTakeover.owner_instance_id, 'inst_takeover_2');
    assert.strictEqual(rowPostTakeover.lease_epoch, 2, 'Database lease_epoch must advance to 2');
    passed++;
    details.push('Test 4 Passed: Expired takeover advances lease_epoch by exactly +1.');

    // =========================================================================
    // Test 5: Concurrent takeover attempts allow only one winner
    // =========================================================================
    // Wait for pmTakeover (500ms) to be forced expired by updating lease_expires_at in DB
    client.sqlite.prepare("UPDATE worker_process_leases SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE role = 'SHORT_EXPIRY_ROLE'").run();

    const candidateA = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'SHORT_EXPIRY_ROLE',
      instanceId: 'inst_cand_A',
      leaseDurationMs: 1000,
    });
    const candidateB = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'SHORT_EXPIRY_ROLE',
      instanceId: 'inst_cand_B',
      leaseDurationMs: 1000,
    });

    const results = await Promise.allSettled([
      candidateA.acquire(),
      candidateB.acquire(),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.strictEqual(fulfilled.length, 1, 'Exactly one concurrent takeover must succeed');
    assert.strictEqual(rejected.length, 1, 'Exactly one concurrent takeover must fail');
    assert.ok(
      (rejected[0] as PromiseRejectedResult).reason instanceof DatabaseProcessConflictError,
      'Failed concurrent takeover must reject with DatabaseProcessConflictError'
    );

    const winner = candidateA.isFenced ? candidateB : candidateA;
    assert.strictEqual(winner.leaseEpoch, 3, 'Winner must have lease_epoch = 3');

    const rowPostConcurrent = client.sqlite.prepare('SELECT owner_instance_id, lease_epoch FROM worker_process_leases WHERE role = ?').get('SHORT_EXPIRY_ROLE') as any;
    assert.strictEqual(rowPostConcurrent.owner_instance_id, winner.instanceId);
    assert.strictEqual(rowPostConcurrent.lease_epoch, 3);

    await winner.release();
    passed++;
    details.push('Test 5 Passed: Concurrent takeover race cleanly serializes with exactly 1 winner and 1 DatabaseProcessConflictError.');

    // =========================================================================
    // Test 6: Stale owner renewal is rejected after takeover
    // =========================================================================
    // pmShort was owner of SHORT_EXPIRY_ROLE at epoch 1. The role is now held by winner at epoch 3.
    const staleRenew = await pmShort.renew();
    assert.strictEqual(staleRenew, false, 'Stale owner renewal must return false');
    assert.strictEqual(pmShort.isFenced, true, 'Stale owner must be marked fenced');
    passed++;
    details.push('Test 6 Passed: Stale owner renewal is rejected and triggers self-fencing.');

    // =========================================================================
    // Test 7: Stale owner release is rejected after takeover
    // =========================================================================
    // Setup fresh role for testing stale release
    const pmOriginal = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'RELEASE_TEST_ROLE',
      instanceId: 'inst_orig',
      leaseDurationMs: 20,
    });
    await pmOriginal.acquire();
    assert.strictEqual(pmOriginal.leaseEpoch, 1);

    // Wait for expiry
    await new Promise((r) => setTimeout(r, 30));

    // Successor takes over
    const pmSuccessor = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'RELEASE_TEST_ROLE',
      instanceId: 'inst_succ',
      leaseDurationMs: 5000,
    });
    await pmSuccessor.acquire();
    assert.strictEqual(pmSuccessor.leaseEpoch, 2);

    // Original owner attempts to release its old lease
    const staleReleaseResult = await pmOriginal.release();
    assert.strictEqual(staleReleaseResult, false, 'Stale release must return false');

    // Verify successor lease remains intact and unexpired
    const succRow = client.sqlite.prepare('SELECT owner_instance_id, lease_epoch, lease_expires_at FROM worker_process_leases WHERE role = ?').get('RELEASE_TEST_ROLE') as any;
    assert.strictEqual(succRow.owner_instance_id, 'inst_succ', 'Successor lease must not be deleted or modified by stale release');
    assert.strictEqual(succRow.lease_epoch, 2);
    assert.ok(new Date(succRow.lease_expires_at).getTime() > Date.now(), 'Successor lease must remain active');
    passed++;
    details.push('Test 7 Passed: Stale owner release fails closed without modifying active successor lease.');

    // =========================================================================
    // Test 8: Release preserves the database row and generation (Tombstone)
    // =========================================================================
    const releaseSuccess = await pmSuccessor.release();
    assert.strictEqual(releaseSuccess, true, 'Valid owner release must return true');

    const tombstoneRow = client.sqlite.prepare('SELECT * FROM worker_process_leases WHERE role = ?').get('RELEASE_TEST_ROLE') as any;
    assert.ok(tombstoneRow, 'Physical row MUST NOT be deleted on release (non-deleting tombstone)');
    assert.strictEqual(tombstoneRow.role, 'RELEASE_TEST_ROLE');
    assert.strictEqual(tombstoneRow.owner_instance_id, 'inst_succ');
    assert.strictEqual(tombstoneRow.lease_epoch, 2, 'lease_epoch must be preserved on release');
    assert.ok(new Date(tombstoneRow.lease_expires_at).getTime() <= Date.now(), 'lease_expires_at must be expired/tombstoned');
    passed++;
    details.push('Test 8 Passed: Process lease release preserves the database row and generation (no physical DELETE).');

    // =========================================================================
    // Test 9: Reacquisition after release preserves monotonic generation
    // =========================================================================
    const pmNext = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'RELEASE_TEST_ROLE',
      instanceId: 'inst_next',
      leaseDurationMs: 1000,
    });
    await pmNext.acquire();
    assert.strictEqual(pmNext.leaseEpoch, 3, 'Reacquisition of tombstoned lease must advance epoch from 2 to 3');

    const nextRow = client.sqlite.prepare('SELECT owner_instance_id, lease_epoch FROM worker_process_leases WHERE role = ?').get('RELEASE_TEST_ROLE') as any;
    assert.strictEqual(nextRow.owner_instance_id, 'inst_next');
    assert.strictEqual(nextRow.lease_epoch, 3, 'Database lease_epoch must be 3');

    await pmNext.release();

    const pmSubsequent = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'RELEASE_TEST_ROLE',
      instanceId: 'inst_subsequent',
      leaseDurationMs: 1000,
    });
    await pmSubsequent.acquire();
    assert.strictEqual(pmSubsequent.leaseEpoch, 4, 'Second reacquisition must advance epoch from 3 to 4');

    await pmSubsequent.release();
    passed++;
    details.push('Test 9 Passed: Reacquisition after release preserves unbroken monotonic generation advancement.');

    // =========================================================================
    // Test 10: Existing process lease behavior and regression invariants
    // =========================================================================
    // 10A: AbortController registration and cancellation upon fencing
    const pmAbortTest = new DatabaseProcessLeaseManager(client.sqlite, {
      role: 'ABORT_TEST_ROLE',
      instanceId: 'inst_abort_test',
      leaseDurationMs: 30,
    });
    await pmAbortTest.acquire();

    const controller = new AbortController();
    let abortedWithError: any = null;
    controller.signal.addEventListener('abort', () => {
      abortedWithError = controller.signal.reason;
    });

    pmAbortTest.registerAbortController('job_123', controller);

    // Expire and force renewal failure to trigger self-fencing
    await new Promise((r) => setTimeout(r, 40));
    const renewFailed = await pmAbortTest.renew();
    assert.strictEqual(renewFailed, false);
    assert.strictEqual(pmAbortTest.isFenced, true);
    assert.ok(controller.signal.aborted, 'Registered controller must be aborted on fencing');
    assert.ok(abortedWithError instanceof WorkerFencedError, 'Abort reason must be WorkerFencedError');

    // 10B: Clean release on pm1
    await pm1.release().catch(() => {});

    passed++;
    details.push('Test 10 Passed: Heartbeat, abort controller registration, and fail-closed fencing contracts verified.');

  } finally {
    client.close();
    try {
      if (fs.existsSync(testDir)) {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup error on open file handles
    }
  }

  return { passed, total, details };
}

// Allow direct execution via tsx
if (
  process.argv[1]?.endsWith('test-step70-unit2-process-lease.ts') ||
  process.argv[1]?.endsWith('test-step70-unit2-process-lease.js')
) {
  runStep70Unit2Tests()
    .then((result) => {
      console.log('\n======================================================');
      console.log('Step 70 Unit 2 Process Lease Hardening Tests PASSED:');
      console.log(`Passed: ${result.passed} / ${result.total}`);
      for (const d of result.details) {
        console.log(`• ${d}`);
      }
      console.log('======================================================\n');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Step 70 Unit 2 Process Lease Hardening Tests FAILED:', err);
      process.exit(1);
    });
}
