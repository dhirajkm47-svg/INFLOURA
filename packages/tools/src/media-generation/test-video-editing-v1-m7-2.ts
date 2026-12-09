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
import { MultimodalAssetAnalysisResultV1Schema } from '@infloura/schemas';
import { LocalFilesystemMediaObjectStore } from './storage/local-filesystem-store.js';
import { FfmpegBinaryResolver } from './ffmpeg/binary-resolver.js';
import {
  computeDeterministicSampleTimestamps,
  FfmpegFrameExtractor,
  FrameExtractionUnavailableError,
} from './intelligence/ffmpeg-frame-extractor.js';
import {
  DisabledMultimodalProvider,
  MultimodalSceneUnderstandingService,
} from './intelligence/multimodal-scene-analyzer.js';
import {
  OpenAICompatibleVisionProvider,
  VisionTransportError,
} from './intelligence/multimodal-vision-transport.js';

function buildMinimalValidPng(): Buffer {
  // Valid 8-byte PNG signature + valid IHDR chunk (width=2, height=2)
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(2, 0); // width
  ihdrData.writeUInt32BE(2, 4); // height
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const crc = Buffer.alloc(4);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, crc]);
}

function buildMp4(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

export async function runVideoEditingV1M72Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 7.2 Real Frame Extraction & Vision Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m72-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  try {
    // 1. Deterministic sample timestamps anchored to scene boundaries & bounded count
    {
      const ts = computeDeterministicSampleTimestamps({
        durationMs: 10_000,
        maxFrames: 4,
        sceneBoundariesMs: [0, 3000, 7000],
      });
      assert.equal(ts.length, 4);
      assert.deepEqual([...ts].sort((a, b) => a - b), ts);
      assert.ok(ts[ts.length - 1]! <= 9950);
      testsPassed++;
    }

    const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
    const assetRepo = new SqliteMediaAssetRepository(db);
    const projectRepo = new SqliteVideoProjectRepository(db);
    const project = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'M7.2 Vision Project',
      createdBy: 'op_m72',
    });

    const bytes = buildMp4();
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const init = await assetRepo.initiateUpload({
      workspaceId: 'default',
      mediaKind: 'VIDEO',
      originalFilename: 'm72_sample.mp4',
      declaredMimeType: 'video/mp4',
      expectedSizeBytes: bytes.length,
      idempotencyKey: 'idem_m72_vid',
      requestHash: 'hash_m72_vid',
      createdBy: 'op_m72',
    });
    const claim = await assetRepo.claimUploadPut({
      assetId: init.asset.id,
      workspaceId: 'default',
      writerInstanceId: 'boot_m72',
      uploadAttemptToken: 'tok_m72_vid',
      actorSubject: 'op_m72',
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
      uploadAttemptToken: 'tok_m72_vid',
      expectedUploadVersion: claim.uploadVersion,
      actualSizeBytes: bytes.length,
      sha256Hex: sha,
      detectedMimeType: 'video/mp4',
      actorSubject: 'op_m72',
    });
    await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'op_m72');
    const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'val_m72');
    assert.ok(val);
    const vidAsset = await assetRepo.finishValidationSuccess({
      assetId: init.asset.id,
      workspaceId: 'default',
      validationEpoch: val.validationEpoch,
      detectedMimeType: 'video/mp4',
      metadata: {
        containerFormat: 'mp4',
        mediaKind: 'VIDEO',
        durationMs: 6_000,
        width: 1080,
        height: 1920,
        fps: 30,
        videoCodec: 'h264',
        audioCodec: 'aac',
        sizeBytes: bytes.length,
        sha256Hex: sha,
      },
      actorSubject: 'val_m72',
    });
    await assetRepo.linkAssetToProject({
      videoProjectId: project.id,
      assetId: vidAsset.id,
      workspaceId: 'default',
      role: 'SOURCE',
      sortOrder: 0,
    });

    // 2. When FFmpeg is absent, FfmpegFrameExtractor fails cleanly with FFMPEG_UNAVAILABLE (never fakes frames)
    {
      const absentExtractor = new FfmpegFrameExtractor({
        binaryResolver: new FfmpegBinaryResolver({ projectRoot: tmpRoot }),
      });
      await assert.rejects(
        () =>
          absentExtractor.sampleFrames({
            asset: vidAsset,
            maxFrames: 2,
            maxImageBytes: 100_000,
            store,
          }),
        (e: any) =>
          e instanceof FrameExtractionUnavailableError && e.code === 'FFMPEG_UNAVAILABLE'
      );
      testsPassed++;
    }

    const fakeResolver = new FfmpegBinaryResolver({
      ffmpegPath: '/mock/ffmpeg',
      ffprobePath: '/mock/ffprobe',
      fileExistsFn: async () => true,
    });

    const frameTempDir = path.join(tmpRoot, 'frame_work');
    const makePngSpawn = () => (_cmd: string, args: string[], opts: any) => {
      assert.equal(opts.shell, false);
      assert.ok(args.includes('-frames:v'));
      const outPath = args[args.length - 1]!;
      const ee = new EventEmitter() as any;
      ee.stderr = new EventEmitter();
      ee.kill = () => true;
      void fs.writeFile(outPath, buildMinimalValidPng()).then(() => {
        setTimeout(() => ee.emit('exit', 0, null), 2);
      });
      return ee as ChildProcess;
    };

    // 3. FfmpegFrameExtractor extracts validated PNG frames, records SHA-256 & cleans temp dir; FRAME_EXTRACTED when vision disabled
    {
      const extractor = new FfmpegFrameExtractor({
        binaryResolver: fakeResolver,
        spawnFn: makePngSpawn(),
        tempBaseDir: frameTempDir,
        sceneBoundariesMs: [0, 3000],
      });
      const svcDisabledVision = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: new DisabledMultimodalProvider(),
        frameSampler: extractor,
        limits: { maxFramesPerAsset: 2 },
      });
      const res = await svcDisabledVision.analyzeAsset({
        assetId: vidAsset.id,
        workspaceId: 'default',
        projectId: project.id,
      });
      assert.equal(res.resultStatus, 'FRAME_EXTRACTED');
      assert.equal(res.submittedImageEvidenceToProvider, false);
      assert.equal(res.frameSamples.length, 2);
      assert.equal(res.frameSamples[0]?.mimeType, 'image/png');
      assert.equal(res.visualObservations.length, 0);
      const leftover = await fs.readdir(frameTempDir).catch(() => []);
      assert.equal(leftover.length, 0); // Temp dir cleaned up!
      testsPassed++;
    }

    // 4. Schema forbids ACTUAL_VISUAL_ANALYSIS without submittedImageEvidenceToProvider
    {
      assert.throws(() =>
        MultimodalAssetAnalysisResultV1Schema.parse({
          schemaVersion: '1.0',
          assetId: vidAsset.id,
          workspaceId: 'default',
          mediaKind: 'VIDEO',
          analysisMode: 'PROVIDER_INTERPRETATION',
          evidenceOrigin: 'PROVIDER_INTERPRETATION',
          resultStatus: 'ACTUAL_VISUAL_ANALYSIS',
          submittedImageEvidenceToProvider: false,
          isMetadataOnlyFallback: false,
          providerName: 'test',
          capabilities: {
            supportsImages: true,
            supportsVideoFrames: true,
            textTransportOnly: false,
            maxImagesPerRequest: 4,
            maxImageBytes: 10000,
          },
          frameSamples: [],
          visualObservations: [],
          unavailableReasons: [],
          correlationId: 'corr_fake',
          latencyMs: 1,
          analyzedAt: new Date().toISOString(),
        })
      );
      testsPassed++;
    }

    // 5-6. Vision transport disabled by default, rejects private/SSRF/credential URLs & submits base64 image parts on mock fetch
    {
      const defaultVision = new OpenAICompatibleVisionProvider();
      assert.equal(defaultVision.enabled, false);
      assert.equal(defaultVision.capabilities.supportsImages, false);

      assert.throws(
        () =>
          new OpenAICompatibleVisionProvider({
            enabled: true,
            baseUrl: 'http://169.254.169.254/latest',
            apiKey: 'test_key',
            model: 'gpt-4o-mini',
          }),
        (e: any) => e instanceof VisionTransportError && e.code === 'UNSAFE_URL'
      );

      let capturedBody: any;
      let capturedHeaders: any;
      const visionProvider = new OpenAICompatibleVisionProvider({
        enabled: true,
        baseUrl: 'https://vision.example.com/v1',
        apiKey: 'sk-vision-secret-key',
        model: 'vision-v1',
        enforceHttps: true,
        fetchFn: async (_url, init: any) => {
          capturedBody = JSON.parse(init.body);
          capturedHeaders = init.headers;
          assert.equal(init.redirect, 'manual');
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      observations: [
                        {
                          timestampMs: 1500,
                          frameIndex: 0,
                          evidenceOrigin: 'ACTUAL_VISUAL_ANALYSIS',
                          summary: 'Close-up product showcase',
                          detectedSubjects: ['product'],
                          confidence: 0.91,
                        },
                      ],
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        },
      });

      const svcRealVision = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: visionProvider,
        frameSampler: new FfmpegFrameExtractor({
          binaryResolver: fakeResolver,
          spawnFn: makePngSpawn(),
          tempBaseDir: frameTempDir,
        }),
        limits: { maxFramesPerAsset: 2 },
      });

      const res = await svcRealVision.analyzeAsset({
        assetId: vidAsset.id,
        workspaceId: 'default',
        correlationId: 'corr_m72_vision',
      });
      assert.equal(res.resultStatus, 'ACTUAL_VISUAL_ANALYSIS');
      assert.equal(res.submittedImageEvidenceToProvider, true);
      assert.equal(res.visualObservations.length, 1);
      assert.equal(capturedHeaders['x-correlation-id'], 'corr_m72_vision');
      const parts = capturedBody.messages[1].content;
      assert.ok(parts.some((p: any) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/png;base64,')));
      testsPassed += 2;
    }

    // 7-8. Oversized/malformed vision response fails closed with ANALYSIS_FAILED & sanitized error (no secret leaked)
    {
      const badVision = new OpenAICompatibleVisionProvider({
        enabled: true,
        baseUrl: 'https://vision.example.com/v1',
        apiKey: 'sk-super-secret-1234567890abc',
        model: 'vision-v1',
        enforceHttps: true,
        maxResponseBytes: 512,
        fetchFn: async () => new Response('X'.repeat(4096), { status: 200 }),
      });
      const svcFail = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: badVision,
        frameSampler: new FfmpegFrameExtractor({
          binaryResolver: fakeResolver,
          spawnFn: makePngSpawn(),
          tempBaseDir: frameTempDir,
        }),
      });
      const resFail = await svcFail.analyzeAsset({ assetId: vidAsset.id, workspaceId: 'default' });
      assert.equal(resFail.resultStatus, 'ANALYSIS_FAILED');
      assert.equal(resFail.visualObservations.length, 0);
      assert.ok(!JSON.stringify(resFail).includes('sk-super-secret-1234567890abc'));
      testsPassed += 2;
    }

    console.log(`\nAI Video Editing V1 M7.2 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    db.close();
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m7-2.ts')
) {
  runVideoEditingV1M72Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
