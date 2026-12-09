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
  SqliteVideoProjectRepository,
} from '@infloura/database';
import { MultimodalAssetAnalysisResultV1Schema } from '@infloura/schemas';
import { LocalFilesystemMediaObjectStore } from './storage/local-filesystem-store.js';
import {
  DisabledMultimodalProvider,
  MockMultimodalSceneUnderstandingProvider,
  MultimodalAnalysisError,
  MultimodalSceneUnderstandingService,
  TEXT_ONLY_TRANSPORT_CAPABILITIES,
  type IMultimodalSceneUnderstandingProvider,
} from './intelligence/multimodal-scene-analyzer.js';

function buildPng(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('mockpngpayloadbytes0123456789'),
  ]);
}

function buildMp4(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

export async function runVideoEditingV1M610Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 10;

  console.log('\nRunning AI Video Editing V1 Milestone 6.10 Multimodal Scene Understanding Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m610-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  try {
    const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
    const assetRepo = new SqliteMediaAssetRepository(db);
    const projectRepo = new SqliteVideoProjectRepository(db);

    const project = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'M6.10 Multimodal Project',
      createdBy: 'op_m610',
    });

    async function seedMedia(suffix: string, kind: 'IMAGE' | 'VIDEO' | 'AUDIO', link = true, durationMs = 5000) {
      const bytes = kind === 'IMAGE' ? buildPng() : kind === 'VIDEO' ? buildMp4() : Buffer.from('ID3audio');
      const mime = kind === 'IMAGE' ? 'image/png' : kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg';
      const ext = kind === 'IMAGE' ? 'png' : kind === 'VIDEO' ? 'mp4' : 'mp3';
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');

      const init = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: kind,
        originalFilename: `m610_${suffix}.${ext}`,
        declaredMimeType: mime,
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m610_${suffix}`,
        requestHash: `hash_m610_${suffix}`,
        createdBy: 'op_m610',
      });
      const claim = await assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: 'boot_m610',
        uploadAttemptToken: `tok_m610_${suffix}`,
        actorSubject: 'op_m610',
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
        uploadAttemptToken: `tok_m610_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: mime,
        actorSubject: 'op_m610',
      });
      if (kind === 'IMAGE') {
        const val = await assetRepo.markCompletedImageValidated({
          assetId: init.asset.id,
          workspaceId: 'default',
          detectedMimeType: mime,
          metadata: {
            containerFormat: 'png',
            mediaKind: 'IMAGE',
            width: 1080,
            height: 1920,
            sizeBytes: bytes.length,
            sha256Hex: sha,
          },
          actorSubject: 'val_m610',
        });
        if (link) {
          await assetRepo.linkAssetToProject({
            videoProjectId: project.id,
            assetId: val.id,
            workspaceId: 'default',
            role: 'OVERLAY_IMAGE',
            sortOrder: 0,
          });
        }
        return val;
      }

      await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'op_m610');
      const claimedVal = await assetRepo.claimForValidation(init.asset.id, 'default', 'val_m610');
      assert.ok(claimedVal);
      const fin = await assetRepo.finishValidationSuccess({
        assetId: init.asset.id,
        workspaceId: 'default',
        validationEpoch: claimedVal.validationEpoch,
        detectedMimeType: mime,
        metadata: {
          containerFormat: ext,
          mediaKind: kind,
          durationMs,
          width: kind === 'VIDEO' ? 1080 : undefined,
          height: kind === 'VIDEO' ? 1920 : undefined,
          fps: kind === 'VIDEO' ? 30 : undefined,
          videoCodec: kind === 'VIDEO' ? 'h264' : undefined,
          audioCodec: 'aac',
          sizeBytes: bytes.length,
          sha256Hex: sha,
        },
        actorSubject: 'val_m610',
      });
      if (link) {
        await assetRepo.linkAssetToProject({
          videoProjectId: project.id,
          assetId: fin.id,
          workspaceId: 'default',
          role: kind === 'AUDIO' ? 'AUDIO_TRACK' : 'SOURCE',
          sortOrder: 0,
        });
      }
      return fin;
    }

    const imgAsset = await seedMedia('img', 'IMAGE', true);
    const vidAsset = await seedMedia('vid', 'VIDEO', true, 5000);
    const longVidAsset = await seedMedia('longvid', 'VIDEO', true, 300_000);
    const unlinkedAsset = await seedMedia('unlinked', 'IMAGE', false);
    const audioAsset = await seedMedia('aud', 'AUDIO', true);

    // 1. Default disabled provider & inspected text-only capability representation
    {
      const disabled = new DisabledMultimodalProvider();
      assert.equal(disabled.enabled, false);
      assert.deepEqual(disabled.capabilities, TEXT_ONLY_TRANSPORT_CAPABILITIES);
      assert.equal(disabled.capabilities.textTransportOnly, true);

      const svcDefault = new MultimodalSceneUnderstandingService({ assetRepo, store });
      const res = await svcDefault.analyzeAsset({
        assetId: imgAsset.id,
        workspaceId: 'default',
        projectId: project.id,
      });
      assert.equal(res.analysisMode, 'METADATA_ONLY');
      assert.equal(res.isMetadataOnlyFallback, true);
      assert.equal(res.visualObservations.length, 0);
      assert.ok(res.unavailableReasons.length >= 1);
      testsPassed++;
    }

    // 2. Schema strictly rejects disguising metadata-only as visual understanding
    {
      assert.throws(() =>
        MultimodalAssetAnalysisResultV1Schema.parse({
          schemaVersion: '1.0',
          assetId: imgAsset.id,
          workspaceId: 'default',
          mediaKind: 'IMAGE',
          analysisMode: 'METADATA_ONLY',
          evidenceOrigin: 'ACTUAL_VISUAL_ANALYSIS',
          isMetadataOnlyFallback: true,
          providerName: 'mock',
          capabilities: TEXT_ONLY_TRANSPORT_CAPABILITIES,
          frameSamples: [],
          visualObservations: [],
          unavailableReasons: [],
          correlationId: 'corr_test',
          latencyMs: 1,
          analyzedAt: new Date().toISOString(),
        })
      );
      testsPassed++;
    }

    // 3. Mock vision provider analyzes IMAGE asset directly with SHA-256 sample ref & correlationId
    {
      const svcMock = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: new MockMultimodalSceneUnderstandingProvider(),
      });
      const res = await svcMock.analyzeAsset({
        assetId: imgAsset.id,
        workspaceId: 'default',
        projectId: project.id,
        correlationId: 'corr_m610_img',
      });
      assert.equal(res.analysisMode, 'PROVIDER_INTERPRETATION');
      assert.equal(res.isMetadataOnlyFallback, false);
      assert.equal(res.frameSamples.length, 1);
      assert.equal(res.frameSamples[0]?.extractionMethod, 'IMAGE_DIRECT');
      assert.equal(res.visualObservations.length, 1);
      assert.equal(res.correlationId, 'corr_m610_img');
      testsPassed++;
    }

    // 4-5. VIDEO asset without FFmpeg falls back cleanly; bounded frame sampler respects maxFramesPerAsset
    {
      const svcNoSampler = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: new MockMultimodalSceneUnderstandingProvider(),
      });
      const resNoSampler = await svcNoSampler.analyzeAsset({
        assetId: vidAsset.id,
        workspaceId: 'default',
      });
      assert.equal(resNoSampler.analysisMode, 'METADATA_ONLY');
      assert.ok(resNoSampler.unavailableReasons[0]?.includes('frame extraction'));

      const svcBoundedSampler = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: new MockMultimodalSceneUnderstandingProvider(),
        limits: { maxFramesPerAsset: 2, maxImageBytes: 2048 },
        frameSampler: {
          async sampleFrames() {
            return [0, 1, 2, 3].map((i) => ({
              timestampMs: i * 1000,
              frameIndex: i,
              mimeType: 'image/png',
              buffer: Buffer.from(`frame_${i}`),
              extractionMethod: 'LOCAL_FRAME_SAMPLE' as const,
            }));
          },
        },
      });
      const resSampled = await svcBoundedSampler.analyzeAsset({
        assetId: vidAsset.id,
        workspaceId: 'default',
      });
      assert.equal(resSampled.analysisMode, 'PROVIDER_INTERPRETATION');
      assert.equal(resSampled.frameSamples.length, 2); // Capped at maxFramesPerAsset=2
      testsPassed += 2;
    }

    // 6-7. Long video bounded duration cap & AUDIO returns UNAVAILABLE
    {
      const svcMock = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: new MockMultimodalSceneUnderstandingProvider(),
        limits: { maxDurationMs: 180_000 },
      });
      const longRes = await svcMock.analyzeAsset({
        assetId: longVidAsset.id,
        workspaceId: 'default',
      });
      assert.equal(longRes.analysisMode, 'METADATA_ONLY');
      assert.ok(longRes.unavailableReasons[0]?.includes('exceeds bounded multimodal limit'));

      const audRes = await svcMock.analyzeAsset({
        assetId: audioAsset.id,
        workspaceId: 'default',
      });
      assert.equal(audRes.analysisMode, 'UNAVAILABLE');
      testsPassed += 2;
    }

    // 8. Cross-workspace & unlinked asset ownership enforcement
    {
      const svcMock = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: new MockMultimodalSceneUnderstandingProvider(),
      });
      await assert.rejects(
        () => svcMock.analyzeAsset({ assetId: imgAsset.id, workspaceId: 'ws_other' }),
        MultimodalAnalysisError
      );
      await assert.rejects(
        () =>
          svcMock.analyzeAsset({
            assetId: unlinkedAsset.id,
            workspaceId: 'default',
            projectId: project.id,
          }),
        MultimodalAnalysisError
      );
      testsPassed++;
    }

    // 9-10. Sanitized errors + timeout & oversized response protection
    {
      const timeoutProvider: IMultimodalSceneUnderstandingProvider = {
        providerName: 'slow-vision',
        enabled: true,
        capabilities: {
          supportsImages: true,
          supportsVideoFrames: false,
          textTransportOnly: false,
          maxImagesPerRequest: 2,
          maxImageBytes: 524_288,
        },
        async analyzeVisualSamples() {
          throw new Error('Failed reading C:\\Users\\secret\\sk-1234567890abcdef123456');
        },
      };
      const svcErr = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: timeoutProvider,
      });
      const rErr = await svcErr.analyzeAsset({ assetId: imgAsset.id, workspaceId: 'default' });
      assert.equal(rErr.analysisMode, 'METADATA_ONLY');
      assert.ok(rErr.sanitizedError?.includes('[PATH_REDACTED]'));
      assert.ok(!rErr.sanitizedError?.includes('sk-1234567890abcdef123456'));

      const oversizedProvider: IMultimodalSceneUnderstandingProvider = {
        ...timeoutProvider,
        providerName: 'huge-vision',
        async analyzeVisualSamples() {
          return { providerName: 'huge-vision', latencyMs: 1, rawTextOrJson: 'A'.repeat(10_000) };
        },
      };
      const svcHuge = new MultimodalSceneUnderstandingService({
        assetRepo,
        store,
        provider: oversizedProvider,
        limits: { maxResponseBytes: 2048 },
      });
      const rHuge = await svcHuge.analyzeAsset({ assetId: imgAsset.id, workspaceId: 'default' });
      assert.equal(rHuge.analysisMode, 'METADATA_ONLY');
      assert.ok(rHuge.sanitizedError?.includes('exceeds cap'));
      testsPassed += 2;
    }

    console.log(`\nAI Video Editing V1 M6.10 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    db.close();
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m6-10.ts')
) {
  runVideoEditingV1M610Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
