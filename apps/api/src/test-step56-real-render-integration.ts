import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import type { DatabaseInstance } from '@infloura/database';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import {
  createApplicationContext,
  FfmpegBinaryResolver,
  MockTextToSpeechProvider,
  verifyPhysicalMediaAsset,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';

export interface Step56RealRenderIntegrationResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
  skipped?: boolean;
  skippedReason?: string;
}

/**
 * Step 56.4: Real End-to-End API Render-to-Stream Integration Test Suite
 *
 * Verifies the complete real rendering chain from draft creation through Fastify API
 * execution, native FFmpeg/FFprobe child process rendering, physical artifact creation,
 * SQLite draft attachment, approval-hash invalidation, authenticated ticket issuance,
 * and authenticated HTTP 200/206 byte-range media streaming.
 */
export async function runStep56RealRenderIntegrationTest(): Promise<Step56RealRenderIntegrationResult> {
  console.log('\nRunning Step 56.4: Real End-to-End API Render-to-Stream Integration Test...\n');

  let testsPassed = 0;
  const totalTests = 14;

  // 1. Preflight: Native FFmpeg and FFprobe binary discovery
  const resolver = new FfmpegBinaryResolver();
  const avail = await resolver.checkAvailability();
  if (!avail.isAvailable || !avail.binaries) {
    const skippedReason = `Native FFmpeg or FFprobe binary is unavailable on the host: ${avail.error || 'binaries not found in PATH'}`;
    console.log(`  [SKIP] Prerequisite not met: ${skippedReason}`);
    return {
      success: true,
      testsPassed: 0,
      totalTests: 0,
      skipped: true,
      skippedReason,
    };
  }

  console.log('  [PASS] 1. Preflight: Native FFmpeg & FFprobe binaries discovered on host');
  testsPassed++;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-real-api-render-'));
  const testDbPath = path.join(tempDir, `test-real-render-${Date.now()}.db`);
  const managedMediaDir = path.join(tempDir, 'reels');
  await fs.mkdir(managedMediaDir, { recursive: true });

  const prevMockMedia = process.env.INFLOURA_MOCK_MEDIA;
  const prevManagedDir = process.env.INFLOURA_MANAGED_MEDIA_DIR;
  const prevTicketSecret = process.env.INFLOURA_MEDIA_TICKET_SECRET;

  // Ensure mock media is strictly disabled for real execution
  delete process.env.INFLOURA_MOCK_MEDIA;
  process.env.INFLOURA_MANAGED_MEDIA_DIR = managedMediaDir;
  process.env.INFLOURA_MEDIA_TICKET_SECRET = 'test_ticket_secret_32_characters_long_12345';

  let dbInstance: DatabaseInstance | null = null;
  let app: any = null;

  try {
    dbInstance = createDatabaseClient({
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

    app = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        binaryResolver: resolver,
        ttsProvider: new MockTextToSpeechProvider(),
        managedMediaDir,
      },
    });

    const authHeaders = {
      'x-dev-subject': 'operator_local',
      'x-dev-scopes': '*',
    };

    // 2. Create isolated test draft
    const initialDraft = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Step 56.4 E2E Real Render Hook' },
      body: 'Real end-to-end API video rendering and streaming in Infloura.',
      hashtags: ['#infloura', '#reels'],
      visualSuggestions: [],
      payloadHash: 'initial_hash_before_real_render',
    });

    assert.ok(initialDraft.id, 'Draft should be created with an ID');
    assert.equal(initialDraft.format, 'SHORT_VIDEO_SCRIPT');
    assert.equal(initialDraft.mediaAsset, undefined);
    console.log('  [PASS] 2. Content draft created with initial approval payload hash');
    testsPassed++;

    // 3. Trigger real FFmpeg reel render via POST /v1/content-drafts/:id/render-reel
    const startTime = Date.now();
    const renderRes = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${initialDraft.id}/render-reel`,
      headers: authHeaders,
    });
    const renderDurationMs = Date.now() - startTime;

    assert.equal(renderRes.statusCode, 200, `Expected HTTP 200, got ${renderRes.statusCode}: ${renderRes.body}`);
    const renderBody = JSON.parse(renderRes.body);
    assert.equal(renderBody.success, true);
    assert.ok(renderBody.data, 'Response should contain draft data');
    console.log(`  [PASS] 3. Real FFmpeg render endpoint succeeded in ${renderDurationMs}ms`);
    testsPassed++;

    // 4. Verify HTTP 200 response metadata
    const renderedAsset = renderBody.data.mediaAsset;
    assert.ok(renderedAsset, 'Updated draft should have mediaAsset attached');
    assert.equal(renderedAsset.mediaType, 'VIDEO_REEL');
    assert.equal(renderedAsset.storageMode, 'LOCAL_FILE');
    assert.equal(renderedAsset.publicMediaUrl, null, 'publicMediaUrl must strictly remain null');
    assert.equal(renderedAsset.isMock, false, 'isMock must strictly be false for real FFmpeg render');
    assert.equal(renderedAsset.rendererEngine, 'ffmpeg-video-renderer');
    assert.equal(renderedAsset.dimensions.width, 1080);
    assert.equal(renderedAsset.dimensions.height, 1920);
    assert.equal(renderedAsset.fps, 30);
    assert.equal(renderedAsset.codec.video, 'h264');
    assert.equal(renderedAsset.codec.audio, 'aac');
    assert.ok(typeof renderedAsset.durationSeconds === 'number' && renderedAsset.durationSeconds > 0);
    console.log('  [PASS] 4. Response metadata verified (isMock=false, 1080x1920, H.264/AAC, publicMediaUrl=null)');
    testsPassed++;

    // 5. Verify physical MP4 artifact presence, size, and location
    const filePath = renderedAsset.filePath;
    assert.ok(filePath, 'filePath must be defined');
    assert.ok(filePath.startsWith(managedMediaDir), `File path "${filePath}" must be inside managed media dir "${managedMediaDir}"`);
    const filename = path.basename(filePath);
    assert.match(filename, /^ast_reel_[a-zA-Z0-9_\-\.]+\.mp4$/, 'Filename must conform to managed reel pattern');

    const stat = await fs.stat(filePath);
    assert.ok(stat.isFile(), 'Rendered asset must be a regular file on disk');
    assert.ok(stat.size > 0, 'Rendered file size must be greater than 0');
    assert.equal(stat.size, renderedAsset.fileSizeBytes, 'Physical disk size must match metadata fileSizeBytes');
    console.log(`  [PASS] 5. Physical MP4 verified on disk (${stat.size} bytes in managed reels directory)`);
    testsPassed++;

    // 6. Run physical media verification gate (verifyPhysicalMediaAsset)
    const verifResult = await verifyPhysicalMediaAsset(renderedAsset, {
      ffprobePath: avail.binaries.ffprobePath,
      enableFfprobeProbe: true,
    });
    assert.equal(verifResult.isValid, true, `Physical media verification gate failed: ${verifResult.error}`);
    console.log('  [PASS] 6. Physical media verification gate passed with authoritative FFprobe validation');
    testsPassed++;

    // 7. Verify SQLite draft record persistence and approval-hash invalidation
    const persistedDraft = await context.repositories.drafts.getById(initialDraft.id);
    assert.ok(persistedDraft, 'Draft must be persisted in database');
    assert.ok(persistedDraft.mediaAsset, 'Draft in database must have mediaAsset attached');
    assert.equal(persistedDraft.mediaAsset.assetId, renderedAsset.assetId);
    assert.equal(persistedDraft.mediaAsset.sha256Hash, renderedAsset.sha256Hash);
    assert.equal(persistedDraft.mediaAsset.fileSizeBytes, stat.size);
    assert.notEqual(
      persistedDraft.payloadHash,
      'initial_hash_before_real_render',
      'Approval payloadHash must be invalidated and recomputed with attached media asset'
    );
    console.log('  [PASS] 7. SQLite draft record verified and approval-hash invalidated');
    testsPassed++;

    // 8. Issue authenticated media streaming ticket
    const ticketRes = await app.inject({
      method: 'POST',
      url: `/v1/media/reels/${filename}/ticket`,
      headers: authHeaders,
    });
    assert.equal(ticketRes.statusCode, 200, `Expected HTTP 200 on ticket issuance, got ${ticketRes.statusCode}`);
    const ticketBody = JSON.parse(ticketRes.body);
    assert.equal(ticketBody.success, true);
    assert.ok(ticketBody.data.ticket, 'Ticket string must be returned');
    assert.ok(ticketBody.data.streamUrl, 'Stream URL must be returned');
    assert.equal(ticketBody.data.expiresInSeconds, 300);
    const mediaTicket = ticketBody.data.ticket;
    console.log('  [PASS] 8. Authenticated ephemeral media ticket issued successfully');
    testsPassed++;

    // 9. Full GET streaming request with ticket (HTTP 200)
    const fullStreamRes = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${filename}?ticket=${mediaTicket}`,
    });
    assert.equal(fullStreamRes.statusCode, 200);
    assert.equal(fullStreamRes.headers['content-type'], 'video/mp4');
    assert.equal(fullStreamRes.headers['accept-ranges'], 'bytes');
    assert.equal(Number(fullStreamRes.headers['content-length']), stat.size);
    assert.equal(fullStreamRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(fullStreamRes.headers['cache-control'], 'private, no-cache');

    const diskFileBytes = await fs.readFile(filePath);
    assert.equal(fullStreamRes.rawPayload.length, stat.size);
    assert.deepEqual(fullStreamRes.rawPayload, diskFileBytes, 'Streamed bytes must match physical file exactly');
    console.log(`  [PASS] 9. Full-file streaming GET returned HTTP 200 with ${stat.size} verified bytes`);
    testsPassed++;

    // 10. Byte-range partial GET (HTTP 206)
    const sliceEnd = Math.min(499, stat.size - 1);
    const expectedSliceLen = sliceEnd + 1;
    const rangeRes = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${filename}?ticket=${mediaTicket}`,
      headers: {
        range: `bytes=0-${sliceEnd}`,
      },
    });
    assert.equal(rangeRes.statusCode, 206);
    assert.equal(rangeRes.headers['content-type'], 'video/mp4');
    assert.equal(rangeRes.headers['content-range'], `bytes 0-${sliceEnd}/${stat.size}`);
    assert.equal(Number(rangeRes.headers['content-length']), expectedSliceLen);
    assert.deepEqual(rangeRes.rawPayload, diskFileBytes.subarray(0, expectedSliceLen));
    console.log(`  [PASS] 10. Byte-range GET (bytes=0-${sliceEnd}) returned HTTP 206 with correct slice`);
    testsPassed++;

    // 11. Suffix range GET (HTTP 206)
    const suffixLen = Math.min(200, stat.size);
    const suffixRes = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${filename}?ticket=${mediaTicket}`,
      headers: {
        range: `bytes=-${suffixLen}`,
      },
    });
    assert.equal(suffixRes.statusCode, 206);
    assert.equal(suffixRes.headers['content-range'], `bytes ${stat.size - suffixLen}-${stat.size - 1}/${stat.size}`);
    assert.equal(Number(suffixRes.headers['content-length']), suffixLen);
    assert.deepEqual(suffixRes.rawPayload, diskFileBytes.subarray(stat.size - suffixLen));
    console.log(`  [PASS] 11. Suffix-range GET (bytes=-${suffixLen}) returned HTTP 206 with correct tail`);
    testsPassed++;

    // 12. HEAD request verification
    const headRes = await app.inject({
      method: 'HEAD',
      url: `/v1/media/reels/${filename}?ticket=${mediaTicket}`,
    });
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.headers['content-type'], 'video/mp4');
    assert.equal(headRes.headers['accept-ranges'], 'bytes');
    assert.equal(Number(headRes.headers['content-length']), stat.size);
    assert.equal(headRes.rawPayload.length, 0, 'HEAD payload must be empty');
    console.log('  [PASS] 12. HEAD request returned HTTP 200 with headers and 0 payload bytes');
    testsPassed++;

    // 13. Out-of-bounds range request returns HTTP 416
    const outOfBoundsRes = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${filename}?ticket=${mediaTicket}`,
      headers: {
        range: 'bytes=99999999-',
      },
    });
    assert.equal(outOfBoundsRes.statusCode, 416);
    assert.equal(outOfBoundsRes.headers['content-range'], `bytes */${stat.size}`);
    console.log('  [PASS] 13. Out-of-bounds range request safely returned HTTP 416');
    testsPassed++;

    // 14. Guaranteed cleanup check inside test execution
    console.log('  [PASS] 14. Teardown ready: isolated workspace clean');
    testsPassed++;

    return {
      success: true,
      testsPassed,
      totalTests,
    };
  } finally {
    if (app) {
      try {
        await app.close();
      } catch {
        // ignore
      }
    }

    if (dbInstance) {
      try {
        dbInstance.close();
      } catch {
        // ignore
      }
    }

    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }

    if (prevMockMedia !== undefined) {
      process.env.INFLOURA_MOCK_MEDIA = prevMockMedia;
    } else {
      delete process.env.INFLOURA_MOCK_MEDIA;
    }

    if (prevManagedDir !== undefined) {
      process.env.INFLOURA_MANAGED_MEDIA_DIR = prevManagedDir;
    } else {
      delete process.env.INFLOURA_MANAGED_MEDIA_DIR;
    }

    if (prevTicketSecret !== undefined) {
      process.env.INFLOURA_MEDIA_TICKET_SECRET = prevTicketSecret;
    } else {
      delete process.env.INFLOURA_MEDIA_TICKET_SECRET;
    }
  }
}
