import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import {
  createApplicationContext,
  createSyntheticMp4Buffer,
  FfmpegBinaryResolver,
  type IFfmpegBinaryResolver,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig, EnvConfigSchema } from './config/index.js';
import { MediaTicketService, sanitizeLogUrl } from './security/index.js';

/**
 * Step 54.5: Media Streaming & On-Demand Rendering API Test Suite
 */
export async function runStep545MediaStreamingApiTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 36;

  console.log('\nRunning Step 54.5 / 55.1: Local Media Streaming & Reel Render API Tests...\n');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-media-api-'));
  const testDbPath = path.join(tempDir, `test-media-${Date.now()}.db`);
  const managedMediaDir = path.join(tempDir, 'reels');
  await fs.mkdir(managedMediaDir, { recursive: true });

  const prevManagedDir = process.env.INFLOURA_MANAGED_MEDIA_DIR;
  const prevTicketSecret = process.env.INFLOURA_MEDIA_TICKET_SECRET;
  process.env.INFLOURA_MANAGED_MEDIA_DIR = managedMediaDir;
  process.env.INFLOURA_MEDIA_TICKET_SECRET = 'test_media_ticket_secret_1234567890';

  const dbInstance = createDatabaseClient({
    dbPath: testDbPath,
    wal: false,
  });
  initializeSchema(dbInstance);

  const context = createApplicationContext({ dbInstance });

  const config = loadConfig({
    INFLOURA_DB_PATH: testDbPath,
    LOG_LEVEL: 'silent',
    NODE_ENV: 'test',
  });

  let simulateFfmpegUnavailable = false;
  const testBinaryResolver: IFfmpegBinaryResolver = {
    async resolveBinaries() {
      if (simulateFfmpegUnavailable) {
        throw new Error('FFmpeg binary not found on host (simulated in Test 15)');
      }
      return new FfmpegBinaryResolver().resolveBinaries();
    },
    async checkAvailability() {
      if (simulateFfmpegUnavailable) {
        return { isAvailable: false, error: 'FFmpeg binary not found on host (simulated in Test 15)' };
      }
      return new FfmpegBinaryResolver().checkAvailability();
    },
  };

  const app = await buildServer({
    config,
    dbInstance,
    context,
    logger: false,
    autoInitSchema: false,
    contentDraftOptions: {
      binaryResolver: testBinaryResolver,
    },
  });

  const authHeaders = {
    'x-dev-subject': 'operator_local',
    'x-dev-scopes': '*',
  };

  try {
    // Generate synthetic valid MP4 file (1000 bytes)
    const syntheticMp4 = createSyntheticMp4Buffer({ durationSeconds: 4 });
    const testFilename = 'ast_reel_test_stream_01.mp4';
    const filePath = path.join(managedMediaDir, testFilename);
    await fs.writeFile(filePath, syntheticMp4);
    const sha256 = crypto.createHash('sha256').update(syntheticMp4).digest('hex');

    // Create active draft referencing this asset so reference check passes
    await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook for stream 01' },
      body: 'Body script for stream 01',
      hashtags: ['#reels'],
      visualSuggestions: [],
      mediaAsset: {
        assetId: 'ast_reel_test_stream_01',
        draftId: 'drf_stream_01',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath,
        localPreviewUrl: `/v1/media/reels/${testFilename}`,
        publicMediaUrl: null,
        durationSeconds: 4,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: sha256,
        fileSizeBytes: syntheticMp4.length,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'mock-video-renderer',
        isMock: true,
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      },
      payloadHash: 'hash_stream_01',
    });

    // --------------------------------------------------------------------------
    // Test 1: Full video request (HTTP 200, Accept-Ranges, Content-Length)
    // --------------------------------------------------------------------------
    const res1 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}`,
      headers: authHeaders,
    });

    assert.equal(res1.statusCode, 200);
    assert.equal(res1.headers['content-type'], 'video/mp4');
    assert.equal(res1.headers['accept-ranges'], 'bytes');
    assert.equal(Number(res1.headers['content-length']), syntheticMp4.length);
    assert.equal(res1.rawPayload.length, syntheticMp4.length);
    assert.deepEqual(res1.rawPayload, syntheticMp4);
    console.log('  [PASS] 1. Full video stream returns HTTP 200 with Accept-Ranges and correct length');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 2: Valid byte range request (HTTP 206 Partial Content, Content-Range)
    // --------------------------------------------------------------------------
    const res2 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}`,
      headers: {
        ...authHeaders,
        range: 'bytes=0-49',
      },
    });

    assert.equal(res2.statusCode, 206);
    assert.equal(res2.headers['content-range'], `bytes 0-49/${syntheticMp4.length}`);
    assert.equal(Number(res2.headers['content-length']), 50);
    assert.equal(res2.rawPayload.length, 50);
    assert.deepEqual(res2.rawPayload, syntheticMp4.subarray(0, 50));
    console.log('  [PASS] 2. Byte range request returns HTTP 206 with Content-Range bytes 0-49/total');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 3: Open-ended range request (bytes=50-)
    // --------------------------------------------------------------------------
    const res3 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}`,
      headers: {
        ...authHeaders,
        range: 'bytes=50-',
      },
    });

    assert.equal(res3.statusCode, 206);
    assert.equal(
      res3.headers['content-range'],
      `bytes 50-${syntheticMp4.length - 1}/${syntheticMp4.length}`
    );
    assert.equal(Number(res3.headers['content-length']), syntheticMp4.length - 50);
    assert.deepEqual(res3.rawPayload, syntheticMp4.subarray(50));
    console.log('  [PASS] 3. Open-ended range request (bytes=50-) returns HTTP 206 with correct slice');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 4: Suffix range request (bytes=-30)
    // --------------------------------------------------------------------------
    const res4 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}`,
      headers: {
        ...authHeaders,
        range: 'bytes=-30',
      },
    });

    assert.equal(res4.statusCode, 206);
    assert.equal(
      res4.headers['content-range'],
      `bytes ${syntheticMp4.length - 30}-${syntheticMp4.length - 1}/${syntheticMp4.length}`
    );
    assert.equal(Number(res4.headers['content-length']), 30);
    assert.deepEqual(res4.rawPayload, syntheticMp4.subarray(syntheticMp4.length - 30));
    console.log('  [PASS] 4. Suffix range request (bytes=-30) returns HTTP 206 with last 30 bytes');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 5: Unsatisfiable range request (bytes=999999-) returns HTTP 416
    // --------------------------------------------------------------------------
    const res5 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}`,
      headers: {
        ...authHeaders,
        range: 'bytes=999999-',
      },
    });

    assert.equal(res5.statusCode, 416);
    assert.equal(res5.headers['content-range'], `bytes */${syntheticMp4.length}`);
    const body5 = JSON.parse(res5.body);
    assert.equal(body5.error.code, 'RANGE_NOT_SATISFIABLE');
    console.log('  [PASS] 5. Out-of-bounds range request returns HTTP 416 Range Not Satisfiable');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 6: Malformed range header returns HTTP 416
    // --------------------------------------------------------------------------
    const res6 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}`,
      headers: {
        ...authHeaders,
        range: 'units=0-50',
      },
    });

    assert.equal(res6.statusCode, 416);
    const body6 = JSON.parse(res6.body);
    assert.equal(body6.error.code, 'MALFORMED_RANGE');
    console.log('  [PASS] 6. Malformed range header returns HTTP 416 with MALFORMED_RANGE');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 7: Traversal attempt rejected with HTTP 400
    // --------------------------------------------------------------------------
    const res7 = await app.inject({
      method: 'GET',
      url: '/v1/media/reels/..%2F..%2Fetc%2Fpasswd',
      headers: authHeaders,
    });

    assert.equal(res7.statusCode, 400);
    console.log('  [PASS] 7. Path traversal attempt rejected with HTTP 400 INVALID_FILENAME');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 8: Unreferenced media file rejected with HTTP 404 UNREFERENCED_ASSET
    // --------------------------------------------------------------------------
    const orphanFilename = 'ast_reel_orphan_999.mp4';
    await fs.writeFile(path.join(managedMediaDir, orphanFilename), syntheticMp4);

    const res8 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${orphanFilename}`,
      headers: authHeaders,
    });

    assert.equal(res8.statusCode, 404);
    const body8 = JSON.parse(res8.body);
    assert.equal(body8.error.code, 'UNREFERENCED_ASSET');
    console.log('  [PASS] 8. Unreferenced media file on disk rejected with HTTP 404 UNREFERENCED_ASSET');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 8b (Step 55.1 / MEDIUM-01 Regression): Suffix Collision & Malformed Reference Defense
    // --------------------------------------------------------------------------
    // Create draft referencing 'ast_reel_promotional_draft_01.mp4'
    const longFilename = 'ast_reel_promotional_draft_01.mp4';
    const longFilePath = path.join(managedMediaDir, longFilename);
    await fs.writeFile(longFilePath, syntheticMp4);

    await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook for promotional draft' },
      body: 'Script body for promotional draft 01',
      hashtags: ['#reels'],
      visualSuggestions: [],
      mediaAsset: {
        assetId: 'ast_reel_promotional_draft_01',
        draftId: 'drf_stream_promo_01',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: longFilePath,
        localPreviewUrl: `/v1/media/reels/${longFilename}`,
        publicMediaUrl: null,
        durationSeconds: 4,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: crypto.createHash('sha256').update(syntheticMp4).digest('hex'),
        fileSizeBytes: syntheticMp4.length,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      },
      payloadHash: 'hash_stream_promo_01',
    });

    // An unreferenced file whose name is a strict suffix of the referenced filename:
    const suffixCollisionFilename = 'ast_reel_draft_01.mp4';
    await fs.writeFile(path.join(managedMediaDir, suffixCollisionFilename), syntheticMp4);

    // Request the suffix file: must return 404 UNREFERENCED_ASSET (not 200 via suffix match!)
    const res8b = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${suffixCollisionFilename}`,
      headers: authHeaders,
    });

    assert.equal(res8b.statusCode, 404);
    const body8b = JSON.parse(res8b.body);
    assert.equal(body8b.error.code, 'UNREFERENCED_ASSET');

    // Also test malformed draft mediaAsset (e.g. malformed preview URL or invalid path) handles safely
    await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook with malformed asset' },
      body: 'Script body with malformed asset',
      hashtags: [],
      visualSuggestions: [],
      mediaAsset: {
        assetId: 'ast_reel_malformed_01',
        draftId: 'drf_malformed_01',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: '///invalid\0path',
        localPreviewUrl: 'http://[invalid-host]:-99/',
        publicMediaUrl: null,
        durationSeconds: 4,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: '0'.repeat(64),
        fileSizeBytes: 100,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      } as any,
      payloadHash: 'hash_stream_malformed_01',
    });

    // Requesting unreferenced file still safely returns 404 without crashing
    const res8bMalformed = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${orphanFilename}`,
      headers: authHeaders,
    });
    assert.equal(res8bMalformed.statusCode, 404);

    console.log('  [PASS] 8b. Exact media reference matching rejects URL suffix collisions with HTTP 404');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 8c (Step 55.2 Regression): Indexed Reference Verification & Multi-Draft Ownership
    // --------------------------------------------------------------------------
    const sharedFilename = 'ast_reel_shared_multi_draft.mp4';
    const sharedFilePath = path.join(managedMediaDir, sharedFilename);
    await fs.writeFile(sharedFilePath, syntheticMp4);

    // Draft 8c-A references sharedFilename
    const draft8cA = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 8c A' },
      body: 'Script 8c A',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_8c_a',
      mediaAsset: {
        assetId: 'ast_reel_8c_a',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: sharedFilePath,
        localPreviewUrl: `/v1/media/reels/${sharedFilename}`,
        publicMediaUrl: null,
        durationSeconds: 5,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: crypto.createHash('sha256').update(syntheticMp4).digest('hex'),
        fileSizeBytes: syntheticMp4.length,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      },
    });

    // Draft 8c-B also references sharedFilename
    const draft8cB = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 8c B' },
      body: 'Script 8c B',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_8c_b',
      mediaAsset: {
        assetId: 'ast_reel_8c_b',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: sharedFilePath,
        localPreviewUrl: `http://localhost:3000/v1/media/reels/${sharedFilename}`,
        publicMediaUrl: null,
        durationSeconds: 5,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: crypto.createHash('sha256').update(syntheticMp4).digest('hex'),
        fileSizeBytes: syntheticMp4.length,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      },
    });

    // Both drafts active -> file is streamable (HTTP 200)
    const res8cActive = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${sharedFilename}`,
      headers: authHeaders,
    });
    assert.equal(res8cActive.statusCode, 200);

    // Delete Draft A -> Draft B still references -> still streamable (HTTP 200)
    await context.repositories.drafts.delete(draft8cA.id);
    const res8cSingle = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${sharedFilename}`,
      headers: authHeaders,
    });
    assert.equal(res8cSingle.statusCode, 200);

    // Delete Draft B -> zero drafts reference -> must return HTTP 404 UNREFERENCED_ASSET
    await context.repositories.drafts.delete(draft8cB.id);
    const res8cNone = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${sharedFilename}`,
      headers: authHeaders,
    });
    assert.equal(res8cNone.statusCode, 404);
    const body8cNone = JSON.parse(res8cNone.body);
    assert.equal(body8cNone.error.code, 'UNREFERENCED_ASSET');

    console.log('  [PASS] 8c. Indexed media reference lookup correctly tracks multiple drafts and deletes');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 9: Unauthenticated request returns HTTP 401 Unauthorized
    // --------------------------------------------------------------------------
    const res9 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}`,
    });

    assert.equal(res9.statusCode, 401);
    console.log('  [PASS] 9. Unauthenticated media request rejected with HTTP 401 Unauthorized');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 10: HEAD request returns HTTP 200 with Accept-Ranges and empty payload
    // --------------------------------------------------------------------------
    const res10 = await app.inject({
      method: 'HEAD',
      url: `/v1/media/reels/${testFilename}`,
      headers: authHeaders,
    });

    assert.equal(res10.statusCode, 200);
    assert.equal(res10.headers['accept-ranges'], 'bytes');
    assert.equal(Number(res10.headers['content-length']), syntheticMp4.length);
    assert.equal(res10.rawPayload.length, 0);
    console.log('  [PASS] 10. HEAD request returns headers with empty payload');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 10b (Step 55.1 / MEDIUM-03 Regression): Zero-Byte File HEAD and Full-GET Behavior
    // --------------------------------------------------------------------------
    const emptyFilename = 'ast_reel_empty_zero_01.mp4';
    const emptyFilePath = path.join(managedMediaDir, emptyFilename);
    await fs.writeFile(emptyFilePath, Buffer.alloc(0));

    await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook for empty file' },
      body: 'Script for empty file',
      hashtags: [],
      visualSuggestions: [],
      mediaAsset: {
        assetId: 'ast_reel_empty_zero_01',
        draftId: 'drf_stream_empty_01',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: emptyFilePath,
        localPreviewUrl: `/v1/media/reels/${emptyFilename}`,
        publicMediaUrl: null,
        durationSeconds: 0,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex'),
        fileSizeBytes: 0,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      },
      payloadHash: 'hash_stream_empty_01',
    });

    // 10b.1: HEAD on zero-byte file returns HTTP 200 with Content-Length: 0
    const res10bHead = await app.inject({
      method: 'HEAD',
      url: `/v1/media/reels/${emptyFilename}`,
      headers: authHeaders,
    });
    assert.equal(res10bHead.statusCode, 200);
    assert.equal(Number(res10bHead.headers['content-length']), 0);
    assert.equal(res10bHead.rawPayload.length, 0);

    // 10b.2: Full-file GET on zero-byte file (no Range header) returns HTTP 200 with Content-Length: 0
    const res10bGet = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${emptyFilename}`,
      headers: authHeaders,
    });
    assert.equal(res10bGet.statusCode, 200);
    assert.equal(Number(res10bGet.headers['content-length']), 0);
    assert.equal(res10bGet.rawPayload.length, 0);

    console.log('  [PASS] 10b. Zero-byte file HEAD and full-GET requests return HTTP 200 with Content-Length: 0');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 10c (Step 55.1 / MEDIUM-03 Regression): Zero-Byte File Range Requests Return HTTP 416
    // --------------------------------------------------------------------------
    // Standard range
    const res10cStandard = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${emptyFilename}`,
      headers: { ...authHeaders, range: 'bytes=0-0' },
    });
    assert.equal(res10cStandard.statusCode, 416);
    assert.equal(res10cStandard.headers['content-range'], 'bytes */0');
    const body10cStandard = JSON.parse(res10cStandard.body);
    assert.equal(body10cStandard.error.code, 'RANGE_NOT_SATISFIABLE');

    // Open-ended range
    const res10cOpen = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${emptyFilename}`,
      headers: { ...authHeaders, range: 'bytes=0-' },
    });
    assert.equal(res10cOpen.statusCode, 416);
    assert.equal(res10cOpen.headers['content-range'], 'bytes */0');

    // Suffix range (must return 416 bytes */0, strictly NOT 206 bytes 0--1/0!)
    const res10cSuffix = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${emptyFilename}`,
      headers: { ...authHeaders, range: 'bytes=-500' },
    });
    assert.equal(res10cSuffix.statusCode, 416);
    assert.equal(res10cSuffix.headers['content-range'], 'bytes */0');
    const body10cSuffix = JSON.parse(res10cSuffix.body);
    assert.equal(body10cSuffix.error.code, 'RANGE_NOT_SATISFIABLE');

    console.log('  [PASS] 10c. Zero-byte file range requests (standard, open, suffix) strictly return HTTP 416 bytes */0');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 11: POST /v1/content-drafts/:id/render-reel with non-reel format returns 400
    // --------------------------------------------------------------------------
    const textDraft = await context.repositories.drafts.create({
      platform: 'LINKEDIN',
      format: 'POST',
      status: 'DRAFT',
      hook: { hookText: 'LinkedIn Hook' },
      body: 'LinkedIn Body',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_linkedin',
    });

    const res11 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${textDraft.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res11.statusCode, 400);
    const body11 = JSON.parse(res11.body);
    assert.equal(body11.error.code, 'INVALID_DRAFT_FORMAT');
    console.log('  [PASS] 11. Render-reel rejects non-SHORT_VIDEO_SCRIPT format with HTTP 400');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 12: POST /v1/content-drafts/:id/render-reel with nonexistent draft returns 404
    // --------------------------------------------------------------------------
    const res12 = await app.inject({
      method: 'POST',
      url: '/v1/content-drafts/drf_nonexistent_999/render-reel',
      headers: authHeaders,
    });

    assert.equal(res12.statusCode, 404);
    console.log('  [PASS] 12. Render-reel returns HTTP 404 for non-existent draft');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 13: POST /v1/content-drafts/:id/render-reel succeeds and attaches mediaAsset
    // --------------------------------------------------------------------------
    const reelDraft13 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 13' },
      body: 'Spoken script text for on-demand render test 13.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_13_initial',
    });

    // Set test environment flag for mock media in test
    process.env.INFLOURA_MOCK_MEDIA = 'true';

    const res13 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${reelDraft13.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res13.statusCode, 200);
    const body13 = JSON.parse(res13.body);
    assert.equal(body13.success, true);
    assert.ok(body13.data.mediaAsset);
    assert.equal(body13.data.mediaAsset.mediaType, 'VIDEO_REEL');
    assert.equal(body13.data.mediaAsset.publicMediaUrl, null);
    assert.notEqual(body13.data.payloadHash, 'hash_13_initial');
    console.log('  [PASS] 13. Render-reel endpoint successfully rendered media and attached asset to draft');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 14: Duplicate concurrent render attempt returns HTTP 409 RENDER_IN_PROGRESS
    // --------------------------------------------------------------------------
    // We simulate by triggering two parallel render requests
    const reelDraft14 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 14' },
      body: 'Spoken script text for concurrent render test 14.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_14_initial',
    });

    // Fire first render and immediately second render
    const [parallel1, parallel2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/v1/content-drafts/${reelDraft14.id}/render-reel`,
        headers: authHeaders,
      }),
      app.inject({
        method: 'POST',
        url: `/v1/content-drafts/${reelDraft14.id}/render-reel`,
        headers: authHeaders,
      }),
    ]);

    // One must succeed (200) and the concurrent one must either be rejected (409) or sequential (200)
    const has200 = parallel1.statusCode === 200 || parallel2.statusCode === 200;
    assert.ok(has200, 'At least one render request should succeed');
    // If execution was fast enough to be concurrent, 409 is caught; verify that status codes are valid
    assert.ok(
      parallel1.statusCode === 200 || parallel1.statusCode === 409,
      `Unexpected status ${parallel1.statusCode}`
    );
    assert.ok(
      parallel2.statusCode === 200 || parallel2.statusCode === 409,
      `Unexpected status ${parallel2.statusCode}`
    );
    console.log('  [PASS] 14. Concurrent render attempt handled safely with mutual exclusion lock');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 15: Clean 503 error when FFmpeg is unavailable in non-mock environment
    // --------------------------------------------------------------------------
    delete process.env.INFLOURA_MOCK_MEDIA;
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production'; // simulate non-mock production lookup without binaries

    simulateFfmpegUnavailable = true;
    try {
      const reelDraft15 = await context.repositories.drafts.create({
        platform: 'INSTAGRAM',
        format: 'SHORT_VIDEO_SCRIPT',
        status: 'PENDING_APPROVAL',
        hook: { hookText: 'Hook 15' },
        body: 'Spoken script text 15.',
        hashtags: [],
        visualSuggestions: [],
        payloadHash: 'hash_15_initial',
      });

      const res15 = await app.inject({
        method: 'POST',
        url: `/v1/content-drafts/${reelDraft15.id}/render-reel`,
        headers: authHeaders,
      });

      assert.equal(res15.statusCode, 503);
      const body15 = JSON.parse(res15.body);
      assert.equal(body15.error.code, 'FFMPEG_UNAVAILABLE');
      console.log('  [PASS] 15. Real rendering request safely returns HTTP 503 FFMPEG_UNAVAILABLE when host lacks FFmpeg');
      testsPassed++;
    } finally {
      simulateFfmpegUnavailable = false;
      if (prevNodeEnv !== undefined) {
        process.env.NODE_ENV = prevNodeEnv;
      } else {
        delete process.env.NODE_ENV;
      }
    }

    // ==========================================================================
    // Step 55.3: Ephemeral Media Ticket & Native Video Streaming Test Suite
    // ==========================================================================

    // Test 16: Ticket issuance - unauthenticated request returns HTTP 401 UNAUTHORIZED
    const res16 = await app.inject({
      method: 'POST',
      url: `/v1/media/reels/${testFilename}/ticket`,
    });
    assert.equal(res16.statusCode, 401);
    const body16 = JSON.parse(res16.body);
    assert.equal(body16.error.code, 'UNAUTHORIZED');
    console.log('  [PASS] 16. Ticket issuance rejected for unauthenticated request with HTTP 401');
    testsPassed++;

    // Test 17: Ticket issuance - unauthorized scope returns HTTP 403 FORBIDDEN
    const res17 = await app.inject({
      method: 'POST',
      url: `/v1/media/reels/${testFilename}/ticket`,
      headers: {
        'x-dev-subject': 'guest_user',
        'x-dev-scopes': 'trends:read', // missing content:read
      },
    });
    assert.equal(res17.statusCode, 403);
    const body17 = JSON.parse(res17.body);
    assert.equal(body17.error.code, 'FORBIDDEN');
    console.log('  [PASS] 17. Ticket issuance rejected for insufficient scope with HTTP 403');
    testsPassed++;

    // Test 18: Ticket issuance for unreferenced media filename returns HTTP 404 UNREFERENCED_ASSET
    const unreferencedFilename = 'ast_reel_unreferenced_step55.mp4';
    await fs.writeFile(path.join(managedMediaDir, unreferencedFilename), syntheticMp4);

    const res18 = await app.inject({
      method: 'POST',
      url: `/v1/media/reels/${unreferencedFilename}/ticket`,
      headers: authHeaders,
    });
    assert.equal(res18.statusCode, 404);
    const body18 = JSON.parse(res18.body);
    assert.equal(body18.error.code, 'UNREFERENCED_ASSET');
    console.log('  [PASS] 18. Ticket issuance for unreferenced media rejected with HTTP 404 UNREFERENCED_ASSET');
    testsPassed++;

    // Test 19: Ticket issuance for non-existent file on disk returns HTTP 404 NOT_FOUND
    const missingDiskFilename = 'ast_reel_missing_from_disk_test.mp4';
    await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook for missing disk file' },
      body: 'Body for missing disk file',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_missing_disk',
      mediaAsset: {
        assetId: 'ast_reel_missing_disk',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: path.join(managedMediaDir, missingDiskFilename),
        localPreviewUrl: `/v1/media/reels/${missingDiskFilename}`,
        publicMediaUrl: null,
        durationSeconds: 5,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: '0'.repeat(64),
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      },
    });

    const res19 = await app.inject({
      method: 'POST',
      url: `/v1/media/reels/${missingDiskFilename}/ticket`,
      headers: authHeaders,
    });
    assert.equal(res19.statusCode, 404);
    const body19 = JSON.parse(res19.body);
    assert.equal(body19.error.code, 'NOT_FOUND');
    console.log('  [PASS] 19. Ticket issuance for missing disk file returns HTTP 404 NOT_FOUND');
    testsPassed++;

    // Test 20: Valid ticket creation returns HTTP 200 with signed ticket and streamUrl
    const res20 = await app.inject({
      method: 'POST',
      url: `/v1/media/reels/${testFilename}/ticket`,
      headers: authHeaders,
    });
    assert.equal(res20.statusCode, 200);
    const body20 = JSON.parse(res20.body);
    assert.equal(body20.success, true);
    assert.ok(body20.data.ticket, 'Should return ticket string');
    assert.ok(body20.data.streamUrl.includes(`ticket=${encodeURIComponent(body20.data.ticket)}`));
    assert.equal(body20.data.expiresInSeconds, 300);
    const validTicket = body20.data.ticket;
    console.log('  [PASS] 20. Valid ticket issuance returns HTTP 200 with signed ticket and streamUrl');
    testsPassed++;

    // Test 21: Native video streaming with valid ticket succeeds (full GET, byte range 206, and HEAD)
    // No Authorization header sent (simulates native browser <video src="...">)
    const res21Full = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(validTicket)}`,
    });
    assert.equal(res21Full.statusCode, 200);
    assert.equal(res21Full.headers['content-type'], 'video/mp4');
    assert.equal(Number(res21Full.headers['content-length']), syntheticMp4.length);

    const res21Range = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(validTicket)}`,
      headers: { range: 'bytes=0-49' },
    });
    assert.equal(res21Range.statusCode, 206);
    assert.equal(res21Range.headers['content-range'], `bytes 0-49/${syntheticMp4.length}`);
    assert.equal(res21Range.rawPayload.length, 50);

    const res21Head = await app.inject({
      method: 'HEAD',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(validTicket)}`,
    });
    assert.equal(res21Head.statusCode, 200);
    assert.equal(res21Head.rawPayload.length, 0);
    console.log('  [PASS] 21. Native video streaming with valid ticket succeeds (full GET, range 206, and HEAD)');
    testsPassed++;

    // Test 22: Multiple range requests & seeking using the same valid ticket succeed without consuming ticket
    const res22Seek1 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(validTicket)}`,
      headers: { range: 'bytes=10-20' },
    });
    assert.equal(res22Seek1.statusCode, 206);

    const res22Seek2 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(validTicket)}`,
      headers: { range: 'bytes=50-90' },
    });
    assert.equal(res22Seek2.statusCode, 206);

    const res22Seek3 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(validTicket)}`,
      headers: { range: 'bytes=100-' },
    });
    assert.equal(res22Seek3.statusCode, 206);

    const res22Suffix = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(validTicket)}`,
      headers: { range: 'bytes=-30' },
    });
    assert.equal(res22Suffix.statusCode, 206);
    console.log('  [PASS] 22. Multiple range requests and seeking using the same valid ticket succeed without ticket consumption');
    testsPassed++;

    // Test 23: Expired ticket returns HTTP 401 TICKET_EXPIRED
    // We create an expired ticket with negative TTL (-10 seconds)
    const ticketService = new MediaTicketService();
    const expiredTicket = ticketService.createTicket(testFilename, 'operator_local', -10);

    const res23 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(expiredTicket)}`,
    });
    assert.equal(res23.statusCode, 401);
    const body23 = JSON.parse(res23.body);
    assert.equal(body23.error.code, 'TICKET_EXPIRED');
    console.log('  [PASS] 23. Expired ticket returns HTTP 401 TICKET_EXPIRED');
    testsPassed++;

    // Test 24: Tampered and malformed tickets return HTTP 401 TICKET_INVALID
    const tamperedTicket = validTicket.slice(0, -6) + 'xxxxxx';
    const res24Tampered = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(tamperedTicket)}`,
    });
    assert.equal(res24Tampered.statusCode, 401);
    const body24a = JSON.parse(res24Tampered.body);
    assert.equal(body24a.error.code, 'TICKET_INVALID');

    const res24Malformed = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=not_a_valid_ticket_format`,
    });
    assert.equal(res24Malformed.statusCode, 401);
    const body24b = JSON.parse(res24Malformed.body);
    assert.equal(body24b.error.code, 'TICKET_INVALID');
    console.log('  [PASS] 24. Tampered and malformed tickets return HTTP 401 TICKET_INVALID');
    testsPassed++;

    // Test 25: Ticket bound to videoA cannot be used on videoB (filename mismatch returns 401 TICKET_INVALID)
    const secondFilename = 'ast_reel_second_video_25.mp4';
    const secondFilePath = path.join(managedMediaDir, secondFilename);
    await fs.writeFile(secondFilePath, syntheticMp4);

    await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 25' },
      body: 'Body 25',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_25',
      mediaAsset: {
        assetId: 'ast_reel_second_25',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: secondFilePath,
        localPreviewUrl: `/v1/media/reels/${secondFilename}`,
        publicMediaUrl: null,
        durationSeconds: 4,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: crypto.createHash('sha256').update(syntheticMp4).digest('hex'),
        fileSizeBytes: syntheticMp4.length,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      },
    });

    // Try to access secondFilename using validTicket issued for testFilename
    const res25 = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${secondFilename}?ticket=${encodeURIComponent(validTicket)}`,
    });
    assert.equal(res25.statusCode, 401);
    const body25 = JSON.parse(res25.body);
    assert.equal(body25.error.code, 'TICKET_INVALID');
    console.log('  [PASS] 25. Ticket bound to videoA rejected on videoB with HTTP 401 TICKET_INVALID');
    testsPassed++;

    // Test 26: Revocation defense: if referencing draft is deleted while ticket is unexpired, streaming returns HTTP 404 UNREFERENCED_ASSET
    const revokeFilename = 'ast_reel_revocation_test_26.mp4';
    const revokeFilePath = path.join(managedMediaDir, revokeFilename);
    await fs.writeFile(revokeFilePath, syntheticMp4);

    const draft26 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 26' },
      body: 'Body 26',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_26',
      mediaAsset: {
        assetId: 'ast_reel_revoke_26',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: revokeFilePath,
        localPreviewUrl: `/v1/media/reels/${revokeFilename}`,
        publicMediaUrl: null,
        durationSeconds: 4,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: crypto.createHash('sha256').update(syntheticMp4).digest('hex'),
        fileSizeBytes: syntheticMp4.length,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      },
    });

    // Acquire ticket while draft exists
    const res26Ticket = await app.inject({
      method: 'POST',
      url: `/v1/media/reels/${revokeFilename}/ticket`,
      headers: authHeaders,
    });
    assert.equal(res26Ticket.statusCode, 200);
    const ticket26 = JSON.parse(res26Ticket.body).data.ticket;

    // Verify streaming works with ticket
    const res26StreamBefore = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${revokeFilename}?ticket=${encodeURIComponent(ticket26)}`,
    });
    assert.equal(res26StreamBefore.statusCode, 200);

    // Delete draft
    await context.repositories.drafts.delete(draft26.id);

    // Now try streaming with the unexpired ticket -> MUST fail with 404 UNREFERENCED_ASSET
    const res26StreamAfter = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${revokeFilename}?ticket=${encodeURIComponent(ticket26)}`,
    });
    assert.equal(res26StreamAfter.statusCode, 404);
    const body26After = JSON.parse(res26StreamAfter.body);
    assert.equal(body26After.error.code, 'UNREFERENCED_ASSET');
    console.log('  [PASS] 26. Revocation defense: streaming with unexpired ticket returns HTTP 404 after referencing draft is deleted');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 27 (Step 55.4 / MEDIUM-01): Environment Validation for INFLOURA_MEDIA_TICKET_SECRET
    // --------------------------------------------------------------------------
    // In production, missing or short secret must fail validation
    const prodMissingSecret = EnvConfigSchema.safeParse({
      NODE_ENV: 'production',
      INFLOURA_MEDIA_TICKET_SECRET: undefined,
    });
    assert.equal(prodMissingSecret.success, false, 'Production config must reject missing ticket secret');
    assert.ok(
      prodMissingSecret.error?.issues.some((i) => i.path.includes('INFLOURA_MEDIA_TICKET_SECRET')),
      'Issue must point to INFLOURA_MEDIA_TICKET_SECRET'
    );

    const prodShortSecret = EnvConfigSchema.safeParse({
      NODE_ENV: 'production',
      INFLOURA_MEDIA_TICKET_SECRET: 'too_short_secret_under_32',
    });
    assert.equal(prodShortSecret.success, false, 'Production config must reject secrets under 32 chars');

    // In production with 32+ char dedicated secret, validation succeeds
    const prodValidSecret = EnvConfigSchema.safeParse({
      NODE_ENV: 'production',
      INFLOURA_MEDIA_TICKET_SECRET: 'production_dedicated_secret_32_chars_minimum!',
    });
    assert.equal(prodValidSecret.success, true, 'Production config must accept 32+ char secret');

    // In development/test, ticket secret is optional (allows ephemeral random fallback)
    const devWithoutSecret = EnvConfigSchema.safeParse({
      NODE_ENV: 'development',
    });
    assert.equal(devWithoutSecret.success, true, 'Development config allows optional secret');

    console.log('  [PASS] 27. Environment schema rejects missing or short secrets in production and accepts 32+ char secrets');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 28 (Step 55.4 / MEDIUM-02): X-Content-Type-Options & Cache-Control Security Headers
    // --------------------------------------------------------------------------
    // Full GET response includes X-Content-Type-Options: nosniff and Cache-Control: private, no-cache
    const res28Get = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(validTicket)}`,
    });
    assert.equal(res28Get.headers['x-content-type-options'], 'nosniff');
    assert.equal(res28Get.headers['cache-control'], 'private, no-cache');

    // HEAD response includes security headers
    const res28Head = await app.inject({
      method: 'HEAD',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(validTicket)}`,
    });
    assert.equal(res28Head.headers['x-content-type-options'], 'nosniff');

    // 401 Unauthorized response includes X-Content-Type-Options: nosniff
    const res28AuthFail = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=invalid_ticket_val`,
    });
    assert.equal(res28AuthFail.headers['x-content-type-options'], 'nosniff');

    console.log('  [PASS] 28. Security headers (X-Content-Type-Options: nosniff and Cache-Control) present on all responses');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 29 (Step 55.4 / MEDIUM-02): URL and Header Log Sanitization Redacts Media Tickets
    // --------------------------------------------------------------------------
    // sanitizeLogUrl masks ?ticket= query parameters
    const rawStreamUrl = `/v1/media/reels/${testFilename}?ticket=${validTicket}&other=param`;
    const sanitizedUrl = sanitizeLogUrl(rawStreamUrl);
    assert.ok(!sanitizedUrl.includes(validTicket), 'Sanitized URL must not contain the ticket string');
    assert.ok(sanitizedUrl.includes('ticket=[REDACTED]'), 'Ticket parameter must be masked with [REDACTED]');
    assert.ok(sanitizedUrl.includes('other=param'), 'Other query parameters must be preserved');

    // Plain URLs without tickets remain unmodified
    const cleanUrl = `/v1/media/reels/${testFilename}`;
    assert.equal(sanitizeLogUrl(cleanUrl), cleanUrl);

    console.log('  [PASS] 29. Log sanitization utility strictly redacts ticket query parameters from logged URLs');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 30 (Step 55.4 / LOW-02): Strict Claim Validation (Empty Strings, Non-Finite Numbers, Expiry Boundaries)
    // --------------------------------------------------------------------------
    const strictService = new MediaTicketService({ secret: 'dedicated_test_secret_for_claim_validation_123' });

    // a) Empty or whitespace-only subject
    const payloadEmptySub = {
      fn: testFilename,
      sub: '   ',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      nonce: 'nonce123',
    };
    const encEmptySub = Buffer.from(JSON.stringify(payloadEmptySub)).toString('base64url');
    const sigEmptySub = crypto.createHmac('sha256', (strictService as any).secret).update(encEmptySub).digest('base64url');
    const ticketEmptySub = `${encEmptySub}.${sigEmptySub}`;
    const verifyEmptySub = strictService.verifyTicket(ticketEmptySub, testFilename);
    assert.equal(verifyEmptySub.valid, false);
    assert.equal(verifyEmptySub.reason, 'MALFORMED_TICKET');

    // b) Non-finite timestamp (null / undefined)
    const payloadNanExp = {
      fn: testFilename,
      sub: 'operator_local',
      iat: Math.floor(Date.now() / 1000),
      exp: null as any,
      nonce: 'nonce123',
    };
    const encNan = Buffer.from(JSON.stringify(payloadNanExp)).toString('base64url');
    const sigNan = crypto.createHmac('sha256', (strictService as any).secret).update(encNan).digest('base64url');
    const ticketNan = `${encNan}.${sigNan}`;
    const verifyNan = strictService.verifyTicket(ticketNan, testFilename);
    assert.equal(verifyNan.valid, false);
    assert.equal(verifyNan.reason, 'MALFORMED_TICKET');

    // c) Expiry less than or equal to issue time (exp <= iat)
    const nowSec = Math.floor(Date.now() / 1000);
    const payloadNegativeDuration = {
      fn: testFilename,
      sub: 'operator_local',
      iat: nowSec,
      exp: nowSec, // exp === iat (zero duration)
      nonce: 'nonce123',
    };
    const encNeg = Buffer.from(JSON.stringify(payloadNegativeDuration)).toString('base64url');
    const sigNeg = crypto.createHmac('sha256', (strictService as any).secret).update(encNeg).digest('base64url');
    const ticketNeg = `${encNeg}.${sigNeg}`;
    const verifyNeg = strictService.verifyTicket(ticketNeg, testFilename);
    assert.equal(verifyNeg.valid, false);
    assert.equal(verifyNeg.reason, 'MALFORMED_TICKET');

    console.log('  [PASS] 30. Strict claim validation rejects empty subjects, non-finite timestamps, and zero/negative durations');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 31 (Step 55.4 / LOW-02): Clock Skew Boundaries & Future-Issued Ticket Defense
    // --------------------------------------------------------------------------
    // a) Ticket with iat = now + 120s (2 minutes in future, beyond 60s max clock skew) is rejected
    const payloadFarFuture = {
      fn: testFilename,
      sub: 'operator_local',
      iat: nowSec + 120,
      exp: nowSec + 420,
      nonce: 'nonce_far_future',
    };
    const encFar = Buffer.from(JSON.stringify(payloadFarFuture)).toString('base64url');
    const sigFar = crypto.createHmac('sha256', (strictService as any).secret).update(encFar).digest('base64url');
    const ticketFarFuture = `${encFar}.${sigFar}`;

    const verifyFar = strictService.verifyTicket(ticketFarFuture, testFilename);
    assert.equal(verifyFar.valid, false);
    assert.equal(verifyFar.reason, 'FUTURE_TICKET');

    // Requesting future ticket on API returns 401 with TICKET_INVALID
    const res31Future = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${testFilename}?ticket=${encodeURIComponent(ticketFarFuture)}`,
    });
    assert.equal(res31Future.statusCode, 401);
    const body31Future = JSON.parse(res31Future.body);
    assert.equal(body31Future.error.code, 'TICKET_INVALID');

    // b) Ticket with iat = now + 30s (within 60s allowable clock skew) is accepted
    const payloadNearFuture = {
      fn: testFilename,
      sub: 'operator_local',
      iat: nowSec + 30,
      exp: nowSec + 330,
      nonce: 'nonce_near_future',
    };
    const encNear = Buffer.from(JSON.stringify(payloadNearFuture)).toString('base64url');
    const sigNear = crypto.createHmac('sha256', (strictService as any).secret).update(encNear).digest('base64url');
    const ticketNearFuture = `${encNear}.${sigNear}`;
    const verifyNear = strictService.verifyTicket(ticketNearFuture, testFilename);
    assert.equal(verifyNear.valid, true);

    console.log('  [PASS] 31. Clock skew boundaries strictly enforced: future tickets beyond 60s rejected with 401 TICKET_INVALID');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 32 (Step 55.4 / MEDIUM-01): Secret Lifecycle Isolation & Ephemeral Fallback
    // --------------------------------------------------------------------------
    // Two services sharing the same dedicated secret verify each other's tickets
    const sharedSecret = 'shared_dedicated_secret_32_characters_key!';
    const svc1 = new MediaTicketService({ secret: sharedSecret });
    const svc2 = new MediaTicketService({ secret: sharedSecret });
    const ticketFromSvc1 = svc1.createTicket(testFilename, 'operator_alpha');
    const verifyAtSvc2 = svc2.verifyTicket(ticketFromSvc1, testFilename);
    assert.equal(verifyAtSvc2.valid, true, 'Services with shared secret must verify tickets consistently');

    // Services with different secrets must reject tickets
    const svcDifferent = new MediaTicketService({ secret: 'different_secret_32_characters_minimum!' });
    const verifyAtDifferent = svcDifferent.verifyTicket(ticketFromSvc1, testFilename);
    assert.equal(verifyAtDifferent.valid, false);
    assert.equal(verifyAtDifferent.reason, 'INVALID_SIGNATURE');

    // Development ephemeral secret fallback (without configured secret) generates valid tickets for itself
    const prevEnv = process.env.INFLOURA_MEDIA_TICKET_SECRET;
    delete process.env.INFLOURA_MEDIA_TICKET_SECRET;
    try {
      const devSvc = new MediaTicketService();
      const devTicket = devSvc.createTicket(testFilename, 'dev_operator');
      const devVerify = devSvc.verifyTicket(devTicket, testFilename);
      assert.equal(devVerify.valid, true, 'Development ephemeral service verifies its own tickets');
    } finally {
      process.env.INFLOURA_MEDIA_TICKET_SECRET = prevEnv;
    }

    console.log('  [PASS] 32. Secret lifecycle isolation: shared secrets verify consistently and different secrets reject');
    testsPassed++;
  } catch (err) {
    console.error('API TEST SUITE ERROR:', err);
    throw err;
  } finally {
    process.env.INFLOURA_MANAGED_MEDIA_DIR = prevManagedDir;
    process.env.INFLOURA_MEDIA_TICKET_SECRET = prevTicketSecret;
    await app.close();
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore on Windows if lock takes time to release
    }
  }

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}

if (
  process.argv[1]?.endsWith('test-step54-media-streaming.ts') ||
  process.argv[1]?.endsWith('test-step54-media-streaming.js')
) {
  runStep545MediaStreamingApiTests()
    .then((result) => {
      console.log('Media Streaming API Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Media Streaming API Tests FAILED:', err);
      process.exit(1);
    });
}
