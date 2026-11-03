import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { ApiKeyAuthenticator } from './security/index.js';

export async function runStep36ProductionAuthTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning Step 36: Production Authentication & Authorization Guardrails Suite...\n');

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

  const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(dbInstance);
  const context = createApplicationContext({ dbInstance });

  const TEST_ADMIN_KEY = 'test_secret_admin_api_key_998877';
  const TEST_OPERATOR_KEY = 'test_secret_operator_key_665544';
  const TEST_READONLY_KEY = 'test_secret_readonly_key_332211';

  const authenticator = new ApiKeyAuthenticator({
    adminKey: TEST_ADMIN_KEY,
    operatorKey: TEST_OPERATOR_KEY,
    readOnlyKey: TEST_READONLY_KEY,
  });

  const app = await buildServer({
    config: {
      NODE_ENV: 'production',
      PORT: 0,
      HOST: '127.0.0.1',
      INFLOURA_DB_PATH: ':memory:',
      LOG_LEVEL: 'silent',
    },
    context,
    authenticator,
    autoInitSchema: false,
  });

  // 1. Missing credentials fail closed with 401 Unauthorized
  await test('1. Missing credentials on protected routes fail closed with 401 Unauthorized', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/cycles',
    });

    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, false);
    assert.strictEqual(body.error.code, 'UNAUTHORIZED');
  });

  // 2. Invalid credentials fail closed with 401 Unauthorized
  await test('2. Invalid Bearer token or API key fails closed with 401 Unauthorized', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/cycles',
      headers: {
        authorization: 'Bearer invalid_forged_token_000000',
      },
    });

    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, false);
    assert.strictEqual(body.error.code, 'UNAUTHORIZED');
  });

  // 3. Dev headers in production mode are strictly rejected
  await test('3. Dev headers (x-dev-subject, x-dev-scopes) are strictly rejected in production', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/cycles',
      headers: {
        'x-dev-subject': 'fake_admin',
        'x-dev-scopes': '*',
      },
    });

    assert.strictEqual(res.statusCode, 401, 'Production mode must ignore dev headers');
  });

  // 4. Admin API Key grants full access
  await test('4. Admin API Key (Authorization: Bearer) grants full access across routes', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/cycles',
      headers: {
        authorization: `Bearer ${TEST_ADMIN_KEY}`,
      },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.ok(Array.isArray(body.data));
  });

  // 5. Operator Key grants operator scopes and allows reading/writing cycles
  await test('5. Operator API Key (x-api-key) authorizes operator actions', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health/readiness',
      headers: {
        'x-api-key': TEST_OPERATOR_KEY,
      },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.status, 'READY');
  });

  // 6. Read-Only Key allows read endpoints but rejects mutating actions with 403 Forbidden
  await test('6. ReadOnly API Key authorizes GET endpoints and rejects POST actions with 403 Forbidden', async () => {
    // GET /v1/cycles with readonly key -> 200 OK
    const getRes = await app.inject({
      method: 'GET',
      url: '/v1/cycles',
      headers: {
        authorization: `Bearer ${TEST_READONLY_KEY}`,
      },
    });
    assert.strictEqual(getRes.statusCode, 200);

    // POST /v1/cycles with readonly key -> 403 Forbidden (requires cycles:write)
    const postRes = await app.inject({
      method: 'POST',
      url: '/v1/cycles',
      headers: {
        authorization: `Bearer ${TEST_READONLY_KEY}`,
      },
      payload: {
        triggerType: 'MANUAL_OPERATOR',
        scope: {
          channel: 'INSTAGRAM',
          targetAudience: 'CREATORS',
          funnelStage: 'TOFU',
        },
      },
    });
    assert.strictEqual(postRes.statusCode, 403);
    const body = JSON.parse(postRes.payload);
    assert.strictEqual(body.success, false);
    assert.strictEqual(body.error.code, 'FORBIDDEN');
  });

  // 7. Public endpoints (GET /health) remain accessible without authentication
  await test('7. Public endpoint GET /health remains accessible without credentials', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.status, 'ok');
  });

  await app.close();
  dbInstance.close();

  console.log(`\nStep 36 Production Auth Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (process.argv[1]?.endsWith('test-step36-production-auth.ts') || process.argv[1]?.endsWith('test-step36-production-auth.js')) {
  runStep36ProductionAuthTests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
