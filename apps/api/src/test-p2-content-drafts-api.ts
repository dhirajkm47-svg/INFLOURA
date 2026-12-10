import path from 'node:path';
import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  initializeSchema,
} from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';

/**
 * Focused API Route Test Suite for Working Prototype P2:
 * GET /v1/content-drafts filtering, pagination, RBAC, workspace isolation,
 * GET /v1/content-drafts/:id compatibility, and E2E cycle->drafts listing.
 */
export async function runP2ContentDraftsApiTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const testDir = path.resolve('./.infloura/test-api-db');
  const testDbPath = path.join(testDir, `api-p2-drafts-test-${Date.now()}.db`);

  const dbInstance = createDatabaseClient({
    dbPath: testDbPath,
    wal: true,
  });

  initializeSchema(dbInstance);

  // Seed active Step 70 orchestrator lease required by SqliteCycleRepository.acquireLock
  const expiresIso = new Date(Date.now() + 300_000).toISOString();
  const leaseNowIso = new Date().toISOString();
  dbInstance.sqlite
    .prepare(
      `INSERT INTO worker_process_leases (
        role, owner_instance_id, process_id, hostname,
        lease_epoch, lease_expires_at, created_at, updated_at
      ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)`
    )
    .run(expiresIso, leaseNowIso, leaseNowIso);

  // Seed two isolated workspaces + memberships in workspace_memberships
  const now = new Date().toISOString();
  dbInstance.sqlite
    .prepare(
      `INSERT OR IGNORE INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    )
    .run('ws_alpha', 'user_alpha', 'OPERATOR', now, now);
  dbInstance.sqlite
    .prepare(
      `INSERT OR IGNORE INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    )
    .run('ws_beta', 'user_beta', 'OPERATOR', now, now);

  const context = createApplicationContext({ dbInstance });
  const config = loadConfig({
    INFLOURA_DB_PATH: testDbPath,
    LOG_LEVEL: 'silent',
    NODE_ENV: 'test',
  });

  const app = await buildServer({
    config,
    dbInstance,
    context,
    logger: false,
    autoInitSchema: false,
  });

  const adminHeaders = { 'x-dev-subject': 'operator_p2', 'x-dev-scopes': '*' };
  const alphaHeaders = {
    'x-dev-subject': 'user_alpha',
    'x-dev-scopes': 'content:read,content:write',
    'x-workspace-id': 'ws_alpha',
  };
  const betaHeaders = {
    'x-dev-subject': 'user_beta',
    'x-dev-scopes': 'content:read,content:write',
    'x-workspace-id': 'ws_beta',
  };

  let testsPassed = 0;
  const totalTests = 6;

  try {
    // Test 1: Unauthenticated & Insufficient Scope rejected (401 / 403)
    {
      const res401 = await app.inject({
        method: 'GET',
        url: '/v1/content-drafts',
      });
      assert.equal(res401.statusCode, 401);

      const res403 = await app.inject({
        method: 'GET',
        url: '/v1/content-drafts',
        headers: { 'x-dev-subject': 'guest_reader', 'x-dev-scopes': 'trends:read' },
      });
      assert.equal(res403.statusCode, 403);
      testsPassed++;
    }

    // Test 2: Run full non-InstaFlow P1+P2 CampaignBrief cycle via POST /v1/cycles -> list via GET /v1/content-drafts?cycleId=...
    let cycleId = '';
    let firstDraftId = '';
    {
      const createRes = await app.inject({
        method: 'POST',
        url: '/v1/cycles',
        headers: adminHeaders,
        payload: {
          triggerType: 'MANUAL_OPERATOR',
          idempotencyKey: 'idem_p2_e2e_api_cycle_01',
          brief: {
            businessName: 'Nimbus Payroll',
            productSummary: 'Automated contractor payouts with clear compliance invoices',
            targetAudience: 'Remote engineering and finance leads',
            marketingObjective: 'Generate qualified product demos',
            platforms: ['INSTAGRAM', 'LINKEDIN'],
            desiredFormats: ['CAROUSEL_OUTLINE', 'POST'],
            brandVoice: 'Authoritative, transparent, concise',
            keyConstraints: ['No instant settlement guarantees'],
          },
        },
      });
      assert.equal(createRes.statusCode, 201);
      const createdCycle = createRes.json().data;
      cycleId = createdCycle.id;
      assert.equal(createdCycle.state, 'WAITING_FOR_APPROVAL');
      // Supported combinations for [INSTAGRAM, LINKEDIN] x [CAROUSEL_OUTLINE, POST]:
      // IG+CAROUSEL_OUTLINE, LI+CAROUSEL_OUTLINE, LI+POST => 3 drafts
      assert.equal(createdCycle.generatedContentDraftIds.length, 3);
      assert.equal(createdCycle.outboxMessageIds.length, 0);

      const listRes = await app.inject({
        method: 'GET',
        url: `/v1/content-drafts?cycleId=${cycleId}`,
        headers: adminHeaders,
      });
      assert.equal(listRes.statusCode, 200);
      const drafts = listRes.json().data as any[];
      assert.equal(drafts.length, 3);
      assert.ok(drafts.every((d) => d.cycleId === cycleId && d.title.includes('Nimbus Payroll')));
      firstDraftId = drafts[0]!.id;
      testsPassed++;
    }

    // Test 3: Filter by platform, format, status + pagination (limit/offset) + Zod query validation (400)
    {
      const liPostRes = await app.inject({
        method: 'GET',
        url: `/v1/content-drafts?cycleId=${cycleId}&platform=LINKEDIN&format=POST&status=PENDING_APPROVAL`,
        headers: adminHeaders,
      });
      assert.equal(liPostRes.statusCode, 200);
      const liPosts = liPostRes.json().data as any[];
      assert.equal(liPosts.length, 1);
      assert.equal(liPosts[0].platform, 'LINKEDIN');
      assert.equal(liPosts[0].format, 'POST');
      assert.ok(Array.isArray(liPosts[0].structuredContent?.bulletTakeaways));

      // Pagination page 1 & page 2
      const page1 = await app.inject({
        method: 'GET',
        url: `/v1/content-drafts?cycleId=${cycleId}&limit=2&offset=0`,
        headers: adminHeaders,
      });
      const page2 = await app.inject({
        method: 'GET',
        url: `/v1/content-drafts?cycleId=${cycleId}&limit=2&offset=2`,
        headers: adminHeaders,
      });
      assert.equal(page1.statusCode, 200);
      assert.equal(page2.statusCode, 200);
      assert.equal(page1.json().data.length, 2);
      assert.equal(page2.json().data.length, 1);

      // Invalid query param rejected with 400
      const badQueryRes = await app.inject({
        method: 'GET',
        url: '/v1/content-drafts?platform=INVALID_PLATFORM',
        headers: adminHeaders,
      });
      assert.equal(badQueryRes.statusCode, 400);
      testsPassed++;
    }

    // Test 4: Workspace isolation across POST + GET /v1/content-drafts
    {
      // Alpha creates a workspace-scoped draft
      const postAlpha = await app.inject({
        method: 'POST',
        url: '/v1/content-drafts',
        headers: alphaHeaders,
        payload: {
          platform: 'LINKEDIN',
          format: 'POST',
          status: 'DRAFT',
          title: 'Alpha Private Draft',
          hook: { hookText: 'Alpha Hook' },
          body: 'Alpha confidential workspace body copy.',
          hashtags: ['#alpha'],
          visualSuggestions: [],
          payloadHash: 'hash_ws_alpha_01',
        },
      });
      assert.equal(postAlpha.statusCode, 201);
      const alphaDraftId = postAlpha.json().data.id;

      // Beta creates its own workspace-scoped draft
      const postBeta = await app.inject({
        method: 'POST',
        url: '/v1/content-drafts',
        headers: betaHeaders,
        payload: {
          platform: 'LINKEDIN',
          format: 'POST',
          status: 'DRAFT',
          title: 'Beta Private Draft',
          hook: { hookText: 'Beta Hook' },
          body: 'Beta confidential workspace body copy.',
          hashtags: ['#beta'],
          visualSuggestions: [],
          payloadHash: 'hash_ws_beta_01',
        },
      });
      assert.equal(postBeta.statusCode, 201);
      const betaDraftId = postBeta.json().data.id;

      // Alpha listing sees ONLY Alpha draft (neither Beta nor unscoped cycle drafts)
      const listAlpha = await app.inject({
        method: 'GET',
        url: '/v1/content-drafts',
        headers: alphaHeaders,
      });
      assert.equal(listAlpha.statusCode, 200);
      const alphaItems = listAlpha.json().data as any[];
      assert.equal(alphaItems.length, 1);
      assert.equal(alphaItems[0].id, alphaDraftId);
      assert.equal(alphaItems[0].workspaceId, 'ws_alpha');

      // Beta listing cannot spoof x-workspace-id=ws_alpha -> 403 Forbidden
      const crossWsAttempt = await app.inject({
        method: 'GET',
        url: '/v1/content-drafts',
        headers: {
          'x-dev-subject': 'user_beta',
          'x-dev-scopes': 'content:read',
          'x-workspace-id': 'ws_alpha',
        },
      });
      assert.equal(crossWsAttempt.statusCode, 403);

      // Unscoped operator listing NEVER leaks workspace-scoped drafts (sees ONLY workspaceId === null)
      const unscopedList = await app.inject({
        method: 'GET',
        url: '/v1/content-drafts',
        headers: adminHeaders,
      });
      assert.equal(unscopedList.statusCode, 200);
      const unscopedIds = (unscopedList.json().data as any[]).map((d) => d.id);
      assert.equal(unscopedIds.includes(alphaDraftId), false);
      assert.equal(unscopedIds.includes(betaDraftId), false);
      testsPassed++;
    }

    // Test 5: GET /v1/content-drafts/:id remains backward-compatible and returns full P2 fields
    {
      const getOneRes = await app.inject({
        method: 'GET',
        url: `/v1/content-drafts/${firstDraftId}`,
        headers: adminHeaders,
      });
      assert.equal(getOneRes.statusCode, 200);
      const draft = getOneRes.json().data;
      assert.equal(draft.id, firstDraftId);
      assert.equal(draft.cycleId, cycleId);
      assert.ok(draft.structuredContent);
      testsPassed++;
    }

    // Test 6: Empty x-workspace-id header returns 400
    {
      const badWsHeaderRes = await app.inject({
        method: 'GET',
        url: '/v1/content-drafts',
        headers: {
          'x-dev-subject': 'user_alpha',
          'x-dev-scopes': 'content:read',
          'x-workspace-id': '   ',
        },
      });
      assert.equal(badWsHeaderRes.statusCode, 400);
      testsPassed++;
    }
  } finally {
    await app.close();
  }

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}

if (
  process.argv[1]?.endsWith('test-p2-content-drafts-api.ts') ||
  process.argv[1]?.endsWith('test-p2-content-drafts-api.js')
) {
  runP2ContentDraftsApiTests()
    .then((result) => {
      console.log('P2 Content Drafts API Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('P2 Content Drafts API Tests FAILED:', err);
      process.exit(1);
    });
}
