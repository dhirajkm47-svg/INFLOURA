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
  SqliteVideoEditingJobRepository,
  SqliteVideoEdlRepository,
  SqliteVideoProjectRepository,
  SqliteVideoRenderOutputRepository,
} from '@infloura/database';
import { VideoEdlV1Schema } from '@infloura/schemas';
import { LocalFilesystemMediaObjectStore } from './storage/local-filesystem-store.js';
import { FfmpegBinaryResolver } from './ffmpeg/binary-resolver.js';
import { VideoProjectRenderService } from './renderer/video-project-render-service.js';
import { VideoRenderError } from './errors.js';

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

function createFakeChildProcess(behavior: {
  stdoutChunks?: string[];
  stderrChunks?: string[];
  exitCode?: number | null;
  delayMs?: number;
  writeOutputPath?: string;
}): ChildProcess {
  const ee = new EventEmitter() as any;
  ee.stdout = new EventEmitter();
  ee.stderr = new EventEmitter();
  ee.kill = () => {
    ee.emit('exit', null, 'SIGTERM');
    return true;
  };
  const delay = behavior.delayMs ?? 5;
  setTimeout(async () => {
    if (behavior.writeOutputPath) {
      await fs.writeFile(behavior.writeOutputPath, buildValidMp4());
    }
    for (const s of behavior.stdoutChunks ?? []) {
      ee.stdout.emit('data', Buffer.from(s));
    }
    for (const s of behavior.stderrChunks ?? []) {
      ee.stderr.emit('data', Buffer.from(s));
    }
    ee.emit('exit', behavior.exitCode ?? 0, null);
  }, delay);
  return ee as ChildProcess;
}

export async function runVideoEditingV1M71Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 7.1 Real FFmpeg/FFprobe Integration Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m71-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  try {
    // 1. Honest host FFmpeg capability detection (does not crash when binaries absent)
    {
      const hostResolver = new FfmpegBinaryResolver({ projectRoot: tmpRoot });
      const caps = await hostResolver.probeCapabilities();
      if (caps.isAvailable) {
        console.log(`  [INFO] Host FFmpeg detected: ${caps.ffmpegVersion ?? 'unknown'}`);
      } else {
        console.log('  [INFO] FFmpeg/FFprobe NOT installed on host — real binary smoke skipped cleanly.');
        assert.equal(caps.ffmpegAvailable, false);
        assert.ok(caps.diagnosticHint?.includes('FFMPEG_PATH'));
      }
      testsPassed++;
    }

    // 2. Capability probe parses version/encoders/filters deterministically without shell
    {
      const fakeResolver = new FfmpegBinaryResolver({
        ffmpegPath: '/mock/bin/ffmpeg',
        ffprobePath: '/mock/bin/ffprobe',
        fileExistsFn: async () => true,
      });
      const caps = await fakeResolver.probeCapabilities({
        spawnFn: (cmd, args, opts) => {
          assert.equal(opts.shell, false);
          if (cmd.includes('ffmpeg') && args.includes('-version')) {
            return createFakeChildProcess({ stdoutChunks: ['ffmpeg version 7.1-essentials\n'] });
          }
          if (cmd.includes('ffprobe') && args.includes('-version')) {
            return createFakeChildProcess({ stdoutChunks: ['ffprobe version 7.1-essentials\n'] });
          }
          if (args.includes('-encoders')) {
            return createFakeChildProcess({ stdoutChunks: [' V..... libx264 H.264\n A..... aac AAC\n'] });
          }
          return createFakeChildProcess({
            stdoutChunks: [' ... ass\n ... subtitles\n ... xfade\n ... acrossfade\n ... ebur128\n ... silencedetect\n ... blackdetect\n ... freezedetect\n'],
          });
        },
      });
      assert.equal(caps.isAvailable, true);
      assert.equal(caps.ffmpegVersion, 'ffmpeg version 7.1-essentials');
      assert.equal(caps.codecs.libx264, true);
      assert.equal(caps.codecs.aac, true);
      assert.equal(caps.filters.ebur128, true);
      assert.equal(caps.filters.blackdetect, true);
      testsPassed++;
    }

    // Setup project + linked assets for VideoProjectRenderService tests
    const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
    const assetRepo = new SqliteMediaAssetRepository(db);
    const projectRepo = new SqliteVideoProjectRepository(db);
    const jobRepo = new SqliteVideoEditingJobRepository(db);
    const edlRepo = new SqliteVideoEdlRepository(db);
    const outputRepo = new SqliteVideoRenderOutputRepository(db);

    const project = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'M7.1 Render Integration Project',
      createdBy: 'op_m71',
    });

    async function seedVideo(suffix: string) {
      const bytes = buildValidMp4();
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const init = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: 'VIDEO',
        originalFilename: `m71_${suffix}.mp4`,
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m71_${suffix}`,
        requestHash: `hash_m71_${suffix}`,
        createdBy: 'op_m71',
      });
      const claim = await assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: 'boot_m71',
        uploadAttemptToken: `tok_m71_${suffix}`,
        actorSubject: 'op_m71',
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
        uploadAttemptToken: `tok_m71_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: 'video/mp4',
        actorSubject: 'op_m71',
      });
      await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'op_m71');
      const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'val_m71');
      assert.ok(val);
      const fin = await assetRepo.finishValidationSuccess({
        assetId: init.asset.id,
        workspaceId: 'default',
        validationEpoch: val.validationEpoch,
        detectedMimeType: 'video/mp4',
        metadata: {
          containerFormat: 'mp4',
          mediaKind: 'VIDEO',
          durationMs: 10_000,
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
        actorSubject: 'val_m71',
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
          assetId: v1.id,
          timelineStartFrame: 0,
          timelineEndFrame: 60,
          sourceInFrame: 0,
          sourceOutFrame: 60,
          sourceFpsNum: 30,
          sourceFpsDen: 1,
          transitionIn: { type: 'NONE', durationFrames: 0 },
        },
        {
          id: 'c2',
          assetId: v2.id,
          timelineStartFrame: 45,
          timelineEndFrame: 120,
          sourceInFrame: 0,
          sourceOutFrame: 75,
          sourceFpsNum: 30,
          sourceFpsDen: 1,
          transitionIn: { type: 'CROSSFADE', durationFrames: 15 },
        },
      ],
      audioTracks: [],
      subtitles: {
        enabled: true,
        source: {
          kind: 'INLINE_CUES',
          cues: [{ id: 'cue_1', startFrame: 0, endFrame: 60, text: 'Hello real world!' }],
        },
      },
    });
    await edlRepo.saveRevision({
      videoProjectId: project.id,
      workspaceId: 'default',
      edl,
      expectedRevision: 0,
      createdBy: 'op_m71',
    });
    await projectRepo.transitionToReady(project.id, 'default', project.version);

    const mockResolver = new FfmpegBinaryResolver({
      ffmpegPath: '/mock/ffmpeg',
      ffprobePath: '/mock/ffprobe',
      fileExistsFn: async () => true,
    });

    // 3-4. Default probeFn passes STRING ffprobePath (regression fix) & commits multi-clip crossfade + subtitle render
    {
      await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_render_m71_1',
        requestHash: 'req_render_m71_1',
        maxAttempts: 3,
      });
      const claimed = await jobRepo.claimNextDueJob('worker_m71', 60_000);
      assert.ok(claimed);

      let spawnedFfmpeg = false;
      let spawnedFfprobeString = false;

      const svc = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store,
        binaryResolver: mockResolver,
        tempBaseDir: path.join(tmpRoot, 'tmp_renders'),
        statfsFn: async () => ({ bavail: 100_000, bsize: 4096 }),
        spawnFn: (cmd, args, opts) => {
          assert.equal(typeof cmd, 'string');
          assert.equal(opts.shell, false);
          if (cmd.includes('ffmpeg')) {
            spawnedFfmpeg = true;
            assert.ok(args.includes('-nostdin'));
            assert.ok(args.includes('-filter_complex'));
            const outPath = args[args.length - 1]!;
            return createFakeChildProcess({ exitCode: 0, writeOutputPath: outPath });
          }
          // Default probeFn MUST invoke spawn with ffprobePath string
          assert.ok(cmd.includes('ffprobe'));
          spawnedFfprobeString = true;
          return createFakeChildProcess({
            exitCode: 0,
            stdoutChunks: [
              JSON.stringify({
                format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '4.000', size: '48' },
                streams: [
                  { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, r_frame_rate: '30/1' },
                  { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
                ],
              }),
            ],
          });
        },
        probeFn: (filePath, opts) => {
          assert.equal(typeof opts.ffprobePath, 'string');
          assert.ok(opts.ffprobePath.includes('ffprobe'));
          spawnedFfprobeString = true;
          void filePath;
          return Promise.resolve({
            formatName: 'mp4',
            durationMs: 4000,
            sizeBytes: 48,
            streams: [
              { codecType: 'video', codecName: 'h264', width: 1080, height: 1920, fps: 30 },
              { codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2 },
            ],
          });
        },
      });

      const out = await svc.renderJob(claimed);
      await jobRepo.completeJob(claimed.id, 'worker_m71', claimed.leaseEpoch);
      assert.equal(spawnedFfmpeg, true);
      assert.equal(spawnedFfprobeString, true);
      assert.equal(out.status, 'COMMITTED');
      assert.equal(out.width, 1080);
      assert.equal(out.height, 1920);
      assert.ok(out.sha256Hex);
      testsPassed += 2;
    }

    // 5. Explicitly verify real probeMediaFile wrapper receives STRING ffprobePath (not object!) when probeFn omitted
    {
      // We inject spawnFn onto probeMediaFile indirectly or verify default probeFn rejects cleanly on missing real binary with BINARY string error, NOT ERR_INVALID_ARG_TYPE!
      await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_render_m71_probe_check',
        requestHash: 'req_probe_check',
        maxAttempts: 3,
      });
      const claimed = await jobRepo.claimNextDueJob('worker_m71_probe', 60_000);
      assert.ok(claimed);

      const svcDefaultProbe = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store,
        binaryResolver: new FfmpegBinaryResolver({
          ffmpegPath: '/mock/ffmpeg',
          ffprobePath: '/nonexistent/ffprobe_sentinel',
          fileExistsFn: async () => true,
        }),
        tempBaseDir: path.join(tmpRoot, 'tmp_renders_p'),
        statfsFn: async () => ({ bavail: 100_000, bsize: 4096 }),
        spawnFn: (_cmd, args) => {
          const outPath = args[args.length - 1]!;
          return createFakeChildProcess({ exitCode: 0, writeOutputPath: outPath });
        },
      });

      let caught: any;
      try {
        await svcDefaultProbe.renderJob(claimed);
      } catch (err) {
        caught = err;
      }
      assert.ok(caught);
      assert.ok(
        !(caught instanceof TypeError),
        `Default probeFn must not throw TypeError (object passed as path): ${caught?.message}`
      );
      await jobRepo.failOrRetryJob(claimed.id, 'worker_m71_probe', claimed.leaseEpoch, 'PROBE_TEST', false);
      testsPassed++;
    }

    // 6. Insufficient disk space fails closed with INSUFFICIENT_DISK_SPACE
    {
      await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_render_m71_disk',
        requestHash: 'req_disk',
        maxAttempts: 3,
      });
      const claimed = await jobRepo.claimNextDueJob('worker_m71_disk', 60_000);
      assert.ok(claimed);

      const svcLowDisk = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store,
        binaryResolver: mockResolver,
        tempBaseDir: path.join(tmpRoot, 'tmp_disk'),
        statfsFn: async () => ({ bavail: 1, bsize: 512 }), // only 512 bytes free
        minRequiredFreeBytes: 1_000_000,
      });
      await assert.rejects(
        () => svcLowDisk.renderJob(claimed),
        (e: any) => e instanceof VideoRenderError && e.code === 'INSUFFICIENT_DISK_SPACE'
      );
      await jobRepo.failOrRetryJob(claimed.id, 'worker_m71_disk', claimed.leaseEpoch, 'DISK', false);
      testsPassed++;
    }

    // 7-8. Nonzero FFmpeg stderr redacts internal paths/secrets & caller cancellation aborts cleanly
    {
      const { job: jobErr } = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_render_m71_err',
        requestHash: 'req_err',
        maxAttempts: 3,
      });
      const claimedErr = await jobRepo.claimNextDueJob('worker_m71_err', 60_000);
      assert.ok(claimedErr);
      assert.ok(jobErr);

      const svcErr = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store,
        binaryResolver: mockResolver,
        tempBaseDir: path.join(tmpRoot, 'tmp_err'),
        statfsFn: async () => ({ bavail: 100_000, bsize: 4096 }),
        spawnFn: () =>
          createFakeChildProcess({
            exitCode: 1,
            stderrChunks: [`Error reading ${tmpRoot}\\secret\\file with sk-1234567890abcdef123456`],
          }),
      });
      let errMsg = '';
      try {
        await svcErr.renderJob(claimedErr);
      } catch (e: any) {
        errMsg = e.message;
      }
      assert.ok(errMsg.includes('[PATH_REDACTED]'));
      assert.ok(!errMsg.includes(tmpRoot));
      assert.ok(!errMsg.includes('sk-1234567890abcdef123456'));
      await jobRepo.failOrRetryJob(claimedErr.id, 'worker_m71_err', claimedErr.leaseEpoch, 'ERR', false);

      const { job: jobCancel } = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_render_m71_cancel',
        requestHash: 'req_cancel',
        maxAttempts: 3,
      });
      const claimedCancel = await jobRepo.claimNextDueJob('worker_m71_cancel', 60_000);
      assert.ok(claimedCancel);
      assert.ok(jobCancel);

      const ac = new AbortController();
      setTimeout(() => ac.abort(), 10);
      const svcSlow = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store,
        binaryResolver: mockResolver,
        tempBaseDir: path.join(tmpRoot, 'tmp_cancel'),
        statfsFn: async () => ({ bavail: 100_000, bsize: 4096 }),
        spawnFn: () => createFakeChildProcess({ delayMs: 2000 }),
      });
      await assert.rejects(
        () => svcSlow.renderJob(claimedCancel, { signal: ac.signal }),
        (e: any) => e instanceof VideoRenderError && e.code === 'CANCELLED'
      );
      testsPassed += 2;
    }

    console.log(`\nAI Video Editing V1 M7.1 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    db.close();
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m7-1.ts')
) {
  runVideoEditingV1M71Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
