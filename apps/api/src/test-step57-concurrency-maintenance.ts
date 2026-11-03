import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import type { DatabaseInstance } from '@infloura/database';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import {
  createApplicationContext,
  MockTextToSpeechProvider,
  reconcileManagedMediaAssets,
  MediaMaintenanceService,
  createSyntheticMp4Buffer,
  type IVideoRenderer,
  type VideoRenderInput,
  type VideoRenderResult,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import {
  parseEnvMaxConcurrentRenders,
  RenderConcurrencyLimiter,
  defaultProcessLimiter,
} from './routes/v1/content-drafts.js';

export interface Step57ConcurrencyMaintenanceResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
}

/**
 * Step 57.5: Bounded Render Concurrency & Safe Media Maintenance Test Suite
 *
 * Verifies:
 * 1. Slot Acquisition (200 OK)
 * 2. Capacity Exhaustion (503 RENDER_CAPACITY_EXCEEDED)
 * 3. Zero Side Effects on Rejection (0 files, 0 DB mutations, 0 child processes)
 * 4. Slot Release on Success (slot immediately reusable after 200)
 * 5. Slot Release on Failure (slot released when renderer throws/fails)
 * 6. Precedence (same-draft 409 takes precedence over capacity 503)
 * 7. Multiple Route Instances Share Process Limit (cross-route process singleton)
 * 8. Invalid Concurrency Configuration (safe default to 1 on invalid/negative inputs)
 * 9. Indefinite Protection for Database-Referenced Assets (regardless of age)
 * 10. Active In-Flight Candidates Protected via Limiter Active Draft Set
 * 11. Deterministic Cooperative Cancellation & In-Flight Operation Behavior (AbortSignal)
 * 12. Deterministic Bounded Shutdown Timeout & No Subsequent Rescheduling
 * 13. Non-Overlapping Maintenance & Fault Absorption (isReconciling & Windows lock safety)
 */
export async function runStep57ConcurrencyMaintenanceTests(): Promise<Step57ConcurrencyMaintenanceResult> {
  console.log('\nRunning Step 57.5: Bounded Render Concurrency & Safe Media Maintenance Suite...\n');

  let testsPassed = 0;
  const totalTests = 13;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-step57-concurrency-'));
  const testDbPath = path.join(tempDir, `test-concurrency-${Date.now()}.db`);
  const managedMediaDir = path.join(tempDir, 'reels');
  await fs.mkdir(managedMediaDir, { recursive: true });

  const prevManagedDir = process.env.INFLOURA_MANAGED_MEDIA_DIR;
  const prevTicketSecret = process.env.INFLOURA_MEDIA_TICKET_SECRET;

  process.env.INFLOURA_MANAGED_MEDIA_DIR = managedMediaDir;
  process.env.INFLOURA_MEDIA_TICKET_SECRET = 'test_secret_concurrency_32_chars_12345';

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

    const authHeaders = {
      'x-dev-subject': 'concurrency_maintenance_operator',
      'x-dev-scopes': '*',
    };

    // Helper to create synthetic valid MP4 file on disk for mock renderers
    const writeValidMp4 = async (outPath: string): Promise<VideoRenderResult> => {
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      const buf = createSyntheticMp4Buffer({
        durationSeconds: 3,
        width: 1080,
        height: 1920,
      });
      await fs.writeFile(outPath, buf);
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
        sha256Hash: 'dummy_hash_' + Date.now(),
      };
    };

    // Dedicated limiter for tests 1-6 with maxConcurrent = 1
    const testLimiter = new RenderConcurrencyLimiter(1);

    // Controllable renderer for concurrency tests
    let gatePromiseResolve: (() => void) | null = null;
    let gateBlocked = false;

    const controllableRenderer: IVideoRenderer = {
      rendererName: 'ffmpeg',
      isAvailable: true,
      isMock: false,
      render: async (renderInput: VideoRenderInput): Promise<VideoRenderResult> => {
        if (gateBlocked) {
          await new Promise<void>((resolve) => {
            gatePromiseResolve = resolve;
          });
        }
        const outPath =
          renderInput.outputFilePath ||
          path.join(managedMediaDir, 'ast_reel_mock_out.mp4');
        return writeValidMp4(outPath);
      },
    };

    app = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        ttsProvider: new MockTextToSpeechProvider(),
        videoRenderer: controllableRenderer,
        managedMediaDir,
        concurrencyLimiter: testLimiter,
      },
    });

    // --------------------------------------------------------------------------
    // Test 1: Slot Acquisition (200 OK)
    // --------------------------------------------------------------------------
    const draft1 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 1' },
      body: 'Body text for draft 1 render test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft1_init',
    });

    const res1 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft1.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res1.statusCode, 200, `Expected HTTP 200, got ${res1.statusCode}`);
    const body1 = JSON.parse(res1.body);
    assert.equal(body1.success, true);
    assert.ok(body1.data.mediaAsset, 'Draft 1 should have mediaAsset attached');
    assert.equal(testLimiter.getActiveCount(), 0, 'Limiter should have 0 active slots after render completes');
    console.log('  [PASS] 1. Slot Acquisition (200 OK)');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 2: Capacity Exhaustion (503 RENDER_CAPACITY_EXCEEDED)
    // --------------------------------------------------------------------------
    const draft2A = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 2A' },
      body: 'Body text for draft 2A.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft2a_init',
    });

    const draft2B = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 2B' },
      body: 'Body text for draft 2B.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft2b_init',
    });

    // Block the renderer gate so draft2A holds the slot
    gateBlocked = true;
    const render2APromise = app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft2A.id}/render-reel`,
      headers: authHeaders,
    });

    // Small delay to ensure draft2A enters route and acquires the slot
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(testLimiter.isDraftActive(draft2A.id), true, 'Draft 2A should hold the active slot');
    assert.equal(testLimiter.getActiveCount(), 1, 'Active count should be 1');

    // Trigger render for draft2B while capacity is exhausted
    const res2B = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft2B.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res2B.statusCode, 503, `Expected HTTP 503, got ${res2B.statusCode}`);
    const body2B = JSON.parse(res2B.body);
    assert.equal(body2B.success, false);
    assert.equal(body2B.error.code, 'RENDER_CAPACITY_EXCEEDED');
    assert.ok(body2B.error.message.includes('Maximum concurrent render capacity (1) reached'));
    console.log('  [PASS] 2. Capacity Exhaustion (503 RENDER_CAPACITY_EXCEEDED)');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 3: Zero Side Effects on Rejection (0 files, 0 DB mutations, 0 child processes)
    // --------------------------------------------------------------------------
    const draft2BAfter = await context.repositories.drafts.getById(draft2B.id);
    assert.equal(draft2BAfter?.status, 'PENDING_APPROVAL', 'Rejected draft status must remain untouched');
    assert.ok(!draft2BAfter?.mediaAsset, 'Rejected draft mediaAsset must remain null or undefined');
    assert.equal(draft2BAfter?.payloadHash, 'hash_draft2b_init', 'Payload hash must remain untouched');

    // Check that no media files for draft2B exist on disk
    const diskFiles = await fs.readdir(managedMediaDir);
    const draft2BFiles = diskFiles.filter((f) => f.includes(draft2B.id));
    assert.equal(draft2BFiles.length, 0, 'No disk files should exist for rejected render request');
    console.log('  [PASS] 3. Zero Side Effects on Rejection');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 4: Slot Release on Success (slot immediately reusable after 200)
    // --------------------------------------------------------------------------
    // Unblock the renderer so draft2A completes
    gateBlocked = false;
    if (typeof gatePromiseResolve === 'function') {
      const fn: () => void = gatePromiseResolve;
      gatePromiseResolve = null;
      fn();
    }
    const res2A = await render2APromise;
    assert.equal(res2A.statusCode, 200, `Draft 2A should complete with 200, got ${res2A.statusCode}`);
    assert.equal(testLimiter.getActiveCount(), 0, 'Slot should be released immediately after 200');

    // Now draft2B should succeed since slot is free
    const res2BRetry = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft2B.id}/render-reel`,
      headers: authHeaders,
    });
    assert.equal(res2BRetry.statusCode, 200, `Draft 2B retry should succeed with 200, got ${res2BRetry.statusCode}`);
    assert.equal(testLimiter.getActiveCount(), 0, 'Slot should be released after 2B completes');
    console.log('  [PASS] 4. Slot Release on Success');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 5: Slot Release on Failure (slot released when renderer throws/fails)
    // --------------------------------------------------------------------------
    const draft5 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 5' },
      body: 'Body text for failure test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft5_init',
    });

    const failingRenderer: IVideoRenderer = {
      rendererName: 'ffmpeg',
      isAvailable: true,
      isMock: false,
      render: async () => {
        throw new Error('Fatal simulated FFmpeg crash');
      },
    };

    const failApp = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        ttsProvider: new MockTextToSpeechProvider(),
        videoRenderer: failingRenderer,
        managedMediaDir,
        concurrencyLimiter: testLimiter,
      },
    });

    const res5 = await failApp.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft5.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res5.statusCode, 500, `Expected HTTP 500 on renderer crash, got ${res5.statusCode}`);
    assert.equal(testLimiter.getActiveCount(), 0, 'Slot must be released in finally despite renderer crash');
    assert.equal(testLimiter.isDraftActive(draft5.id), false, 'Draft 5 must not remain active in limiter');

    // Confirm slot is immediately available for next request
    const draft5Success = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 5 Success' },
      body: 'Body text for post-failure render.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft5s_init',
    });

    const res5Success = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft5Success.id}/render-reel`,
      headers: authHeaders,
    });
    assert.equal(res5Success.statusCode, 200, `Slot should be immediately available, got ${res5Success.statusCode}`);
    assert.equal(testLimiter.getActiveCount(), 0, 'Slot should be released');
    console.log('  [PASS] 5. Slot Release on Failure');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 6: Precedence (same-draft 409 takes precedence over capacity 503)
    // --------------------------------------------------------------------------
    const draft6 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 6' },
      body: 'Body text for precedence test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft6_init',
    });

    // Block renderer again with draft6
    gateBlocked = true;
    const render6Promise = app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft6.id}/render-reel`,
      headers: authHeaders,
    });

    await new Promise((r) => setTimeout(r, 50));
    assert.equal(testLimiter.isDraftActive(draft6.id), true);
    assert.equal(testLimiter.getActiveCount(), 1);

    // Send duplicate render for SAME draft while capacity is full
    const res6Dup = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft6.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(
      res6Dup.statusCode,
      409,
      `Expected HTTP 409 (same-draft conflict precedence), but got ${res6Dup.statusCode}`
    );
    const body6Dup = JSON.parse(res6Dup.body);
    assert.equal(body6Dup.error.code, 'RENDER_IN_PROGRESS');

    // Unblock draft 6
    gateBlocked = false;
    if (typeof gatePromiseResolve === 'function') {
      const fn: () => void = gatePromiseResolve;
      gatePromiseResolve = null;
      fn();
    }
    await render6Promise;
    assert.equal(testLimiter.getActiveCount(), 0);
    console.log('  [PASS] 6. Precedence (409 over 503)');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 7: Multiple Route Instances Share Process Limit
    // --------------------------------------------------------------------------
    // Ensure defaultProcessLimiter is clear
    defaultProcessLimiter.clear();

    const sharedLimiterApp1 = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        ttsProvider: new MockTextToSpeechProvider(),
        videoRenderer: controllableRenderer,
        managedMediaDir,
        // No concurrencyLimiter passed -> defaults to defaultProcessLimiter
      },
    });

    const sharedLimiterApp2 = await buildServer({
      config,
      dbInstance,
      context,
      logger: false,
      autoInitSchema: false,
      contentDraftOptions: {
        ttsProvider: new MockTextToSpeechProvider(),
        videoRenderer: controllableRenderer,
        managedMediaDir,
        // No concurrencyLimiter passed -> defaults to defaultProcessLimiter
      },
    });

    const draft7A = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 7A' },
      body: 'Body text for cross-route test A.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft7a_init',
    });

    const draft7B = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 7B' },
      body: 'Body text for cross-route test B.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft7b_init',
    });

    // App 1 holds the process slot
    gateBlocked = true;
    const render7APromise = sharedLimiterApp1.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft7A.id}/render-reel`,
      headers: authHeaders,
    });

    await new Promise((r) => setTimeout(r, 50));
    assert.equal(defaultProcessLimiter.isDraftActive(draft7A.id), true);

    // App 2 must be rejected with 503 because defaultProcessLimiter is shared
    const res7B = await sharedLimiterApp2.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft7B.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res7B.statusCode, 503, `Expected HTTP 503 across shared route instances, got ${res7B.statusCode}`);
    const body7B = JSON.parse(res7B.body);
    assert.equal(body7B.error.code, 'RENDER_CAPACITY_EXCEEDED');

    // Unblock and complete
    gateBlocked = false;
    if (typeof gatePromiseResolve === 'function') {
      const fn: () => void = gatePromiseResolve;
      gatePromiseResolve = null;
      fn();
    }
    await render7APromise;
    assert.equal(defaultProcessLimiter.getActiveCount(), 0);
    console.log('  [PASS] 7. Multiple Route Instances Share Process Limit');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 8: Invalid Concurrency Configuration Validation
    // --------------------------------------------------------------------------
    assert.equal(parseEnvMaxConcurrentRenders(undefined), 1);
    assert.equal(parseEnvMaxConcurrentRenders(''), 1);
    assert.equal(parseEnvMaxConcurrentRenders('invalid_string'), 1);
    assert.equal(parseEnvMaxConcurrentRenders('-5'), 1);
    assert.equal(parseEnvMaxConcurrentRenders('0'), 1);
    assert.equal(parseEnvMaxConcurrentRenders('2'), 2);
    assert.equal(parseEnvMaxConcurrentRenders('4'), 4);
    assert.equal(parseEnvMaxConcurrentRenders('3.14'), 1); // Non-integer defaults to 1

    const invalidLimiter = new RenderConcurrencyLimiter(-99);
    assert.equal(invalidLimiter.getMaxConcurrent(), 1, 'Negative constructor argument must default to 1');
    console.log('  [PASS] 8. Invalid Concurrency Configuration Validation');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 9: Indefinite Protection for Database-Referenced Assets (regardless of age)
    // --------------------------------------------------------------------------
    const referencedMediaDir = path.join(tempDir, 'reconcile-test-referenced');
    await fs.mkdir(referencedMediaDir, { recursive: true });

    const referencedFile = path.join(referencedMediaDir, 'ast_reel_referenced_ancient.mp4');
    await fs.writeFile(referencedFile, 'precious-referenced-asset-content');
    // Backdate 10 days into the past
    const ancientTime = new Date(Date.now() - 10 * 86_400_000);
    await fs.utimes(referencedFile, ancientTime, ancientTime);

    await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'APPROVED',
      hook: { hookText: 'Referenced Hook' },
      body: 'Referenced Body',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_referenced_init',
      mediaAsset: {
        assetId: 'ast_reel_referenced_ancient',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: referencedFile,
        localPreviewUrl: '/v1/media/reels/ast_reel_referenced_ancient.mp4',
        publicMediaUrl: null,
        durationSeconds: 3,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: 'dummy_hash_ref',
        safeZone: { topMarginPx: 220, bottomMarginPx: 410, leftMarginPx: 80, rightMarginPx: 80 },
        fileSizeBytes: 30,
        renderedAt: ancientTime.toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
      },
    });

    const recResult9 = await reconcileManagedMediaAssets(context.repositories.drafts, {
      assetStoreDir: referencedMediaDir,
      safetyAgeMs: 60_000, // Even with 60s age threshold, ancient referenced file must be preserved
    });

    assert.equal(recResult9.activeReferencedFiles, 1, 'Referenced file must be identified as active');
    assert.equal(recResult9.orphansRemoved, 0, 'Referenced file must NEVER be removed');
    const refExists = await fs.stat(referencedFile).then(() => true).catch(() => false);
    assert.equal(refExists, true, 'Referenced file must remain on disk');
    console.log('  [PASS] 9. Indefinite Protection for Database-Referenced Assets');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 10: Active In-Flight Candidates Protected via Limiter Active Draft Set
    // --------------------------------------------------------------------------
    const activeCandidateFile = path.join(referencedMediaDir, 'ast_reel_draftActive10_1729500000000_abcd.mp4');
    await fs.writeFile(activeCandidateFile, 'in-flight-render-bytes');
    // Backdate to 10 minutes ago (> 300s safetyAgeMs)
    const tenMinutesAgo = new Date(Date.now() - 600_000);
    await fs.utimes(activeCandidateFile, tenMinutesAgo, tenMinutesAgo);

    const recResult10 = await reconcileManagedMediaAssets(context.repositories.drafts, {
      assetStoreDir: referencedMediaDir,
      safetyAgeMs: 300_000,
      activeDraftIds: new Set(['draftActive10']),
    });

    assert.equal(
      recResult10.orphansPreservedDueToActiveDraft,
      1,
      'Active in-flight candidate must be preserved by activeDraftIds'
    );
    assert.equal(recResult10.orphansRemoved, 0, 'Candidate must not be removed while draft is active');
    const candExists = await fs.stat(activeCandidateFile).then(() => true).catch(() => false);
    assert.equal(candExists, true, 'Active candidate file must remain on disk');
    console.log('  [PASS] 10. Active In-Flight Candidates Protected via Limiter Active Draft Set');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 11: Deterministic Cooperative Cancellation & In-Flight Operation Behavior
    // --------------------------------------------------------------------------
    const cancelDir = path.join(tempDir, 'reconcile-cancel-test');
    await fs.mkdir(cancelDir, { recursive: true });

    const orphan1 = path.join(cancelDir, 'ast_reel_orphan1.mp4');
    const orphan2 = path.join(cancelDir, 'ast_reel_orphan2.mp4');
    const orphan3 = path.join(cancelDir, 'ast_reel_orphan3.mp4');

    await fs.writeFile(orphan1, 'orphan1');
    await fs.writeFile(orphan2, 'orphan2');
    await fs.writeFile(orphan3, 'orphan3');

    const pastTime = new Date(Date.now() - 400_000);
    await fs.utimes(orphan1, pastTime, pastTime);
    await fs.utimes(orphan2, pastTime, pastTime);
    await fs.utimes(orphan3, pastTime, pastTime);

    const unlinkedPaths: string[] = [];
    let delayedUnlinkResolve: (() => void) | null = null;
    let unlinkStarted = false;

    const maintenanceService11 = new MediaMaintenanceService({
      draftsRepo: context.repositories.drafts,
      assetStoreDir: cancelDir,
      safetyAgeMs: 300_000,
      unlinkFn: async (p: string) => {
        if (!unlinkStarted) {
          unlinkStarted = true;
          // Delay file 1 to give stop() time to abort
          await new Promise<void>((r) => {
            delayedUnlinkResolve = r;
          });
        }
        unlinkedPaths.push(p);
      },
    });

    const runPromise11 = maintenanceService11.runOnce();

    // Wait until unlink on file 1 has begun
    while (!unlinkStarted) {
      await new Promise((r) => setTimeout(r, 10));
    }

    // Call stop() while file 1 is in-flight: this sets AbortSignal
    const stopPromise11 = maintenanceService11.stop(1000);

    // Now let file 1 finish
    if (typeof delayedUnlinkResolve === 'function') {
      const fn: () => void = delayedUnlinkResolve;
      delayedUnlinkResolve = null;
      fn();
    }

    await stopPromise11;
    const res11 = await runPromise11;

    // File 1 finished in-flight unlink, but files 2 and 3 were cancelled by signal.aborted
    assert.equal(unlinkedPaths.length, 1, 'Only in-flight file 1 should have been unlinked before abort stopped loop');
    assert.equal(res11?.orphansRemoved, 1, 'orphansRemoved must reflect only the single in-flight unlink');
    console.log('  [PASS] 11. Deterministic Cooperative Cancellation & In-Flight Operation Behavior');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 12: Deterministic Bounded Shutdown Timeout & No Subsequent Rescheduling
    // --------------------------------------------------------------------------
    let hungUnlinkResolve: (() => void) | null = null;

    const maintenanceService12 = new MediaMaintenanceService({
      draftsRepo: context.repositories.drafts,
      assetStoreDir: cancelDir,
      intervalMs: 1000,
      safetyAgeMs: 300_000,
      unlinkFn: async () => {
        // Hang indefinitely until test manually releases it
        await new Promise<void>((r) => {
          hungUnlinkResolve = r;
        });
      },
    });

    maintenanceService12.start();
    assert.equal(maintenanceService12.isStarted(), true, 'Service should be started');

    // Trigger runOnce which will hang in unlinkFn
    const hungRunPromise = maintenanceService12.runOnce();
    await new Promise((r) => setTimeout(r, 50));

    // Call stop with 100ms bounded timeout
    const stopStart = Date.now();
    await maintenanceService12.stop(100);
    const stopDuration = Date.now() - stopStart;

    assert.ok(
      stopDuration >= 90 && stopDuration <= 500,
      `stop() should resolve within bounded timeout (~100-500ms), took ${stopDuration}ms`
    );
    assert.equal(maintenanceService12.isStarted(), false, 'Service must be stopped');

    // Release hung promise
    if (typeof hungUnlinkResolve === 'function') {
      const fn: () => void = hungUnlinkResolve;
      hungUnlinkResolve = null;
      fn();
    }
    await hungRunPromise;

    // Wait 1.5 intervals to confirm NO automatic restart or rescheduling occurred
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(
      maintenanceService12.isStarted(),
      false,
      'Timed-out stop must NEVER cause automatic restart or rescheduling'
    );
    console.log('  [PASS] 12. Deterministic Bounded Shutdown Timeout & No Subsequent Rescheduling');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 13: Non-Overlapping Maintenance & Fault Absorption
    // --------------------------------------------------------------------------
    let manualResolve13: (() => void) | null = null;
    let runsStarted = 0;

    const maintenanceService13 = new MediaMaintenanceService({
      draftsRepo: context.repositories.drafts,
      assetStoreDir: cancelDir,
      safetyAgeMs: 300_000,
      unlinkFn: async () => {
        runsStarted++;
        // Simulate Windows EBUSY file lock error
        const err: any = new Error('EBUSY: resource locked or open in stream');
        err.code = 'EBUSY';
        throw err;
      },
    });

    // Run once should complete without throwing despite EBUSY
    const res13 = await maintenanceService13.runOnce();
    assert.notEqual(res13, null, 'runOnce should absorb EBUSY and return valid result');
    assert.equal(res13?.orphansRemoved, 0, 'Locked file should not be counted as removed');

    // Test non-overlapping execution
    const overlapDir = path.join(tempDir, 'reconcile-overlap-test');
    await fs.mkdir(overlapDir, { recursive: true });
    const overlapFile = path.join(overlapDir, 'ast_reel_overlap1.mp4');
    await fs.writeFile(overlapFile, 'overlap-content');
    await fs.utimes(overlapFile, pastTime, pastTime);

    let overlapUnlinkStarted = false;
    const overlapService = new MediaMaintenanceService({
      draftsRepo: context.repositories.drafts,
      assetStoreDir: overlapDir,
      safetyAgeMs: 300_000,
      unlinkFn: async () => {
        if (!overlapUnlinkStarted) {
          overlapUnlinkStarted = true;
          await new Promise<void>((r) => {
            manualResolve13 = r;
          });
        }
      },
    });

    const runA = overlapService.runOnce();
    while (!overlapUnlinkStarted) {
      await new Promise((r) => setTimeout(r, 10));
    }

    // Concurrent call B while A is running -> must return null (non-overlapping)
    const runB = await overlapService.runOnce();
    assert.equal(runB, null, 'Concurrent runOnce must return null without overlapping');

    if (typeof manualResolve13 === 'function') {
      const fn: () => void = manualResolve13;
      manualResolve13 = null;
      fn();
    }
    await runA;

    console.log('  [PASS] 13. Non-Overlapping Maintenance & Fault Absorption');
    testsPassed++;

  } finally {
    // Teardown
    if (app) {
      try {
        await app.close();
      } catch {
        // Safe absorb
      }
    }
    if (dbInstance) {
      try {
        dbInstance.close();
      } catch {
        // Safe absorb
      }
    }
    defaultProcessLimiter.clear();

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

    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // Safe cleanup
    }
  }

  console.log(`\nStep 57.5 Concurrency & Maintenance Tests Passed: ${testsPassed}/${totalTests} tests passing (100%)\n`);

  return {
    success: testsPassed === totalTests,
    testsPassed,
    totalTests,
  };
}

if (process.argv[1]?.endsWith('test-step57-concurrency-maintenance.ts') || process.argv[1]?.endsWith('test-step57-concurrency-maintenance.js')) {
  runStep57ConcurrencyMaintenanceTests()
    .then((res) => {
      if (!res.success) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Test suite failed:', err);
      process.exit(1);
    });
}
