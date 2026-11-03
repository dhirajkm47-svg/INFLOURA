import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';

/**
 * Deterministic Test Suite for Step 33 — API Operational Safety & Health Checks
 */
export async function runApiStep33Tests(): Promise<{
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

  // 1. Startup Configuration Safety
  await test('1. loadConfig validates environment variables and enforces types', async () => {
    const config = loadConfig({
      PORT: 4050,
      HOST: '0.0.0.0',
      NODE_ENV: 'test',
      INFLOURA_DB_PATH: ':memory:',
    });

    assert.strictEqual(config.PORT, 4050);
    assert.strictEqual(config.HOST, '0.0.0.0');
    assert.strictEqual(config.NODE_ENV, 'test');
    assert.strictEqual(config.INFLOURA_DB_PATH, ':memory:');

    // Invalid port must fail
    assert.throws(() => {
      loadConfig({ PORT: 999999 } as any);
    }, /Invalid API environment configuration/);
  });

  const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(dbInstance);
  const context = createApplicationContext({ dbInstance });
  const app = await buildServer({ context, autoInitSchema: false });

  // 2. Root Liveness Probe GET /health
  await test('2. GET /health returns public process liveness probe', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.status, 'ok');
    assert.strictEqual(body.service.toLowerCase(), 'infloura-api');
    assert.ok(typeof body.uptimeSeconds === 'number');
  });

  // 3. Versioned Liveness Probe GET /v1/health
  await test('3. GET /v1/health returns versioned liveness probe', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/health',
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.status, 'ok');
  });

  // 4. Root Readiness Probe GET /health/readiness
  await test('4. GET /health/readiness returns READY with database check', async () => {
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

  // 5. Versioned Readiness Probe GET /v1/health/readiness
  await test('5. GET /v1/health/readiness returns READY with database check', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/health/readiness',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'health:read' },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.status, 'READY');
    assert.strictEqual(body.checks.database.status, 'OK');
  });

  // 6. Readiness Probe reports NOT_READY on DB failure
  await test('6. GET /health/readiness reports NOT_READY when database query fails', async () => {
    const brokenContext = {
      ...context,
      repositories: {
        ...context.repositories,
        cycles: {
          ...context.repositories.cycles,
          listCycles: async () => {
            throw new Error('Database disk I/O failure');
          },
        },
      },
    };

    const brokenApp = await buildServer({ context: brokenContext as any, autoInitSchema: false });

    const res = await brokenApp.inject({
      method: 'GET',
      url: '/health/readiness',
      headers: { 'x-dev-subject': 'operator', 'x-dev-scopes': 'health:read' },
    });

    assert.strictEqual(res.statusCode, 503);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.status, 'NOT_READY');
    assert.strictEqual(body.checks.database.status, 'ERROR');

    await brokenApp.close();
  });

  await app.close();
  dbInstance.close();

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (process.argv[1]?.endsWith('test-api-v1-step33.ts') || process.argv[1]?.endsWith('test-api-v1-step33.js')) {
  runApiStep33Tests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
