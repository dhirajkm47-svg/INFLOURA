import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { ApiKeyAuthenticator } from './security/index.js';

export async function runDemoReadOnlyAuthTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning Frontier26 Demo Read-Only Authorization & Mutation Guard Suite...\n');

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

  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + 300_000).toISOString();
  dbInstance.sqlite.prepare(`
    INSERT INTO worker_process_leases (
      role, owner_instance_id, process_id, hostname,
      lease_epoch, lease_expires_at, created_at, updated_at
    ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)
  `).run(expiresIso, nowIso, nowIso);

  const context = createApplicationContext({ dbInstance });

  const TEST_ADMIN_KEY = 'test_secret_admin_key_demo_suite';
  const TEST_OPERATOR_KEY = 'test_secret_operator_key_demo_suite';
  const TEST_READONLY_KEY = 'test_secret_readonly_key_demo_suite';

  const authenticator = new ApiKeyAuthenticator({
    adminKey: TEST_ADMIN_KEY,
    operatorKey: TEST_OPERATOR_KEY,
    readOnlyKey: TEST_READONLY_KEY,
  });

  // 1. Demo mode defaults to disabled and fails closed with 401
  const closedApp = await buildServer({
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

  await test('1. Demo read-only access defaults to disabled and blocks anonymous requests with 401', async () => {
    const statusRes = await closedApp.inject({
      method: 'GET',
      url: '/v1/auth/demo-status',
    });
    assert.strictEqual(statusRes.statusCode, 200);
    assert.strictEqual(JSON.parse(statusRes.payload).data.demoReadOnlyEnabled, false);

    const meRes = await closedApp.inject({
      method: 'GET',
      url: '/v1/auth/me',
    });
    assert.strictEqual(meRes.statusCode, 401);

    const cyclesRes = await closedApp.inject({
      method: 'GET',
      url: '/v1/cycles',
    });
    assert.strictEqual(cyclesRes.statusCode, 401);
  });

  await closedApp.close();

  // 2. Explicit demo mode enabled alongside real operator credentials
  const demoApp = await buildServer({
    config: {
      NODE_ENV: 'production',
      PORT: 0,
      HOST: '127.0.0.1',
      INFLOURA_DB_PATH: ':memory:',
      LOG_LEVEL: 'silent',
      INFLOURA_DEMO_READONLY_ACCESS_ENABLED: true,
    },
    context,
    authenticator,
    autoInitSchema: false,
  });

  await test('2. Explicit demo mode grants READONLY reads anonymously and still rejects forged keys with 401', async () => {
    const statusRes = await demoApp.inject({ method: 'GET', url: '/v1/auth/demo-status' });
    assert.strictEqual(statusRes.statusCode, 200);
    assert.strictEqual(JSON.parse(statusRes.payload).data.demoReadOnlyEnabled, true);

    const meRes = await demoApp.inject({ method: 'GET', url: '/v1/auth/me' });
    assert.strictEqual(meRes.statusCode, 200);
    const meBody = JSON.parse(meRes.payload);
    assert.strictEqual(meBody.data.role, 'READONLY');
    assert.strictEqual(meBody.data.hasOperatorAccess, false);
    assert.strictEqual(meBody.data.subject, 'demo_readonly_viewer');

    for (const url of [
      '/v1/cycles',
      '/v1/approvals',
      '/v1/trends',
      '/v1/opportunities',
      '/v1/instaflow/product',
      '/v1/optimization/proposals',
    ]) {
      const readRes = await demoApp.inject({ method: 'GET', url });
      assert.strictEqual(readRes.statusCode, 200, `Expected 200 for demo read route ${url}`);
    }

    const badKeyRes = await demoApp.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { 'x-api-key': 'bad_forged_key_while_demo_enabled' },
    });
    assert.strictEqual(badKeyRes.statusCode, 401);

    const badDevRes = await demoApp.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { 'x-dev-subject': 'spoofed_admin', 'x-dev-scopes': '*' },
    });
    assert.strictEqual(badDevRes.statusCode, 401);
  });

  await test('3. Demo mode strictly enforces 403 FORBIDDEN across all protected mutations', async () => {
    const mutationRequests = [
      {
        name: 'cycle launch',
        method: 'POST' as const,
        url: '/v1/cycles',
        payload: { scope: { targetPlatforms: ['INSTAGRAM'] } },
      },
      {
        name: 'approval approve',
        method: 'POST' as const,
        url: '/v1/approvals/appr_demo_1/approve',
        payload: { expectedPayloadHash: 'hash_demo' },
      },
      {
        name: 'approval reject',
        method: 'POST' as const,
        url: '/v1/approvals/appr_demo_1/reject',
        payload: { expectedPayloadHash: 'hash_demo', feedback: 'reject' },
      },
      {
        name: 'approval revision',
        method: 'POST' as const,
        url: '/v1/approvals/appr_demo_1/request-revision',
        payload: { expectedPayloadHash: 'hash_demo', feedback: 'revise' },
      },
      {
        name: 'outbox enqueue',
        method: 'POST' as const,
        url: '/v1/outbox',
        payload: { draftId: 'd1', approvalId: 'a1' },
      },
      {
        name: 'content draft create',
        method: 'POST' as const,
        url: '/v1/content-drafts',
        payload: {},
      },
      {
        name: 'instaflow sync',
        method: 'POST' as const,
        url: '/v1/instaflow/sync',
        payload: {},
      },
      {
        name: 'optimization approve',
        method: 'POST' as const,
        url: '/v1/optimization/proposals/prop_1/approve',
        payload: {},
      },
      {
        name: 'optimization reject',
        method: 'POST' as const,
        url: '/v1/optimization/proposals/prop_1/reject',
        payload: { reason: 'demo reject test' },
      },
      {
        name: 'worker recover stale',
        method: 'POST' as const,
        url: '/v1/worker/recover-stale',
        payload: {},
      },
      {
        name: 'scheduler trigger',
        method: 'POST' as const,
        url: '/v1/scheduler/schedules/sched_1/trigger',
        payload: {},
      },
    ];

    for (const req of mutationRequests) {
      const res = await demoApp.inject({
        method: req.method,
        url: req.url,
        payload: req.payload,
      });
      assert.strictEqual(
        res.statusCode,
        403,
        `Expected 403 FORBIDDEN for demo mutation "${req.name}" (${req.method} ${req.url}), got ${res.statusCode}`
      );
      const body = JSON.parse(res.payload);
      assert.strictEqual(body.error.code, 'FORBIDDEN');
    }
  });

  await test('4. Valid OPERATOR API key retains operator role and write access when demo mode is enabled', async () => {
    const meRes = await demoApp.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { authorization: `Bearer ${TEST_OPERATOR_KEY}` },
    });
    assert.strictEqual(meRes.statusCode, 200);
    const meBody = JSON.parse(meRes.payload);
    assert.strictEqual(meBody.data.role, 'OPERATOR');
    assert.strictEqual(meBody.data.hasOperatorAccess, true);

    const cycleRes = await demoApp.inject({
      method: 'POST',
      url: '/v1/cycles',
      headers: { authorization: `Bearer ${TEST_OPERATOR_KEY}` },
      payload: { scope: { targetPlatforms: ['INSTAGRAM'] } },
    });
    assert.strictEqual(
      cycleRes.statusCode,
      201,
      `Expected 201 for authenticated operator POST /v1/cycles, got ${cycleRes.statusCode}: ${cycleRes.payload}`
    );
  });

  await demoApp.close();

  console.log(`\nDemo Read-Only Auth Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (
  process.argv[1]?.endsWith('test-demo-readonly-auth.ts') ||
  process.argv[1]?.endsWith('test-demo-readonly-auth.js')
) {
  runDemoReadOnlyAuthTests()
    .then((result) => {
      console.log('Demo Read-Only Auth Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Demo Read-Only Auth Tests FAILED:', err);
      process.exit(1);
    });
}
