import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  initializeSchema,
} from '@infloura/database';
import { createApplicationContext } from '../app-container.js';
import { IntervalScheduler } from '../scheduler/scheduler.js';
import { MarketingCycleWorker } from './marketing-worker.js';
import { WorkerHeartbeatService } from './heartbeat-service.js';
import { ExecutionWorker } from '../execution/worker.js';
import { AdapterRegistry } from '../execution/registry.js';
import { MockExecutionAdapter } from '../execution/mock-adapter.js';
import { computeCanonicalApprovalHash } from '../approval/hasher.js';
import { DatabaseProcessLeaseManager } from '../execution/process-lease.js';

/**
 * Deterministic Test Suite for Step 24: Autonomous Background Scheduler & Workers
 */
export async function runWorkerSchedulerTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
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

  const createTestEnv = () => {
    const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(dbInstance);
    const leaseManager = new DatabaseProcessLeaseManager(dbInstance.sqlite, {
      role: 'EXECUTION_WORKER',
      instanceId: 'inst_orchestrator',
      leaseDurationMs: 300_000,
    });
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 300_000).toISOString();
    dbInstance.sqlite.prepare(`
      INSERT INTO worker_process_leases (
        role, owner_instance_id, process_id, hostname,
        lease_epoch, lease_expires_at, created_at, updated_at
      ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)
    `).run(expiresIso, nowIso, nowIso);
    (leaseManager as any)._leaseEpoch = 1;
    (leaseManager as any)._acquired = true;

    const context = createApplicationContext({ dbInstance, processLeaseManager: leaseManager });
    return { dbInstance, context, leaseManager };
  };

  // 1. MarketingCycleWorker does not process outbox events (Strict Separation)
  await test('1. MarketingCycleWorker strictly does not process instaflow_outbox_events', async () => {
    const { context } = createTestEnv();

    const event = await context.repositories.outbox.enqueue({
      eventType: 'EXECUTE_MARKETING_ACTION',
      payload: { action: 'PUBLISH_POST' },
      status: 'PENDING',
    });

    const cycleWorker = new MarketingCycleWorker(
      context.repositories.cycles,
      context.orchestrator
    );

    assert.strictEqual((cycleWorker as any).enableOutboxProcessing, undefined);
    assert.strictEqual(typeof (cycleWorker as any).processOutbox, 'undefined');

    await cycleWorker.tick();

    const outboxAfter = await context.repositories.outbox.getById(event.id);
    assert.strictEqual(outboxAfter?.status, 'PENDING');
    assert.strictEqual(outboxAfter?.retryCount, 0);
  });

  // 2. Step 15 ExecutionWorker remains sole outbox dispatcher
  await test('2. Step 15 ExecutionWorker is the sole dispatcher of instaflow_outbox_events', async () => {
    const { context } = createTestEnv();

    const adapterRegistry = new AdapterRegistry();
    const mockAdapter = new MockExecutionAdapter('MOCK_SOCIAL');
    adapterRegistry.register(mockAdapter);

    const draftPayload = {
      contentId: 'draft_test_1',
      version: 1,
      title: 'Test Title',
      hookText: 'Test Hook',
      primaryBody: 'Test Body',
      caption: 'Test Caption',
      callToActionText: 'Click link',
      keywordTrigger: undefined,
      hashtags: ['#test'],
      structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
    };
    const payloadHash = computeCanonicalApprovalHash(draftPayload);
    await context.repositories.approvals.create({
      id: 'appr_test_1',
      draftId: 'draft_test_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: draftPayload,
      payloadHash,
      status: 'APPROVED',
      approvedBy: 'human_operator_test',
    });

    const outboxWorker = new ExecutionWorker(
      context.repositories.outbox,
      adapterRegistry,
      { approvalRepo: context.repositories.approvals }
    );

    const event = await context.repositories.outbox.enqueue({
      eventType: 'EXECUTE_MARKETING_ACTION',
      payload: {
        actionId: 'act_test_1',
        approvalId: 'appr_test_1',
        contentId: 'draft_test_1',
        contentVersion: 1,
        actionType: 'PUBLISH_SOCIAL_POST',
        channel: 'MOCK_SOCIAL',
        idempotencyKey: 'idem_outbox_test_1',
        correlationId: 'corr_outbox_test_1',
        content: {
          title: 'Test Title',
          hookText: 'Test Hook',
          primaryBody: 'Test Body',
          caption: 'Test Caption',
          callToActionText: 'Click link',
          hashtags: ['#test'],
          structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
        },
      },
      status: 'PENDING',
    });

    const claimed = await outboxWorker.claimEligibleJob();
    assert.ok(claimed);
    assert.strictEqual(claimed.id, event.id);

    const result = await outboxWorker.executeJob(claimed);
    assert.strictEqual(result.status, 'COMPLETED');

    const updated = await context.repositories.outbox.getById(event.id);
    assert.strictEqual(updated?.status, 'SENT');
  });

  // 3. Worker claims runnable CREATED cycle atomically
  await test('3. Worker successfully claims a CREATED cycle and transitions it to RUNNING', async () => {
    const { context } = createTestEnv();

    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_claim',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      idempotencyKey: 'idem_test_claim_1',
      state: 'CREATED',
    });

    const worker = new MarketingCycleWorker(
      context.repositories.cycles,
      context.orchestrator,
      undefined,
      { workerId: 'worker_unit_1' }
    );

    const claimed = await worker.claimNextRunnableCycle();
    assert.ok(claimed);
    assert.strictEqual(claimed.id, cycle.id);
    assert.strictEqual(claimed.state, 'RUNNING');

    const lock = await context.repositories.cycles.getLock('scope_lock_INSTAGRAM_CREATORS_ALL');
    assert.ok(lock);
    assert.strictEqual(lock.cycleId, cycle.id);
  });

  // 4. Concurrency mutual exclusion - Two workers cannot claim same cycle
  await test('4. Two workers racing for same cycle results in only one claim', async () => {
    const { context } = createTestEnv();

    await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_race',
      scope: { channel: 'TIKTOK', targetAudience: 'GEN_Z' },
      idempotencyKey: 'idem_test_race_1',
      state: 'CREATED',
    });

    const worker1 = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator, undefined, { workerId: 'worker_1' });
    const worker2 = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator, undefined, { workerId: 'worker_2' });

    const [claim1, claim2] = await Promise.all([
      worker1.claimNextRunnableCycle(),
      worker2.claimNextRunnableCycle(),
    ]);

    const claimedCount = (claim1 ? 1 : 0) + (claim2 ? 1 : 0);
    assert.strictEqual(claimedCount, 1);
  });

  // 5. Active unexpired lease is protected and cannot be claimed
  await test('5. Active unexpired lease owned by Worker 1 cannot be claimed by Worker 2', async () => {
    const { context } = createTestEnv();

    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_active',
      scope: { channel: 'INSTAGRAM', targetAudience: 'FOUNDERS' },
      idempotencyKey: 'idem_test_active_1',
      state: 'RUNNING',
    });

    await context.repositories.cycles.acquireLock('scope_lock_INSTAGRAM_FOUNDERS_ALL', cycle.id, 300_000);

    const worker2 = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator, undefined, { workerId: 'worker_2' });
    const claimResult = await worker2.claimNextRunnableCycle();

    assert.strictEqual(claimResult, null);
  });

  // 6. Expired lease recovery
  await test('6. Expired lease is safely reclaimed and resumed from checkpoint', async () => {
    const { context } = createTestEnv();

    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_expired',
      scope: { channel: 'INSTAGRAM', targetAudience: 'AGENCIES' },
      idempotencyKey: 'idem_test_expired_1',
      state: 'RUNNING',
      currentStage: 'CONTENT_STRATEGY',
    });

    await context.repositories.cycles.acquireLock('scope_lock_INSTAGRAM_AGENCIES_ALL', cycle.id, -10_000);

    const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator, undefined, { workerId: 'worker_recoverer' });
    const reclaimed = await worker.claimNextRunnableCycle();

    assert.ok(reclaimed);
    assert.strictEqual(reclaimed.id, cycle.id);
  });

  // 7. WAITING_FOR_APPROVAL is never claimed by workers
  await test('7. Cycle in WAITING_FOR_APPROVAL state is never claimed by workers', async () => {
    const { context } = createTestEnv();

    await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_approval_wait',
      scope: { channel: 'INSTAGRAM', targetAudience: 'ECOMMERCE' },
      idempotencyKey: 'idem_test_approval_wait_1',
      state: 'WAITING_FOR_APPROVAL',
      currentStage: 'HUMAN_APPROVAL',
    });

    const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator);
    const claimed = await worker.claimNextRunnableCycle();

    assert.strictEqual(claimed, null);
  });

  // 8. Dependency wait respects nextAttemptAt backoff
  await test('8. WAITING_FOR_DEPENDENCY cycle is not claimed before nextAttemptAt', async () => {
    const { context } = createTestEnv();

    const futureIso = new Date(Date.now() + 60_000).toISOString();
    await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_dep',
      scope: { channel: 'INSTAGRAM', targetAudience: 'B2B' },
      idempotencyKey: 'idem_test_dep_1',
      state: 'WAITING_FOR_DEPENDENCY',
      metadata: { nextAttemptAt: futureIso },
    });

    const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator);
    const claimed = await worker.claimNextRunnableCycle();

    assert.strictEqual(claimed, null);
  });

  // 9. Scheduler creates cycles on interval with deterministic idempotency keys
  await test('9. IntervalScheduler creates cycles idempotently on tick', async () => {
    const { context } = createTestEnv();

    const schedule = await context.repositories.schedules.createSchedule({
      name: 'Hourly B2B Cycle',
      enabled: true,
      intervalMs: 3600_000,
      scope: { channel: 'INSTAGRAM', targetAudience: 'B2B_SAAS' },
      triggerType: 'SCHEDULED_CRON',
    });

    await context.repositories.schedules.updateSchedule(schedule.id, {
      nextRunAt: new Date(Date.now() - 1000).toISOString(),
    });

    const scheduler = new IntervalScheduler(
      context.repositories.schedules,
      context.orchestrator
    );

    const tickResults = await scheduler.tick();
    assert.strictEqual(tickResults.length, 1);
    assert.strictEqual(tickResults[0]?.status, 'TRIGGERED');

    const updatedSchedule = await context.repositories.schedules.getScheduleById(schedule.id);
    assert.ok(updatedSchedule?.lastRunAt);
    assert.ok(updatedSchedule?.nextRunAt);
    assert.ok(updatedSchedule?.lastCycleId);

    const secondTick = await scheduler.tick();
    assert.strictEqual(secondTick.length, 0);
  });

  // 10. Disabled schedule does not fire
  await test('10. Disabled schedule is skipped by the scheduler', async () => {
    const { context } = createTestEnv();

    await context.repositories.schedules.createSchedule({
      name: 'Disabled Schedule',
      enabled: false,
      intervalMs: 3600_000,
      scope: { channel: 'INSTAGRAM', targetAudience: 'GAMERS' },
    });

    const scheduler = new IntervalScheduler(
      context.repositories.schedules,
      context.orchestrator
    );

    const results = await scheduler.tick();
    assert.strictEqual(results.length, 0);
  });

  // 11. Worker Heartbeat Service reports ONLINE and tracks active jobs
  await test('11. WorkerHeartbeatService writes durable heartbeats and tracks jobs', async () => {
    const { context } = createTestEnv();

    const heartbeatService = new WorkerHeartbeatService(
      context.repositories.heartbeats,
      { workerId: 'worker_hb_test_1', concurrencyLimit: 3 }
    );

    await heartbeatService.emitHeartbeat(['cyc_1', 'cyc_2'], 'ONLINE');

    const hb = await context.repositories.heartbeats.getHeartbeat('worker_hb_test_1');
    assert.ok(hb);
    assert.strictEqual(hb.status, 'ONLINE');
    assert.strictEqual(hb.activeJobsCount, 2);
    assert.strictEqual(hb.concurrencyLimit, 3);
  });

  // 12. Stale worker without heartbeat is classified as DEAD
  await test('12. Worker with heartbeat older than 60s is reaped as DEAD', async () => {
    const { context } = createTestEnv();

    const staleIso = new Date(Date.now() - 90_000).toISOString();
    await context.repositories.heartbeats.upsertHeartbeat({
      workerId: 'worker_crashed_99',
      workerType: 'CYCLE_WORKER',
      hostname: 'host-1',
      pid: 12345,
      status: 'ONLINE',
      startedAt: staleIso,
      lastHeartbeatAt: staleIso,
      activeCycleIds: [],
      activeJobsCount: 0,
      concurrencyLimit: 2,
      metadata: {},
    });

    const heartbeatService = new WorkerHeartbeatService(context.repositories.heartbeats);
    const reapedCount = await heartbeatService.reapDeadWorkers(60_000);

    assert.strictEqual(reapedCount, 1);

    const reaped = await context.repositories.heartbeats.getHeartbeat('worker_crashed_99');
    assert.strictEqual(reaped?.status, 'DEAD');
  });

  // 13. Graceful shutdown stops claims and marks status SHUTTING_DOWN
  await test('13. Graceful shutdown stops worker, frees timers, and marks SHUTTING_DOWN', async () => {
    const { context } = createTestEnv();

    const heartbeatService = new WorkerHeartbeatService(
      context.repositories.heartbeats,
      { workerId: 'worker_shutdown_test' }
    );
    const worker = new MarketingCycleWorker(
      context.repositories.cycles,
      context.orchestrator,
      heartbeatService,
      { workerId: 'worker_shutdown_test', autoStart: true }
    );

    assert.strictEqual(worker.isRunning(), true);

    await worker.stop();

    assert.strictEqual(worker.isRunning(), false);

    const hb = await context.repositories.heartbeats.getHeartbeat('worker_shutdown_test');
    assert.strictEqual(hb?.status, 'SHUTTING_DOWN');
  });

  return {
    success: true,
    testsPassed: passed,
    totalTests: total,
  };
}
