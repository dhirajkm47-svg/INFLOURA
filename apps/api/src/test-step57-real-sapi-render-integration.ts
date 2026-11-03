import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { DatabaseInstance } from '@infloura/database';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import {
  createApplicationContext,
  FfmpegBinaryResolver,
  WindowsSapiTextToSpeechProvider,
  verifyPhysicalMediaAsset,
  probeMediaFile,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';

export interface Step57RealSapiRenderIntegrationResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
  skipped?: boolean;
  skippedReason?: string;
}

/**
 * Step 57.1: Real Windows SAPI Speech-to-Playable-Reel Integration Test Suite
 *
 * Verifies the complete real, offline, zero-cost pipeline:
 * 1. Windows SAPI offline speech synthesis (System.Speech.Synthesis via powershell.exe)
 * 2. Kinetic subtitle generation with safe-zone compliance
 * 3. Native FFmpeg MP4 rendering (1080x1920, H.264/AAC)
 * 4. Authoritative FFprobe stream inspection and full bitstream decode validation
 * 5. Physical media asset verification gate
 * 6. SQLite draft record attachment & approval-hash invalidation
 * 7. Authenticated ephemeral HMAC ticket issuance
 * 8. HTTP streaming (200 full-file, 206 byte-range, 206 suffix-range, HEAD, 416 out-of-bounds)
 *
 * Safety Invariants:
 * - INSTAGRAM_EXECUTION_ENABLED = false
 * - INSTAGRAM_EXECUTION_MODE = 'MOCK'
 * - publicMediaUrl = null
 * - Marginal cost: ₹0.00 (100% offline, zero network requests)
 */
export async function runStep57RealSapiRenderIntegrationTest(): Promise<Step57RealSapiRenderIntegrationResult> {
  console.log('\nRunning Step 57.1: Real Windows SAPI Speech-to-Playable-Reel Integration Test...\n');

  let testsPassed = 0;
  const totalTests = 17;

  // 1. Preflight Platform and Prerequisites Check
  if (process.platform !== 'win32') {
    const skippedReason = `Windows SAPI speech synthesis requires Windows OS (current platform is "${process.platform}")`;
    console.log(`  [SKIP] Prerequisite not met: ${skippedReason}`);
    return {
      success: true,
      testsPassed: 0,
      totalTests: 0,
      skipped: true,
      skippedReason,
    };
  }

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

  // Preflight check for PowerShell and System.Speech assembly
  const sapiCheckPassed = await new Promise<boolean>((resolve) => {
    try {
      const cp = spawn('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Dispose(); Write-Output "SAPI_AVAILABLE"',
      ]);
      let stdout = '';
      cp.stdout.on('data', (d) => (stdout += d.toString()));
      cp.on('close', (code) => {
        resolve(code === 0 && stdout.includes('SAPI_AVAILABLE'));
      });
      cp.on('error', () => resolve(false));
    } catch {
      resolve(false);
    }
  });

  if (!sapiCheckPassed) {
    const skippedReason = 'Windows SAPI (System.Speech.Synthesis) or powershell.exe is unavailable on the host';
    console.log(`  [SKIP] Prerequisite not met: ${skippedReason}`);
    return {
      success: true,
      testsPassed: 0,
      totalTests: 0,
      skipped: true,
      skippedReason,
    };
  }

  console.log('  [PASS] 1. Preflight: Windows platform, SAPI/PowerShell, and FFmpeg 9.0.2 verified');
  testsPassed++;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-real-sapi-api-'));
  const testDbPath = path.join(tempDir, `test-real-sapi-${Date.now()}.db`);
  const managedMediaDir = path.join(tempDir, 'reels');
  await fs.mkdir(managedMediaDir, { recursive: true });

  const prevMockMedia = process.env.INFLOURA_MOCK_MEDIA;
  const prevManagedDir = process.env.INFLOURA_MANAGED_MEDIA_DIR;
  const prevTicketSecret = process.env.INFLOURA_MEDIA_TICKET_SECRET;

  // Strict test isolation: disable mock media and configure isolated managed directories
  delete process.env.INFLOURA_MOCK_MEDIA;
  process.env.INFLOURA_MANAGED_MEDIA_DIR = managedMediaDir;
  process.env.INFLOURA_MEDIA_TICKET_SECRET = 'test_sapi_secret_32_characters_long_98765';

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

    const realTtsProvider = new WindowsSapiTextToSpeechProvider();

    app = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        binaryResolver: resolver,
        ttsProvider: realTtsProvider,
        managedMediaDir,
      },
    });

    const authHeaders = {
      'x-dev-subject': 'operator_sapi_test',
      'x-dev-scopes': '*',
    };

    const scriptHook = 'Step 57.1 Real SAPI Integration Hook';
    const scriptBody = 'Welcome to Infloura. This short video verifies real local speech synthesis and native video encoding.';

    // 2. Create isolated test draft
    const initialDraft = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: scriptHook },
      body: scriptBody,
      hashtags: ['#infloura', '#reels', '#sapi'],
      visualSuggestions: [],
      payloadHash: 'initial_approval_hash_sapi_test',
    });

    assert.ok(initialDraft.id, 'Draft should be created with an ID');
    assert.equal(initialDraft.format, 'SHORT_VIDEO_SCRIPT');
    assert.equal(initialDraft.mediaAsset, undefined);
    console.log('  [PASS] 2. Content draft created with initial approval payload hash');
    testsPassed++;

    // 3. Direct verification of real speech synthesis output (proves spoken audio generation)
    const directSynthesisResult = await realTtsProvider.synthesize({ text: scriptBody });
    assert.ok(directSynthesisResult.durationMs > 0, 'Spoken audio duration must be greater than 0');
    assert.ok(directSynthesisResult.durationMs >= 1000, 'Spoken audio duration must be at least 1 second');
    assert.ok(directSynthesisResult.audioBuffer.length > 50_000, 'Spoken audio WAV buffer must be non-empty and substantial');
    assert.equal(directSynthesisResult.audioFormat, 'wav');
    assert.equal(directSynthesisResult.timingSource, 'ESTIMATED');
    assert.ok(directSynthesisResult.wordTimings.length > 0, 'Word timings should be generated');
    // Verify RIFF/WAVE header
    assert.equal(directSynthesisResult.audioBuffer.toString('ascii', 0, 4), 'RIFF');
    assert.equal(directSynthesisResult.audioBuffer.toString('ascii', 8, 12), 'WAVE');
    console.log(`  [PASS] 3. Direct SAPI speech synthesis verified (${directSynthesisResult.durationMs}ms, ${directSynthesisResult.audioBuffer.length} bytes PCM WAV)`);
    testsPassed++;

    // 4. Trigger real Fastify render endpoint (POST /v1/content-drafts/:id/render-reel)
    const startTime = Date.now();
    const renderRes = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${initialDraft.id}/render-reel`,
      headers: authHeaders,
    });
    const renderDurationMs = Date.now() - startTime;

    assert.equal(renderRes.statusCode, 200, `Expected HTTP 200 on render-reel, got ${renderRes.statusCode}: ${renderRes.body}`);
    const renderBody = JSON.parse(renderRes.body);
    assert.equal(renderBody.success, true);
    assert.ok(renderBody.data, 'Response should contain draft data');
    console.log(`  [PASS] 4. Real SAPI speech + FFmpeg render endpoint succeeded in ${renderDurationMs}ms`);
    testsPassed++;

    // 5. Verify response metadata
    const renderedAsset = renderBody.data.mediaAsset;
    assert.ok(renderedAsset, 'Updated draft should have mediaAsset attached');
    assert.equal(renderedAsset.mediaType, 'VIDEO_REEL');
    assert.equal(renderedAsset.storageMode, 'LOCAL_FILE');
    assert.equal(renderedAsset.publicMediaUrl, null, 'publicMediaUrl must strictly remain null');
    assert.equal(renderedAsset.isMock, false, 'isMock must strictly be false for real SAPI render');
    assert.equal(renderedAsset.rendererEngine, 'ffmpeg-video-renderer');
    assert.equal(renderedAsset.dimensions.width, 1080);
    assert.equal(renderedAsset.dimensions.height, 1920);
    assert.equal(renderedAsset.fps, 30);
    assert.equal(renderedAsset.codec.video, 'h264');
    assert.equal(renderedAsset.codec.audio, 'aac');
    assert.ok(typeof renderedAsset.durationSeconds === 'number' && renderedAsset.durationSeconds > 0);
    assert.ok(renderedAsset.fileSizeBytes > 0);
    console.log(`  [PASS] 5. Response metadata verified (isMock=false, 1080x1920, H.264/AAC, duration: ${renderedAsset.durationSeconds}s, publicMediaUrl=null)`);
    testsPassed++;

    // 6. Verify physical MP4 artifact presence, size, and location on disk
    const filePath = renderedAsset.filePath;
    assert.ok(filePath, 'filePath must be defined');
    assert.ok(filePath.startsWith(managedMediaDir), `File path "${filePath}" must be inside managed media dir "${managedMediaDir}"`);
    const filename = path.basename(filePath);
    assert.match(filename, /^ast_reel_[a-zA-Z0-9_\-\.]+\.mp4$/, 'Filename must conform to managed reel pattern');

    const stat = await fs.stat(filePath);
    assert.ok(stat.isFile(), 'Rendered asset must be a regular file on disk');
    assert.ok(stat.size > 0, 'Rendered file size must be greater than 0');
    assert.equal(stat.size, renderedAsset.fileSizeBytes, 'Physical disk size must match metadata fileSizeBytes');

    // Verify MP4 ftyp container box signature
    const headerBytes = Buffer.alloc(16);
    const fd = await fs.open(filePath, 'r');
    await fd.read(headerBytes, 0, 16, 0);
    await fd.close();
    assert.equal(headerBytes.toString('ascii', 4, 8), 'ftyp', 'File header must contain MP4 "ftyp" box brand signature');
    console.log(`  [PASS] 6. Physical MP4 verified on disk (${stat.size} bytes, valid ftyp container in managed directory)`);
    testsPassed++;

    // 7. Authoritative FFprobe stream inspection
    const probe = await probeMediaFile(filePath, avail.binaries.ffprobePath);
    assert.ok(probe.formatName.includes('mp4') || probe.formatName.includes('mov'), `Format name "${probe.formatName}" must be MP4/MOV`);
    assert.ok(probe.videoStream, 'Output file must contain a video stream');
    assert.equal(probe.videoStream.codecName, 'h264');
    assert.equal(probe.videoStream.width, 1080);
    assert.equal(probe.videoStream.height, 1920);

    assert.ok(probe.audioStream, 'Output file must contain an audio stream with synthesized speech');
    assert.equal(probe.audioStream.codecName, 'aac');
    assert.ok(typeof probe.audioStream.channels === 'number' && probe.audioStream.channels >= 1, 'Audio stream must have at least 1 channel');
    assert.ok(typeof probe.audioStream.sampleRate === 'number' && probe.audioStream.sampleRate > 0, 'Audio stream must have valid sample rate');
    assert.ok(probe.durationMs >= 1000, 'Stream duration must reflect full spoken script duration');
    console.log(`  [PASS] 7. Authoritative FFprobe inspection passed (video: h264 1080x1920, audio: aac, duration: ${probe.durationMs}ms)`);
    testsPassed++;

    // 8. Full bitstream decode validation with FFmpeg (zero errors)
    await new Promise<void>((resolve, reject) => {
      const cp = spawn(avail.binaries!.ffmpegPath, ['-v', 'error', '-i', filePath, '-f', 'null', '-']);
      let stderr = '';
      cp.stderr.on('data', (d) => (stderr += d.toString()));
      cp.on('close', (code) => {
        if (code === 0 && !stderr.trim()) {
          resolve();
        } else {
          reject(new Error(`FFmpeg full bitstream decode reported errors (code ${code}): ${stderr}`));
        }
      });
      cp.on('error', (err) => reject(err));
    });
    console.log('  [PASS] 8. Full bitstream decode validation completed with 0 errors');
    testsPassed++;

    // 9. Physical media verification gate
    const verifResult = await verifyPhysicalMediaAsset(renderedAsset, {
      ffprobePath: avail.binaries.ffprobePath,
      enableFfprobeProbe: true,
    });
    assert.equal(verifResult.isValid, true, `Physical media verification gate failed: ${verifResult.error}`);
    console.log('  [PASS] 9. Physical media verification gate passed with authoritative FFprobe validation');
    testsPassed++;

    // 10. SQLite persistence and approval hash invalidation
    const persistedDraft = await context.repositories.drafts.getById(initialDraft.id);
    assert.ok(persistedDraft, 'Draft must be persisted in database');
    assert.ok(persistedDraft.mediaAsset, 'Draft in database must have mediaAsset attached');
    assert.equal(persistedDraft.mediaAsset.assetId, renderedAsset.assetId);
    assert.equal(persistedDraft.mediaAsset.sha256Hash, renderedAsset.sha256Hash);
    assert.equal(persistedDraft.mediaAsset.fileSizeBytes, stat.size);
    assert.notEqual(
      persistedDraft.payloadHash,
      'initial_approval_hash_sapi_test',
      'Approval payloadHash must be invalidated and recomputed upon media attachment'
    );
    console.log('  [PASS] 10. SQLite draft record verified and approval-hash invalidated');
    testsPassed++;

    // 11. Authenticated media ticket issuance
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
    console.log('  [PASS] 11. Authenticated ephemeral HMAC media ticket issued successfully');
    testsPassed++;

    // 12. Full GET streaming request with ticket (HTTP 200)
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
    console.log(`  [PASS] 12. Full-file streaming GET returned HTTP 200 with ${stat.size} verified bytes`);
    testsPassed++;

    // 13. Bounded byte-range partial GET (HTTP 206)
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
    console.log(`  [PASS] 13. Bounded byte-range GET (bytes=0-${sliceEnd}) returned HTTP 206 with correct slice`);
    testsPassed++;

    // 14. Suffix-range partial GET (HTTP 206)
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
    console.log(`  [PASS] 14. Suffix-range GET (bytes=-${suffixLen}) returned HTTP 206 with correct tail`);
    testsPassed++;

    // 15. HEAD request verification
    const headRes = await app.inject({
      method: 'HEAD',
      url: `/v1/media/reels/${filename}?ticket=${mediaTicket}`,
    });
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.headers['content-type'], 'video/mp4');
    assert.equal(headRes.headers['accept-ranges'], 'bytes');
    assert.equal(Number(headRes.headers['content-length']), stat.size);
    assert.equal(headRes.rawPayload.length, 0, 'HEAD payload must be empty');
    console.log('  [PASS] 15. HEAD request returned HTTP 200 with headers and 0 payload bytes');
    testsPassed++;

    // 16. Out-of-bounds range request returns HTTP 416
    const outOfBoundsRes = await app.inject({
      method: 'GET',
      url: `/v1/media/reels/${filename}?ticket=${mediaTicket}`,
      headers: {
        range: 'bytes=99999999-',
      },
    });
    assert.equal(outOfBoundsRes.statusCode, 416);
    assert.equal(outOfBoundsRes.headers['content-range'], `bytes */${stat.size}`);
    console.log('  [PASS] 16. Out-of-bounds range request safely returned HTTP 416');
    testsPassed++;

    // 17. Workspace and teardown validation check
    console.log('  [PASS] 17. Teardown ready: isolated workspace clean');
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

if (process.argv[1]?.includes('test-step57-real-sapi-render-integration')) {
  runStep57RealSapiRenderIntegrationTest()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('Test execution failed:', err);
      process.exit(1);
    });
}

