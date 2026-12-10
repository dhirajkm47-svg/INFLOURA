import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { ApiKeyAuthenticator } from './security/index.js';

export async function runStep52ApiAuthTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning Step 52: Production API Authentication & Operator Authorization Suite...\n');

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

  const TEST_ADMIN_KEY = 'test_secret_admin_key_step52';
  const TEST_OPERATOR_KEY = 'test_secret_operator_key_step52';
  const TEST_READONLY_KEY = 'test_secret_readonly_key_step52';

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

  // 1. Unauthenticated request to /v1/auth/me fails closed with 401 Unauthorized
  await test('1. Unauthenticated request to /v1/auth/me fails closed with 401 Unauthorized', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
    });

    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, false);
    assert.strictEqual(body.error.code, 'UNAUTHORIZED');
  });

  // 2. Invalid API key fails closed with 401 Unauthorized
  await test('2. Invalid Bearer token / API key fails closed with 401 Unauthorized', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: {
        authorization: 'Bearer bad_forged_key_000',
      },
    });

    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, false);
    assert.strictEqual(body.error.code, 'UNAUTHORIZED');
  });

  // 3. Dev headers in production mode are strictly rejected
  await test('3. Dev headers (x-dev-subject, x-dev-scopes) in production are rejected with 401 Unauthorized', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: {
        'x-dev-subject': 'admin_operator',
        'x-dev-scopes': '*',
      },
    });

    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, false);
    assert.strictEqual(body.error.code, 'UNAUTHORIZED');
  });

  // 4. Operator key verifies identity and grants operator permissions via /v1/auth/me
  await test('4. Operator key verifies identity with role OPERATOR and hasOperatorAccess=true', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: {
        authorization: `Bearer ${TEST_OPERATOR_KEY}`,
      },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.data.subject, 'human_operator');
    assert.strictEqual(body.data.role, 'OPERATOR');
    assert.strictEqual(body.data.hasOperatorAccess, true);
    assert.ok(body.data.scopes.includes('approvals:write'));
    assert.ok(body.data.scopes.includes('cycles:write'));
  });

  // 5. ReadOnly key verifies identity with role READONLY and hasOperatorAccess=false
  await test('5. ReadOnly key verifies identity with role READONLY and hasOperatorAccess=false', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: {
        'x-api-key': TEST_READONLY_KEY,
      },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.data.subject, 'readonly_viewer');
    assert.strictEqual(body.data.role, 'READONLY');
    assert.strictEqual(body.data.hasOperatorAccess, false);
  });

  // 6. Admin key verifies identity with role ADMIN, wildcard scope, and hasOperatorAccess=true
  await test('6. Admin key verifies identity with role ADMIN and wildcard scope', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: {
        authorization: `Bearer ${TEST_ADMIN_KEY}`,
      },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.data.subject, 'admin_operator');
    assert.strictEqual(body.data.role, 'ADMIN');
    assert.strictEqual(body.data.hasOperatorAccess, true);
    assert.deepStrictEqual(body.data.scopes, ['*']);
  });

  // 7. Protected API query (GET /v1/approvals) succeeds with operator key
  await test('7. Protected API query (GET /v1/approvals) succeeds with operator key', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/approvals',
      headers: {
        authorization: `Bearer ${TEST_OPERATOR_KEY}`,
      },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, true);
    assert.ok(Array.isArray(body.data));
  });

  // 8. Operator submits draft approval decision through API
  await test('8. Operator submits draft approval decision through API and generates audit trail', async () => {
    const draft = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'POST',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Save 10 hours a week on social automation' },
      body: 'Transform your marketing pipeline with autonomous supervised agents.',
      hashtags: ['automation', 'marketing'],
      visualSuggestions: ['Clean product dashboard interface'],
      payloadHash: 'hash_test_step52_approval_1',
    });

    const approval = await context.repositories.approvals.create({
      draftId: draft.id,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { draftId: draft.id, body: draft.body },
      payloadHash: draft.payloadHash,
      status: 'PENDING',
    });

    const resApprove = await app.inject({
      method: 'POST',
      url: `/v1/approvals/${approval.id}/approve`,
      headers: {
        authorization: `Bearer ${TEST_OPERATOR_KEY}`,
      },
      payload: {
        expectedPayloadHash: draft.payloadHash,
        feedback: 'Approved by human operator via dashboard',
      },
    });

    assert.strictEqual(resApprove.statusCode, 200);
    const body = JSON.parse(resApprove.payload);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.data.status, 'APPROVED');
    assert.strictEqual(body.data.approvedBy, 'human_operator');

    const auditRes = await app.inject({
      method: 'GET',
      url: `/v1/approvals/${approval.id}/audit`,
      headers: {
        authorization: `Bearer ${TEST_OPERATOR_KEY}`,
      },
    });
    assert.strictEqual(auditRes.statusCode, 200);
    const auditData = JSON.parse(auditRes.payload).data;
    assert.ok(
      auditData.some(
        (a: any) =>
          a.newStatus === 'APPROVED' &&
          a.actor === 'HUMAN_OPERATOR' &&
          a.metadata?.reviewerId === 'human_operator'
      )
    );
  });

  // 9. ReadOnly key is rejected with 403 Forbidden on approval decision
  await test('9. ReadOnly key is rejected with 403 Forbidden on approval decision', async () => {
    const draft = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'POST',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Second draft test' },
      body: 'Second draft body content.',
      hashtags: ['test'],
      visualSuggestions: ['Test graphic'],
      payloadHash: 'hash_test_step52_approval_2',
    });

    const approval = await context.repositories.approvals.create({
      draftId: draft.id,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { draftId: draft.id, body: draft.body },
      payloadHash: draft.payloadHash,
      status: 'PENDING',
    });

    const res = await app.inject({
      method: 'POST',
      url: `/v1/approvals/${approval.id}/approve`,
      headers: {
        authorization: `Bearer ${TEST_READONLY_KEY}`,
      },
      payload: {
        expectedPayloadHash: draft.payloadHash,
      },
    });

    assert.strictEqual(res.statusCode, 403);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.success, false);
    assert.strictEqual(body.error.code, 'FORBIDDEN');
  });

  // 10. Cycle launch enforces operator permissions and safety gates
  await test('10. Cycle launch enforces operator permissions and rejects readonly/unauthenticated requests', async () => {
    // Unauthenticated receives 401
    const resUnauth = await app.inject({
      method: 'POST',
      url: '/v1/cycles',
      payload: {
        scope: { targetPlatforms: ['INSTAGRAM'] },
      },
    });
    assert.strictEqual(resUnauth.statusCode, 401);

    // ReadOnly key receives 403
    const resReadOnly = await app.inject({
      method: 'POST',
      url: '/v1/cycles',
      headers: {
        authorization: `Bearer ${TEST_READONLY_KEY}`,
      },
      payload: {
        scope: { targetPlatforms: ['INSTAGRAM'] },
      },
    });
    assert.strictEqual(resReadOnly.statusCode, 403);

    // Operator key starts cycle
    const resOperator = await app.inject({
      method: 'POST',
      url: '/v1/cycles',
      headers: {
        authorization: `Bearer ${TEST_OPERATOR_KEY}`,
      },
      payload: {
        scope: { targetPlatforms: ['INSTAGRAM'] },
      },
    });
    assert.strictEqual(resOperator.statusCode, 201);
    const body = JSON.parse(resOperator.payload);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.data.triggerType, 'MANUAL_OPERATOR');
    assert.ok(
      body.data.state === 'WAITING_FOR_APPROVAL' || body.data.state === 'RUNNING' || body.data.state === 'INITIALIZED',
      `Expected state to be WAITING_FOR_APPROVAL, RUNNING, or INITIALIZED, got: ${body.data.state}`
    );
  });

  console.log(`\nStep 52 API Auth Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}
