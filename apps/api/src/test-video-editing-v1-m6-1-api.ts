import assert from 'node:assert/strict';
import { ScenePlanV1Schema } from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteWorkspaceMembershipRepository,
} from '@infloura/database';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import { createMediaRuntimeServices } from './media-runtime.js';
import {
  ApiKeyAuthenticator,
  SqliteWorkspaceAuthorizationService,
} from './security/index.js';

export async function runVideoEditingV1M61ApiTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 6.1 AI Planning API & Isolation Tests...\n');

  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  const membershipRepo = new SqliteWorkspaceMembershipRepository(db);
  await membershipRepo.upsertMembership({
    workspaceId: 'ws_other',
    principalSubject: 'human_operator',
    role: 'OPERATOR',
    isActive: true,
  });

  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
  const mediaRuntime = await createMediaRuntimeServices({ config, dbInstance: db });

  const adminKey = 'm61_admin_key_12345678';
  const operatorKey = 'm61_operator_key_12345678';
  const readOnlyKey = 'm61_readonly_key_12345678';

  const app = await buildServer({
    config,
    dbInstance: db,
    autoInitSchema: false,
    mediaRuntime,
    authenticator: new ApiKeyAuthenticator({ adminKey, operatorKey, readOnlyKey }),
    workspaceAuthService: new SqliteWorkspaceAuthorizationService(membershipRepo, { nodeEnv: 'production' }),
  });
  await app.ready();

  try {
    // 1. Create project
    const projRes = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { title: 'M6.1 API Project' },
    });
    assert.equal(projRes.statusCode, 201);
    const projectId = projRes.json().data.id;
    testsPassed++;

    // 2. Auth & VIEWER blocked on POST /ai-plans/generate
    {
      const unauth = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/generate`,
        headers: { 'idempotency-key': 'idem_m61_api_01' },
        payload: { brief: 'Make a reel' },
      });
      assert.equal(unauth.statusCode, 401);

      const viewer = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/generate`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m61_api_01',
        },
        payload: { brief: 'Make a reel' },
      });
      assert.equal(viewer.statusCode, 403);
      testsPassed++;
    }

    // 3. OPERATOR enqueues planning job (202), idempotent replay, conflict (409), DTO redaction
    let jobId = '';
    {
      const gen1 = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/generate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m61_api_02',
        },
        payload: { brief: 'Launch promo reel', profile: 'REEL_9_16', targetDurationMs: 20_000 },
      });
      assert.equal(gen1.statusCode, 202);
      const data = gen1.json().data;
      assert.equal(data.status, 'QUEUED');
      assert.equal(data.idempotentReplay, false);
      assert.equal('leaseOwner' in data, false);
      assert.equal('leaseEpoch' in data, false);
      assert.equal('idempotencyKey' in data, false);
      jobId = data.id;

      const replay = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/generate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m61_api_02',
        },
        payload: { brief: 'Launch promo reel', profile: 'REEL_9_16', targetDurationMs: 20_000 },
      });
      assert.equal(replay.statusCode, 202);
      assert.equal(replay.json().data.idempotentReplay, true);
      assert.equal(replay.json().data.id, jobId);

      const conflict = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/generate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m61_api_02',
        },
        payload: { brief: 'Different brief' },
      });
      assert.equal(conflict.statusCode, 409);
      testsPassed++;
    }

    // 4. GET jobs & GET job as VIEWER + cross-workspace isolation
    {
      const listJobs = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans/jobs`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(listJobs.statusCode, 200);
      assert.equal(listJobs.json().data.length, 1);

      const getJob = await app.inject({
        method: 'GET',
        url: `/v1/video-ai-planning-jobs/${jobId}`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(getJob.statusCode, 200);

      const crossJob = await app.inject({
        method: 'GET',
        url: `/v1/video-ai-planning-jobs/${jobId}`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(crossJob.statusCode, 404);
      testsPassed++;
    }

    // 5. Cancel planning job as OPERATOR (VIEWER blocked)
    {
      const viewerCancel = await app.inject({
        method: 'POST',
        url: `/v1/video-ai-planning-jobs/${jobId}/cancel`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(viewerCancel.statusCode, 403);

      const opCancel = await app.inject({
        method: 'POST',
        url: `/v1/video-ai-planning-jobs/${jobId}/cancel`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(opCancel.statusCode, 200);
      assert.equal(opCancel.json().data.status, 'CANCELLED');
      testsPassed++;
    }

    // 6-7. Save proposed scene plan -> GET /ai-plans & GET /ai-plans/:planId (redacted, workspace-isolated)
    const planRec = await mediaRuntime.scenePlanRepo.saveProposedPlan({
      videoProjectId: projectId,
      workspaceId: 'default',
      planningJobId: jobId,
      scenePlan: ScenePlanV1Schema.parse({
        schemaVersion: '1.0',
        projectId,
        workspaceId: 'default',
        planRevision: 1,
        sourcePlanningJobId: jobId,
        promptVersion: 'scene-planner-v1.0',
        profile: 'REEL_9_16',
        fpsNum: 30,
        fpsDen: 1,
        targetDurationMs: 10_000,
        narrativeSummary: 'Summary',
        scenes: [
          {
            sceneId: 'sc_1',
            orderIndex: 0,
            narrativePurpose: 'HOOK',
            objective: 'Hook',
            startFrame: 0,
            endFrame: 90,
            scriptSegment: 'Hello',
            visualIntent: 'Title',
            shotType: 'TITLE_CARD',
            confidence: 0.9,
            explanation: 'Strong hook',
          },
        ],
      }),
      expectedRevision: 0,
      modelId: 'internal-model-id',
      createdBy: 'planner_worker',
    });

    {
      const listPlans = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(listPlans.statusCode, 200);
      assert.equal(listPlans.json().data.length, 1);
      assert.equal('modelId' in listPlans.json().data[0], false);

      const getPlan = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans/${planRec.id}`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(getPlan.statusCode, 200);
      assert.equal(getPlan.json().data.planRevision, 1);

      const crossPlan = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans/${planRec.id}`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(crossPlan.statusCode, 404);
      testsPassed += 2;
    }

    // 8. Verify video_project_edls has 0 rows (AI proposals never auto-create EDLs)
    {
      const edlRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/edl`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(edlRes.statusCode, 404);
      testsPassed++;
    }

    console.log(`\nAI Video Editing V1 M6.1 API Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await app.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m6-1-api.ts')) {
  runVideoEditingV1M61ApiTests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
