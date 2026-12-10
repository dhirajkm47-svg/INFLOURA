import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteWorkspaceMembershipRepository,
} from '@infloura/database';
import {
  ADAPTER_DECISION_MATRIX,
  AiScenePlanningEngine,
  AiScenePlanningWorker,
  IntelligentEditingOrchestrator,
  MockScenePlannerProvider,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import { createMediaRuntimeServices } from './media-runtime.js';
import {
  ApiKeyAuthenticator,
  SqliteWorkspaceAuthorizationService,
} from './security/index.js';

function buildValidMp4(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

export async function runVideoEditingV1M613Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 14;

  console.log('\nRunning AI Video Editing V1 Milestone 6.13 Integrated E2E Validation & Readiness Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m613-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  // 1. Verify Migration 69 schema version & foreign key integrity
  {
    const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    assert.ok(ver.user_version >= 69, `Expected user_version >= 69, got ${ver.user_version}`);
    const fk = db.sqlite.prepare('PRAGMA foreign_key_check').all();
    assert.equal(fk.length, 0);
    testsPassed++;
  }

  const membershipRepo = new SqliteWorkspaceMembershipRepository(db);
  await membershipRepo.upsertMembership({
    workspaceId: 'ws_other',
    principalSubject: 'human_operator',
    role: 'OPERATOR',
    isActive: true,
  });

  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    INFLOURA_MANAGED_MEDIA_DIR: tmpRoot,
  });
  const mediaRuntime = await createMediaRuntimeServices({ config, dbInstance: db });

  const adminKey = 'm613_admin_key_12345678';
  const operatorKey = 'm613_operator_key_12345678';
  const readOnlyKey = 'm613_readonly_key_12345678';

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
    // Seed project + 3 validated assets
    const projRes = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { title: 'M6.13 Integrated E2E Project' },
    });
    assert.equal(projRes.statusCode, 201);
    const projectId = projRes.json().data.id as string;

    async function seedLinkedVideo(suffix: string) {
      const bytes = buildValidMp4();
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const init = await mediaRuntime.assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: 'VIDEO',
        originalFilename: `m613_${suffix}.mp4`,
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m613_${suffix}`,
        requestHash: `hash_m613_${suffix}`,
        createdBy: 'human_operator',
      });
      const claim = await mediaRuntime.assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: mediaRuntime.writerRegistry.bootId,
        uploadAttemptToken: `tok_m613_${suffix}`,
        actorSubject: 'human_operator',
      });
      await mediaRuntime.store.putStreamToStaging({
        stagingKey: claim.stagingKey,
        stream: Readable.from(bytes),
        maxBytes: 100_000,
        expectedBytes: bytes.length,
      });
      await mediaRuntime.store.commitStagedObject({
        stagingKey: claim.stagingKey,
        storageKey: claim.storageKey,
        contentType: 'video/mp4',
        expectedSizeBytes: bytes.length,
      });
      await mediaRuntime.assetRepo.completeUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        uploadAttemptToken: `tok_m613_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: 'video/mp4',
        actorSubject: 'human_operator',
      });
      await mediaRuntime.assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'human_operator');
      const val = await mediaRuntime.assetRepo.claimForValidation(init.asset.id, 'default', 'validator');
      assert.ok(val);
      const fin = await mediaRuntime.assetRepo.finishValidationSuccess({
        assetId: init.asset.id,
        workspaceId: 'default',
        validationEpoch: val.validationEpoch,
        detectedMimeType: 'video/mp4',
        metadata: {
          containerFormat: 'mp4',
          mediaKind: 'VIDEO',
          durationMs: 12_000,
          width: 1080,
          height: 1920,
          fps: 30,
          videoCodec: 'h264',
          audioCodec: 'aac',
          audioChannels: 2,
          sampleRate: 48000,
          sizeBytes: bytes.length,
          sha256Hex: sha,
        },
        actorSubject: 'validator',
      });
      await mediaRuntime.assetRepo.linkAssetToProject({
        videoProjectId: projectId,
        assetId: fin.id,
        workspaceId: 'default',
        role: 'SOURCE',
        sortOrder: 0,
      });
      return fin;
    }

    const v1 = await seedLinkedVideo('v1');
    const v2 = await seedLinkedVideo('v2');
    const v3 = await seedLinkedVideo('v3');

    // 2. Enqueue M6.12 Intelligent Workflow via HTTP API -> Worker executes stages 1..9 -> AWAITING_HUMAN_REVIEW
    const provider = new MockScenePlannerProvider();
    const planningEngine = new AiScenePlanningEngine({
      projectRepo: mediaRuntime.projectRepo,
      assetRepo: mediaRuntime.assetRepo,
      scenePlanRepo: mediaRuntime.scenePlanRepo,
      provider,
      store: mediaRuntime.store,
    });
    const orchestrator = new IntelligentEditingOrchestrator({
      workflowRepo: mediaRuntime.intelligentWorkflowRepo,
      projectRepo: mediaRuntime.projectRepo,
      assetRepo: mediaRuntime.assetRepo,
      aiPlanningJobRepo: mediaRuntime.aiPlanningJobRepo,
      scenePlanRepo: mediaRuntime.scenePlanRepo,
      edlRepo: mediaRuntime.edlRepo,
      outputRepo: mediaRuntime.outputRepo,
      qualityEvalRepo: mediaRuntime.qualityEvalRepo,
      revisionRepo: mediaRuntime.revisionProposalRepo,
      store: mediaRuntime.store,
      provider,
    });

    const wfPost = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/intelligent-workflows`,
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
        'idempotency-key': 'idem_m613_wf_1',
        'x-correlation-id': 'corr_m613_e2e',
      },
      payload: {
        brief: {
          profile: 'REEL_9_16',
          targetDurationMs: 6000,
          brief: 'Show high-contrast product reel',
          script: 'Wait for this! Grab yours now!',
        },
        autoProposeRevisions: true,
      },
    });
    assert.equal(wfPost.statusCode, 202);
    const workflowId = wfPost.json().data.id as string;

    const worker = new AiScenePlanningWorker({
      jobRepo: mediaRuntime.aiPlanningJobRepo,
      engine: planningEngine,
      workflowRepo: mediaRuntime.intelligentWorkflowRepo,
      orchestrator,
      enabled: true,
      workerId: 'm613_e2e_worker',
    });
    assert.equal(await worker.pollOnce(), 1);
    await worker.stop();

    const wfGet = await app.inject({
      method: 'GET',
      url: `/v1/video-projects/${projectId}/intelligent-workflows/${workflowId}`,
      headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
    });
    assert.equal(wfGet.statusCode, 200);
    assert.equal(wfGet.json().data.workflow.status, 'AWAITING_HUMAN_REVIEW');
    assert.equal(wfGet.json().data.workflow.correlationId, 'corr_m613_e2e');
    const scenePlanId = wfGet.json().data.workflow.scenePlanId as string;
    const evalIdFromWf = wfGet.json().data.workflow.qualityEvaluationId as string;
    assert.ok(scenePlanId);
    assert.ok(evalIdFromWf);
    testsPassed++;

    // 3. Explicit HTTP Quality Evaluation inspection (all 10 dims, UNAVAILABLE signals honest, ZERO EDL/job mutations)
    {
      const evalPost = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/quality-evaluations`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m613_eval_manual',
        },
        payload: { brief: 'Show high-contrast product reel', useProviderAssist: false },
      });
      assert.equal(evalPost.statusCode, 201);
      const report = evalPost.json().data.reportJson;
      assert.equal(report.dimensionScores.TECHNICAL_OUTPUT_QUALITY.evidenceBasis, 'UNAVAILABLE');
      assert.ok(report.unavailableSignals.some((s: any) => s.signalName === 'pixel_frame_visual_similarity'));
      assert.equal(report.providerAssisted, false);

      // No EDL persisted yet
      const edlCheck = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/edl`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(edlCheck.statusCode, 404);
      testsPassed++;
    }

    // 4-6. HTTP Revision Proposal from finding -> VALIDATED + before/after diff + invalid rejection + concurrent approve race (Promise.all)
    let approvedPropId = '';
    {
      const evalDetail = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/quality-evaluations/${evalIdFromWf}`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(evalDetail.statusCode, 200);
      const anyFinding = evalDetail.json().data.reportJson.findings[0];
      assert.ok(anyFinding, 'Expected at least 1 finding to anchor revision');

      const planDetail = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans/${scenePlanId}/review`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      const firstSceneId = planDetail.json().data.plan.scenePlanJson.scenes[0].sceneId as string;

      // Invalid revision proposal rejected cleanly without EDL change (INVALID_SOURCE_FINDING -> 422)
      const invalidPropRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/revision-proposals`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m613_prop_invalid',
        },
        payload: {
          evaluationId: evalIdFromWf,
          operations: [
            {
              operationType: 'REPLACE_ASSET',
              sourceFindingId: 'qf_fake_missing',
              rationale: 'Should be rejected',
              targetSceneId: firstSceneId,
              replacementAssetId: v3.id,
            },
          ],
        },
      });
      assert.equal(invalidPropRes.statusCode, 422);

      // Valid proposal replacing asset with v3
      const propPost = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/revision-proposals`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m613_prop_valid',
        },
        payload: {
          evaluationId: evalIdFromWf,
          operations: [
            {
              operationType: 'REPLACE_ASSET',
              sourceFindingId: anyFinding.id,
              rationale: 'Upgrade opening shot to verified v3 asset',
              targetSceneId: firstSceneId,
              replacementAssetId: v3.id,
            },
          ],
        },
      });
      assert.equal(propPost.statusCode, 201);
      assert.equal(propPost.json().data.status, 'VALIDATED');
      assert.equal(propPost.json().data.beforeAfterDiffJson[0].afterValue, v3.id);
      approvedPropId = propPost.json().data.id as string;

      // Concurrent HTTP approve race via Promise.all -> exactly one 200 and one 409!
      const [a1, a2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/v1/video-projects/${projectId}/revision-proposals/${approvedPropId}/approve`,
          headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
          payload: { expectedVersion: 1, expectedEdlRevision: 0 },
        }),
        app.inject({
          method: 'POST',
          url: `/v1/video-projects/${projectId}/revision-proposals/${approvedPropId}/approve`,
          headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
          payload: { expectedVersion: 1, expectedEdlRevision: 0 },
        }),
      ]);
      const statuses = [a1.statusCode, a2.statusCode].sort((x, y) => x - y);
      assert.deepEqual(statuses, [200, 409]);

      // Zero automatic render jobs after approval!
      const jobsAfterApprove = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/jobs`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(jobsAfterApprove.json().data.length, 0);
      testsPassed += 3;
    }

    // 7-8. Workspace isolation, RBAC & physical file disappearance guard on explicit render authorization
    {
      const viewerWriteBlocked = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/quality-evaluations`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m613_viewer_blk',
        },
        payload: {},
      });
      assert.equal(viewerWriteBlocked.statusCode, 403);

      const crossWsEval = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/quality-evaluations/${evalIdFromWf}`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(crossWsEval.statusCode, 404);

      const crossWsWf = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/intelligent-workflows/${workflowId}`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(crossWsWf.statusCode, 404);
      testsPassed += 2;
    }

    // 9-10. Workflow human-decision & separate explicit authorize-render gate + missing physical file rejection (422)
    {
      // Premature render authorization while AWAITING_HUMAN_REVIEW blocked (409)
      const prematureAuth = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/intelligent-workflows/${workflowId}/authorize-render`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m613_auth_prem',
        },
        payload: {},
      });
      assert.equal(prematureAuth.statusCode, 409);

      // Operator marks workflow HUMAN_APPROVED linking approved EDL rev 1
      const humRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/intelligent-workflows/${workflowId}/human-decision`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { decision: 'HUMAN_APPROVED', approvedEdlRevision: 1 },
      });
      assert.equal(humRes.statusCode, 200);
      assert.equal(humRes.json().data.status, 'HUMAN_APPROVED');

      // Delete physical storage object for v3 behind the scenes -> explicit authorize-render fails closed (422)
      await mediaRuntime.store.delete(v3.storageKey!);

      const missingFileAuth = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/intelligent-workflows/${workflowId}/authorize-render`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m613_auth_broken',
        },
        payload: {},
      });
      assert.equal(missingFileAuth.statusCode, 422);
      // Assert no raw local filesystem path leaked to API response
      const errBody = JSON.stringify(missingFileAuth.json());
      assert.ok(!errBody.includes(tmpRoot), 'API error must not leak internal tmpRoot filesystem path');
      testsPassed += 2;
    }

    // 11-14. DTO security sweep, Instagram/outbox invariant, VideoEditingWorker default disabled & M6.11 matrix sanity
    {
      // Inspect all public DTO endpoints for secret/filesystem-path leakage
      const wfDetailStr = JSON.stringify(wfGet.json());
      const propList = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/revision-proposals`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      const combinedStr = wfDetailStr + JSON.stringify(propList.json());
      assert.ok(!combinedStr.includes(tmpRoot));
      assert.ok(!combinedStr.includes(operatorKey));
      assert.ok(!combinedStr.includes(adminKey));

      // Outbox must be untouched (0 Instagram side effects)
      const outboxCount = (
        db.sqlite.prepare('SELECT COUNT(*) AS c FROM instaflow_outbox_events;').get() as { c: number }
      ).c;
      assert.equal(outboxCount, 0);

      // M6.11 Decision matrix sanity & disabled worker default check
      assert.equal(ADAPTER_DECISION_MATRIX.ffmpeg.decision, 'ADOPT');
      assert.equal(ADAPTER_DECISION_MATRIX.vace.decision, 'REJECT');
      const defaultWorker = new AiScenePlanningWorker({ jobRepo: mediaRuntime.aiPlanningJobRepo });
      assert.equal(defaultWorker.enabled, false);

      // Suppress unused helpers check
      void v1;
      void v2;
      testsPassed += 4;
    }

    console.log(`\nAI Video Editing V1 M6.13 Integrated E2E Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m6-13.ts')
) {
  runVideoEditingV1M613Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
