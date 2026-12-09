import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteMediaAssetRepository,
  SqliteVideoProjectRepository,
} from '@infloura/database';
import {
  AudioIntelligenceReportV1Schema,
  ScenePlanV1Schema,
  VideoEdlV1Schema,
} from '@infloura/schemas';
import { LocalFilesystemMediaObjectStore } from './storage/local-filesystem-store.js';
import { FfmpegBinaryResolver } from './ffmpeg/binary-resolver.js';
import {
  AudioIntelligenceError,
  AudioSubtitleAnalyzer,
  DisabledSpeechTranscriptionProvider,
  MockSpeechTranscriptionProvider,
} from './intelligence/audio-subtitle-analyzer.js';

export async function runVideoEditingV1M73Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 7.3 Audio Intelligence & Subtitle Sync Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m73-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  try {
    const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
    const assetRepo = new SqliteMediaAssetRepository(db);
    const projectRepo = new SqliteVideoProjectRepository(db);
    const project = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'M7.3 Audio Project',
      createdBy: 'op_m73',
    });

    async function seedAudioOrVideo(suffix: string, kind: 'AUDIO' | 'VIDEO', withAudio: boolean) {
      const bytes = kind === 'AUDIO' ? Buffer.from('ID3mockmp3bytes123456') : Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom\x00\x00\x00\x10moovpayload!\x00\x00\x00\x14mdatmediabytes12', 'binary');
      const mime = kind === 'AUDIO' ? 'audio/mpeg' : 'video/mp4';
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');

      const init = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: kind,
        originalFilename: `m73_${suffix}.${kind === 'AUDIO' ? 'mp3' : 'mp4'}`,
        declaredMimeType: mime,
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m73_${suffix}`,
        requestHash: `hash_m73_${suffix}`,
        createdBy: 'op_m73',
      });
      const claim = await assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: 'boot_m73',
        uploadAttemptToken: `tok_m73_${suffix}`,
        actorSubject: 'op_m73',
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
        contentType: mime,
        expectedSizeBytes: bytes.length,
      });
      await assetRepo.completeUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        uploadAttemptToken: `tok_m73_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: mime,
        actorSubject: 'op_m73',
      });
      await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'op_m73');
      const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'val_m73');
      assert.ok(val);
      return assetRepo.finishValidationSuccess({
        assetId: init.asset.id,
        workspaceId: 'default',
        validationEpoch: val.validationEpoch,
        detectedMimeType: mime,
        metadata: {
          containerFormat: kind === 'AUDIO' ? 'mp3' : 'mp4',
          mediaKind: kind,
          durationMs: 6000,
          width: kind === 'VIDEO' ? 1080 : undefined,
          height: kind === 'VIDEO' ? 1920 : undefined,
          fps: kind === 'VIDEO' ? 30 : undefined,
          videoCodec: kind === 'VIDEO' ? 'h264' : undefined,
          audioCodec: withAudio ? 'aac' : undefined,
          audioChannels: withAudio ? 2 : undefined,
          sampleRate: withAudio ? 48000 : undefined,
          sizeBytes: bytes.length,
          sha256Hex: sha,
        },
        actorSubject: 'val_m73',
      });
    }

    const audAsset = await seedAudioOrVideo('aud', 'AUDIO', true);
    const silentVidAsset = await seedAudioOrVideo('silent', 'VIDEO', false);

    // 1. Offline / absent FFmpeg marks acoustic loudness & silence UNAVAILABLE without fabricating values
    {
      const analyzerNoFfmpeg = new AudioSubtitleAnalyzer({
        assetRepo,
        store,
        binaryResolver: new FfmpegBinaryResolver({ projectRoot: tmpRoot }),
      });
      const r = await analyzerNoFfmpeg.analyzeAssetAudio({
        assetId: audAsset.id,
        workspaceId: 'default',
      });
      assert.equal(r.hasAudioStream, true);
      assert.equal(r.metadataOrigin, 'MEASURED');
      assert.equal(r.silenceDetectionOrigin, 'UNAVAILABLE');
      assert.equal(r.loudnessOrigin, 'UNAVAILABLE');
      assert.equal(r.integratedLufs, null);
      assert.equal(r.clippingDetected, null);
      assert.equal(r.transcriptionExecuted, false);
      assert.equal(r.transcriptSegments.length, 0);
      testsPassed++;
    }

    // 2-3. Bounded FFmpeg silencedetect + ebur128 stderr parsing & silent video handling
    {
      const mockResolver = new FfmpegBinaryResolver({
        ffmpegPath: '/mock/ffmpeg',
        ffprobePath: '/mock/ffprobe',
        fileExistsFn: async () => true,
      });
      const analyzerFfmpeg = new AudioSubtitleAnalyzer({
        assetRepo,
        store,
        binaryResolver: mockResolver,
        spawnFn: (_cmd, args, opts) => {
          assert.equal(opts.shell, false);
          assert.ok(args.includes('silencedetect=noise=-35dB:d=0.4,ebur128=peak=true'));
          const ee = new EventEmitter() as any;
          ee.stderr = new EventEmitter();
          ee.kill = () => true;
          setTimeout(() => {
            ee.stderr.emit(
              'data',
              Buffer.from(
                '[silencedetect @ 0x1] silence_start: 1.250\n' +
                  '[silencedetect @ 0x1] silence_end: 2.050 | silence_duration: 0.800\n' +
                  '  Summary:\n' +
                  '    I:         -14.2 LUFS\n' +
                  '    LRA:         6.4 LU\n' +
                  '    Peak:        0.2 dBFS\n'
              )
            );
            ee.emit('exit', 0, null);
          }, 2);
          return ee as ChildProcess;
        },
      });

      const r = await analyzerFfmpeg.analyzeAssetAudio({
        assetId: audAsset.id,
        workspaceId: 'default',
      });
      assert.equal(r.silenceDetectionOrigin, 'MEASURED');
      assert.equal(r.silenceSegments.length, 1);
      assert.equal(r.silenceSegments[0]?.startMs, 1250);
      assert.equal(r.silenceSegments[0]?.durationMs, 800);
      assert.equal(r.loudnessOrigin, 'MEASURED');
      assert.equal(r.integratedLufs, -14.2);
      assert.equal(r.loudnessRangeLu, 6.4);
      assert.equal(r.clippingDetected, true); // Peak 0.2 dBFS > -0.1

      const silentRes = await analyzerFfmpeg.analyzeAssetAudio({
        assetId: silentVidAsset.id,
        workspaceId: 'default',
      });
      assert.equal(silentRes.hasAudioStream, false);
      assert.equal(silentRes.loudnessOrigin, 'UNAVAILABLE');
      testsPassed += 2;
    }

    // 4-5. Speech transcription disabled by default + mock STT populates PROVIDER_GENERATED + schema invariant
    {
      assert.equal(new DisabledSpeechTranscriptionProvider().enabled, false);
      assert.throws(() =>
        AudioIntelligenceReportV1Schema.parse({
          schemaVersion: '1.0',
          assetId: audAsset.id,
          workspaceId: 'default',
          hasAudioStream: true,
          durationMs: 6000,
          sampleRateHz: 48000,
          channels: 2,
          codecName: 'aac',
          metadataOrigin: 'MEASURED',
          silenceSegments: [],
          silenceDetectionOrigin: 'UNAVAILABLE',
          integratedLufs: null,
          loudnessRangeLu: null,
          truePeakDbtp: null,
          clippingDetected: null,
          loudnessOrigin: 'UNAVAILABLE',
          speechActivityBasis: 'PROVIDER_GENERATED',
          transcriptSegments: [
            { startMs: 0, endMs: 1000, text: 'Fake transcript', confidence: 0.9, origin: 'PROVIDER_GENERATED' },
          ],
          transcriptionExecuted: false,
          unavailableReasons: [],
          correlationId: 'corr_bad',
          analyzedAt: new Date().toISOString(),
        })
      );

      const analyzerStt = new AudioSubtitleAnalyzer({
        assetRepo,
        store,
        binaryResolver: new FfmpegBinaryResolver({ projectRoot: tmpRoot }),
        transcriptionProvider: new MockSpeechTranscriptionProvider(),
      });
      const rStt = await analyzerStt.analyzeAssetAudio({
        assetId: audAsset.id,
        workspaceId: 'default',
      });
      assert.equal(rStt.transcriptionExecuted, true);
      assert.equal(rStt.speechActivityBasis, 'PROVIDER_GENERATED');
      assert.equal(rStt.transcriptSegments.length, 1);
      testsPassed += 2;
    }

    // 6-8. Subtitle timing, overlap, gap, CPS, scene-cut alignment, audio fade & ducking checks + cross-WS isolation
    {
      const analyzer = new AudioSubtitleAnalyzer({ assetRepo, store });
      const edl = VideoEdlV1Schema.parse({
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
            assetId: silentVidAsset.id,
            timelineStartFrame: 0,
            timelineEndFrame: 120,
            sourceInFrame: 0,
            sourceOutFrame: 120,
            sourceFpsNum: 30,
            sourceFpsDen: 1,
            transitionIn: { type: 'NONE', durationFrames: 0 },
          },
        ],
        audioTracks: [
          {
            id: 'vo_1',
            assetId: audAsset.id,
            trackKind: 'VOICEOVER',
            timelineStartFrame: 0,
            timelineEndFrame: 60, // leaves 60 trailing frames silent -> AV mismatch
            sourceInFrame: 0,
            sourceOutFrame: 60,
            sourceFpsNum: 30,
            sourceFpsDen: 1,
            gain: 1,
            fadeInFrames: 0,
            fadeOutFrames: 0,
          },
          {
            id: 'bgm_1',
            assetId: audAsset.id,
            trackKind: 'BACKGROUND_MUSIC',
            timelineStartFrame: 0,
            timelineEndFrame: 60,
            sourceInFrame: 0,
            sourceOutFrame: 60,
            sourceFpsNum: 30,
            sourceFpsDen: 1,
            gain: 0.9, // unducked over voiceover
            ducking: { enabled: false, duckGain: 0.25 },
            fadeInFrames: 0,
            fadeOutFrames: 0,
          },
        ],
        subtitles: {
          enabled: true,
          source: {
            kind: 'INLINE_CUES',
            cues: [
              { id: 'cue_1', startFrame: 0, endFrame: 30, text: 'Very dense long caption packed into one single second for CPS check' },
              { id: 'cue_2', startFrame: 30, endFrame: 45, text: 'Contiguous cue crossing scene cut' },
              { id: 'cue_3', startFrame: 110, endFrame: 118, text: 'Late cue after gap' }, // 65 frames (>2s) gap from cue_2
            ],
          },
        },
      });

      const scenePlan = ScenePlanV1Schema.parse({
        schemaVersion: '1.0',
        projectId: project.id,
        workspaceId: 'default',
        planRevision: 1,
        sourcePlanningJobId: 'vpj_mock_1',
        promptVersion: 'v1',
        profile: 'REEL_9_16',
        fpsNum: 30,
        fpsDen: 1,
        targetDurationMs: 4000,
        narrativeSummary: 'Summary',
        scenes: [
          {
            sceneId: 'sc_1',
            orderIndex: 0,
            narrativePurpose: 'HOOK',
            objective: 'Hook',
            startFrame: 0,
            endFrame: 12,
            scriptSegment: 'Line 1',
            visualIntent: 'Shot 1',
            shotType: 'CLOSE_UP',
            cameraMovement: 'STATIC',
            suggestedAssetId: silentVidAsset.id,
            confidence: 0.9,
            explanation: 'First scene',
          },
          {
            sceneId: 'sc_2',
            orderIndex: 1,
            narrativePurpose: 'CTA',
            objective: 'CTA',
            startFrame: 12,
            endFrame: 120,
            scriptSegment: 'Line 2',
            visualIntent: 'Shot 2',
            shotType: 'MEDIUM',
            cameraMovement: 'STATIC',
            suggestedAssetId: silentVidAsset.id,
            confidence: 0.9,
            explanation: 'Second scene',
          },
        ],
      });

      const syncRep = analyzer.validateEdlSubtitleAndAudioSync({ edl, scenePlan });
      assert.equal(syncRep.gapCount, 1);
      assert.ok(syncRep.maxObservedCps > 25);
      const codes = new Set(syncRep.issues.map((i) => i.issueCode));
      assert.ok(codes.has('SUBTITLE_EXCESSIVE_GAP'));
      assert.ok(codes.has('SUBTITLE_READING_SPEED_HIGH'));
      assert.ok(codes.has('SUBTITLE_SCENE_CUT_MISALIGNMENT'));
      assert.ok(codes.has('AUDIO_AV_DURATION_MISMATCH'));
      assert.ok(codes.has('AUDIO_BGM_UNDUCKED_OVER_VOICEOVER'));
      assert.ok(codes.has('AUDIO_MISSING_FADE_CONTINUITY'));

      // Also verify raw unvalidated overlapping cue detection directly
      const rawOverlapRep = analyzer.validateEdlSubtitleAndAudioSync({
        edl: {
          ...edl,
          subtitles: {
            enabled: true,
            style: edl.subtitles.style,
            source: {
              kind: 'INLINE_CUES',
              cues: [
                { id: 'c_a', startFrame: 0, endFrame: 30, text: 'First' },
                { id: 'c_b', startFrame: 20, endFrame: 45, text: 'Overlaps' },
              ],
            },
          },
        },
      });
      assert.equal(rawOverlapRep.overlapCount, 1);
      assert.ok(rawOverlapRep.issues.some((i) => i.issueCode === 'SUBTITLE_OVERLAP'));

      await assert.rejects(
        () => analyzer.analyzeAssetAudio({ assetId: audAsset.id, workspaceId: 'ws_other' }),
        AudioIntelligenceError
      );
      testsPassed += 3;
    }

    console.log(`\nAI Video Editing V1 M7.3 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    db.close();
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m7-3.ts')
) {
  runVideoEditingV1M73Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
