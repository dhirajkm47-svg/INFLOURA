import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { Readable } from 'node:stream';
import { VideoEdlV1Schema } from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteMediaAssetRepository,
  SqliteVideoEditingJobRepository,
  SqliteVideoEdlRepository,
  SqliteVideoProjectRepository,
  SqliteVideoQualityEvaluationRepository,
  SqliteVideoRenderOutputRepository,
  SqliteVideoRevisionProposalRepository,
  SqliteVideoScenePlanRepository,
} from '@infloura/database';
import {
  AudioSubtitleAnalyzer,
  ActiveUploadWriterRegistry,
  ControlledRevisionEngine,
  FfmpegFrameExtractor,
  LocalFilesystemMediaObjectStore,
  LocalScratchWorkspace,
  MediaStorageError,
  MediaStorageInsufficientDiskSpaceError,
  MediaStorageSecurityError,
  MediaStorageTimeoutError,
  MediaUploadAbortedError,
  MediaUploadSizeExceededError,
  MediaValidationRunner,
  PostRenderQualityEvaluator,
  UploadIngestionCoordinator,
  VideoEdlCompiler,
  VideoProjectRenderService,
  VideoRenderError,
  type CommitStagedObjectParams,
  type CommitStagedObjectResult,
  type GetMediaObjectResult,
  type GetMediaObjectStreamParams,
  type GetMediaObjectStreamResult,
  type HeadMediaObjectResult,
  type IFfmpegBinaryResolver,
  type IStreamingMediaObjectStore,
  type LocalScratchCopyContext,
  type LocalScratchCopyOptions,
  type PutMediaObjectParams,
  type PutMediaObjectResult,
  type PutStreamToStagingParams,
  type PutStreamToStagingResult,
  type ResolvedFfmpegBinaries,
} from './index.js';

function buildValidMp4Bytes(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

function buildValidPngBytes(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(1080, 0);
  ihdrData.writeUInt32BE(1920, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const crc = Buffer.alloc(4);
  const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, crc, iend]);
}

function createStubBinaries(): IFfmpegBinaryResolver {
  return {
    async resolveBinaries(): Promise<ResolvedFfmpegBinaries> {
      return {
        ffmpegPath: 'C:\\mock\\ffmpeg.exe',
        ffprobePath: 'C:\\mock\\ffprobe.exe',
        source: 'EXPLICIT',
      };
    },
    async checkAvailability() {
      return {
        isAvailable: true,
        binaries: {
          ffmpegPath: 'C:\\mock\\ffmpeg.exe',
          ffprobePath: 'C:\\mock\\ffprobe.exe',
          source: 'EXPLICIT',
        },
      };
    },
  };
}

/**
 * Test-only in-memory remote object store WITHOUT `resolveContainmentSafePath`.
 * Proves all six media-processing consumers work strictly through `IStreamingMediaObjectStore`
 * + streaming `LocalScratchWorkspace` materialization.
 */
class FakeRemoteStreamingObjectStore implements IStreamingMediaObjectStore {
  public readonly objects = new Map<string, { body: Buffer; contentType: string }>();
  public readonly scratch: LocalScratchWorkspace;
  public failMidStreamKey: string | null = null;
  public slowStreamDelayMs = 0;
  public omitKnownSize = false;

  constructor(scratch: LocalScratchWorkspace) {
    this.scratch = scratch;
  }

  async put(params: PutMediaObjectParams): Promise<PutMediaObjectResult> {
    const body = Buffer.from(params.body);
    this.objects.set(params.objectKey, { body, contentType: params.contentType });
    return { objectKey: params.objectKey, sizeBytes: body.byteLength };
  }

  async get(objectKey: string): Promise<GetMediaObjectResult | null> {
    const found = this.objects.get(objectKey);
    if (!found) return null;
    return { body: found.body, contentType: found.contentType, sizeBytes: found.body.byteLength };
  }

  async head(objectKey: string): Promise<HeadMediaObjectResult | null> {
    const found = this.objects.get(objectKey);
    if (!found) return null;
    return { objectKey, sizeBytes: found.body.byteLength, contentType: found.contentType };
  }

  async delete(objectKey: string): Promise<boolean> {
    return this.objects.delete(objectKey);
  }

  async exists(objectKey: string): Promise<boolean> {
    return this.objects.has(objectKey);
  }

  async putStreamToStaging(params: PutStreamToStagingParams): Promise<PutStreamToStagingResult> {
    const chunks: Buffer[] = [];
    let total = 0;
    const hash = crypto.createHash('sha256');
    for await (const chunk of params.stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > params.maxBytes) {
        throw new MediaUploadSizeExceededError(params.maxBytes, total);
      }
      chunks.push(buf);
      hash.update(buf);
    }
    this.objects.set(params.stagingKey, {
      body: Buffer.concat(chunks),
      contentType: 'application/octet-stream',
    });
    return {
      stagingKey: params.stagingKey,
      sizeBytes: total,
      sha256Hex: hash.digest('hex'),
    };
  }

  async commitStagedObject(params: CommitStagedObjectParams): Promise<CommitStagedObjectResult> {
    const staged = this.objects.get(params.stagingKey);
    if (!staged) {
      throw new MediaStorageError(`Missing staging key "${params.stagingKey}".`, 'NOT_FOUND', false);
    }
    this.objects.delete(params.stagingKey);
    this.objects.set(params.storageKey, { body: staged.body, contentType: params.contentType });
    return { storageKey: params.storageKey, sizeBytes: staged.body.byteLength };
  }

  async getStream(params: GetMediaObjectStreamParams): Promise<GetMediaObjectStreamResult | null> {
    const found = this.objects.get(params.objectKey);
    if (!found) return null;
    const slice = params.range
      ? found.body.subarray(params.range.start, (params.range.end ?? found.body.byteLength - 1) + 1)
      : found.body;
    return {
      stream: Readable.from(slice),
      sizeBytes: slice.byteLength,
      totalSizeBytes: found.body.byteLength,
      rangeApplied: Boolean(params.range),
      startOffset: params.range?.start ?? 0,
      endOffset: (params.range?.end ?? found.body.byteLength - 1),
      contentType: found.contentType,
    };
  }

  async readHeaderSlice(objectKey: string, maxBytes = 4096): Promise<Buffer | null> {
    const found = this.objects.get(objectKey);
    if (!found) return null;
    return found.body.subarray(0, maxBytes);
  }

  async withLocalScratchCopy<T>(
    objectKey: string,
    options: LocalScratchCopyOptions,
    callback: (context: LocalScratchCopyContext) => Promise<T>
  ): Promise<T> {
    return this.scratch.withStreamedScratchFile({
      objectKey,
      options,
      openStream: async (signal) => {
        const entry = this.objects.get(objectKey);
        if (!entry) {
          throw new MediaStorageError(`Remote object "${objectKey}" not found.`, 'NOT_FOUND', false);
        }
        const failMid = this.failMidStreamKey === objectKey;
        const delayMs = this.slowStreamDelayMs;
        const buf = entry.body;

        const stream = new Readable({
          read() {},
        });

        void (async () => {
          try {
            const half = Math.max(1, Math.floor(buf.length / 2));
            if (signal.aborted) {
              stream.destroy(new MediaUploadAbortedError());
              return;
            }
            stream.push(buf.subarray(0, half));
            if (delayMs > 0) {
              await new Promise((r) => setTimeout(r, delayMs));
            }
            if (signal.aborted) {
              stream.destroy(new MediaUploadAbortedError());
              return;
            }
            if (failMid) {
              stream.destroy(new Error('Simulated remote stream TCP reset'));
              return;
            }
            if (half < buf.length) {
              stream.push(buf.subarray(half));
            }
            stream.push(null);
          } catch (err: any) {
            stream.destroy(err);
          }
        })();

        return {
          stream,
          knownSizeBytes: this.omitKnownSize ? undefined : buf.byteLength,
        };
      },
      callback,
    });
  }
}

export async function runVideoEditingV1M10Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 10 Storage Portability & Scratch Hardening Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m10-'));
  const localStoreRoot = path.join(tmpRoot, 'local-store');
  const scratchRoot = path.join(tmpRoot, 'scratch-root');

  try {
    // 1. Local fast path: zero copy, original never removed on success or error, security bounds enforced
    {
      const localStore = new LocalFilesystemMediaObjectStore({ rootDir: localStoreRoot });
      const key = 'workspaces/default/assets/fast.mp4';
      const payload = buildValidMp4Bytes();
      await localStore.put({ objectKey: key, body: payload, contentType: 'video/mp4' });
      const expectedDirectPath = await localStore.resolveContainmentSafePath(key);

      let seenFastPath = false;
      const result = await localStore.withLocalScratchCopy(
        key,
        { workspaceId: 'default', maxBytes: 100_000, expectedBytes: payload.length },
        async (ctx) => {
          seenFastPath = ctx.isDirectLocalFastPath;
          assert.equal(ctx.filePath, expectedDirectPath);
          assert.equal(ctx.sizeBytes, payload.length);
          return 'ok';
        }
      );
      assert.equal(result, 'ok');
      assert.equal(seenFastPath, true);
      assert.equal(await localStore.exists(key), true);

      // Callback failure leaves original object intact
      await assert.rejects(
        () =>
          localStore.withLocalScratchCopy(
            key,
            { workspaceId: 'default', maxBytes: 100_000 },
            async () => {
              throw new Error('downstream callback exploded');
            }
          ),
        /downstream callback exploded/
      );
      assert.equal(await localStore.exists(key), true);

      // Workspace mismatch & Windows/traversal rejections
      await assert.rejects(
        () =>
          localStore.withLocalScratchCopy(
            key,
            { workspaceId: 'ws_other', maxBytes: 100_000 },
            async () => 'no'
          ),
        MediaStorageSecurityError
      );
      await assert.rejects(
        () =>
          localStore.withLocalScratchCopy(
            'workspaces\\default\\assets\\fast.mp4',
            { workspaceId: 'default', maxBytes: 100_000 },
            async () => 'no'
          ),
        MediaStorageSecurityError
      );
      await assert.rejects(
        () =>
          localStore.withLocalScratchCopy(
            'workspaces/default/../ws_other/assets/fast.mp4',
            { workspaceId: 'default', maxBytes: 100_000 },
            async () => 'no'
          ),
        MediaStorageSecurityError
      );
      // Max size violation
      await assert.rejects(
        () =>
          localStore.withLocalScratchCopy(
            key,
            { workspaceId: 'default', maxBytes: 5 },
            async () => 'no'
          ),
        MediaUploadSizeExceededError
      );
      testsPassed++;
    }

    // 2. Remote scratch lifecycle: creation, success cleanup, exception cleanup, interruption cleanup, Windows/path safety
    {
      const scratch = new LocalScratchWorkspace({ scratchRootDir: scratchRoot });
      const remote = new FakeRemoteStreamingObjectStore(scratch);
      const key = 'workspaces/default/assets/remote.mp4';
      const payload = buildValidMp4Bytes();
      await remote.put({ objectKey: key, body: payload, contentType: 'video/mp4' });

      let capturedScratchPath = '';
      await remote.withLocalScratchCopy(
        key,
        { workspaceId: 'default', maxBytes: 100_000, fileExtension: '../../bad.exe' },
        async (ctx) => {
          assert.equal(ctx.isDirectLocalFastPath, false);
          assert.ok(ctx.filePath.startsWith(scratchRoot));
          assert.ok(ctx.filePath.endsWith('.bin')); // Malicious extension sanitized
          const diskBytes = await fs.readFile(ctx.filePath);
          assert.deepEqual(diskBytes, payload);
          capturedScratchPath = ctx.filePath;
        }
      );
      // Unpredictable scratch dir cleaned up after success & original remote object preserved
      await assert.rejects(() => fs.stat(path.dirname(capturedScratchPath)));
      assert.equal(await remote.exists(key), true);

      // Callback failure guarantees cleanup
      let failedScratchDir = '';
      await assert.rejects(
        () =>
          remote.withLocalScratchCopy(
            key,
            { workspaceId: 'default', maxBytes: 100_000 },
            async (ctx) => {
              failedScratchDir = path.dirname(ctx.filePath);
              throw new Error('boom inside callback');
            }
          ),
        /boom inside callback/
      );
      await assert.rejects(() => fs.stat(failedScratchDir));
      assert.equal(scratch.getActiveStats().activeDirs, 0);
      assert.equal(scratch.getActiveStats().reservedBytes, 0);

      // Stream interruption removes partial file
      remote.failMidStreamKey = key;
      await assert.rejects(
        () =>
          remote.withLocalScratchCopy(
            key,
            { workspaceId: 'default', maxBytes: 100_000 },
            async () => 'should not reach callback'
          ),
        /Simulated remote stream TCP reset/
      );
      remote.failMidStreamKey = null;
      const leftovers = await fs.readdir(scratchRoot);
      assert.equal(leftovers.length, 0);

      // Size violation mid-stream (when size omitted upfront) deletes partial file cleanly
      remote.omitKnownSize = true;
      await assert.rejects(
        () =>
          remote.withLocalScratchCopy(
            key,
            { workspaceId: 'default', maxBytes: 10 },
            async () => 'too big'
          ),
        MediaUploadSizeExceededError
      );
      remote.omitKnownSize = false;
      assert.equal((await fs.readdir(scratchRoot)).length, 0);
      testsPassed++;
    }

    // 3. Insufficient disk space, abort propagation, timeout enforcement, and symlink rejection
    {
      const lowDiskScratch = new LocalScratchWorkspace({
        scratchRootDir: path.join(tmpRoot, 'scratch-lowdisk'),
        statfsFn: async () => ({ bavail: 1, bsize: 512 }),
        minFreeMarginBytes: 1_048_576,
      });
      const lowRemote = new FakeRemoteStreamingObjectStore(lowDiskScratch);
      await lowRemote.put({
        objectKey: 'workspaces/default/assets/tiny.mp4',
        body: buildValidMp4Bytes(),
        contentType: 'video/mp4',
      });
      await assert.rejects(
        () =>
          lowRemote.withLocalScratchCopy(
            'workspaces/default/assets/tiny.mp4',
            { workspaceId: 'default', maxBytes: 100_000 },
            async () => 'no space'
          ),
        MediaStorageInsufficientDiskSpaceError
      );
      assert.equal(lowDiskScratch.getActiveStats().reservedBytes, 0);

      // Abort propagation during slow download & timeout during slow download
      const slowScratch = new LocalScratchWorkspace({ scratchRootDir: path.join(tmpRoot, 'scratch-slow') });
      const slowRemote = new FakeRemoteStreamingObjectStore(slowScratch);
      slowRemote.slowStreamDelayMs = 150;
      await slowRemote.put({
        objectKey: 'workspaces/default/assets/slow.mp4',
        body: buildValidMp4Bytes(),
        contentType: 'video/mp4',
      });

      const ac = new AbortController();
      setTimeout(() => ac.abort(), 25);
      await assert.rejects(
        () =>
          slowRemote.withLocalScratchCopy(
            'workspaces/default/assets/slow.mp4',
            { workspaceId: 'default', maxBytes: 100_000, signal: ac.signal },
            async () => 'aborted'
          ),
        MediaUploadAbortedError
      );

      await assert.rejects(
        () =>
          slowRemote.withLocalScratchCopy(
            'workspaces/default/assets/slow.mp4',
            { workspaceId: 'default', maxBytes: 100_000, timeoutMs: 30 },
            async () => 'timed out'
          ),
        MediaStorageTimeoutError
      );
      assert.equal(slowScratch.getActiveStats().activeDirs, 0);

      // Symlink check when supported by OS privilege
      const symTestStore = new LocalFilesystemMediaObjectStore({
        rootDir: path.join(tmpRoot, 'sym-store'),
      });
      const realKey = 'workspaces/default/assets/real.mp4';
      await symTestStore.put({ objectKey: realKey, body: buildValidMp4Bytes(), contentType: 'video/mp4' });
      const symTarget = path.join(tmpRoot, 'sym-store', 'workspaces', 'default', 'assets', 'real.mp4');
      const symLinkPath = path.join(tmpRoot, 'sym-store', 'workspaces', 'default', 'assets', 'link.mp4');
      let symlinkCreated = false;
      try {
        await fs.symlink(symTarget, symLinkPath, 'file');
        symlinkCreated = true;
      } catch {
        // Windows unprivileged accounts may deny SeCreateSymbolicLinkPrivilege (EPERM)
      }
      if (symlinkCreated) {
        await assert.rejects(
          () =>
            symTestStore.withLocalScratchCopy(
              'workspaces/default/assets/link.mp4',
              { workspaceId: 'default', maxBytes: 100_000 },
              async () => 'no symlink'
            ),
          MediaStorageSecurityError
        );
      }
      testsPassed++;
    }

    // 4. Concurrency isolation: same object parallel access, one failing while sibling succeeds, different workspaces
    {
      const concScratch = new LocalScratchWorkspace({
        scratchRootDir: path.join(tmpRoot, 'scratch-conc'),
        maxConcurrentOps: 3,
      });
      const concRemote = new FakeRemoteStreamingObjectStore(concScratch);
      await concRemote.put({
        objectKey: 'workspaces/ws_a/assets/shared.mp4',
        body: buildValidMp4Bytes(),
        contentType: 'video/mp4',
      });
      await concRemote.put({
        objectKey: 'workspaces/ws_b/assets/shared.mp4',
        body: buildValidPngBytes(),
        contentType: 'image/png',
      });

      const seenPaths = new Set<string>();
      const [res1, err2, res3] = await Promise.all([
        concRemote.withLocalScratchCopy(
          'workspaces/ws_a/assets/shared.mp4',
          { workspaceId: 'ws_a', maxBytes: 100_000 },
          async (ctx) => {
            seenPaths.add(ctx.filePath);
            await new Promise((r) => setTimeout(r, 40));
            return (await fs.readFile(ctx.filePath)).byteLength;
          }
        ),
        concRemote
          .withLocalScratchCopy(
            'workspaces/ws_a/assets/shared.mp4',
            { workspaceId: 'ws_a', maxBytes: 100_000 },
            async (ctx) => {
              seenPaths.add(ctx.filePath);
              throw new Error('sibling failure');
            }
          )
          .catch((e) => e),
        concRemote.withLocalScratchCopy(
          'workspaces/ws_b/assets/shared.mp4',
          { workspaceId: 'ws_b', maxBytes: 100_000 },
          async (ctx) => {
            seenPaths.add(ctx.filePath);
            await new Promise((r) => setTimeout(r, 30));
            return (await fs.readFile(ctx.filePath)).byteLength;
          }
        ),
      ]);

      assert.equal(res1, buildValidMp4Bytes().byteLength);
      assert.ok(err2 instanceof Error && err2.message === 'sibling failure');
      assert.equal(res3, buildValidPngBytes().byteLength);
      assert.equal(seenPaths.size, 3); // Independent non-colliding scratch files
      assert.equal((await fs.readdir(concScratch.scratchRootDir)).length, 0);
      testsPassed++;
    }

    // 5. Orphan recovery (`reconcileStaleScratchDirs`) preserves active/recent dirs and removes stale dirs
    {
      const orphanRoot = path.join(tmpRoot, 'scratch-orphan');
      await fs.mkdir(orphanRoot, { recursive: true });
      const staleDir = path.join(orphanRoot, 'scratch_deadbeef1234');
      const freshDir = path.join(orphanRoot, 'scratch_livecafe5678');
      await fs.mkdir(staleDir);
      await fs.mkdir(freshDir);
      await fs.writeFile(path.join(staleDir, 'partial.bin'), Buffer.from('dead'));
      await fs.writeFile(path.join(freshDir, 'live.bin'), Buffer.from('live'));
      const past = new Date(Date.now() - 10 * 60_000);
      await fs.utimes(staleDir, past, past);

      const orphanScratch = new LocalScratchWorkspace({ scratchRootDir: orphanRoot });
      const rec = await orphanScratch.reconcileStaleScratchDirs({ maxAgeMs: 60_000 });
      assert.equal(rec.deleted, 1);
      await assert.rejects(() => fs.stat(staleDir));
      assert.ok((await fs.stat(freshDir)).isDirectory());
      testsPassed++;
    }

    // 6. Migrated Consumer Tests (#3 UploadIngestionCoordinator + #6 MediaValidationRunner) against FakeRemoteMediaObjectStore
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);
    const assetRepo = new SqliteMediaAssetRepository(db);
    const projectRepo = new SqliteVideoProjectRepository(db);
    const edlRepo = new SqliteVideoEdlRepository(db);
    const outputRepo = new SqliteVideoRenderOutputRepository(db);
    const jobRepo = new SqliteVideoEditingJobRepository(db);
    const evalRepo = new SqliteVideoQualityEvaluationRepository(db);
    const revRepo = new SqliteVideoRevisionProposalRepository(db);
    const scenePlanRepo = new SqliteVideoScenePlanRepository(db);

    const pipelineScratch = new LocalScratchWorkspace({
      scratchRootDir: path.join(tmpRoot, 'scratch-pipeline'),
    });
    const fakeRemoteStore = new FakeRemoteStreamingObjectStore(pipelineScratch);

    try {
      // Test UploadIngestionCoordinator (#3) + MediaValidationRunner (#6) against remote store (NO resolveContainmentSafePath!)
      const pngBytes = buildValidPngBytes();
      const writerRegistry = new ActiveUploadWriterRegistry();
      const coordinator = new UploadIngestionCoordinator({
        assetRepo,
        store: fakeRemoteStore,
        writerRegistry,
      });

      const initImg = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: 'IMAGE',
        originalFilename: 'remote-slide.png',
        declaredMimeType: 'image/png',
        expectedSizeBytes: pngBytes.length,
        idempotencyKey: 'idem_m10_img_1',
        requestHash: 'hash_m10_img_1',
        createdBy: 'op',
      });
      const validatedImg = await coordinator.executeUploadPut({
        assetId: initImg.asset.id,
        workspaceId: 'default',
        stream: Readable.from(pngBytes),
        actorSubject: 'op',
      });
      assert.equal(validatedImg.status, 'VALIDATED');

      // Seed VIDEO asset and validate through MediaValidationRunner using mocked ffprobe against scratch path
      const mp4Bytes = buildValidMp4Bytes();
      const initVid = await assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: 'VIDEO',
        originalFilename: 'remote-clip.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: mp4Bytes.length,
        idempotencyKey: 'idem_m10_vid_1',
        requestHash: 'hash_m10_vid_1',
        createdBy: 'op',
      });
      const pendingVid = await coordinator.executeUploadPut({
        assetId: initVid.asset.id,
        workspaceId: 'default',
        stream: Readable.from(mp4Bytes),
        actorSubject: 'op',
      });
      assert.equal(pendingVid.status, 'VALIDATION_PENDING');

      let validationSawScratchFile = false;
      const valRunner = new MediaValidationRunner({
        assetRepo,
        store: fakeRemoteStore,
        probeFn: async (filePath, opts) => {
          assert.ok(filePath.startsWith(pipelineScratch.scratchRootDir));
          const buf = await fs.readFile(filePath);
          assert.deepEqual(buf, mp4Bytes);
          validationSawScratchFile = true;
          return {
            mediaKind: opts.mediaKind,
            containerFormat: 'mp4',
            durationMs: 6000,
            width: 1080,
            height: 1920,
            fps: 30,
            videoCodec: 'h264',
            audioCodec: 'aac',
            audioChannels: 2,
            sampleRate: 48000,
            sizeBytes: buf.length,
            sha256Hex: opts.sha256Hex,
          };
        },
      });
      const validatedVid = await valRunner.validatePendingAsset(pendingVid.id, 'default', 'val');
      assert.ok(validatedVid && validatedVid.status === 'VALIDATED');
      assert.equal(validationSawScratchFile, true);
      assert.equal(pipelineScratch.getActiveStats().activeDirs, 0);
      testsPassed++;

      // 7. Migrated Consumers #1 EDL Compiler + RenderService (FFmpeg/FFprobe fail cleanup + success) + #2 PostRenderEvaluator
      const project = await projectRepo.createProject({
        workspaceId: 'default',
        title: 'M10 Remote Storage Project',
        createdBy: 'op',
      });
      await assetRepo.linkAssetToProject({
        videoProjectId: project.id,
        assetId: validatedVid.id,
        workspaceId: 'default',
        role: 'SOURCE',
        sortOrder: 0,
      });

      const compiler = new VideoEdlCompiler({ assetRepo, store: fakeRemoteStore });
      const edlSpec = VideoEdlV1Schema.parse({
        schemaVersion: '1.0',
        projectId: project.id,
        workspaceId: 'default',
        edlRevision: 1,
        profile: 'REEL_9_16',
        canvas: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1, sar: '1:1' },
        safeZone: { topMarginPx: 140, bottomMarginPx: 260, leftMarginPx: 40, rightMarginPx: 120 },
        videoClips: [
          {
            id: 'clip_m10_1',
            assetId: validatedVid.id,
            sourceInFrame: 0,
            sourceOutFrame: 90,
            sourceFpsNum: 30,
            sourceFpsDen: 1,
            timelineStartFrame: 0,
            timelineEndFrame: 90,
            scaleMode: 'COVER_CENTER',
            transitionIn: { type: 'NONE', durationFrames: 0 },
            clipVolume: 1,
          },
        ],
        audioTracks: [],
        subtitles: { enabled: false },
      });

      const compiled = await compiler.compile({ edl: edlSpec, projectId: project.id, workspaceId: 'default' });
      assert.equal(compiled.inputs.length, 1);
      // Compile must NOT download scratch files
      assert.equal((await fs.readdir(pipelineScratch.scratchRootDir)).length, 0);

      await edlRepo.saveRevision({
        videoProjectId: project.id,
        workspaceId: 'default',
        edl: edlSpec,
        expectedRevision: 0,
        createdBy: 'op',
      });
      await projectRepo.transitionToReady(project.id, 'default', project.version);

      // FFmpeg failure cleans up materialized render input scratch dir
      const failJobReq = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m10_rnd_fail',
        requestHash: 'req_m10_rnd_fail',
      });
      const failClaimed = await jobRepo.claimNextDueJob('m10_worker_fail', 30_000);
      assert.ok(failClaimed && failClaimed.id === failJobReq.job.id);

      const failRenderSvc = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store: fakeRemoteStore,
        binaryResolver: createStubBinaries(),
        spawnFn: (_cmd, args) => {
          const iIdx = args.indexOf('-i');
          assert.ok(iIdx > -1 && args[iIdx + 1]!.startsWith(pipelineScratch.scratchRootDir));
          const proc = new EventEmitter() as any;
          proc.stdout = new EventEmitter();
          proc.stderr = new EventEmitter();
          proc.kill = () => true;
          queueMicrotask(() => {
            proc.stderr.emit('data', Buffer.from('Simulated FFmpeg encoding failure'));
            proc.emit('exit', 1, null);
            proc.emit('close', 1, null);
          });
          return proc as ChildProcess;
        },
        statfsFn: async () => ({ bavail: 10_000_000, bsize: 4096 }),
      });
      await assert.rejects(() => failRenderSvc.renderJob(failClaimed), VideoRenderError);
      assert.equal(pipelineScratch.getActiveStats().activeDirs, 0);
      assert.equal((await fs.readdir(pipelineScratch.scratchRootDir)).length, 0);
      await jobRepo.failOrRetryJob(failClaimed.id, 'm10_worker_fail', failClaimed.leaseEpoch, 'RENDER_FAILED', false);

      // FFprobe failure after FFmpeg succeeds also cleans up scratch dirs cleanly
      const probeFailJobReq = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m10_probe_fail',
        requestHash: 'req_m10_probe_fail',
      });
      const probeFailClaimed = await jobRepo.claimNextDueJob('m10_worker_probe', 30_000);
      assert.ok(probeFailClaimed && probeFailClaimed.id === probeFailJobReq.job.id);
      const probeFailSvc = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store: fakeRemoteStore,
        binaryResolver: createStubBinaries(),
        spawnFn: (_cmd, args) => {
          const proc = new EventEmitter() as any;
          proc.stdout = new EventEmitter();
          proc.stderr = new EventEmitter();
          proc.kill = () => true;
          const outPath = args[args.length - 1]!;
          queueMicrotask(async () => {
            await fs.writeFile(outPath, mp4Bytes);
            proc.emit('exit', 0, null);
            proc.emit('close', 0, null);
          });
          return proc as ChildProcess;
        },
        probeFn: async () => {
          throw new VideoRenderError('FFprobe failed', 'VERIFICATION_FAILED', 'ffprobe', false);
        },
        statfsFn: async () => ({ bavail: 10_000_000, bsize: 4096 }),
      });
      await assert.rejects(() => probeFailSvc.renderJob(probeFailClaimed), VideoRenderError);
      assert.equal((await fs.readdir(pipelineScratch.scratchRootDir)).length, 0);
      await jobRepo.failOrRetryJob(
        probeFailClaimed.id,
        'm10_worker_probe',
        probeFailClaimed.leaseEpoch,
        'VERIFICATION_FAILED',
        false
      );

      // Successful mocked render against remote store
      const okJobReq = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m10_rnd_ok',
        requestHash: 'req_m10_rnd_ok',
      });
      const okClaimed = await jobRepo.claimNextDueJob('m10_worker_ok', 30_000);
      assert.ok(okClaimed && okClaimed.id === okJobReq.job.id);

      const okRenderSvc = new VideoProjectRenderService({
        edlRepo,
        outputRepo,
        assetRepo,
        store: fakeRemoteStore,
        binaryResolver: createStubBinaries(),
        spawnFn: (_cmd, args) => {
          const iIdx = args.indexOf('-i');
          const inpPath = args[iIdx + 1]!;
          assert.ok(inpPath.startsWith(pipelineScratch.scratchRootDir));
          const proc = new EventEmitter() as any;
          proc.stdout = new EventEmitter();
          proc.stderr = new EventEmitter();
          proc.kill = () => true;
          const outPath = args[args.length - 1]!;
          queueMicrotask(async () => {
            const inpBuf = await fs.readFile(inpPath);
            assert.deepEqual(inpBuf, mp4Bytes);
            await fs.writeFile(outPath, mp4Bytes);
            proc.emit('exit', 0, null);
            proc.emit('close', 0, null);
          });
          return proc as ChildProcess;
        },
        probeFn: async (filePath) => {
          const st = await fs.stat(filePath);
          return {
            formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
            durationMs: 3000,
            sizeBytes: st.size,
            streams: [
              { codecType: 'video', codecName: 'h264', width: 1080, height: 1920, fps: 30 },
              { codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2 },
            ],
          };
        },
        statfsFn: async () => ({ bavail: 10_000_000, bsize: 4096 }),
      });

      const renderOut = await okRenderSvc.renderJob(okClaimed);
      assert.equal(renderOut.status, 'COMMITTED');
      assert.equal((await fs.readdir(pipelineScratch.scratchRootDir)).length, 0);

      // Migrated Consumer #2: PostRenderQualityEvaluator reads rendered MP4 strictly through remote scratch
      const revEngine = new ControlledRevisionEngine({
        evalRepo,
        scenePlanRepo,
        edlRepo,
        assetRepo,
        revisionRepo: revRepo,
        store: fakeRemoteStore,
      });
      let postEvalSawScratch = false;
      const postEvaluator = new PostRenderQualityEvaluator({
        projectRepo,
        outputRepo,
        edlRepo,
        assetRepo,
        evalRepo,
        scenePlanRepo,
        revisionEngine: revEngine,
        store: fakeRemoteStore,
        binaryResolver: createStubBinaries(),
        ffprobeFn: async (filePath) => {
          assert.ok(filePath.startsWith(pipelineScratch.scratchRootDir));
          postEvalSawScratch = true;
          return {
            formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
            durationMs: 3000,
            sizeBytes: mp4Bytes.length,
            streams: [
              { codecType: 'video', codecName: 'h264', width: 1080, height: 1920, fps: 30 },
              { codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2 },
            ],
          };
        },
        spawnFn: () => {
          const proc = new EventEmitter() as any;
          proc.stdout = new EventEmitter();
          proc.stderr = new EventEmitter();
          proc.kill = () => true;
          queueMicrotask(() => {
            proc.stderr.emit('data', Buffer.from('I: -16.0 LUFS\nLRA: 4.0 LU\nPeak: -1.5 dBFS\n'));
            proc.emit('exit', 0, null);
            proc.emit('close', 0, null);
          });
          return proc as ChildProcess;
        },
      });
      const evalRes = await postEvaluator.evaluateRenderedOutput({
        projectId: project.id,
        workspaceId: 'default',
        renderOutputId: renderOut.id,
        idempotencyKey: 'idem_m10_post_1',
        actorSubject: 'op',
      });
      assert.equal(evalRes.evaluation.reportJson.measuredFactsSummary.renderOutputVerified, true);
      assert.equal(postEvalSawScratch, true);
      assert.equal((await fs.readdir(pipelineScratch.scratchRootDir)).length, 0);
      testsPassed++;

      // 8. Migrated Consumers #4 AudioSubtitleAnalyzer & #5 FfmpegFrameExtractor against FakeRemoteMediaObjectStore
      {
        let audioSawScratch = false;
        const audioAnalyzer = new AudioSubtitleAnalyzer({
          assetRepo,
          store: fakeRemoteStore,
          binaryResolver: createStubBinaries(),
          spawnFn: (_cmd, args) => {
            const iIdx = args.indexOf('-i');
            assert.ok(args[iIdx + 1]!.startsWith(pipelineScratch.scratchRootDir));
            audioSawScratch = true;
            const proc = new EventEmitter() as any;
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.kill = () => true;
            queueMicrotask(() => {
              proc.stderr.emit('data', Buffer.from('I: -14.5 LUFS\nLRA: 3.5 LU\nPeak: -1.2 dBFS\n'));
              proc.emit('exit', 0, null);
              proc.emit('close', 0, null);
            });
            return proc as ChildProcess;
          },
        });
        const audRep = await audioAnalyzer.analyzeAssetAudio({
          assetId: validatedVid.id,
          workspaceId: 'default',
        });
        assert.equal(audioSawScratch, true);
        assert.equal(audRep.integratedLufs, -14.5);
        assert.equal((await fs.readdir(pipelineScratch.scratchRootDir)).length, 0);

        let framesSawScratch = false;
        const extractor = new FfmpegFrameExtractor({
          binaryResolver: createStubBinaries(),
          spawnFn: (_cmd, args) => {
            const iIdx = args.indexOf('-i');
            assert.ok(args[iIdx + 1]!.startsWith(pipelineScratch.scratchRootDir));
            framesSawScratch = true;
            const outFile = args[args.length - 1]!;
            const proc = new EventEmitter() as any;
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.kill = () => true;
            queueMicrotask(async () => {
              await fs.writeFile(outFile, buildValidPngBytes());
              proc.emit('exit', 0, null);
              proc.emit('close', 0, null);
            });
            return proc as ChildProcess;
          },
        });
        const sampled = await extractor.sampleFrames({
          asset: validatedVid,
          maxFrames: 1,
          maxImageBytes: 100_000,
          store: fakeRemoteStore,
        });
        assert.equal(framesSawScratch, true);
        assert.equal(sampled.length, 1);
        assert.equal(sampled[0]!.mimeType, 'image/png');
        assert.equal((await fs.readdir(pipelineScratch.scratchRootDir)).length, 0);
        testsPassed++;
      }
    } finally {
      db.sqlite.close();
    }

    console.log(`\nM10 Storage Portability & Scratch Hardening Tests PASSED: ${testsPassed}/${totalTests}\n`);
    return {
      success: testsPassed === totalTests,
      testsPassed,
      totalTests,
    };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

const executedDirectly =
  process.argv[1] &&
  import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href;

if (executedDirectly) {
  runVideoEditingV1M10Tests()
    .then((res) => {
      console.log('M10 Result:', JSON.stringify(res, null, 2));
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('M10 Failed:', err);
      process.exit(1);
    });
}
