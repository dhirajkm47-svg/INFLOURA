import assert from 'node:assert';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteCycleRepository,
  CycleNotFoundError,
  CycleStateMutationFencedError,
  InvalidCycleStateTransitionError,
  StageMutationFencedError,
  StageNotFoundError,
  type DatabaseInstance,
} from './index.js';

export async function runStep70Unit4MutationFencingTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  console.log('\n=============================================================');
  console.log('Running Step 70 Unit 4 Cycle & Stage Mutation Fencing Tests...');
  console.log('=============================================================\n');

  const testDir = path.join(os.tmpdir(), `infloura-unit4-${Date.now()}`);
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
    // Test 1: Valid cycle-state mutation succeeds with correct fencing context
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-01');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_1', 1);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_01',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_01',
      });

      const lockKey = 'scope_lock_FITNESS_INSTAGRAM';
      const acquired = await cycleRepo.acquireLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      assert.strictEqual(acquired, true);

      const updated = await cycleRepo.updateCycleState(
        cycle.id,
        'RUNNING',
        { startedAt: new Date().toISOString(), failureReason: null },
        {
          instanceId: 'inst_worker_1',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          expectedPriorState: 'CREATED',
          expectedLockEpoch: 1,
        }
      );

      assert.strictEqual(updated.state, 'RUNNING');
      assert.ok(updated.startedAt);
      assert.strictEqual(updated.streamEpoch, 1, 'Stream epoch must remain 1');

      // Verify DB row directly
      const dbRow = dbInstance.sqlite.prepare('SELECT * FROM marketing_cycles WHERE id = ?').get(cycle.id) as any;
      assert.strictEqual(dbRow.state, 'RUNNING');
      assert.strictEqual(dbRow.stream_epoch, 1);

      passed++;
      console.log('✓ Test 1 Passed: Valid cycle-state mutation succeeds with correct fencing context');
    }

    // --------------------------------------------------------------------------
    // Test 2: Stale process epoch is rejected (CycleStateMutationFencedError)
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-02');
      // Lease was taken over and advanced to epoch 2
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_1', 2);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_02',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_02',
      });

      const lockKey = 'scope_lock_FITNESS_INSTAGRAM';
      await cycleRepo.acquireLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_1',
        processEpoch: 2,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Zombie worker attempts mutation with stale processEpoch = 1
      let rejected = false;
      try {
        await cycleRepo.updateCycleState(
          cycle.id,
          'RUNNING',
          { startedAt: new Date().toISOString() },
          {
            instanceId: 'inst_worker_1',
            processEpoch: 1, // STALE process epoch
            daemonRole: 'EXECUTION_WORKER',
            expectedPriorState: 'CREATED',
            expectedLockEpoch: 1,
          }
        );
      } catch (err) {
        if (err instanceof CycleStateMutationFencedError) {
          rejected = true;
        }
      }

      assert.strictEqual(rejected, true, 'Mutation with stale process epoch must throw CycleStateMutationFencedError');

      // Verify DB cycle remains unchanged
      const dbRow = dbInstance.sqlite.prepare('SELECT state FROM marketing_cycles WHERE id = ?').get(cycle.id) as any;
      assert.strictEqual(dbRow.state, 'CREATED', 'Cycle state must remain completely unchanged');

      passed++;
      console.log('✓ Test 2 Passed: Stale process epoch is rejected with CycleStateMutationFencedError');
    }

    // --------------------------------------------------------------------------
    // Test 3: Expired process lease is rejected (CycleStateMutationFencedError)
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-03');
      // Seed an expired process lease (-10 seconds)
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_1', 1, -10_000);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_03',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_03',
      });

      // Manually seed lock row since acquireLock fails closed on expired lease
      dbInstance.sqlite.prepare(`
        INSERT INTO marketing_cycle_locks (
          lock_key, cycle_id, owner_instance_id, owner_process_epoch,
          lock_epoch, is_held, acquired_at, expires_at
        ) VALUES ('scope_lock_FITNESS_INSTAGRAM', ?, 'inst_worker_1', 1, 1, 1, datetime('now'), datetime('now', '+300 seconds'))
      `).run(cycle.id);

      let rejected = false;
      try {
        await cycleRepo.updateCycleState(
          cycle.id,
          'RUNNING',
          {},
          {
            instanceId: 'inst_worker_1',
            processEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
            expectedPriorState: 'CREATED',
            expectedLockEpoch: 1,
          }
        );
      } catch (err) {
        if (err instanceof CycleStateMutationFencedError) {
          rejected = true;
        }
      }

      assert.strictEqual(rejected, true, 'Expired process lease must reject mutation');
      const dbRow = dbInstance.sqlite.prepare('SELECT state FROM marketing_cycles WHERE id = ?').get(cycle.id) as any;
      assert.strictEqual(dbRow.state, 'CREATED');

      passed++;
      console.log('✓ Test 3 Passed: Expired process lease is rejected with CycleStateMutationFencedError');
    }

    // --------------------------------------------------------------------------
    // Test 4: Stale scope-lock epoch is rejected (CycleStateMutationFencedError)
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-04');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_1', 1);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_04',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_04',
      });

      const lockKey = 'scope_lock_FITNESS_INSTAGRAM';
      await cycleRepo.acquireLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Simulate recovery that bumped lock_epoch to 2
      dbInstance.sqlite.prepare(`
        UPDATE marketing_cycle_locks SET lock_epoch = 2 WHERE lock_key = ?
      `).run(lockKey);

      let rejected = false;
      try {
        await cycleRepo.updateCycleState(
          cycle.id,
          'RUNNING',
          {},
          {
            instanceId: 'inst_worker_1',
            processEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
            expectedPriorState: 'CREATED',
            expectedLockEpoch: 1, // STALE lock epoch
          }
        );
      } catch (err) {
        if (err instanceof CycleStateMutationFencedError) {
          rejected = true;
        }
      }

      assert.strictEqual(rejected, true, 'Stale lock epoch must throw CycleStateMutationFencedError');
      const dbRow = dbInstance.sqlite.prepare('SELECT state FROM marketing_cycles WHERE id = ?').get(cycle.id) as any;
      assert.strictEqual(dbRow.state, 'CREATED');

      passed++;
      console.log('✓ Test 4 Passed: Stale scope-lock epoch is rejected with CycleStateMutationFencedError');
    }

    // --------------------------------------------------------------------------
    // Test 5: Wrong owner or cycle association is rejected
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-05');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_A', 1);
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_B', 1);

      const cycleA = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_05a',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_05a',
      });
      const cycleB = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_05b',
        scope: { channel: 'INSTAGRAM', targetAudience: 'TECH' },
        idempotencyKey: 'idem_05b',
      });

      // Worker A acquires lock for cycle A
      await cycleRepo.acquireLock('lock_FITNESS', cycleA.id, 300_000, {
        instanceId: 'inst_worker_A',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Worker B attempts to mutate cycle A
      let wrongOwnerRejected = false;
      try {
        await cycleRepo.updateCycleState(
          cycleA.id,
          'RUNNING',
          {},
          {
            instanceId: 'inst_worker_B', // WRONG owner
            processEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
            expectedPriorState: 'CREATED',
            expectedLockEpoch: 1,
          }
        );
      } catch (err) {
        if (err instanceof CycleStateMutationFencedError) {
          wrongOwnerRejected = true;
        }
      }
      assert.strictEqual(wrongOwnerRejected, true, 'Wrong worker instance must be rejected');

      // Worker A attempts to mutate cycle B while holding lock for cycle A
      let wrongCycleRejected = false;
      try {
        await cycleRepo.updateCycleState(
          cycleB.id,
          'RUNNING',
          {},
          {
            instanceId: 'inst_worker_A',
            processEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
            expectedPriorState: 'CREATED',
            expectedLockEpoch: 1,
          }
        );
      } catch (err) {
        if (err instanceof CycleStateMutationFencedError) {
          wrongCycleRejected = true;
        }
      }
      assert.strictEqual(wrongCycleRejected, true, 'Wrong cycle association must be rejected');

      passed++;
      console.log('✓ Test 5 Passed: Wrong owner or cycle association is rejected');
    }

    // --------------------------------------------------------------------------
    // Test 6: Concurrent conflicting cycle-state updates produce one valid winner
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-06');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_1', 1);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_06',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_06',
      });

      const lockKey = 'scope_lock_FITNESS_INSTAGRAM';
      await cycleRepo.acquireLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Worker 1 transitions CREATED -> RUNNING
      const winner = await cycleRepo.updateCycleState(
        cycle.id,
        'RUNNING',
        { failureReason: null },
        {
          instanceId: 'inst_worker_1',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          expectedPriorState: 'CREATED',
          expectedLockEpoch: 1,
        }
      );
      assert.strictEqual(winner.state, 'RUNNING');

      // Conflicting worker attempts to transition CREATED -> RUNNING with stale expectedPriorState = 'CREATED'
      let conflictRejected = false;
      try {
        await cycleRepo.updateCycleState(
          cycle.id,
          'RUNNING',
          { failureReason: 'stale update' },
          {
            instanceId: 'inst_worker_1',
            processEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
            expectedPriorState: 'CREATED', // Cycle is already RUNNING
            expectedLockEpoch: 1,
          }
        );
      } catch (err) {
        if (err instanceof InvalidCycleStateTransitionError) {
          conflictRejected = true;
        }
      }

      assert.strictEqual(conflictRejected, true, 'Conflicting CAS update must be rejected with InvalidCycleStateTransitionError');

      // Verify DB state was NOT modified by conflicting attempt
      const dbRow = dbInstance.sqlite.prepare('SELECT failure_reason FROM marketing_cycles WHERE id = ?').get(cycle.id) as any;
      assert.strictEqual(dbRow.failure_reason, null);

      passed++;
      console.log('✓ Test 6 Passed: Concurrent conflicting cycle-state updates produce one valid winner');
    }

    // --------------------------------------------------------------------------
    // Test 7: Stale stage update is rejected (StageMutationFencedError)
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-07');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_1', 1);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_07',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_07',
      });

      const stage = await cycleRepo.createStage({
        cycleId: cycle.id,
        stageType: 'RESEARCH',
        sequenceOrder: 1,
        status: 'PENDING',
        idempotencyKey: 'idem_stg_07',
      });

      const lockKey = 'scope_lock_FITNESS_INSTAGRAM';
      await cycleRepo.acquireLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // 1. Valid stage update succeeds
      const updatedStage = await cycleRepo.updateStage(
        stage.id,
        { status: 'RUNNING', startedAt: new Date().toISOString() },
        {
          cycleId: cycle.id,
          instanceId: 'inst_worker_1',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          expectedStageStatus: 'PENDING',
          expectedLockEpoch: 1,
        }
      );
      assert.strictEqual(updatedStage.status, 'RUNNING');

      // 2. Stale stage update with wrong expectedStageStatus fails
      let statusMismatch = false;
      try {
        await cycleRepo.updateStage(
          stage.id,
          { status: 'COMPLETED' },
          {
            cycleId: cycle.id,
            instanceId: 'inst_worker_1',
            processEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
            expectedStageStatus: 'PENDING', // Status is already RUNNING
            expectedLockEpoch: 1,
          }
        );
      } catch (err) {
        if (err instanceof StageMutationFencedError) {
          statusMismatch = true;
        }
      }
      assert.strictEqual(statusMismatch, true, 'Stage status mismatch must throw StageMutationFencedError');

      // 3. Stale lock epoch fails
      let staleLockEpoch = false;
      try {
        await cycleRepo.updateStage(
          stage.id,
          { status: 'COMPLETED' },
          {
            cycleId: cycle.id,
            instanceId: 'inst_worker_1',
            processEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
            expectedStageStatus: 'RUNNING',
            expectedLockEpoch: 99, // STALE lock epoch
          }
        );
      } catch (err) {
        if (err instanceof StageMutationFencedError) {
          staleLockEpoch = true;
        }
      }
      assert.strictEqual(staleLockEpoch, true, 'Stale lock epoch on stage update must throw StageMutationFencedError');

      // Verify DB stage state remains RUNNING
      const dbStage = dbInstance.sqlite.prepare('SELECT status FROM cycle_stages WHERE id = ?').get(stage.id) as any;
      assert.strictEqual(dbStage.status, 'RUNNING');

      passed++;
      console.log('✓ Test 7 Passed: Stale stage update is rejected with StageMutationFencedError');
    }

    // --------------------------------------------------------------------------
    // Test 8: Invalid expected state is rejected without partial mutation
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-08');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_1', 1);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_08',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_08',
        metadata: { initialKey: 'initialVal' },
      });

      const lockKey = 'scope_lock_FITNESS_INSTAGRAM';
      await cycleRepo.acquireLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      let rejected = false;
      try {
        await cycleRepo.updateCycleState(
          cycle.id,
          'COMPLETED',
          {
            metadata: { corruptedKey: 'corruptedVal' },
            failureReason: 'should not be set',
            completedAt: new Date().toISOString(),
          },
          {
            instanceId: 'inst_worker_1',
            processEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
            expectedPriorState: 'RUNNING', // Cycle is in CREATED state!
            expectedLockEpoch: 1,
          }
        );
      } catch (err) {
        if (err instanceof InvalidCycleStateTransitionError) {
          rejected = true;
        }
      }

      assert.strictEqual(rejected, true, 'Must throw InvalidCycleStateTransitionError');

      // Verify no partial mutation occurred
      const dbRow = dbInstance.sqlite.prepare('SELECT * FROM marketing_cycles WHERE id = ?').get(cycle.id) as any;
      assert.strictEqual(dbRow.state, 'CREATED');
      assert.strictEqual(dbRow.failure_reason, null);
      assert.strictEqual(dbRow.completed_at, null);
      const metadata = JSON.parse(dbRow.metadata);
      assert.deepStrictEqual(metadata, { initialKey: 'initialVal' });

      passed++;
      console.log('✓ Test 8 Passed: Invalid expected state is rejected without partial mutation');
    }

    // --------------------------------------------------------------------------
    // Test 9: Ordinary transitions do not increment stream_epoch
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-09');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_1', 1);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_09',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_09',
      });
      assert.strictEqual(cycle.streamEpoch, 1, 'Initial stream epoch must be 1');

      const lockKey = 'scope_lock_FITNESS_INSTAGRAM';
      await cycleRepo.acquireLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_1',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Transition 1: CREATED -> RUNNING
      const t1 = await cycleRepo.updateCycleState(
        cycle.id,
        'RUNNING',
        { currentStage: 'RESEARCH' },
        {
          instanceId: 'inst_worker_1',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          expectedPriorState: 'CREATED',
          expectedLockEpoch: 1,
        }
      );
      assert.strictEqual(t1.streamEpoch, 1);

      // Transition 2: Stage progression RUNNING -> RUNNING (next stage)
      const t2 = await cycleRepo.updateCycleState(
        cycle.id,
        'RUNNING',
        { currentStage: 'TREND_ANALYSIS' },
        {
          instanceId: 'inst_worker_1',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          expectedPriorState: 'RUNNING',
          expectedLockEpoch: 1,
        }
      );
      assert.strictEqual(t2.streamEpoch, 1);

      // Transition 3: RUNNING -> WAITING_FOR_APPROVAL
      const t3 = await cycleRepo.updateCycleState(
        cycle.id,
        'WAITING_FOR_APPROVAL',
        {},
        {
          instanceId: 'inst_worker_1',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          expectedPriorState: 'RUNNING',
          expectedLockEpoch: 1,
        }
      );
      assert.strictEqual(t3.streamEpoch, 1);

      // Verify database row
      const dbRow = dbInstance.sqlite.prepare('SELECT stream_epoch FROM marketing_cycles WHERE id = ?').get(cycle.id) as any;
      assert.strictEqual(dbRow.stream_epoch, 1, 'stream_epoch must remain 1 across all ordinary transitions');

      passed++;
      console.log('✓ Test 9 Passed: Ordinary transitions do not increment stream_epoch');
    }

    // --------------------------------------------------------------------------
    // Test 10: Same-cycle recovery/resumption behavior remains valid
    // --------------------------------------------------------------------------
    total++;
    {
      const { dbInstance, cycleRepo } = createTestDb('test-10');
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_original', 1);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_10',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_10',
      });

      const lockKey = 'scope_lock_FITNESS_INSTAGRAM';
      await cycleRepo.acquireLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_original',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Pause cycle and release lock
      await cycleRepo.updateCycleState(
        cycle.id,
        'PAUSED',
        { pausedAt: new Date().toISOString() },
        {
          instanceId: 'inst_worker_original',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          expectedPriorState: 'CREATED',
          expectedLockEpoch: 1,
        }
      );
      await cycleRepo.releaseLock(lockKey, cycle.id, {
        instanceId: 'inst_worker_original',
        processEpoch: 1,
        lockEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      // Now a new worker takes over the system at epoch 2
      seedProcessLease(dbInstance, 'EXECUTION_WORKER', 'inst_worker_new', 2);

      // New worker resumes cycle lock: bumps lock_epoch from 2 to 3
      const resumed = await cycleRepo.resumeCycleLock!(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_new',
        processEpoch: 2,
        daemonRole: 'EXECUTION_WORKER',
        expectedLockEpoch: 2,
      });
      assert.strictEqual(resumed, true, 'Resuming lock must succeed');

      const lockDetails = await cycleRepo.getLockDetails!(lockKey);
      assert.ok(lockDetails);
      assert.strictEqual(lockDetails.lockEpoch, 3);
      assert.strictEqual(lockDetails.ownerInstanceId, 'inst_worker_new');

      // New worker updates cycle state to RUNNING with new lock epoch (3) and authorized streamEpoch = 2
      const resumedCycle = await cycleRepo.updateCycleState(
        cycle.id,
        'RUNNING',
        { pausedAt: null, streamEpoch: 2 },
        {
          instanceId: 'inst_worker_new',
          processEpoch: 2,
          daemonRole: 'EXECUTION_WORKER',
          expectedPriorState: 'PAUSED',
          expectedLockEpoch: 3,
          expectedStreamEpoch: 1,
        }
      );

      assert.strictEqual(resumedCycle.state, 'RUNNING');
      assert.strictEqual(resumedCycle.streamEpoch, 2);

      const dbRow = dbInstance.sqlite.prepare('SELECT state, stream_epoch FROM marketing_cycles WHERE id = ?').get(cycle.id) as any;
      assert.strictEqual(dbRow.state, 'RUNNING');
      assert.strictEqual(dbRow.stream_epoch, 2);

      passed++;
      console.log('✓ Test 10 Passed: Same-cycle recovery/resumption behavior remains valid');
    }

    // --------------------------------------------------------------------------
    // Test 11: Regression verification against un-fenced legacy operations
    // --------------------------------------------------------------------------
    total++;
    {
      const { cycleRepo, dbInstance: dbTest11 } = createTestDb('test-11');

      // Un-fenced cycle creation
      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_11',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FITNESS' },
        idempotencyKey: 'idem_11',
      });

      // Un-fenced stage creation
      const stage = await cycleRepo.createStage({
        cycleId: cycle.id,
        stageType: 'RESEARCH',
        sequenceOrder: 1,
        status: 'PENDING',
        idempotencyKey: 'idem_stg_11',
      });

      // Explicit maintenance-only unfenced cycle update operates on separate API
      const updatedCycle = await cycleRepo.maintenanceUpdateCycleStateUnfenced!(cycle.id, 'RUNNING', {
        failureReason: null,
      });
      assert.strictEqual(updatedCycle.state, 'RUNNING');

      // Explicit maintenance-only unfenced stage update operates on separate API
      const updatedStage = await cycleRepo.maintenanceUpdateStageUnfenced!(stage.id, {
        status: 'COMPLETED',
      });
      assert.strictEqual(updatedStage.status, 'COMPLETED');

      // Query validations
      const foundCycle = await cycleRepo.getCycleById(cycle.id);
      assert.ok(foundCycle);
      assert.strictEqual(foundCycle.state, 'RUNNING');

      const foundStage = await cycleRepo.getStageById(stage.id);
      assert.ok(foundStage);
      assert.strictEqual(foundStage.status, 'COMPLETED');

      // Protected updateCycleState strictly rejects missing fencing context
      let missingFencingRejected = false;
      try {
        await cycleRepo.updateCycleState(cycle.id, 'RUNNING', undefined, undefined as any);
      } catch (err) {
        if (err instanceof CycleStateMutationFencedError) {
          missingFencingRejected = true;
        }
      }
      assert.strictEqual(missingFencingRejected, true, 'Protected updateCycleState must reject missing fencing context');

      // Protected updateStage strictly rejects missing fencing context
      let missingStageFencingRejected = false;
      try {
        await cycleRepo.updateStage(stage.id, { status: 'PENDING' }, undefined as any);
      } catch (err) {
        if (err instanceof StageMutationFencedError) {
          missingStageFencingRejected = true;
        }
      }
      assert.strictEqual(missingStageFencingRejected, true, 'Protected updateStage must reject missing fencing context');

      // Incomplete fencing context (missing expectedLockEpoch) is strictly rejected
      let incompleteFencingRejected = false;
      try {
        await cycleRepo.updateCycleState(cycle.id, 'RUNNING', undefined, {
          instanceId: 'inst_test',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
        } as any);
      } catch (err) {
        if (err instanceof CycleStateMutationFencedError) {
          incompleteFencingRejected = true;
        }
      }
      assert.strictEqual(incompleteFencingRejected, true, 'Incomplete fencing context must be rejected');

      // Wrong lockKey (lock_key mismatch against acquired lock row) is strictly rejected
      seedProcessLease(dbTest11, 'EXECUTION_WORKER', 'inst_lock_key_check', 1);
      await cycleRepo.acquireLock('scope_lock_INSTAGRAM_CREATORS_ALL', cycle.id, 300_000, {
        instanceId: 'inst_lock_key_check',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      let wrongLockKeyRejected = false;
      try {
        await cycleRepo.updateCycleState(cycle.id, 'RUNNING', undefined, {
          instanceId: 'inst_lock_key_check',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          lockKey: `marketing_cycle:${cycle.id}`,
          expectedLockEpoch: 1,
        });
      } catch (err) {
        if (err instanceof CycleStateMutationFencedError && err.message.includes('mismatch')) {
          wrongLockKeyRejected = true;
        }
      }
      assert.strictEqual(wrongLockKeyRejected, true, 'Wrong lockKey must be rejected on updateCycleState');

      let wrongStageLockKeyRejected = false;
      try {
        await cycleRepo.updateStage(stage.id, { status: 'PENDING' }, {
          cycleId: cycle.id,
          instanceId: 'inst_lock_key_check',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          lockKey: `marketing_cycle:${cycle.id}`,
          expectedLockEpoch: 1,
        });
      } catch (err) {
        if (err instanceof StageMutationFencedError && err.message.includes('mismatch')) {
          wrongStageLockKeyRejected = true;
        }
      }
      assert.strictEqual(wrongStageLockKeyRejected, true, 'Wrong lockKey must be rejected on updateStage');

      // Non-existent cycle throws CycleNotFoundError
      let notFound = false;
      try {
        await cycleRepo.maintenanceUpdateCycleStateUnfenced!('non_existent', 'RUNNING');
      } catch (err) {
        if (err instanceof CycleNotFoundError) {
          notFound = true;
        }
      }
      assert.strictEqual(notFound, true, 'Non-existent cycle must throw CycleNotFoundError');

      // Non-existent stage throws StageNotFoundError
      let stageNotFound = false;
      try {
        await cycleRepo.maintenanceUpdateStageUnfenced!('non_existent_stage', { status: 'FAILED' });
      } catch (err) {
        if (err instanceof StageNotFoundError) {
          stageNotFound = true;
        }
      }
      assert.strictEqual(stageNotFound, true, 'Non-existent stage must throw StageNotFoundError');

      passed++;
      console.log('✓ Test 11 Passed: Segregation of maintenance-only unfenced operations and rejection of missing/incomplete fencing');
    }

    console.log('\n=============================================================');
    console.log(`Step 70 Unit 4 Mutation Fencing Tests: ${passed}/${total} Passed (100%)`);
    console.log('=============================================================\n');

    return {
      success: passed === total,
      testsPassed: passed,
      totalTests: total,
    };
  } finally {
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  }
}

// Allow direct CLI execution
if (process.argv[1]?.includes('test-step70-unit4-mutation-fencing')) {
  runStep70Unit4MutationFencingTests()
    .then((result) => {
      if (!result.success) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Test runner fatal error:', err);
      process.exit(1);
    });
}
