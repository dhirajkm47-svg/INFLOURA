import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import {
  ApiKeyAuthenticator,
  DemoReadOnlyAuthenticator,
  requireAuth,
  type IAuthenticator,
} from './security/index.js';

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

  const TEST_READONLY_KEY = 'test_secret_readonly_key_demo_suite';
  const TEST_ADMIN_KEY = 'test_secret_admin_key_demo_suite';

  const authenticator = new ApiKeyAuthenticator({
    adminKey: TEST_ADMIN_KEY,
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
    dbInstance,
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
    dbInstance,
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
      '/v1/scheduler/schedules',
      '/v1/health',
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

    const nonPostMutations = [
      {
        name: 'content draft patch',
        method: 'PATCH' as const,
        url: '/v1/content-drafts/draft_demo_1',
        payload: { caption: 'edited caption' },
      },
      {
        name: 'video project edl put',
        method: 'PUT' as const,
        url: '/v1/video-projects/proj_demo_1/edl',
        payload: {},
      },
      {
        name: 'media asset delete',
        method: 'DELETE' as const,
        url: '/v1/media-assets/asset_demo_1',
      },
      {
        name: 'scheduler patch',
        method: 'PATCH' as const,
        url: '/v1/scheduler/schedules/sched_demo_1',
        payload: { enabled: false },
      },
    ];

    for (const req of nonPostMutations) {
      const res = await demoApp.inject({
        method: req.method,
        url: req.url,
        ...(req.payload !== undefined ? { payload: req.payload } : {}),
      });
      assert.strictEqual(
        res.statusCode,
        403,
        `Expected 403 FORBIDDEN for demo ${req.method} "${req.name}" (${req.url}), got ${res.statusCode}`
      );
      const body = JSON.parse(res.payload);
      assert.strictEqual(body.error.code, 'FORBIDDEN');
    }
  });

  await test('4. Demo mode denies worker/social routes (403) while valid API keys retain access and forged keys return 401', async () => {
    for (const url of [
      '/v1/worker/status',
      '/v1/social/accounts?workspaceId=default',
      '/v1/social/accounts/acc_1/reconciliations?workspaceId=default',
    ]) {
      const anonRes = await demoApp.inject({ method: 'GET', url });
      assert.strictEqual(anonRes.statusCode, 403, `Expected 403 FORBIDDEN for anonymous demo GET ${url}, got ${anonRes.statusCode}`);
      const anonBody = JSON.parse(anonRes.payload);
      assert.strictEqual(anonBody.error.code, 'FORBIDDEN');

      const forgedRes = await demoApp.inject({
        method: 'GET',
        url,
        headers: { 'x-api-key': 'bad_forged_key_worker_social' },
      });
      assert.strictEqual(forgedRes.statusCode, 401, `Expected 401 UNAUTHORIZED for forged key on ${url}, got ${forgedRes.statusCode}`);
    }

    // ReadOnly API key includes worker:read (retains worker status access) but excludes social:read (denied on social routes)
    const roWorkerRes = await demoApp.inject({
      method: 'GET',
      url: '/v1/worker/status',
      headers: { 'x-api-key': TEST_READONLY_KEY },
    });
    assert.strictEqual(roWorkerRes.statusCode, 200);

    const roSocialRes = await demoApp.inject({
      method: 'GET',
      url: '/v1/social/accounts?workspaceId=default',
      headers: { 'x-api-key': TEST_READONLY_KEY },
    });
    assert.strictEqual(roSocialRes.statusCode, 403);

    // Admin API key retains access to both worker and social read routes
    const adminWorkerRes = await demoApp.inject({
      method: 'GET',
      url: '/v1/worker/status',
      headers: { 'x-api-key': TEST_ADMIN_KEY },
    });
    assert.strictEqual(adminWorkerRes.statusCode, 200);

    const adminAccountsRes = await demoApp.inject({
      method: 'GET',
      url: '/v1/social/accounts?workspaceId=default',
      headers: { 'x-api-key': TEST_ADMIN_KEY },
    });
    assert.strictEqual(adminAccountsRes.statusCode, 200);

    const adminReconRes = await demoApp.inject({
      method: 'GET',
      url: '/v1/social/accounts/acc_1/reconciliations?workspaceId=default',
      headers: { 'x-api-key': TEST_ADMIN_KEY },
    });
    assert.strictEqual(adminReconRes.statusCode, 404);
    assert.strictEqual(JSON.parse(adminReconRes.payload).error.code, 'SOCIAL_ACCOUNT_NOT_FOUND');

    // Explicit scoped API_KEY principal with exact worker:read + social:read retains access
    const scopedReaderAuth: IAuthenticator = {
      name: 'ScopedReaderTestAuthenticator',
      async authenticate(request) {
        const key = request.headers['x-api-key'];
        if (key === 'scoped_worker_social_reader_key') {
          return {
            subject: 'scoped_worker_social_reader',
            authMethod: 'API_KEY',
            scopes: ['worker:read', 'social:read'],
          };
        }
        return null;
      },
    };

    const scopedApp = await buildServer({
      config: {
        NODE_ENV: 'production',
        PORT: 0,
        HOST: '127.0.0.1',
        INFLOURA_DB_PATH: ':memory:',
        LOG_LEVEL: 'silent',
        INFLOURA_DEMO_READONLY_ACCESS_ENABLED: true,
      },
      context,
      dbInstance,
      authenticator: scopedReaderAuth,
      autoInitSchema: false,
    });

    try {
      const scopedWorker = await scopedApp.inject({
        method: 'GET',
        url: '/v1/worker/status',
        headers: { 'x-api-key': 'scoped_worker_social_reader_key' },
      });
      assert.strictEqual(scopedWorker.statusCode, 200);

      const scopedSocial = await scopedApp.inject({
        method: 'GET',
        url: '/v1/social/accounts?workspaceId=default',
        headers: { 'x-api-key': 'scoped_worker_social_reader_key' },
      });
      assert.strictEqual(scopedSocial.statusCode, 200);

      const scopedRecon = await scopedApp.inject({
        method: 'GET',
        url: '/v1/social/accounts/acc_1/reconciliations?workspaceId=default',
        headers: { 'x-api-key': 'scoped_worker_social_reader_key' },
      });
      assert.strictEqual(scopedRecon.statusCode, 404);
      assert.strictEqual(JSON.parse(scopedRecon.payload).error.code, 'SOCIAL_ACCOUNT_NOT_FOUND');
    } finally {
      await scopedApp.close();
    }
  });

  await test('5. Demo mode allows only exact POST /v1/media/reels/:filename/ticket with content:read and denies other non-GET routes', async () => {
    // Real server: POST /v1/media/reels/:filename/ticket passes requireAuth (reaches handler -> 404 NOT_FOUND, not 403/401)
    const realTicketRes = await demoApp.inject({
      method: 'POST',
      url: '/v1/media/reels/ast_reel_demo.mp4/ticket',
    });
    assert.strictEqual(
      realTicketRes.statusCode,
      404,
      `Expected POST /v1/media/reels/:filename/ticket to pass requireAuth and return 404 for absent asset, got ${realTicketRes.statusCode}`
    );
    assert.strictEqual(JSON.parse(realTicketRes.payload).error.code, 'NOT_FOUND');

    // Explicit Fastify 5 routeOptions.url verification:
    // - exact POST /v1/media/reels/:filename/ticket with ['content:read'] succeeds (200)
    // - any other POST route even with ['content:read'] fails closed (403)
    // - PUT/PATCH/DELETE even on /v1/media/reels/:filename/ticket with ['content:read'] fail closed (403)
    const demoOnlyAuth = new DemoReadOnlyAuthenticator({ enabled: true });
    const guardApp = Fastify({ logger: false });

    await guardApp.register(
      async (v1) => {
        v1.post(
          '/media/reels/:filename/ticket',
          { preValidation: requireAuth(demoOnlyAuth, ['content:read']) },
          async (request) => ({
            success: true,
            routeUrl: request.routeOptions?.url ?? null,
          })
        );

        v1.post(
          '/media/other-content-read-only',
          { preValidation: requireAuth(demoOnlyAuth, ['content:read']) },
          async () => ({ success: true })
        );

        for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
          v1.route({
            method,
            url: '/media/reels/:filename/ticket',
            preValidation: requireAuth(demoOnlyAuth, ['content:read']),
            handler: async () => ({ success: true }),
          });
        }
      },
      { prefix: '/v1' }
    );

    try {
      const allowedTicket = await guardApp.inject({
        method: 'POST',
        url: '/v1/media/reels/ast_reel_demo.mp4/ticket',
      });
      assert.strictEqual(allowedTicket.statusCode, 200);
      assert.strictEqual(
        JSON.parse(allowedTicket.payload).routeUrl,
        '/v1/media/reels/:filename/ticket'
      );

      const deniedOtherPost = await guardApp.inject({
        method: 'POST',
        url: '/v1/media/other-content-read-only',
      });
      assert.strictEqual(deniedOtherPost.statusCode, 403);
      assert.strictEqual(JSON.parse(deniedOtherPost.payload).error.code, 'FORBIDDEN');

      for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
        const deniedMethod = await guardApp.inject({
          method,
          url: '/v1/media/reels/ast_reel_demo.mp4/ticket',
        });
        assert.strictEqual(
          deniedMethod.statusCode,
          403,
          `Expected 403 FORBIDDEN for ${method} /v1/media/reels/:filename/ticket, got ${deniedMethod.statusCode}`
        );
        assert.strictEqual(JSON.parse(deniedMethod.payload).error.code, 'FORBIDDEN');
      }
    } finally {
      await guardApp.close();
    }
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
