import path from 'node:path';
import assert from 'node:assert/strict';
import {
  CampaignBriefSchema,
  DryRunExportArtifactSchema,
  type CampaignBrief,
} from '@infloura/schemas';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';

function createApiTestBrief(): CampaignBrief {
  return CampaignBriefSchema.parse({
    businessName: 'HarvestRoast Coffee',
    productSummary: 'Small-batch light roast subscription for pour-over brewers.',
    targetAudience: 'Home pour-over coffee drinkers looking for fresh single-origin beans',
    marketingObjective: 'Showcase roast clarity and brew recipe guide without discounts',
    platforms: ['INSTAGRAM', 'LINKEDIN'],
    desiredFormats: ['SHORT_VIDEO_SCRIPT', 'POST'],
    brandVoice: 'Warm, transparent, craft-focused',
    keyConstraints: ['Do not invent customer testimonials', 'No guaranteed ranking claims'],
  });
}

function seedWorkspaces(sqlite: any) {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    )
    .run('ws_alpha', 'user_alpha', 'OPERATOR', now, now);
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    )
    .run('ws_beta', 'user_beta', 'OPERATOR', now, now);
}

export async function runP3ApprovalWorkflowApiTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const testDir = path.resolve('./.infloura/test-api-db');
  const testDbPath = path.join(testDir, `api-p3-workflow-${Date.now()}.db`);

  const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
  initializeSchema(dbInstance);

  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + 300_000).toISOString();
  dbInstance.sqlite
    .prepare(
      `INSERT INTO worker_process_leases (
        role, owner_instance_id, process_id, hostname,
        lease_epoch, lease_expires_at, created_at, updated_at
      ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)`
    )
    .run(expiresIso, nowIso, nowIso);
  seedWorkspaces(dbInstance.sqlite);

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

  const alphaHeaders = {
    'x-dev-subject': 'user_alpha',
    'x-dev-scopes': 'cycles:read,cycles:write,content:read,content:write,approvals:read,approvals:write',
    'x-workspace-id': 'ws_alpha',
  };
  const betaHeaders = {
    'x-dev-subject': 'user_beta',
    'x-dev-scopes': 'cycles:read,cycles:write,content:read,content:write,approvals:read,approvals:write',
    'x-workspace-id': 'ws_beta',
  };
  const adminNoWsHeaders = {
    'x-dev-subject': 'admin_operator',
    'x-dev-scopes': '*',
  };

  let testsPassed = 0;
  const totalTests = 16;

  try {
    // Test 1: Auth, RBAC, and Agent Self-Approval blocks
    {
      const unauthStatus = await app.inject({ method: 'GET', url: '/v1/cycles/nonexistent/status' });
      assert.equal(unauthStatus.statusCode, 401);

      const forbiddenPatch = await app.inject({
        method: 'PATCH',
        url: '/v1/content-drafts/nonexistent',
        headers: { 'x-dev-subject': 'reader_only', 'x-dev-scopes': 'content:read' },
        payload: { title: 'Blocked' },
      });
      assert.equal(forbiddenPatch.statusCode, 403);

      const agentApprove = await app.inject({
        method: 'POST',
        url: '/v1/approvals/appr_missing/approve',
        headers: { 'x-dev-subject': 'agent:content_bot', 'x-dev-scopes': 'approvals:write' },
        payload: { expectedPayloadHash: 'abc' },
      });
      assert.equal(agentApprove.statusCode, 403);
      testsPassed++;
    }

    // Test 2: Start DRY_RUN_EXPORT multi-draft campaign & inspect GET /v1/cycles/:id/status bundle
    let cycle1Id = '';
    let draft1Id = '';
    let draft2Id = '';
    let appr1Id = '';
    let appr2Id = '';
    let appr1Hash = '';
    let appr2Hash = '';
    {
      const startRes = await app.inject({
        method: 'POST',
        url: '/v1/cycles',
        headers: alphaHeaders,
        payload: {
          triggerType: 'MANUAL_OPERATOR',
          scope: { channel: 'INSTAGRAM' },
          brief: createApiTestBrief(),
          campaignExecutionMode: 'DRY_RUN_EXPORT',
          idempotencyKey: 'idem_p3_api_c1',
          correlationId: 'corr_p3_api_c1',
        },
      });
      assert.equal(startRes.statusCode, 201);
      const started = JSON.parse(startRes.payload).data;
      cycle1Id = started.id;
      assert.equal(started.state, 'WAITING_FOR_APPROVAL');
      assert.equal(started.metadata.executionMode, 'DRY_RUN_EXPORT');

      const statusRes = await app.inject({
        method: 'GET',
        url: `/v1/cycles/${cycle1Id}/status`,
        headers: alphaHeaders,
      });
      assert.equal(statusRes.statusCode, 200);
      const bundle = JSON.parse(statusRes.payload).data;
      assert.equal(bundle.cycle.id, cycle1Id);
      assert.equal(bundle.campaignBrief.businessName, 'HarvestRoast Coffee');
      assert.equal(bundle.executionMode, 'DRY_RUN_EXPORT');
      assert.ok(bundle.intelligence);
      assert.ok(bundle.strategy);
      assert.equal(bundle.drafts.length, 2);
      assert.equal(bundle.approvals.length, 2);
      assert.equal(bundle.dryRunResult, null);

      draft1Id = bundle.drafts[0].id;
      draft2Id = bundle.drafts[1].id;
      const a1 = bundle.approvals.find((a: any) => a.draftId === draft1Id);
      const a2 = bundle.approvals.find((a: any) => a.draftId === draft2Id);
      appr1Id = a1.id;
      appr2Id = a2.id;
      appr1Hash = a1.payloadHash;
      appr2Hash = a2.payloadHash;
      testsPassed++;
    }

    // Test 3: 404 on unknown cycle & honest nulls when optional artifacts do not exist
    {
      const notFoundRes = await app.inject({
        method: 'GET',
        url: '/v1/cycles/cycle_does_not_exist_999/status',
        headers: adminNoWsHeaders,
      });
      assert.equal(notFoundRes.statusCode, 404);

      const bareCycle = await context.repositories.cycles.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        scope: { channel: 'INSTAGRAM' },
        correlationId: 'corr_bare_null_check',
        idempotencyKey: 'idem_bare_null_check',
        state: 'CREATED',
        currentStage: 'RESEARCH',
        metadata: {},
      });
      const bareStatus = await app.inject({
        method: 'GET',
        url: `/v1/cycles/${bareCycle.id}/status`,
        headers: adminNoWsHeaders,
      });
      assert.equal(bareStatus.statusCode, 200);
      const bareBundle = JSON.parse(bareStatus.payload).data;
      assert.equal(bareBundle.campaignBrief, null);
      assert.equal(bareBundle.intelligence, null);
      assert.equal(bareBundle.strategy, null);
      assert.equal(bareBundle.dryRunResult, null);
      assert.deepEqual(bareBundle.drafts, []);
      testsPassed++;
    }

    // Test 4: Strict workspace isolation across status, draft PATCH, approve, and reject
    {
      const betaGet = await app.inject({
        method: 'GET',
        url: `/v1/cycles/${cycle1Id}/status`,
        headers: betaHeaders,
      });
      assert.equal(betaGet.statusCode, 403);

      const betaPatch = await app.inject({
        method: 'PATCH',
        url: `/v1/content-drafts/${draft1Id}`,
        headers: betaHeaders,
        payload: { title: 'Cross-Tenant Tamper' },
      });
      assert.equal(betaPatch.statusCode, 403);

      const betaApprove = await app.inject({
        method: 'POST',
        url: `/v1/approvals/${appr1Id}/approve`,
        headers: betaHeaders,
        payload: { expectedPayloadHash: appr1Hash },
      });
      assert.equal(betaApprove.statusCode, 403);

      const betaReject = await app.inject({
        method: 'POST',
        url: `/v1/approvals/${appr1Id}/reject`,
        headers: betaHeaders,
        payload: { expectedPayloadHash: appr1Hash },
      });
      assert.equal(betaReject.statusCode, 403);
      testsPassed++;
    }

    // Test 5: PATCH validation rejects bad structuredContent & unsafe claims without mutating DB
    {
      const badBodyRes = await app.inject({
        method: 'PATCH',
        url: `/v1/content-drafts/${draft1Id}`,
        headers: alphaHeaders,
        payload: {},
      });
      assert.equal(badBodyRes.statusCode, 400);

      const badStructuredRes = await app.inject({
        method: 'PATCH',
        url: `/v1/content-drafts/${draft1Id}`,
        headers: alphaHeaders,
        payload: { structuredContent: { beats: 'not-an-array' } },
      });
      assert.equal(badStructuredRes.statusCode, 400);

      const unsafeClaimRes = await app.inject({
        method: 'PATCH',
        url: `/v1/content-drafts/${draft1Id}`,
        headers: alphaHeaders,
        payload: { body: 'Our beans deliver guaranteed results and we are the #1 platform.' },
      });
      assert.equal(unsafeClaimRes.statusCode, 400);
      assert.equal(JSON.parse(unsafeClaimRes.payload).error.code, 'CLAIM_SAFETY_VIOLATION');

      const intact = await context.repositories.drafts.getById(draft1Id);
      assert.equal(intact?.payloadHash, appr1Hash);
      testsPassed++;
    }

    // Test 6: PATCH atomically updates draft, refreshes canonical hash, invalidates stale hash, appends audit
    let newAppr1Hash = '';
    {
      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/v1/content-drafts/${draft1Id}`,
        headers: alphaHeaders,
        payload: {
          title: 'Single-Origin Morning Pour Guide',
          content: 'Rinse your paper filter first, then pulse-pour at 93C for balanced sweetness.',
          caption: 'Clarity starts with bloom timing and clean water chemistry.',
          hook: 'Why most home pour-overs taste muted in the cup',
          callToAction: 'Save this recipe for tomorrow morning.',
          hashtags: ['#pourover', '#specialtycoffee'],
          visualSuggestions: ['Top-down goose-neck kettle bloom shot'],
        },
      });
      assert.equal(patchRes.statusCode, 200);
      const patchData = JSON.parse(patchRes.payload).data;
      newAppr1Hash = patchData.draft.payloadHash;
      assert.notEqual(newAppr1Hash, appr1Hash);
      assert.equal(patchData.updatedApprovals[0].payloadHash, newAppr1Hash);
      assert.equal(patchData.auditEntries[0].metadata.action, 'DRAFT_EDITED');

      // Stale hash attempt fails with 400 HASH_MISMATCH
      const staleApprove = await app.inject({
        method: 'POST',
        url: `/v1/approvals/${appr1Id}/approve`,
        headers: alphaHeaders,
        payload: { expectedPayloadHash: appr1Hash },
      });
      assert.equal(staleApprove.statusCode, 400);
      testsPassed++;
    }

    // Test 7: Approving 1 of 2 drafts updates draft1 + approval1, keeps cycle WAITING_FOR_APPROVAL
    {
      const approve1Res = await app.inject({
        method: 'POST',
        url: `/v1/approvals/${appr1Id}/approve`,
        headers: alphaHeaders,
        payload: { expectedPayloadHash: newAppr1Hash, feedback: 'Looks great' },
      });
      assert.equal(approve1Res.statusCode, 200);
      assert.equal(JSON.parse(approve1Res.payload).data.status, 'APPROVED');

      const draft1After = await context.repositories.drafts.getById(draft1Id);
      assert.equal(draft1After?.status, 'APPROVED');

      const statusMid = await app.inject({
        method: 'GET',
        url: `/v1/cycles/${cycle1Id}/status`,
        headers: alphaHeaders,
      });
      const midBundle = JSON.parse(statusMid.payload).data;
      assert.equal(midBundle.cycle.state, 'WAITING_FOR_APPROVAL');
      assert.equal(midBundle.dryRunResult, null);
      testsPassed++;
    }

    // Test 8: Duplicate / concurrent approve calls conflict safely (only one 200; duplicate 409)
    {
      const dupApprove = await app.inject({
        method: 'POST',
        url: `/v1/approvals/${appr1Id}/approve`,
        headers: alphaHeaders,
        payload: { expectedPayloadHash: newAppr1Hash },
      });
      assert.equal(dupApprove.statusCode, 409);

      const [rA, rB] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/v1/approvals/${appr2Id}/approve`,
          headers: alphaHeaders,
          payload: { expectedPayloadHash: appr2Hash, feedback: 'First race' },
        }),
        app.inject({
          method: 'POST',
          url: `/v1/approvals/${appr2Id}/approve`,
          headers: alphaHeaders,
          payload: { expectedPayloadHash: appr2Hash, feedback: 'Second race' },
        }),
      ]);
      const codes = [rA.statusCode, rB.statusCode].sort();
      assert.deepEqual(codes, [200, 409]);
      testsPassed++;
    }

    // Test 9: After all approvals pass, DRY_RUN_EXPORT completed cleanly + 0 outbox rows + 409 on immutable draft edit
    {
      const statusDone = await app.inject({
        method: 'GET',
        url: `/v1/cycles/${cycle1Id}/status`,
        headers: alphaHeaders,
      });
      assert.equal(statusDone.statusCode, 200);
      const doneBundle = JSON.parse(statusDone.payload).data;
      assert.equal(doneBundle.cycle.state, 'COMPLETED');
      assert.ok(doneBundle.dryRunResult);
      assert.equal(doneBundle.dryRunResult.mode, 'DRY_RUN_EXPORT');
      assert.equal(doneBundle.dryRunResult.publishedCount, 0);
      assert.equal(doneBundle.dryRunResult.outboxEnqueuedCount, 0);
      assert.equal(doneBundle.dryRunResult.approvedDraftCount, 2);

      const outboxEvents = await context.repositories.outbox.list();
      assert.equal(outboxEvents.length, 0);

      const editApprovedRes = await app.inject({
        method: 'PATCH',
        url: `/v1/content-drafts/${draft1Id}`,
        headers: alphaHeaders,
        payload: { title: 'Post-Approval Edit Must Conflict' },
      });
      assert.equal(editApprovedRes.statusCode, 409);
      testsPassed++;
    }

    // Test 10: Rejection -> PAUSED -> Edit rejected draft re-opens fresh PENDING approval -> Re-approve completes
    {
      const c2Res = await app.inject({
        method: 'POST',
        url: '/v1/cycles',
        headers: alphaHeaders,
        payload: {
          triggerType: 'MANUAL_OPERATOR',
          scope: { channel: 'INSTAGRAM' },
          brief: createApiTestBrief(),
          campaignExecutionMode: 'DRY_RUN_EXPORT',
          idempotencyKey: 'idem_p3_api_c2',
          correlationId: 'corr_p3_api_c2',
        },
      });
      assert.equal(c2Res.statusCode, 201);
      const c2Id = JSON.parse(c2Res.payload).data.id;

      const s2Res = await app.inject({
        method: 'GET',
        url: `/v1/cycles/${c2Id}/status`,
        headers: alphaHeaders,
      });
      const b2 = JSON.parse(s2Res.payload).data;
      const a1 = b2.approvals[0];
      const a2 = b2.approvals[1];

      // Approve first, reject second
      const ok1 = await app.inject({
        method: 'POST',
        url: `/v1/approvals/${a1.id}/approve`,
        headers: alphaHeaders,
        payload: { expectedPayloadHash: a1.payloadHash },
      });
      assert.equal(ok1.statusCode, 200);

      const rej2 = await app.inject({
        method: 'POST',
        url: `/v1/approvals/${a2.id}/reject`,
        headers: alphaHeaders,
        payload: {
          expectedPayloadHash: a2.payloadHash,
          feedback: 'Too generic — emphasize grind size',
          feedbackCategory: 'BRAND_VOICE_CONCERN',
        },
      });
      assert.equal(rej2.statusCode, 200);
      assert.equal(JSON.parse(rej2.payload).data.status, 'REJECTED');

      const pausedCheck = await app.inject({
        method: 'GET',
        url: `/v1/cycles/${c2Id}/status`,
        headers: alphaHeaders,
      });
      const pausedBundle = JSON.parse(pausedCheck.payload).data;
      assert.equal(pausedBundle.cycle.state, 'PAUSED');
      assert.equal(pausedBundle.dryRunResult, null);

      // Edit the REJECTED draft -> supersedes old rejection & opens fresh PENDING approval + restores WAITING_FOR_APPROVAL
      const fixRes = await app.inject({
        method: 'PATCH',
        url: `/v1/content-drafts/${a2.draftId}`,
        headers: alphaHeaders,
        payload: { body: 'Dial a medium-fine grind setting and keep water steady at 93C.' },
      });
      assert.equal(fixRes.statusCode, 200);
      const fixData = JSON.parse(fixRes.payload).data;
      assert.ok(fixData.createdApproval);
      assert.equal(fixData.createdApproval.status, 'PENDING');
      assert.notEqual(fixData.createdApproval.id, a2.id);

      // Approve new approval -> campaign completes
      const reApprove = await app.inject({
        method: 'POST',
        url: `/v1/approvals/${fixData.createdApproval.id}/approve`,
        headers: alphaHeaders,
        payload: { expectedPayloadHash: fixData.createdApproval.payloadHash },
      });
      assert.equal(reApprove.statusCode, 200);

      const c2Done = await app.inject({
        method: 'GET',
        url: `/v1/cycles/${c2Id}/status`,
        headers: alphaHeaders,
      });
      assert.equal(JSON.parse(c2Done.payload).data.cycle.state, 'COMPLETED');
      testsPassed++;
    }

    // Test 11: Rejecting draft 1 while draft 2 is pending prevents approving draft 2 from completing
    {
      const c3Res = await app.inject({
        method: 'POST',
        url: '/v1/cycles',
        headers: alphaHeaders,
        payload: {
          triggerType: 'MANUAL_OPERATOR',
          scope: { channel: 'INSTAGRAM' },
          brief: createApiTestBrief(),
          campaignExecutionMode: 'DRY_RUN_EXPORT',
          idempotencyKey: 'idem_p3_api_c3',
          correlationId: 'corr_p3_api_c3',
        },
      });
      const c3Id = JSON.parse(c3Res.payload).data.id;
      const b3 = JSON.parse(
        (await app.inject({ method: 'GET', url: `/v1/cycles/${c3Id}/status`, headers: alphaHeaders })).payload
      ).data;

      await app.inject({
        method: 'POST',
        url: `/v1/approvals/${b3.approvals[0].id}/reject`,
        headers: alphaHeaders,
        payload: { expectedPayloadHash: b3.approvals[0].payloadHash, feedback: 'Needs rewrite' },
      });

      // Still 1 pending, so cycle waits cleanly
      const mid3 = JSON.parse(
        (await app.inject({ method: 'GET', url: `/v1/cycles/${c3Id}/status`, headers: alphaHeaders })).payload
      ).data;
      assert.equal(mid3.cycle.state, 'WAITING_FOR_APPROVAL');

      // Approve second -> sees rejectedCount === 1 -> PAUSED instead of RUNNING/COMPLETED
      await app.inject({
        method: 'POST',
        url: `/v1/approvals/${b3.approvals[1].id}/approve`,
        headers: alphaHeaders,
        payload: { expectedPayloadHash: b3.approvals[1].payloadHash },
      });

      const after3 = JSON.parse(
        (await app.inject({ method: 'GET', url: `/v1/cycles/${c3Id}/status`, headers: alphaHeaders })).payload
      ).data;
      assert.equal(after3.cycle.state, 'PAUSED');
      assert.equal(after3.dryRunResult, null);
      testsPassed++;
    }

    // Test 12: Reload durability check across fresh server & database client instance + canonical dryRunResult validation
    {
      await app.close();
      dbInstance.sqlite.close();

      const reloadedDb = createDatabaseClient({ dbPath: testDbPath, wal: true });
      const reloadedCtx = createApplicationContext({ dbInstance: reloadedDb });
      const reloadedApp = await buildServer({
        config,
        dbInstance: reloadedDb,
        context: reloadedCtx,
        logger: false,
        autoInitSchema: false,
      });

      try {
        const reloadRes = await reloadedApp.inject({
          method: 'GET',
          url: `/v1/cycles/${cycle1Id}/status`,
          headers: alphaHeaders,
        });
        assert.equal(reloadRes.statusCode, 200);
        const reloadedBundle = JSON.parse(reloadRes.payload).data;
        assert.equal(reloadedBundle.cycle.state, 'COMPLETED');
        assert.equal(reloadedBundle.drafts.length, 2);
        assert.ok(reloadedBundle.approvalAuditHistory.length >= 3);
        assert.ok(
          reloadedBundle.approvalAuditHistory.some((a: any) => a.metadata?.action === 'DRAFT_EDITED')
        );
        const validatedDryRun = DryRunExportArtifactSchema.parse(reloadedBundle.dryRunResult);
        assert.equal(validatedDryRun.mode, 'DRY_RUN_EXPORT');
        assert.equal(validatedDryRun.externalPublishingDisabled, true);
        assert.equal(validatedDryRun.outboxDispatched, false);
        assert.equal(validatedDryRun.publishedCount, 0);
        assert.equal(validatedDryRun.outboxEnqueuedCount, 0);
        assert.equal(validatedDryRun.approvedDraftCount, 2);
        testsPassed++;

        // Test 13 (P4.1 Defect B): POST /v1/cycles rejects LIVE_OUTBOX, defaults omitted mode on brief, allows explicit DRY_RUN_EXPORT & legacy omitted
        {
          const liveRejectedRes = await reloadedApp.inject({
            method: 'POST',
            url: '/v1/cycles',
            headers: alphaHeaders,
            payload: {
              triggerType: 'MANUAL_OPERATOR',
              scope: { channel: 'INSTAGRAM' },
              brief: createApiTestBrief(),
              campaignExecutionMode: 'LIVE_OUTBOX',
              idempotencyKey: 'idem_p41_api_live_rejected',
            },
          });
          assert.equal(liveRejectedRes.statusCode, 400);
          assert.equal(JSON.parse(liveRejectedRes.payload).error.code, 'UNSUPPORTED_EXECUTION_MODE');

          const metaLiveRejectedRes = await reloadedApp.inject({
            method: 'POST',
            url: '/v1/cycles',
            headers: alphaHeaders,
            payload: {
              triggerType: 'MANUAL_OPERATOR',
              scope: { channel: 'INSTAGRAM' },
              brief: createApiTestBrief(),
              metadata: { executionMode: 'LIVE_OUTBOX' },
              idempotencyKey: 'idem_p41_api_meta_live_rejected',
            },
          });
          assert.equal(metaLiveRejectedRes.statusCode, 400);
          assert.equal(
            JSON.parse(metaLiveRejectedRes.payload).error.code,
            'UNSUPPORTED_EXECUTION_MODE'
          );

          const defaultDryRunRes = await reloadedApp.inject({
            method: 'POST',
            url: '/v1/cycles',
            headers: betaHeaders,
            payload: {
              triggerType: 'MANUAL_OPERATOR',
              scope: { channel: 'LINKEDIN' },
              brief: createApiTestBrief(),
              idempotencyKey: 'idem_p41_api_default_dryrun',
            },
          });
          assert.equal(defaultDryRunRes.statusCode, 201);
          assert.equal(
            JSON.parse(defaultDryRunRes.payload).data.metadata.executionMode,
            'DRY_RUN_EXPORT'
          );

          const legacyNoBriefRes = await reloadedApp.inject({
            method: 'POST',
            url: '/v1/cycles',
            headers: adminNoWsHeaders,
            payload: {
              triggerType: 'MANUAL_OPERATOR',
              scope: { channel: 'INSTAGRAM' },
              idempotencyKey: 'idem_p41_api_legacy_ok',
            },
          });
          assert.equal(legacyNoBriefRes.statusCode, 201);
          testsPassed++;
        }

        // Test 14 (P4.1 Defect C): Legacy read routes (GET /cycles, /cycles/:id, /cycles/:id/stages, /content-drafts/:id) enforce workspace isolation & preserve unscoped compatibility
        {
          // Positive: ws_alpha lists only ws_alpha cycles and reads its own cycle/stages/draft
          const listAlphaCycles = await reloadedApp.inject({
            method: 'GET',
            url: '/v1/cycles',
            headers: alphaHeaders,
          });
          assert.equal(listAlphaCycles.statusCode, 200);
          const alphaCycles = JSON.parse(listAlphaCycles.payload).data;
          assert.ok(alphaCycles.some((c: any) => c.id === cycle1Id));
          assert.ok(alphaCycles.every((c: any) => c.metadata?.workspaceId === 'ws_alpha'));

          const getAlphaCycle = await reloadedApp.inject({
            method: 'GET',
            url: `/v1/cycles/${cycle1Id}`,
            headers: alphaHeaders,
          });
          assert.equal(getAlphaCycle.statusCode, 200);

          const getAlphaStages = await reloadedApp.inject({
            method: 'GET',
            url: `/v1/cycles/${cycle1Id}/stages`,
            headers: alphaHeaders,
          });
          assert.equal(getAlphaStages.statusCode, 200);

          const getAlphaDraft = await reloadedApp.inject({
            method: 'GET',
            url: `/v1/content-drafts/${draft1Id}`,
            headers: alphaHeaders,
          });
          assert.equal(getAlphaDraft.statusCode, 200);

          // Negative: ws_beta & unscoped admin cannot read ws_alpha's cycle, stages, or draft
          for (const badHeaders of [betaHeaders, adminNoWsHeaders]) {
            const cRes = await reloadedApp.inject({
              method: 'GET',
              url: `/v1/cycles/${cycle1Id}`,
              headers: badHeaders,
            });
            assert.equal(cRes.statusCode, 403);
            assert.equal(JSON.parse(cRes.payload).error.code, 'FORBIDDEN_WORKSPACE_ACCESS');

            const sRes = await reloadedApp.inject({
              method: 'GET',
              url: `/v1/cycles/${cycle1Id}/stages`,
              headers: badHeaders,
            });
            assert.equal(sRes.statusCode, 403);

            const dRes = await reloadedApp.inject({
              method: 'GET',
              url: `/v1/content-drafts/${draft1Id}`,
              headers: badHeaders,
            });
            assert.equal(dRes.statusCode, 403);
          }

          // Legacy compatibility: unscoped caller lists only unscoped cycles
          const listUnscopedCycles = await reloadedApp.inject({
            method: 'GET',
            url: '/v1/cycles',
            headers: adminNoWsHeaders,
          });
          assert.equal(listUnscopedCycles.statusCode, 200);
          const unscopedCycles = JSON.parse(listUnscopedCycles.payload).data;
          assert.ok(unscopedCycles.every((c: any) => !c.metadata?.workspaceId));
          testsPassed++;
        }

        // Test 15 (P4.1 Defect C): Legacy approval routes (GET /approvals, /approvals/:id, /approvals/:id/audit, POST /approvals/:id/request-revision) enforce workspace isolation
        {
          // ws_beta cycle from Test 13 has pending approval in ws_beta
          const betaCycles = JSON.parse(
            (await reloadedApp.inject({ method: 'GET', url: '/v1/cycles', headers: betaHeaders })).payload
          ).data;
          const betaCycleId = betaCycles[0].id;
          const betaBundle = JSON.parse(
            (await reloadedApp.inject({ method: 'GET', url: `/v1/cycles/${betaCycleId}/status`, headers: betaHeaders })).payload
          ).data;
          const betaAppr = betaBundle.approvals[0];
          assert.ok(betaAppr);

          // Positive: ws_beta sees only ws_beta approvals & can read/audit/request-revision on its own approval
          const listBetaApprs = JSON.parse(
            (await reloadedApp.inject({ method: 'GET', url: '/v1/approvals', headers: betaHeaders })).payload
          ).data;
          assert.ok(listBetaApprs.some((a: any) => a.id === betaAppr.id));
          assert.ok(!listBetaApprs.some((a: any) => a.id === appr1Id));

          const getBetaAppr = await reloadedApp.inject({
            method: 'GET',
            url: `/v1/approvals/${betaAppr.id}`,
            headers: betaHeaders,
          });
          assert.equal(getBetaAppr.statusCode, 200);

          const auditBetaAppr = await reloadedApp.inject({
            method: 'GET',
            url: `/v1/approvals/${betaAppr.id}/audit`,
            headers: betaHeaders,
          });
          assert.equal(auditBetaAppr.statusCode, 200);

          // Negative: ws_alpha cannot read, audit, or request-revision on ws_beta approval (and vice versa)
          for (const badHeaders of [alphaHeaders, adminNoWsHeaders]) {
            const gRes = await reloadedApp.inject({
              method: 'GET',
              url: `/v1/approvals/${betaAppr.id}`,
              headers: badHeaders,
            });
            assert.equal(gRes.statusCode, 403);

            const aRes = await reloadedApp.inject({
              method: 'GET',
              url: `/v1/approvals/${betaAppr.id}/audit`,
              headers: badHeaders,
            });
            assert.equal(aRes.statusCode, 403);

            const rRes = await reloadedApp.inject({
              method: 'POST',
              url: `/v1/approvals/${betaAppr.id}/request-revision`,
              headers: badHeaders,
              payload: { expectedPayloadHash: betaAppr.payloadHash, feedback: 'Cross-tenant tamper' },
            });
            assert.equal(rRes.statusCode, 403);
          }

          // Positive: ws_beta operator can request revision legitimately
          const revOk = await reloadedApp.inject({
            method: 'POST',
            url: `/v1/approvals/${betaAppr.id}/request-revision`,
            headers: betaHeaders,
            payload: {
              expectedPayloadHash: betaAppr.payloadHash,
              feedback: 'Add brewing water temp note',
              feedbackCategory: 'FACTUAL_CONCERN',
            },
          });
          assert.equal(revOk.statusCode, 200);
          assert.equal(JSON.parse(revOk.payload).data.status, 'REVISION_REQUESTED');
          testsPassed++;
        }

        // Test 16 (P4.1 Defect C): VIEWER membership on workspace can read legacy routes but cannot mutate request-revision
        {
          const nowTs = new Date().toISOString();
          reloadedDb.sqlite
            .prepare(
              `INSERT OR IGNORE INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
               VALUES (?, ?, ?, 1, ?, ?)`
            )
            .run('ws_beta', 'viewer_beta', 'VIEWER', nowTs, nowTs);

          const viewerHeaders = {
            'x-dev-subject': 'viewer_beta',
            'x-dev-scopes': 'cycles:read,content:read,approvals:read,approvals:write',
            'x-workspace-id': 'ws_beta',
          };
          const betaCycles = JSON.parse(
            (await reloadedApp.inject({ method: 'GET', url: '/v1/cycles', headers: viewerHeaders })).payload
          ).data;
          assert.ok(betaCycles.length >= 1);
          const betaBundle = JSON.parse(
            (await reloadedApp.inject({ method: 'GET', url: `/v1/cycles/${betaCycles[0].id}/status`, headers: viewerHeaders })).payload
          ).data;
          const pendingAppr = betaBundle.approvals.find((a: any) => a.status === 'PENDING');
          if (pendingAppr) {
            const viewerRev = await reloadedApp.inject({
              method: 'POST',
              url: `/v1/approvals/${pendingAppr.id}/request-revision`,
              headers: viewerHeaders,
              payload: { expectedPayloadHash: pendingAppr.payloadHash, feedback: 'Viewer should be denied' },
            });
            assert.equal(viewerRev.statusCode, 403);
          }
          testsPassed++;
        }
      } finally {
        await reloadedApp.close();
        reloadedDb.sqlite.close();
      }
    }

    console.log('P3 Approval Workflow API Tests PASSED:', {
      success: true,
      testsPassed,
      totalTests,
    });
    return { success: true, testsPassed, totalTests };
  } finally {
    try {
      await app.close();
    } catch {
      // already closed in Test 12
    }
    try {
      dbInstance.sqlite.close();
    } catch {
      // already closed in Test 12
    }
  }
}

if (
  import.meta.url.endsWith((process.argv[1] ?? '').replace(/\\/g, '/')) ||
  (process.argv[1] ?? '').endsWith('test-p3-approval-workflow-api.ts')
) {
  runP3ApprovalWorkflowApiTests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('P3 Approval Workflow API Tests FAILED:', err);
      process.exit(1);
    });
}
