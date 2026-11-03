import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createUnifiedLauncher } from './launcher.js';

export async function runLocalMockRehearsal(): Promise<{
  success: boolean;
  stepsPassed: number;
  totalSteps: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\n===============================================================');
  console.log('  Step 37.9 — Local End-to-End MOCK Safety Rehearsal');
  console.log('===============================================================\n');

  const step = async (name: string, fn: () => Promise<void>) => {
    total++;
    try {
      console.log(`\n[STEP ${total}] ${name}`);
      await fn();
      passed++;
      console.log(`  -> PASSED: ${name}`);
    } catch (err) {
      console.error(`  -> FAILED: ${name}`);
      console.error(err);
      throw err;
    }
  };

  // Test configuration & keys (temporary disposable values)
  const testAdminKey = 'test_admin_key_rehearsal_99887766';
  const testOperatorKey = 'test_operator_key_rehearsal_55443322';
  const testReadOnlyKey = 'test_readonly_key_rehearsal_11223344';

  const testDir = path.resolve('./.infloura/rehearsal-data');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const testDbPath = path.join(testDir, `rehearsal-${Date.now()}.db`);

  // Shared launcher options
  const apiConfig = {
    NODE_ENV: 'production' as const,
    PORT: 0,
    HOST: '127.0.0.1',
    INFLOURA_DB_PATH: testDbPath,
    LOG_LEVEL: 'silent' as const,
  };

  const workerConfig = {
    NODE_ENV: 'production' as const,
    LOG_LEVEL: 'silent' as const,
    INFLOURA_DB_PATH: testDbPath,
    WORKER_POLL_INTERVAL_MS: 500,
    WORKER_CONCURRENCY_LIMIT: 2,
    WORKER_LEASE_DURATION_MS: 30_000,
    INSTAGRAM_EXECUTION_MODE: 'MOCK' as const,
    INSTAGRAM_EXECUTION_ENABLED: false,
    INFLOURA_INSTAFLOW_PROVIDER: 'mock' as const,
    INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
  };

  // Set environment secrets for ApiKeyAuthenticator
  process.env.INFLOURA_ADMIN_API_KEY = testAdminKey;
  process.env.INFLOURA_OPERATOR_KEY = testOperatorKey;
  process.env.INFLOURA_READONLY_KEY = testReadOnlyKey;
  process.env.INSTAGRAM_EXECUTION_MODE = 'MOCK';
  process.env.INSTAGRAM_EXECUTION_ENABLED = 'false';
  process.env.INFLOURA_INSTAFLOW_PROVIDER = 'mock';

  let activeLauncher: any = null;
  let createdCycleId = '';
  let approvalId = '';
  let draftPayloadHash = '';

  try {
    // 1. Preflight & Render Blueprint Validation
    await step('1. Verify render.yaml syntax and deployment properties', async () => {
      const renderYamlPath = path.resolve('render.yaml');
      assert.ok(fs.existsSync(renderYamlPath), 'render.yaml must exist');
      const content = fs.readFileSync(renderYamlPath, 'utf8');
      assert.ok(content.includes('infloura-staging'), 'Blueprint must contain infloura-staging service');
      assert.ok(content.includes('numInstances: 1'), 'Single-instance constraint must be explicit');
      assert.ok(content.includes('/health/readiness'), 'healthCheckPath must point to /health/readiness');
      assert.ok(content.includes('mountPath: /var/data'), 'Persistent disk mount must be /var/data');
      assert.ok(content.includes('HOST') && content.includes('0.0.0.0'), 'HOST must be 0.0.0.0');
      assert.ok(content.includes('INSTAGRAM_EXECUTION_MODE') && content.includes('MOCK'), 'Mode must be MOCK');
      assert.ok(content.includes('INSTAGRAM_EXECUTION_ENABLED') && content.includes('"false"'), 'Execution disabled');
    });

    // 2. Start local unified daemon
    await step('2. Start local unified daemon with disposable SQLite database', async () => {
      activeLauncher = await createUnifiedLauncher({
        apiConfig,
        workerConfig,
      });

      const address = await activeLauncher.start();
      assert.ok(address, 'Server address must be returned');
      assert.strictEqual(activeLauncher.isStarted, true, 'Daemon must report isStarted === true');
      assert.strictEqual(activeLauncher.context.cycleWorker.isRunning(), true, 'CycleWorker must be running');
      assert.strictEqual(activeLauncher.context.scheduler.isRunning(), true, 'Scheduler must be running');
      assert.strictEqual(activeLauncher.context.heartbeatService.isRunning(), true, 'HeartbeatService must be running');
      assert.strictEqual(activeLauncher.outboxWorker.isRunning(), true, 'OutboxWorker must be running');
    });

    // 3. Verify HTTP endpoints & public sanitization
    await step('3. Verify public /health liveness and /health/readiness sanitization', async () => {
      const server = activeLauncher.server;

      // 3.1 Public Liveness Probe
      const liveRes = await server.inject({ method: 'GET', url: '/health' });
      assert.strictEqual(liveRes.statusCode, 200, '/health must return 200');
      const liveBody = JSON.parse(liveRes.payload);
      assert.strictEqual(liveBody.status, 'ok');

      // 3.2 Public Sanitized Readiness Probe (Unauthenticated)
      const readyRes = await server.inject({ method: 'GET', url: '/health/readiness' });
      assert.strictEqual(readyRes.statusCode, 200, 'Public /health/readiness must return 200 when ready');
      const readyBody = JSON.parse(readyRes.payload);
      assert.strictEqual(readyBody.status, 'READY');
      assert.strictEqual(readyBody.checks.database.status, 'OK');
      assert.strictEqual(readyBody.checks.workers.status, 'OK');

      // Assert zero secret, internal path, or diagnostic leak in public response
      assert.strictEqual(readyBody.checks.database.driver, undefined, 'Driver name must be sanitized');
      assert.strictEqual(readyBody.checks.database.walEnabled, undefined, 'WAL details must be sanitized');
      assert.strictEqual(readyBody.checks.workers.activeWorkersCount, undefined, 'Worker counts sanitized');
      assert.strictEqual(readyBody.checks.workers.message, undefined, 'Worker message sanitized');
      assert.strictEqual(readyBody.checks.instaflow.provider, undefined, 'Provider name sanitized');
    });

    // 4. Verify Authentication and RBAC Scopes
    await step('4. Verify authentication rules: 401 on invalid keys, 403 on insufficient scopes', async () => {
      const server = activeLauncher.server;

      // 4.1 Missing credentials on protected route -> 401
      const noAuthRes = await server.inject({
        method: 'POST',
        url: '/v1/cycles',
        payload: { scope: { channel: 'INSTAGRAM' } },
      });
      assert.strictEqual(noAuthRes.statusCode, 401, 'Missing credentials must return 401');

      // 4.2 Invalid credentials on /health/readiness -> 401 (No public fallback!)
      const badAuthRes = await server.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: { 'x-api-key': 'invalid_secret_key_9999' },
      });
      assert.strictEqual(badAuthRes.statusCode, 401, 'Invalid credentials on /health/readiness must return 401');

      // 4.3 Read-Only key attempting write operation -> 403 Forbidden
      const roWriteRes = await server.inject({
        method: 'POST',
        url: '/v1/cycles',
        headers: { 'x-api-key': testReadOnlyKey },
        payload: { scope: { channel: 'INSTAGRAM' } },
      });
      assert.strictEqual(roWriteRes.statusCode, 403, 'Read-only key attempting write must return 403');

      // 4.4 Read-Only key on read operation -> 200 OK
      const roReadRes = await server.inject({
        method: 'GET',
        url: '/v1/cycles',
        headers: { 'x-api-key': testReadOnlyKey },
      });
      assert.strictEqual(roReadRes.statusCode, 200, 'Read-only key on GET /v1/cycles must return 200');

      // 4.5 Operator key accessing detailed diagnostics on /health/readiness -> 200 with details
      const opDiagRes = await server.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: { 'x-api-key': testOperatorKey },
      });
      assert.strictEqual(opDiagRes.statusCode, 200);
      const opDiagBody = JSON.parse(opDiagRes.payload);
      assert.strictEqual(opDiagBody.checks.database.driver, 'better-sqlite3', 'Authenticated caller sees driver');
      assert.strictEqual(opDiagBody.checks.workers.activeWorkersCount, 1, 'Authenticated caller sees worker count');
    });

    // 5. Complete MOCK Marketing Workflow: Cycle Creation to Approval Gate
    await step('5. Initiate Marketing Cycle and enforce human approval gate', async () => {
      const server = activeLauncher.server;

      // 5.1 Operator creates cycle
      const startRes = await server.inject({
        method: 'POST',
        url: '/v1/cycles',
        headers: { 'x-api-key': testOperatorKey },
        payload: {
          scope: { channel: 'INSTAGRAM' },
          triggerType: 'MANUAL_OPERATOR',
        },
      });
      assert.strictEqual(startRes.statusCode, 201, 'POST /v1/cycles must return 201');
      const startBody = JSON.parse(startRes.payload);
      createdCycleId = startBody.data.id;
      assert.ok(createdCycleId, 'Cycle ID must be returned');

      // 5.2 Wait briefly for cycle to reach HUMAN_APPROVAL stage in WAITING_FOR_APPROVAL
      let cycle = await activeLauncher.context.repositories.cycles.getCycleById(createdCycleId);
      let attempts = 0;
      while (cycle && cycle.currentStage !== 'HUMAN_APPROVAL' && cycle.state !== 'WAITING_FOR_APPROVAL' && attempts < 20) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        cycle = await activeLauncher.context.repositories.cycles.getCycleById(createdCycleId);
        attempts++;
      }

      assert.ok(cycle, 'Cycle must exist');
      assert.strictEqual(cycle.currentStage, 'HUMAN_APPROVAL', 'Cycle must reach HUMAN_APPROVAL stage');
      assert.strictEqual(cycle.state, 'WAITING_FOR_APPROVAL', 'Cycle must wait for human approval');

      // 5.3 Retrieve pending approval request
      const listApprRes = await server.inject({
        method: 'GET',
        url: '/v1/approvals',
        headers: { 'x-api-key': testOperatorKey },
      });
      assert.strictEqual(listApprRes.statusCode, 200);
      const apprList = JSON.parse(listApprRes.payload).data;
      assert.ok(apprList.length > 0, 'At least one approval request must exist');
      const pendingAppr = apprList.find((a: any) => a.status === 'PENDING');
      assert.ok(pendingAppr, 'Pending approval request must be found');
      approvalId = pendingAppr.id;
      draftPayloadHash = pendingAppr.payloadHash;

      // 5.4 Safety Gate Test A: Attempt to enqueue action before approval -> throws UnapprovedActionError
      await assert.rejects(
        async () => {
          await activeLauncher.context.executionGateway.enqueueAction({
            approvalId,
            contentId: pendingAppr.draftId,
            contentVersion: 1,
            actionType: 'PUBLISH_POST',
            channel: 'INSTAGRAM',
          });
        },
        /Cannot execute action: approval status is "PENDING"/,
        'ExecutionGateway must reject unapproved actions'
      );

      // 5.5 Safety Gate Test B: Attempt approval with tampered hash -> returns 400 HASH_MISMATCH
      const tamperRes = await server.inject({
        method: 'POST',
        url: `/v1/approvals/${approvalId}/approve`,
        headers: { 'x-api-key': testOperatorKey },
        payload: {
          expectedPayloadHash: '0000000000000000000000000000000000000000000000000000000000000000',
        },
      });
      assert.strictEqual(tamperRes.statusCode, 400, 'Tampered approval hash must return 400');
    });

    // 6. Approve Draft and Verify Outbox Execution via MOCK Adapter
    await step('6. Approve content and execute action via MOCK adapter with zero network egress', async () => {
      const server = activeLauncher.server;

      // 6.1 Human Operator approves content
      const approveRes = await server.inject({
        method: 'POST',
        url: `/v1/approvals/${approvalId}/approve`,
        headers: { 'x-api-key': testOperatorKey },
        payload: {
          expectedPayloadHash: draftPayloadHash,
          feedback: 'Approved for local rehearsal',
        },
      });
      assert.strictEqual(approveRes.statusCode, 200, 'Approval must succeed with HTTP 200');
      const approvedData = JSON.parse(approveRes.payload).data;
      assert.strictEqual(approvedData.status, 'APPROVED');

      // 6.2 Resume cycle or directly enqueue approved action via execution gateway
      const enqueueResult = await activeLauncher.context.executionGateway.enqueueAction({
        approvalId,
        contentId: approvedData.draftId,
        contentVersion: 1,
        actionType: 'PUBLISH_POST',
        channel: 'INSTAGRAM',
        correlationId: `rehearsal_${Date.now()}`,
      });

      assert.strictEqual(enqueueResult.enqueued, true, 'Action must be enqueued');
      const outboxEventId = enqueueResult.event.id;

      // 6.3 Execute outbox job via ExecutionWorker
      const job = await activeLauncher.outboxWorker.claimEligibleJob();
      assert.ok(job, 'Outbox worker must claim eligible job');
      assert.strictEqual(job.id, outboxEventId);

      const execResult = await activeLauncher.outboxWorker.executeJob(job);
      assert.strictEqual(execResult.success, true, 'Job execution must succeed');
      assert.ok(
        execResult.externalReferenceId?.startsWith('ig_media_mock_'),
        `External reference ID must start with ig_media_mock_ (actual: ${execResult.externalReferenceId})`
      );

      // Verify outbox status in DB
      const updatedEvent = await activeLauncher.context.repositories.outbox.getById(outboxEventId);
      assert.ok(updatedEvent, 'Event must exist');
      assert.strictEqual(updatedEvent.status, 'SENT', 'Event must transition to SENT');
    });

    // 7. Verify Idempotency & Process Restart Persistence
    await step('7. Verify persistence across daemon restart and execution idempotency', async () => {
      // 7.1 Stop first daemon instance cleanly
      await activeLauncher.stop('REHEARSAL_RESTART');
      assert.strictEqual(activeLauncher.isStarted, false);

      // 7.2 Launch second daemon instance on same SQLite database
      const restartedLauncher = await createUnifiedLauncher({
        apiConfig,
        workerConfig,
      });
      await restartedLauncher.start();
      activeLauncher = restartedLauncher;

      // 7.3 Verify cycle and approval state persisted in SQLite
      const persistedCycle = await activeLauncher.context.repositories.cycles.getCycleById(createdCycleId);
      assert.ok(persistedCycle, 'Cycle must persist after restart');

      const persistedApproval = await activeLauncher.context.repositories.approvals.getById(approvalId);
      assert.ok(persistedApproval, 'Approval must persist after restart');
      assert.strictEqual(persistedApproval.status, 'APPROVED', 'Approval status must remain APPROVED');

      // 7.4 Verify Idempotent Execution: re-enqueueing approved action returns existing event
      const idempotentResult = await activeLauncher.context.executionGateway.enqueueAction({
        approvalId,
        contentId: persistedApproval.draftId,
        contentVersion: 1,
        actionType: 'PUBLISH_POST',
        channel: 'INSTAGRAM',
      });

      assert.strictEqual(idempotentResult.enqueued, false, 'Duplicate action must not re-enqueue');
      assert.strictEqual(idempotentResult.isDuplicate, true, 'isDuplicate must be true');
      assert.strictEqual(idempotentResult.status, 'SENT', 'Status must match existing outbox event status');
    });

  } finally {
    // Clean up launcher and database
    if (activeLauncher && activeLauncher.isStarted) {
      try {
        await activeLauncher.stop('CLEANUP');
      } catch {
        // Ignore cleanup stop error
      }
    }

    // Clean up temporary database files
    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const shmPath = `${testDbPath}-shm`;
      const walPath = `${testDbPath}-wal`;
      if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
      if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
      if (fs.existsSync(testDir)) fs.rmdirSync(testDir, { recursive: true });
    } catch {
      // Ignore filesystem cleanup error
    }
  }

  return {
    success: passed === total,
    stepsPassed: passed,
    totalSteps: total,
  };
}

if (process.argv[1]?.includes('test-step37-rehearsal')) {
  runLocalMockRehearsal()
    .then((res) => {
      console.log(`\nRehearsal Summary: ${res.stepsPassed}/${res.totalSteps} steps passed.`);
      process.exit(res.success ? 0 : 1);
    })
    .catch((err) => {
      console.error('\nRehearsal Execution Encountered Errors:', err);
      process.exit(1);
    });
}
