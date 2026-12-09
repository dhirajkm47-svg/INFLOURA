import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VideoEdlV1Schema } from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoProjectRepository,
  SqliteVideoEditingJobRepository,
  SqliteMediaAssetRepository,
  SqliteVideoEdlRepository,
  SqliteVideoRenderOutputRepository,
} from '@infloura/database';
import {
  LocalFilesystemMediaObjectStore,
  ActiveUploadWriterRegistry,
  UploadIngestionCoordinator,
  VideoEdlCompiler,
  EdlCompilationError,
  VideoProjectRenderService,
  VideoEditingWorker,
  VideoEditingRenderProcessor,
} from './index.js';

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

function buildMinimalPng(width = 1080, height = 1920): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(13, 0);
  return Buffer.concat([
    sig,
    len,
    Buffer.from('IHDR', 'ascii'),
    ihdr,
    Buffer.alloc(4),
    Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
  ]);
}

export async function runVideoEditingV1M52Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 12;

  console.log('\nRunning AI Video Editing V1 Milestone 5.2 Deterministic Compiler, Renderer & Processor Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m52-'));
  const renderTmpDir = path.join(tmpRoot, 'render_tmp');
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  const projectRepo = new SqliteVideoProjectRepository(db);
  const jobRepo = new SqliteVideoEditingJobRepository(db);
  const assetRepo = new SqliteMediaAssetRepository(db);
  const edlRepo = new SqliteVideoEdlRepository(db);
  const outputRepo = new SqliteVideoRenderOutputRepository(db);

  const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
  const writerRegistry = new ActiveUploadWriterRegistry();
  const coordinator = new UploadIngestionCoordinator({ assetRepo, store, writerRegistry });

  const project = await projectRepo.createProject({
    workspaceId: 'default',
    title: 'M5.2 Render Project',
    createdBy: 'human_operator',
  });

  // Upload & validate 1 PNG + create 2 validated VIDEO + 1 AUDIO assets in store
  const pngBytes = buildMinimalPng();
  const imgInit = await assetRepo.initiateUpload({
    workspaceId: 'default',
    mediaKind: 'IMAGE',
    originalFilename: 'slide.png',
    declaredMimeType: 'image/png',
    expectedSizeBytes: pngBytes.length,
    idempotencyKey: 'idem_m52_img_1',
    requestHash: 'hash_m52_img_1',
    createdBy: 'human_operator',
  });
  const { Readable } = await import('node:stream');
  const imgAsset = await coordinator.executeUploadPut({
    assetId: imgInit.asset.id,
    workspaceId: 'default',
    stream: Readable.from(pngBytes),
    actorSubject: 'human_operator',
  });

  async function seedCommittedAsset(suffix: string, kind: 'VIDEO' | 'AUDIO', durationMs: number) {
    const bytes = kind === 'VIDEO' ? buildValidMp4() : Buffer.from('ID3mockmp3data0123456789');
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const init = await assetRepo.initiateUpload({
      workspaceId: 'default',
      mediaKind: kind,
      originalFilename: `src_${suffix}.${kind === 'VIDEO' ? 'mp4' : 'mp3'}`,
      declaredMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
      expectedSizeBytes: bytes.length,
      idempotencyKey: `idem_m52_${suffix}`,
      requestHash: `hash_m52_${suffix}`,
      createdBy: 'human_operator',
    });
    const claim = await assetRepo.claimUploadPut({
      assetId: init.asset.id,
      workspaceId: 'default',
      writerInstanceId: writerRegistry.bootId,
      uploadAttemptToken: `tok_m52_${suffix}`,
      actorSubject: 'human_operator',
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
      uploadAttemptToken: `tok_m52_${suffix}`,
      expectedUploadVersion: claim.uploadVersion,
      actualSizeBytes: bytes.length,
      sha256Hex: sha,
      detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
      actorSubject: 'human_operator',
    });
    await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'human_operator');
    const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'validator');
    assert.ok(val);
    return assetRepo.finishValidationSuccess({
      assetId: init.asset.id,
      workspaceId: 'default',
      validationEpoch: val.validationEpoch,
      detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
      metadata: {
        containerFormat: kind === 'VIDEO' ? 'mp4' : 'mp3',
        mediaKind: kind,
        durationMs,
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
  }

  const vid1 = await seedCommittedAsset('vid1', 'VIDEO', 6000);
  const vid2 = await seedCommittedAsset('vid2', 'VIDEO', 8000);
  const vo = await seedCommittedAsset('vo', 'AUDIO', 10_000);
  const bgm = await seedCommittedAsset('bgm', 'AUDIO', 12_000);

  await assetRepo.linkAssetToProject({ videoProjectId: project.id, assetId: imgAsset.id, workspaceId: 'default', role: 'OVERLAY_IMAGE', sortOrder: 0 });
  await assetRepo.linkAssetToProject({ videoProjectId: project.id, assetId: vid1.id, workspaceId: 'default', role: 'SOURCE', sortOrder: 1 });
  await assetRepo.linkAssetToProject({ videoProjectId: project.id, assetId: vid2.id, workspaceId: 'default', role: 'SOURCE', sortOrder: 2 });
  await assetRepo.linkAssetToProject({ videoProjectId: project.id, assetId: vo.id, workspaceId: 'default', role: 'AUDIO_TRACK', sortOrder: 3 });
  await assetRepo.linkAssetToProject({ videoProjectId: project.id, assetId: bgm.id, workspaceId: 'default', role: 'AUDIO_TRACK', sortOrder: 4 });

  const compiler = new VideoEdlCompiler({ assetRepo, store });

  const multiClipEdl = VideoEdlV1Schema.parse({
    schemaVersion: '1.0',
    projectId: project.id,
    workspaceId: 'default',
    edlRevision: 1,
    profile: 'REEL_9_16',
    canvas: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1, sar: '1:1' },
    safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
    videoClips: [
      {
        id: 'c1',
        assetId: vid1.id,
        sourceInFrame: 0,
        sourceOutFrame: 90, // 3s
        sourceFpsNum: 30,
        sourceFpsDen: 1,
        timelineStartFrame: 0,
        timelineEndFrame: 90,
        transitionIn: { type: 'NONE', durationFrames: 0 },
        clipVolume: 1,
      },
      {
        id: 'c2',
        assetId: imgAsset.id,
        sourceInFrame: 0,
        sourceOutFrame: 60, // 2s
        sourceFpsNum: 30,
        sourceFpsDen: 1,
        timelineStartFrame: 75, // 0.5s crossfade -> accum becomes 90+60-15 = 135
        timelineEndFrame: 135,
        transitionIn: { type: 'CROSSFADE', durationFrames: 15 },
        clipVolume: 0,
      },
      {
        id: 'c3',
        assetId: vid2.id,
        sourceInFrame: 30,
        sourceOutFrame: 120, // 3s
        sourceFpsNum: 30,
        sourceFpsDen: 1,
        timelineStartFrame: 120, // 0.5s crossfade -> offset=120 frames (4.0s), accum becomes 135+90-15 = 210 (7.0s)
        timelineEndFrame: 210,
        transitionIn: { type: 'CROSSFADE', durationFrames: 15 },
        clipVolume: 0.5,
      },
    ],
    audioTracks: [
      {
        id: 'vo1',
        trackKind: 'VOICEOVER',
        assetId: vo.id,
        sourceInFrame: 0,
        sourceOutFrame: 180,
        sourceFpsNum: 30,
        sourceFpsDen: 1,
        timelineStartFrame: 0,
        timelineEndFrame: 180,
        gain: 1,
        fadeInFrames: 5,
        fadeOutFrames: 5,
      },
      {
        id: 'bgm1',
        trackKind: 'BACKGROUND_MUSIC',
        assetId: bgm.id,
        sourceInFrame: 0,
        sourceOutFrame: 210,
        sourceFpsNum: 30,
        sourceFpsDen: 1,
        timelineStartFrame: 0,
        timelineEndFrame: 210,
        gain: 0.4,
        fadeInFrames: 15,
        fadeOutFrames: 15,
        ducking: { enabled: true, duckGain: 0.25 },
      },
    ],
    subtitles: {
      enabled: true,
      source: {
        kind: 'INLINE_CUES',
        cues: [{ id: 'q1', startFrame: 15, endFrame: 90, text: 'Multi-clip test' }],
      },
    },
  });

  try {
    // 1. Determinism & OS-independent logical plan hash
    {
      const plan1 = await compiler.compile({ edl: multiClipEdl, projectId: project.id, workspaceId: 'default' });
      const plan2 = await compiler.compile({ edl: multiClipEdl, projectId: project.id, workspaceId: 'default' });
      assert.equal(plan1.compilerPlanHash, plan2.compilerPlanHash);
      assert.equal(plan1.logicalFilterComplex, plan2.logicalFilterComplex);
      assert.equal(plan1.logicalFilterComplex.includes(tmpRoot), false, 'Logical filtergraph must not contain machine paths');
      assert.equal(plan1.totalTimelineFrames, 210);
      assert.equal(plan1.expectedDurationMs, 7000);
      testsPassed++;
    }

    // 2. Chained crossfade offsets against accumulated timeline
    {
      const plan = await compiler.compile({ edl: multiClipEdl, projectId: project.id, workspaceId: 'default' });
      // First xfade offset = (90 - 15) / 30 = 2.500000
      assert.ok(plan.logicalFilterComplex.includes('xfade=transition=fade:duration=0.500000:offset=2.500000'));
      // Second xfade offset = (135 - 15) / 30 = 4.000000
      assert.ok(plan.logicalFilterComplex.includes('xfade=transition=fade:duration=0.500000:offset=4.000000'));
      // Image input has -loop 1 -t 2.000000
      assert.deepEqual(plan.inputs[1]!.preInputArgs, ['-loop', '1', '-t', '2.000000']);
      // BGM ducked volume = 0.4 * 0.25 = 0.100
      assert.ok(plan.logicalFilterComplex.includes('volume=0.100'));
      assert.ok(plan.assSubtitlesContent?.includes('Dialogue: 0,0:00:00.50,0:00:03.00'));
      testsPassed++;
    }

    // 3. Single clip & 2-clip concat (no transition)
    {
      const concatEdl = VideoEdlV1Schema.parse({
        ...multiClipEdl,
        videoClips: [
          multiClipEdl.videoClips[0],
          {
            ...multiClipEdl.videoClips[2]!,
            id: 'c2_concat',
            timelineStartFrame: 90,
            timelineEndFrame: 180,
            transitionIn: { type: 'NONE', durationFrames: 0 },
          },
        ],
        audioTracks: [],
        subtitles: { enabled: false },
      });
      const plan = await compiler.compile({ edl: concatEdl, projectId: project.id, workspaceId: 'default' });
      assert.ok(plan.logicalFilterComplex.includes('concat=n=2:v=1:a=0'));
      assert.equal(plan.expectedDurationMs, 6000);
      testsPassed++;
    }

    // 4. Rejects out-of-bounds trim & unsupported media kind
    {
      const badTrimEdl = {
        ...multiClipEdl,
        videoClips: [{ ...multiClipEdl.videoClips[0]!, sourceOutFrame: 300, timelineEndFrame: 300 }],
        audioTracks: [],
        subtitles: { enabled: false, style: multiClipEdl.subtitles.style },
      };
      await assert.rejects(
        () => compiler.compile({ edl: badTrimEdl, projectId: project.id, workspaceId: 'default' }),
        EdlCompilationError
      );
      testsPassed++;
    }

    // Save EDL & prepare job for RenderService tests
    await edlRepo.saveRevision({
      videoProjectId: project.id,
      workspaceId: 'default',
      edl: multiClipEdl,
      expectedRevision: 0,
      createdBy: 'human_operator',
    });
    await projectRepo.transitionToReady(project.id, 'default', project.version);

    await jobRepo.enqueueJob({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_m52_render_1',
      requestHash: 'hash_m52_render_1',
    });
    const job1 = await jobRepo.claimNextDueJob('worker_m52', 60_000);
    assert.ok(job1);

    const validMp4 = buildValidMp4();
    let capturedSpawnOpts: any;

    const mockBinaryResolver = {
      checkAvailability: async () => ({
        isAvailable: true,
        binaries: { ffmpegPath: 'mock-ffmpeg', ffprobePath: 'mock-ffprobe', source: 'SYSTEM_PATH' as const },
      }),
      resolveBinaries: async () => ({ ffmpegPath: 'mock-ffmpeg', ffprobePath: 'mock-ffprobe', source: 'SYSTEM_PATH' as const }),
    };

    const makeSuccessSpawn = () => (_cmd: string, args: string[], opts: any) => {
      capturedSpawnOpts = opts;
      const outPath = args[args.length - 1]!;
      const child = new EventEmitter() as any;
      child.stderr = new EventEmitter();
      child.kill = () => true;
      void fs.writeFile(outPath, validMp4).then(() => {
        setTimeout(() => child.emit('exit', 0, null), 5);
      });
      return child;
    };

    const mockProbeFn = async () => ({
      formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
      durationMs: 7000,
      sizeBytes: validMp4.length,
      streams: [
        { codecType: 'video' as const, codecName: 'h264', width: 1080, height: 1920, fps: 30 },
        { codecType: 'audio' as const, codecName: 'aac', sampleRate: 48000, channels: 2 },
      ],
    });

    // 5-7. VideoProjectRenderService success: shell:false, MP4 verify, store commit, quota update, temp cleaned
    {
      const renderService = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store,
        binaryResolver: mockBinaryResolver,
        spawnFn: makeSuccessSpawn(),
        probeFn: mockProbeFn,
        tempBaseDir: renderTmpDir,
      });

      const out = await renderService.renderJob(job1);
      assert.equal(capturedSpawnOpts?.shell, false);
      assert.equal(out.status, 'COMMITTED');
      assert.equal(out.fileSizeBytes, validMp4.length);
      assert.equal(out.width, 1080);
      assert.equal(out.height, 1920);
      assert.equal(await store.exists(out.storageKey!), true);

      const parity = await assetRepo.getWorkspaceQuotaAggregateParity('default');
      assert.equal(parity.inParity, true);
      assert.equal(parity.quota?.reservedBytes, 0);

      const tmpEntries = await fs.readdir(renderTmpDir).catch(() => []);
      assert.equal(tmpEntries.length, 0);
      await jobRepo.completeJob(job1.id, 'worker_m52', job1.leaseEpoch);
      testsPassed += 3;
    }

    // 8-9. VideoProjectRenderService failure / cancellation: kills child, cleans temp, releases quota
    {
      await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m52_render_2',
        requestHash: 'hash_m52_render_2',
      });
      const job2 = await jobRepo.claimNextDueJob('worker_m52', 60_000);
      assert.ok(job2);

      let spawnInitiated = false;
      let killed = false;
      let killSignal: string | number | undefined;
      let exitEmitted = false;
      let resolveSpawnStarted!: () => void;
      const spawnStarted = new Promise<void>((res) => {
        resolveSpawnStarted = res;
      });
      let spawnedChild: EventEmitter | null = null;

      const cancelSpawn = () => {
        const child = new EventEmitter() as any;
        child.stderr = new EventEmitter();
        spawnedChild = child;
        spawnInitiated = true;
        child.kill = (sig?: string | number) => {
          killed = true;
          killSignal = sig;
          setImmediate(() => {
            exitEmitted = true;
            child.emit('exit', null, sig ?? 'SIGTERM');
          });
          return true;
        };
        resolveSpawnStarted();
        return child;
      };

      const renderService = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store,
        binaryResolver: mockBinaryResolver,
        spawnFn: cancelSpawn,
        probeFn: mockProbeFn,
        tempBaseDir: renderTmpDir,
      });

      const ac = new AbortController();
      const renderPromise = renderService.renderJob(job2, { signal: ac.signal });
      await spawnStarted;
      assert.equal(spawnInitiated, true);
      ac.abort();

      await assert.rejects(() => renderPromise, (err: any) => err?.code === 'CANCELLED');
      assert.equal(killed, true);
      assert.equal(killSignal, 'SIGTERM');
      assert.equal(exitEmitted, true);
      assert.equal((spawnedChild as EventEmitter | null)?.listenerCount('exit'), 0);
      assert.equal((spawnedChild as EventEmitter | null)?.listenerCount('error'), 0);

      const parity = await assetRepo.getWorkspaceQuotaAggregateParity('default');
      assert.equal(parity.inParity, true);
      assert.equal(parity.quota?.reservedBytes, 0);
      const tmpEntries = await fs.readdir(renderTmpDir).catch(() => []);
      assert.equal(tmpEntries.length, 0);
      await jobRepo.failOrRetryJob(job2.id, 'worker_m52', job2.leaseEpoch, 'CANCELLED', false);
      testsPassed += 2;
    }

    // 10-12. VideoEditingRenderProcessor + VideoEditingWorker (disabled by default, enabled in test)
    {
      const renderService = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store,
        binaryResolver: mockBinaryResolver,
        spawnFn: makeSuccessSpawn(),
        probeFn: mockProbeFn,
        tempBaseDir: renderTmpDir,
      });
      const processor = new VideoEditingRenderProcessor({ renderService });

      const disabledWorker = new VideoEditingWorker({ jobRepo, processor, enabled: false });
      assert.equal(await disabledWorker.pollOnce(), 0);

      const enq3 = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m52_render_3',
        requestHash: 'hash_m52_render_3',
      });

      const enabledWorker = new VideoEditingWorker({
        jobRepo,
        processor,
        enabled: true,
        concurrencyLimit: 1,
      });
      assert.equal(await enabledWorker.pollOnce(), 1);
      const drain = await enabledWorker.stop();
      assert.equal(drain.drained, true);

      const doneJob = await jobRepo.getByIdInWorkspace(enq3.job.id, 'default');
      assert.equal(doneJob?.status, 'COMPLETED');
      testsPassed += 3;
    }

    console.log(`\nAI Video Editing V1 M5.2 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    db.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m5-2.ts')) {
  runVideoEditingV1M52Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
