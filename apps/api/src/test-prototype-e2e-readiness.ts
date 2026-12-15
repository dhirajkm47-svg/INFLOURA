import path from 'node:path';
import assert from 'node:assert/strict';
import {
  CampaignBriefSchema,
  DryRunExportArtifactSchema,
} from '@infloura/schemas';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig, loadWorkerConfig } from './config/index.js';
import { ApiKeyAuthenticator, DevAuthenticator, CompositeAuthenticator } from './security/index.js';

export async function runPrototypeE2EReadinessTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const testDir = path.resolve('./.infloura/test-api-db');
  const testDbPath = path.join(testDir, `prototype-e2e-readiness-${Date.now()}.db`);

  const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
  initializeSchema(dbInstance);

  const now = new Date().toISOString();
  const leaseExp = new Date(Date.now() + 300_000).toISOString();
  dbInstance.sqlite
    .prepare(
      `INSERT INTO worker_process_leases (
        role, owner_instance_id, process_id, hostname,
        lease_epoch, lease_expires_at, created_at, updated_at
      ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)`
    )
    .run(leaseExp, now, now);
  dbInstance.sqlite
    .prepare(
      `INSERT OR IGNORE INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    )
    .run('ws_demo', 'demo_operator', 'OPERATOR', now, now);
  dbInstance.sqlite
    .prepare(
      `INSERT OR IGNORE INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    )
    .run('ws_demo', 'demo_viewer', 'VIEWER', now, now);
  dbInstance.sqlite
    .prepare(
      `INSERT OR IGNORE INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    )
    .run('ws_other', 'other_operator', 'OPERATOR', now, now);

  const config = loadConfig({
    INFLOURA_DB_PATH: testDbPath,
    LOG_LEVEL: 'silent',
    NODE_ENV: 'test',
  });
  const context = createApplicationContext({ dbInstance });
  const app = await buildServer({
    config,
    dbInstance,
    context,
    logger: false,
    autoInitSchema: false,
  });

  const opHeaders = {
    'content-type': 'application/json',
    'x-dev-subject': 'demo_operator',
    'x-dev-scopes': 'cycles:read,cycles:write,content:read,content:write,approvals:read,approvals:write,health:read',
    'x-workspace-id': 'ws_demo',
  };
  const viewerHeaders = {
    'content-type': 'application/json',
    'x-dev-subject': 'demo_viewer',
    'x-dev-scopes': 'cycles:read,cycles:write,content:read,content:write,approvals:read,approvals:write',
    'x-workspace-id': 'ws_demo',
  };
  const otherWsHeaders = {
    'content-type': 'application/json',
    'x-dev-subject': 'other_operator',
    'x-dev-scopes': '*',
    'x-workspace-id': 'ws_other',
  };

  let testsPassed = 0;
  const totalTests = 9;

  try {
    // 1. Workstream 3: Worker-disabled defaults + real HTTP bind + health/readiness probes
    const workerDefaults = loadWorkerConfig({ NODE_ENV: 'development', LOG_LEVEL: 'silent' });
    assert.equal(workerDefaults.INSTAGRAM_EXECUTION_ENABLED, false);
    assert.equal(workerDefaults.INSTAGRAM_EXECUTION_MODE, 'MOCK');
    assert.equal(workerDefaults.INFLOURA_INSTAFLOW_PROVIDER, 'mock');
    assert.equal(workerDefaults.VIDEO_EDITING_WORKER_ENABLED, false);
    assert.equal(workerDefaults.AI_SCENE_PLANNING_WORKER_ENABLED, false);
    assert.equal(workerDefaults.WORKER_MEDIA_MAINTENANCE_ENABLED, false);
    assert.equal(workerDefaults.BACKUP_SCHEDULER_ENABLED, false);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const livenessRes = await fetch(`${address}/health`);
    assert.equal(livenessRes.status, 200);
    const livenessJson = (await livenessRes.json()) as any;
    assert.equal(livenessJson.status, 'ok');

    const readinessRes = await fetch(`${address}/health/readiness`, {
      headers: { 'x-dev-subject': 'demo_operator', 'x-dev-scopes': 'health:read' },
    });
    assert.equal(readinessRes.status, 200);
    const readinessJson = (await readinessRes.json()) as any;
    assert.equal(readinessJson.status, 'READY');
    assert.equal(readinessJson.checks.database.status, 'OK');
    assert.equal(readinessJson.checks.database.walEnabled, true);
    assert.equal(readinessJson.checks.orchestrator.status, 'OK');
    assert.equal(readinessJson.checks.instaflow.provider, 'mock-instaflow-client-v1');
    assert.equal(readinessJson.checks.videoWorker.enabled, false);
    assert.equal(readinessJson.checks.aiPlanningWorker.enabled, false);
    assert.equal(readinessJson.checks.backupScheduler.enabled, false);
    testsPassed++;

    // 2. Workstream 6: Production mode strictly disables DevAuthenticator & rejects dev headers
    {
      const prodDb = createDatabaseClient({ dbPath: ':memory:', wal: false });
      initializeSchema(prodDb);
      const prodAuth = new CompositeAuthenticator([
        new ApiKeyAuthenticator({ adminKey: 'test_op_key_prod_check_123456' }),
        new DevAuthenticator({ nodeEnv: 'production' }),
      ]);
      const prodApp = await buildServer({
        config: loadConfig({
          INFLOURA_DB_PATH: ':memory:',
          NODE_ENV: 'production',
          INFLOURA_CORS_ALLOWED_ORIGINS: 'https://infloura.vercel.app',
          INFLOURA_MEDIA_TICKET_SECRET: '0123456789abcdef0123456789abcdef',
          LOG_LEVEL: 'silent',
        }),
        dbInstance: prodDb,
        authenticator: prodAuth,
        logger: false,
        autoInitSchema: false,
      });
      const prodAddr = await prodApp.listen({ port: 0, host: '127.0.0.1' });
      try {
        const devBypassRes = await fetch(`${prodAddr}/v1/cycles`, {
          headers: { 'x-dev-subject': 'attacker', 'x-dev-scopes': '*' },
        });
        assert.equal(devBypassRes.status, 401);

        const apiKeyRes = await fetch(`${prodAddr}/v1/cycles`, {
          headers: { authorization: 'Bearer test_op_key_prod_check_123456' },
        });
        assert.equal(apiKeyRes.status, 200);
        testsPassed++;
      } finally {
        await prodApp.close();
        prodDb.sqlite.close();
      }
    }

    // 3. Workstream 5: LIVE_OUTBOX rejected; idempotent duplicate create deduplicated; 5 supported combos + all 7 total combos verified over real HTTP
    const brief5Combos = CampaignBriefSchema.parse({
      businessName: 'NorthStar Roasters',
      productSummary: 'Nitrogen-flushed single-origin pour-over coffee kits for home brewers.',
      targetAudience: 'Remote professionals building morning coffee rituals',
      marketingObjective: 'Educate on bloom water chemistry and grind consistency',
      platforms: ['INSTAGRAM', 'LINKEDIN', 'YOUTUBE_SHORTS'],
      desiredFormats: ['SHORT_VIDEO_SCRIPT', 'CAROUSEL_OUTLINE', 'POST'],
      brandVoice: 'Clear, technical yet approachable, zero exaggeration',
      keyConstraints: ['No guaranteed savings or revenue claims', 'No fabricated testimonials'],
    });

    const liveRejectRes = await fetch(`${address}/v1/cycles`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        triggerType: 'MANUAL_OPERATOR',
        scope: { channel: 'INSTAGRAM' },
        campaignExecutionMode: 'LIVE_OUTBOX',
        brief: brief5Combos,
        idempotencyKey: 'idem_demo_live_reject',
      }),
    });
    assert.equal(liveRejectRes.status, 400);
    assert.equal(((await liveRejectRes.json()) as any).error.code, 'UNSUPPORTED_EXECUTION_MODE');

    const createRes1 = await fetch(`${address}/v1/cycles`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        triggerType: 'MANUAL_OPERATOR',
        scope: { channel: 'INSTAGRAM' },
        brief: brief5Combos,
        idempotencyKey: 'idem_demo_5combos',
      }),
    });
    assert.equal(createRes1.status, 201);
    const cyc1 = ((await createRes1.json()) as any).data;
    assert.equal(cyc1.metadata.executionMode, 'DRY_RUN_EXPORT');
    assert.equal(cyc1.state, 'WAITING_FOR_APPROVAL');
    assert.equal(cyc1.generatedContentDraftIds.length, 5);

    // Duplicate idempotent POST returns exact same cycle ID cleanly
    const dupRes = await fetch(`${address}/v1/cycles`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        triggerType: 'MANUAL_OPERATOR',
        scope: { channel: 'INSTAGRAM' },
        brief: brief5Combos,
        idempotencyKey: 'idem_demo_5combos',
      }),
    });
    assert.equal(dupRes.status, 201);
    assert.equal(((await dupRes.json()) as any).data.id, cyc1.id);
    testsPassed++;

    // 4. Verify remaining 2 supported combinations (BLOG+ARTICLE, NEWSLETTER+ARTICLE) + unsupported fail-closed check
    {
      const articleBrief = CampaignBriefSchema.parse({
        businessName: 'NorthStar Roasters',
        productSummary: 'Nitrogen-flushed single-origin pour-over coffee kits for home brewers.',
        targetAudience: 'Coffee newsletter subscribers',
        marketingObjective: 'Deep dive extraction ratio guide',
        platforms: ['BLOG', 'NEWSLETTER'],
        desiredFormats: ['ARTICLE'],
        brandVoice: 'Clear, grounded, educational',
        keyConstraints: [],
      });
      const artRes = await fetch(`${address}/v1/cycles`, {
        method: 'POST',
        headers: otherWsHeaders,
        body: JSON.stringify({
          triggerType: 'MANUAL_OPERATOR',
          scope: { channel: 'WEBSITE' },
          brief: articleBrief,
          idempotencyKey: 'idem_demo_articles',
        }),
      });
      assert.equal(artRes.status, 201);
      const artCyc = ((await artRes.json()) as any).data;
      assert.equal(artCyc.generatedContentDraftIds.length, 2);

      const unsupportedRes = await fetch(`${address}/v1/cycles`, {
        method: 'POST',
        headers: otherWsHeaders,
        body: JSON.stringify({
          triggerType: 'MANUAL_OPERATOR',
          scope: { channel: 'TWITTER' },
          brief: {
            ...articleBrief,
            platforms: ['X_TWITTER'],
            desiredFormats: ['THREAD'],
          },
          idempotencyKey: 'idem_demo_unsupported',
        }),
      });
      const unsupportedBody = (await unsupportedRes.json()) as any;
      assert.equal(unsupportedRes.status, 201);
      assert.equal(unsupportedBody.data.state, 'FAILED');
      assert.equal(unsupportedBody.data.currentStage, 'CONTENT_GENERATION');
      assert.equal(unsupportedBody.data.generatedContentDraftIds.length, 0);
      assert.ok(typeof unsupportedBody.data.failureReason === 'string' && unsupportedBody.data.failureReason.length > 0);
      testsPassed++;
    }

    // 5. Security: Cross-workspace & VIEWER-role denial on real HTTP endpoints
    {
      const viewerPatch = await fetch(`${address}/v1/content-drafts/${cyc1.generatedContentDraftIds[0]}`, {
        method: 'PATCH',
        headers: viewerHeaders,
        body: JSON.stringify({ title: 'Viewer Cannot Edit' }),
      });
      assert.equal(viewerPatch.status, 403);

      const otherRead = await fetch(`${address}/v1/cycles/${cyc1.id}/status`, {
        headers: otherWsHeaders,
      });
      assert.equal(otherRead.status, 403);
      testsPassed++;
    }

    // 6. Full approval + revision-request + rejection + edit + dry-run completion over real HTTP
    {
      const statusBefore = ((await (await fetch(`${address}/v1/cycles/${cyc1.id}/status`, {
        headers: opHeaders,
      })).json()) as any).data;

      assert.equal(statusBefore.intelligence.provenance, 'MOCK_RESEARCH');
      assert.ok(Array.isArray(statusBefore.intelligence.generatedAssumptions));
      assert.ok(statusBefore.strategy);
      assert.equal(statusBefore.drafts.length, 5);
      assert.equal(statusBefore.approvals.length, 5);

      const a0 = statusBefore.approvals[0];
      const a1 = statusBefore.approvals[1];
      const a2 = statusBefore.approvals[2];
      const a3 = statusBefore.approvals[3];
      const a4 = statusBefore.approvals[4];

      // Approve a0, Request Revision on a1, Reject a2, Approve a3 & a4
      const ok0 = await fetch(`${address}/v1/approvals/${a0.id}/approve`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({ expectedPayloadHash: a0.payloadHash, feedback: 'Approved #1' }),
      });
      assert.equal(ok0.status, 200);

      const rev1 = await fetch(`${address}/v1/approvals/${a1.id}/request-revision`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({
          expectedPayloadHash: a1.payloadHash,
          feedback: 'Clarify water temp to 93C',
          feedbackCategory: 'FACTUAL_CONCERN',
        }),
      });
      assert.equal(rev1.status, 200);
      assert.equal(((await rev1.json()) as any).data.status, 'REVISION_REQUESTED');

      // Verify old hash is invalidated after edit and new approval created cleanly
      const fixRev1 = await fetch(`${address}/v1/content-drafts/${a1.draftId}`, {
        method: 'PATCH',
        headers: opHeaders,
        body: JSON.stringify({ body: 'Heat brewing water to 93C and bloom 30 seconds.' }),
      });
      assert.equal(fixRev1.status, 200);
      const fixRevData = ((await fixRev1.json()) as any).data;
      assert.ok(fixRevData.createdApproval);
      const newAppr1 = fixRevData.createdApproval;

      // Reject a2 -> cycle stays non-completed / moves to PAUSED when remaining pending approvals resolve
      const rej2 = await fetch(`${address}/v1/approvals/${a2.id}/reject`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({ expectedPayloadHash: a2.payloadHash, feedback: 'Needs clearer CTA' }),
      });
      assert.equal(rej2.status, 200);

      await fetch(`${address}/v1/approvals/${newAppr1.id}/approve`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({ expectedPayloadHash: newAppr1.payloadHash }),
      });
      await fetch(`${address}/v1/approvals/${a3.id}/approve`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({ expectedPayloadHash: a3.payloadHash }),
      });
      const ok4 = await fetch(`${address}/v1/approvals/${a4.id}/approve`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({ expectedPayloadHash: a4.payloadHash }),
      });
      assert.equal(ok4.status, 200);

      const pausedStatus = ((await (await fetch(`${address}/v1/cycles/${cyc1.id}/status`, {
        headers: opHeaders,
      })).json()) as any).data;
      assert.equal(pausedStatus.cycle.state, 'PAUSED');
      assert.equal(pausedStatus.dryRunResult, null);

      // Edit rejected draft a2 -> re-opens fresh PENDING approval & returns WAITING_FOR_APPROVAL -> approve to finish
      const fixRej2 = await fetch(`${address}/v1/content-drafts/${a2.draftId}`, {
        method: 'PATCH',
        headers: opHeaders,
        body: JSON.stringify({ callToAction: 'Download the extraction ratio chart.' }),
      });
      assert.equal(fixRej2.status, 200);
      const newAppr2 = ((await fixRej2.json()) as any).data.createdApproval;
      assert.ok(newAppr2);

      const finalApprove = await fetch(`${address}/v1/approvals/${newAppr2.id}/approve`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({ expectedPayloadHash: newAppr2.payloadHash }),
      });
      assert.equal(finalApprove.status, 200);

      const completedBundle = ((await (await fetch(`${address}/v1/cycles/${cyc1.id}/status`, {
        headers: opHeaders,
      })).json()) as any).data;
      assert.equal(completedBundle.cycle.state, 'COMPLETED');
      const dryRun = DryRunExportArtifactSchema.parse(completedBundle.dryRunResult);
      assert.equal(dryRun.approvedDraftCount, 5);
      assert.equal(dryRun.publishedCount, 0);
      assert.equal(dryRun.outboxEnqueuedCount, 0);
      assert.equal(dryRun.externalPublishingDisabled, true);
      assert.equal(dryRun.outboxDispatched, false);

      const outboxCount = (await context.repositories.outbox.list()).length;
      assert.equal(outboxCount, 0);
      testsPassed++;
    }

    // 8. Legacy cycle (without campaignBrief) persists canonical draft fields and approves cleanly (HTTP 200)
    {
      const legacyRes = await fetch(`${address}/v1/cycles`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({
          triggerType: 'MANUAL_OPERATOR',
          scope: {
            channel: 'INSTAGRAM',
            targetAudience: 'FOUNDERS',
            funnelStage: 'TOFU_AWARENESS',
          },
          idempotencyKey: 'idem_legacy_canonical_approval',
        }),
      });
      assert.equal(legacyRes.status, 201);
      const legacyCycle = ((await legacyRes.json()) as any).data;
      assert.equal(legacyCycle.state, 'WAITING_FOR_APPROVAL');
      assert.ok(legacyCycle.approvalRequestIds.length >= 1);

      const legacyApprId = legacyCycle.approvalRequestIds[0];
      const legacyApprRes = await fetch(`${address}/v1/approvals/${legacyApprId}`, {
        headers: opHeaders,
      });
      assert.equal(legacyApprRes.status, 200);
      const legacyAppr = ((await legacyApprRes.json()) as any).data;

      const approveLegacyRes = await fetch(`${address}/v1/approvals/${legacyApprId}/approve`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({
          expectedPayloadHash: legacyAppr.payloadHash,
          feedback: 'Legacy canonical digest verification',
        }),
      });
      assert.equal(approveLegacyRes.status, 200);
      const approveLegacyJson = (await approveLegacyRes.json()) as any;
      assert.equal(approveLegacyJson.data.status, 'APPROVED');
      testsPassed++;
    }

    // 9. metadata.campaignBrief without top-level brief still defaults executionMode=DRY_RUN_EXPORT and completes
    {
      const metaBrief = CampaignBriefSchema.parse({
        businessName: 'MetricLeaf',
        productSummary: 'Zero-config telemetry alerts for SaaS engineering teams.',
        targetAudience: 'Platform engineers and SRE leads',
        marketingObjective: 'Increase qualified workspace signups',
        platforms: ['LINKEDIN'],
        desiredFormats: ['POST'],
        brandVoice: 'Concise, technical, matter-of-fact',
        keyConstraints: ['No synthetic SLA percentages'],
      });
      const metaRes = await fetch(`${address}/v1/cycles`, {
        method: 'POST',
        headers: opHeaders,
        body: JSON.stringify({
          scope: {
            channel: 'LINKEDIN',
            targetAudience: 'PLATFORM_ENGINEERS',
            funnelStage: 'BOFU_CONVERSION',
          },
          metadata: { campaignBrief: metaBrief },
          idempotencyKey: 'idem_meta_campaign_brief',
        }),
      });
      assert.equal(metaRes.status, 201);
      const metaCycle = ((await metaRes.json()) as any).data;
      assert.equal(metaCycle.metadata?.executionMode, 'DRY_RUN_EXPORT');

      const metaStatusBefore = ((await (await fetch(`${address}/v1/cycles/${metaCycle.id}/status`, {
        headers: opHeaders,
      })).json()) as any).data;
      for (const a of metaStatusBefore.approvals) {
        const res = await fetch(`${address}/v1/approvals/${a.id}/approve`, {
          method: 'POST',
          headers: opHeaders,
          body: JSON.stringify({ expectedPayloadHash: a.payloadHash }),
        });
        assert.equal(res.status, 200);
      }
      const metaStatusAfter = ((await (await fetch(`${address}/v1/cycles/${metaCycle.id}/status`, {
        headers: opHeaders,
      })).json()) as any).data;
      assert.equal(metaStatusAfter.cycle.state, 'COMPLETED');
      assert.equal(metaStatusAfter.dryRunResult?.mode, 'DRY_RUN_EXPORT');
      assert.equal(metaStatusAfter.dryRunResult?.publishedCount, 0);
      testsPassed++;
    }

    // 7. Workstream 7: Full server close + fresh DB reopen & HTTP readback persistence verification
    {
      await app.close();
      dbInstance.sqlite.close();

      const reopenedDb = createDatabaseClient({ dbPath: testDbPath, wal: true });
      const reopenedCtx = createApplicationContext({ dbInstance: reopenedDb });
      const reopenedApp = await buildServer({
        config,
        dbInstance: reopenedDb,
        context: reopenedCtx,
        logger: false,
        autoInitSchema: false,
      });
      const reopenedAddr = await reopenedApp.listen({ port: 0, host: '127.0.0.1' });

      try {
        const persistedRes = await fetch(`${reopenedAddr}/v1/cycles/${cyc1.id}/status`, {
          headers: opHeaders,
        });
        assert.equal(persistedRes.status, 200);
        const persisted = ((await persistedRes.json()) as any).data;
        assert.equal(persisted.cycle.state, 'COMPLETED');
        assert.equal(persisted.drafts.length, 5);
        assert.ok(persisted.approvalAuditHistory.length >= 6);
        assert.equal(persisted.dryRunResult.approvedDraftCount, 5);
        assert.equal(persisted.dryRunResult.publishedCount, 0);
        testsPassed++;
      } finally {
        await reopenedApp.close();
        reopenedDb.sqlite.close();
      }
    }

    console.log('Prototype E2E Readiness Tests PASSED:', {
      success: true,
      testsPassed,
      totalTests,
    });
    return { success: true, testsPassed, totalTests };
  } finally {
    try {
      await app.close();
    } catch {
      // closed in Test 7
    }
    try {
      dbInstance.sqlite.close();
    } catch {
      // closed in Test 7
    }
  }
}

if (
  import.meta.url.endsWith((process.argv[1] ?? '').replace(/\\/g, '/')) ||
  (process.argv[1] ?? '').endsWith('test-prototype-e2e-readiness.ts')
) {
  runPrototypeE2EReadinessTests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('Prototype E2E Readiness Tests FAILED:', err);
      process.exit(1);
    });
}
