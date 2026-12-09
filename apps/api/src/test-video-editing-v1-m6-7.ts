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
  AiScenePlanningEngine,
  AiScenePlanningWorker,
  MockScenePlannerProvider,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import { createMediaRuntimeServices } from './media-runtime.js';
import {
  ApiKeyAuthenticator,
  SqliteWorkspaceAuthorizationService,
} from './security/index.js';

function makeBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

function buildValidMp4(): Buffer {
  return Buffer.concat([
    makeBox('ftyp', Buffer.from('isom\x00\x00\x02\x00isom', 'binary')),
    makeBox('moov', Buffer.from('moovpayload')),
    makeBox('mdat', Buffer.from('mdatmediabytes0123456789')),
  ]);
}

export async function runVideoEditingV1M67Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 18;

  console.log('\nRunning AI Video Editing V1 Milestone 6.7 Human Approval, Editing & Integrated E2E Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m67-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  // Verify Migration 66
  {
    const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    assert.ok(ver.user_version >= 66, `Expected user_version >= 66, got ${ver.user_version}`);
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

  const adminKey = 'm67_admin_key_12345678';
  const operatorKey = 'm67_operator_key_12345678';
  const readOnlyKey = 'm67_readonly_key_12345678';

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
    // Seed project + 2 validated video assets + 1 audio asset
    const projRes = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { title: 'M6.7 Integrated Project' },
    });
    assert.equal(projRes.statusCode, 201);
    const projectId = projRes.json().data.id;

    async function seedLinkedMedia(suffix: string, kind: 'VIDEO' | 'AUDIO') {
      const bytes = kind === 'VIDEO' ? buildValidMp4() : Buffer.from('ID3mockmp3data0123456789');
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const init = await mediaRuntime.assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: kind,
        originalFilename: `m67_${suffix}.${kind === 'VIDEO' ? 'mp4' : 'mp3'}`,
        declaredMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m67_${suffix}`,
        requestHash: `hash_m67_${suffix}`,
        createdBy: 'human_operator',
      });
      const claim = await mediaRuntime.assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: mediaRuntime.writerRegistry.bootId,
        uploadAttemptToken: `tok_m67_${suffix}`,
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
        contentType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
        expectedSizeBytes: bytes.length,
      });
      await mediaRuntime.assetRepo.completeUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        uploadAttemptToken: `tok_m67_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
        actorSubject: 'human_operator',
      });
      await mediaRuntime.assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'human_operator');
      const val = await mediaRuntime.assetRepo.claimForValidation(init.asset.id, 'default', 'validator');
      assert.ok(val);
      const fin = await mediaRuntime.assetRepo.finishValidationSuccess({
        assetId: init.asset.id,
        workspaceId: 'default',
        validationEpoch: val.validationEpoch,
        detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
        metadata: {
          containerFormat: kind === 'VIDEO' ? 'mp4' : 'mp3',
          mediaKind: kind,
          durationMs: 12_000,
          width: kind === 'VIDEO' ? 1080 : undefined,
          height: kind === 'VIDEO' ? 1920 : undefined,
          fps: kind === 'VIDEO' ? 30 : undefined,
          videoCodec: kind === 'VIDEO' ? 'h264' : undefined,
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
        role: kind === 'AUDIO' ? 'AUDIO_TRACK' : 'SOURCE',
        sortOrder: 0,
      });
      return fin;
    }

    const vidA = await seedLinkedMedia('vidA', 'VIDEO');
    const vidB = await seedLinkedMedia('vidB', 'VIDEO');
    await seedLinkedMedia('bgm', 'AUDIO');

    // 2. End-to-End Phase A: Brief/Script -> POST /ai-plans/generate -> Worker runs Content+Asset+Provider -> ScenePlan rev 1
    let plan1Id = '';
    {
      const genRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/generate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m67_gen_1',
        },
        payload: {
          profile: 'REEL_9_16',
          targetDurationMs: 6000,
          brief: 'Show vidA hook then CTA',
          script: 'Wait for this! Try it today!',
        },
      });
      assert.equal(genRes.statusCode, 202);

      const engine = new AiScenePlanningEngine({
        projectRepo: mediaRuntime.projectRepo,
        assetRepo: mediaRuntime.assetRepo,
        scenePlanRepo: mediaRuntime.scenePlanRepo,
        provider: new MockScenePlannerProvider(),
        store: mediaRuntime.store,
      });
      const worker = new AiScenePlanningWorker({
        jobRepo: mediaRuntime.aiPlanningJobRepo,
        engine,
        enabled: true,
      });
      assert.equal(await worker.pollOnce(), 1);
      await worker.stop();

      const plansRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(plansRes.statusCode, 200);
      assert.equal(plansRes.json().data.length, 1);
      plan1Id = plansRes.json().data[0].id;
      testsPassed++;
    }

    // 3. GET /review as VIEWER initializes HUMAN_REVIEW_REQUIRED + audit trail; cross-WS blocked
    let plan1Scenes: any[] = [];
    {
      const revRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan1Id}/review`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(revRes.statusCode, 200);
      assert.equal(revRes.json().data.review.workflowStatus, 'HUMAN_REVIEW_REQUIRED');
      assert.equal(revRes.json().data.auditEvents.length, 1);
      plan1Scenes = revRes.json().data.plan.scenePlanJson.scenes;

      const crossRev = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan1Id}/review`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(crossRev.statusCode, 404);
      testsPassed++;
    }

    // 4-6. VIEWER blocked on PUT /edit; unlinked asset blocked; OPERATOR edits scenes/assets/subtitles -> rev 2 (PROPOSAL_EDITED)
    let plan2Id = '';
    {
      const viewerEdit = await app.inject({
        method: 'PUT',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan1Id}/edit`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
        payload: { expectedRevision: 1, scenes: plan1Scenes },
      });
      assert.equal(viewerEdit.statusCode, 403);

      // Bad asset substitution blocked (422)
      const badAssetScenes = plan1Scenes.map((s, idx) =>
        idx === 1 ? { ...s, suggestedAssetId: 'ast_unlinked_fake' } : s
      );
      const badEdit = await app.inject({
        method: 'PUT',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan1Id}/edit`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { expectedRevision: 1, scenes: badAssetScenes },
      });
      assert.equal(badEdit.statusCode, 422);

      // Valid edit: swap scene 1 to vidB + add crossfade + custom subtitle
      const editedScenes = [
        {
          ...plan1Scenes[0],
          transitionToNext: { type: 'CROSSFADE', durationFrames: 15 },
          subtitleOverlayText: 'Edited Hook Text',
        },
        {
          ...plan1Scenes[1],
          startFrame: plan1Scenes[0].endFrame - 15,
          endFrame: plan1Scenes[1].endFrame - 15,
          suggestedAssetId: vidB.id,
          subtitleOverlayText: 'Edited CTA Text',
        },
      ];

      const okEdit = await app.inject({
        method: 'PUT',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan1Id}/edit`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {
          expectedRevision: 1,
          narrativeSummary: 'Operator refined hook and substituted vidB',
          scenes: editedScenes,
          editNotes: 'Replaced second scene asset with vidB',
        },
      });
      assert.equal(okEdit.statusCode, 200);
      assert.equal(okEdit.json().data.plan.planRevision, 2);
      assert.equal(okEdit.json().data.review.workflowStatus, 'PROPOSAL_EDITED');
      plan2Id = okEdit.json().data.plan.id;

      // Stale optimistic revision conflict returns 409
      const staleEdit = await app.inject({
        method: 'PUT',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan1Id}/edit`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { expectedRevision: 1, scenes: editedScenes },
      });
      assert.equal(staleEdit.statusCode, 409);

      // Original rev 1 marked SUPERSEDED & still immutable
      const p1 = await mediaRuntime.scenePlanRepo.getByIdInWorkspace(plan1Id, 'default');
      assert.equal(p1?.status, 'SUPERSEDED');
      testsPassed += 3;
    }

    // 7. Reject rev 1 -> PROPOSAL_REJECTED & cannot subsequently accept rev 1
    {
      const rejRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan1Id}/reject`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { decisionNotes: 'Superseded by rev 2' },
      });
      assert.equal(rejRes.statusCode, 200);
      assert.equal(rejRes.json().data.workflowStatus, 'PROPOSAL_REJECTED');

      const acceptRejected = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan1Id}/accept`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {},
      });
      assert.equal(acceptRejected.statusCode, 409);
      testsPassed++;
    }

    // 8-9. Accept rev 2 -> converts & validates candidate EDL (EDL_VALIDATION_PASSED), EDL NOT yet approved/saved
    {
      // Approve-edl BEFORE accept must fail (409)
      const prematureApprove = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan2Id}/approve-edl`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {},
      });
      assert.equal(prematureApprove.statusCode, 409);

      const acceptRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan2Id}/accept`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { decisionNotes: 'Looks ready for EDL validation' },
      });
      assert.equal(acceptRes.statusCode, 200);
      assert.equal(acceptRes.json().data.review.workflowStatus, 'EDL_VALIDATION_PASSED');
      assert.equal(acceptRes.json().data.candidateEdl.videoClips[1].assetId, vidB.id);
      assert.ok(acceptRes.json().data.compilerPlanHash);

      // Current project EDL is STILL 404 until explicit approve-edl!
      const edlBeforeApprove = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/edl`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(edlBeforeApprove.statusCode, 404);
      testsPassed += 2;
    }

    // 10-12. Explicit POST /approve-edl -> saves EDL rev 1 (EDL_APPROVED), full audit history, ZERO auto-render jobs
    {
      const approveRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan2Id}/approve-edl`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m67_approve_1',
        },
        payload: { expectedEdlRevision: 0, decisionNotes: 'Explicitly approved by operator' },
      });
      assert.equal(approveRes.statusCode, 200);
      assert.equal(approveRes.json().data.review.workflowStatus, 'EDL_APPROVED');
      assert.equal(approveRes.json().data.approvedEdlRevision, 1);

      const edlAfter = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/edl`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(edlAfter.statusCode, 200);
      assert.equal(edlAfter.json().data.revision, 1);

      // Verify full append-only audit history & immutability
      const fullReview = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan2Id}/review`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      const events = fullReview.json().data.auditEvents as Array<{ newWorkflowStatus: string }>;
      const statuses = events.map((e) => e.newWorkflowStatus);
      assert.ok(statuses.includes('PROPOSAL_EDITED'));
      assert.ok(statuses.includes('PROPOSAL_ACCEPTED'));
      assert.ok(statuses.includes('EDL_CANDIDATE_GENERATED'));
      assert.ok(statuses.includes('EDL_VALIDATION_PASSED'));
      assert.ok(statuses.includes('EDL_APPROVED'));

      assert.throws(() => {
        db.sqlite.prepare('DELETE FROM video_scene_plan_audit_events;').run();
      }, /VIDEO_SCENE_PLAN_AUDIT_EVENTS_CANNOT_BE_DELETED/);

      // Critical safety check: zero video_editing_jobs or renders triggered automatically
      const jobsRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/jobs`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(jobsRes.json().data.length, 0);
      testsPassed += 3;
    }

    // 13. Scene reordering & description/objective edits via PUT /edit -> rev 3
    let plan3Id = '';
    {
      const dur0 = plan1Scenes[1].endFrame - plan1Scenes[1].startFrame;
      const dur1 = plan1Scenes[0].endFrame - plan1Scenes[0].startFrame;
      const reorderedScenes = [
        {
          ...plan1Scenes[1],
          sceneId: 'scene_reordered_1',
          orderIndex: 0,
          suggestedAssetId: vidB.id,
          objective: 'Capture attention immediately',
          visualIntent: 'Show high-energy CTA clip first',
          explanation: 'Reordered opening CTA moved first',
          startFrame: 0,
          endFrame: dur0,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
        },
        {
          ...plan1Scenes[0],
          sceneId: 'scene_reordered_2',
          orderIndex: 1,
          suggestedAssetId: vidA.id,
          objective: 'Deliver product proof',
          visualIntent: 'Follow with product demonstration clip',
          explanation: 'Product demo moved second',
          startFrame: dur0,
          endFrame: dur0 + dur1,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
        },
      ];

      const reorderRes = await app.inject({
        method: 'PUT',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan2Id}/edit`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {
          expectedRevision: 2,
          scenes: reorderedScenes,
          editNotes: 'Reordered scenes and edited descriptions',
        },
      });
      assert.equal(reorderRes.statusCode, 200);
      assert.equal(reorderRes.json().data.plan.planRevision, 3);
      assert.equal(reorderRes.json().data.plan.scenePlanJson.scenes[0].suggestedAssetId, vidB.id);
      assert.equal(reorderRes.json().data.plan.scenePlanJson.scenes[1].suggestedAssetId, vidA.id);
      plan3Id = reorderRes.json().data.plan.id;
      testsPassed++;
    }

    // 14. Invalid EDL conversion (unassigned visual asset) -> HTTP 422 & persisted EDL_VALIDATION_FAILED state
    let plan4Id = '';
    {
      const missingAssetScenes = [
        {
          ...plan1Scenes[0],
          orderIndex: 0,
          suggestedAssetId: undefined,
        },
        {
          ...plan1Scenes[1],
          orderIndex: 1,
          suggestedAssetId: vidB.id,
        },
      ];
      const edit4 = await app.inject({
        method: 'PUT',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan3Id}/edit`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { expectedRevision: 3, scenes: missingAssetScenes },
      });
      assert.equal(edit4.statusCode, 200);
      plan4Id = edit4.json().data.plan.id;

      const failedAccept = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan4Id}/accept`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {},
      });
      assert.equal(failedAccept.statusCode, 422);

      const rev4Check = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan4Id}/review`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(rev4Check.statusCode, 200);
      assert.equal(rev4Check.json().data.review.workflowStatus, 'EDL_VALIDATION_FAILED');
      assert.ok((rev4Check.json().data.review.validationErrorsJson ?? []).length >= 1);

      const approveFailed = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan4Id}/approve-edl`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {},
      });
      assert.equal(approveFailed.statusCode, 409);
      testsPassed++;
    }

    // 15. Concurrent PUT /edit optimistic lock race -> one 200 (rev 5) and one 409 conflict
    let plan5Id = '';
    {
      const validScenes5 = [
        { ...plan1Scenes[0], orderIndex: 0, suggestedAssetId: vidA.id },
        { ...plan1Scenes[1], orderIndex: 1, suggestedAssetId: vidB.id },
      ];
      const [r1, r2] = await Promise.all([
        app.inject({
          method: 'PUT',
          url: `/v1/video-projects/${projectId}/ai-plans/${plan4Id}/edit`,
          headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
          payload: { expectedRevision: 4, scenes: validScenes5, editNotes: 'Concurrent edit A' },
        }),
        app.inject({
          method: 'PUT',
          url: `/v1/video-projects/${projectId}/ai-plans/${plan4Id}/edit`,
          headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
          payload: { expectedRevision: 4, scenes: validScenes5, editNotes: 'Concurrent edit B' },
        }),
      ]);
      const codes = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
      assert.deepEqual(codes, [200, 409]);
      const winner = r1.statusCode === 200 ? r1 : r2;
      assert.equal(winner.json().data.plan.planRevision, 5);
      plan5Id = winner.json().data.plan.id;
      testsPassed++;
    }

    // 16. Idempotent replay vs conflicting/duplicate approval protection on POST /approve-edl
    {
      // Exact idempotent replay with same key & payload returns 200 + idempotentReplay=true without adding EDL revision
      const replayRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan2Id}/approve-edl`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m67_approve_1',
        },
        payload: { expectedEdlRevision: 0, decisionNotes: 'Explicitly approved by operator' },
      });
      assert.equal(replayRes.statusCode, 200);
      assert.equal(replayRes.json().data.approvedEdlRevision, 1);
      assert.equal(replayRes.json().data.idempotentReplay, true);

      // Reusing same Idempotency-Key with different payload -> 409 IDEMPOTENCY_KEY_CONFLICT
      const conflictIdem = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan2Id}/approve-edl`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m67_approve_1',
        },
        payload: { expectedEdlRevision: 0, decisionNotes: 'Mutated payload' },
      });
      assert.equal(conflictIdem.statusCode, 409);
      assert.equal(conflictIdem.json().error.code, 'IDEMPOTENCY_KEY_CONFLICT');

      // Duplicate approval without key or with a different key -> 409 VIDEO_SCENE_PLAN_CONFLICT
      const dupApprove = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan2Id}/approve-edl`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m67_approve_dup2',
        },
        payload: {},
      });
      assert.equal(dupApprove.statusCode, 409);
      assert.equal(dupApprove.json().error.code, 'VIDEO_SCENE_PLAN_CONFLICT');

      const edlRevs = await mediaRuntime.edlRepo.listRevisions(projectId, 'default');
      assert.equal(edlRevs.length, 1);
      testsPassed++;
    }

    // 17. Asset deletion between /accept and /approve-edl blocked (422) & archived project blocks PUT /edit (409)
    {
      const acc5 = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan5Id}/accept`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {},
      });
      assert.equal(acc5.statusCode, 200);

      // Delete vidB via API (asset is no longer VALIDATED+COMMITTED)
      const delAsset = await app.inject({
        method: 'DELETE',
        url: `/v1/media-assets/${vidB.id}`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(delAsset.statusCode, 200);

      const toctouApprove = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan5Id}/approve-edl`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {},
      });
      assert.equal(toctouApprove.statusCode, 422);
      assert.equal(toctouApprove.json().error.code, 'VIDEO_EDL_ASSET_INVALID');

      // Archive project & verify PUT /edit is blocked with 409
      const projAfter = await mediaRuntime.projectRepo.getByIdInWorkspace(projectId, 'default');
      assert.ok(projAfter);
      const archRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/archive`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { expectedVersion: projAfter.version },
      });
      assert.equal(archRes.statusCode, 200);

      const editArchived = await app.inject({
        method: 'PUT',
        url: `/v1/video-projects/${projectId}/ai-plans/${plan5Id}/edit`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { expectedRevision: 5, scenes: [plan1Scenes[0], plan1Scenes[1]] },
      });
      assert.equal(editArchived.statusCode, 409);
      assert.equal(editArchived.json().error.code, 'VIDEO_PROJECT_STATE_CONFLICT');
      testsPassed++;
    }

    // 18. Final boundary check: EDL rev 1 preserved, zero video_editing_jobs & zero outbox side effects
    {
      const edlRevs = await mediaRuntime.edlRepo.listRevisions(projectId, 'default');
      assert.equal(edlRevs.length, 1);
      assert.ok(edlRevs[0]);
      assert.equal(edlRevs[0].revision, 1);

      const jobsRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/jobs`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(jobsRes.json().data.length, 0);

      const outboxCount = (
        db.sqlite.prepare('SELECT COUNT(*) AS c FROM instaflow_outbox_events;').get() as { c: number }
      ).c;
      assert.equal(outboxCount, 0);

      const renderOutputsCount = (
        db.sqlite.prepare('SELECT COUNT(*) AS c FROM video_render_outputs;').get() as { c: number }
      ).c;
      assert.equal(renderOutputsCount, 0);
      testsPassed++;
    }

    console.log(`\nAI Video Editing V1 M6.7 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m6-7.ts')) {
  runVideoEditingV1M67Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
