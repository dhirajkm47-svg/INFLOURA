import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { buildServer } from './server.js';
import { createUnifiedLauncher } from './launcher.js';
import { createApplicationContext } from '@infloura/tools';
import type { WorkerStatus } from '@infloura/schemas';

export async function runStep37WorkerReadinessTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning Step 37.3: Required Worker Health & Progress Reliability Test Suite...\n');

  const test = async (name: string, fn: () => Promise<void>) => {
    total++;
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  const testDir = path.resolve('./.infloura/test-step37-readiness');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const testDbPath = path.join(testDir, `step37-readiness-${Date.now()}.db`);
  const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
  initializeSchema(dbInstance);

  const mockContext = createApplicationContext({
    dbInstance,
    instaFlowClient: {
      name: 'mock',
      checkHealth: async () => ({ status: 'HEALTHY' as const }),
    } as any,
  });
  const repositories = mockContext.repositories;

  const authHeaders = {
    'x-dev-subject': 'test-readiness-probe',
    'x-dev-scopes': 'health:read',
  };

  function clearHeartbeats() {
    dbInstance.exec('DELETE FROM worker_heartbeats');
  }

  function makeHeartbeat(
    workerId: string,
    status: WorkerStatus,
    lastHeartbeatAt: string,
    allComponentsHealthy = true
  ) {
    return {
      workerId,
      workerType: 'CYCLE_WORKER' as const,
      hostname: 'test-host',
      pid: process.pid,
      status,
      startedAt: new Date(Date.now() - 60_000).toISOString(),
      lastHeartbeatAt,
      activeCycleIds: [],
      activeJobsCount: 0,
      concurrencyLimit: 2,
      metadata: {
        allComponentsHealthy,
      },
    };
  }

  const defaultApiConfig = {
    NODE_ENV: 'test' as const,
    PORT: 0,
    HOST: '127.0.0.1',
    INFLOURA_DB_PATH: testDbPath,
    LOG_LEVEL: 'silent' as const,
  };

  try {
    // 1. Healthy worker heartbeat -> HTTP 200 READY
    await test('1. GET /health/readiness returns 200 READY when worker heartbeat is fresh and healthy', async () => {
      clearHeartbeats();
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-primary-1', 'ONLINE', new Date().toISOString(), true)
      );

      const app = await buildServer({
        config: defaultApiConfig,
        context: mockContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(res.statusCode, 200);

      const body = JSON.parse(res.payload);
      assert.strictEqual(body.status, 'READY');
      assert.strictEqual(body.checks.database.status, 'OK');
      assert.strictEqual(body.checks.orchestrator.status, 'OK');
      assert.strictEqual(body.checks.workers.status, 'OK');
      assert.strictEqual(body.checks.workers.activeWorkersCount, 1);
      assert.strictEqual(body.checks.instaflow.status, 'HEALTHY');

      await app.close();
    });

    // 2. One required worker stale while another remains healthy -> HTTP 503 (No 200 DEGRADED)
    await test('2. One required worker stale while another is healthy returns 503 NOT_READY (no 200 DEGRADED)', async () => {
      clearHeartbeats();
      const freshTimestamp = new Date().toISOString();
      const staleTimestamp = new Date(Date.now() - 120_000).toISOString();

      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-active-1', 'ONLINE', freshTimestamp, true)
      );
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-stale-2', 'ONLINE', staleTimestamp, true)
      );

      const app = await buildServer({
        config: defaultApiConfig,
        context: mockContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(res.statusCode, 503, 'Must return 503 rather than 200 DEGRADED when a worker is stale');

      const body = JSON.parse(res.payload);
      assert.strictEqual(body.status, 'NOT_READY');
      assert.strictEqual(body.checks.workers.status, 'ERROR');
      assert.ok(body.checks.workers.message?.includes('failed or stale'));

      await app.close();
    });

    // 3. Missing heartbeat after startup grace period -> HTTP 503 NOT_READY
    await test('3. Missing heartbeat after component startup grace period returns 503 NOT_READY', async () => {
      clearHeartbeats();

      // Create a context where heartbeat service was started >35 seconds ago but emitted no heartbeats
      const lateContext = createApplicationContext({
        dbInstance,
        instaFlowClient: mockContext.instaFlowClient,
      });

      // Simulate heartbeat service started 40 seconds ago
      (lateContext.heartbeatService as any).startedAtMs = Date.now() - 40_000;
      (lateContext.heartbeatService as any).running = true;

      const app = await buildServer({
        config: defaultApiConfig,
        context: lateContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(res.statusCode, 503);

      const body = JSON.parse(res.payload);
      assert.strictEqual(body.status, 'NOT_READY');
      assert.strictEqual(body.checks.workers.status, 'ERROR');

      await app.close();
    });

    // 4. Worker loop stalled while independent timer remains active -> HTTP 503 NOT_READY
    await test('4. Worker loop stalled while independent timer remains active returns 503 NOT_READY', async () => {
      clearHeartbeats();

      // Simulate a cycleWorker whose tick() has not run in 90 seconds (stalled)
      const stalledContext = createApplicationContext({
        dbInstance,
        instaFlowClient: mockContext.instaFlowClient,
      });

      // Set worker as running with lastTickAt 90s ago (stalled loop)
      (stalledContext.cycleWorker as any).running = true;
      (stalledContext.cycleWorker as any).startedAt = Date.now() - 90_000;
      (stalledContext.cycleWorker as any).lastTickAt = new Date(Date.now() - 90_000).toISOString();

      // Heartbeat service emits heartbeat with stalled component
      await stalledContext.heartbeatService.emitHeartbeat([]);

      const app = await buildServer({
        config: defaultApiConfig,
        context: stalledContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(res.statusCode, 503);

      const body = JSON.parse(res.payload);
      assert.strictEqual(body.status, 'NOT_READY');
      assert.strictEqual(body.checks.workers.status, 'ERROR');

      await stalledContext.cycleWorker.stop();
      await app.close();
    });

    // 5. Legitimate idle worker -> Healthy (HTTP 200)
    await test('5. Legitimate idle worker (ticking regularly with 0 active jobs) returns 200 READY', async () => {
      clearHeartbeats();

      const idleContext = createApplicationContext({
        dbInstance,
        instaFlowClient: mockContext.instaFlowClient,
      });

      idleContext.cycleWorker.start();
      // Tick runs with no jobs claimed (idle)
      await idleContext.cycleWorker.tick();

      // Emit heartbeat
      await idleContext.heartbeatService.emitHeartbeat([]);

      const app = await buildServer({
        config: defaultApiConfig,
        context: idleContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(res.statusCode, 200);

      const body = JSON.parse(res.payload);
      assert.strictEqual(body.status, 'READY');
      assert.strictEqual(body.checks.workers.status, 'OK');

      await idleContext.cycleWorker.stop();
      await app.close();
    });

    // 6. Scheduler and Outbox loop failure/stall detection
    await test('6. Scheduler and Outbox execution-loop stall causes heartbeat to report DEAD and 503', async () => {
      clearHeartbeats();

      const testContext = createApplicationContext({
        dbInstance,
        instaFlowClient: mockContext.instaFlowClient,
      });

      // Register outbox worker component that is stalled
      testContext.heartbeatService.registerComponent('outboxWorker', {
        name: 'outboxWorker',
        isHealthy: () => false, // stalled outbox
        getLastActivityAt: () => new Date(Date.now() - 100_000).toISOString(),
      });

      await testContext.heartbeatService.emitHeartbeat([]);

      const heartbeats = await testContext.repositories.heartbeats.listHeartbeats();
      assert.ok(heartbeats.length > 0);
      assert.strictEqual(heartbeats[0]?.status, 'DEAD', 'Heartbeat status must transition to DEAD when component is stalled');

      const app = await buildServer({
        config: defaultApiConfig,
        context: testContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(res.statusCode, 503);

      await app.close();
    });

    // 7. Restart after stale ONLINE and old SHUTTING_DOWN records
    await test('7. Restart prunes stale ONLINE and old SHUTTING_DOWN records cleanly and achieves 200 READY', async () => {
      clearHeartbeats();

      // Seed old crashed ONLINE and SHUTTING_DOWN records from prior PIDs
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-crashed-old-pid', 'ONLINE', new Date(Date.now() - 300_000).toISOString())
      );
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-stopped-old-pid', 'SHUTTING_DOWN', new Date(Date.now() - 300_000).toISOString())
      );

      // Verify old records exist
      const beforeList = await repositories.heartbeats.listHeartbeats();
      assert.strictEqual(beforeList.length, 2);

      // Start new unified launcher
      const launcher = await createUnifiedLauncher({
        apiConfig: defaultApiConfig,
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      await launcher.start();

      // Old records pruned on start
      const afterList = await repositories.heartbeats.listHeartbeats();
      assert.strictEqual(afterList.length, 1, 'Prior stale records must be pruned on startup');
      assert.strictEqual(afterList[0]?.workerId, launcher.context.heartbeatService.workerId);

      const readinessRes = await launcher.server.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(readinessRes.statusCode, 200);
      const body = JSON.parse(readinessRes.payload);
      assert.strictEqual(body.status, 'READY');

      await launcher.stop('TEST_SHUTDOWN');
    });

    // 8. Startup grace, clean shutdown, and recovery
    await test('8. Clean shutdown transitions readiness to 503 and fresh start recovers to 200 READY', async () => {
      clearHeartbeats();

      const launcher = await createUnifiedLauncher({
        apiConfig: defaultApiConfig,
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      await launcher.start();

      // Probe during run
      const runRes = await launcher.server.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(runRes.statusCode, 200);

      // Stop
      await launcher.stop('TEST_SHUTDOWN');

      // Probe after shutdown (503 NOT_READY)
      const probeServer = await buildServer({
        config: defaultApiConfig,
        context: launcher.context,
      });
      const stopRes = await probeServer.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(stopRes.statusCode, 503);
      await probeServer.close();

      // Recovery: new launcher start recovers to 200 READY
      const recoveryLauncher = await createUnifiedLauncher({
        apiConfig: defaultApiConfig,
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      await recoveryLauncher.start();
      const recoverRes = await recoveryLauncher.server.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(recoverRes.statusCode, 200);

      await recoveryLauncher.stop('TEST_SHUTDOWN');
    });

    // 9. Liveness remains independent of worker readiness (public 200 OK)
    await test('9. GET /health (liveness) returns 200 ok publicly even when workers are stalled or down', async () => {
      clearHeartbeats();
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-primary-1', 'DEAD', new Date().toISOString(), false)
      );

      const app = await buildServer({
        config: defaultApiConfig,
        context: mockContext,
      });

      // Liveness probe (public)
      const livenessRes = await app.inject({ method: 'GET', url: '/health' });
      assert.strictEqual(livenessRes.statusCode, 200);
      const livenessBody = JSON.parse(livenessRes.payload);
      assert.strictEqual(livenessBody.status, 'ok');

      // Readiness probe returns 503
      const readinessRes = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: authHeaders,
      });
      assert.strictEqual(readinessRes.statusCode, 503);

      await app.close();
    });

    // 10. Unauthenticated GET /health/readiness returns 200 READY with sanitized output
    await test('10. Unauthenticated GET /health/readiness returns 200 READY with sanitized output', async () => {
      clearHeartbeats();
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-primary-1', 'ONLINE', new Date().toISOString(), true)
      );

      const app = await buildServer({
        config: defaultApiConfig,
        context: mockContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
      });
      assert.strictEqual(res.statusCode, 200);

      const body = JSON.parse(res.payload);
      assert.strictEqual(body.status, 'READY');
      assert.strictEqual(body.checks.database.status, 'OK');
      assert.strictEqual(body.checks.orchestrator.status, 'OK');
      assert.strictEqual(body.checks.workers.status, 'OK');
      assert.strictEqual(body.checks.instaflow.status, 'HEALTHY');

      // Assert sanitization: no internal diagnostic or environment details leaked
      assert.strictEqual(body.checks.database.driver, undefined);
      assert.strictEqual(body.checks.database.walEnabled, undefined);
      assert.strictEqual(body.checks.workers.activeWorkersCount, undefined);
      assert.strictEqual(body.checks.workers.staleWorkersCount, undefined);
      assert.strictEqual(body.checks.workers.message, undefined);
      assert.strictEqual(body.checks.instaflow.provider, undefined);

      await app.close();
    });

    // 11. Unauthenticated GET /health/readiness returns 503 NOT_READY with sanitized output on stalled worker
    await test('11. Unauthenticated GET /health/readiness returns 503 NOT_READY on stalled worker', async () => {
      clearHeartbeats();
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-primary-1', 'DEAD', new Date().toISOString(), false)
      );

      const app = await buildServer({
        config: defaultApiConfig,
        context: mockContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
      });
      assert.strictEqual(res.statusCode, 503);

      const body = JSON.parse(res.payload);
      assert.strictEqual(body.status, 'NOT_READY');
      assert.strictEqual(body.checks.workers.status, 'ERROR');

      // Assert sanitization: no internal diagnostic details leaked
      assert.strictEqual(body.checks.workers.message, undefined);
      assert.strictEqual(body.checks.workers.staleWorkersCount, undefined);

      await app.close();
    });

    // 12. Request with invalid credentials returns HTTP 401 UNAUTHORIZED (no public fallback)
    await test('12. Request with invalid credentials returns 401 UNAUTHORIZED without fallback', async () => {
      clearHeartbeats();
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-primary-1', 'ONLINE', new Date().toISOString(), true)
      );

      const app = await buildServer({
        config: {
          ...defaultApiConfig,
          NODE_ENV: 'production',
        },
        context: mockContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: {
          authorization: 'Bearer invalid_garbage_token_12345',
        },
      });
      assert.strictEqual(res.statusCode, 401);
      const body = JSON.parse(res.payload);
      assert.strictEqual(body.success, false);
      assert.strictEqual(body.error.code, 'UNAUTHORIZED');

      await app.close();
    });

    // 13. Request with valid credentials but insufficient scopes returns HTTP 403 FORBIDDEN
    await test('13. Request with insufficient scopes returns 403 FORBIDDEN', async () => {
      clearHeartbeats();
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-primary-1', 'ONLINE', new Date().toISOString(), true)
      );

      const app = await buildServer({
        config: defaultApiConfig,
        context: mockContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: {
          'x-dev-subject': 'operator-restricted',
          'x-dev-scopes': 'cycles:read', // Lacks health:read
        },
      });
      assert.strictEqual(res.statusCode, 403);
      const body = JSON.parse(res.payload);
      assert.strictEqual(body.success, false);
      assert.strictEqual(body.error.code, 'FORBIDDEN');

      await app.close();
    });

    // 14. Request with valid credentials and health:read scope receives detailed diagnostics
    await test('14. Valid authenticated request with health:read receives detailed diagnostics', async () => {
      clearHeartbeats();
      await repositories.heartbeats.upsertHeartbeat(
        makeHeartbeat('worker-primary-1', 'ONLINE', new Date().toISOString(), true)
      );

      const app = await buildServer({
        config: defaultApiConfig,
        context: mockContext,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: {
          'x-dev-subject': 'operator-admin',
          'x-dev-scopes': 'health:read',
        },
      });
      assert.strictEqual(res.statusCode, 200);

      const body = JSON.parse(res.payload);
      assert.strictEqual(body.status, 'READY');
      assert.strictEqual(body.checks.database.driver, 'better-sqlite3');
      assert.strictEqual(body.checks.database.walEnabled, true);
      assert.strictEqual(body.checks.workers.activeWorkersCount, 1);
      assert.strictEqual(body.checks.instaflow.provider, 'mock');

      await app.close();
    });

  } finally {
    dbInstance.close();
  }

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (process.argv[1]?.includes('test-step37-worker-readiness')) {
  runStep37WorkerReadinessTests()
    .then((res) => {
      console.log(`\nResults: ${res.testsPassed}/${res.totalTests} tests passed.`);
      process.exit(res.success ? 0 : 1);
    })
    .catch((err) => {
      console.error('Test execution failed:', err);
      process.exit(1);
    });
}
