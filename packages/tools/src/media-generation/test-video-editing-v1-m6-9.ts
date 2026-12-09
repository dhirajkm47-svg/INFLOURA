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
  SqliteVideoProjectRepository,
  SqliteVideoQualityEvaluationRepository,
  SqliteVideoRenderOutputRepository,
  SqliteVideoRevisionProposalRepository,
  SqliteVideoScenePlanRepository,
  VideoRevisionCycleLimitExceededError,
  VideoRevisionProposalIdempotencyConflictError,
  VideoRevisionProposalStateConflictError,
  VideoEdlRevisionConflictError,
  VideoEdlAssetValidationError,
} from '@infloura/database';
import { ScenePlanV1Schema, type ScenePlanV1 } from '@infloura/schemas';
import { LocalFilesystemMediaObjectStore } from './storage/local-filesystem-store.js';
import { VideoQualityEvaluator } from './evaluation/video-quality-evaluator.js';
import {
  ControlledRevisionEngine,
  ControlledRevisionInputError,
} from './evaluation/controlled-revision-engine.js';

function buildMp4(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

export async function runVideoEditingV1M69Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 10;

  console.log('\nRunning AI Video Editing V1 Milestone 6.9 Controlled Revision & Improvement Engine Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m69-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  try {
    // 1. Verify Migration 68
    {
      const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
      assert.ok(ver.user_version >= 68, `Expected user_version >= 68, got ${ver.user_version}`);
      testsPassed++;
    }

    const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
    const assetRepo = new SqliteMediaAssetRepository(db);
    const projectRepo = new SqliteVideoProjectRepository(db);
    const edlRepo = new SqliteVideoEdlRepository(db);
    const outputRepo = new SqliteVideoRenderOutputRepository(db);
    const planRepo = new SqliteVideoScenePlanRepository(db);
    const planningJobRepo = new SqliteVideoAiPlanningJobRepository(db);
    const evalRepo = new SqliteVideoQualityEvaluationRepository(db);
    const revisionRepo = new SqliteVideoRevisionProposalRepository(db);

    // Seed workspace quota for 'ws_other' to test cross-workspace asset rejection
    db.sqlite
      .prepare(
        `INSERT INTO workspace_storage_quotas (
           workspace_id, max_total_bytes, used_bytes, reserved_bytes, max_concurrent_uploads, active_uploads, created_at, updated_at
         ) VALUES ('ws_other', 100000000, 0, 0, 2, 0, '2026-11-27T00:00:00.000Z', '2026-11-27T00:00:00.000Z');`
      )
      .run();

    const project = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'M6.9 Revision Engine Project',
      createdBy: 'op_m69',
    });

    async function seedVideo(suffix: string, wsId: string, linkToProj: boolean) {
      const bytes = buildMp4();
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const init = await assetRepo.initiateUpload({
        workspaceId: wsId,
        mediaKind: 'VIDEO',
        originalFilename: `m69_${suffix}.mp4`,
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m69_${wsId}_${suffix}`,
        requestHash: `hash_m69_${wsId}_${suffix}`,
        createdBy: 'op_m69',
      });
      const claim = await assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: wsId,
        writerInstanceId: 'boot_m69',
        uploadAttemptToken: `tok_m69_${suffix}`,
        actorSubject: 'op_m69',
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
        workspaceId: wsId,
        uploadAttemptToken: `tok_m69_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: 'video/mp4',
        actorSubject: 'op_m69',
      });
      await assetRepo.transitionCompletedToValidationPending(init.asset.id, wsId, 'op_m69');
      const val = await assetRepo.claimForValidation(init.asset.id, wsId, 'val_m69');
      assert.ok(val);
      const fin = await assetRepo.finishValidationSuccess({
        assetId: init.asset.id,
        workspaceId: wsId,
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
        actorSubject: 'val_m69',
      });
      if (linkToProj) {
        await assetRepo.linkAssetToProject({
          videoProjectId: project.id,
          assetId: fin.id,
          workspaceId: wsId,
          role: 'SOURCE',
          sortOrder: 0,
        });
      }
      return fin;
    }

    const v1 = await seedVideo('v1', 'default', true);
    const v2 = await seedVideo('v2', 'default', true);
    const vOtherWs = await seedVideo('v_other', 'ws_other', false);

    const { job: pJob } = await planningJobRepo.enqueueJob({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_plan_m69_1',
      requestHash: 'req_plan_m69',
      brief: { profile: 'REEL_9_16', targetDurationMs: 6000, brief: 'Launch demo reel', maxAttempts: 3 },
      promptVersion: 'v1',
      correlationId: 'corr_m69',
      actorSubject: 'op_m69',
    });

    const scenePlan: ScenePlanV1 = ScenePlanV1Schema.parse({
      schemaVersion: '1.0',
      projectId: project.id,
      workspaceId: 'default',
      planRevision: 1,
      sourcePlanningJobId: pJob.id,
      promptVersion: 'v1',
      profile: 'REEL_9_16',
      fpsNum: 30,
      fpsDen: 1,
      targetDurationMs: 6000,
      narrativeSummary: 'Launch demo reel summary',
      scenes: [
        {
          sceneId: 'sc_a',
          orderIndex: 0,
          narrativePurpose: 'HOOK',
          objective: 'Open strong',
          startFrame: 0,
          endFrame: 90,
          scriptSegment: 'Wait for this launch!',
          visualIntent: 'Hook shot',
          shotType: 'CLOSE_UP',
          cameraMovement: 'STATIC',
          suggestedAssetId: v1.id,
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 90,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          subtitleOverlayText: 'This dense subtitle text is too long for one second timing',
          confidence: 0.9,
          explanation: 'Hook beat',
        },
        {
          sceneId: 'sc_b',
          orderIndex: 1,
          narrativePurpose: 'CTA',
          objective: 'Deliver CTA',
          startFrame: 90,
          endFrame: 180,
          scriptSegment: 'Try now!',
          visualIntent: 'CTA shot (reuses v1)',
          shotType: 'MEDIUM',
          cameraMovement: 'STATIC',
          suggestedAssetId: v1.id, // triggers REPLACE_ASSET finding
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 90,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          subtitleOverlayText: 'Try now',
          confidence: 0.85,
          explanation: 'CTA beat',
        },
      ],
    });
    const planRec = await planRepo.saveProposedPlan({
      videoProjectId: project.id,
      workspaceId: 'default',
      planningJobId: pJob.id,
      scenePlan,
      createdBy: 'planner',
    });

    const evaluator = new VideoQualityEvaluator({
      projectRepo,
      assetRepo,
      scenePlanRepo: planRepo,
      edlRepo,
      outputRepo,
    });
    const evalReport = await evaluator.evaluateProject({
      projectId: project.id,
      workspaceId: 'default',
      scenePlanId: planRec.id,
    });
    const savedEval = await evalRepo.saveEvaluation({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_eval_m69_1',
      requestHash: 'req_eval_m69',
      targetKind: evalReport.targetKind,
      targetId: evalReport.targetId,
      report: evalReport,
      createdBy: 'op_m69',
    });

    const engine = new ControlledRevisionEngine({
      evalRepo,
      scenePlanRepo: planRepo,
      edlRepo,
      assetRepo,
      revisionRepo,
      store,
    });

    const reuseFinding = savedEval.record.reportJson.findings.find(
      (f) => f.dimension === 'ASSET_RELEVANCE_AND_REUSE'
    );
    assert.ok(reuseFinding, 'Expected ASSET_RELEVANCE_AND_REUSE finding');

    // 2. Propose valid revision from M6.8 finding -> VALIDATED + candidate EDL + before/after diff + NO EDL saved yet
    const prop1 = await engine.proposeRevision({
      projectId: project.id,
      workspaceId: 'default',
      input: {
        evaluationId: savedEval.record.id,
        cycleKey: 'cycle_valid',
        maxAttemptsPerCycle: 5,
        operations: [
          {
            operationType: 'REPLACE_ASSET',
            sourceFindingId: reuseFinding.id,
            rationale: 'Swap repeated v1 on scene sc_b to v2',
            targetSceneId: 'sc_b',
            replacementAssetId: v2.id,
          },
        ],
      },
      idempotencyKey: 'idem_prop_m69_1',
      requestHash: 'req_prop_h1',
      actorSubject: 'op_m69',
    });
    assert.equal(prop1.idempotentReplay, false);
    assert.equal(prop1.proposal.status, 'VALIDATED');
    assert.ok(prop1.proposal.candidateEdlJson);
    assert.ok(prop1.proposal.candidateEdlHash);
    assert.equal(prop1.proposal.beforeAfterDiffJson.length, 1);
    assert.equal(prop1.proposal.beforeAfterDiffJson[0]?.beforeValue, v1.id);
    assert.equal(prop1.proposal.beforeAfterDiffJson[0]?.afterValue, v2.id);
    // Current EDL must STILL be null before explicit approval
    assert.equal(await edlRepo.getCurrentRevision(project.id, 'default'), null);
    testsPassed++;

    // 3. Duplicate / idempotent replay & key conflict
    {
      const replay = await engine.proposeRevision({
        projectId: project.id,
        workspaceId: 'default',
        input: {
          evaluationId: savedEval.record.id,
          cycleKey: 'cycle_valid',
          maxAttemptsPerCycle: 5,
        },
        idempotencyKey: 'idem_prop_m69_1',
        requestHash: 'req_prop_h1',
        actorSubject: 'op_m69',
      });
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.proposal.id, prop1.proposal.id);

      await assert.rejects(
        () =>
          engine.proposeRevision({
            projectId: project.id,
            workspaceId: 'default',
            input: { evaluationId: savedEval.record.id, maxAttemptsPerCycle: 5 },
            idempotencyKey: 'idem_prop_m69_1',
            requestHash: 'req_prop_different',
            actorSubject: 'op_m69',
          }),
        VideoRevisionProposalIdempotencyConflictError
      );
      testsPassed++;
    }

    // 4. Reject cross-workspace asset & unknown source finding
    {
      await assert.rejects(
        () =>
          engine.proposeRevision({
            projectId: project.id,
            workspaceId: 'default',
            input: {
              evaluationId: savedEval.record.id,
              maxAttemptsPerCycle: 5,
              operations: [
                {
                  operationType: 'REPLACE_ASSET',
                  sourceFindingId: reuseFinding.id,
                  rationale: 'Try cross-workspace asset',
                  targetSceneId: 'sc_b',
                  replacementAssetId: vOtherWs.id,
                },
              ],
            },
            idempotencyKey: 'idem_prop_cross_ws',
            requestHash: 'req_cross',
            actorSubject: 'op_m69',
          }),
        ControlledRevisionInputError
      );

      await assert.rejects(
        () =>
          engine.proposeRevision({
            projectId: project.id,
            workspaceId: 'default',
            input: {
              evaluationId: savedEval.record.id,
              maxAttemptsPerCycle: 5,
              operations: [
                {
                  operationType: 'CORRECT_SUBTITLE',
                  sourceFindingId: 'qf_fake_nonexistent',
                  rationale: 'Unbacked edit',
                  targetSceneId: 'sc_a',
                  newSubtitleText: 'Updated',
                },
              ],
            },
            idempotencyKey: 'idem_prop_bad_finding',
            requestHash: 'req_bad_finding',
            actorSubject: 'op_m69',
          }),
        ControlledRevisionInputError
      );
      testsPassed++;
    }

    // 5. Invalid timing produces VALIDATION_FAILED and cannot be approved
    {
      const invalidTiming = await engine.proposeRevision({
        projectId: project.id,
        workspaceId: 'default',
        input: {
          evaluationId: savedEval.record.id,
          cycleKey: 'cycle_invalid',
          maxAttemptsPerCycle: 5,
          operations: [
            {
              operationType: 'ADJUST_TIMING',
              sourceFindingId: reuseFinding.id,
              rationale: 'Introduce gap between scenes',
              targetSceneId: 'sc_b',
              newStartFrame: 120,
              newEndFrame: 180,
            },
          ],
        },
        idempotencyKey: 'idem_prop_bad_timing',
        requestHash: 'req_bad_timing',
        actorSubject: 'op_m69',
      });
      assert.equal(invalidTiming.proposal.status, 'VALIDATION_FAILED');
      assert.ok((invalidTiming.proposal.validationErrorsJson ?? []).length >= 1);

      await assert.rejects(
        () =>
          revisionRepo.approveProposal({
            proposalId: invalidTiming.proposal.id,
            workspaceId: 'default',
            actorSubject: 'op_m69',
          }),
        VideoRevisionProposalStateConflictError
      );
      testsPassed++;
    }

    // 6. Reject & cancel lifecycle + immutable audit triggers + cycle retry cap preventing infinite loop
    {
      const rejProp = await engine.proposeRevision({
        projectId: project.id,
        workspaceId: 'default',
        input: {
          evaluationId: savedEval.record.id,
          cycleKey: 'cycle_capped',
          maxAttemptsPerCycle: 2,
          operations: [
            {
              operationType: 'CORRECT_SUBTITLE',
              sourceFindingId: reuseFinding.id,
              rationale: 'Attempt 1',
              targetSceneId: 'sc_a',
              newSubtitleText: 'Short hook!',
            },
          ],
        },
        idempotencyKey: 'idem_prop_cap_1',
        requestHash: 'req_cap_1',
        actorSubject: 'op_m69',
      });
      const rejected = await revisionRepo.rejectProposal({
        proposalId: rejProp.proposal.id,
        workspaceId: 'default',
        decisionNotes: 'Operator declined',
        actorSubject: 'op_m69',
      });
      assert.equal(rejected.status, 'REJECTED');

      const retried = await engine.retryProposal({
        projectId: project.id,
        workspaceId: 'default',
        sourceProposalId: rejProp.proposal.id,
        idempotencyKey: 'idem_prop_cap_2',
        requestHash: 'req_cap_2',
        actorSubject: 'op_m69',
      });
      assert.equal(retried.proposal.attemptNumber, 2);

      // Cancel attempt 2
      const cancelled = await revisionRepo.cancelProposal({
        proposalId: retried.proposal.id,
        workspaceId: 'default',
        actorSubject: 'op_m69',
      });
      assert.equal(cancelled.status, 'CANCELLED');

      // Attempt 3 exceeds maxAttemptsPerCycle=2 -> blocked
      await assert.rejects(
        () =>
          engine.retryProposal({
            projectId: project.id,
            workspaceId: 'default',
            sourceProposalId: rejProp.proposal.id,
            idempotencyKey: 'idem_prop_cap_3',
            requestHash: 'req_cap_3',
            actorSubject: 'op_m69',
          }),
        VideoRevisionCycleLimitExceededError
      );

      assert.throws(() => {
        db.sqlite.prepare('DELETE FROM video_revision_proposal_events;').run();
      }, /VIDEO_REVISION_PROPOSAL_EVENTS_CANNOT_BE_DELETED/);
      testsPassed += 2;
    }

    // 7-10. Stale version/EDL checks, explicit approval idempotency & duplicate protection, TOCTOU check, zero jobs
    {
      // Stale proposal version
      await assert.rejects(
        () =>
          revisionRepo.approveProposal({
            proposalId: prop1.proposal.id,
            workspaceId: 'default',
            expectedVersion: 99,
            actorSubject: 'op_m69',
          }),
        VideoRevisionProposalStateConflictError
      );

      // Stale expectedEdlRevision
      await assert.rejects(
        () =>
          revisionRepo.approveProposal({
            proposalId: prop1.proposal.id,
            workspaceId: 'default',
            expectedEdlRevision: 5,
            actorSubject: 'op_m69',
          }),
        VideoEdlRevisionConflictError
      );

      // Valid explicit approval with idempotency key
      const approved = await revisionRepo.approveProposal({
        proposalId: prop1.proposal.id,
        workspaceId: 'default',
        expectedVersion: 1,
        expectedEdlRevision: 0,
        idempotencyKey: 'idem_approve_m69_1',
        requestHash: 'req_approve_h1',
        actorSubject: 'op_m69',
      });
      assert.equal(approved.idempotentReplay, false);
      assert.equal(approved.approvedEdlRevision, 1);
      assert.equal(approved.approvedScenePlanRevision, 2);
      assert.equal(approved.proposal.status, 'APPROVED');

      // Idempotent replay succeeds without creating EDL rev 2
      const replayApp = await revisionRepo.approveProposal({
        proposalId: prop1.proposal.id,
        workspaceId: 'default',
        expectedVersion: 1,
        expectedEdlRevision: 0,
        idempotencyKey: 'idem_approve_m69_1',
        requestHash: 'req_approve_h1',
        actorSubject: 'op_m69',
      });
      assert.equal(replayApp.idempotentReplay, true);
      assert.equal(replayApp.approvedEdlRevision, 1);

      // Duplicate approval without same idempotency key fails closed
      await assert.rejects(
        () =>
          revisionRepo.approveProposal({
            proposalId: prop1.proposal.id,
            workspaceId: 'default',
            actorSubject: 'op_m69',
          }),
        VideoRevisionProposalStateConflictError
      );

      // TOCTOU: propose another revision using v2, unlink v2 before approve -> approval blocked with VideoEdlAssetValidationError
      const propToctou = await engine.proposeRevision({
        projectId: project.id,
        workspaceId: 'default',
        input: {
          evaluationId: savedEval.record.id,
          cycleKey: 'cycle_toctou',
          maxAttemptsPerCycle: 5,
          operations: [
            {
              operationType: 'REPLACE_ASSET',
              sourceFindingId: reuseFinding.id,
              rationale: 'Swap to v2 before unlink test',
              targetSceneId: 'sc_b',
              replacementAssetId: v2.id,
            },
          ],
        },
        idempotencyKey: 'idem_prop_toctou',
        requestHash: 'req_toctou',
        actorSubject: 'op_m69',
      });
      assert.equal(propToctou.proposal.status, 'VALIDATED');

      await assetRepo.unlinkAssetFromProject({
        videoProjectId: project.id,
        assetId: v2.id,
        workspaceId: 'default',
      });

      await assert.rejects(
        () =>
          revisionRepo.approveProposal({
            proposalId: propToctou.proposal.id,
            workspaceId: 'default',
            actorSubject: 'op_m69',
          }),
        VideoEdlAssetValidationError
      );

      // Zero automatic render jobs triggered
      const jobsCount = (
        db.sqlite.prepare('SELECT COUNT(*) AS c FROM video_editing_jobs;').get() as { c: number }
      ).c;
      assert.equal(jobsCount, 0);
      testsPassed += 3;
    }

    console.log(`\nAI Video Editing V1 M6.9 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    db.close();
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m6-9.ts')
) {
  runVideoEditingV1M69Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
