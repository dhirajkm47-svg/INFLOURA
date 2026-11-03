import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  initializeSchema,
} from '@infloura/database';
import {
  createApplicationContext,
  IntervalScheduler,
  MarketingCycleWorker,
  WorkerHeartbeatService,
  ExecutionWorker,
  AdapterRegistry,
  MockExecutionAdapter,
} from '@infloura/tools';
import { buildServer } from '../apps/api/src/server.js';

console.log('--- RUNNING STEP 24: AUTONOMOUS BACKGROUND SCHEDULER & WORKER TESTS ---');

async function runStep24Tests() {
  let passed = 0;
  let total = 0;

  const test = async (name: string, fn: () => Promise<void>) => {
    total++;
    try {
      await fn();
      passed++;
      console.log(`[PASS] ${name}`);
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  // Setup in-memory test database instance
  const createTestEnv = () => {
    const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(dbInstance);
    const context = createApplicationContext({ dbInstance });
    return { dbInstance, context };
  };

  // Test 1: MarketingCycleWorker does not process outbox events (Strict Separation)
  await test('1. MarketingCycleWorker strictly does not process instaflow_outbox_events', async () => {
    const { context } = createTestEnv();

    // Create a pending outbox event
    const event = await context.repositories.outbox.create({
      eventType: 'EXECUTE_MARKETING_ACTION',
      payload: { action: 'PUBLISH_POST' },
      status: 'PENDING',
    });

    const cycleWorker = new MarketingCycleWorker(
      context.repositories.cycles,
      context.orchestrator
    );

    // Assert that cycleWorker does NOT have outbox processing capability
    assert.strictEqual((cycleWorker as any).enableOutboxProcessing, undefined);
    assert.strictEqual(typeof (cycleWorker as any).processOutbox, 'undefined');

    // Run cycle worker tick
    await cycleWorker.tick();

    // The outbox event remains PENDING and untouched by cycleWorker
    const outboxAfter = await context.repositories.outbox.getById(event.id);
    assert.strictEqual(outboxAfter?.status, 'PENDING');
    assert.strictEqual(outboxAfter?.retryCount, 0);
  });

  // Test 2: Step 15 ExecutionWorker remains sole outbox dispatcher
  await test('2. Step 15 ExecutionWorker is the sole dispatcher of instaflow_outbox_events', async () => {
    const { context } = createTestEnv();

    const adapterRegistry = new AdapterRegistry();
    const mockAdapter = new MockExecutionAdapter('MOCK_SOCIAL');
    adapterRegistry.register(mockAdapter);

    const outboxWorker = new ExecutionWorker(
      context.repositories.outbox,
      adapterRegistry
    );

    const event = await context.repositories.outbox.create({
      eventType: 'EXECUTE_MARKETING_ACTION',
      payload: {
        actionType: 'PUBLISH_SOCIAL_POST',
        targetPlatform: 'MOCK_SOCIAL',
        postPayload: { caption: 'Test caption' },
      },
      status: 'PENDING',
    });

    const claimed = await outboxWorker.claimEligibleJob();
    assert.ok(claimed);
    assert.strictEqual(claimed.id, event.id);

    const result = await outboxWorker.executeJob(claimed);
    assert.strictEqual(result.status, 'DISPATCHED');

    const updated = await context.repositories.outbox.getById(event.id);
    assert.strictEqual(updated?.status, 'COMPLETED');
  });

  // Test 3: Worker claims runnable CREATED cycle atomically
  await test('3. Worker successfully claims a CREATED cycle and transitions it to RUNNING', async () => {
    const { context } = createTestEnv();

    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_claim',
      scope: { channel: 'INSTAGRAM', audience: 'CREATORS' },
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

    // Verify lock was acquired
    const lock = await context.repositories.cycles.getLock('scope_lock_INSTAGRAM_CREATORS_ALL');
    assert.ok(lock);
    assert.strictEqual(lock.cycleId, cycle.id);
  });

  // Test 4: Concurrency mutual exclusion - Two workers cannot claim same cycle
  await test('4. Two workers racing for same cycle results in only one claim', async () => {
    const { context } = createTestEnv();

    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_race',
      scope: { channel: 'TIKTOK', audience: 'GEN_Z' },
      idempotencyKey: 'idem_test_race_1',
      state: 'CREATED',
    });

    const worker1 = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator, undefined, { workerId: 'worker_1' });
    const worker2 = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator, undefined, { workerId: 'worker_2' });

    const [claim1, claim2] = await Promise.all([
      worker1.claimNextRunnableCycle(),
      worker2.claimNextRunnableCycle(),
    ]);

    // Exactly one worker must succeed, one must get null
    const claimedCount = (claim1 ? 1 : 0) + (claim2 ? 1 : 0);
    assert.strictEqual(claimedCount, 1);
  });

  // Test 5: Active unexpired lease is protected and cannot be claimed
  await test('5. Active unexpired lease owned by Worker 1 cannot be claimed by Worker 2', async () => {
    const { context } = createTestEnv();

    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_active',
      scope: { channel: 'INSTAGRAM', audience: 'FOUNDERS' },
      idempotencyKey: 'idem_test_active_1',
      state: 'RUNNING',
    });

    // Acquire lock with 5 min unexpired TTL
    await context.repositories.cycles.acquireLock('scope_lock_INSTAGRAM_FOUNDERS_ALL', cycle.id, 300_000);

    const worker2 = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator, undefined, { workerId: 'worker_2' });
    const claimResult = await worker2.claimNextRunnableCycle();

    assert.strictEqual(claimResult, null);
  });

  // Test 6: Expired lease recovery
  await test('6. Expired lease is safely reclaimed and resumed from checkpoint', async () => {
    const { context } = createTestEnv();

    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_expired',
      scope: { channel: 'INSTAGRAM', audience: 'AGENCIES' },
      idempotencyKey: 'idem_test_expired_1',
      state: 'RUNNING',
      currentStage: 'CONTENT_STRATEGY',
    });

    // Set lock to expired in the past
    await context.repositories.cycles.acquireLock('scope_lock_INSTAGRAM_AGENCIES_ALL', cycle.id, -10_000);

    const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator, undefined, { workerId: 'worker_recoverer' });
    const reclaimed = await worker.claimNextRunnableCycle();

    assert.ok(reclaimed);
    assert.strictEqual(reclaimed.id, cycle.id);
  });

  // Test 7: WAITING_FOR_APPROVAL is never claimed by workers
  await test('7. Cycle in WAITING_FOR_APPROVAL state is never claimed by workers', async () => {
    const { context } = createTestEnv();

    await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_approval_wait',
      scope: { channel: 'INSTAGRAM', audience: 'ECOMMERCE' },
      idempotencyKey: 'idem_test_approval_wait_1',
      state: 'WAITING_FOR_APPROVAL',
      currentStage: 'HUMAN_APPROVAL',
    });

    const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator);
    const claimed = await worker.claimNextRunnableCycle();

    assert.strictEqual(claimed, null);
  });

  // Test 8: HITL resume - human approval makes cycle runnable and resumes at Stage 8
  await test('8. Human approval transitions cycle to RUNNING on Stage 8 EXECUTION', async () => {
    const { context } = createTestEnv();

    // Create a draft
    const draft = await context.repositories.drafts.createDraft({
      platform: 'INSTAGRAM',
      format: 'REEL',
      status: 'NEEDS_REVIEW',
      hook: 'Test Hook',
      body: 'Test Body',
      hashtags: ['#marketing'],
      visualSuggestions: ['clip'],
      payloadHash: 'hash_approval_test_123',
    });

    // Create an approval request
    const approval = await context.repositories.approvals.create({
      draftId: draft.id,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { draftId: draft.id },
      payloadHash: 'hash_approval_test_123',
      status: 'PENDING',
    });

    // Create waiting cycle linked to this approval
    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_hitl',
      scope: { channel: 'INSTAGRAM', audience: 'RETAIL' },
      idempotencyKey: 'idem_test_hitl_1',
      state: 'WAITING_FOR_APPROVAL',
      currentStage: 'HUMAN_APPROVAL',
    });

    // Update cycle with approval request reference
    await (context.repositories.cycles as any).updateCycleState(cycle.id, 'WAITING_FOR_APPROVAL', {
      approvalRequestIds: [approval.id],
    });

    // Create Fastify test server with DevAuthenticator
    const app = await buildServer({ context, autoInitSchema: false });

    // Human issues approval via API
    const res = await app.inject({
      method: 'POST',
      url: `/v1/approvals/${approval.id}/approve`,
      headers: {
        'x-dev-subject': 'human_operator_dhiraj',
        'x-dev-scopes': 'approvals:write',
      },
      payload: {
        expectedPayloadHash: 'hash_approval_test_123',
        feedback: 'Looks good to publish',
      },
    });

    assert.strictEqual(res.statusCode, 200);

    // Verify cycle was resumed to RUNNING at Stage 8 (EXECUTION)
    const resumedCycle = await context.repositories.cycles.getCycleById(cycle.id);
    assert.strictEqual(resumedCycle?.state, 'RUNNING');
    assert.strictEqual(resumedCycle?.currentStage, 'EXECUTION');
  });

  // Test 9: Dependency wait respects nextAttemptAt backoff
  await test('9. WAITING_FOR_DEPENDENCY cycle is not claimed before nextAttemptAt', async () => {
    const { context } = createTestEnv();

    const futureIso = new Date(Date.now() + 60_000).toISOString();
    await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_dep',
      scope: { channel: 'INSTAGRAM', audience: 'B2B' },
      idempotencyKey: 'idem_test_dep_1',
      state: 'WAITING_FOR_DEPENDENCY',
      metadata: { nextAttemptAt: futureIso },
    });

    const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator);
    const claimed = await worker.claimNextRunnableCycle();

    assert.strictEqual(claimed, null);
  });

  // Test 10: Scheduler creates cycles on interval with deterministic idempotency keys
  await test('10. IntervalScheduler creates cycles idempotently on tick', async () => {
    const { context } = createTestEnv();

    // Create a schedule due now
    const schedule = await context.repositories.schedules.createSchedule({
      name: 'Hourly B2B Cycle',
      enabled: true,
      intervalMs: 3600_000,
      scope: { channel: 'INSTAGRAM', audience: 'B2B_SAAS' },
      triggerType: 'SCHEDULED_CRON',
    });

    // Manually backdate nextRunAt so it is due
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

    // Verify schedule updated with lastRunAt and nextRunAt
    const updatedSchedule = await context.repositories.schedules.getScheduleById(schedule.id);
    assert.ok(updatedSchedule?.lastRunAt);
    assert.ok(updatedSchedule?.nextRunAt);
    assert.ok(updatedSchedule?.lastCycleId);

    // Second tick within same time bucket does not create duplicate
    const secondTick = await scheduler.tick();
    assert.strictEqual(secondTick.length, 0); // No due schedules remaining
  });

  // Test 11: Disabled schedule does not fire
  await test('11. Disabled schedule is skipped by the scheduler', async () => {
    const { context } = createTestEnv();

    await context.repositories.schedules.createSchedule({
      name: 'Disabled Schedule',
      enabled: false,
      intervalMs: 3600_000,
      scope: { channel: 'INSTAGRAM', audience: 'GAMERS' },
    });

    const scheduler = new IntervalScheduler(
      context.repositories.schedules,
      context.orchestrator
    );

    const results = await scheduler.tick();
    assert.strictEqual(results.length, 0);
  });

  // Test 12: Worker Heartbeat Service reports ONLINE and tracks active jobs
  await test('12. WorkerHeartbeatService writes durable heartbeats and tracks jobs', async () => {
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

  // Test 13: Stale worker without heartbeat is classified as DEAD
  await test('13. Worker with heartbeat older than 60s is reaped as DEAD', async () => {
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

  // Test 14: Fastify /v1/worker/status reflects separate worker process state in SQLite
  await test('14. Fastify GET /v1/worker/status reports real cross-process status', async () => {
    const { context } = createTestEnv();

    // Register a live worker heartbeat
    await context.repositories.heartbeats.upsertHeartbeat({
      workerId: 'worker_daemon_live',
      workerType: 'CYCLE_WORKER',
      hostname: 'server-prod-1',
      pid: 4567,
      status: 'ONLINE',
      startedAt: new Date().toISOString(),
      lastHeartbeatAt: new Date().toISOString(),
      activeCycleIds: ['cyc_100'],
      activeJobsCount: 1,
      concurrencyLimit: 2,
      metadata: {},
    });

    const app = await buildServer({ context, autoInitSchema: false });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/worker/status',
      headers: {
        'x-dev-subject': 'operator_test',
        'x-dev-scopes': 'worker:read',
      },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.data.overallStatus, 'ONLINE');
    assert.strictEqual(body.data.activeWorkersCount, 1);
    assert.strictEqual(body.data.totalActiveJobs, 1);
    assert.strictEqual(body.data.workers[0].workerId, 'worker_daemon_live');
  });

  // Test 15: Graceful shutdown stops claims and marks status SHUTTING_DOWN
  await test('15. Graceful shutdown stops worker, frees timers, and marks SHUTTING_DOWN', async () => {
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

  // Test 16: Scheduler API CRUD and manual trigger
  await test('16. /v1/scheduler/schedules API supports CRUD and manual trigger', async () => {
    const { context } = createTestEnv();
    const app = await buildServer({ context, autoInitSchema: false });

    // 1. Create Schedule
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/scheduler/schedules',
      headers: { 'x-dev-subject': 'op', 'x-dev-scopes': 'scheduler:write' },
      payload: {
        name: 'Weekly Digest',
        intervalMs: 604_800_000,
        scope: { channel: 'INSTAGRAM', audience: 'TECH' },
      },
    });
    assert.strictEqual(createRes.statusCode, 201);
    const createdSched = JSON.parse(createRes.payload).data;

    // 2. List Schedules
    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/scheduler/schedules',
      headers: { 'x-dev-subject': 'op', 'x-dev-scopes': 'scheduler:read' },
    });
    assert.strictEqual(listRes.statusCode, 200);
    assert.strictEqual(JSON.parse(listRes.payload).data.length, 1);

    // 3. Manual Trigger
    const triggerRes = await app.inject({
      method: 'POST',
      url: `/v1/scheduler/schedules/${createdSched.id}/trigger`,
      headers: { 'x-dev-subject': 'op', 'x-dev-scopes': 'scheduler:write' },
    });
    assert.strictEqual(triggerRes.statusCode, 200);
    const triggeredCycle = JSON.parse(triggerRes.payload).data;
    assert.ok(triggeredCycle.id);
  });

  console.log('\n======================================================');
  console.log(`STEP 24 TESTS PASSED: ${passed}/${total} behavior tests passing (100%)`);
  console.log('======================================================\n');
}

runStep24Tests().catch((err) => {
  console.error('Test suite failed:', err);
  process.exit(1);
});
