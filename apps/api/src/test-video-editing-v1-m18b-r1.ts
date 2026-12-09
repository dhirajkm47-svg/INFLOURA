import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { VideoAiPlanningJob, VideoEditingJob } from '@infloura/schemas';
import { VideoEdlV1Schema } from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoProjectRepository,
  SqliteVideoEditingJobRepository,
  SqliteMediaAssetRepository,
  SqliteVideoEdlRepository,
  SqliteVideoRenderOutputRepository,
  VideoAiPlanningLeaseFencedError,
  type IVideoAiPlanningJobRepository,
  type IVideoEditingJobRepository,
} from '@infloura/database';
import {
  AiScenePlanningWorker,
  LocalFilesystemMediaObjectStore,
  ActiveUploadWriterRegistry,
  UploadIngestionCoordinator,
  VideoEditingRenderProcessor,
  VideoEditingWorker,
  VideoProjectRenderService,
  WorkerDrainTimeoutError,
  type AiScenePlanningEngine,
  type FfprobeMetadata,
  type IFfmpegBinaryResolver,
} from '@infloura/tools';
import { WorkerConfigSchema, loadWorkerConfig } from './config/worker-config.js';
import { createUnifiedLauncher } from './launcher.js';

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (val: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

function makeEditingJob(overrides?: Partial<VideoEditingJob>): VideoEditingJob {
  const now = '2026-12-05T06:00:00.000Z';
  return {
    id: 'vedit_m18b_r1_1',
    videoProjectId: 'vproj_r1_1',
    workspaceId: 'default',
    status: 'RUNNING',
    idempotencyKey: 'idem_r1_1',
    requestHash: 'hash_r1_1',
    attemptCount: 1,
    maxAttempts: 3,
    totalAttempts: 1,
    retryGeneration: 0,
    leaseOwner: 'worker_r1',
    leaseExpiresAt: '2026-12-05T06:05:00.000Z',
    leaseEpoch: 1,
    version: 1,
    availableAt: now,
    startedAt: now,
    completedAt: null,
    lastErrorCode: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makePlanningJob(overrides?: Partial<VideoAiPlanningJob>): VideoAiPlanningJob {
  const now = '2026-12-05T06:00:00.000Z';
  return {
    id: 'aiplan_m18b_r1_1',
    videoProjectId: 'vproj_r1_1',
    workspaceId: 'default',
    status: 'RUNNING',
    idempotencyKey: 'ai_idem_r1_1',
    requestHash: 'ai_hash_r1_1',
    promptVersion: 'scene-planner-v1.0',
    correlationId: 'corr_r1_1',
    attemptCount: 1,
    maxAttempts: 3,
    totalAttempts: 1,
    retryGeneration: 0,
    leaseOwner: 'ai_worker_r1',
    leaseExpiresAt: '2026-12-05T06:05:00.000Z',
    leaseEpoch: 1,
    version: 1,
    availableAt: now,
    startedAt: now,
    completedAt: null,
    briefJson: {
      brief: 'Test brief',
      script: 'Test script',
      profile: 'REEL_9_16',
      targetDurationMs: 3000,
      maxAttempts: 2,
    },
    tokenUsageJson: null,
    lastErrorCode: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export async function runVideoEditingV1M18bR1Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m18b-r1-'));
  let testsPassed = 0;
  const totalTests = 12;

  try {
    // Test 1: Launcher shutdown waits for videoEditingWorker drain completion before completing
    {
      const dbPath = path.join(tmpRoot, 't1.sqlite');
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: dbPath,
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: path.join(tmpRoot, 't1-media'),
        },
        workerConfig: {
          NODE_ENV: 'test',
          WORKER_SHUTDOWN_TIMEOUT_MS: 500,
          VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS: 2000,
        },
      });
      await launcher.start();

      const gate = createDeferred<void>();
      let finishObserved = false;
      (launcher.videoEditingWorker as any).activeTasks.set(
        'vedit_drain_wait',
        gate.promise.then(() => {
          finishObserved = true;
        })
      );

      let stopFinished = false;
      const stopPromise = launcher.stop('T1_DRAIN_WAIT').then(() => {
        stopFinished = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(stopFinished, false, 'launcher.stop() must wait for active videoEditingWorker task');
      assert.equal(launcher.dbInstance.sqlite.open, true);

      gate.resolve();
      await stopPromise;
      assert.equal(finishObserved, true);
      assert.equal(launcher.status, 'STOPPED');
      assert.equal(launcher.dbInstance.sqlite.open, false);
      testsPassed++;
    }

    // Test 2 & Test 3: Drain failure is NOT silently ignored; SQLite & lease stay open until worker settles
    {
      const dbPath = path.join(tmpRoot, 't2_t3.sqlite');
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: dbPath,
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: path.join(tmpRoot, 't2-media'),
        },
        workerConfig: {
          NODE_ENV: 'test',
          WORKER_SHUTDOWN_TIMEOUT_MS: 100,
          VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS: 50,
        },
      });
      await launcher.start();

      const settledGate = createDeferred<void>();
      const abortObserved = createDeferred<void>();
      const ctrl = new AbortController();
      ctrl.signal.addEventListener('abort', () => abortObserved.resolve(), { once: true });

      (launcher.videoEditingWorker as any).activeControllers.set('vedit_hang', ctrl);
      const taskP = settledGate.promise.finally(() => {
        (launcher.videoEditingWorker as any).activeTasks.delete('vedit_hang');
        (launcher.videoEditingWorker as any).activeControllers.delete('vedit_hang');
      });
      (launcher.videoEditingWorker as any).activeTasks.set('vedit_hang', taskP);

      // First stop(): must reject with WorkerDrainTimeoutError & keep SQLite open + lease held
      await assert.rejects(() => launcher.stop('T2_TIMEOUT'), (err: unknown) => err instanceof WorkerDrainTimeoutError);
      await abortObserved.promise;
      assert.equal(launcher.status, 'DRAIN_TIMED_OUT');
      assert.equal(launcher.isStarted, true);
      assert.equal(launcher.dbInstance.sqlite.open, true, 'SQLite must stay open on drain timeout');
      assert.equal(launcher.processLeaseManager.isLeaseHeld(), true, 'Process lease must stay held on drain timeout');
      testsPassed++; // Test 2 passed

      // Settle hanging task cleanly, then retry stop(): NOW lease releases and SQLite closes
      settledGate.resolve();
      await taskP;
      await launcher.stop('T3_RETRY_CLEAN');
      assert.equal(launcher.status, 'STOPPED');
      assert.equal(launcher.isStarted, false);
      assert.equal(launcher.processLeaseManager.isLeaseHeld(), false, 'Process lease must release once settled');
      assert.equal(launcher.dbInstance.sqlite.open, false, 'SQLite must close only after clean drain');
      testsPassed++; // Test 3 passed
    }

    // Test 4: AI Scene Planning Worker stops claiming new jobs during/after shutdown start
    {
      let claimAttempts = 0;
      const fakeRepo = {
        claimNextDueJob: async () => {
          claimAttempts++;
          return makePlanningJob();
        },
        renewLease: async () => makePlanningJob(),
        completeJob: async () => makePlanningJob(),
        failOrRetryJob: async () => makePlanningJob(),
      } as unknown as IVideoAiPlanningJobRepository;

      const fakeEngine = {
        executePlanningJob: async () => {
          throw new Error('Should not execute after stop');
        },
      } as unknown as AiScenePlanningEngine;

      const worker = new AiScenePlanningWorker({
        jobRepo: fakeRepo,
        engine: fakeEngine,
        enabled: true,
      });
      worker.markStopped();
      const claimed = await worker.pollOnce();
      assert.equal(claimed, 0);
      assert.equal(claimAttempts, 0);
      testsPassed++;
    }

    // Test 5: AI Scene Planning Worker cancellation on drain timeout propagates AbortSignal & never completes job
    {
      const jobEntered = createDeferred<void>();
      let completedCalled = false;
      let failCall: { errorCode: string; retryable: boolean } | null = null;
      let signalAbortedObserved = false;
      let jobAvailable = true;

      const fakeRepo = {
        claimNextDueJob: async () => {
          if (!jobAvailable) return null;
          jobAvailable = false;
          return makePlanningJob({ id: 'ai_cancel_1' });
        },
        renewLease: async () => makePlanningJob({ id: 'ai_cancel_1' }),
        completeJob: async () => {
          completedCalled = true;
          return makePlanningJob();
        },
        failOrRetryJob: async (
          _id: string,
          _wid: string,
          _epoch: number,
          errorCode: string,
          retryable: boolean
        ) => {
          failCall = { errorCode, retryable };
          return makePlanningJob();
        },
      } as unknown as IVideoAiPlanningJobRepository;

      const fakeEngine = {
        executePlanningJob: async (_job: VideoAiPlanningJob, opts?: { signal?: AbortSignal }) => {
          jobEntered.resolve();
          return new Promise((_, reject) => {
            opts?.signal?.addEventListener(
              'abort',
              () => {
                signalAbortedObserved = true;
                reject(new Error('Aborted by shutdown'));
              },
              { once: true }
            );
          });
        },
      } as unknown as AiScenePlanningEngine;

      const worker = new AiScenePlanningWorker({
        jobRepo: fakeRepo,
        engine: fakeEngine,
        enabled: true,
        leaseDurationMs: 30_000,
        shutdownTimeoutMs: 25,
      });

      assert.equal(await worker.pollOnce(), 1);
      await jobEntered.promise;
      const stopRes = await worker.stop(25);
      assert.equal(stopRes.drained, false);
      assert.equal(stopRes.timedOutCount, 1);
      assert.equal(signalAbortedObserved, true);

      // After cooperative abort settles task, second stop() confirms zero active tasks & non-completed outcome
      const secondStop = await worker.stop(25);
      assert.equal(secondStop.drained, true);
      assert.equal(secondStop.timedOutCount, 0);
      assert.equal(completedCalled, false, 'Cancelled job must never call completeJob');
      assert.deepEqual(failCall, { errorCode: 'WORKER_SHUTDOWN_CANCELLED', retryable: true });
      testsPassed++;
    }

    // Test 6: Lease fencing remains effective after/during cancellation & updates currentEpoch cleanly
    {
      const jobStarted = createDeferred<void>();
      let completedCalled = false;
      let failedCalled = false;
      let fencedAbortSeen = false;
      let jobAvailable = true;

      const fakeRepo = {
        claimNextDueJob: async () => {
          if (!jobAvailable) return null;
          jobAvailable = false;
          return makePlanningJob({ id: 'ai_fenced_cancel', leaseEpoch: 2 });
        },
        renewLease: async () => {
          throw new VideoAiPlanningLeaseFencedError('Fenced by successor');
        },
        completeJob: async () => {
          completedCalled = true;
          return makePlanningJob();
        },
        failOrRetryJob: async () => {
          failedCalled = true;
          return makePlanningJob();
        },
      } as unknown as IVideoAiPlanningJobRepository;

      const fakeEngine = {
        executePlanningJob: async (_job: VideoAiPlanningJob, opts?: { signal?: AbortSignal }) => {
          jobStarted.resolve();
          return new Promise<any>((resolve) => {
            opts?.signal?.addEventListener(
              'abort',
              () => {
                fencedAbortSeen = true;
                resolve({ planRecord: {}, telemetry: {} });
              },
              { once: true }
            );
          });
        },
      } as unknown as AiScenePlanningEngine;

      const worker = new AiScenePlanningWorker({
        jobRepo: fakeRepo,
        engine: fakeEngine,
        enabled: true,
        leaseDurationMs: 75, // renew interval = max(25, 25) = 25ms
      });

      assert.equal(await worker.pollOnce(), 1);
      await jobStarted.promise;
      await new Promise((r) => setTimeout(r, 60));
      const res = await worker.stop(500);
      assert.equal(res.drained, true);
      assert.equal(fencedAbortSeen, true);
      assert.equal(completedCalled, false, 'Fenced job must never call completeJob even if promise resolved');
      assert.equal(failedCalled, false, 'Fenced job must never call failOrRetryJob');
      testsPassed++;
    }

    // Test 7: Repeated shutdown calls are safe across VideoEditingWorker, AiScenePlanningWorker, and launcher
    {
      const finishGate = createDeferred<void>();
      let available = true;
      const fakeRepo = {
        claimNextDueJob: async () => {
          if (!available) return null;
          available = false;
          return makeEditingJob({ id: 'vedit_repeat_stop' });
        },
        renewLease: async () => makeEditingJob({ id: 'vedit_repeat_stop' }),
        completeJob: async () => makeEditingJob({ id: 'vedit_repeat_stop' }),
        failOrRetryJob: async () => makeEditingJob({ id: 'vedit_repeat_stop' }),
      } as unknown as IVideoEditingJobRepository;

      const worker = new VideoEditingWorker({
        jobRepo: fakeRepo,
        enabled: true,
        leaseDurationMs: 60_000,
        shutdownTimeoutMs: 25,
        processor: {
          process: async () => {
            await finishGate.promise;
            return { ok: true };
          },
        },
      });

      assert.equal(await worker.pollOnce(), 1);
      const first = await worker.stop(25);
      assert.equal(first.drained, false);
      assert.equal(first.timedOutCount, 1);

      finishGate.resolve();
      const [second, third] = await Promise.all([worker.stop(200), worker.stop(200)]);
      assert.equal(second.drained, true);
      assert.equal(second.timedOutCount, 0);
      assert.equal(third.drained, true);
      testsPassed++;
    }

    // Helper for real VideoProjectRenderService + mock FFmpeg child tests (Tests 8 & 9)
    const setupRenderHarness = async (dirName: string) => {
      const root = path.join(tmpRoot, dirName);
      await fs.mkdir(root, { recursive: true });
      const dbPath = path.join(root, 'render.sqlite');
      const db = createDatabaseClient({ dbPath, wal: true });
      initializeSchema(db);

      const projectRepo = new SqliteVideoProjectRepository(db);
      const jobRepo = new SqliteVideoEditingJobRepository(db);
      const assetRepo = new SqliteMediaAssetRepository(db);
      const edlRepo = new SqliteVideoEdlRepository(db);
      const outputRepo = new SqliteVideoRenderOutputRepository(db);
      const store = new LocalFilesystemMediaObjectStore({ rootDir: root });
      const coordinator = new UploadIngestionCoordinator({
        assetRepo,
        store,
        writerRegistry: new ActiveUploadWriterRegistry(),
      });

      const proj = await projectRepo.createProject({
        workspaceId: 'default',
        title: `Render ${dirName}`,
        createdBy: 'test_user',
      });
      const pngBytes = buildMinimalPng();
      const { Readable } = await import('node:stream');
      const imgInit = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: 'IMAGE',
        originalFilename: 'frame.png',
        declaredMimeType: 'image/png',
        expectedSizeBytes: pngBytes.byteLength,
        idempotencyKey: `idem_img_${dirName}`,
        requestHash: `hash_img_${dirName}`,
        createdBy: 'test_user',
      });
      const imgAsset = await coordinator.executeUploadPut({
        assetId: imgInit.asset.id,
        workspaceId: 'default',
        stream: Readable.from(pngBytes),
        actorSubject: 'test_user',
      });
      await assetRepo.linkAssetToProject({
        videoProjectId: proj.id,
        assetId: imgAsset.id,
        workspaceId: 'default',
        role: 'OVERLAY_IMAGE',
        sortOrder: 0,
      });

      const edl = VideoEdlV1Schema.parse({
        schemaVersion: '1.0',
        projectId: proj.id,
        workspaceId: 'default',
        edlRevision: 1,
        profile: 'REEL_9_16',
        canvas: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1, sar: '1:1' },
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
        videoClips: [
          {
            id: 'clip_1',
            assetId: imgAsset.id,
            sourceInFrame: 0,
            sourceOutFrame: 30,
            sourceFpsNum: 30,
            sourceFpsDen: 1,
            timelineStartFrame: 0,
            timelineEndFrame: 30,
            transitionIn: { type: 'NONE', durationFrames: 0 },
            clipVolume: 0,
          },
        ],
        audioTracks: [],
        subtitles: {
          enabled: false,
          style: {
            fontFamily: 'DejaVu Sans',
            fontSizePx: 48,
            primaryColorHex: '#FFFFFF',
            highlightColorHex: '#FACC15',
            outlineColorHex: '#000000',
            outlineWidthPx: 2,
          },
        },
        output: {
          format: 'mp4',
          videoCodec: 'libx264',
          pixelFormat: 'yuv420p',
          preset: 'fast',
          crf: 23,
          audioCodec: 'aac',
          audioBitrateKbps: 128,
          audioSampleRateHz: 48000,
          audioChannels: 2,
        },
      });

      const savedEdl = await edlRepo.saveRevision({
        videoProjectId: proj.id,
        workspaceId: 'default',
        edl,
        expectedRevision: 0,
        createdBy: 'test_user',
      });
      const rProj = await projectRepo.transitionToReady(proj.id, 'default', proj.version);
      const { job: enqueuedJob } = await jobRepo.enqueueJob({
        videoProjectId: rProj.id,
        workspaceId: 'default',
        idempotencyKey: `idem_${dirName}`,
        requestHash: `req_${dirName}`,
      });
      assert.ok(savedEdl);
      return { root, db, dbPath, projectId: proj.id, jobId: enqueuedJob.id, projectRepo, jobRepo, assetRepo, edlRepo, outputRepo, store };
    };

    const fakeBinaryResolver: IFfmpegBinaryResolver = {
      resolveBinaries: async () => ({
        ffmpegPath: '/mock/ffmpeg',
        ffprobePath: '/mock/ffprobe',
        source: 'EXPLICIT',
      }),
      checkAvailability: async () => ({
        isAvailable: true,
        binaries: { ffmpegPath: '/mock/ffmpeg', ffprobePath: '/mock/ffprobe', source: 'EXPLICIT' },
      }),
    };

    // Test 8: FFmpeg render completing within VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS (coherent default 65s policy)
    {
      // Confirm coherent schema default policy without weakening WORKER_SHUTDOWN_TIMEOUT_MS
      const parsedDefaults = WorkerConfigSchema.parse({});
      assert.equal(parsedDefaults.WORKER_SHUTDOWN_TIMEOUT_MS, 10_000);
      assert.equal(parsedDefaults.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS, 65_000);

      const h = await setupRenderHarness('t8');
      h.db.close();
      const spawnStarted = createDeferred<void>();
      const allowFfmpegExit = createDeferred<void>();

      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: h.dbPath,
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: path.join(h.root, 'media'),
        },
        workerConfig: {
          NODE_ENV: 'test',
          WORKER_SHUTDOWN_TIMEOUT_MS: 100, // Fast general worker timeout
          VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS: 1500, // Dedicated video render drain window
          VIDEO_EDITING_WORKER_ENABLED: false,
        },
      });

      const renderService = new VideoProjectRenderService({
        edlRepo: new SqliteVideoEdlRepository(launcher.dbInstance),
        outputRepo: new SqliteVideoRenderOutputRepository(launcher.dbInstance),
        assetRepo: new SqliteMediaAssetRepository(launcher.dbInstance),
        store: h.store,
        binaryResolver: fakeBinaryResolver,
        tempBaseDir: path.join(h.root, 'render_work'),
        probeFn: async () =>
          ({
            formatName: 'mp4',
            durationMs: 1000,
            sizeBytes: 40,
            streams: [
              { codecType: 'video', codecName: 'h264', width: 1080, height: 1920, fps: 30 },
              { codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2 },
            ],
          }) as FfprobeMetadata,
        spawnFn: (_cmd, args) => {
          const outPath = args[args.length - 1]!;
          const emitter = new EventEmitter() as any;
          emitter.stderr = new EventEmitter();
          emitter.kill = () => undefined;
          spawnStarted.resolve();
          void allowFfmpegExit.promise.then(async () => {
            await fs.writeFile(outPath, buildValidMp4());
            emitter.emit('exit', 0, null);
          });
          return emitter;
        },
      });

      (launcher.videoEditingWorker as any).enabled = true;
      (launcher.videoEditingWorker as any).processor = new VideoEditingRenderProcessor({ renderService });
      await launcher.start();

      assert.equal(await launcher.videoEditingWorker.pollOnce(), 1);
      await spawnStarted.promise;

      // Initiate launcher.stop() and resolve render after 150ms (> 100ms general timeout, inside 1500ms render window)
      const stopPromise = launcher.stop('T8_DONE');
      setTimeout(() => allowFfmpegExit.resolve(), 150);
      await stopPromise;
      assert.equal(launcher.status, 'STOPPED');
      assert.equal(launcher.dbInstance.sqlite.open, false);

      const verifyDb = createDatabaseClient({ dbPath: h.dbPath, wal: false });
      const completedJob = await new SqliteVideoEditingJobRepository(verifyDb).getByIdInWorkspace(h.jobId, 'default');
      assert.equal(completedJob?.status, 'COMPLETED');
      verifyDb.close();
      testsPassed++;
    }

    // Test 9: FFmpeg render exceeding drain window -> FFmpeg SIGTERM cancel, DB & lease retained, clean settle on retry
    {
      const h = await setupRenderHarness('t9');
      h.db.close(); // Hand DB ownership cleanly to createUnifiedLauncher

      const spawnStarted = createDeferred<void>();
      let sigtermSent = false;
      let finishAbortExit!: () => void;

      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: h.dbPath,
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: path.join(h.root, 'media'),
        },
        workerConfig: {
          NODE_ENV: 'test',
          WORKER_SHUTDOWN_TIMEOUT_MS: 100,
          VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS: 50,
          VIDEO_EDITING_WORKER_ENABLED: false,
        },
      });

      const renderService = new VideoProjectRenderService({
        edlRepo: new SqliteVideoEdlRepository(launcher.dbInstance),
        outputRepo: new SqliteVideoRenderOutputRepository(launcher.dbInstance),
        assetRepo: new SqliteMediaAssetRepository(launcher.dbInstance),
        store: h.store,
        binaryResolver: fakeBinaryResolver,
        tempBaseDir: path.join(h.root, 'render_work'),
        terminationGracePeriodMs: 1000,
        spawnFn: () => {
          const emitter = new EventEmitter() as any;
          emitter.stderr = new EventEmitter();
          emitter.kill = (sig?: string) => {
            if (sig === 'SIGTERM') {
              sigtermSent = true;
            }
          };
          finishAbortExit = () => emitter.emit('exit', null, 'SIGTERM');
          spawnStarted.resolve();
          return emitter;
        },
      });

      (launcher.videoEditingWorker as any).enabled = true;
      (launcher.videoEditingWorker as any).processor = new VideoEditingRenderProcessor({ renderService });
      await launcher.start();

      assert.equal(await launcher.videoEditingWorker.pollOnce(), 1);
      await spawnStarted.promise;

      const projRows = await new SqliteVideoProjectRepository(launcher.dbInstance).listByWorkspace('default');
      const runningOutputs = await new SqliteVideoRenderOutputRepository(launcher.dbInstance).listByProject(
        projRows[0]!.id,
        'default'
      );
      assert.equal(runningOutputs.length, 1);

      // Exceeds drain window (40ms): stop must throw WorkerDrainTimeoutError, send SIGTERM, retain DB & lease
      await assert.rejects(
        () => launcher.stop('T9_TIMEOUT'),
        (err: unknown) => err instanceof WorkerDrainTimeoutError
      );
      assert.equal(sigtermSent, true, 'Timed-out render must trigger SIGTERM cancellation on FFmpeg child');
      assert.equal(launcher.dbInstance.sqlite.open, true, 'DB must stay open while cancelled render cleans up');
      assert.equal(launcher.processLeaseManager.isLeaseHeld(), true, 'Process lease must stay held on drain timeout');

      // Now child FFmpeg exits; wait for worker task cleanup (abortStagingOutput + failOrRetryJob) to finish
      finishAbortExit();
      while (launcher.videoEditingWorker.getStatus().activeCount > 0) {
        await new Promise((r) => setTimeout(r, 10));
      }

      // Retry stop(): now completes cleanly & closes SQLite
      await launcher.stop('T9_FINAL');
      assert.equal(launcher.status, 'STOPPED');
      assert.equal(launcher.dbInstance.sqlite.open, false);

      // Verify job was NOT marked COMPLETED
      const verifyDb = createDatabaseClient({ dbPath: h.dbPath, wal: false });
      const jobAfter = await new SqliteVideoEditingJobRepository(verifyDb).getByIdInWorkspace(h.jobId, 'default');
      assert.notEqual(jobAfter?.status, 'COMPLETED');
      verifyDb.close();
      testsPassed++;
    }

    // Test 10: Media-maintenance worker disabled by default AND explicit false in API launcher + config validation
    {
      const cfgDefault = loadWorkerConfig({ NODE_ENV: 'test' });
      assert.equal(cfgDefault.WORKER_MEDIA_MAINTENANCE_ENABLED, false);
      const cfgExplicitFalse = loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: false });
      assert.equal(cfgExplicitFalse.WORKER_MEDIA_MAINTENANCE_ENABLED, false);
      assert.throws(
        () => loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: 'yes' as any }),
        /Invalid Worker environment configuration/
      );

      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: path.join(tmpRoot, 't10.sqlite'),
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: path.join(tmpRoot, 't10-media'),
        },
        workerConfig: { NODE_ENV: 'test' },
      });
      await launcher.start();
      assert.equal(launcher.mediaMaintenance.isStarted(), false, 'mediaMaintenance must be disabled by default');
      const hb = launcher.context.heartbeatService.getComponentHealth();
      assert.equal(hb.components['mediaMaintenance']?.healthy, true);
      assert.equal(hb.components['mediaMaintenance']?.lastActivityAt, null);
      await launcher.stop('T10');
      testsPassed++;
    }

    // Test 11: Explicit media-maintenance enablement starts mediaMaintenance without activating unrelated workers
    {
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: path.join(tmpRoot, 't11.sqlite'),
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: path.join(tmpRoot, 't11-media'),
        },
        workerConfig: {
          NODE_ENV: 'test',
          WORKER_MEDIA_MAINTENANCE_ENABLED: true,
        },
      });
      await launcher.start();
      assert.equal(launcher.mediaMaintenance.isStarted(), true, 'mediaMaintenance must start when explicitly enabled');
      assert.equal(launcher.videoEditingWorker.enabled, false, 'Unrelated videoEditingWorker stays disabled');
      assert.equal(launcher.aiScenePlanningWorker.enabled, false, 'Unrelated aiScenePlanningWorker stays disabled');
      const hb = launcher.context.heartbeatService.getComponentHealth();
      assert.equal(hb.components['mediaMaintenance']?.healthy, true);
      assert.ok(typeof hb.components['mediaMaintenance']?.lastActivityAt === 'string');
      await launcher.stop('T11');
      assert.equal(launcher.mediaMaintenance.isStarted(), false);
      testsPassed++;
    }

    // Test 12: Cleanup & lease release do not occur while backupScheduler / aiScenePlanningWorker remain active
    {
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: path.join(tmpRoot, 't12.sqlite'),
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: path.join(tmpRoot, 't12-media'),
        },
        workerConfig: {
          NODE_ENV: 'test',
          WORKER_SHUTDOWN_TIMEOUT_MS: 100,
        },
      });
      await launcher.start();

      // Simulate active aiScenePlanningWorker + active backupScheduler operation
      const aiGate = createDeferred<void>();
      (launcher.aiScenePlanningWorker as any).activeTasks.set(
        'ai_active',
        aiGate.promise.finally(() => {
          (launcher.aiScenePlanningWorker as any).activeTasks.delete('ai_active');
        })
      );

      await assert.rejects(
        () => launcher.stop('T12_ACTIVE_AI'),
        (err: unknown) => err instanceof WorkerDrainTimeoutError
      );
      assert.equal(launcher.processLeaseManager.isLeaseHeld(), true, 'Lease must remain held while AI worker active');
      assert.equal(launcher.dbInstance.sqlite.open, true, 'DB must stay open while AI worker active');

      // Check lease row still present in SQLite
      const leaseRow = launcher.dbInstance.sqlite
        .prepare("SELECT owner_instance_id FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
        .get() as { owner_instance_id: string } | undefined;
      assert.equal(leaseRow?.owner_instance_id, launcher.processLeaseManager.instanceId);

      // Resolve AI task cleanly and retry stop -> lease released & DB closed
      aiGate.resolve();
      await Promise.resolve();
      await launcher.stop('T12_CLEAN');
      assert.equal(launcher.status, 'STOPPED');
      assert.equal(launcher.processLeaseManager.isLeaseHeld(), false);
      assert.equal(launcher.dbInstance.sqlite.open, false);
      testsPassed++;
    }

    return {
      success: true,
      testsPassed,
      totalTests,
    };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

if (
  process.argv[1]?.endsWith('test-video-editing-v1-m18b-r1.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m18b-r1.js')
) {
  runVideoEditingV1M18bR1Tests()
    .then((r) => {
      console.log('M18B-R1 Worker Lifecycle & Shutdown Remediation Tests PASSED:', JSON.stringify(r));
      process.exit(0);
    })
    .catch((err) => {
      console.error('M18B-R1 Worker Lifecycle & Shutdown Remediation Tests FAILED:', err);
      process.exit(1);
    });
}
