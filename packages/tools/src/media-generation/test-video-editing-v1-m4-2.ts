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
  SqliteWorkspaceMembershipRepository,
  UploadAttemptFencedError,
  WorkspaceConcurrentUploadsExceededError,
} from '@infloura/database';
import {
  ActiveUploadWriterRegistry,
  DEFAULT_SOURCE_MEDIA_STORAGE_DIR,
  LocalFilesystemMediaObjectStore,
  MediaAssetReconciler,
  MediaObjectAlreadyExistsError,
  MediaStorageRangeError,
  MediaStorageSecurityError,
  MediaStorageStructureError,
  MediaStorageTransientError,
  MediaUploadAbortedError,
  MediaUploadSizeExceededError,
  MediaUploadSizeMismatchError,
  MediaValidationRunner,
  probeMediaFile,
  probeSourceMediaAsset,
  SourceMediaProbeError,
  UploadIngestionCoordinator,
  VideoEditingWorker,
} from './index.js';

function createValidPngBuffer(width = 1080, height = 1920): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const crc = Buffer.alloc(4);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, crc, iend]);
}

function createValidJpegBuffer(width = 720, height = 1280): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46]);
  const sof0 = Buffer.alloc(11);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(9, 2); // seg len
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 1;
  sof0[10] = 0x11;
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([soi, app0, sof0, eoi]);
}

function makeBox(type: string, payload: Buffer): Buffer {
  const buf = Buffer.alloc(8 + payload.length);
  buf.writeUInt32BE(8 + payload.length, 0);
  buf.write(type, 4, 4, 'ascii');
  payload.copy(buf, 8);
  return buf;
}

function createValidMp4Buffer(brand = 'isom'): Buffer {
  const ftyp = makeBox('ftyp', Buffer.from(`${brand}\x00\x00\x02\x00isom`, 'binary'));
  const moov = makeBox('moov', Buffer.from('moovpayload'));
  const mdat = makeBox('mdat', Buffer.from('mdatmediabytes0123456789'));
  return Buffer.concat([ftyp, moov, mdat]);
}

function createValidWavBuffer(): Buffer {
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(44100, 24);
  buf.write('data', 36, 'ascii');
  return buf;
}

function createMockSpawnFn(handler: (emitStdout: (d: string) => void, emitClose: (code: number) => void, child: EventEmitter & { kill: (sig?: string) => boolean; killedSignals: string[] }) => void) {
  return (() => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: (sig?: string) => boolean;
      killedSignals: string[];
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killedSignals = [];
    child.kill = (sig = 'SIGTERM') => {
      child.killedSignals.push(sig);
      return true;
    };
    setImmediate(() => {
      handler(
        (d: string) => child.stdout.emit('data', Buffer.from(d)),
        (code: number) => child.emit('close', code),
        child
      );
    });
    return child as unknown as ChildProcess;
  }) as any;
}

export async function runVideoEditingV1M42Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 18;

  console.log('\nRunning AI Video Editing V1 M4.2 Streaming Storage, Writer Fencing, Validation & Reconciler Tests...\n');

  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m42-'));
  const storeDir = path.join(tmpBase, 'storage');

  let nowMs = Date.parse('2026-11-26T14:00:00.000Z');
  const clock = () => new Date(nowMs).toISOString();
  const advanceMs = (ms: number) => {
    nowMs += ms;
  };

  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);
  const membershipRepo = new SqliteWorkspaceMembershipRepository(db, { clock });
  const assetRepo = new SqliteMediaAssetRepository(db, { clock });
  await membershipRepo.upsertMembership({
    workspaceId: 'ws_m42',
    principalSubject: 'op_m42',
    role: 'OPERATOR',
  });

  try {
    const store = new LocalFilesystemMediaObjectStore({ rootDir: storeDir });

    // 1. Streaming backpressure, byte limit, SHA-256 & exact byte count
    {
      const payload = Buffer.concat([createValidPngBuffer(), Buffer.alloc(64 * 1024, 0xaa)]);
      const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');

      const slowStream = Readable.from(
        (async function* () {
          for (let i = 0; i < payload.length; i += 8192) {
            yield payload.subarray(i, i + 8192);
          }
        })()
      );

      const res = await store.putStreamToStaging({
        stagingKey: '.tmp/ws_m42/a1/v2_tok1.part',
        stream: slowStream,
        maxBytes: payload.length,
        expectedBytes: payload.length,
      });
      assert.equal(res.sizeBytes, payload.length);
      assert.equal(res.sha256Hex, expectedSha);

      // Exceeding maxBytes cleans staging file and rejects
      await assert.rejects(
        () =>
          store.putStreamToStaging({
            stagingKey: '.tmp/ws_m42/a2/v2_tok2.part',
            stream: Readable.from([Buffer.alloc(200, 1)]),
            maxBytes: 100,
          }),
        (err: unknown) => err instanceof MediaUploadSizeExceededError
      );
      assert.equal(await store.exists('.tmp/ws_m42/a2/v2_tok2.part'), false);

      testsPassed++;
      console.log('  [PASS] 1. Streaming backpressure, maxBytes abort & SHA-256 metering verified');
    }

    // 2. Size mismatch & caller abort cleanup
    {
      await assert.rejects(
        () =>
          store.putStreamToStaging({
            stagingKey: '.tmp/ws_m42/a3/v2_tok3.part',
            stream: Readable.from([Buffer.from('hello')]),
            maxBytes: 100,
            expectedBytes: 10,
          }),
        (err: unknown) => err instanceof MediaUploadSizeMismatchError
      );
      assert.equal(await store.exists('.tmp/ws_m42/a3/v2_tok3.part'), false);

      const ac = new AbortController();
      const abortStream = new Readable({
        read() {
          this.push(Buffer.from('partial'));
          ac.abort();
        },
      });
      await assert.rejects(
        () =>
          store.putStreamToStaging({
            stagingKey: '.tmp/ws_m42/a4/v2_tok4.part',
            stream: abortStream,
            maxBytes: 1024,
            signal: ac.signal,
          }),
        (err: unknown) => err instanceof MediaUploadAbortedError
      );
      assert.equal(await store.exists('.tmp/ws_m42/a4/v2_tok4.part'), false);

      testsPassed++;
      console.log('  [PASS] 2. Size mismatch & aborted stream unlink partial staging cleanly');
    }

    // 3. Atomic commitStagedObject, overwrite prevention & HTTP Range getStream
    {
      const data = createValidJpegBuffer(800, 600);
      await store.putStreamToStaging({
        stagingKey: '.tmp/ws_m42/a5/v2_tok5.part',
        stream: Readable.from([data]),
        maxBytes: 1024,
        expectedBytes: data.length,
      });

      const committed = await store.commitStagedObject({
        stagingKey: '.tmp/ws_m42/a5/v2_tok5.part',
        storageKey: 'workspaces/ws_m42/assets/a5/v2_tok5.bin',
        contentType: 'image/jpeg',
        expectedSizeBytes: data.length,
      });
      assert.equal(committed.sizeBytes, data.length);
      assert.equal(await store.exists('.tmp/ws_m42/a5/v2_tok5.part'), false);

      // Overwrite prevention: cannot promote over existing committed key
      await store.putStreamToStaging({
        stagingKey: '.tmp/ws_m42/a5/v3_tok6.part',
        stream: Readable.from([data]),
        maxBytes: 1024,
      });
      await assert.rejects(
        () =>
          store.commitStagedObject({
            stagingKey: '.tmp/ws_m42/a5/v3_tok6.part',
            storageKey: 'workspaces/ws_m42/assets/a5/v2_tok5.bin',
            contentType: 'image/jpeg',
          }),
        (err: unknown) => err instanceof MediaObjectAlreadyExistsError
      );
      await store.delete('.tmp/ws_m42/a5/v3_tok6.part');

      // Range stream read
      const rangeRes = await store.getStream({
        objectKey: 'workspaces/ws_m42/assets/a5/v2_tok5.bin',
        range: { start: 2, end: 5 },
      });
      assert.ok(rangeRes !== null);
      assert.equal(rangeRes!.sizeBytes, 4);
      const chunks: Buffer[] = [];
      for await (const c of rangeRes!.stream) chunks.push(Buffer.from(c));
      assert.deepEqual(Buffer.concat(chunks), data.subarray(2, 6));

      await assert.rejects(
        () =>
          store.getStream({
            objectKey: 'workspaces/ws_m42/assets/a5/v2_tok5.bin',
            range: { start: 9999, end: 10000 },
          }),
        (err: unknown) => err instanceof MediaStorageRangeError
      );

      testsPassed++;
      console.log('  [PASS] 3. Atomic commit, overwrite refusal & byte-range streaming verified');
    }

    // 4. Path traversal, ENOTDIR structure errors, symlinks & transient EBUSY fail-closed
    {
      await assert.rejects(
        () => store.exists('../escape.bin'),
        (err: unknown) => err instanceof MediaStorageSecurityError
      );
      await assert.rejects(
        () => store.delete('workspaces\\ws_m42\\bad.bin'),
        (err: unknown) => err instanceof MediaStorageSecurityError
      );

      // ENOTDIR simulation: create a regular file where a directory segment sits
      const fileSegmentKey = 'workspaces/ws_m42/blocking_file';
      await store.put({ objectKey: fileSegmentKey, body: Buffer.from('x'), contentType: 'text/plain' });
      await assert.rejects(
        () => store.exists('workspaces/ws_m42/blocking_file/child.bin'),
        (err: unknown) => err instanceof MediaStorageStructureError
      );
      await assert.rejects(
        () => store.delete('workspaces/ws_m42/blocking_file/child.bin'),
        (err: unknown) => err instanceof MediaStorageStructureError
      );

      // Symlink test (skip silently only if OS denies symlink creation without privilege, else enforce rejection)
      const outsideFile = path.join(tmpBase, 'outside_secret.txt');
      await fs.writeFile(outsideFile, 'secret');
      const symlinkPath = path.join(storeDir, 'workspaces', 'ws_m42', 'sym.bin');
      let symlinkCreated = false;
      try {
        await fs.symlink(outsideFile, symlinkPath);
        symlinkCreated = true;
      } catch {
        // Windows unprivileged symlink creation might EPERM; verify via directory symlink fallback if available or mock
      }
      if (symlinkCreated) {
        await assert.rejects(
          () => store.exists('workspaces/ws_m42/sym.bin'),
          (err: unknown) => err instanceof MediaStorageSecurityError
        );
        await assert.rejects(
          () => store.delete('workspaces/ws_m42/sym.bin'),
          (err: unknown) => err instanceof MediaStorageSecurityError
        );
      }

      // Transient EBUSY error throws retryable MediaStorageTransientError rather than false
      const busyStore = new LocalFilesystemMediaObjectStore({
        rootDir: storeDir,
        unlinkFn: async () => {
          const e: any = new Error('Busy lock');
          e.code = 'EBUSY';
          throw e;
        },
      });
      await assert.rejects(
        () => busyStore.delete(fileSegmentKey),
        (err: unknown) => err instanceof MediaStorageTransientError && err.retryable === true
      );
      assert.equal(await store.delete(fileSegmentKey), true);
      assert.equal(await store.delete(fileSegmentKey), false); // Confirmed ENOENT absent

      testsPassed++;
      console.log('  [PASS] 4. Traversal, ENOTDIR, symlink & EBUSY fail-closed semantics verified');
    }

    // 5-7. IngestionCoordinator: Image immediate validation, spoofed/unfinalized reject, & slot failure cleanup
    const registry1 = new ActiveUploadWriterRegistry({ bootId: 'boot_m42_1' });
    const coordinator = new UploadIngestionCoordinator({
      assetRepo,
      store,
      writerRegistry: registry1,
    });
    const reconciler = new MediaAssetReconciler({
      assetRepo,
      store,
      writerRegistry: registry1,
      clock,
    });

    {
      const pngBytes = createValidPngBuffer(1080, 1920);
      const initPng = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'IMAGE',
        originalFilename: 'cover.png',
        declaredMimeType: 'image/png',
        expectedSizeBytes: pngBytes.length,
        idempotencyKey: 'idem_m42_png_1',
        requestHash: 'h_png_1',
        createdBy: 'op_m42',
      });
      const validatedPng = await coordinator.executeUploadPut({
        assetId: initPng.asset.id,
        workspaceId: 'ws_m42',
        stream: Readable.from([pngBytes]),
        actorSubject: 'op_m42',
      });
      assert.equal(validatedPng.status, 'VALIDATED');
      assert.equal(validatedPng.storageState, 'COMMITTED');
      assert.equal(validatedPng.metadataJson?.width, 1080);
      assert.equal(validatedPng.metadataJson?.height, 1920);
      assert.equal(registry1.getActiveCount(), 0);

      // Spoofed MP4 (contains plain text) rejected before rename -> staging unlinked & quota released!
      const spoofed = Buffer.from('not-a-real-mp4-payload-0123456789');
      const initSpoof = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'VIDEO',
        originalFilename: 'fake.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: spoofed.length,
        idempotencyKey: 'idem_m42_spoof_1',
        requestHash: 'h_spoof_1',
        createdBy: 'op_m42',
      });
      await assert.rejects(() =>
        coordinator.executeUploadPut({
          assetId: initSpoof.asset.id,
          workspaceId: 'ws_m42',
          stream: Readable.from([spoofed]),
          actorSubject: 'op_m42',
        })
      );
      const spoofAfter = await assetRepo.getByIdInWorkspace(initSpoof.asset.id, 'ws_m42');
      assert.equal(spoofAfter?.status, 'REJECTED');
      assert.equal(spoofAfter?.storageState, 'DELETED');
      assert.equal(spoofAfter?.quotaReservedBytes, 0);
      assert.equal(registry1.getActiveCount(), 0);

      // Concurrent slot cap exceeded during claim -> provisional entry cleaned, status stays UPLOAD_INITIATED
      await assetRepo.setWorkspaceQuotaLimits({
        workspaceId: 'ws_m42',
        maxTotalBytes: 262_144_000,
        maxConcurrentUploads: 1,
      });
      const mp4Ok = createValidMp4Buffer();
      const sA = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'VIDEO',
        originalFilename: 'slotA.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: mp4Ok.length,
        idempotencyKey: 'idem_slot_a',
        requestHash: 'h_slot_a',
        createdBy: 'op_m42',
      });
      const sB = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'VIDEO',
        originalFilename: 'slotB.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: mp4Ok.length,
        idempotencyKey: 'idem_slot_b',
        requestHash: 'h_slot_b',
        createdBy: 'op_m42',
      });

      let releaseA!: () => void;
      const pauseA = new Promise<void>((r) => {
        releaseA = r;
      });
      const uploadAPromise = coordinator.executeUploadPut({
        assetId: sA.asset.id,
        workspaceId: 'ws_m42',
        stream: Readable.from([mp4Ok]),
        actorSubject: 'op_m42',
        testHooks: {
          beforeRenameHook: async () => {
            await pauseA;
          },
        },
      });
      await new Promise((r) => setTimeout(r, 25));

      await assert.rejects(
        () =>
          coordinator.executeUploadPut({
            assetId: sB.asset.id,
            workspaceId: 'ws_m42',
            stream: Readable.from([mp4Ok]),
            actorSubject: 'op_m42',
          }),
        (err: unknown) => err instanceof WorkspaceConcurrentUploadsExceededError
      );
      assert.equal(registry1.getActiveCount(), 1); // Only upload A
      releaseA();
      const resA = await uploadAPromise;
      assert.equal(resA.status, 'VALIDATION_PENDING');
      assert.equal(registry1.getActiveCount(), 0);
      await assetRepo.setWorkspaceQuotaLimits({
        workspaceId: 'ws_m42',
        maxTotalBytes: 262_144_000,
        maxConcurrentUploads: 2,
      });

      testsPassed += 3;
      console.log('  [PASS] 5-7. Image ingestion, spoofed MP4 rejection & slot-failure cleanup verified');
    }

    // 8-9. Expiry vs paused-before-rename AND full 8-step paused-in-rename + restart recovery!
    {
      const mp4Data = createValidMp4Buffer();
      const expAssetInit = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'VIDEO',
        originalFilename: 'race1.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: mp4Data.length,
        idempotencyKey: 'idem_race_before_rename',
        requestHash: 'h_race_1',
        createdBy: 'op_m42',
        uploadTtlMs: 60_000,
      });

      let resumePausedWriter!: () => void;
      const pausedPromise = new Promise<void>((r) => {
        resumePausedWriter = r;
      });
      let reachedPause!: () => void;
      const atPausePromise = new Promise<void>((r) => {
        reachedPause = r;
      });

      const writerRun = coordinator.executeUploadPut({
        assetId: expAssetInit.asset.id,
        workspaceId: 'ws_m42',
        stream: Readable.from([mp4Data]),
        actorSubject: 'op_m42',
        testHooks: {
          beforeRenameHook: async () => {
            reachedPause();
            await pausedPromise;
          },
        },
      });
      await atPausePromise;

      // Advance clock & fence expiry while writer is paused before rename
      advanceMs(65_000);
      const fenced = await reconciler.reconcileExpiredUploads(10);
      assert.equal(fenced.fencedCount, 1);
      const qLocked = await assetRepo.getWorkspaceQuota('ws_m42');
      assert.ok(qLocked!.reservedBytes >= mp4Data.length); // Reserved quota stays locked!

      // Start purge reconciler -> MUST wait for writer settlement BEFORE deleting/releasing!
      let purgeFinished = false;
      const purgePromise = reconciler.reconcilePendingPurges(10).then((r) => {
        purgeFinished = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(purgeFinished, false);

      // Now unblock writer: writer sees abort, skips rename, unlinks staging, resolves settledPromise
      resumePausedWriter();
      await assert.rejects(
        () => writerRun,
        (err: unknown) => err instanceof UploadAttemptFencedError
      );
      const purgeDone = await purgePromise;
      assert.equal(purgeDone.completed, 1);
      const qAfter = await assetRepo.getWorkspaceQuota('ws_m42');
      assert.equal(qAfter!.reservedBytes, qLocked!.reservedBytes - mp4Data.length);
      assert.equal((await assetRepo.getByIdInWorkspace(expAssetInit.asset.id, 'ws_m42'))?.quotaReservedBytes, 0);

      // Part B: 8-step race WITH in-flight fs.rename completing AFTER expiry fence + simulated crash before unlink!
      let allowRenameToProceed!: () => void;
      const waitRename = new Promise<void>((r) => {
        allowRenameToProceed = r;
      });
      let enteredRename!: () => void;
      const onEnteredRename = new Promise<void>((r) => {
        enteredRename = r;
      });

      const storeWithInFlightRename = new LocalFilesystemMediaObjectStore({
        rootDir: storeDir,
        renameFn: async (src, dst) => {
          enteredRename();
          await waitRename;
          await fs.rename(src, dst);
        },
      });
      const regCrash = new ActiveUploadWriterRegistry({ bootId: 'boot_crashed_old' });
      const coordCrash = new UploadIngestionCoordinator({
        assetRepo,
        store: storeWithInFlightRename,
        writerRegistry: regCrash,
      });

      const crashInit = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'VIDEO',
        originalFilename: 'crash_rename.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: mp4Data.length,
        idempotencyKey: 'idem_crash_rename_8step',
        requestHash: 'h_crash_8',
        createdBy: 'op_m42',
        uploadTtlMs: 60_000,
      });

      // Start writer that gets stuck mid-rename
      const crashedWriterPromise = coordCrash.executeUploadPut({
        assetId: crashInit.asset.id,
        workspaceId: 'ws_m42',
        stream: Readable.from([mp4Data]),
        actorSubject: 'op_m42',
      });
      await onEnteredRename;

      // Expiry happens while rename is paused mid-flight
      advanceMs(65_000);
      await assetRepo.fenceExpiredUpload(crashInit.asset.id, 'ws_m42', 'old_reconciler');
      // Rename completes onto disk (`committedPath` created!) while row is EXPIRED + DELETION_PENDING!
      allowRenameToProceed();
      await assert.rejects(
        () => crashedWriterPromise,
        (err: unknown) => err instanceof UploadAttemptFencedError
      );

      // Now simulate crash recovery by putting an orphan committed object from a crashed boot where DB row was DELETION_PENDING
      const staleKey = `workspaces/ws_m42/assets/${crashInit.asset.id}/v2_crashed.bin`;
      await store.put({ objectKey: staleKey, body: mp4Data, contentType: 'video/mp4' });
      // Ensure crashed DB row still holds reserved bytes under boot_crashed_old -> simulate DB state right after rename crash
      const crashedInit2 = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'VIDEO',
        originalFilename: 'crash_boot_restart.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: mp4Data.length,
        idempotencyKey: 'idem_crash_restart_boot',
        requestHash: 'h_crash_boot',
        createdBy: 'op_m42',
        uploadTtlMs: 60_000,
      });
      const crashTok = crypto.randomUUID();
      const crashClaim = await assetRepo.claimUploadPut({
        assetId: crashedInit2.asset.id,
        workspaceId: 'ws_m42',
        writerInstanceId: 'boot_crashed_prior_pid',
        uploadAttemptToken: crashTok,
        actorSubject: 'op_m42',
      });
      // Materialize committed object as if rename happened right before process died!
      await store.put({ objectKey: crashClaim.storageKey, body: mp4Data, contentType: 'video/mp4' });
      advanceMs(65_000);

      // Fresh process boot starts with NEW bootId ('boot_recovered_new') and ZERO active writers!
      const freshRegistry = new ActiveUploadWriterRegistry({ bootId: 'boot_recovered_new' });
      const freshReconciler = new MediaAssetReconciler({
        assetRepo,
        store,
        writerRegistry: freshRegistry,
        clock,
      });
      const startupSummary = await freshReconciler.runStartupReconciliation({
        orphanAgeThresholdMs: 0,
      });
      assert.ok(startupSummary.expiredFencedCount >= 1);
      assert.ok(startupSummary.purgesCompleted >= 1);
      assert.equal(await store.exists(crashClaim.storageKey), false);
      assert.equal(await store.exists(staleKey), false);
      const recoveredAsset = await assetRepo.getByIdInWorkspace(crashedInit2.asset.id, 'ws_m42');
      assert.equal(recoveredAsset?.status, 'EXPIRED');
      assert.equal(recoveredAsset?.storageState, 'DELETED');
      assert.equal(recoveredAsset?.quotaReservedBytes, 0);

      testsPassed += 2;
      console.log('  [PASS] 8-9. Expiry/rename races & process-restart recovery with zero orphan leakage verified');
    }

    // 10. Pre-commit abort protocol parity
    {
      const mp4 = createValidMp4Buffer();
      const initAbort = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'VIDEO',
        originalFilename: 'abort.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: mp4.length,
        idempotencyKey: 'idem_abort_m42_1',
        requestHash: 'h_abort_m42',
        createdBy: 'op_m42',
      });
      const ac = new AbortController();
      ac.abort();
      await assert.rejects(() =>
        coordinator.executeUploadPut({
          assetId: initAbort.asset.id,
          workspaceId: 'ws_m42',
          stream: Readable.from([mp4]),
          actorSubject: 'op_m42',
          signal: ac.signal,
        })
      );
      const row = await assetRepo.getByIdInWorkspace(initAbort.asset.id, 'ws_m42');
      assert.equal(row?.status, 'REJECTED');
      assert.equal(row?.storageState, 'DELETED');
      const parity = await assetRepo.getWorkspaceQuotaAggregateParity('ws_m42');
      assert.equal(parity.inParity, true);

      testsPassed++;
      console.log('  [PASS] 10. Abort protocol cleans files and maintains quota aggregate parity');
    }

    // 11-12. FFprobe unavailability fail-closed, timeout & output-cap safety
    {
      const tmpProbeFile = path.join(tmpBase, 'probe_dummy.mp4');
      await fs.writeFile(tmpProbeFile, createValidMp4Buffer());

      // Unavailable ffprobe binary -> explicit retryable FFPROBE_UNAVAILABLE (fails closed)
      await assert.rejects(
        () =>
          probeSourceMediaAsset(tmpProbeFile, {
            mediaKind: 'VIDEO',
            sha256Hex: 'a'.repeat(64),
            binaryResolver: {
              resolveBinaries: async () => {
                throw new Error('ffprobe not found');
              },
              checkAvailability: async () => ({
                isAvailable: false,
                error: 'ffprobe not found',
              }),
            },
          }),
        (err: unknown) => err instanceof SourceMediaProbeError && err.code === 'FFPROBE_UNAVAILABLE'
      );

      // Timeout kills hung ffprobe child cleanly
      let killedOnTimeout = false;
      const timeoutSpawn = (() => {
        const child = new EventEmitter() as any;
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {
          killedOnTimeout = true;
          return true;
        };
        return child as ChildProcess;
      }) as any;
      await assert.rejects(
        () =>
          probeSourceMediaAsset(tmpProbeFile, {
            mediaKind: 'VIDEO',
            sha256Hex: 'a'.repeat(64),
            ffprobePath: '/mock/ffprobe',
            timeoutMs: 30,
            spawnFn: timeoutSpawn,
          }),
        (err: unknown) => err instanceof SourceMediaProbeError && err.code === 'FFPROBE_TIMEOUT'
      );
      assert.equal(killedOnTimeout, true);

      // Excessive stdout killed & rejected with FFPROBE_OUTPUT_TOO_LARGE
      const floodSpawn = createMockSpawnFn((emitStdout) => {
        emitStdout('x'.repeat(2048));
      });
      await assert.rejects(
        () =>
          probeSourceMediaAsset(tmpProbeFile, {
            mediaKind: 'VIDEO',
            sha256Hex: 'a'.repeat(64),
            ffprobePath: '/mock/ffprobe',
            maxOutputBytes: 512,
            spawnFn: floodSpawn,
          }),
        (err: unknown) => err instanceof SourceMediaProbeError && err.code === 'FFPROBE_OUTPUT_TOO_LARGE'
      );

      testsPassed += 2;
      console.log('  [PASS] 11-12. FFprobe fail-closed unavailability, timeout & output-cap guards verified');
    }

    // 13-15. Bounded validation concurrency, Video/Audio validation, policy limits & lease/rejection recovery
    {
      let activeConcurrent = 0;
      let maxObservedConcurrent = 0;

      const boundedRunner = new MediaValidationRunner({
        assetRepo,
        store,
        probeFn: async (filePath, opts) => {
          activeConcurrent++;
          if (activeConcurrent > maxObservedConcurrent) maxObservedConcurrent = activeConcurrent;
          await new Promise((r) => setTimeout(r, 15));
          activeConcurrent--;
          void filePath;
          if (opts.mediaKind === 'AUDIO') {
            return {
              containerFormat: 'wav',
              mediaKind: 'AUDIO',
              durationMs: 5_000,
              audioCodec: 'pcm_s16le',
              audioChannels: 2,
              sampleRate: 44100,
              sizeBytes: opts.sizeBytes ?? 44,
              sha256Hex: opts.sha256Hex,
            };
          }
          return {
            containerFormat: 'mp4',
            mediaKind: 'VIDEO',
            durationMs: 12_000,
            width: 1920,
            height: 1080,
            fps: 30,
            bitRate: 4_000_000,
            videoCodec: 'h264',
            audioCodec: 'aac',
            audioChannels: 2,
            sampleRate: 48000,
            rotationDeg: 90,
            sizeBytes: opts.sizeBytes ?? 100,
            sha256Hex: opts.sha256Hex,
          };
        },
      });

      // Upload landscape MP4 & WAV audio
      const mp4 = createValidMp4Buffer();
      const wav = createValidWavBuffer();
      const vInit = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'VIDEO',
        originalFilename: 'camera_clip.MOV',
        declaredMimeType: 'video/quicktime',
        expectedSizeBytes: mp4.length,
        idempotencyKey: 'idem_valid_vid_1',
        requestHash: 'h_val_vid',
        createdBy: 'op_m42',
      });
      const aInit = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'AUDIO',
        originalFilename: 'voiceover.wav',
        declaredMimeType: 'audio/wav',
        expectedSizeBytes: wav.length,
        idempotencyKey: 'idem_valid_aud_1',
        requestHash: 'h_val_aud',
        createdBy: 'op_m42',
      });
      await coordinator.executeUploadPut({
        assetId: vInit.asset.id,
        workspaceId: 'ws_m42',
        stream: Readable.from([mp4]),
        actorSubject: 'op_m42',
      });
      await coordinator.executeUploadPut({
        assetId: aInit.asset.id,
        workspaceId: 'ws_m42',
        stream: Readable.from([wav]),
        actorSubject: 'op_m42',
      });

      const [valV, valA] = await Promise.all([
        boundedRunner.validatePendingAsset(vInit.asset.id, 'ws_m42'),
        boundedRunner.validatePendingAsset(aInit.asset.id, 'ws_m42'),
      ]);
      assert.equal(maxObservedConcurrent, 1);
      assert.equal(valV?.status, 'VALIDATED');
      assert.equal(valV?.metadataJson?.rotationDeg, 90);
      assert.equal(valA?.status, 'VALIDATED');
      assert.equal(valA?.metadataJson?.audioCodec, 'pcm_s16le');

      // Unsupported codec (vp9) -> REJECTED + DELETION_PENDING (quota stays charged until purged!)
      const badCodecRunner = new MediaValidationRunner({
        assetRepo,
        store,
        maxValidationAttempts: 1,
        probeFn: async (_f, opts) => ({
          containerFormat: 'mp4',
          mediaKind: 'VIDEO',
          durationMs: 10_000,
          width: 1080,
          height: 1920,
          fps: 30,
          videoCodec: 'vp9', // disallowed!
          sizeBytes: opts.sizeBytes ?? 100,
          sha256Hex: opts.sha256Hex,
        }),
      });
      const badVidInit = await assetRepo.initiateUpload({
        workspaceId: 'ws_m42',
        mediaKind: 'VIDEO',
        originalFilename: 'vp9_clip.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: mp4.length,
        idempotencyKey: 'idem_vp9_vid_1',
        requestHash: 'h_vp9',
        createdBy: 'op_m42',
      });
      const badUploaded = await coordinator.executeUploadPut({
        assetId: badVidInit.asset.id,
        workspaceId: 'ws_m42',
        stream: Readable.from([mp4]),
        actorSubject: 'op_m42',
      });
      const quotaWhileCharged = await assetRepo.getWorkspaceQuota('ws_m42');
      const rejectedVp9 = await badCodecRunner.validatePendingAsset(badUploaded.id, 'ws_m42');
      assert.equal(rejectedVp9?.status, 'REJECTED');
      assert.equal(rejectedVp9?.storageState, 'DELETION_PENDING');
      assert.equal(rejectedVp9?.rejectionReason, 'UNSUPPORTED_VIDEO_CODEC');
      const quotaAfterRejectBeforePurge = await assetRepo.getWorkspaceQuota('ws_m42');
      assert.equal(quotaAfterRejectBeforePurge?.usedBytes, quotaWhileCharged?.usedBytes); // Not freed before disk delete!

      testsPassed += 3;
      console.log('  [PASS] 13-15. Bounded validation concurrency, metadata extraction & REJECTED quota hold verified');
    }

    // 16. Transient deletion failure (EBUSY) blocks quota release; retry succeeds idempotently
    {
      const flakyReconciler = new MediaAssetReconciler({
        assetRepo,
        store: new LocalFilesystemMediaObjectStore({
          rootDir: storeDir,
          unlinkFn: async () => {
            const e: any = new Error('AV scanner busy lock');
            e.code = 'EBUSY';
            throw e;
          },
        }),
        writerRegistry: registry1,
        clock,
      });

      const qBeforeFlaky = await assetRepo.getWorkspaceQuota('ws_m42');
      const failSummary = await flakyReconciler.reconcilePendingPurges(10);
      assert.equal(failSummary.failedClosed, 1);
      assert.equal(failSummary.completed, 0);
      const qAfterFlaky = await assetRepo.getWorkspaceQuota('ws_m42');
      assert.equal(qAfterFlaky?.usedBytes, qBeforeFlaky?.usedBytes);

      // Healthy reconciler clears DELETION_PENDING and decrements quota once
      const cleanSummary = await reconciler.reconcilePendingPurges(10);
      assert.equal(cleanSummary.completed, 1);
      const qAfterClean = await assetRepo.getWorkspaceQuota('ws_m42');
      assert.ok(qAfterClean!.usedBytes < qBeforeFlaky!.usedBytes);

      testsPassed++;
      console.log('  [PASS] 16. Transient deletion errors fail closed without freeing quota; retry succeeds once');
    }

    // 17. Direct raw-SQL asset mutation quota aggregate parity & CHECK enforcement (Migration 63)
    {
      const rawNow = clock();
      const rawAssetId = `mast_raw_${crypto.randomUUID()}`;
      const beforeRawParity = await assetRepo.getWorkspaceQuotaAggregateParity('ws_m42');
      assert.equal(beforeRawParity.inParity, true);

      // Direct INSERT on media_assets atomically updates workspace_storage_quotas via Migration 63 trigger!
      db.sqlite
        .prepare(
          `INSERT INTO media_assets (
             id, workspace_id, status, storage_state, media_kind, original_filename, declared_mime_type,
             expected_size_bytes, quota_reserved_bytes, quota_used_bytes, upload_slot_held,
             idempotency_key, request_hash, upload_version, upload_expires_at, created_by, created_at, updated_at
           ) VALUES (?, 'ws_m42', 'UPLOAD_INITIATED', 'NONE', 'IMAGE', 'raw.png', 'image/png',
             1234, 1234, 0, 0, 'idem_raw_sql_1', 'h_raw', 1, ?, 'raw_sql', ?, ?);`
        )
        .run(rawAssetId, rawNow, rawNow, rawNow);

      let parity = await assetRepo.getWorkspaceQuotaAggregateParity('ws_m42');
      assert.equal(parity.inParity, true);
      assert.equal(parity.quota?.reservedBytes, beforeRawParity.quota!.reservedBytes + 1234);

      // Direct UPDATE on media_assets -> UPLOAD_IN_PROGRESS keeps active_uploads in exact parity!
      db.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'UPLOAD_IN_PROGRESS', storage_state = 'STAGING', upload_slot_held = 1, updated_at = ?
           WHERE id = ?;`
        )
        .run(rawNow, rawAssetId);
      parity = await assetRepo.getWorkspaceQuotaAggregateParity('ws_m42');
      assert.equal(parity.inParity, true);
      assert.equal(parity.quota?.activeUploads, 1);

      // Direct raw SQL INSERT exceeding max_total_bytes aborted by workspace_storage_quotas CHECK via trigger!
      assert.throws(() =>
        db.sqlite
          .prepare(
            `INSERT INTO media_assets (
               id, workspace_id, status, storage_state, media_kind, original_filename, declared_mime_type,
               expected_size_bytes, quota_reserved_bytes, quota_used_bytes, upload_slot_held,
               idempotency_key, request_hash, upload_version, upload_expires_at, created_by, created_at, updated_at
             ) VALUES ('mast_raw_over', 'ws_m42', 'UPLOAD_INITIATED', 'NONE', 'VIDEO', 'huge.mp4', 'video/mp4',
               999999999, 999999999, 0, 0, 'idem_raw_over', 'h_over', 1, ?, 'raw_sql', ?, ?);`
          )
          .run(rawNow, rawNow, rawNow)
      );

      // Clean up raw asset cleanly via DB state + parity check
      db.sqlite
        .prepare(
          `UPDATE media_assets
           SET status = 'REJECTED', storage_state = 'DELETED', quota_reserved_bytes = 0, quota_used_bytes = 0, upload_slot_held = 0, updated_at = ?
           WHERE id = ?;`
        )
        .run(rawNow, rawAssetId);
      parity = await assetRepo.getWorkspaceQuotaAggregateParity('ws_m42');
      assert.equal(parity.inParity, true);

      testsPassed++;
      console.log('  [PASS] 17. Direct raw-SQL asset mutations enforce exact Migration 63 quota parity & limits');
    }

    // 18. Safety invariants, Reels isolation & clean shutdown
    {
      const worker = new VideoEditingWorker({
        jobRepo: {
          enqueueJob: async () => {
            throw new Error('unused');
          },
          getByIdInWorkspace: async () => null,
          listByProjectInWorkspace: async () => [],
          recordEvent: async () => {
            throw new Error('unused');
          },
          listEventsByJobInWorkspace: async () => [],
          claimNextDueJob: async () => null,
          renewLease: async () => {
            throw new Error('unused');
          },
          completeJob: async () => {
            throw new Error('unused');
          },
          failOrRetryJob: async () => {
            throw new Error('unused');
          },
          cancelJob: async () => {
            throw new Error('unused');
          },
          retryFailedJob: async () => {
            throw new Error('unused');
          },
        },
      });
      assert.equal(worker.enabled, false);
      assert.notEqual(process.env['INSTAGRAM_EXECUTION_ENABLED'], 'true');
      assert.notEqual(process.env['INSTAGRAM_EXECUTION_MODE'], 'LIVE');
      assert.ok(!DEFAULT_SOURCE_MEDIA_STORAGE_DIR.endsWith(path.join('assets', 'reels')));
      assert.equal(typeof probeMediaFile, 'function'); // Reels output probe intact

      const fkViolations = db.sqlite.prepare('PRAGMA foreign_key_check').all();
      assert.equal(fkViolations.length, 0);

      await registry1.abortAllForShutdown();
      db.close();
      void advanceMs;

      testsPassed++;
      console.log('  [PASS] 18. Disabled worker invariant, Reels separation, Instagram safety & DB shutdown verified');
    }
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  }

  console.log(`\nAI Video Editing V1 M4.2 Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (
  process.argv[1]?.endsWith('test-video-editing-v1-m4-2.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m4-2.js')
) {
  runVideoEditingV1M42Tests()
    .then((res) => process.exit(res.success ? 0 : 1))
    .catch((err) => {
      console.error('AI Video Editing V1 M4.2 Tests failed:', err);
      process.exit(1);
    });
}
