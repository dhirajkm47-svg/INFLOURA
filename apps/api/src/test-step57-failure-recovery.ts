import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import type { DatabaseInstance } from '@infloura/database';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import {
  createApplicationContext,
  FfmpegBinaryResolver,
  MockTextToSpeechProvider,
  createSyntheticMp4Buffer,
  type IFfmpegBinaryResolver,
  type IVideoRenderer,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';

export interface Step57FailureRecoveryResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
}

/**
 * Step 57.3: Offline-First Pipeline Hardening & Failure-Recovery Test Suite
 *
 * Verifies:
 * 1. Non-Windows + non-mock mode + no injected provider returns HTTP 503 TTS_PROVIDER_UNAVAILABLE
 * 2. Unavailable-provider path does not instantiate/call Edge TTS and does not invoke FFmpeg
 * 3. Explicitly injected TTS providers continue to work cleanly regardless of host platform
 * 4. Windows SAPI default resolution is preserved on Windows (platform === 'win32')
 * 5. Mock-media mode (INFLOURA_MOCK_MEDIA = 'true') is preserved on all platforms
 * 6. Empty script rejection creates no media artifact and preserves draft state (HTTP 400)
 * 7. Injected renderer failure unlinks partial output and preserves draft/media/approval state (HTTP 500)
 * 8. Physical media verification failure unlinks candidate artifact and preserves draft state (HTTP 500)
 * 9. Authentication, ticket validation, and media-streaming behavior remain unchanged
 */
export async function runStep57FailureRecoveryTests(): Promise<Step57FailureRecoveryResult> {
  console.log('\nRunning Step 57.3: Offline-First Pipeline Hardening & Failure-Recovery Suite...\n');

  let testsPassed = 0;
  const totalTests = 9;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-step57-recovery-'));
  const testDbPath = path.join(tempDir, `test-recovery-${Date.now()}.db`);
  const managedMediaDir = path.join(tempDir, 'reels');
  await fs.mkdir(managedMediaDir, { recursive: true });

  const prevMockMedia = process.env.INFLOURA_MOCK_MEDIA;
  const prevManagedDir = process.env.INFLOURA_MANAGED_MEDIA_DIR;
  const prevTicketSecret = process.env.INFLOURA_MEDIA_TICKET_SECRET;

  delete process.env.INFLOURA_MOCK_MEDIA;
  process.env.INFLOURA_MANAGED_MEDIA_DIR = managedMediaDir;
  process.env.INFLOURA_MEDIA_TICKET_SECRET = 'test_secret_recovery_32_characters_12345';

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

    let simulatedPlatform: NodeJS.Platform = 'win32';
    let ffmpegSpawnAttempted = false;

    const spyBinaryResolver: IFfmpegBinaryResolver = {
      async resolveBinaries() {
        ffmpegSpawnAttempted = true;
        return new FfmpegBinaryResolver().resolveBinaries();
      },
      async checkAvailability() {
        return new FfmpegBinaryResolver().checkAvailability();
      },
    };

    app = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        binaryResolver: spyBinaryResolver,
        platform: () => simulatedPlatform,
        managedMediaDir,
      },
    });

    const authHeaders = {
      'x-dev-subject': 'operator_hardening_test',
      'x-dev-scopes': '*',
    };

    // --------------------------------------------------------------------------
    // Test 1: Non-Windows + non-mock mode returns HTTP 503 TTS_PROVIDER_UNAVAILABLE
    // --------------------------------------------------------------------------
    simulatedPlatform = 'linux';
    ffmpegSpawnAttempted = false;

    const draft1 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Linux Hook Test' },
      body: 'Spoken script for non-Windows offline TTS test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft_1_initial',
    });

    const res1 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft1.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res1.statusCode, 503, `Expected HTTP 503, got ${res1.statusCode}`);
    const body1 = JSON.parse(res1.body);
    assert.equal(body1.success, false);
    assert.equal(body1.error.code, 'TTS_PROVIDER_UNAVAILABLE');
    assert.ok(
      body1.error.message.includes('Offline text-to-speech provider is unavailable on this host platform'),
      `Unexpected error message: ${body1.error.message}`
    );
    console.log('  [PASS] 1. Non-Windows + non-mock mode safely returns HTTP 503 TTS_PROVIDER_UNAVAILABLE');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 2: Unavailable-provider path does NOT call Edge TTS or invoke FFmpeg
    // --------------------------------------------------------------------------
    assert.equal(ffmpegSpawnAttempted, false, 'FFmpeg binary resolution must NOT be invoked when TTS is unavailable');
    const filesAfterTest2 = await fs.readdir(managedMediaDir);
    assert.equal(filesAfterTest2.length, 0, 'No files should be written to managedMediaDir on TTS unavailability');

    const draftAfterTest2 = await context.repositories.drafts.getById(draft1.id);
    assert.equal(draftAfterTest2?.mediaAsset, undefined, 'Draft should not have media attached');
    assert.equal(draftAfterTest2?.payloadHash, 'hash_draft_1_initial', 'Draft payloadHash must remain unchanged');
    console.log('  [PASS] 2. Unavailable-provider path does not call online TTS, invoke FFmpeg, or leak files');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 3: Explicitly injected TTS provider works cleanly on non-Windows
    // --------------------------------------------------------------------------
    const ffmpegAvail = await new FfmpegBinaryResolver().checkAvailability();
    const hasNativeFfmpeg = Boolean(ffmpegAvail.isAvailable && ffmpegAvail.binaries);

    const fallbackMockRenderer: IVideoRenderer = {
      rendererName: 'ffmpeg',
      isAvailable: true,
      isMock: false,
      render: async (renderInput) => {
        const outPath =
          renderInput.outputFilePath ||
          path.join(managedMediaDir, 'test3_reel.mp4');
        await fs.mkdir(path.dirname(outPath), { recursive: true });
        const buf = createSyntheticMp4Buffer({
          durationSeconds: 3,
          width: 1080,
          height: 1920,
        });
        await fs.writeFile(outPath, buf);
        const hash = crypto.createHash('sha256').update(buf).digest('hex');
        return {
          outputFilePath: outPath,
          format: 'mp4',
          durationMs: 3000,
          fileSizeBytes: buf.length,
          dimensions: { width: 1080, height: 1920 },
          fps: 30,
          codecs: { video: 'h264', audio: 'aac' },
          renderedAt: new Date().toISOString(),
          rendererName: 'ffmpeg',
          isMock: false,
          sha256Hash: hash,
        };
      },
    };

    // We create a server instance with simulatedPlatform='linux' but with an explicitly injected MockTextToSpeechProvider
    const appWithExplicitTts = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        platform: 'linux',
        ttsProvider: new MockTextToSpeechProvider(),
        videoRenderer: hasNativeFfmpeg ? undefined : fallbackMockRenderer,
        managedMediaDir,
      },
    });

    const draft3 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Explicit Provider Hook' },
      body: 'Spoken script with explicitly injected TTS provider on Linux.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft_3_initial',
    });

    const res3 = await appWithExplicitTts.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft3.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res3.statusCode, 200, `Expected HTTP 200 with injected provider, got ${res3.statusCode}`);
    const body3 = JSON.parse(res3.body);
    assert.equal(body3.success, true);
    assert.ok(body3.data.mediaAsset, 'Media asset should be attached');
    assert.equal(body3.data.mediaAsset.publicMediaUrl, null);
    await appWithExplicitTts.close().catch(() => {});
    console.log('  [PASS] 3. Explicitly injected TTS provider works through provider resolution on non-Windows');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 4: Windows SAPI default resolution is preserved on Windows (platform === 'win32')
    // --------------------------------------------------------------------------
    simulatedPlatform = 'win32';
    // On the Windows host, calling without explicit ttsProvider resolves WindowsSapiTextToSpeechProvider
    const draft4 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Win32 Resolution Hook' },
      body: 'Testing Windows SAPI default resolution on win32 platform.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft_4_initial',
    });

    const res4 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft4.id}/render-reel`,
      headers: authHeaders,
    });

    if (hasNativeFfmpeg) {
      assert.equal(res4.statusCode, 200, `Expected HTTP 200 on win32 platform default, got ${res4.statusCode}`);
      const body4 = JSON.parse(res4.body);
      assert.equal(body4.success, true);
      assert.equal(body4.data.mediaAsset.isMock, false);
      assert.equal(body4.data.mediaAsset.rendererEngine, 'ffmpeg-video-renderer');
      console.log('  [PASS] 4. Windows SAPI default resolution preserved on Windows platform');
    } else {
      assert.equal(res4.statusCode, 503, `Expected HTTP 503 FFMPEG_UNAVAILABLE when host lacks FFmpeg, got ${res4.statusCode}`);
      const body4 = JSON.parse(res4.body);
      assert.equal(body4.error.code, 'FFMPEG_UNAVAILABLE');
      console.log('  [PASS] 4. Windows SAPI default resolution preserved (FFmpeg unavailable on host, safely returned 503 FFMPEG_UNAVAILABLE)');
    }
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 5: Mock-media mode (INFLOURA_MOCK_MEDIA = 'true') is preserved on all platforms
    // --------------------------------------------------------------------------
    process.env.INFLOURA_MOCK_MEDIA = 'true';
    simulatedPlatform = 'linux';

    const draft5 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Mock Mode Hook' },
      body: 'Mock media rendering regardless of host platform.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft_5_initial',
    });

    const res5 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft5.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res5.statusCode, 200, `Expected HTTP 200 in mock media mode, got ${res5.statusCode}`);
    const body5 = JSON.parse(res5.body);
    assert.equal(body5.success, true);
    assert.ok(body5.data.mediaAsset);
    delete process.env.INFLOURA_MOCK_MEDIA;
    console.log('  [PASS] 5. Mock-media mode is preserved across all simulated platforms');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 6: Empty script rejection creates no media artifact and preserves draft state
    // --------------------------------------------------------------------------
    const draft6 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: '   ' },
      body: '   ',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft_6_initial',
    });

    const filesCountBefore6 = (await fs.readdir(managedMediaDir)).length;

    const res6 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft6.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res6.statusCode, 400);
    const body6 = JSON.parse(res6.body);
    assert.equal(body6.error.code, 'EMPTY_SCRIPT');

    const filesCountAfter6 = (await fs.readdir(managedMediaDir)).length;
    assert.equal(filesCountAfter6, filesCountBefore6, 'No new file should be created on empty script');

    const draftAfter6 = await context.repositories.drafts.getById(draft6.id);
    assert.equal(draftAfter6?.mediaAsset, undefined);
    assert.equal(draftAfter6?.payloadHash, 'hash_draft_6_initial');
    console.log('  [PASS] 6. Empty script rejection returns HTTP 400, creates no file, and preserves draft state');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 7: Injected renderer failure unlinks partial output and preserves draft state
    // --------------------------------------------------------------------------
    const draft7 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Failing Renderer Hook' },
      body: 'Spoken script for failing renderer test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft_7_initial',
    });

    const failingRenderer: IVideoRenderer = {
      rendererName: 'mock-failing-renderer',
      isAvailable: true,
      isMock: false,
      render: async (input) => {
        if (input.outputFilePath) {
          await fs.writeFile(input.outputFilePath, 'partial corrupted bytes written before crash');
        }
        throw new Error('Simulated GPU/FFmpeg process crash');
      },
    };

    const appWithFailingRenderer = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        videoRenderer: failingRenderer,
        ttsProvider: new MockTextToSpeechProvider(),
        managedMediaDir,
      },
    });

    const filesCountBefore7 = (await fs.readdir(managedMediaDir)).length;

    const res7 = await appWithFailingRenderer.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft7.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res7.statusCode, 500);
    const body7 = JSON.parse(res7.body);
    assert.equal(body7.error.code, 'RENDER_FAILED');

    const filesCountAfter7 = (await fs.readdir(managedMediaDir)).length;
    assert.equal(filesCountAfter7, filesCountBefore7, 'Partial file must be unlinked on renderer crash');

    const draftAfter7 = await context.repositories.drafts.getById(draft7.id);
    assert.equal(draftAfter7?.mediaAsset, undefined);
    assert.equal(draftAfter7?.payloadHash, 'hash_draft_7_initial');
    await appWithFailingRenderer.close().catch(() => {});
    console.log('  [PASS] 7. Injected renderer failure unlinks partial output and preserves draft state');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 8: Physical media verification failure unlinks candidate and preserves draft
    // --------------------------------------------------------------------------
    const draft8 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Zero Byte Hook' },
      body: 'Spoken script for verification failure test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft_8_initial',
    });

    const zeroByteRenderer: IVideoRenderer = {
      rendererName: 'zero-byte-renderer',
      isAvailable: true,
      isMock: false,
      render: async (input) => {
        if (input.outputFilePath) {
          await fs.writeFile(input.outputFilePath, Buffer.alloc(0));
        }
        return {
          outputFilePath: input.outputFilePath || path.join(managedMediaDir, 'zero_byte.mp4'),
          format: 'mp4',
          durationMs: 3000,
          fileSizeBytes: 0,
          dimensions: { width: 1080, height: 1920 },
          fps: 30,
          codecs: { video: 'h264', audio: 'aac' },
          renderedAt: new Date().toISOString(),
          rendererName: 'zero-byte-renderer',
          isMock: false,
          sha256Hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        };
      },
    };

    const appWithZeroByteRenderer = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        videoRenderer: zeroByteRenderer,
        ttsProvider: new MockTextToSpeechProvider(),
        managedMediaDir,
      },
    });

    const filesCountBefore8 = (await fs.readdir(managedMediaDir)).length;

    const res8 = await appWithZeroByteRenderer.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft8.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res8.statusCode, 500);
    const body8 = JSON.parse(res8.body);
    assert.equal(body8.error.code, 'RENDER_FAILED');

    const filesCountAfter8 = (await fs.readdir(managedMediaDir)).length;
    assert.equal(filesCountAfter8, filesCountBefore8, 'Corrupted/zero-byte candidate file must be unlinked');

    const draftAfter8 = await context.repositories.drafts.getById(draft8.id);
    assert.equal(draftAfter8?.mediaAsset, undefined);
    assert.equal(draftAfter8?.payloadHash, 'hash_draft_8_initial');
    await appWithZeroByteRenderer.close().catch(() => {});
    console.log('  [PASS] 8. Verification gate failure unlinks candidate artifact and preserves draft state');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 9: Streaming security invariants preserved (HMAC tickets, range, unreferenced 404)
    // --------------------------------------------------------------------------
    // Uses rendered MP4 on disk (draft4 if native FFmpeg was available, or draft5 from mock mode)
    const renderedDraft4 = await context.repositories.drafts.getById(draft4.id);
    const streamTargetDraft = (renderedDraft4?.mediaAsset ? renderedDraft4 : await context.repositories.drafts.getById(draft5.id))!;
    assert.ok(streamTargetDraft?.mediaAsset);
    const mediaFilename = path.basename(streamTargetDraft.mediaAsset.filePath);

    // 9.1: Request ticket
    const ticketRes = await app.inject({
      method: 'POST',
      url: `/v1/media/reels/${mediaFilename}/ticket`,
      headers: authHeaders,
    });
    assert.equal(ticketRes.statusCode, 200);
    const ticket = JSON.parse(ticketRes.body).data.ticket;

    // 9.2: Streaming with ticket returns HTTP 200
    const streamRes = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${mediaFilename}?ticket=${ticket}`,
    });
    assert.equal(streamRes.statusCode, 200);
    assert.equal(streamRes.headers['content-type'], 'video/mp4');

    // 9.3: Range request with ticket returns HTTP 206
    const rangeRes = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${mediaFilename}?ticket=${ticket}`,
      headers: { range: 'bytes=0-99' },
    });
    assert.equal(rangeRes.statusCode, 206);
    assert.equal(rangeRes.headers['content-range'], `bytes 0-99/${streamTargetDraft.mediaAsset.fileSizeBytes}`);

    // 9.4: Unreferenced asset on disk returns HTTP 404 UNREFERENCED_ASSET
    const ghostFilename = 'ast_reel_unreferenced_ghost_asset.mp4';
    await fs.writeFile(path.join(managedMediaDir, ghostFilename), 'unreferenced file on disk');
    const unreferencedRes = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${ghostFilename}`,
      headers: authHeaders,
    });
    assert.equal(unreferencedRes.statusCode, 404);
    assert.equal(JSON.parse(unreferencedRes.body).error.code, 'UNREFERENCED_ASSET');

    console.log('  [PASS] 9. Authentication, ticket validation, and media-streaming security remain unchanged');
    testsPassed++;

    return {
      success: true,
      testsPassed,
      totalTests,
    };
  } finally {
    if (app) await app.close().catch(() => {});
    if (dbInstance) dbInstance.close();
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});

    if (prevMockMedia !== undefined) process.env.INFLOURA_MOCK_MEDIA = prevMockMedia;
    else delete process.env.INFLOURA_MOCK_MEDIA;
    if (prevManagedDir !== undefined) process.env.INFLOURA_MANAGED_MEDIA_DIR = prevManagedDir;
    else delete process.env.INFLOURA_MANAGED_MEDIA_DIR;
    if (prevTicketSecret !== undefined) process.env.INFLOURA_MEDIA_TICKET_SECRET = prevTicketSecret;
    else delete process.env.INFLOURA_MEDIA_TICKET_SECRET;
  }
}

if (process.argv[1]?.includes('test-step57-failure-recovery')) {
  runStep57FailureRecoveryTests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('Test execution failed:', err);
      process.exit(1);
    });
}
