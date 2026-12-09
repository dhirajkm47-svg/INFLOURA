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
} from '@infloura/database';
import {
  AudioIntelligenceReportV1Schema,
  MultimodalAssetAnalysisResultV1Schema,
  ScenePlanV1Schema,
} from '@infloura/schemas';
import { LocalFilesystemMediaObjectStore } from './storage/local-filesystem-store.js';
import { AssetIntelligenceService } from './intelligence/asset-intelligence.js';
import { VideoQualityEvaluator } from './evaluation/video-quality-evaluator.js';
import { ControlledRevisionEngine } from './evaluation/controlled-revision-engine.js';
import { EvidenceGroundedDirector } from './evaluation/evidence-grounded-editor.js';

function buildMp4(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

export async function runVideoEditingV1M74Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 6;

  console.log('\nRunning AI Video Editing V1 Milestone 7.4 Evidence-Grounded AI-Directed Editing Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m74-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  try {
    const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
    const assetRepo = new SqliteMediaAssetRepository(db);
    const projectRepo = new SqliteVideoProjectRepository(db);
    const edlRepo = new SqliteVideoEdlRepository(db);
    const outputRepo = new SqliteVideoRenderOutputRepository(db);
    const planRepo = new SqliteVideoScenePlanRepository(db);
    const planningJobRepo = new SqliteVideoAiPlanningJobRepository(db);
    const evalRepo = new SqliteVideoQualityEvaluationRepository(db);
    const revisionRepo = new SqliteVideoRevisionProposalRepository(db);

    const project = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'M7.4 Evidence Director Project',
      createdBy: 'op_m74',
    });

    async function seedVideo(suffix: string) {
      const bytes = buildMp4();
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const init = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: 'VIDEO',
        originalFilename: `m74_${suffix}.mp4`,
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m74_${suffix}`,
        requestHash: `hash_m74_${suffix}`,
        createdBy: 'op_m74',
      });
      const claim = await assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: 'boot_m74',
        uploadAttemptToken: `tok_m74_${suffix}`,
        actorSubject: 'op_m74',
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
        uploadAttemptToken: `tok_m74_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: 'video/mp4',
        actorSubject: 'op_m74',
      });
      await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'op_m74');
      const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'val_m74');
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
          sizeBytes: bytes.length,
          sha256Hex: sha,
        },
        actorSubject: 'val_m74',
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

    const v1 = await seedVideo('v1');
    const v2 = await seedVideo('v2');

    const { job: pJob } = await planningJobRepo.enqueueJob({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_plan_m74',
      requestHash: 'req_plan_m74',
      brief: { profile: 'REEL_9_16', targetDurationMs: 6000, brief: 'Launch demo reel', maxAttempts: 3 },
      promptVersion: 'v1',
      correlationId: 'corr_m74',
      actorSubject: 'op_m74',
    });

    const scenePlan = ScenePlanV1Schema.parse({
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
      narrativeSummary: 'Product reel summary',
      scenes: [
        {
          sceneId: 'sc_1',
          orderIndex: 0,
          narrativePurpose: 'HOOK',
          objective: 'Hook viewers',
          startFrame: 0,
          endFrame: 90,
          scriptSegment: 'Wait for this launch!',
          visualIntent: 'Product closeup',
          shotType: 'CLOSE_UP',
          cameraMovement: 'STATIC',
          suggestedAssetId: v1.id,
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 90,
          transitionToNext: { type: 'CROSSFADE', durationFrames: 90 }, // Overly long crossfade
          subtitleOverlayText: 'This dense caption has too many words squeezed into short duration',
          confidence: 0.9,
          explanation: 'Hook scene',
        },
        {
          sceneId: 'sc_2',
          orderIndex: 1,
          narrativePurpose: 'CTA',
          objective: 'Show repeated asset',
          startFrame: 0,
          endFrame: 180,
          scriptSegment: 'Try today!',
          visualIntent: 'Repeated shot',
          shotType: 'MEDIUM',
          cameraMovement: 'STATIC',
          suggestedAssetId: v1.id, // triggers REPLACE_ASSET finding -> replace with v2
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 180,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          subtitleOverlayText: 'Try now',
          confidence: 0.85,
          explanation: 'CTA scene',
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

    const evaluator = new VideoQualityEvaluator({
      projectRepo,
      assetRepo,
      scenePlanRepo: planRepo,
      edlRepo,
      outputRepo,
    });
    const qRep = await evaluator.evaluateProject({
      projectId: project.id,
      workspaceId: 'default',
    });
    const savedEval = await evalRepo.saveEvaluation({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_eval_m74',
      requestHash: 'req_eval_m74',
      targetKind: qRep.targetKind,
      targetId: qRep.targetId,
      report: qRep,
      createdBy: 'op_m74',
    });

    const assetIntel = new AssetIntelligenceService({ assetRepo, store });
    const revisionEngine = new ControlledRevisionEngine({
      evalRepo,
      scenePlanRepo: planRepo,
      edlRepo,
      assetRepo,
      revisionRepo,
      store,
    });
    const director = new EvidenceGroundedDirector({ assetIntel, revisionEngine });

    // 1-2. Without visual/audio inputs -> honestly marks unavailable without fabricating observation
    {
      const bundle = await director.generateEvidenceGroundedPlan({
        projectId: project.id,
        workspaceId: 'default',
        scenePlan,
        qualityReport: qRep,
      });
      assert.equal(bundle.visualEvidenceAvailable, false);
      assert.equal(bundle.acousticEvidenceAvailable, false);
      assert.ok(bundle.unavailableEvidenceNotes.length >= 2);
      assert.ok(bundle.recommendations.some((r) => r.evidenceProvenance === 'UNAVAILABLE'));
      assert.ok(!bundle.recommendations.some((r) => r.evidenceProvenance === 'ACTUAL_VISUAL_EVIDENCE'));
      testsPassed += 2;
    }

    // 3-6. With grounded ACTUAL_VISUAL_ANALYSIS + MEASURED audio evidence -> generates cited recs & VALIDATED proposal (zero direct EDL alteration)
    {
      const fakeSha = 'a'.repeat(64);
      const visAnalysis = MultimodalAssetAnalysisResultV1Schema.parse({
        schemaVersion: '1.0',
        assetId: v1.id,
        workspaceId: 'default',
        mediaKind: 'VIDEO',
        analysisMode: 'PROVIDER_INTERPRETATION',
        evidenceOrigin: 'PROVIDER_INTERPRETATION',
        resultStatus: 'ACTUAL_VISUAL_ANALYSIS',
        submittedImageEvidenceToProvider: true,
        isMetadataOnlyFallback: false,
        providerName: 'test-vision',
        capabilities: {
          supportsImages: true,
          supportsVideoFrames: true,
          textTransportOnly: false,
          maxImagesPerRequest: 4,
          maxImageBytes: 100000,
        },
        frameSamples: [
          {
            assetId: v1.id,
            timestampMs: 1500,
            frameIndex: 0,
            mimeType: 'image/png',
            byteSize: 256,
            sha256Hex: fakeSha,
            extractionMethod: 'LOCAL_FRAME_SAMPLE',
          },
        ],
        visualObservations: [
          {
            timestampMs: 1500,
            frameIndex: 0,
            evidenceOrigin: 'PROVIDER_INTERPRETATION',
            summary: 'Person demonstrates smartphone product',
            detectedSubjects: ['smartphone', 'presenter'],
            confidence: 0.91,
          },
        ],
        unavailableReasons: [],
        correlationId: 'corr_m74_vis',
        latencyMs: 12,
        analyzedAt: new Date().toISOString(),
      });

      const audReport = AudioIntelligenceReportV1Schema.parse({
        schemaVersion: '1.0',
        assetId: v1.id,
        workspaceId: 'default',
        hasAudioStream: true,
        durationMs: 12_000,
        sampleRateHz: 48000,
        channels: 2,
        codecName: 'aac',
        metadataOrigin: 'MEASURED',
        silenceSegments: [],
        silenceDetectionOrigin: 'MEASURED',
        integratedLufs: -11.5,
        loudnessRangeLu: 4.5,
        truePeakDbtp: 0.4,
        clippingDetected: true,
        loudnessOrigin: 'MEASURED',
        speechActivityBasis: 'UNAVAILABLE',
        transcriptSegments: [],
        transcriptionExecuted: false,
        unavailableReasons: [],
        correlationId: 'corr_m74_aud',
        analyzedAt: new Date().toISOString(),
      });

      const bundle = await director.generateEvidenceGroundedPlan({
        projectId: project.id,
        workspaceId: 'default',
        scenePlan,
        qualityEvaluationId: savedEval.record.id,
        qualityReport: savedEval.record.reportJson,
        visualAnalyses: [visAnalysis],
        audioAnalyses: [audReport],
        createCandidateRevisionProposal: true,
        actorSubject: 'op_m74',
      });

      assert.equal(bundle.visualEvidenceAvailable, true);
      assert.equal(bundle.acousticEvidenceAvailable, true);
      assert.ok(bundle.recommendations.some((r) => r.evidenceProvenance === 'ACTUAL_VISUAL_EVIDENCE'));
      assert.ok(bundle.recommendations.some((r) => r.evidenceProvenance === 'MEASURED_AUDIO_EVIDENCE'));
      assert.ok(bundle.recommendations.some((r) => r.proposedOperation?.replacementAssetId === v2.id));
      assert.ok(bundle.validatedRevisionProposal);
      assert.equal(bundle.validatedRevisionProposal.status, 'VALIDATED');

      // Approved EDL remains completely untouched!
      assert.equal(await edlRepo.getCurrentRevision(project.id, 'default'), null);
      testsPassed += 4;
    }

    console.log(`\nAI Video Editing V1 M7.4 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    db.close();
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m7-4.ts')
) {
  runVideoEditingV1M74Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
