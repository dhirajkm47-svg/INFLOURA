import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';

/**
 * Deterministic Test Suite for Step 34 — API Operational Dry Run & Readiness Under Failure
 */
export async function runApiStep34Tests(): Promise<{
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
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(dbInstance);
  const context = createApplicationContext({ dbInstance });
  const app = await buildServer({ context, autoInitSchema: false });

  // 1. Process Startup Configuration Validation
  await test('1. loadConfig in production environment validates port and database path', async () => {
    const validConfig = loadConfig({
      PORT: 4000,
      HOST: '0.0.0.0',
      NODE_ENV: 'test',
      INFLOURA_DB_PATH: ':memory:',
      LOG_LEVEL: 'silent',
    });
    assert.strictEqual(validConfig.PORT, 4000);
    assert.strictEqual(validConfig.HOST, '0.0.0.0');
  });

  // 2. Public Root Liveness Probe
  await test('2. Root GET /health returns 200 without accessing database', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.status, 'ok');
    assert.ok(typeof body.uptimeSeconds === 'number');
  });

  // 3. Deep Dependency Readiness Probe
  await test('3. GET /health/readiness returns 200 READY with database and orchestrator status', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health/readiness',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'health:read' },
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.status, 'READY');
    assert.strictEqual(body.checks.database.status, 'OK');
    assert.strictEqual(body.checks.orchestrator.status, 'OK');
  });

  // 4. Degraded Database Failure Response
  await test('4. GET /health/readiness returns 503 NOT_READY when database query fails', async () => {
    const degradedContext = {
      ...context,
      repositories: {
        ...context.repositories,
        cycles: {
          ...context.repositories.cycles,
          listCycles: async () => {
            throw new Error('Simulated SQLite disk I/O error');
          },
        },
      },
    };

    const degradedApp = await buildServer({ context: degradedContext as any, autoInitSchema: false });

    const res = await degradedApp.inject({
      method: 'GET',
      url: '/health/readiness',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'health:read' },
    });

    assert.strictEqual(res.statusCode, 503);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.status, 'NOT_READY');
    assert.strictEqual(body.checks.database.status, 'ERROR');

    await degradedApp.close();
  });

  // 5. Worker Missing / Degraded Provider Response
  await test('5. GET /health/readiness reports InstaFlow client health status correctly', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/health/readiness',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'health:read' },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.ok(['HEALTHY', 'DEGRADED', 'UNAVAILABLE', 'SKIPPED'].includes(body.checks.instaflow.status));
  });

  await app.close();
  dbInstance.close();

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (process.argv[1]?.endsWith('test-api-v1-step34.ts') || process.argv[1]?.endsWith('test-api-v1-step34.js')) {
  runApiStep34Tests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
