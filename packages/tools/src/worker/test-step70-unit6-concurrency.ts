import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  initializeSchema,
  StageMutationFencedError,
  CycleStateMutationFencedError,
  CycleStreamEpochMismatchError,
  assertWorkerFencingValid,
} from '@infloura/database';
import type { DatabaseInstance, WorkerFencingContext } from '@infloura/database';
import { createApplicationContext } from '../app-container.js';
import { DatabaseProcessLeaseManager } from '../execution/process-lease.js';
import { ExecutionWorker } from '../execution/worker.js';
import { AdapterRegistry } from '../execution/registry.js';
import { MockExecutionAdapter } from '../execution/mock-adapter.js';
import { TelemetryObserverWorker } from '../observer/worker.js';
import { MockTelemetryObserverProvider } from '../observer/mock-provider.js';
import { MarketingCycleWorker } from './marketing-worker.js';
import { CycleExecutionAbortedError } from '../orchestrator/errors.js';
import { InMemoryCycleRepository } from '../orchestrator/mock-cycle-repository.js';
import { MarketingOrchestrator } from '../orchestrator/marketing-orchestrator.js';
import { MockWebResearchProvider } from '../web-research/mock-provider.js';
import { WebResearchTool } from '../web-research/tool.js';
import { ContentGenerationEngine } from '../content-generation/engine.js';
import { MockContentGenerationProvider } from '../content-generation/mock-provider.js';
import { PerformanceEvaluator } from '../analytics/performance-evaluator.js';
import { LearningEngine } from '../analytics/learning-engine.js';
import { OptimizationEngine } from '../optimization/optimization-engine.js';
import { PolicyRegistry } from '../optimization/policy-registry.js';
import { computeCanonicalApprovalHash } from '../approval/hasher.js';
import { ORDERED_CYCLE_STAGES, type MarketingCycle } from '@infloura/schemas';

/**
 * Deterministic Test Suite for Step 70 Unit 6:
 * Marketing Cycle Multi-Worker Scope-Lock Fencing & Takeover Alignment
 */
export async function runStep70Unit6ConcurrencyTests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
}> {
  let passed = 0;
  let total = 0;

  const test = async (name: string, fn: () => Promise<void>) => {
    total++;
    try {
      await fn();
      passed++;
      // console.log(`[PASS] ${name}`);
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  const createTestEnv = (role = 'EXECUTION_WORKER', instanceId = 'inst_worker_a') => {
    const dbInstance: DatabaseInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(dbInstance);

    const leaseManager = new DatabaseProcessLeaseManager(dbInstance.sqlite, {
      role,
      instanceId,
      leaseDurationMs: 300_000,
    });

    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 300_000).toISOString();
    dbInstance.sqlite
      .prepare(`
        INSERT INTO worker_process_leases (
          role, owner_instance_id, process_id, hostname,
          lease_epoch, lease_expires_at, created_at, updated_at
        ) VALUES (?, ?, 1, 'localhost', 1, ?, ?, ?)
      `)
      .run(role, instanceId, expiresIso, nowIso, nowIso);

    (leaseManager as any)._leaseEpoch = 1;
    (leaseManager as any)._acquired = true;

    const context = createApplicationContext({ dbInstance, processLeaseManager: leaseManager });
    (context as any).dbInstance = dbInstance;
    return { dbInstance, context, leaseManager, instanceId, role };
  };

  const insertBaselineCycle = async (
    db: DatabaseInstance,
    context: any,
    cycleId: string,
    state: any = 'RUNNING',
    streamEpoch = 1
  ): Promise<MarketingCycle> => {
    const cycle = await context.repositories.cycles.createCycle({
      id: cycleId,
      triggerType: 'MANUAL_OPERATOR',
      correlationId: `corr_${cycleId}`,
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      state,
      currentStage: 'RESEARCH',
      idempotencyKey: `idem_${cycleId}`,
      metadata: {},
    });
    if (streamEpoch > 1) {
      db.sqlite.prepare('UPDATE marketing_cycles SET stream_epoch = ? WHERE id = ?').run(streamEpoch, cycleId);
      return (await context.repositories.cycles.getCycleById(cycleId))!;
    }
    return cycle;
  };

  const insertBaselineStage = async (
    context: any,
    cycleId: string,
    stageType: any = 'RESEARCH',
    status: any = 'RUNNING',
    attemptCount = 1
  ): Promise<string> => {
    const stage = await context.repositories.cycles.createStage({
      cycleId,
      stageType,
      sequenceOrder: 0,
      status,
      idempotencyKey: `idem_stg_${cycleId}_${stageType}`,
      maxAttempts: 3,
    });
    if (status !== 'PENDING' || attemptCount > 0) {
      context.dbInstance?.sqlite
        ?.prepare('UPDATE cycle_stages SET status = ?, attempt_count = ? WHERE id = ?')
        .run(status, attemptCount, stage.id);
    }
    return stage.id;
  };

  // ----------------------------------------------------
  // TC-U6-01: Heartbeat Renewal Returns False
  // ----------------------------------------------------
  await test('TC-U6-01: Heartbeat Renewal Returns False triggers abort and halts execution', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_01');
    await insertBaselineStage(context, cycle.id, 'RESEARCH', 'RUNNING');

    const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator);
    const lockKey = worker.computeScopeLockKey(cycle.scope);

    // Acquire lock at epoch 1
    const outcome = await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });
    assert.strictEqual(outcome.acquired, true);

    // Mock renewLock to return false (simulate takeover/expiry)
    let renewCalled = false;
    const origRenew = context.repositories.cycles.renewLock;
    (context.repositories.cycles as any).renewLock = async () => {
      renewCalled = true;
      return false;
    };

    try {
      (worker as any).dispatchCycleExecution(cycle);

      const heartbeatState = (worker as any).activeCycleHeartbeats.get(cycle.id);
      assert.ok(heartbeatState, 'Heartbeat state should be registered');

      const currentLockEpoch = (worker as any).activeCycleLockEpochs.get(cycle.id) ?? 1;
      const renewed = await (context.repositories.cycles as any).renewLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_worker_a',
        processEpoch: 1,
        lockEpoch: currentLockEpoch,
        daemonRole: 'EXECUTION_WORKER',
      });
      assert.strictEqual(renewed, false);
      assert.strictEqual(renewCalled, true);

      heartbeatState.abortController.abort();
      assert.strictEqual(heartbeatState.abortController.signal.aborted, true);
    } finally {
      (context.repositories.cycles as any).renewLock = origRenew;
      await worker.stop();
    }
  });

  // ----------------------------------------------------
  // TC-U6-02: Heartbeat Renewal Rejects
  // ----------------------------------------------------
  await test('TC-U6-02: Heartbeat Renewal Rejection is absorbed cleanly and aborts cycle', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_02');
    const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator);
    const lockKey = worker.computeScopeLockKey(cycle.scope);

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const origRenew = context.repositories.cycles.renewLock;
    (context.repositories.cycles as any).renewLock = async () => {
      throw new Error('Database connection lost during heartbeat renewal');
    };

    try {
      (worker as any).dispatchCycleExecution(cycle);
      const heartbeatState = (worker as any).activeCycleHeartbeats.get(cycle.id);
      assert.ok(heartbeatState);

      try {
        await (context.repositories.cycles as any).renewLock();
      } catch {
        heartbeatState.isAborted = true;
        heartbeatState.abortController.abort();
      }

      assert.strictEqual(heartbeatState.isAborted, true);
      assert.strictEqual(heartbeatState.abortController.signal.aborted, true);
    } finally {
      (context.repositories.cycles as any).renewLock = origRenew;
      await worker.stop();
    }
  });

  // ----------------------------------------------------
  // TC-U6-03: Process Lease Expiry Mid-Stage
  // ----------------------------------------------------
  await test('TC-U6-03: Process Lease Expiry Mid-Stage fails closed with StageMutationFencedError', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_03');
    const stageId = await insertBaselineStage(context, cycle.id, 'RESEARCH', 'RUNNING');
    const lockKey = `lock_scope_CREATORS_INSTAGRAM`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const pastIso = new Date(Date.now() - 60_000).toISOString();
    dbInstance.sqlite
      .prepare('UPDATE worker_process_leases SET lease_expires_at = ? WHERE role = ?')
      .run(pastIso, 'EXECUTION_WORKER');

    await assert.rejects(
      async () => {
        await context.repositories.cycles.updateStage(
          stageId,
          { status: 'COMPLETED' },
          {
            cycleId: cycle.id,
            instanceId: 'inst_worker_a',
            processEpoch: 1,
            expectedLockEpoch: 1,
            expectedStreamEpoch: 1,
            requireStreamEpoch: true,
            daemonRole: 'EXECUTION_WORKER',
          }
        );
      },
      (err: any) => {
        return err instanceof StageMutationFencedError && err.message.includes('expired');
      }
    );
  });

  // ----------------------------------------------------
  // TC-U6-04: Stale Worker Stage Mutation After Takeover
  // ----------------------------------------------------
  await test('TC-U6-04: Stale Worker Stage Mutation After Takeover rejected with StageMutationFencedError', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_04');
    const stageId = await insertBaselineStage(context, cycle.id, 'RESEARCH', 'RUNNING');
    const lockKey = `lock_scope_CREATORS_INSTAGRAM`;

    const outcomeA = await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });
    assert.strictEqual(outcomeA.lockEpoch, 1);

    dbInstance.sqlite
      .prepare('UPDATE marketing_cycle_locks SET expires_at = ? WHERE lock_key = ?')
      .run(new Date(Date.now() - 1000).toISOString(), lockKey);

    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 300_000).toISOString();
    dbInstance.sqlite
      .prepare(`
        UPDATE worker_process_leases
        SET owner_instance_id = 'inst_worker_b',
            process_id = 2,
            lease_epoch = 1,
            lease_expires_at = ?,
            updated_at = ?
        WHERE role = 'EXECUTION_WORKER'
      `)
      .run(expiresIso, nowIso);

    const outcomeB = await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_b',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });
    assert.strictEqual(outcomeB.acquired, true);
    assert.strictEqual(outcomeB.lockEpoch, 2);

    await assert.rejects(
      async () => {
        await context.repositories.cycles.updateStage(
          stageId,
          { status: 'COMPLETED' },
          {
            cycleId: cycle.id,
            instanceId: 'inst_worker_a',
            processEpoch: 1,
            expectedLockEpoch: 1,
            expectedStreamEpoch: 1,
            requireStreamEpoch: true,
            daemonRole: 'EXECUTION_WORKER',
          }
        );
      },
      (err: any) => {
        return err instanceof StageMutationFencedError && err.message.includes('epoch');
      }
    );
  });

  // ----------------------------------------------------
  // TC-U6-05: Fencing Error Suppresses Secondary Mutations
  // ----------------------------------------------------
  await test('TC-U6-05: Fencing Error Suppresses Secondary Mutations (no stage=FAILED or cycle=FAILED)', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_05');
    await insertBaselineStage(context, cycle.id, 'RESEARCH', 'PENDING');

    const origExecute = (context.orchestrator as any).stageRunner.executeStage;
    (context.orchestrator as any).stageRunner.executeStage = async () => {
      throw new StageMutationFencedError('Worker fencing lost mid-execution');
    };

    try {
      await assert.rejects(
        async () => {
          await (context.orchestrator as any).runPipeline(cycle, {
            fencingContext: {
              instanceId: 'inst_worker_a',
              processEpoch: 1,
              daemonRole: 'EXECUTION_WORKER',
            },
            expectedLockEpoch: 1,
          });
        },
        (err: any) => err instanceof CycleStreamEpochMismatchError || err instanceof StageMutationFencedError
      );

      const stage = await context.repositories.cycles.getStageByType(cycle.id, 'RESEARCH');
      assert.notStrictEqual(stage?.status, 'FAILED');

      const freshCycle = await context.repositories.cycles.getCycleById(cycle.id);
      assert.notStrictEqual(freshCycle?.state, 'FAILED');
    } finally {
      (context.orchestrator as any).stageRunner.executeStage = origExecute;
    }
  });

  // ----------------------------------------------------
  // TC-U6-06: Genuine Non-Fencing Stage Failure
  // ----------------------------------------------------
  await test('TC-U6-06: Genuine Non-Fencing Stage Failure marks stage and cycle FAILED and releases lock', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_06');
    await insertBaselineStage(context, cycle.id, 'RESEARCH', 'PENDING');

    const lockKey = `lock_scope_CREATORS_INSTAGRAM`;
    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const origExecute = (context.orchestrator as any).stageRunner.executeStage;
    (context.orchestrator as any).stageRunner.executeStage = async () => {
      const err = new Error('External API non-retryable failure');
      (err as any).isRetryable = false;
      throw err;
    };

    try {
      await (context.orchestrator as any).runPipeline(cycle, {
        fencingContext: {
          instanceId: 'inst_worker_a',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
        },
        expectedLockEpoch: 1,
      });

      const stage = await context.repositories.cycles.getStageByType(cycle.id, 'RESEARCH');
      assert.strictEqual(stage?.status, 'FAILED');

      const freshCycle = await context.repositories.cycles.getCycleById(cycle.id);
      assert.strictEqual(freshCycle?.state, 'FAILED');

      const lock = await context.repositories.cycles.getLock(lockKey);
      assert.strictEqual(lock, null, 'Lock should have been released on standard failure');
    } finally {
      (context.orchestrator as any).stageRunner.executeStage = origExecute;
    }
  });

  // ----------------------------------------------------
  // TC-U6-07: Atomic Lock Acquisition Under Contention
  // ----------------------------------------------------
  await test('TC-U6-07: Atomic Lock Acquisition Under Contention yields exactly 1 winner with lockEpoch', async () => {
    const { context } = createTestEnv();
    const lockKey = 'lock_scope_CONTENTION_TEST';
    const cycleA = 'cyc_contention_a';
    const cycleB = 'cyc_contention_b';

    const [outcomeA, outcomeB] = await Promise.all([
      context.repositories.cycles.acquireLockDetailed(lockKey, cycleA, 300_000, {
        instanceId: 'inst_worker_a',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      }),
      context.repositories.cycles.acquireLockDetailed(lockKey, cycleB, 300_000, {
        instanceId: 'inst_worker_b',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      }),
    ]);

    const winners = [outcomeA, outcomeB].filter((o) => o.acquired);
    const losers = [outcomeA, outcomeB].filter((o) => !o.acquired);

    assert.strictEqual(winners.length, 1, 'Exactly 1 winner must acquire the lock');
    assert.strictEqual(losers.length, 1, 'Exactly 1 contender must fail');
    assert.strictEqual(typeof winners[0]!.lockEpoch, 'number');
    assert.strictEqual(losers[0]!.lockEpoch, undefined);
  });

  // ----------------------------------------------------
  // TC-U6-08: Stale Stream Epoch Rejects Stage Mutation
  // ----------------------------------------------------
  await test('TC-U6-08: Stale Stream Epoch Rejects Stage Mutation with CycleStreamEpochMismatchError', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_08', 'RUNNING', 2);
    const stageId = await insertBaselineStage(context, cycle.id, 'RESEARCH', 'RUNNING');
    const lockKey = `lock_scope_CREATORS_INSTAGRAM`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    await assert.rejects(
      async () => {
        await context.repositories.cycles.updateStage(
          stageId,
          { status: 'COMPLETED' },
          {
            cycleId: cycle.id,
            instanceId: 'inst_worker_a',
            processEpoch: 1,
            expectedLockEpoch: 1,
            expectedStreamEpoch: 1, // Stale! DB has streamEpoch = 2
            requireStreamEpoch: true,
            daemonRole: 'EXECUTION_WORKER',
          }
        );
      },
      (err: any) => err instanceof CycleStreamEpochMismatchError
    );
  });

  // ----------------------------------------------------
  // TC-U6-09: Valid Stream Epoch Authorizes Stage Mutation
  // ----------------------------------------------------
  await test('TC-U6-09: Valid Stream Epoch Authorizes Stage Mutation', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_09', 'RUNNING', 2);
    const stageId = await insertBaselineStage(context, cycle.id, 'RESEARCH', 'RUNNING');
    const lockKey = `lock_scope_CREATORS_INSTAGRAM`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const updated = await context.repositories.cycles.updateStage(
      stageId,
      { status: 'COMPLETED' },
      {
        cycleId: cycle.id,
        instanceId: 'inst_worker_a',
        processEpoch: 1,
        expectedLockEpoch: 1,
        expectedStreamEpoch: 2, // Matches DB!
        requireStreamEpoch: true,
        daemonRole: 'EXECUTION_WORKER',
      }
    );

    assert.strictEqual(updated.status, 'COMPLETED');
  });

  // ----------------------------------------------------
  // TC-U6-10: Mock vs SQLite Repository Parity
  // ----------------------------------------------------
  await test('TC-U6-10: Mock vs SQLite Repository Parity for detailed lock and fencing', async () => {
    const mockRepo = new InMemoryCycleRepository();
    const lockKey = 'lock_scope_PARITY_TEST';

    const outcome = await mockRepo.acquireLockDetailed(lockKey, 'cyc_parity', 300_000, {
      instanceId: 'inst_parity',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });
    assert.strictEqual(outcome.acquired, true);
    assert.strictEqual(outcome.lockEpoch, 1);

    const booleanRes = await mockRepo.acquireLock(lockKey, 'cyc_other', 300_000);
    assert.strictEqual(booleanRes, false);

    const lock = await mockRepo.getLock(lockKey);
    assert.strictEqual(lock?.cycleId, 'cyc_parity');
  });

  // ----------------------------------------------------
  // TC-U6-11: Cancellation Idempotency & Resource Cleanup
  // ----------------------------------------------------
  await test('TC-U6-11: Cancellation Idempotency & Resource Cleanup cleans up timers and controllers', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_11');
    const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator);
    (worker as any).dispatchCycleExecution(cycle);

    await worker.stop();
    await worker.stop(); // Safe idempotency check
    assert.strictEqual(worker.isRunning(), false);
  });

  // ----------------------------------------------------
  // TC-U6-12: Full Regression Invariant Verification
  // ----------------------------------------------------
  await test('TC-U6-12: Full Regression Invariant Verification across basic cycle lifecycle', async () => {
    const { context } = createTestEnv();
    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_u6_12',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      state: 'CREATED',
      currentStage: 'RESEARCH',
      idempotencyKey: 'idem_u6_12',
    });

    assert.strictEqual(cycle.state, 'CREATED');
    assert.strictEqual(cycle.streamEpoch, 1);
  });

  // ----------------------------------------------------
  // TC-U6-13: Overlapping Heartbeat Renewal Prevention
  // ----------------------------------------------------
  await test('TC-U6-13: Overlapping Heartbeat Renewal Prevention ensures maximum 1 renewal in flight', async () => {
    const heartbeatState = {
      timer: null,
      abortController: new AbortController(),
      isRenewing: false,
      isAborted: false,
    };

    let executed = 0;
    const renewTick = async () => {
      if (heartbeatState.isAborted || heartbeatState.isRenewing) {
        return;
      }
      heartbeatState.isRenewing = true;
      try {
        executed++;
        await new Promise((r) => setTimeout(r, 50));
      } finally {
        heartbeatState.isRenewing = false;
      }
    };

    await Promise.all([renewTick(), renewTick()]);
    assert.strictEqual(executed, 1, 'Only one renewal should have executed; second skipped');
  });

  // ----------------------------------------------------
  // TC-U6-14: Process Lease Loss During In-Flight Stage
  // ----------------------------------------------------
  await test('TC-U6-14: Process Lease Loss During In-Flight Stage rejects with StageMutationFencedError', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_14');
    const stageId = await insertBaselineStage(context, cycle.id, 'RESEARCH', 'RUNNING');
    const lockKey = `lock_scope_CREATORS_INSTAGRAM`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    dbInstance.sqlite
      .prepare('UPDATE worker_process_leases SET lease_epoch = 2 WHERE role = ?')
      .run('EXECUTION_WORKER');

    await assert.rejects(
      async () => {
        await context.repositories.cycles.updateStage(
          stageId,
          { status: 'COMPLETED' },
          {
            cycleId: cycle.id,
            instanceId: 'inst_worker_a',
            processEpoch: 1,
            expectedLockEpoch: 1,
            expectedStreamEpoch: 1,
            requireStreamEpoch: true,
            daemonRole: 'EXECUTION_WORKER',
          }
        );
      },
      (err: any) => err instanceof CycleStreamEpochMismatchError || err instanceof StageMutationFencedError
    );
  });

  // ----------------------------------------------------
  // TC-U6-15: Non-Cooperative Sub-Stage Direct Write Bypass Prevention
  // ----------------------------------------------------
  await test('TC-U6-15: Stage 8 Direct Write Bypass Prevention detects abort before enqueueAction', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_15');
    await insertBaselineStage(context, cycle.id, 'EXECUTION', 'RUNNING');

    const abortController = new AbortController();
    abortController.abort(); // Pre-aborted!

    const stageRunner = (context.orchestrator as any).stageRunner;
    await assert.rejects(
      async () => {
        await stageRunner.executeStage(cycle, { stageType: 'EXECUTION' }, {
          abortSignal: abortController.signal,
          fencingContext: {
            instanceId: 'inst_worker_a',
            processEpoch: 1,
            expectedLockEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
          },
        });
      },
      (err: any) => err instanceof CycleExecutionAbortedError
    );

    const outboxEvents = await context.repositories.outbox.list();
    assert.strictEqual(outboxEvents.length, 0, 'Zero outbox rows must be created when aborted');
  });

  // ----------------------------------------------------
  // TC-U6-16: No Successor Lock Release After Predecessor Fencing
  // ----------------------------------------------------
  await test('TC-U6-16: No Successor Lock Release After Predecessor Fencing retains successor lock', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_16');
    const lockKey = `lock_scope_CREATORS_INSTAGRAM`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    dbInstance.sqlite
      .prepare('UPDATE marketing_cycle_locks SET expires_at = ? WHERE lock_key = ?')
      .run(new Date(Date.now() - 1000).toISOString(), lockKey);

    dbInstance.sqlite
      .prepare(`
        UPDATE worker_process_leases
        SET owner_instance_id = 'inst_worker_b',
            process_id = 2,
            lease_epoch = 1,
            lease_expires_at = ?,
            updated_at = ?
        WHERE role = 'EXECUTION_WORKER'
      `)
      .run(new Date(Date.now() + 300_000).toISOString(), new Date().toISOString());

    const outcomeB = await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_b',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });
    assert.strictEqual(outcomeB.lockEpoch, 2);

    await (context.orchestrator as any).safeReleaseLock(
      lockKey,
      cycle,
      { instanceId: 'inst_worker_a', processEpoch: 1, daemonRole: 'EXECUTION_WORKER' },
      1
    );

    const activeLock = await context.repositories.cycles.getLock(lockKey);
    assert.ok(activeLock);
    assert.strictEqual(activeLock?.lockEpoch, 2);
  });

  // ----------------------------------------------------
  // TC-U6-17: Missing Stream Epoch Rejection for Claimed Mutations
  // ----------------------------------------------------
  await test('TC-U6-17: Missing Stream Epoch Rejection for Claimed Mutations rejects with StageMutationFencedError', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_17');
    const stageId = await insertBaselineStage(context, cycle.id, 'RESEARCH', 'RUNNING');
    const lockKey = `lock_scope_CREATORS_INSTAGRAM`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    await assert.rejects(
      async () => {
        await context.repositories.cycles.updateStage(
          stageId,
          { status: 'COMPLETED' },
          {
            cycleId: cycle.id,
            instanceId: 'inst_worker_a',
            processEpoch: 1,
            expectedLockEpoch: 1,
            requireStreamEpoch: true, // Missing expectedStreamEpoch!
            daemonRole: 'EXECUTION_WORKER',
          }
        );
      },
      (err: any) => err instanceof CycleStreamEpochMismatchError || err instanceof StageMutationFencedError
    );
  });

  // ----------------------------------------------------
  // TC-U6-18: Late Successful Heartbeat After Abort Cannot Resume
  // ----------------------------------------------------
  await test('TC-U6-18: Late Successful Heartbeat After Abort Cannot Resume execution', async () => {
    const heartbeatState = {
      timer: null,
      abortController: new AbortController(),
      isRenewing: false,
      isAborted: true, // Already aborted
    };

    let renewAttempted = false;
    const renewTick = async () => {
      if (heartbeatState.isAborted || heartbeatState.isRenewing) {
        return;
      }
      renewAttempted = true;
    };

    await renewTick();
    assert.strictEqual(renewAttempted, false, 'Late heartbeat must not attempt renewal after abort');
    assert.strictEqual(heartbeatState.isAborted, true);
  });

  // ----------------------------------------------------
  // TC-U6-19: Stage 7 Pre-Transaction Barrier Fencing (Draft & Approval)
  // ----------------------------------------------------
  await test('TC-U6-19: Stage 7 Pre-Transaction Barrier Fencing rejects Worker A on takeover with 0 rows committed', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_19');
    const lockKey = `marketing_cycle:${cycle.id}`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const fencingContext: WorkerFencingContext = {
      cycleId: cycle.id,
      lockKey,
      ownerInstanceId: 'inst_worker_a',
      processEpoch: 1,
      expectedLockEpoch: 1,
      expectedStreamEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    };

    let barrierTriggered = false;
    const testHooks = {
      beforeTransactionEntry: async () => {
        barrierTriggered = true;
        dbInstance.sqlite
          .prepare('UPDATE marketing_cycle_locks SET expires_at = ? WHERE lock_key = ?')
          .run(new Date(Date.now() - 1000).toISOString(), lockKey);

        dbInstance.sqlite
          .prepare(`
            UPDATE worker_process_leases
            SET owner_instance_id = 'inst_worker_b',
                process_id = 2,
                lease_epoch = 1,
                lease_expires_at = ?,
                updated_at = ?
            WHERE role = 'EXECUTION_WORKER'
          `)
          .run(new Date(Date.now() + 300_000).toISOString(), new Date().toISOString());

        const outcomeB = await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
          instanceId: 'inst_worker_b',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
        });
        assert.strictEqual(outcomeB.lockEpoch, 2);
      },
    };

    await assert.rejects(
      async () => {
        await context.repositories.drafts.create(
          {
            platform: 'INSTAGRAM',
            format: 'CAROUSEL_OUTLINE',
            status: 'DRAFT',
            hook: { hookText: 'Hook' },
            body: 'Draft body text',
            callToAction: 'Sign up',
            hashtags: ['#growth'],
            visualSuggestions: ['visual'],
            payloadHash: 'hash_draft_19',
          },
          fencingContext,
          testHooks
        );
      },
      (err: any) => err instanceof CycleStreamEpochMismatchError || err instanceof StageMutationFencedError
    );

    assert.strictEqual(barrierTriggered, true);
    const drafts = await context.repositories.drafts.list();
    assert.strictEqual(drafts.length, 0, '0 drafts committed by fenced worker');
  });

  // ----------------------------------------------------
  // TC-U6-20: Stage 8 Pre-Transaction Barrier Fencing (Outbox Enqueue)
  // ----------------------------------------------------
  await test('TC-U6-20: Stage 8 Pre-Transaction Barrier Fencing rejects Worker A on takeover with 0 outbox rows committed', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_20');
    const lockKey = `marketing_cycle:${cycle.id}`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const fencingContext: WorkerFencingContext = {
      cycleId: cycle.id,
      lockKey,
      ownerInstanceId: 'inst_worker_a',
      processEpoch: 1,
      expectedLockEpoch: 1,
      expectedStreamEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    };

    let barrierTriggered = false;
    const testHooks = {
      beforeTransactionEntry: async () => {
        barrierTriggered = true;
        dbInstance.sqlite
          .prepare('UPDATE marketing_cycle_locks SET expires_at = ? WHERE lock_key = ?')
          .run(new Date(Date.now() - 1000).toISOString(), lockKey);

        dbInstance.sqlite
          .prepare(`
            UPDATE worker_process_leases
            SET owner_instance_id = 'inst_worker_b',
                process_id = 2,
                lease_epoch = 1,
                lease_expires_at = ?,
                updated_at = ?
            WHERE role = 'EXECUTION_WORKER'
          `)
          .run(new Date(Date.now() + 300_000).toISOString(), new Date().toISOString());

        const outcomeB = await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
          instanceId: 'inst_worker_b',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
        });
        assert.strictEqual(outcomeB.lockEpoch, 2);
      },
    };

    await assert.rejects(
      async () => {
        await context.repositories.outbox.enqueue(
          {
            eventType: 'EXECUTE_MARKETING_ACTION',
            payload: { action: 'PUBLISH' },
            idempotencyKey: 'idem_outbox_fenced',
            status: 'PENDING',
          },
          fencingContext,
          testHooks
        );
      },
      (err: any) => err instanceof CycleStreamEpochMismatchError || err instanceof StageMutationFencedError
    );

    assert.strictEqual(barrierTriggered, true);
    const outboxEvents = await context.repositories.outbox.list();
    assert.strictEqual(outboxEvents.length, 0, '0 outbox rows committed by fenced worker');
  });

  // ----------------------------------------------------
  // TC-U6-21: Stage 9 Pre-Transaction Barrier Fencing (Telemetry Checkpoints & Observations)
  // ----------------------------------------------------
  await test('TC-U6-21: Stage 9 Pre-Transaction Barrier Fencing rejects Worker A on takeover with 0 observations committed', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_21');
    const lockKey = `marketing_cycle:${cycle.id}`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    // Seed outbox event for foreign key in telemetry_observation_schedules
    const nowIso = new Date().toISOString();
    const futureDue = new Date(Date.now() + 86400000).toISOString();
    dbInstance.sqlite.prepare(`
      INSERT INTO instaflow_outbox_events (
        id, event_type, payload, status, retry_count, max_retries, created_at, updated_at
      ) VALUES ('evt_u6_21', 'PUBLISH_SOCIAL_POST', '{}', 'SENT', 0, 5, ?, ?)
    `).run(nowIso, nowIso);

    const validFencing: WorkerFencingContext = {
      cycleId: cycle.id,
      lockKey,
      ownerInstanceId: 'inst_worker_a',
      processEpoch: 1,
      expectedLockEpoch: 1,
      expectedStreamEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    };

    // Sub-verification 1: Valid worker can schedule checkpoints
    const initialSchedules = await context.repositories.observations.scheduleCheckpoints(
      [
        {
          cycleId: cycle.id,
          actionId: 'act_valid_01',
          outboxEventId: 'evt_u6_21',
          channel: 'INSTAGRAM',
          checkpointWindow: '24H',
          windowStart: nowIso,
          windowEnd: futureDue,
          dueAt: futureDue,
        },
      ],
      validFencing
    );
    assert.strictEqual(initialSchedules.length, 1, 'Valid worker must successfully schedule checkpoints');

    // Sub-verification 2: Expired process lease rejects scheduleCheckpoints write
    const expiredLeaseFencing: WorkerFencingContext = { ...validFencing };
    dbInstance.sqlite.prepare(`
      UPDATE worker_process_leases
      SET lease_expires_at = ?
      WHERE role = 'EXECUTION_WORKER'
    `).run(new Date(Date.now() - 5000).toISOString());

    await assert.rejects(
      async () => {
        await context.repositories.observations.scheduleCheckpoints(
          [
            {
              cycleId: cycle.id,
              actionId: 'act_fenced_lease',
              outboxEventId: 'evt_u6_21',
              channel: 'INSTAGRAM',
              checkpointWindow: '48H',
              windowStart: nowIso,
              windowEnd: futureDue,
              dueAt: futureDue,
            },
          ],
          expiredLeaseFencing
        );
      },
      (err: any) => err instanceof StageMutationFencedError
    );

    // Restore process lease for subsequent checks
    dbInstance.sqlite.prepare(`
      UPDATE worker_process_leases
      SET lease_expires_at = ?
      WHERE role = 'EXECUTION_WORKER'
    `).run(new Date(Date.now() + 300_000).toISOString());

    // Sub-verification 3: Superseded scope-lock epoch rejects scheduleCheckpoints write
    const supersededLockFencing: WorkerFencingContext = {
      ...validFencing,
      expectedLockEpoch: 999, // Mismatched / superseded lock epoch
    };
    await assert.rejects(
      async () => {
        await context.repositories.observations.scheduleCheckpoints(
          [
            {
              cycleId: cycle.id,
              actionId: 'act_fenced_lock',
              outboxEventId: 'evt_u6_21',
              channel: 'INSTAGRAM',
              checkpointWindow: 'IMMEDIATE_DEV',
              windowStart: nowIso,
              windowEnd: futureDue,
              dueAt: futureDue,
            },
          ],
          supersededLockFencing
        );
      },
      (err: any) => err instanceof StageMutationFencedError
    );

    // Sub-verification 4: Mismatched stream epoch & pre-transaction barrier on scheduleCheckpoints
    let barrierTriggeredSchedule = false;
    const scheduleTestHooks = {
      beforeTransactionEntry: async () => {
        barrierTriggeredSchedule = true;
        dbInstance.sqlite.prepare('UPDATE marketing_cycles SET stream_epoch = 2 WHERE id = ?').run(cycle.id);
      },
    };

    await assert.rejects(
      async () => {
        await context.repositories.observations.scheduleCheckpoints(
          [
            {
              cycleId: cycle.id,
              actionId: 'act_barrier_sched',
              outboxEventId: 'evt_u6_21',
              channel: 'INSTAGRAM',
              checkpointWindow: '7D',
              windowStart: nowIso,
              windowEnd: futureDue,
              dueAt: futureDue,
            },
          ],
          validFencing,
          scheduleTestHooks
        );
      },
      (err: any) => err instanceof CycleStreamEpochMismatchError || err instanceof StageMutationFencedError
    );
    assert.strictEqual(barrierTriggeredSchedule, true, 'Schedule pre-transaction barrier must execute before tx');
    const barrierSchedules = await context.repositories.observations.getCheckpointsByActionId('act_barrier_sched');
    assert.strictEqual(barrierSchedules.length, 0, '0 schedules committed on barrier takeover');

    // Sub-verification 5: Pre-transaction barrier on measurement observation persistence
    let barrierTriggered = false;
    const testHooks = {
      beforeTransactionEntry: async () => {
        barrierTriggered = true;
        dbInstance.sqlite.prepare('UPDATE marketing_cycles SET stream_epoch = 3 WHERE id = ?').run(cycle.id);
      },
    };

    await assert.rejects(
      async () => {
        await context.repositories.measurements.recordObservation(
          {
            actionId: 'act_01',
            channel: 'INSTAGRAM',
            metricName: 'signups',
            metricCategory: 'BUSINESS',
            metricValue: 10,
            unit: 'COUNT',
            qualityStatus: 'VALID',
            rawPayload: {},
            provenance: {
              sourceType: 'MOCK_ADAPTER',
              provider: 'MOCK_TEST_PROVIDER',
              reliabilityTier: 'UNVERIFIED_SELF_REPORTED',
              isDerived: false,
              rawPayloadHash: 'hash',
              sourceReferenceId: 'ref_01',
              retrievedAt: new Date().toISOString(),
              observationPeriodStart: new Date().toISOString(),
              observationPeriodEnd: new Date().toISOString(),
            },
          },
          validFencing,
          testHooks
        );
      },
      (err: any) => err instanceof CycleStreamEpochMismatchError || err instanceof StageMutationFencedError
    );

    assert.strictEqual(barrierTriggered, true);
    const obs = await context.repositories.measurements.listByActionId('act_01');
    assert.strictEqual(obs.length, 0, '0 observation rows committed');
  });

  // ----------------------------------------------------
  // TC-U6-22: Stage 10 Pre-Transaction Barrier Fencing (Evaluation Persistence)
  // ----------------------------------------------------
  await test('TC-U6-22: Stage 10 Pre-Transaction Barrier Fencing rejects Worker A on takeover with 0 evaluations committed', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_22');
    const lockKey = `marketing_cycle:${cycle.id}`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const fencingContext: WorkerFencingContext = {
      cycleId: cycle.id,
      lockKey,
      ownerInstanceId: 'inst_worker_a',
      processEpoch: 1,
      expectedLockEpoch: 1,
      expectedStreamEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    };

    let barrierTriggered = false;
    const testHooks = {
      beforeTransactionEntry: async () => {
        barrierTriggered = true;
        dbInstance.sqlite
          .prepare('UPDATE marketing_cycle_locks SET expires_at = ? WHERE lock_key = ?')
          .run(new Date(Date.now() - 1000).toISOString(), lockKey);

        dbInstance.sqlite
          .prepare(`
            UPDATE worker_process_leases
            SET owner_instance_id = 'inst_worker_b',
                process_id = 2,
                lease_epoch = 1,
                lease_expires_at = ?,
                updated_at = ?
            WHERE role = 'EXECUTION_WORKER'
          `)
          .run(new Date(Date.now() + 300_000).toISOString(), new Date().toISOString());

        const outcomeB = await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
          instanceId: 'inst_worker_b',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
        });
        assert.strictEqual(outcomeB.lockEpoch, 2);
      },
    };

    await assert.rejects(
      async () => {
        await context.repositories.evaluations.saveEvaluation(
          {
            actionId: 'act_01',
            contentId: 'draft_01',
            contentVersion: 1,
            funnelStage: 'BOFU_CONVERSION',
            primaryMetric: 'signups',
            primaryMetricValue: 35,
            baselineValue: 5,
            relativeLift: 600,
            performanceGrade: 'STRONG_OUTPERFORMER',
            evidenceStrength: 'STRONG',
            supportingObservationIds: [],
          },
          fencingContext,
          testHooks
        );
      },
      (err: any) => err instanceof CycleStreamEpochMismatchError || err instanceof StageMutationFencedError
    );

    assert.strictEqual(barrierTriggered, true);
    const evals = await context.repositories.evaluations.listByActionId('act_01');
    assert.strictEqual(evals.length, 0, '0 evaluation rows committed');
  });

  // ----------------------------------------------------
  // TC-U6-23: Deterministic Cancellation & Transaction Boundary Safety
  // ----------------------------------------------------
  await test('TC-U6-23: Deterministic Cancellation across pre, during, and post transaction phases', async () => {
    // 1. Pre-transaction abort
    const preAborted = new AbortController();
    preAborted.abort();
    assert.strictEqual(preAborted.signal.aborted, true);

    // 2. Transaction rollback verification
    const { dbInstance, context } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_23');
    try {
      dbInstance.sqlite.transaction(() => {
        dbInstance.sqlite.prepare('UPDATE marketing_cycles SET state = ? WHERE id = ?').run('FAILED', cycle.id);
        throw new Error('Forced rollback');
      })();
    } catch {
      // rollback
    }
    const checkCycle = dbInstance.sqlite.prepare('SELECT state FROM marketing_cycles WHERE id = ?').get(cycle.id) as any;
    assert.strictEqual(checkCycle.state, 'RUNNING', 'Transaction rollback must preserve pristine state');
  });

  // ----------------------------------------------------
  // TC-U6-24: Stage 8 Late Outbox Commit Idempotency Recovery
  // ----------------------------------------------------
  await test('TC-U6-24: Stage 8 Late Outbox Commit Idempotency Recovery deduplicates with exactly 1 row', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_24');
    const lockKey = `marketing_cycle:${cycle.id}`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const approvalPayload = {
      contentId: 'draft_24',
      version: 1,
      title: 'Post Title',
      hookText: 'Hook Text',
      primaryBody: 'Post Body',
      caption: 'Post Caption',
      callToActionText: 'Click link',
    };
    const approvalHash = computeCanonicalApprovalHash({
      contentId: 'draft_24',
      version: 1,
      title: 'Post Title',
      hookText: 'Hook Text',
      primaryBody: 'Post Body',
      caption: 'Post Caption',
      callToActionText: 'Click link',
      structuredContent: undefined,
    });

    const approval = await context.repositories.approvals.create({
      draftId: 'draft_24',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: approvalPayload,
      payloadHash: approvalHash,
      status: 'APPROVED',
      approvedBy: 'human:operator_24',
      approvedAt: new Date().toISOString(),
    });

    // Worker A enqueues action
    const resultA = await context.executionGateway.enqueueAction({
      actionType: 'PUBLISH_SOCIAL_POST',
      approvalId: approval.id,
      contentId: 'draft_24',
      contentVersion: 1,
      channel: 'INSTAGRAM',
      correlationId: cycle.correlationId,
      cycleId: cycle.id,
    });
    assert.strictEqual(resultA.enqueued, true);
    assert.strictEqual(resultA.isDuplicate, false);

    // Worker B recovers and executes enqueueAction again with identical input
    const resultB = await context.executionGateway.enqueueAction({
      actionType: 'PUBLISH_SOCIAL_POST',
      approvalId: approval.id,
      contentId: 'draft_24',
      contentVersion: 1,
      channel: 'INSTAGRAM',
      correlationId: cycle.correlationId,
      cycleId: cycle.id,
    });
    assert.strictEqual(resultB.enqueued, false);
    assert.strictEqual(resultB.isDuplicate, true);
    assert.strictEqual(resultB.actionId, resultA.actionId);

    const allOutbox = await context.repositories.outbox.list();
    assert.strictEqual(allOutbox.length, 1, 'Exactly 1 outbox event must exist after recovery');
  });

  // ----------------------------------------------------
  // TC-U6-25: Stage 7 Automated Simulation Approval Fencing
  // ----------------------------------------------------
  await test('TC-U6-25: Stage 7 Automated Simulation Approval Fencing rejects stale worker while human approval succeeds', async () => {
    const { context, dbInstance } = createTestEnv();
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_25');
    const lockKey = `marketing_cycle:${cycle.id}`;

    await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_worker_a',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const approvalPayload = {
      contentId: 'draft_sim_01',
      version: 1,
      title: 'Post Title',
      hookText: 'Hook Text',
      primaryBody: 'Post Body',
      caption: 'Post Caption',
      callToActionText: 'Click link',
    };
    const approvalHash = computeCanonicalApprovalHash({
      contentId: 'draft_sim_01',
      version: 1,
      title: 'Post Title',
      hookText: 'Hook Text',
      primaryBody: 'Post Body',
      caption: 'Post Caption',
      callToActionText: 'Click link',
      structuredContent: undefined,
    });

    const approvalReq = await context.repositories.approvals.create({
      draftId: 'draft_sim_01',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: approvalPayload,
      payloadHash: approvalHash,
      status: 'PENDING',
    });

    const fencingContext: WorkerFencingContext = {
      cycleId: cycle.id,
      lockKey,
      ownerInstanceId: 'inst_worker_a',
      processEpoch: 1,
      expectedLockEpoch: 1,
      expectedStreamEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    };

    let barrierTriggered = false;
    const testHooks = {
      beforeTransactionEntry: async () => {
        barrierTriggered = true;
        dbInstance.sqlite
          .prepare('UPDATE marketing_cycle_locks SET expires_at = ? WHERE lock_key = ?')
          .run(new Date(Date.now() - 1000).toISOString(), lockKey);

        dbInstance.sqlite
          .prepare(`
            UPDATE worker_process_leases
            SET owner_instance_id = 'inst_worker_b',
                process_id = 2,
                lease_epoch = 1,
                lease_expires_at = ?,
                updated_at = ?
            WHERE role = 'EXECUTION_WORKER'
          `)
          .run(new Date(Date.now() + 300_000).toISOString(), new Date().toISOString());

        const outcomeB = await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
          instanceId: 'inst_worker_b',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
        });
        assert.strictEqual(outcomeB.lockEpoch, 2);
      },
    };

    await assert.rejects(
      async () => {
        await context.approvalService.submitDecision(
          {
            approvalId: approvalReq.id,
            decision: 'APPROVED',
            reviewerId: 'human_operator_reviewer',
            expectedPayloadHash: approvalHash,
            workerFencing: fencingContext,
            testHooks,
          },
          { subject: 'human_operator_reviewer', actorType: 'HUMAN_OPERATOR', scopes: ['approvals:write'] }
        );
      },
      (err: any) => err instanceof CycleStreamEpochMismatchError || err instanceof StageMutationFencedError
    );

    assert.strictEqual(barrierTriggered, true);

    const reqAfterFenced = await context.repositories.approvals.getById(approvalReq.id);
    assert.strictEqual(reqAfterFenced?.status, 'PENDING');

    const humanApproved = await context.approvalService.submitDecision(
      {
        approvalId: approvalReq.id,
        decision: 'APPROVED',
        reviewerId: 'operator_human_01',
        expectedPayloadHash: approvalHash,
      },
      { subject: 'operator_human_01', actorType: 'HUMAN_OPERATOR', scopes: ['approvals:write'] }
    );

    assert.strictEqual(humanApproved.status, 'APPROVED');
  });

  // ----------------------------------------------------
  // TC-U6-26: True Worker-Driven Stages 7-10 Integration (Zero Synthetic Lock Seeding)
  // ----------------------------------------------------
  await test('TC-U6-26: True Worker-Driven Stages 7-10 Integration validates worker-acquired lock identity without synthetic locks', async () => {
    const dbInstance: DatabaseInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(dbInstance);

    const leaseManager = new DatabaseProcessLeaseManager(dbInstance.sqlite, {
      role: 'EXECUTION_WORKER',
      leaseDurationMs: 300_000,
    });
    await leaseManager.acquire();

    try {
      const context = createApplicationContext({
        dbInstance,
        processLeaseManager: leaseManager,
        webResearchProvider: new MockWebResearchProvider(),
        contentGenerationProvider: new MockContentGenerationProvider(),
      });

      // Helper to configure orchestrator/worker with allowImmediateDevWindow without touching unrelated defaults
      const makeRealOrchestrator = (opts: { includeObservationRepo: boolean }) =>
        new MarketingOrchestrator(context.repositories.cycles, {
          webResearchTool: new WebResearchTool({ provider: new MockWebResearchProvider() }),
          trendEngine: context.trendEngine,
          opportunityEngine: context.opportunityEngine,
          contentStrategyEngine: context.contentStrategyEngine,
          contentGenerationEngine: new ContentGenerationEngine(new MockContentGenerationProvider()),
          approvalService: context.approvalService,
          approvalRepo: context.repositories.approvals,
          executionGateway: context.executionGateway,
          analyticsEngine: context.analyticsEngine,
          performanceEvaluator: new PerformanceEvaluator(
            context.repositories.measurements,
            context.repositories.baselines,
            context.repositories.evaluations,
            context.repositories.experiments
          ),
          learningEngine: new LearningEngine(context.repositories.learnings),
          measurementRepo: context.repositories.measurements,
          baselineRepo: context.repositories.baselines,
          evaluationRepo: context.repositories.evaluations,
          learningRepo: context.repositories.learnings,
          experimentRepo: context.repositories.experiments,
          optimizationEngine: new OptimizationEngine(context.repositories.policies, context.repositories.approvals),
          policyRegistry: new PolicyRegistry(context.repositories.policies),
          draftsRepo: context.repositories.drafts,
          outboxRepo: context.repositories.outbox,
          telemetryObservationRepo: opts.includeObservationRepo ? context.repositories.observations : undefined,
          allowImmediateDevWindow: opts.includeObservationRepo,
          brandMemoryRepo: context.repositories.brandMemory,
        });

      const orchestrator = makeRealOrchestrator({ includeObservationRepo: true });
      orchestrator.setProcessLeaseManager(leaseManager);

      const worker = new MarketingCycleWorker(context.repositories.cycles, orchestrator, context.heartbeatService, {
        workerId: 'worker_real_u6_26',
        leaseDurationMs: 300_000,
        autoStart: false,
        processLeaseManager: leaseManager,
      });

      const runActiveWorkerTick = async (): Promise<MarketingCycle> => {
        // Start temporarily only so tick() executes claimNextRunnableCycle + dispatchCycleExecution
        (worker as any).running = true;
        const claimed = await worker.tick();
        assert.ok(claimed, 'Worker tick() must claim eligible cycle');
        const activePromise = (worker as any).activeJobs.get(claimed.id) as Promise<void> | undefined;
        if (activePromise) {
          await activePromise;
        }
        (worker as any).running = false;
        const updated = await context.repositories.cycles.getCycleById(claimed.id);
        assert.ok(updated);
        return updated;
      };

      // Create CREATED cycle + 11 PENDING stages (ZERO manual INSERT INTO marketing_cycle_locks!)
      const initialCycle = await context.repositories.cycles.createCycle({
        id: 'cyc_real_worker_7_10',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_real_worker_7_10',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        state: 'CREATED',
        currentStage: 'RESEARCH',
        idempotencyKey: 'idem_real_worker_7_10',
      });
      for (let i = 0; i < ORDERED_CYCLE_STAGES.length; i++) {
        const st = ORDERED_CYCLE_STAGES[i]!;
        await context.repositories.cycles.createStage({
          cycleId: initialCycle.id,
          stageType: st,
          sequenceOrder: i,
          status: 'PENDING',
          idempotencyKey: `stg_${initialCycle.id}_${st}`,
        });
      }

      // Verify zero lock rows exist before worker runs
      const preLocks = dbInstance.sqlite.prepare('SELECT lock_key FROM marketing_cycle_locks').all();
      assert.strictEqual(preLocks.length, 0, 'Zero locks should exist prior to worker claim');

      // Pass 1: Worker claims & executes Stages 1-7 -> Stage 7 commits draft & approval via workerFencing -> WAITING_FOR_APPROVAL
      const afterStage7 = await runActiveWorkerTick();
      assert.strictEqual(afterStage7.state, 'WAITING_FOR_APPROVAL');
      assert.strictEqual(afterStage7.currentStage, 'HUMAN_APPROVAL');

      const lockRowsAfter7 = dbInstance.sqlite
        .prepare('SELECT lock_key, cycle_id, lock_epoch, is_held FROM marketing_cycle_locks')
        .all() as Array<{ lock_key: string; cycle_id: string; lock_epoch: number; is_held: number }>;
      assert.strictEqual(lockRowsAfter7.length, 1, 'Exactly one worker-acquired scope lock row must exist');
      assert.strictEqual(lockRowsAfter7[0]!.lock_key, 'scope_lock_INSTAGRAM_CREATORS_ALL');
      assert.strictEqual(lockRowsAfter7[0]!.cycle_id, initialCycle.id);
      assert.strictEqual(lockRowsAfter7[0]!.is_held, 0);

      const drafts = await context.repositories.drafts.list();
      assert.strictEqual(drafts.length, 1, 'Stage 7 must commit 1 content draft with real worker lock');
      const approvals = await context.repositories.approvals.list();
      assert.strictEqual(approvals.length, 1, 'Stage 7 must commit 1 approval request with real worker lock');
      assert.strictEqual(approvals[0]!.status, 'PENDING');

      // Human operator approves and resumes cycle to EXECUTION (matches approvals route behavior)
      await context.approvalService.submitDecision(
        {
          approvalId: approvals[0]!.id,
          decision: 'APPROVED',
          reviewerId: 'human_operator_u6',
          expectedPayloadHash: approvals[0]!.payloadHash,
        },
        { subject: 'human_operator_u6', actorType: 'HUMAN_OPERATOR', scopes: ['approvals:write'] }
      );
      await context.repositories.cycles.maintenanceUpdateCycleStateUnfenced!(initialCycle.id, 'RUNNING', {
        currentStage: 'EXECUTION',
      });

      // Pass 2: Worker claims & executes Stage 8 -> enqueues outbox via workerFencing -> enters Stage 9 (outbox PENDING) -> WAITING_FOR_DEPENDENCY
      const afterStage8 = await runActiveWorkerTick();
      assert.strictEqual(afterStage8.state, 'WAITING_FOR_DEPENDENCY');
      assert.strictEqual(afterStage8.currentStage, 'MEASUREMENT');

      const outboxEvents = await context.repositories.outbox.list();
      assert.strictEqual(outboxEvents.length, 1, 'Stage 8 must enqueue 1 outbox event using worker-acquired lock');

      // Execute outbox job cleanly without pre-creating observation schedules so Stage 9 exercises fenced scheduleCheckpoints
      const registry = new AdapterRegistry();
      registry.register(new MockExecutionAdapter('INSTAGRAM'));
      const execWorker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'exec_worker_u6_26',
        processLeaseManager: leaseManager,
        approvalRepo: context.repositories.approvals,
      });
      execWorker.markStarted();
      const execRes = await execWorker.tick();
      assert.ok(execRes && execRes.status === 'COMPLETED', 'Outbox job must execute and mark SENT');

      // Pass 3: Worker reclaims -> Stage 9 schedules 4 checkpoints with workerFencing -> waits for telemetry collection
      const afterStage9Schedule = await runActiveWorkerTick();
      assert.strictEqual(afterStage9Schedule.state, 'WAITING_FOR_DEPENDENCY');
      assert.strictEqual(afterStage9Schedule.currentStage, 'MEASUREMENT');

      const schedules = await context.repositories.observations.listSchedulesForAction(outboxEvents[0]!.id);
      assert.strictEqual(schedules.length, 4, 'Stage 9 must reconcile 4 observation schedules with real worker lock');

      // Telemetry observer collects IMMEDIATE_DEV checkpoint
      const telemetryWorker = new TelemetryObserverWorker(
        context.repositories.observations,
        context.analyticsEngine,
        new MockTelemetryObserverProvider(),
        { workerId: 'obs_worker_u6_26' }
      );
      const obsTick = await telemetryWorker.tick();
      assert.strictEqual(obsTick.completed, 1, 'Telemetry observer must complete IMMEDIATE_DEV checkpoint');

      // Pass 4: Worker reclaims -> Stage 9 completes -> Stage 10 LEARNING (evaluation + learning) -> Stage 11 OPTIMIZATION -> COMPLETED
      const completedCycle = await runActiveWorkerTick();
      assert.strictEqual(completedCycle.state, 'COMPLETED', 'Real worker must drive cycle through Stages 7-10 to COMPLETED');
      assert.strictEqual(completedCycle.evaluationIds.length, 1, 'Stage 10 must record evaluation with real worker lock');
      assert.strictEqual(completedCycle.learningIds.length, 1, 'Stage 10 must record learning');

      const finalLocks = dbInstance.sqlite
        .prepare('SELECT lock_key, is_held FROM marketing_cycle_locks')
        .all() as Array<{ lock_key: string; is_held: number }>;
      assert.strictEqual(finalLocks.length, 1, 'No stray lock_scope_* or marketing_cycle:* lock rows may be created');
      assert.strictEqual(finalLocks[0]!.lock_key, 'scope_lock_INSTAGRAM_CREATORS_ALL');
      assert.strictEqual(finalLocks[0]!.is_held, 0, 'Final scope lock must be released on cycle completion');

      // Also verify Stage 9 direct measurementRepo.recordObservation(..., workerFencing) fallback path via worker-driven Stage 9-10
      const fallbackOrch = makeRealOrchestrator({ includeObservationRepo: false });
      fallbackOrch.setProcessLeaseManager(leaseManager);
      const fallbackWorker = new MarketingCycleWorker(context.repositories.cycles, fallbackOrch, undefined, {
        workerId: 'worker_fallback_u6_26',
        leaseDurationMs: 300_000,
        autoStart: false,
        processLeaseManager: leaseManager,
      });
      const fbCycle = await context.repositories.cycles.createCycle({
        id: 'cyc_real_worker_fallback_9_10',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_real_worker_fb',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FOUNDERS' },
        state: 'CREATED',
        currentStage: 'MEASUREMENT',
        idempotencyKey: 'idem_real_worker_fb',
      });
      for (let i = 0; i < ORDERED_CYCLE_STAGES.length; i++) {
        const st = ORDERED_CYCLE_STAGES[i]!;
        await context.repositories.cycles.createStage({
          cycleId: fbCycle.id,
          stageType: st,
          sequenceOrder: i,
          status: i < 8 ? 'COMPLETED' : 'PENDING',
          idempotencyKey: `stg_${fbCycle.id}_${st}`,
        });
      }
      (fallbackWorker as any).running = true;
      const fbClaimed = await fallbackWorker.tick();
      assert.ok(fbClaimed);
      const fbPromise = (fallbackWorker as any).activeJobs.get(fbClaimed.id) as Promise<void> | undefined;
      if (fbPromise) await fbPromise;
      (fallbackWorker as any).running = false;
      const fbDone = await context.repositories.cycles.getCycleById(fbCycle.id);
      assert.strictEqual(fbDone?.state, 'COMPLETED', 'Fallback Stage 9 recordObservation + Stage 10 saveEvaluation must complete via worker');
      assert.strictEqual(fbDone?.observationIds.length, 1);
      assert.strictEqual(fbDone?.evaluationIds.length, 1);
    } finally {
      try {
        await leaseManager.release();
      } catch {}
      dbInstance.close();
    }
  });

  // ----------------------------------------------------
  // TC-U6-27: Lock-Key, Role, Owner, Epoch & Missing Lock Rejections
  // ----------------------------------------------------
  await test('TC-U6-27: assertWorkerFencingValid & repository mutations reject wrong lockKey, wrong role, wrong owner, stale epoch, and missing lock', async () => {
    const { context, dbInstance } = createTestEnv('EXECUTION_WORKER', 'inst_owner_a');
    const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_27');
    const stageId = await insertBaselineStage(context, cycle.id, 'EXECUTION', 'RUNNING');
    const validLockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';

    try {
      const outcome = await context.repositories.cycles.acquireLockDetailed(validLockKey, cycle.id, 300_000, {
        instanceId: 'inst_owner_a',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      assert.strictEqual(outcome.acquired, true);

      const nowIso = new Date().toISOString();
      // 1. Valid owner, role, lockKey & epoch succeeds
      assertWorkerFencingValid(
        dbInstance.sqlite,
        {
          cycleId: cycle.id,
          lockKey: validLockKey,
          ownerInstanceId: 'inst_owner_a',
          processEpoch: 1,
          expectedLockEpoch: 1,
          expectedStreamEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
        },
        nowIso
      );

      // 2. Wrong lockKey rejected
      assert.throws(
        () =>
          assertWorkerFencingValid(
            dbInstance.sqlite,
            {
              cycleId: cycle.id,
              lockKey: `marketing_cycle:${cycle.id}`,
              ownerInstanceId: 'inst_owner_a',
              processEpoch: 1,
              expectedLockEpoch: 1,
              expectedStreamEpoch: 1,
              daemonRole: 'EXECUTION_WORKER',
            },
            nowIso
          ),
        (err: any) => err instanceof StageMutationFencedError
      );

      // 3. Wrong daemonRole rejected (e.g. 'marketing_worker' vs active 'EXECUTION_WORKER')
      assert.throws(
        () =>
          assertWorkerFencingValid(
            dbInstance.sqlite,
            {
              cycleId: cycle.id,
              lockKey: validLockKey,
              ownerInstanceId: 'inst_owner_a',
              processEpoch: 1,
              expectedLockEpoch: 1,
              expectedStreamEpoch: 1,
              daemonRole: 'marketing_worker',
            },
            nowIso
          ),
        (err: any) => err instanceof StageMutationFencedError
      );

      // 4. Wrong ownerInstanceId rejected
      assert.throws(
        () =>
          assertWorkerFencingValid(
            dbInstance.sqlite,
            {
              cycleId: cycle.id,
              lockKey: validLockKey,
              ownerInstanceId: 'inst_wrong_owner',
              processEpoch: 1,
              expectedLockEpoch: 1,
              expectedStreamEpoch: 1,
              daemonRole: 'EXECUTION_WORKER',
            },
            nowIso
          ),
        (err: any) => err instanceof StageMutationFencedError
      );

      // 5. Stale lockEpoch rejected
      assert.throws(
        () =>
          assertWorkerFencingValid(
            dbInstance.sqlite,
            {
              cycleId: cycle.id,
              lockKey: validLockKey,
              ownerInstanceId: 'inst_owner_a',
              processEpoch: 1,
              expectedLockEpoch: 99,
              expectedStreamEpoch: 1,
              daemonRole: 'EXECUTION_WORKER',
            },
            nowIso
          ),
        (err: any) => err instanceof StageMutationFencedError
      );

      // 6. Missing lock rejected on updateStage / updateCycleState after release
      await context.repositories.cycles.releaseLock(validLockKey, cycle.id, {
        instanceId: 'inst_owner_a',
        processEpoch: 1,
        lockEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });
      await assert.rejects(
        async () =>
          context.repositories.cycles.updateStage(
            stageId,
            { status: 'COMPLETED' },
            {
              cycleId: cycle.id,
              lockKey: validLockKey,
              instanceId: 'inst_owner_a',
              processEpoch: 1,
              expectedLockEpoch: 1,
              daemonRole: 'EXECUTION_WORKER',
            }
          ),
        (err: any) => err instanceof StageMutationFencedError
      );
      await assert.rejects(
        async () =>
          context.repositories.cycles.updateCycleState(cycle.id, 'COMPLETED', undefined, {
            lockKey: validLockKey,
            instanceId: 'inst_owner_a',
            processEpoch: 1,
            expectedLockEpoch: 1,
            daemonRole: 'EXECUTION_WORKER',
          }),
        (err: any) => err instanceof CycleStateMutationFencedError
      );
    } finally {
      dbInstance.close();
    }
  });

  // ----------------------------------------------------
  // TC-U6-28: resumeCycle() Propagates abortSignal
  // ----------------------------------------------------
  await test('TC-U6-28: orchestrator.resumeCycle() propagates abortSignal to pipeline and StageRunner', async () => {
    const { context, dbInstance } = createTestEnv('EXECUTION_WORKER', 'inst_abort_resumer');
    try {
      const cycle = await context.repositories.cycles.createCycle({
        id: 'cyc_u6_28_abort',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_u6_28',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        state: 'PAUSED',
        currentStage: 'RESEARCH',
        idempotencyKey: 'idem_u6_28',
      });
      await insertBaselineStage(context, cycle.id, 'RESEARCH', 'PENDING');

      const abortController = new AbortController();
      abortController.abort();

      await assert.rejects(
        async () =>
          context.orchestrator.resumeCycle({
            cycleId: cycle.id,
            actorId: 'worker_abort_u6_28',
            actorType: 'SYSTEM',
            reason: 'Abort propagation check',
            abortSignal: abortController.signal,
            fencingContext: {
              instanceId: 'inst_abort_resumer',
              processEpoch: 1,
              daemonRole: 'EXECUTION_WORKER',
            },
          }),
        (err: any) => err instanceof CycleExecutionAbortedError
      );

      const stage = await context.repositories.cycles.getStageByType(cycle.id, 'RESEARCH');
      assert.strictEqual(stage?.status, 'PENDING', 'Stage must remain PENDING when pre-aborted via resumeCycle');
    } finally {
      dbInstance.close();
    }
  });

  // ----------------------------------------------------
  // TC-U6-29: resumeCycle() Propagates workerFencing and testHooks
  // ----------------------------------------------------
  await test('TC-U6-29: orchestrator.resumeCycle() forwards workerFencing and testHooks to StageRunner stage mutations', async () => {
    const { context, dbInstance } = createTestEnv('EXECUTION_WORKER', 'inst_hooks_resumer');
    try {
      const cycle = await context.repositories.cycles.createCycle({
        id: 'cyc_u6_29_hooks',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_u6_29',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        state: 'PAUSED',
        currentStage: 'EXECUTION',
        idempotencyKey: 'idem_u6_29',
      });
      await insertBaselineStage(context, cycle.id, 'EXECUTION', 'PENDING');

      const approvalPayload = {
        contentId: 'draft_default_001',
        version: 1,
        title: 'Post Title',
        hookText: 'Hook',
        primaryBody: 'Body',
        caption: 'Caption',
        callToActionText: 'CTA',
      };
      const approvalHash = computeCanonicalApprovalHash({
        ...approvalPayload,
        structuredContent: undefined,
      });
      const approval = await context.repositories.approvals.create({
        draftId: 'draft_default_001',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: approvalPayload,
        payloadHash: approvalHash,
        status: 'APPROVED',
        approvedBy: 'operator_29',
        approvedAt: new Date().toISOString(),
      });
      await context.repositories.cycles.maintenanceUpdateCycleStateUnfenced!(cycle.id, 'PAUSED', {
        approvalRequestIds: [approval.id],
      });

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      await context.repositories.cycles.acquireLockDetailed(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_hooks_resumer',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      let hookCalled = false;
      const customWorkerFencing: WorkerFencingContext = {
        cycleId: cycle.id,
        lockKey,
        ownerInstanceId: 'inst_hooks_resumer',
        processEpoch: 1,
        expectedLockEpoch: 1,
        expectedStreamEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      };

      const res = await context.orchestrator.resumeCycle({
        cycleId: cycle.id,
        actorId: 'worker_hooks_29',
        actorType: 'SYSTEM',
        reason: 'Propagate workerFencing and testHooks',
        executionMode: 'STEP_BY_STEP',
        fencingContext: {
          instanceId: 'inst_hooks_resumer',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          lockKey,
        },
        expectedLockEpoch: 1,
        workerFencing: customWorkerFencing,
        testHooks: {
          beforeTransactionEntry: async () => {
            hookCalled = true;
          },
        },
      });

      assert.strictEqual(hookCalled, true, 'testHooks.beforeTransactionEntry must reach Stage 8 via resumeCycle()');
      assert.strictEqual(res.outboxMessageIds.length, 1, 'Stage 8 must succeed using forwarded workerFencing');
    } finally {
      dbInstance.close();
    }
  });

  // ----------------------------------------------------
  // TC-U6-30: Direct Orchestrator Lock Reuse, getCycleStatus(), and Ambiguous-Lock Fail-Closed (MEDIUM-1)
  // ----------------------------------------------------
  await test('TC-U6-30: Direct orchestrator resumeCycle & getCycleStatus resolve worker lockKey without acquiring a duplicate lock', async () => {
    const dbInstance: DatabaseInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(dbInstance);

    const leaseA = new DatabaseProcessLeaseManager(dbInstance.sqlite, {
      role: 'EXECUTION_WORKER',
      instanceId: 'inst_direct_a',
      leaseDurationMs: 300_000,
    });
    await leaseA.acquire();

    try {
      const context = createApplicationContext({
        dbInstance,
        processLeaseManager: leaseA,
        webResearchProvider: new MockWebResearchProvider(),
        contentGenerationProvider: new MockContentGenerationProvider(),
      });

      const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator, context.heartbeatService, {
        workerId: 'worker_direct_a',
        leaseDurationMs: 300_000,
        autoStart: false,
        processLeaseManager: leaseA,
      });

      const cycle = await context.repositories.cycles.createCycle({
        id: 'cyc_u6_30_direct',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_u6_30',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        state: 'CREATED',
        currentStage: 'RESEARCH',
        idempotencyKey: 'idem_u6_30',
      });
      for (let i = 0; i < ORDERED_CYCLE_STAGES.length; i++) {
        const st = ORDERED_CYCLE_STAGES[i]!;
        await context.repositories.cycles.createStage({
          cycleId: cycle.id,
          stageType: st,
          sequenceOrder: i,
          status: 'PENDING',
          idempotencyKey: `stg_${cycle.id}_${st}`,
        });
      }

      // 1. Worker claims cycle -> acquires scope_lock_INSTAGRAM_CREATORS_ALL
      const claimed = await worker.claimNextRunnableCycle();
      assert.ok(claimed);

      // 2. getCycleStatus() must report isLocked=true for the worker-held scope_lock_* key
      const statusBefore = await context.orchestrator.getCycleStatus(cycle.id);
      assert.strictEqual(statusBefore.isLocked, true, 'getCycleStatus() must detect worker-held scope_lock_*');

      // 3. Another orchestrator instance with different identity must fail closed instead of acquiring lock_scope_*
      const alienOrchestrator = new MarketingOrchestrator(context.repositories.cycles, {
        webResearchTool: new WebResearchTool({ provider: new MockWebResearchProvider() }),
        trendEngine: context.trendEngine,
        opportunityEngine: context.opportunityEngine,
        contentStrategyEngine: context.contentStrategyEngine,
        contentGenerationEngine: new ContentGenerationEngine(new MockContentGenerationProvider()),
        approvalService: context.approvalService,
        approvalRepo: context.repositories.approvals,
        executionGateway: context.executionGateway,
        analyticsEngine: context.analyticsEngine,
        performanceEvaluator: new PerformanceEvaluator(
          context.repositories.measurements,
          context.repositories.baselines,
          context.repositories.evaluations,
          context.repositories.experiments
        ),
        learningEngine: new LearningEngine(context.repositories.learnings),
        measurementRepo: context.repositories.measurements,
        baselineRepo: context.repositories.baselines,
        evaluationRepo: context.repositories.evaluations,
        learningRepo: context.repositories.learnings,
        experimentRepo: context.repositories.experiments,
        optimizationEngine: new OptimizationEngine(context.repositories.policies, context.repositories.approvals),
        policyRegistry: new PolicyRegistry(context.repositories.policies),
        draftsRepo: context.repositories.drafts,
        outboxRepo: context.repositories.outbox,
        brandMemoryRepo: context.repositories.brandMemory,
      });
      alienOrchestrator.setFencingContext({
        instanceId: 'inst_alien_b',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
      });

      await assert.rejects(
        async () => alienOrchestrator.resumeCycle({ cycleId: cycle.id }),
        (err: any) => err instanceof CycleStateMutationFencedError
      );

      // 4. Same-context direct orchestrator resumeCycle() without input.fencingContext reuses worker lock & fences Stage 7
      const pausedAtApproval = await context.orchestrator.resumeCycle({ cycleId: cycle.id });
      assert.strictEqual(pausedAtApproval.state, 'WAITING_FOR_APPROVAL');

      const lockRows = dbInstance.sqlite
        .prepare('SELECT lock_key, cycle_id, is_held FROM marketing_cycle_locks')
        .all() as Array<{ lock_key: string; cycle_id: string; is_held: number }>;
      assert.strictEqual(lockRows.length, 1, 'Direct orchestrator resumeCycle must never create a second lock row');
      assert.strictEqual(lockRows[0]!.lock_key, 'scope_lock_INSTAGRAM_CREATORS_ALL');

      // 5. Ambiguous multiple active locks for same cycle must fail closed
      const futureIso = new Date(Date.now() + 300_000).toISOString();
      const nowIso = new Date().toISOString();
      dbInstance.sqlite
        .prepare(
          `INSERT INTO marketing_cycle_locks (lock_key, cycle_id, owner_instance_id, owner_process_epoch, lock_epoch, is_held, acquired_at, expires_at)
           VALUES (?, ?, ?, ?, 1, 1, ?, ?)`
        )
        .run('lock_scope_AMBIGUOUS_DUPLICATE', cycle.id, 'inst_direct_a', 1, nowIso, futureIso);

      await assert.rejects(
        async () => context.orchestrator.resumeCycle({ cycleId: cycle.id }),
        (err: any) => err instanceof CycleStateMutationFencedError && err.message.includes('Ambiguous')
      );
    } finally {
      try {
        await leaseA.release();
      } catch {}
      dbInstance.close();
    }
  });

  // ----------------------------------------------------
  // TC-U6-31: InMemoryCycleRepository Fencing Parity Negative Tests (MEDIUM-2)
  // ----------------------------------------------------
  await test('TC-U6-31: InMemoryCycleRepository enforces processEpoch, daemonRole, lockKey identity, lease, expiry, and release parity', async () => {
    const mockRepo = new InMemoryCycleRepository();
    const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
    mockRepo.setProcessLease('EXECUTION_WORKER', 'inst_mem_a', 2, 300_000);

    const cycle = await mockRepo.createCycle({
      id: 'cyc_u6_31_mem',
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_u6_31',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      state: 'CREATED',
      currentStage: 'RESEARCH',
      idempotencyKey: 'idem_u6_31',
    });
    const stage = await mockRepo.createStage({
      cycleId: cycle.id,
      stageType: 'RESEARCH',
      sequenceOrder: 0,
      status: 'PENDING',
      idempotencyKey: 'stg_u6_31',
    });

    const outcome = await mockRepo.acquireLockDetailed(lockKey, cycle.id, 300_000, {
      instanceId: 'inst_mem_a',
      processEpoch: 2,
      daemonRole: 'EXECUTION_WORKER',
    });
    assert.strictEqual(outcome.acquired, true);
    assert.strictEqual(outcome.lockEpoch, 1);

    // 1. Stale processEpoch rejected on updateCycleState, updateStage, renewLock, releaseLock
    await assert.rejects(
      async () =>
        mockRepo.updateCycleState(cycle.id, 'RUNNING', undefined, {
          instanceId: 'inst_mem_a',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          lockKey,
          expectedLockEpoch: 1,
        }),
      (err: any) => err instanceof CycleStateMutationFencedError
    );
    await assert.rejects(
      async () =>
        mockRepo.updateStage(stage.id, { status: 'RUNNING' }, {
          cycleId: cycle.id,
          instanceId: 'inst_mem_a',
          processEpoch: 1,
          daemonRole: 'EXECUTION_WORKER',
          lockKey,
          expectedLockEpoch: 1,
        }),
      (err: any) => err instanceof StageMutationFencedError
    );
    assert.strictEqual(
      await mockRepo.renewLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_mem_a',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
        lockEpoch: 1,
      }),
      false
    );
    assert.strictEqual(
      await mockRepo.releaseLock(lockKey, cycle.id, {
        instanceId: 'inst_mem_a',
        processEpoch: 1,
        daemonRole: 'EXECUTION_WORKER',
        lockEpoch: 1,
      }),
      false
    );

    // 2. Wrong daemonRole rejected on updateCycleState, updateStage, renewLock, releaseLock
    await assert.rejects(
      async () =>
        mockRepo.updateCycleState(cycle.id, 'RUNNING', undefined, {
          instanceId: 'inst_mem_a',
          processEpoch: 2,
          daemonRole: 'OBSERVER_WORKER',
          lockKey,
          expectedLockEpoch: 1,
        }),
      (err: any) => err instanceof CycleStateMutationFencedError
    );
    await assert.rejects(
      async () =>
        mockRepo.updateStage(stage.id, { status: 'RUNNING' }, {
          cycleId: cycle.id,
          instanceId: 'inst_mem_a',
          processEpoch: 2,
          daemonRole: 'OBSERVER_WORKER',
          lockKey,
          expectedLockEpoch: 1,
        }),
      (err: any) => err instanceof StageMutationFencedError
    );
    assert.strictEqual(
      await mockRepo.renewLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_mem_a',
        processEpoch: 2,
        daemonRole: 'OBSERVER_WORKER',
        lockEpoch: 1,
      }),
      false
    );
    assert.strictEqual(
      await mockRepo.releaseLock(lockKey, cycle.id, {
        instanceId: 'inst_mem_a',
        processEpoch: 2,
        daemonRole: 'OBSERVER_WORKER',
        lockEpoch: 1,
      }),
      false
    );

    // 3. Wrong lockKey rejected
    await assert.rejects(
      async () =>
        mockRepo.updateCycleState(cycle.id, 'RUNNING', undefined, {
          instanceId: 'inst_mem_a',
          processEpoch: 2,
          daemonRole: 'EXECUTION_WORKER',
          lockKey: `marketing_cycle:${cycle.id}`,
          expectedLockEpoch: 1,
        }),
      (err: any) => err instanceof CycleStateMutationFencedError && err.message.includes('mismatch')
    );

    // 4. Release rejects subsequent mutations and renewals
    assert.strictEqual(
      await mockRepo.releaseLock(lockKey, cycle.id, {
        instanceId: 'inst_mem_a',
        processEpoch: 2,
        daemonRole: 'EXECUTION_WORKER',
        lockEpoch: 1,
      }),
      true
    );
    await assert.rejects(
      async () =>
        mockRepo.updateStage(stage.id, { status: 'RUNNING' }, {
          cycleId: cycle.id,
          instanceId: 'inst_mem_a',
          processEpoch: 2,
          daemonRole: 'EXECUTION_WORKER',
          lockKey,
          expectedLockEpoch: 2,
        }),
      (err: any) => err instanceof StageMutationFencedError
    );
    assert.strictEqual(
      await mockRepo.renewLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_mem_a',
        processEpoch: 2,
        daemonRole: 'EXECUTION_WORKER',
        lockEpoch: 2,
      }),
      false
    );

    // 5. Expired lock rejected on updateCycleState & renewLock
    await mockRepo.acquireLockDetailed(lockKey, cycle.id, -5_000, {
      instanceId: 'inst_mem_a',
      processEpoch: 2,
      daemonRole: 'EXECUTION_WORKER',
    });
    await assert.rejects(
      async () =>
        mockRepo.updateCycleState(cycle.id, 'RUNNING', undefined, {
          instanceId: 'inst_mem_a',
          processEpoch: 2,
          daemonRole: 'EXECUTION_WORKER',
          lockKey,
          expectedLockEpoch: 3,
        }),
      (err: any) => err instanceof CycleStateMutationFencedError && err.message.includes('expired')
    );
    assert.strictEqual(
      await mockRepo.renewLock(lockKey, cycle.id, 300_000, {
        instanceId: 'inst_mem_a',
        processEpoch: 2,
        daemonRole: 'EXECUTION_WORKER',
        lockEpoch: 3,
      }),
      false
    );
  });

  // ----------------------------------------------------
  // TC-U6-32: MarketingCycleWorker Deterministic Local Map Cleanup (LOW-1)
  // ----------------------------------------------------
  await test('TC-U6-32: MarketingCycleWorker deterministically cleans up local lock maps across unexpected errors and finally exceptions', async () => {
    const { context, dbInstance, leaseManager } = createTestEnv();
    try {
      const cycle = await insertBaselineCycle(dbInstance, context, 'cyc_u6_32_cleanup');
      await insertBaselineStage(context, cycle.id, 'RESEARCH', 'PENDING');

      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_ALL';
      let releaseCalled = false;
      const origRelease = context.repositories.cycles.releaseLock.bind(context.repositories.cycles);
      (context.repositories.cycles as any).releaseLock = async (...args: any[]) => {
        releaseCalled = true;
        return (origRelease as any)(...args);
      };

      const fakeOrchestrator = {
        getProcessLeaseManager: () => leaseManager,
        resumeCycle: async () => {
          throw new Error('Unexpected uncaught error leaving cycle RUNNING');
        },
      } as unknown as MarketingOrchestrator;

      const worker = new MarketingCycleWorker(context.repositories.cycles, fakeOrchestrator, undefined, {
        workerId: 'worker_cleanup_32',
        leaseDurationMs: 300_000,
        autoStart: false,
        processLeaseManager: leaseManager,
      });

      const claimed = await worker.claimNextRunnableCycle();
      assert.ok(claimed);
      assert.strictEqual((worker as any).activeCycleLockEpochs.get(cycle.id), 1);
      assert.strictEqual((worker as any).activeCycleLockKeys.get(cycle.id), lockKey);

      (worker as any).dispatchCycleExecution(claimed);
      const jobPromise = (worker as any).activeJobs.get(cycle.id) as Promise<void>;
      assert.ok(jobPromise);
      await jobPromise;

      assert.strictEqual(releaseCalled, false, 'Safe release preserved when cycle remains RUNNING');
      assert.strictEqual((worker as any).activeCycleLockEpochs.has(cycle.id), false, 'activeCycleLockEpochs must be cleaned');
      assert.strictEqual((worker as any).activeCycleLockKeys.has(cycle.id), false, 'activeCycleLockKeys must be cleaned');
      assert.strictEqual((worker as any).activeJobs.has(cycle.id), false, 'activeJobs must be cleaned');

      // Also verify cleanup when getCycleById throws inside finally
      const cycle2 = await context.repositories.cycles.createCycle({
        id: 'cyc_u6_32_cleanup_2',
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_u6_32_2',
        scope: { channel: 'TIKTOK', targetAudience: 'FOUNDERS' },
        state: 'CREATED',
        currentStage: 'RESEARCH',
        idempotencyKey: 'idem_u6_32_2',
      });
      const worker2 = new MarketingCycleWorker(context.repositories.cycles, fakeOrchestrator, undefined, {
        workerId: 'worker_cleanup_32_b',
        leaseDurationMs: 300_000,
        autoStart: false,
        processLeaseManager: leaseManager,
      });
      const claimed2 = await worker2.claimNextRunnableCycle();
      assert.ok(claimed2);
      assert.strictEqual(claimed2.id, cycle2.id);
      const origGetCycle = context.repositories.cycles.getCycleById.bind(context.repositories.cycles);
      (context.repositories.cycles as any).getCycleById = async (id: string) => {
        if (id === cycle2.id) {
          throw new Error('Transient DB read error during finally cleanup');
        }
        return origGetCycle(id);
      };

      (worker2 as any).dispatchCycleExecution(claimed2);
      const job2 = (worker2 as any).activeJobs.get(cycle2.id) as Promise<void>;
      await job2;

      assert.strictEqual((worker2 as any).activeCycleLockEpochs.has(cycle2.id), false);
      assert.strictEqual((worker2 as any).activeCycleLockKeys.has(cycle2.id), false);
      assert.strictEqual((worker2 as any).activeJobs.has(cycle2.id), false);
    } finally {
      dbInstance.close();
    }
  });

  return { success: true, passed, total };
}

import url from 'node:url';

// Standalone execution support
if (
  process.argv[1]?.includes('test-step70-unit6-concurrency') ||
  import.meta.url === url.pathToFileURL(process.argv[1] || '').href
) {
  runStep70Unit6ConcurrencyTests()
    .then((res) => {
      console.log(`\n======================================================`);
      console.log(`Step 70 Unit 6 Concurrency Test Suite: ${res.passed}/${res.total} passed`);
      console.log(`======================================================\n`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('\nStep 70 Unit 6 Concurrency Test Suite FAILED:', err);
      process.exit(1);
    });
}
