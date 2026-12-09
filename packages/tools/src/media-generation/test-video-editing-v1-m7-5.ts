import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteMediaAssetRepository,
  SqliteVideoAiPlanningJobRepository,
  SqliteVideoEditingJobRepository,
  SqliteVideoEdlRepository,
  SqliteVideoProjectRepository,
  SqliteVideoQualityEvaluationRepository,
  SqliteVideoRenderOutputRepository,
  SqliteVideoRevisionProposalRepository,
  SqliteVideoScenePlanRepository,
  VideoRevisionCycleLimitExceededError,
} from '@infloura/database';
import { ScenePlanV1Schema, VideoEdlV1Schema } from '@infloura/schemas';
import { LocalFilesystemMediaObjectStore } from './storage/local-filesystem-store.js';
import { ControlledRevisionEngine } from './evaluation/controlled-revision-engine.js';
import {
  PostRenderEvaluationError,
  PostRenderQualityEvaluator,
  parseFfmpegBlackDetectStderr,
  parseFfmpegFreezeDetectStderr,
} from './evaluation/post-render-evaluator.js';
import type { IFfmpegBinaryResolver, ResolvedFfmpegBinaries } from './types.js';

function createFakeChildProcess(opts: { code?: number; stdout?: string; stderr?: string }): ChildProcess {
  const proc = new EventEmitter() as any;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = () => true;
  queueMicrotask(() => {
    if (opts.stdout) proc.stdout.emit('data', Buffer.from(opts.stdout, 'utf8'));
    if (opts.stderr) proc.stderr.emit('data', Buffer.from(opts.stderr, 'utf8'));
    proc.emit('close', opts.code ?? 0, null);
  });
  return proc as ChildProcess;
}

function makeFakeMp4Buffer(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

class StubResolver implements IFfmpegBinaryResolver {
  constructor(private readonly available: boolean) {}
  async resolveBinaries(): Promise<ResolvedFfmpegBinaries> {
    if (!this.available) {
      throw new Error('FFmpeg binaries unavailable on host');
    }
    return {
      ffmpegPath: 'C:\\mock\\ffmpeg.exe',
      ffprobePath: 'C:\\mock\\ffprobe.exe',
      source: 'EXPLICIT',
    };
  }
  async checkAvailability(): Promise<{ isAvailable: boolean; binaries?: ResolvedFfmpegBinaries; error?: string }> {
    if (!this.available) {
      return { isAvailable: false, error: 'missing' };
    }
    return {
      isAvailable: true,
      binaries: {
        ffmpegPath: 'C:\\mock\\ffmpeg.exe',
        ffprobePath: 'C:\\mock\\ffprobe.exe',
        source: 'EXPLICIT',
      },
    };
  }
}

export async function runVideoEditingV1M75Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  console.log('\nRunning AI Video Editing V1 Milestone 7.5 Post-Render Quality Evaluation & Controlled Re-Editing Tests...');
  let testsPassed = 0;
  const totalTests = 6;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m7-5-'));

  try {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);
    const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpDir });

    const projectRepo = new SqliteVideoProjectRepository(db);
    const assetRepo = new SqliteMediaAssetRepository(db);
    const jobRepo = new SqliteVideoEditingJobRepository(db);
    const edlRepo = new SqliteVideoEdlRepository(db);
    const outputRepo = new SqliteVideoRenderOutputRepository(db);
    const scenePlanRepo = new SqliteVideoScenePlanRepository(db);
    const aiJobRepo = new SqliteVideoAiPlanningJobRepository(db);

    const proj = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'Post Render Eval Proj',
      createdBy: 'op_m75',
    });

    async function seedLinkedVideo(suffix: string) {
      const bytes = makeFakeMp4Buffer();
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const init = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: 'VIDEO',
        originalFilename: `m75_${suffix}.mp4`,
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m75_${suffix}`,
        requestHash: `hash_m75_${suffix}`,
        createdBy: 'op_m75',
      });
      const claim = await assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: 'boot_m75',
        uploadAttemptToken: `tok_m75_${suffix}`,
        actorSubject: 'op_m75',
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
        uploadAttemptToken: `tok_m75_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: 'video/mp4',
        actorSubject: 'op_m75',
      });
      await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'op_m75');
      const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'val_m75');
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
        actorSubject: 'val_m75',
      });
      await assetRepo.linkAssetToProject({
        videoProjectId: proj.id,
        assetId: fin.id,
        workspaceId: 'default',
        role: 'SOURCE',
        sortOrder: 0,
      });
      return fin;
    }

    const a1 = await seedLinkedVideo('v1');
    const a2 = await seedLinkedVideo('v2');

    // Enqueue a planning job for FK satisfaction
    const { job: pJob } = await aiJobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_plan_m75',
      requestHash: 'req_plan_m75',
      brief: { profile: 'REEL_9_16', targetDurationMs: 4000, brief: 'Hook then solution reveal', maxAttempts: 3 },
      promptVersion: 'v1',
      correlationId: 'corr_m75',
      actorSubject: 'op_m75',
    });

    const evalRepo = new SqliteVideoQualityEvaluationRepository(db);
    const revRepo = new SqliteVideoRevisionProposalRepository(db);

    const planJson = ScenePlanV1Schema.parse({
      schemaVersion: '1.0',
      projectId: proj.id,
      workspaceId: 'default',
      planRevision: 1,
      sourcePlanningJobId: pJob.id,
      promptVersion: 'v1',
      profile: 'REEL_9_16',
      fpsNum: 30,
      fpsDen: 1,
      targetDurationMs: 4000,
      narrativeSummary: 'Hook then solution reveal.',
      scenes: [
        {
          sceneId: 'scene_1',
          orderIndex: 0,
          narrativePurpose: 'HOOK',
          objective: 'Open hook visually',
          startFrame: 0,
          endFrame: 60,
          scriptSegment: 'Stop scrolling right now',
          visualIntent: 'Sharp hook visual',
          shotType: 'CLOSE_UP',
          cameraMovement: 'STATIC',
          suggestedAssetId: a1.id,
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 60,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          subtitleOverlayText: 'Stop scrolling right now',
          confidence: 0.9,
          explanation: 'Strong visual hook',
        },
        {
          sceneId: 'scene_2',
          orderIndex: 1,
          narrativePurpose: 'SOLUTION',
          objective: 'Deliver product benefit',
          startFrame: 60,
          endFrame: 120,
          scriptSegment: 'Save hours weekly',
          visualIntent: 'Product solution shot',
          shotType: 'MEDIUM',
          cameraMovement: 'STATIC',
          suggestedAssetId: a2.id,
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 60,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          subtitleOverlayText: 'Save hours weekly',
          confidence: 0.88,
          explanation: 'Clear payoff scene',
        },
      ],
    });

    const planRec = await scenePlanRepo.saveProposedPlan({
      videoProjectId: proj.id,
      workspaceId: 'default',
      planningJobId: pJob.id,
      scenePlan: planJson,
      createdBy: 'planner',
    });

    const edlJson = VideoEdlV1Schema.parse({
      schemaVersion: '1.0',
      projectId: proj.id,
      workspaceId: 'default',
      edlRevision: 1,
      profile: 'REEL_9_16',
      canvas: {
        width: 1080,
        height: 1920,
        fpsNum: 30,
        fpsDen: 1,
        sar: '1:1',
      },
      safeZone: {
        topMarginPx: 220,
        bottomMarginPx: 320,
        leftMarginPx: 60,
        rightMarginPx: 60,
      },
      videoClips: [
        {
          id: 'clip_1',
          assetId: a1.id,
          sourceInFrame: 0,
          sourceOutFrame: 60,
          sourceFpsNum: 30,
          sourceFpsDen: 1,
          timelineStartFrame: 0,
          timelineEndFrame: 60,
          scaleMode: 'COVER_CENTER',
          transitionIn: { type: 'NONE', durationFrames: 0 },
        },
        {
          id: 'clip_2',
          assetId: a2.id,
          sourceInFrame: 0,
          sourceOutFrame: 60,
          sourceFpsNum: 30,
          sourceFpsDen: 1,
          timelineStartFrame: 60,
          timelineEndFrame: 120,
          scaleMode: 'COVER_CENTER',
          transitionIn: { type: 'NONE', durationFrames: 0 },
        },
      ],
      audioTracks: [],
      subtitles: {
        enabled: true,
        source: {
          kind: 'INLINE_CUES',
          cues: [
            { id: 'cue_1', startFrame: 0, endFrame: 55, text: 'Stop scrolling right now' },
            { id: 'cue_2', startFrame: 62, endFrame: 115, text: 'Save hours weekly' },
          ],
        },
      },
    });

    await edlRepo.saveRevision({
      videoProjectId: proj.id,
      workspaceId: 'default',
      edl: edlJson,
      createdBy: 'op_m75',
    });

    // Ready project + enqueue fake completed render job so FK constraints hold cleanly
    await projectRepo.transitionToReady(proj.id, 'default', proj.version);
    await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_render_job_m75',
      requestHash: 'req_render_job_m75',
    });
    const claimedJob = await jobRepo.claimNextDueJob('worker_m75', 30_000);
    assert.ok(claimedJob);

    const mp4Buf = makeFakeMp4Buffer();
    const mp4Sha = crypto.createHash('sha256').update(mp4Buf).digest('hex');
    const stagingKey1 = `staging/default/renders/r1.mp4`;
    const storageKey1 = `workspaces/default/renders/r1.mp4`;
    await store.putStreamToStaging({
      stagingKey: stagingKey1,
      stream: Readable.from(mp4Buf),
      maxBytes: 100_000,
      expectedBytes: mp4Buf.length,
    });
    await store.commitStagedObject({
      stagingKey: stagingKey1,
      storageKey: storageKey1,
      contentType: 'video/mp4',
      expectedSizeBytes: mp4Buf.length,
    });

    const staged1 = await outputRepo.reserveStagingOutput({
      videoProjectId: proj.id,
      videoEditingJobId: claimedJob.id,
      workspaceId: 'default',
      edlRevision: 1,
      compilerVersion: '1.0',
      compilerPlanHash: 'hash_plan_1',
      leaseEpoch: claimedJob.leaseEpoch,
      attemptNumber: 1,
      estimatedBytes: mp4Buf.length,
      stagingKey: stagingKey1,
      storageKey: storageKey1,
    });
    const committed1 = await outputRepo.commitRenderOutput({
      outputId: staged1.id,
      workspaceId: 'default',
      videoEditingJobId: claimedJob.id,
      expectedLeaseEpoch: claimedJob.leaseEpoch,
      fileSizeBytes: mp4Buf.length,
      sha256Hex: mp4Sha,
      durationMs: 4000,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });

    const revEngine = new ControlledRevisionEngine({
      evalRepo,
      scenePlanRepo,
      edlRepo,
      assetRepo,
      revisionRepo: revRepo,
      store,
    });

    // Test 1: Pure blackdetect and freezedetect stderr parsers
    const blk = parseFfmpegBlackDetectStderr(
      '[blackdetect @ 00] black_start:1.25 black_end:2.05 black_duration:0.80\n'
    );
    const frz = parseFfmpegFreezeDetectStderr(
      '[freezedetect @ 00] lavfi.freezedetect.freeze_start: 2.50\n[freezedetect @ 00] lavfi.freezedetect.freeze_end: 3.90 lavfi.freezedetect.freeze_duration: 1.40\n'
    );
    assert.equal(blk.length, 1);
    assert.equal(blk[0]!.startMs, 1250);
    assert.equal(blk[0]!.durationMs, 800);
    assert.equal(frz.length, 1);
    assert.equal(frz[0]!.startMs, 2500);
    assert.equal(frz[0]!.durationMs, 1400);
    testsPassed++;

    // Test 2: FFmpeg/FFprobe unavailable -> honest UNAVAILABLE signals + offline ISO BMFF verification + idempotency
    const absentEval = new PostRenderQualityEvaluator({
      projectRepo,
      outputRepo,
      edlRepo,
      assetRepo,
      evalRepo,
      scenePlanRepo,
      revisionEngine: revEngine,
      store,
      binaryResolver: new StubResolver(false),
    });
    const resAbsent = await absentEval.evaluateRenderedOutput({
      projectId: proj.id,
      workspaceId: 'default',
      renderOutputId: committed1.id,
      idempotencyKey: 'm75-absent-key-01',
    });
    assert.equal(resAbsent.report.targetKind, 'RENDER_OUTPUT');
    assert.equal(resAbsent.report.measuredFactsSummary.renderOutputVerified, true);
    assert.ok(resAbsent.report.unavailableSignals.some((u) => u.signalName === 'rendered_stream_ffprobe'));
    assert.ok(resAbsent.report.unavailableSignals.some((u) => u.signalName === 'rendered_ffmpeg_black_freeze_silence_detectors'));

    const resReplay = await absentEval.evaluateRenderedOutput({
      projectId: proj.id,
      workspaceId: 'default',
      renderOutputId: committed1.id,
      idempotencyKey: 'm75-absent-key-01',
    });
    assert.equal(resReplay.idempotentReplay, true);
    assert.equal(resReplay.evaluation.id, resAbsent.evaluation.id);
    testsPassed++;

    // Test 3: Mocked FFprobe (duration drift) + mocked FFmpeg (blackdetect + freezedetect) -> MEASURED defects -> VALIDATED revision proposal + preserved EDL/render
    const mockedEvaluator = new PostRenderQualityEvaluator({
      projectRepo,
      outputRepo,
      edlRepo,
      assetRepo,
      evalRepo,
      scenePlanRepo,
      revisionEngine: revEngine,
      store,
      binaryResolver: new StubResolver(true),
      ffprobeFn: async () => ({
        formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
        durationMs: 4900,
        sizeBytes: mp4Buf.length,
        streams: [
          { codecType: 'video', codecName: 'h264', width: 1080, height: 1920, fps: 30 },
          { codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2 },
        ],
      }),
      spawnFn: (_cmd, args) => {
        if (args.includes('-vf')) {
          return createFakeChildProcess({
            code: 0,
            stderr: [
              '[blackdetect @ 00] black_start:1.80 black_end:2.30 black_duration:0.50',
              '[freezedetect @ 00] lavfi.freezedetect.freeze_start: 2.40',
              '[freezedetect @ 00] lavfi.freezedetect.freeze_end: 4.00 lavfi.freezedetect.freeze_duration: 1.60',
              '[Parsed_ebur128_1 @ 00] I: -14.2 LUFS LRA: 4.1 LU',
            ].join('\n'),
          });
        }
        return createFakeChildProcess({ code: 0, stdout: '{}', stderr: '' });
      },
    });

    const defectRes = await mockedEvaluator.evaluateRenderedOutput({
      projectId: proj.id,
      workspaceId: 'default',
      renderOutputId: committed1.id,
      baseScenePlanId: planRec.id,
      proposeControlledRevision: true,
      cycleKey: 'm75-cycle-1',
      maxAttemptsPerCycle: 1,
      idempotencyKey: 'm75-mock-defect-01',
      actorSubject: 'operator-1',
    });

    assert.ok(defectRes.report.findings.some((f) => f.id === 'post-render-duration-mismatch'));
    assert.ok(defectRes.report.findings.some((f) => f.id.startsWith('post-render-black-frame-')));
    assert.ok(defectRes.report.findings.some((f) => f.id.startsWith('post-render-freeze-frame-')));
    assert.ok(defectRes.revisionProposal);
    assert.equal(defectRes.revisionProposal!.status, 'VALIDATED');
    assert.ok(defectRes.revisionProposal!.beforeAfterDiffJson.length > 0);
    assert.ok(defectRes.revisionProposal!.candidateEdlJson);
    const currentEdl = await edlRepo.getCurrentRevision(proj.id, 'default');
    assert.equal(currentEdl!.revision, 1);
    const existingOutput = await outputRepo.getByIdInWorkspace(committed1.id, 'default');
    assert.equal(existingOutput!.status, 'COMMITTED');
    testsPassed++;

    // Test 4: Bounded cycle cap blocks duplicate runaway re-edit loop
    await assert.rejects(
      () =>
        mockedEvaluator.evaluateRenderedOutput({
          projectId: proj.id,
          workspaceId: 'default',
          renderOutputId: committed1.id,
          baseScenePlanId: planRec.id,
          proposeControlledRevision: true,
          cycleKey: 'm75-cycle-1',
          maxAttemptsPerCycle: 1,
          idempotencyKey: 'm75-mock-defect-02',
          actorSubject: 'operator-1',
        }),
      (err: unknown) => err instanceof VideoRevisionCycleLimitExceededError
    );
    testsPassed++;

    // Test 5: Corrupt ISO BMFF render file produces CRITICAL MEASURED finding
    const badBytes = Buffer.from('not-an-mp4-container-at-all', 'utf8');
    const badStagingKey = `staging/default/renders/corrupt.mp4`;
    const badStorageKey = `workspaces/default/renders/corrupt.mp4`;
    await store.putStreamToStaging({
      stagingKey: badStagingKey,
      stream: Readable.from(badBytes),
      maxBytes: 100_000,
      expectedBytes: badBytes.length,
    });
    await store.commitStagedObject({
      stagingKey: badStagingKey,
      storageKey: badStorageKey,
      contentType: 'video/mp4',
      expectedSizeBytes: badBytes.length,
    });
    const badStaged = await outputRepo.reserveStagingOutput({
      videoProjectId: proj.id,
      videoEditingJobId: claimedJob.id,
      workspaceId: 'default',
      edlRevision: 1,
      compilerVersion: '1.0',
      compilerPlanHash: 'hash_plan_bad',
      leaseEpoch: claimedJob.leaseEpoch,
      attemptNumber: 2,
      estimatedBytes: badBytes.length,
      stagingKey: badStagingKey,
      storageKey: badStorageKey,
    });
    const badCommitted = await outputRepo.commitRenderOutput({
      outputId: badStaged.id,
      workspaceId: 'default',
      videoEditingJobId: claimedJob.id,
      expectedLeaseEpoch: claimedJob.leaseEpoch,
      fileSizeBytes: badBytes.length,
      sha256Hex: crypto.createHash('sha256').update(badBytes).digest('hex'),
      durationMs: 4000,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    const corruptRes = await absentEval.evaluateRenderedOutput({
      projectId: proj.id,
      workspaceId: 'default',
      renderOutputId: badCommitted.id,
      idempotencyKey: 'm75-corrupt-01',
    });
    assert.equal(corruptRes.report.measuredFactsSummary.renderOutputVerified, false);
    assert.ok(corruptRes.report.findings.some((f) => f.id === 'post-render-corrupt-container' && f.severity === 'CRITICAL'));
    testsPassed++;

    // Test 6: STAGING (non-committed) render output or missing file rejected cleanly
    const stagingOnly = await outputRepo.reserveStagingOutput({
      videoProjectId: proj.id,
      videoEditingJobId: claimedJob.id,
      workspaceId: 'default',
      edlRevision: 1,
      compilerVersion: '1.0',
      compilerPlanHash: 'hash_plan_stg',
      leaseEpoch: claimedJob.leaseEpoch,
      attemptNumber: 3,
      estimatedBytes: mp4Buf.length,
      stagingKey: `staging/default/renders/stg.mp4`,
      storageKey: `workspaces/default/renders/stg.mp4`,
    });
    await assert.rejects(
      () =>
        absentEval.evaluateRenderedOutput({
          projectId: proj.id,
          workspaceId: 'default',
          renderOutputId: stagingOnly.id,
        }),
      (err: unknown) => err instanceof PostRenderEvaluationError && err.code === 'RENDER_OUTPUT_NOT_COMMITTED'
    );
    await fs.unlink(await store.resolveContainmentSafePath(badStorageKey));
    await assert.rejects(
      () =>
        absentEval.evaluateRenderedOutput({
          projectId: proj.id,
          workspaceId: 'default',
          renderOutputId: badCommitted.id,
        }),
      (err: unknown) => err instanceof PostRenderEvaluationError && err.code === 'RENDER_FILE_MISSING'
    );
    testsPassed++;

    db.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log(`\nAI Video Editing V1 M7.5 Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('test-video-editing-v1-m7-5.ts')) {
  runVideoEditingV1M75Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
