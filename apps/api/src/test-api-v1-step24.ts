import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';

/**
 * Deterministic Test Suite for Step 24 — API Endpoints (Scheduler & Worker)
 */
export async function runApiStep24Tests(): Promise<{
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

  const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(dbInstance);

  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + 300_000).toISOString();
  dbInstance.sqlite.prepare(`
    INSERT INTO worker_process_leases (
      role, owner_instance_id, process_id, hostname,
      lease_epoch, lease_expires_at, created_at, updated_at
    ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)
  `).run(expiresIso, nowIso, nowIso);

  const context = createApplicationContext({ dbInstance });
  const app = await buildServer({ context, autoInitSchema: false });

  // 1. GET /v1/worker/status when no workers online
  await test('1. GET /v1/worker/status reports OFFLINE when no workers registered', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/worker/status',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'worker:read' },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.data.overallStatus, 'OFFLINE');
    assert.strictEqual(body.data.activeWorkersCount, 0);
  });

  // 2. GET /v1/worker/status with live worker heartbeat in DB
  await test('2. GET /v1/worker/status reports ONLINE with live worker heartbeats', async () => {
    await context.repositories.heartbeats.upsertHeartbeat({
      workerId: 'worker_api_test_1',
      workerType: 'CYCLE_WORKER',
      hostname: 'prod-worker-node-1',
      pid: 9999,
      status: 'ONLINE',
      startedAt: new Date().toISOString(),
      lastHeartbeatAt: new Date().toISOString(),
      activeCycleIds: ['cyc_sample_1'],
      activeJobsCount: 1,
      concurrencyLimit: 2,
      metadata: {},
    });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/worker/status',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'worker:read' },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.data.overallStatus, 'ONLINE');
    assert.strictEqual(body.data.activeWorkersCount, 1);
    assert.strictEqual(body.data.totalActiveJobs, 1);
  });

  // 3. POST /v1/worker/recover-stale sweeps dead workers
  await test('3. POST /v1/worker/recover-stale cleans up dead workers', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/worker/recover-stale',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'worker:manage' },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.strictEqual(typeof body.data.reapedWorkersCount, 'number');
  });

  // 4. POST /v1/scheduler/schedules - Create schedule
  let createdScheduleId = '';
  await test('4. POST /v1/scheduler/schedules creates a recurring schedule', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/scheduler/schedules',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'scheduler:write' },
      payload: {
        name: 'Daily Instagram Growth',
        intervalMs: 86_400_000,
        scope: { channel: 'INSTAGRAM', audience: 'STARTUPS' },
        triggerType: 'SCHEDULED_CRON',
      },
    });

    assert.strictEqual(res.statusCode, 201);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.data.name, 'Daily Instagram Growth');
    assert.ok(body.data.nextRunAt);
    createdScheduleId = body.data.id;
  });

  // 5. GET /v1/scheduler/schedules - List schedules
  await test('5. GET /v1/scheduler/schedules lists schedules', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/scheduler/schedules',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'scheduler:read' },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.ok(body.data.length >= 1);
  });

  // 6. PATCH /v1/scheduler/schedules/:id - Update schedule
  await test('6. PATCH /v1/scheduler/schedules/:id modifies schedule', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/v1/scheduler/schedules/${createdScheduleId}`,
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'scheduler:write' },
      payload: {
        enabled: false,
        name: 'Daily Instagram Growth (Paused)',
      },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.data.enabled, false);
    assert.strictEqual(body.data.name, 'Daily Instagram Growth (Paused)');
  });

  // 7. POST /v1/scheduler/schedules/:id/trigger - Trigger schedule immediately
  await test('7. POST /v1/scheduler/schedules/:id/trigger starts cycle', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/scheduler/schedules/${createdScheduleId}/trigger`,
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'scheduler:write' },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.ok(body.data.id);
  });

  // 8. HITL Approval resumes associated Marketing Cycle
  await test('8. Approving content via API resumes associated cycle to RUNNING on Stage 8', async () => {
    // 1. Create draft
    const draft = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'POST',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Growth Hook' },
      body: 'Body text',
      hashtags: ['#growth'],
      visualSuggestions: ['visual'],
      payloadHash: 'hash_step24_hitl_resume',
    });

    // 2. Create approval request
    const approval = await context.repositories.approvals.create({
      draftId: draft.id,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { draftId: draft.id },
      payloadHash: 'hash_step24_hitl_resume',
      status: 'PENDING',
    });

    // 3. Create cycle in WAITING_FOR_APPROVAL
    const cycle = await context.repositories.cycles.createCycle({
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_hitl_test_cycle',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      idempotencyKey: 'idem_hitl_test_cycle_1',
      state: 'WAITING_FOR_APPROVAL',
      currentStage: 'HUMAN_APPROVAL',
    });

    if (context.repositories.cycles.maintenanceUpdateCycleStateUnfenced) {
      await context.repositories.cycles.maintenanceUpdateCycleStateUnfenced(cycle.id, 'WAITING_FOR_APPROVAL', {
        approvalRequestIds: [approval.id],
      });
    }

    // 4. Operator approves
    const approveRes = await app.inject({
      method: 'POST',
      url: `/v1/approvals/${approval.id}/approve`,
      headers: { 'x-dev-subject': 'operator_dhiraj', 'x-dev-scopes': 'approvals:write' },
      payload: {
        expectedPayloadHash: 'hash_step24_hitl_resume',
        feedback: 'Approved for publishing',
      },
    });

    assert.strictEqual(approveRes.statusCode, 200);

    // 5. Verify cycle resumed to RUNNING at Stage 8 EXECUTION
    const cycleAfter = await context.repositories.cycles.getCycleById(cycle.id);
    assert.strictEqual(cycleAfter?.state, 'RUNNING');
    assert.strictEqual(cycleAfter?.currentStage, 'EXECUTION');
  });

  return {
    success: true,
    testsPassed: passed,
    totalTests: total,
  };
}
