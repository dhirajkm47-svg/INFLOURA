import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteMediaAssetRepository,
  SqliteVideoAiPlanningJobRepository,
  SqliteVideoEdlRepository,
  SqliteVideoIntelligentWorkflowRepository,
  SqliteVideoProjectRepository,
  SqliteVideoQualityEvaluationRepository,
  SqliteVideoRenderOutputRepository,
  SqliteVideoRevisionProposalRepository,
  SqliteVideoScenePlanRepository,
  VideoIntelligentWorkflowIdempotencyConflictError,
  VideoIntelligentWorkflowLeaseFencedError,
  VideoIntelligentWorkflowStateConflictError,
} from '@infloura/database';
import { LocalFilesystemMediaObjectStore } from './storage/local-filesystem-store.js';
import { MockScenePlannerProvider } from './planner/scene-planner-provider.js';
import { AiScenePlanningEngine } from './planner/ai-scene-planning-engine.js';
import { AiScenePlanningWorker } from './worker/ai-scene-planning-worker.js';
import { IntelligentEditingOrchestrator } from './orchestrator/intelligent-editing-orchestrator.js';

function buildMp4(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

export async function runVideoEditingV1M612Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 10;

  console.log('\nRunning AI Video Editing V1 Milestone 6.12 Intelligent Editing Orchestrator Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m612-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  try {
    // 1. Verify Migration 69
    {
      const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
      assert.ok(ver.user_version >= 69, `Expected user_version >= 69, got ${ver.user_version}`);
      testsPassed++;
    }

    let nowMs = Date.parse('2026-11-27T10:00:00.000Z');
    const clock = () => new Date(nowMs).toISOString();

    const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
    const assetRepo = new SqliteMediaAssetRepository(db);
    const projectRepo = new SqliteVideoProjectRepository(db);
    const edlRepo = new SqliteVideoEdlRepository(db);
    const outputRepo = new SqliteVideoRenderOutputRepository(db);
    const aiPlanningJobRepo = new SqliteVideoAiPlanningJobRepository(db, { clock });
    const scenePlanRepo = new SqliteVideoScenePlanRepository(db, { clock });
    const qualityEvalRepo = new SqliteVideoQualityEvaluationRepository(db, { clock });
    const revisionRepo = new SqliteVideoRevisionProposalRepository(db, { clock });
    const workflowRepo = new SqliteVideoIntelligentWorkflowRepository(db, { clock });

    const project = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'M6.12 Orchestrator Project',
      createdBy: 'op_m612',
    });

    async function seedVideo(suffix: string) {
      const bytes = buildMp4();
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const init = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: 'VIDEO',
        originalFilename: `m612_${suffix}.mp4`,
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m612_${suffix}`,
        requestHash: `hash_m612_${suffix}`,
        createdBy: 'op_m612',
      });
      const claim = await assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: 'boot_m612',
        uploadAttemptToken: `tok_m612_${suffix}`,
        actorSubject: 'op_m612',
      });
      await store.putStreamToStaging({
        stagingKey: claim.stagingKey,
        stream: Readable.from(bytes),
        maxBytes: 100_000,
        expectedBytes: bytes.length,
      });
      await store.commitStagedObject({
        stagingKey: claim.stagingKey,
        storageKey: claim.storageKey,
        contentType: 'video/mp4',
        expectedSizeBytes: bytes.length,
      });
      await assetRepo.completeUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        uploadAttemptToken: `tok_m612_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: 'video/mp4',
        actorSubject: 'op_m612',
      });
      await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'op_m612');
      const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'val_m612');
      assert.ok(val);
      const fin = await assetRepo.finishValidationSuccess({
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
        actorSubject: 'val_m612',
      });
      await assetRepo.linkAssetToProject({
        videoProjectId: project.id,
        assetId: fin.id,
        workspaceId: 'default',
        role: 'SOURCE',
        sortOrder: 0,
      });
      return fin;
    }

    await seedVideo('v1');
    await seedVideo('v2');

    const provider = new MockScenePlannerProvider();
    const planningEngine = new AiScenePlanningEngine({
      projectRepo,
      assetRepo,
      scenePlanRepo,
      provider,
      store,
    });
    const orchestrator = new IntelligentEditingOrchestrator({
      workflowRepo,
      projectRepo,
      assetRepo,
      aiPlanningJobRepo,
      scenePlanRepo,
      edlRepo,
      outputRepo,
      qualityEvalRepo,
      revisionRepo,
      store,
      provider,
    });

    // 2. Worker disabled by default
    {
      const disabledWorker = new AiScenePlanningWorker({
        jobRepo: aiPlanningJobRepo,
        engine: planningEngine,
        workflowRepo,
        orchestrator,
      });
      assert.equal(disabledWorker.enabled, false);
      assert.equal(await disabledWorker.pollOnce(), 0);
      testsPassed++;
    }

    // 3. Enqueue workflow idempotency, conflict & workspace isolation
    const enq = await workflowRepo.enqueueWorkflow({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_wf_m612_1',
      requestHash: 'req_wf_h1',
      input: {
        brief: {
          profile: 'REEL_9_16',
          targetDurationMs: 6000,
          brief: 'Show demo reel',
          script: 'Hook first! Try now!',
          maxAttempts: 3,
        },
        autoProposeRevisions: true,
        maxAttempts: 3,
      },
      correlationId: 'corr_wf_1',
      createdBy: 'op_m612',
    });
    assert.equal(enq.idempotentReplay, false);
    assert.equal(enq.workflow.status, 'BRIEF_VALIDATED');

    const replay = await workflowRepo.enqueueWorkflow({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_wf_m612_1',
      requestHash: 'req_wf_h1',
      input: enq.workflow.inputJson,
      correlationId: 'corr_wf_1',
      createdBy: 'op_m612',
    });
    assert.equal(replay.idempotentReplay, true);

    await assert.rejects(
      () =>
        workflowRepo.enqueueWorkflow({
          videoProjectId: project.id,
          workspaceId: 'default',
          idempotencyKey: 'idem_wf_m612_1',
          requestHash: 'req_wf_mutated',
          input: enq.workflow.inputJson,
          correlationId: 'corr_wf_1',
          createdBy: 'op_m612',
        }),
      VideoIntelligentWorkflowIdempotencyConflictError
    );
    assert.equal(await workflowRepo.getByIdInWorkspace(enq.workflow.id, 'ws_other'), null);
    testsPassed++;

    // 4-5. Extended AiScenePlanningWorker runs durable pipeline cleanly to AWAITING_HUMAN_REVIEW with ZERO auto-EDL/render
    {
      const worker = new AiScenePlanningWorker({
        jobRepo: aiPlanningJobRepo,
        engine: planningEngine,
        workflowRepo,
        orchestrator,
        enabled: true,
        workerId: 'worker_m612_a',
      });
      assert.equal(await worker.pollOnce(), 1);
      await worker.stop();

      const doneWf = await workflowRepo.getByIdInWorkspace(enq.workflow.id, 'default');
      assert.ok(doneWf);
      assert.equal(doneWf.status, 'AWAITING_HUMAN_REVIEW');
      assert.ok(doneWf.planningJobId);
      assert.ok(doneWf.scenePlanId);
      assert.ok(doneWf.qualityEvaluationId);
      assert.equal(doneWf.leaseOwner, null);

      const events = await workflowRepo.listEventsInWorkspace(doneWf.id, 'default');
      assert.ok(events.some((e) => e.newStatus === 'CONTENT_ANALYZED'));
      assert.ok(events.some((e) => e.newStatus === 'ASSETS_ANALYZED'));
      assert.ok(events.some((e) => e.newStatus === 'QUALITY_EVALUATED'));
      assert.ok(events.some((e) => e.newStatus === 'AWAITING_HUMAN_REVIEW'));

      // Critical boundaries: zero EDL approved & zero render jobs!
      assert.equal(await edlRepo.getCurrentRevision(project.id, 'default'), null);
      const renderCount = (
        db.sqlite.prepare('SELECT COUNT(*) AS c FROM video_editing_jobs;').get() as { c: number }
      ).c;
      assert.equal(renderCount, 0);

      // Cannot authorize render before HUMAN_APPROVED
      await assert.rejects(
        () =>
          workflowRepo.recordExplicitRenderAuthorization({
            workflowId: doneWf.id,
            workspaceId: 'default',
            renderJobId: 'vej_fake',
            actorSubject: 'op_m612',
          }),
        VideoIntelligentWorkflowStateConflictError
      );
      testsPassed += 2;
    }

    // 6-8. Lease fencing, expired lease recovery & process restart resumption
    {
      const enq2 = await workflowRepo.enqueueWorkflow({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_wf_m612_2',
        requestHash: 'req_wf_h2',
        input: enq.workflow.inputJson,
        correlationId: 'corr_wf_2',
        createdBy: 'op_m612',
      });

      const claimedOld = await workflowRepo.claimNextDueWorkflow('worker_crashed', 5000);
      assert.ok(claimedOld);
      const staleEpoch = claimedOld.leaseEpoch;

      // Simulate worker progressing partly to CONTENT_ANALYZED then crashing
      await workflowRepo.checkpointStage({
        workflowId: claimedOld.id,
        workerId: 'worker_crashed',
        leaseEpoch: staleEpoch,
        newStatus: 'CONTENT_ANALYZED',
      });

      // Advance clock past lease expiry & run recovery
      nowMs += 10_000;
      const rec = await workflowRepo.recoverStaleLeases();
      assert.equal(rec.recoveredToRetry, 1);

      // Stale worker attempt using old epoch MUST fail fenced!
      await assert.rejects(
        () =>
          workflowRepo.checkpointStage({
            workflowId: claimedOld.id,
            workerId: 'worker_crashed',
            leaseEpoch: staleEpoch,
            newStatus: 'ASSETS_ANALYZED',
          }),
        VideoIntelligentWorkflowLeaseFencedError
      );

      // Fresh worker picks up recovered workflow & finishes cleanly
      const worker2 = new AiScenePlanningWorker({
        jobRepo: aiPlanningJobRepo,
        engine: planningEngine,
        workflowRepo,
        orchestrator,
        enabled: true,
        workerId: 'worker_m612_b',
      });
      assert.equal(await worker2.pollOnce(), 1);
      await worker2.stop();

      const resumed = await workflowRepo.getByIdInWorkspace(enq2.workflow.id, 'default');
      assert.equal(resumed?.status, 'AWAITING_HUMAN_REVIEW');
      testsPassed += 3;
    }

    // 9-10. Cancellation, retry, immutable event triggers & human decision -> explicit render gate
    {
      const enq3 = await workflowRepo.enqueueWorkflow({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_wf_m612_3',
        requestHash: 'req_wf_h3',
        input: enq.workflow.inputJson,
        correlationId: 'corr_wf_3',
        createdBy: 'op_m612',
      });
      const cancelled = await workflowRepo.cancelWorkflow(enq3.workflow.id, 'default', 'op_m612');
      assert.equal(cancelled.status, 'CANCELLED');

      const retried = await workflowRepo.retryFailedWorkflow(enq3.workflow.id, 'default', 'op_m612');
      assert.equal(retried.status, 'BRIEF_VALIDATED');
      assert.equal(retried.retryGeneration, 1);

      const wf1Approved = await workflowRepo.markHumanDecision({
        workflowId: enq.workflow.id,
        workspaceId: 'default',
        decision: 'HUMAN_APPROVED',
        approvedEdlRevision: 1,
        actorSubject: 'op_m612',
      });
      assert.equal(wf1Approved.status, 'HUMAN_APPROVED');

      const wf1RenderAuth = await workflowRepo.recordExplicitRenderAuthorization({
        workflowId: enq.workflow.id,
        workspaceId: 'default',
        renderJobId: 'vej_explicit_1',
        actorSubject: 'op_m612',
      });
      assert.equal(wf1RenderAuth.status, 'RENDER_AUTHORIZED');
      assert.equal(wf1RenderAuth.renderJobId, 'vej_explicit_1');

      assert.throws(() => {
        db.sqlite.prepare('DELETE FROM video_intelligent_editing_workflow_events;').run();
      }, /VIDEO_INTELLIGENT_WORKFLOW_EVENTS_CANNOT_BE_DELETED/);
      testsPassed += 2;
    }

    console.log(`\nAI Video Editing V1 M6.12 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    db.close();
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m6-12.ts')
) {
  runVideoEditingV1M612Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
