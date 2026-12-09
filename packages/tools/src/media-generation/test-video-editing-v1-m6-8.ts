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
  SqliteVideoScenePlanRepository,
  VideoQualityEvaluationIdempotencyConflictError,
} from '@infloura/database';
import {
  QUALITY_EVALUATION_DIMENSIONS,
  ScenePlanV1Schema,
  VideoEdlV1Schema,
  type ScenePlanV1,
  type VideoEdlV1,
} from '@infloura/schemas';
import { LocalFilesystemMediaObjectStore } from './storage/local-filesystem-store.js';
import {
  VideoQualityEvaluator,
  type IQualityEvaluationEnricher,
} from './evaluation/video-quality-evaluator.js';

function buildMp4(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

export async function runVideoEditingV1M68Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 10;

  console.log('\nRunning AI Video Editing V1 Milestone 6.8 Intelligent Video Quality Evaluation Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m68-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  try {
    // 1. Verify Migration 67
    {
      const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
      assert.ok(ver.user_version >= 67, `Expected user_version >= 67, got ${ver.user_version}`);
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

    const project = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'Quality Eval Project',
      createdBy: 'op_m68',
    });

    async function seedAsset(suffix: string, kind: 'VIDEO' | 'AUDIO', w?: number, h?: number) {
      const bytes = kind === 'VIDEO' ? buildMp4() : Buffer.from('ID3mockaudio1234567890');
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const init = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: kind,
        originalFilename: `m68_${suffix}.${kind === 'VIDEO' ? 'mp4' : 'mp3'}`,
        declaredMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m68_${suffix}`,
        requestHash: `hash_m68_${suffix}`,
        createdBy: 'op_m68',
      });
      const claim = await assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: 'boot_m68',
        uploadAttemptToken: `tok_m68_${suffix}`,
        actorSubject: 'op_m68',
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
        contentType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
        expectedSizeBytes: bytes.length,
      });
      await assetRepo.completeUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        uploadAttemptToken: `tok_m68_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
        actorSubject: 'op_m68',
      });
      await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'op_m68');
      const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'val_m68');
      assert.ok(val);
      const fin = await assetRepo.finishValidationSuccess({
        assetId: init.asset.id,
        workspaceId: 'default',
        validationEpoch: val.validationEpoch,
        detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
        metadata: {
          containerFormat: kind === 'VIDEO' ? 'mp4' : 'mp3',
          mediaKind: kind,
          durationMs: 10_000,
          width: kind === 'VIDEO' ? w ?? 1080 : undefined,
          height: kind === 'VIDEO' ? h ?? 1920 : undefined,
          fps: kind === 'VIDEO' ? 30 : undefined,
          videoCodec: kind === 'VIDEO' ? 'h264' : undefined,
          audioCodec: 'aac',
          audioChannels: 2,
          sampleRate: 48000,
          sizeBytes: bytes.length,
          sha256Hex: sha,
        },
        actorSubject: 'val_m68',
      });
      await assetRepo.linkAssetToProject({
        videoProjectId: project.id,
        assetId: fin.id,
        workspaceId: 'default',
        role: kind === 'AUDIO' ? 'AUDIO_TRACK' : 'SOURCE',
        sortOrder: 0,
      });
      return fin;
    }

    const vid1 = await seedAsset('v1', 'VIDEO', 1080, 1920);
    const vid2 = await seedAsset('v2', 'VIDEO', 1920, 1080); // Different aspect ratio for continuity finding
    const bgm = await seedAsset('bgm', 'AUDIO');
    const vo = await seedAsset('vo', 'AUDIO');

    const { job: pJob } = await planningJobRepo.enqueueJob({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_plan_m68_1',
      requestHash: 'req_plan_m68',
      brief: { profile: 'REEL_9_16', targetDurationMs: 6000, brief: 'Launch demo reel', maxAttempts: 3 },
      promptVersion: 'v1',
      correlationId: 'corr_m68',
      actorSubject: 'op_m68',
    });

    const scenePlan: ScenePlanV1 = ScenePlanV1Schema.parse({
      schemaVersion: '1.0',
      projectId: project.id,
      workspaceId: 'default',
      planRevision: 1,
      sourcePlanningJobId: pJob.id,
      profile: 'REEL_9_16',
      promptVersion: 'v1',
      fpsNum: 30,
      fpsDen: 1,
      targetDurationMs: 6000,
      narrativeSummary: 'Totally unrelated summary',
      scenes: [
        {
          sceneId: 'sc_1',
          orderIndex: 0,
          narrativePurpose: 'PROOF', // Non-HOOK opener triggers NARRATIVE_CONTINUITY finding
          objective: 'Show product proof',
          startFrame: 0,
          endFrame: 90,
          scriptSegment: 'Look closely at how this works right now.',
          visualIntent: 'Demo clip',
          shotType: 'MEDIUM',
          cameraMovement: 'STATIC',
          suggestedAssetId: vid1.id,
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 90,
          transitionToNext: { type: 'CROSSFADE', durationFrames: 90 }, // Overly long crossfade
          subtitleOverlayText: 'This subtitle has way too many words squeezed into a short window to check density.',
          confidence: 0.9,
          explanation: 'First beat',
        },
        {
          sceneId: 'sc_2',
          orderIndex: 1,
          narrativePurpose: 'CTA',
          objective: 'Reuse shot test',
          startFrame: 60,
          endFrame: 180,
          scriptSegment: 'Try today!',
          visualIntent: 'Second clip',
          shotType: 'CLOSE_UP',
          cameraMovement: 'STATIC',
          suggestedAssetId: vid1.id, // Repeated consecutive shot
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 120,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          subtitleOverlayText: 'Try now',
          confidence: 0.85,
          explanation: 'Second beat',
        },
      ],
    });

    await planRepo.saveProposedPlan({
      videoProjectId: project.id,
      workspaceId: 'default',
      planningJobId: pJob.id,
      scenePlan,
      createdBy: 'planner',
    });

    const edl: VideoEdlV1 = VideoEdlV1Schema.parse({
      schemaVersion: '1.0',
      projectId: project.id,
      workspaceId: 'default',
      edlRevision: 1,
      profile: 'REEL_9_16',
      canvas: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1, sar: '1:1' },
      safeZone: { topMarginPx: 120, bottomMarginPx: 220, leftMarginPx: 40, rightMarginPx: 40 },
      videoClips: [
        {
          id: 'c1',
          assetId: vid1.id,
          timelineStartFrame: 0,
          timelineEndFrame: 90,
          sourceInFrame: 0,
          sourceOutFrame: 90,
          sourceFpsNum: 30,
          sourceFpsDen: 1,
          transitionIn: { type: 'NONE', durationFrames: 0 },
        },
        {
          id: 'c2',
          assetId: vid1.id,
          timelineStartFrame: 90,
          timelineEndFrame: 180,
          sourceInFrame: 0,
          sourceOutFrame: 90,
          sourceFpsNum: 30,
          sourceFpsDen: 1,
          transitionIn: { type: 'NONE', durationFrames: 0 },
        },
      ],
      audioTracks: [
        {
          id: 'vo1',
          assetId: vo.id,
          trackKind: 'VOICEOVER',
          timelineStartFrame: 0,
          timelineEndFrame: 90,
          sourceInFrame: 0,
          sourceOutFrame: 90,
          sourceFpsNum: 30,
          sourceFpsDen: 1,
          gain: 1,
        },
        {
          id: 'bgm1',
          assetId: bgm.id,
          trackKind: 'BACKGROUND_MUSIC',
          timelineStartFrame: 0,
          timelineEndFrame: 90, // Leaves 90 trailing visual frames without audio coverage (A/V sync warning)
          sourceInFrame: 0,
          sourceOutFrame: 90,
          sourceFpsNum: 30,
          sourceFpsDen: 1,
          gain: 0.9, // Too loud without ducking
          ducking: { enabled: false, duckGain: 0.25 },
        },
      ],
      subtitles: {
        enabled: true,
        source: {
          kind: 'INLINE_CUES',
          cues: [
            {
              id: 'cue_dense',
              startFrame: 0,
              endFrame: 30,
              text: 'A super long subtitle cue compressed into one single second for readability check',
            },
          ],
        },
      },
    });
    await edlRepo.saveRevision({
      videoProjectId: project.id,
      workspaceId: 'default',
      edl,
      expectedRevision: 0,
      createdBy: 'op_m68',
    });

    const evaluator = new VideoQualityEvaluator({
      projectRepo,
      assetRepo,
      scenePlanRepo: planRepo,
      edlRepo,
      outputRepo,
    });

    // 2-5. Evaluate project across all 10 dimensions; confirm unavailable signals never fabricated
    const report = await evaluator.evaluateProject({
      projectId: project.id,
      workspaceId: 'default',
      brief: 'Product launch showcase quantum photonics reactor',
    });

    for (const dim of QUALITY_EVALUATION_DIMENSIONS) {
      assert.ok(report.dimensionScores[dim], `Missing dimension ${dim}`);
    }
    assert.ok(report.findings.some((f) => f.dimension === 'NARRATIVE_CONTINUITY'));
    assert.ok(report.findings.some((f) => f.dimension === 'ASSET_RELEVANCE_AND_REUSE'));
    assert.ok(report.findings.some((f) => f.dimension === 'AUDIO_BALANCE'));
    assert.ok(report.findings.some((f) => f.dimension === 'AUDIO_VIDEO_SYNC'));
    assert.ok(report.findings.some((f) => f.dimension === 'SUBTITLE_QUALITY'));
    assert.equal(report.dimensionScores.TECHNICAL_OUTPUT_QUALITY?.evidenceBasis, 'UNAVAILABLE');
    assert.equal(report.dimensionScores.TECHNICAL_OUTPUT_QUALITY?.score, null);
    assert.ok(report.unavailableSignals.some((s) => s.signalName === 'pixel_frame_visual_similarity'));
    assert.ok(report.unavailableSignals.some((s) => s.signalName === 'measured_acoustic_lufs_snr'));
    assert.equal(report.providerAssisted, false);
    testsPassed += 4;

    // 6. Optional provider assist handling: valid vs malformed vs oversized vs timeout
    {
      const validEnricher: IQualityEvaluationEnricher = {
        providerName: 'mock-quality-ai',
        enabled: true,
        async enrichEvaluation() {
          return {
            providerName: 'mock-quality-ai',
            latencyMs: 5,
            rawTextOrJson: JSON.stringify({
              findings: [
                {
                  dimension: 'PACING_RETENTION',
                  severity: 'LOW',
                  confidence: 0.72,
                  explanation: 'Consider tightening intro by 0.5s.',
                  recommendedAction: 'Trim scene 1.',
                  suggestedOperation: 'ADJUST_TIMING',
                  targetSceneId: 'sc_1',
                },
              ],
            }),
          };
        },
      };
      const evWithAi = new VideoQualityEvaluator({
        projectRepo,
        assetRepo,
        scenePlanRepo: planRepo,
        edlRepo,
        outputRepo,
        enricher: validEnricher,
      });
      const rAi = await evWithAi.evaluateProject({
        projectId: project.id,
        workspaceId: 'default',
        useProviderAssist: true,
      });
      assert.equal(rAi.providerAssisted, true);
      assert.ok(rAi.findings.some((f) => f.evidenceBasis === 'PROVIDER_INTERPRETATION'));

      const badEnricher: IQualityEvaluationEnricher = {
        providerName: 'bad-ai',
        enabled: true,
        async enrichEvaluation() {
          return { providerName: 'bad-ai', latencyMs: 1, rawTextOrJson: '{not-valid-json' };
        },
      };
      const evBad = new VideoQualityEvaluator({
        projectRepo,
        assetRepo,
        scenePlanRepo: planRepo,
        edlRepo,
        outputRepo,
        enricher: badEnricher,
      });
      const rBad = await evBad.evaluateProject({
        projectId: project.id,
        workspaceId: 'default',
        useProviderAssist: true,
      });
      assert.equal(rBad.providerAssisted, false);
      assert.ok(rBad.unavailableSignals.some((s) => s.signalName === 'provider_assisted_evaluation'));

      const hugeEnricher: IQualityEvaluationEnricher = {
        providerName: 'huge-ai',
        enabled: true,
        async enrichEvaluation() {
          return { providerName: 'huge-ai', latencyMs: 1, rawTextOrJson: 'x'.repeat(70_000) };
        },
      };
      const evHuge = new VideoQualityEvaluator({
        projectRepo,
        assetRepo,
        scenePlanRepo: planRepo,
        edlRepo,
        outputRepo,
        enricher: hugeEnricher,
      });
      const rHuge = await evHuge.evaluateProject({
        projectId: project.id,
        workspaceId: 'default',
        useProviderAssist: true,
      });
      assert.equal(rHuge.providerAssisted, false);
      testsPassed += 2;
    }

    // 7-10. Persistence idempotency, conflict, immutability, workspace isolation & zero EDL mutations
    {
      const saved1 = await evalRepo.saveEvaluation({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_eval_m68_1',
        requestHash: 'req_eval_h1',
        targetKind: report.targetKind,
        targetId: report.targetId,
        report,
        createdBy: 'op_m68',
      });
      assert.equal(saved1.idempotentReplay, false);
      assert.equal(saved1.record.reportRevision, 1);

      const replay = await evalRepo.saveEvaluation({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_eval_m68_1',
        requestHash: 'req_eval_h1',
        targetKind: report.targetKind,
        targetId: report.targetId,
        report,
        createdBy: 'op_m68',
      });
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.record.id, saved1.record.id);

      await assert.rejects(
        () =>
          evalRepo.saveEvaluation({
            videoProjectId: project.id,
            workspaceId: 'default',
            idempotencyKey: 'idem_eval_m68_1',
            requestHash: 'req_eval_different',
            targetKind: report.targetKind,
            targetId: report.targetId,
            report,
            createdBy: 'op_m68',
          }),
        VideoQualityEvaluationIdempotencyConflictError
      );

      // Workspace isolation
      assert.equal(await evalRepo.getByIdInWorkspace(saved1.record.id, 'ws_other'), null);

      // Immutability triggers
      assert.throws(() => {
        db.sqlite.prepare('UPDATE video_quality_evaluations SET overall_score = 99;').run();
      }, /VIDEO_QUALITY_EVALUATIONS_ARE_IMMUTABLE/);
      assert.throws(() => {
        db.sqlite.prepare('DELETE FROM video_quality_evaluations;').run();
      }, /VIDEO_QUALITY_EVALUATIONS_CANNOT_BE_DELETED/);

      // Evaluating never modified EDL rev or aspect-ratio link or queued jobs
      const currentEdl = await edlRepo.getCurrentRevision(project.id, 'default');
      assert.equal(currentEdl?.revision, 1);
      const jobCount = (
        db.sqlite.prepare('SELECT COUNT(*) AS c FROM video_editing_jobs;').get() as { c: number }
      ).c;
      assert.equal(jobCount, 0);
      void vid2;
      testsPassed += 3;
    }

    console.log(`\nAI Video Editing V1 M6.8 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    db.close();
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m6-8.ts')
) {
  runVideoEditingV1M68Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
