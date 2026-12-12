import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteWorkspaceMembershipRepository,
  SqliteVideoProjectRepository,
  SqliteVideoEditingJobRepository,
  SqliteMediaAssetRepository,
} from '@infloura/database';
import {
  LocalFilesystemMediaObjectStore,
  ActiveUploadWriterRegistry,
  UploadIngestionCoordinator,
  MediaAssetReconciler,
  MediaValidationRunner,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import {
  ApiKeyAuthenticator,
  SqliteWorkspaceAuthorizationService,
} from './security/index.js';

function buildMinimalPng(width = 16, height = 16): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(13, 0);
  const type = Buffer.from('IHDR', 'ascii');
  const crc = Buffer.alloc(4);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, len, type, ihdr, crc, iend]);
}

function makeBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

function buildMinimalMp4(): Buffer {
  const ftyp = makeBox('ftyp', Buffer.from('isom\x00\x00\x02\x00isom', 'binary'));
  const moov = makeBox('moov', Buffer.from('moovpayload'));
  const mdat = makeBox('mdat', Buffer.from('mdatmediabytes0123456789'));
  return Buffer.concat([ftyp, moov, mdat]);
}

function assertNoInternalFields(dto: Record<string, unknown>): void {
  const forbidden = [
    'stagingKey',
    'storageKey',
    'writerInstanceId',
    'uploadAttemptToken',
    'uploadVersion',
    'activeWriterVersion',
    'quotaReservedBytes',
    'quotaUsedBytes',
    'uploadSlotHeld',
    'idempotencyKey',
    'requestHash',
    'validationEpoch',
    'validationLeaseExpiresAt',
  ];
  for (const key of forbidden) {
    assert.equal(key in dto, false, `Public DTO must not expose internal field "${key}"`);
  }
}

export async function runVideoEditingV1M43Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 20;

  console.log('\nRunning AI Video Editing V1 Milestone 4.3 Media Asset API Integration Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m43-'));
  let nowMs = Date.parse('2026-11-26T12:00:00.000Z');
  const clock = () => new Date(nowMs).toISOString();

  const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(dbInstance);

  const membershipRepo = new SqliteWorkspaceMembershipRepository(dbInstance, { clock });
  await membershipRepo.upsertMembership({
    workspaceId: 'ws_other',
    principalSubject: 'human_operator',
    role: 'OPERATOR',
    isActive: true,
  });

  const projectRepo = new SqliteVideoProjectRepository(dbInstance, { clock });
  const jobRepo = new SqliteVideoEditingJobRepository(dbInstance, { clock });
  const assetRepo = new SqliteMediaAssetRepository(dbInstance, { clock });
  const authService = new SqliteWorkspaceAuthorizationService(membershipRepo, { nodeEnv: 'production' });

  const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
  const writerRegistry = new ActiveUploadWriterRegistry();
  const coordinator = new UploadIngestionCoordinator({ assetRepo, store, writerRegistry });
  const reconciler = new MediaAssetReconciler({ assetRepo, store, writerRegistry, clock });

  let mockVideoCodec = 'h264';
  const validationRunner = new MediaValidationRunner({
    assetRepo,
    store,
    probeFn: async (filePath, opts) => {
      const stat = await fs.stat(filePath);
      const buf = await fs.readFile(filePath);
      const sha256Hex = crypto.createHash('sha256').update(buf).digest('hex');
      return {
        containerFormat: 'mp4',
        mediaKind: opts.mediaKind,
        durationMs: 5000,
        width: 1080,
        height: 1920,
        fps: 30,
        bitRate: 1_500_000,
        videoCodec: mockVideoCodec,
        audioCodec: 'aac',
        audioChannels: 2,
        sampleRate: 44100,
        sizeBytes: stat.size,
        sha256Hex,
      };
    },
  });

  const adminKey = 'm43_admin_key_12345678';
  const operatorKey = 'm43_operator_key_12345678';
  const readOnlyKey = 'm43_readonly_key_12345678';

  // Seed an expired asset and an orphan .tmp file BEFORE buildServer/ready() to test Test 20 (startup reconciliation)
  const expiredInit = await assetRepo.initiateUpload({
    workspaceId: 'default',
    mediaKind: 'IMAGE',
    originalFilename: 'expired-boot.png',
    declaredMimeType: 'image/png',
    expectedSizeBytes: 100,
    idempotencyKey: 'idem_expired_boot_001',
    requestHash: 'hash_expired_boot_001',
    createdBy: 'human_operator',
    uploadTtlMs: 1000,
  });
  const orphanKey = '.tmp/default/unknown_orphan_asset/orphan.part';
  const orphanAbsPath = path.join(tmpRoot, orphanKey);
  await fs.mkdir(path.dirname(orphanAbsPath), { recursive: true });
  await fs.writeFile(orphanAbsPath, Buffer.from('orphan'));
  const pastTime = new Date(nowMs - 10_000);
  await fs.utimes(orphanAbsPath, pastTime, pastTime);
  nowMs += 5000; // advance past expiredInit TTL

  const app = await buildServer({
    config: loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    dbInstance,
    autoInitSchema: false,
    managedMediaDir: tmpRoot,
    corsOrigins: ['https://app.infloura.test'],
    authenticator: new ApiKeyAuthenticator({ adminKey, operatorKey, readOnlyKey }),
    workspaceAuthService: authService,
    videoProjectOptions: {
      videoProjectRepo: projectRepo,
    },
    mediaAssetOptions: {
      assetRepo,
      projectRepo,
      store,
      writerRegistry,
      coordinator,
      reconciler,
      validationRunner,
    },
  });

  await app.ready();

  try {
    const pngBytes = buildMinimalPng(16, 16);
    const pngSha = crypto.createHash('sha256').update(pngBytes).digest('hex');

    // 1. Auth & Role enforcement on POST /v1/media-assets/uploads
    {
      const unauth = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: { 'idempotency-key': 'idem_m43_auth_01' },
        payload: {
          originalFilename: 'a.png',
          declaredMimeType: 'image/png',
          mediaKind: 'IMAGE',
          expectedSizeBytes: pngBytes.length,
        },
      });
      assert.equal(unauth.statusCode, 401);

      const viewer = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m43_auth_02',
        },
        payload: {
          originalFilename: 'a.png',
          declaredMimeType: 'image/png',
          mediaKind: 'IMAGE',
          expectedSizeBytes: pngBytes.length,
        },
      });
      assert.equal(viewer.statusCode, 403);

      const nonMember = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'ws_forbidden',
          'idempotency-key': 'idem_m43_auth_03',
        },
        payload: {
          originalFilename: 'a.png',
          declaredMimeType: 'image/png',
          mediaKind: 'IMAGE',
          expectedSizeBytes: pngBytes.length,
        },
      });
      assert.equal(nonMember.statusCode, 403);
      testsPassed++;
    }

    // 2. OPERATOR initiates IMAGE upload -> 201 + PublicMediaAssetDto (no internal fields)
    let pngAssetId = '';
    {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m43_png_001',
        },
        payload: {
          originalFilename: 'hero.png',
          declaredMimeType: 'image/png',
          mediaKind: 'IMAGE',
          expectedSizeBytes: pngBytes.length,
        },
      });
      assert.equal(res.statusCode, 201);
      const body = res.json();
      assert.equal(body.success, true);
      assert.equal(body.data.idempotentReplay, false);
      assert.equal(body.data.asset.status, 'UPLOAD_INITIATED');
      assert.equal(body.data.asset.storageState, 'NONE');
      assertNoInternalFields(body.data.asset);
      pngAssetId = body.data.asset.id;
      testsPassed++;
    }

    // 3. Idempotency-Key validation, replay (200), and conflict (409)
    {
      const missingKey = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
        },
        payload: {
          originalFilename: 'hero.png',
          declaredMimeType: 'image/png',
          mediaKind: 'IMAGE',
          expectedSizeBytes: pngBytes.length,
        },
      });
      assert.equal(missingKey.statusCode, 400);
      assert.equal(missingKey.json().error.code, 'INVALID_IDEMPOTENCY_KEY');

      const replay = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m43_png_001',
        },
        payload: {
          originalFilename: 'hero.png',
          declaredMimeType: 'image/png',
          mediaKind: 'IMAGE',
          expectedSizeBytes: pngBytes.length,
        },
      });
      assert.equal(replay.statusCode, 200);
      assert.equal(replay.json().data.idempotentReplay, true);
      assert.equal(replay.json().data.asset.id, pngAssetId);

      const conflict = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m43_png_001',
        },
        payload: {
          originalFilename: 'different.png',
          declaredMimeType: 'image/png',
          mediaKind: 'IMAGE',
          expectedSizeBytes: pngBytes.length,
        },
      });
      assert.equal(conflict.statusCode, 409);
      assert.equal(conflict.json().error.code, 'IDEMPOTENCY_KEY_CONFLICT');
      testsPassed++;
    }

    // 4. PUT rejects non-application/octet-stream (415)
    {
      const res = await app.inject({
        method: 'PUT',
        url: `/v1/media-assets/uploads/${pngAssetId}/content`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'content-type': 'application/json',
        },
        payload: JSON.stringify({ bad: true }),
      });
      assert.equal(res.statusCode, 415);
      testsPassed++;
    }

    // 5. PUT streams valid PNG -> VALIDATED + COMMITTED, quota moved from reserved to used
    {
      const res = await app.inject({
        method: 'PUT',
        url: `/v1/media-assets/uploads/${pngAssetId}/content`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'content-type': 'application/octet-stream',
        },
        payload: pngBytes,
      });
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.data.status, 'VALIDATED');
      assert.equal(body.data.storageState, 'COMMITTED');
      assert.equal(body.data.detectedMimeType, 'image/png');
      assert.equal(body.data.sha256Hex, pngSha);
      assert.equal(body.data.metadataJson.width, 16);
      assert.equal(body.data.metadataJson.height, 16);
      assertNoInternalFields(body.data);

      const quota = await assetRepo.getWorkspaceQuota('default');
      assert.equal(quota?.reservedBytes, 0);
      assert.equal(quota?.usedBytes, pngBytes.length);
      testsPassed++;
    }

    // 6. GET /v1/media-assets/:assetId as VIEWER succeeds; cross-workspace & missing return 404
    {
      const res = await app.inject({
        method: 'GET',
        url: `/v1/media-assets/${pngAssetId}`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
        },
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().data.id, pngAssetId);
      assertNoInternalFields(res.json().data);

      const crossWs = await app.inject({
        method: 'GET',
        url: `/v1/media-assets/${pngAssetId}`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'ws_other',
        },
      });
      assert.equal(crossWs.statusCode, 404);

      const missing = await app.inject({
        method: 'GET',
        url: '/v1/media-assets/ast_does_not_exist',
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
        },
      });
      assert.equal(missing.statusCode, 404);
      testsPassed++;
    }

    // 7. PUT with spoofed bytes (text disguised as PNG) rejected (422) and reservation released
    {
      const spoofed = Buffer.from('NOT_A_REAL_PNG_FILE_CONTENT_1234567890');
      const init = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m43_spoof_001',
        },
        payload: {
          originalFilename: 'spoof.png',
          declaredMimeType: 'image/png',
          mediaKind: 'IMAGE',
          expectedSizeBytes: spoofed.length,
        },
      });
      const spoofId = init.json().data.asset.id;
      const put = await app.inject({
        method: 'PUT',
        url: `/v1/media-assets/uploads/${spoofId}/content`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'content-type': 'application/octet-stream',
        },
        payload: spoofed,
      });
      assert.equal(put.statusCode, 422);
      assert.equal(put.json().error.code, 'INVALID_MEDIA_SIGNATURE');

      const quota = await assetRepo.getWorkspaceQuota('default');
      assert.equal(quota?.reservedBytes, 0);
      testsPassed++;
    }

    // 8. PUT with size mismatch rejected (422) and reservation released
    {
      const init = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m43_size_001',
        },
        payload: {
          originalFilename: 'mismatch.png',
          declaredMimeType: 'image/png',
          mediaKind: 'IMAGE',
          expectedSizeBytes: pngBytes.length + 20,
        },
      });
      const mismatchId = init.json().data.asset.id;
      const put = await app.inject({
        method: 'PUT',
        url: `/v1/media-assets/uploads/${mismatchId}/content`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'content-type': 'application/octet-stream',
        },
        payload: pngBytes,
      });
      assert.equal(put.statusCode, 422);
      assert.equal(put.json().error.code, 'UPLOAD_SIZE_MISMATCH');

      const quota = await assetRepo.getWorkspaceQuota('default');
      assert.equal(quota?.reservedBytes, 0);
      testsPassed++;
    }

    // Create a project in default workspace and initiate an unuploaded asset
    const proj = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'M4.3 Project',
      createdBy: 'human_operator',
    });

    const unuploadedInit = await app.inject({
      method: 'POST',
      url: '/v1/media-assets/uploads',
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
        'idempotency-key': 'idem_m43_unupl_001',
      },
      payload: {
        originalFilename: 'pending.png',
        declaredMimeType: 'image/png',
        mediaKind: 'IMAGE',
        expectedSizeBytes: pngBytes.length,
      },
    });
    const unuploadedId = unuploadedInit.json().data.asset.id;

    // 9. POST /v1/video-projects/:projectId/assets role check + VALIDATED linking + unvalidated rejection
    {
      const viewerLink = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${proj.id}/assets`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
        },
        payload: { assetId: pngAssetId, role: 'OVERLAY_IMAGE', sortOrder: 1 },
      });
      assert.equal(viewerLink.statusCode, 403);

      const unvalLink = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${proj.id}/assets`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
        },
        payload: { assetId: unuploadedId, role: 'OVERLAY_IMAGE', sortOrder: 1 },
      });
      assert.equal(unvalLink.statusCode, 409);

      const okLink = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${proj.id}/assets`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
        },
        payload: { assetId: pngAssetId, role: 'OVERLAY_IMAGE', sortOrder: 2 },
      });
      assert.equal(okLink.statusCode, 201);
      assert.equal(okLink.json().data.role, 'OVERLAY_IMAGE');
      assert.equal(okLink.json().data.sortOrder, 2);
      testsPassed++;
    }

    // 10. Cross-workspace project linking rejected
    {
      const otherProj = await projectRepo.createProject({
        workspaceId: 'ws_other',
        title: 'Other WS Project',
        createdBy: 'human_operator',
      });
      const crossLink = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${otherProj.id}/assets`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'ws_other',
        },
        payload: { assetId: pngAssetId, role: 'SOURCE', sortOrder: 0 },
      });
      assert.equal(crossLink.statusCode, 404);
      testsPassed++;
    }

    // 11. GET /v1/video-projects/:projectId/assets returns linked assets with PublicMediaAssetDto; cross-ws 404
    {
      const listRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${proj.id}/assets`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
        },
      });
      assert.equal(listRes.statusCode, 200);
      const items = listRes.json().data;
      assert.equal(items.length, 1);
      assert.equal(items[0].assetId, pngAssetId);
      assertNoInternalFields(items[0].asset);

      const crossList = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${proj.id}/assets`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'ws_other',
        },
      });
      assert.equal(crossList.statusCode, 404);
      testsPassed++;
    }

    // 12. DELETE on asset linked to project with active editing job is blocked (409 MEDIA_ASSET_DELETION_BLOCKED)
    let activeJobId = '';
    {
      await projectRepo.transitionToReady(proj.id, 'default', proj.version);
      const enq = await jobRepo.enqueueJob({
        videoProjectId: proj.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m43_job_block_01',
        requestHash: 'hash_m43_job_block_01',
      });
      activeJobId = enq.job.id;

      const delBlocked = await app.inject({
        method: 'DELETE',
        url: `/v1/media-assets/${pngAssetId}`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
        },
      });
      assert.equal(delBlocked.statusCode, 409);
      assert.equal(delBlocked.json().error.code, 'MEDIA_ASSET_DELETION_BLOCKED');
      testsPassed++;
    }

    // 13. Cancel active job + unlink, then DELETE purges physical file, releases usedBytes, and repeated DELETE is idempotent
    {
      await jobRepo.cancelJob(activeJobId, 'default', 'human_operator');
      const unlinked = await assetRepo.unlinkAssetFromProject({
        videoProjectId: proj.id,
        assetId: pngAssetId,
        workspaceId: 'default',
      });
      assert.equal(unlinked, true);

      const dbBefore = await assetRepo.getByIdInWorkspace(pngAssetId, 'default');
      const storageKeyBefore = dbBefore?.storageKey;
      assert.ok(storageKeyBefore);
      assert.equal(await store.exists(storageKeyBefore), true);

      const del1 = await app.inject({
        method: 'DELETE',
        url: `/v1/media-assets/${pngAssetId}`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
        },
      });
      assert.equal(del1.statusCode, 200);
      assert.equal(del1.json().data.asset.status, 'DELETED');
      assert.equal(del1.json().data.asset.storageState, 'DELETED');
      assert.equal(del1.json().data.alreadyDeleted, false);
      assert.equal(await store.exists(storageKeyBefore), false);

      const quotaAfter = await assetRepo.getWorkspaceQuota('default');
      assert.equal(quotaAfter?.usedBytes, 0);

      const del2 = await app.inject({
        method: 'DELETE',
        url: `/v1/media-assets/${pngAssetId}`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
        },
      });
      assert.equal(del2.statusCode, 200);
      assert.equal(del2.json().data.alreadyDeleted, true);
      assert.equal((await assetRepo.getWorkspaceQuota('default'))?.usedBytes, 0);
      testsPassed++;
    }

    // 14. DELETE on active UPLOAD_INITIATED returns 409; after expiry reconciliation, DELETE transitions EXPIRED->DELETED
    {
      const delActive = await app.inject({
        method: 'DELETE',
        url: `/v1/media-assets/${unuploadedId}`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
        },
      });
      assert.equal(delActive.statusCode, 409);
      assert.equal(delActive.json().error.code, 'MEDIA_ASSET_STATE_CONFLICT');

      nowMs += 30 * 60 * 1000; // advance past default upload TTL
      await reconciler.runStartupReconciliation();

      const delExpired = await app.inject({
        method: 'DELETE',
        url: `/v1/media-assets/${unuploadedId}`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
        },
      });
      assert.equal(delExpired.statusCode, 200);
      assert.equal(delExpired.json().data.asset.status, 'DELETED');
      assert.equal((await assetRepo.getWorkspaceQuota('default'))?.reservedBytes, 0);
      testsPassed++;
    }

    // 15. VIDEO upload initiation + PUT streaming -> VALIDATED via MediaValidationRunner
    {
      mockVideoCodec = 'h264';
      const mp4Bytes = buildMinimalMp4();
      const initVid = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m43_vid_001',
        },
        payload: {
          originalFilename: 'clip.mp4',
          declaredMimeType: 'video/mp4',
          mediaKind: 'VIDEO',
          expectedSizeBytes: mp4Bytes.length,
        },
      });
      assert.equal(initVid.statusCode, 201);
      const vidId = initVid.json().data.asset.id;

      const putVid = await app.inject({
        method: 'PUT',
        url: `/v1/media-assets/uploads/${vidId}/content`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'content-type': 'application/octet-stream',
        },
        payload: mp4Bytes,
      });
      assert.equal(putVid.statusCode, 200);
      assert.equal(putVid.json().data.status, 'VALIDATED');
      assert.equal(putVid.json().data.metadataJson.videoCodec, 'h264');

      // Clean up for quota check in subsequent tests
      await app.inject({
        method: 'DELETE',
        url: `/v1/media-assets/${vidId}`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      });
      testsPassed++;
    }

    // 16. VIDEO upload failing codec policy -> REJECTED + purged + usedBytes 0
    {
      mockVideoCodec = 'vp9';
      const mp4Bytes = buildMinimalMp4();
      const initBad = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m43_vid_bad_001',
        },
        payload: {
          originalFilename: 'bad-codec.mp4',
          declaredMimeType: 'video/mp4',
          mediaKind: 'VIDEO',
          expectedSizeBytes: mp4Bytes.length,
        },
      });
      const badId = initBad.json().data.asset.id;

      const putBad = await app.inject({
        method: 'PUT',
        url: `/v1/media-assets/uploads/${badId}/content`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'content-type': 'application/octet-stream',
        },
        payload: mp4Bytes,
      });
      assert.equal(putBad.statusCode, 200);
      assert.equal(putBad.json().data.status, 'REJECTED');
      assert.equal(putBad.json().data.storageState, 'DELETED');
      assert.equal((await assetRepo.getWorkspaceQuota('default'))?.usedBytes, 0);
      testsPassed++;
    }

    // 17. Storage quota exceeded (422)
    {
      const tooBig = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m43_quota_001',
        },
        payload: {
          originalFilename: 'huge.mp4',
          declaredMimeType: 'video/mp4',
          mediaKind: 'VIDEO',
          expectedSizeBytes: 500_000_000,
        },
      });
      assert.equal(tooBig.statusCode, 422);
      assert.equal(tooBig.json().error.code, 'WORKSPACE_STORAGE_QUOTA_EXCEEDED');
      testsPassed++;
    }

    // 18. CORS preflight headers (Idempotency-Key, x-workspace-id, PUT, DELETE) & untrusted origin
    {
      const allowed = await app.inject({
        method: 'OPTIONS',
        url: '/v1/media-assets/uploads',
        headers: {
          origin: 'https://app.infloura.test',
          'access-control-request-method': 'PUT',
          'access-control-request-headers': 'Idempotency-Key, x-workspace-id',
        },
      });
      assert.equal(allowed.statusCode, 204);
      assert.equal(allowed.headers['access-control-allow-origin'], 'https://app.infloura.test');
      const allowHeaders = String(allowed.headers['access-control-allow-headers'] || '').toLowerCase();
      assert.ok(allowHeaders.includes('idempotency-key'));
      assert.ok(allowHeaders.includes('x-workspace-id'));
      const allowMethods = String(allowed.headers['access-control-allow-methods'] || '');
      assert.ok(allowMethods.includes('PUT'));
      assert.ok(allowMethods.includes('DELETE'));

      const denied = await app.inject({
        method: 'OPTIONS',
        url: '/v1/media-assets/uploads',
        headers: {
          origin: 'https://evil.example.com',
          'access-control-request-method': 'POST',
        },
      });
      assert.equal(denied.headers['access-control-allow-origin'], undefined);
      testsPassed++;
    }

    // 19. Scoped raw parser does NOT leak to other routes (POST /v1/video-projects rejects octet-stream)
    {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/video-projects',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'content-type': 'application/octet-stream',
        },
        payload: Buffer.from('binary'),
      });
      assert.equal(res.statusCode, 415);
      testsPassed++;
    }

    // 20. Startup reconciliation (onReady) fenced expired upload & purged orphan .tmp file
    {
      const reconciledExpired = await assetRepo.getByIdInWorkspace(expiredInit.asset.id, 'default');
      assert.equal(reconciledExpired?.status, 'EXPIRED');
      assert.equal(reconciledExpired?.storageState, 'DELETED');
      assert.equal(await store.exists(orphanKey), false);
      testsPassed++;
    }

    console.log(`\nM4.3 Media Asset API Integration Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m4-3.ts')) {
  runVideoEditingV1M43Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
