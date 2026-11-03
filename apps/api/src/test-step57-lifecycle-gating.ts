import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import type { DatabaseInstance } from '@infloura/database';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import {
  createApplicationContext,
  MockTextToSpeechProvider,
  MediaMaintenanceService,
  createSyntheticMp4Buffer,
  ExecutionGateway,
  UnapprovedActionError,
  type IVideoRenderer,
  type VideoRenderInput,
  type VideoRenderResult,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import { RenderConcurrencyLimiter } from './routes/v1/content-drafts.js';

export interface Step57LifecycleGatingResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
}

/**
 * Step 57.6: Reel Render Lifecycle Gating & Approval Invalidation Hardening Test Suite
 *
 * Verifies:
 * 1. Permitted Status (DRAFT): Renders successfully and transitions to PENDING_APPROVAL.
 * 2. Permitted Status (REJECTED): Re-renders successfully and resets status to PENDING_APPROVAL.
 * 3. Immutable State (PUBLISHED): Pre-render fast-fail with HTTP 409 INVALID_DRAFT_STATUS.
 * 4. Immutable State (EXECUTING): Pre-render fast-fail with HTTP 409 INVALID_DRAFT_STATUS.
 * 5. Terminal State (CANCELLED): Pre-render fast-fail with HTTP 400 INVALID_DRAFT_STATUS.
 * 6. Signed Approval Protection (APPROVED): Pre-render fast-fail with HTTP 409 DRAFT_ALREADY_APPROVED.
 * 7. Render-vs-Approval Concurrency Race: Atomic SAVEPOINT rollback, unlinks candidate, returns 409.
 * 8. Render-vs-Execution Concurrency Race: Atomic SAVEPOINT rollback, preserves EXECUTING, unlinks candidate.
 * 9. Approval Status Invalidation: In-place transition of PENDING & APPROVED to EXPIRED with audit log.
 * 10. Execution Gateway Rejection on Expired Approval: Fail-closed dispatch rejection.
 * 11. Non-Blocking Startup Orphan Sweep: Synchronous <50ms start() followed by background crash orphan cleanup.
 * 12. Startup Sweep Invariant Protection: Indefinite preservation of referenced, active, and fresh assets.
 */
export async function runStep57LifecycleGatingTests(): Promise<Step57LifecycleGatingResult> {
  console.log('\nRunning Step 57.6: Reel Render Lifecycle Gating & Approval Hardening Suite...\n');

  let testsPassed = 0;
  const totalTests = 12;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-step57-6-gating-'));
  const dbPath = path.join(tempDir, 'step57-6-gating.db');
  const managedMediaDir = path.join(tempDir, 'managed-reels');
  await fs.mkdir(managedMediaDir, { recursive: true });

  let dbInstance!: DatabaseInstance;
  let app: any;

  try {
    dbInstance = createDatabaseClient({ dbPath, wal: true });
    initializeSchema(dbInstance);

    const context = createApplicationContext({ dbInstance });
    const config = loadConfig({
      PORT: 3000,
      HOST: '127.0.0.1',
      INFLOURA_DB_PATH: dbPath,
      LOG_LEVEL: 'silent',
      NODE_ENV: 'test',
    });

    const authHeaders = {
      'x-dev-subject': 'lifecycle_gating_operator',
      'x-dev-scopes': '*',
    };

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

    const testLimiter = new RenderConcurrencyLimiter(1);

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
          path.join(managedMediaDir, `ast_reel_mock_${Date.now()}.mp4`);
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
    // Test 1: Permitted Status (DRAFT)
    // --------------------------------------------------------------------------
    const draft1 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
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
    const updatedDraft1 = await context.repositories.drafts.getById(draft1.id);
    assert.equal(updatedDraft1?.status, 'PENDING_APPROVAL', 'Draft status must transition to PENDING_APPROVAL');
    assert.equal(testLimiter.getActiveCount(), 0, 'Limiter should have 0 active slots after render completes');
    console.log('  [PASS] 1. Permitted Status (DRAFT)');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 2: Permitted Status (REJECTED)
    // --------------------------------------------------------------------------
    const draft2 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'REJECTED',
      hook: { hookText: 'Hook 2' },
      body: 'Body text for draft 2 render test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft2_init',
    });

    const res2 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft2.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res2.statusCode, 200, `Expected HTTP 200, got ${res2.statusCode}`);
    const body2 = JSON.parse(res2.body);
    assert.equal(body2.success, true);
    assert.ok(body2.data.mediaAsset, 'Draft 2 should have mediaAsset attached');
    const updatedDraft2 = await context.repositories.drafts.getById(draft2.id);
    assert.equal(updatedDraft2?.status, 'PENDING_APPROVAL', 'Draft status must transition to PENDING_APPROVAL from REJECTED');
    assert.equal(testLimiter.getActiveCount(), 0, 'Limiter should have 0 active slots');
    console.log('  [PASS] 2. Permitted Status (REJECTED)');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 3: Immutable State (PUBLISHED)
    // --------------------------------------------------------------------------
    const draft3 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PUBLISHED',
      hook: { hookText: 'Hook 3' },
      body: 'Body text for draft 3 render test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft3_init',
    });

    const res3 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft3.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res3.statusCode, 409, `Expected HTTP 409, got ${res3.statusCode}`);
    const body3 = JSON.parse(res3.body);
    assert.equal(body3.error.code, 'INVALID_DRAFT_STATUS');
    assert.ok(body3.error.message.includes('Draft is immutable'));
    const draft3After = await context.repositories.drafts.getById(draft3.id);
    assert.equal(draft3After?.status, 'PUBLISHED', 'Draft status must remain untouched');
    assert.ok(!draft3After?.mediaAsset, 'Media asset must not be attached');
    assert.equal(testLimiter.getActiveCount(), 0, 'Limiter slot must be released');
    console.log('  [PASS] 3. Immutable State (PUBLISHED)');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 4: Immutable State (EXECUTING)
    // --------------------------------------------------------------------------
    const draft4 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'EXECUTING',
      hook: { hookText: 'Hook 4' },
      body: 'Body text for draft 4 render test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft4_init',
    });

    const res4 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft4.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res4.statusCode, 409, `Expected HTTP 409, got ${res4.statusCode}`);
    const body4 = JSON.parse(res4.body);
    assert.equal(body4.error.code, 'INVALID_DRAFT_STATUS');
    const draft4After = await context.repositories.drafts.getById(draft4.id);
    assert.equal(draft4After?.status, 'EXECUTING', 'Draft status must remain untouched');
    assert.ok(!draft4After?.mediaAsset, 'Media asset must not be attached');
    assert.equal(testLimiter.getActiveCount(), 0, 'Limiter slot must be released');
    console.log('  [PASS] 4. Immutable State (EXECUTING)');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 5: Terminal State (CANCELLED)
    // --------------------------------------------------------------------------
    const draft5 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'CANCELLED',
      hook: { hookText: 'Hook 5' },
      body: 'Body text for draft 5 render test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft5_init',
    });

    const res5 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft5.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res5.statusCode, 400, `Expected HTTP 400, got ${res5.statusCode}`);
    const body5 = JSON.parse(res5.body);
    assert.equal(body5.error.code, 'INVALID_DRAFT_STATUS');
    assert.ok(body5.error.message.includes('cancelled'));
    const draft5After = await context.repositories.drafts.getById(draft5.id);
    assert.equal(draft5After?.status, 'CANCELLED');
    assert.ok(!draft5After?.mediaAsset);
    assert.equal(testLimiter.getActiveCount(), 0);
    console.log('  [PASS] 5. Terminal State (CANCELLED)');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 6: Signed Approval Protection (APPROVED)
    // --------------------------------------------------------------------------
    const draft6 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'APPROVED',
      hook: { hookText: 'Hook 6' },
      body: 'Body text for draft 6 render test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft6_init',
    });

    const res6 = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft6.id}/render-reel`,
      headers: authHeaders,
    });

    assert.equal(res6.statusCode, 409, `Expected HTTP 409, got ${res6.statusCode}`);
    const body6 = JSON.parse(res6.body);
    assert.equal(body6.error.code, 'DRAFT_ALREADY_APPROVED');
    assert.ok(body6.error.message.includes('already approved'));
    const draft6After = await context.repositories.drafts.getById(draft6.id);
    assert.equal(draft6After?.status, 'APPROVED');
    assert.ok(!draft6After?.mediaAsset);
    assert.equal(testLimiter.getActiveCount(), 0);
    console.log('  [PASS] 6. Signed Approval Protection (APPROVED)');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 7: Render-vs-Approval Concurrency Race
    // --------------------------------------------------------------------------
    const draft7 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
      hook: { hookText: 'Hook 7' },
      body: 'Body text for draft 7 render test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft7_init',
    });

    gateBlocked = true;
    const render7Promise = app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft7.id}/render-reel`,
      headers: authHeaders,
    });

    await new Promise((r) => setTimeout(r, 50));
    assert.equal(testLimiter.isDraftActive(draft7.id), true, 'Draft 7 should be active in limiter');

    // Concurrently approve draft in DB while render is paused in-flight
    dbInstance.sqlite
      .prepare('UPDATE content_drafts SET status = ?, updated_at = ? WHERE id = ?')
      .run('APPROVED', new Date().toISOString(), draft7.id);

    await context.repositories.approvals.create({
      draftId: draft7.id,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: draft7.id, version: 1 },
      payloadHash: 'hash_draft7_init',
      status: 'APPROVED',
      approvedBy: 'human_operator_review',
      approvedAt: new Date().toISOString(),
    });

    // Unblock gate
    gateBlocked = false;
    if (typeof gatePromiseResolve === 'function') {
      const fn: () => void = gatePromiseResolve;
      gatePromiseResolve = null;
      fn();
    }

    const res7 = await render7Promise;
    assert.equal(res7.statusCode, 409, `Expected HTTP 409 conflict, got ${res7.statusCode}`);
    const body7 = JSON.parse(res7.body);
    assert.equal(body7.error.code, 'RENDER_IN_PROGRESS');

    const draft7After = await context.repositories.drafts.getById(draft7.id);
    assert.equal(draft7After?.status, 'APPROVED', 'Draft must remain APPROVED');
    assert.equal(draft7After?.payloadHash, 'hash_draft7_init', 'Draft payload hash must not change');
    assert.ok(!draft7After?.mediaAsset, 'Uncommitted mediaAsset must NOT be attached to draft');

    // Confirm candidate file unlinked immediately
    const diskFiles7 = await fs.readdir(managedMediaDir);
    const draft7Files = diskFiles7.filter((f) => f.includes(draft7.id));
    assert.equal(draft7Files.length, 0, 'Uncommitted candidate MP4 must be deleted immediately from disk');
    assert.equal(testLimiter.getActiveCount(), 0, 'Slot must be released');
    console.log('  [PASS] 7. Render-vs-Approval Concurrency Race');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 8: Render-vs-Execution Concurrency Race
    // --------------------------------------------------------------------------
    const draft8 = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
      hook: { hookText: 'Hook 8' },
      body: 'Body text for draft 8 render test.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft8_init',
    });

    gateBlocked = true;
    const render8Promise = app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft8.id}/render-reel`,
      headers: authHeaders,
    });

    await new Promise((r) => setTimeout(r, 50));
    assert.equal(testLimiter.isDraftActive(draft8.id), true);

    // Concurrently transition draft to EXECUTING
    dbInstance.sqlite
      .prepare('UPDATE content_drafts SET status = ?, updated_at = ? WHERE id = ?')
      .run('EXECUTING', new Date().toISOString(), draft8.id);

    gateBlocked = false;
    if (typeof gatePromiseResolve === 'function') {
      const fn: () => void = gatePromiseResolve;
      gatePromiseResolve = null;
      fn();
    }

    const res8 = await render8Promise;
    assert.equal(res8.statusCode, 409, `Expected HTTP 409 conflict, got ${res8.statusCode}`);

    const draft8After = await context.repositories.drafts.getById(draft8.id);
    assert.equal(draft8After?.status, 'EXECUTING', 'Draft must remain EXECUTING');
    assert.ok(!draft8After?.mediaAsset);

    const diskFiles8 = await fs.readdir(managedMediaDir);
    const draft8Files = diskFiles8.filter((f) => f.includes(draft8.id));
    assert.equal(draft8Files.length, 0, 'Candidate file must be unlinked');
    assert.equal(testLimiter.getActiveCount(), 0);
    console.log('  [PASS] 8. Render-vs-Execution Concurrency Race');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 9: Approval Status Invalidation
    // --------------------------------------------------------------------------
    const draft9A = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 9A' },
      body: 'Body text for draft 9A.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft9a_init',
    });

    const appr9A = await context.repositories.approvals.create({
      draftId: draft9A.id,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: draft9A.id, version: 1 },
      payloadHash: 'hash_draft9a_init',
      status: 'PENDING',
    });

    const res9A = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft9A.id}/render-reel`,
      headers: authHeaders,
    });
    assert.equal(res9A.statusCode, 200);

    const appr9AAfter = await context.repositories.approvals.getById(appr9A.id);
    assert.equal(appr9AAfter?.status, 'EXPIRED', 'PENDING approval request must be EXPIRED upon new render');

    const history9A = await context.repositories.approvals.getAuditHistory(appr9A.id);
    const expireEntry9A = history9A.find((h) => h.newStatus === 'EXPIRED');
    assert.ok(expireEntry9A, 'Audit history must contain EXPIRED transition entry');
    assert.equal(expireEntry9A.previousStatus, 'PENDING');

    const draft9B = await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook 9B' },
      body: 'Body text for draft 9B.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft9b_init',
    });

    const appr9B = await context.repositories.approvals.create({
      draftId: draft9B.id,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: draft9B.id, version: 1 },
      payloadHash: 'hash_draft9b_init',
      status: 'APPROVED',
      approvedBy: 'human_operator_prior',
      approvedAt: new Date().toISOString(),
    });

    const res9B = await app.inject({
      method: 'POST',
      url: `/v1/content-drafts/${draft9B.id}/render-reel`,
      headers: authHeaders,
    });
    assert.equal(res9B.statusCode, 200);

    const appr9BAfter = await context.repositories.approvals.getById(appr9B.id);
    assert.equal(appr9BAfter?.status, 'EXPIRED', 'Conflicting APPROVED approval request must be EXPIRED upon new render');

    const history9B = await context.repositories.approvals.getAuditHistory(appr9B.id);
    const expireEntry9B = history9B.find((h) => h.newStatus === 'EXPIRED');
    assert.ok(expireEntry9B, 'Audit history must contain EXPIRED transition entry for prior approval');
    assert.equal(expireEntry9B.previousStatus, 'APPROVED');

    console.log('  [PASS] 9. Approval Status Invalidation');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 10: Execution Gateway Rejection on Expired Approval
    // --------------------------------------------------------------------------
    const gateway = new ExecutionGateway(
      context.repositories.approvals,
      context.repositories.outbox
    );

    let caughtError: any = null;
    try {
      await gateway.enqueueAction({
        approvalId: appr9A.id,
        actionType: 'PUBLISH_SOCIAL_POST',
        channel: 'INSTAGRAM',
        contentId: draft9A.id,
        contentVersion: 1,
      });
    } catch (err: any) {
      caughtError = err;
    }

    assert.ok(caughtError, 'ExecutionGateway must reject execution with an expired approval request');
    assert.ok(
      caughtError instanceof UnapprovedActionError,
      `Expected UnapprovedActionError, got ${caughtError?.constructor?.name}`
    );
    assert.ok(
      caughtError.message.includes('EXPIRED'),
      `Expected error message to mention EXPIRED, got "${caughtError.message}"`
    );
    console.log('  [PASS] 10. Execution Gateway Rejection on Expired Approval');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 11: Non-Blocking Startup Orphan Sweep
    // --------------------------------------------------------------------------
    const maintenanceDir = path.join(tempDir, 'maintenance_test_dir');
    await fs.mkdir(maintenanceDir, { recursive: true });

    const orphanPath = path.join(maintenanceDir, 'ast_reel_crash_orphan_step57_6.mp4');
    await fs.writeFile(orphanPath, createSyntheticMp4Buffer({ durationSeconds: 2 }));

    const pastDate = new Date(Date.now() - 400_000);
    await fs.utimes(orphanPath, pastDate, pastDate);

    const maintenanceService = new MediaMaintenanceService({
      draftsRepo: context.repositories.drafts,
      assetStoreDir: maintenanceDir,
      safetyAgeMs: 300_000,
      sweepOnStartup: true,
      intervalMs: 86_400_000,
    });

    const startTs = Date.now();
    maintenanceService.start();
    const durationMs = Date.now() - startTs;

    assert.ok(
      durationMs < 50,
      `service.start() must return synchronously without blocking (took ${durationMs}ms)`
    );

    // Wait for async sweep to run and complete
    let orphanCleaned = false;
    for (let i = 0; i < 25; i++) {
      const exists = await fs.stat(orphanPath).catch(() => null);
      if (!exists) {
        orphanCleaned = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    assert.equal(orphanCleaned, true, 'Crash orphan must be removed by startup sweep');

    await maintenanceService.stop();
    console.log('  [PASS] 11. Non-Blocking Startup Orphan Sweep');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 12: Startup Sweep Invariant Protection
    // --------------------------------------------------------------------------
    const invariantDir = path.join(tempDir, 'invariant_test_dir');
    await fs.mkdir(invariantDir, { recursive: true });

    const fileAName = 'ast_reel_db_referenced_asset.mp4';
    const fileAPath = path.join(invariantDir, fileAName);
    await fs.writeFile(fileAPath, createSyntheticMp4Buffer({ durationSeconds: 2 }));
    await fs.utimes(fileAPath, pastDate, pastDate);

    await context.repositories.drafts.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Hook Ref' },
      body: 'Body text',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_ref_init',
      mediaAsset: {
        assetId: 'ast_reel_step57_6_ref',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: fileAPath,
        localPreviewUrl: `/v1/media/reels/${fileAName}`,
        publicMediaUrl: null,
        durationSeconds: 2,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: 'dummy_hash_ref',
        safeZone: { topMarginPx: 220, bottomMarginPx: 410, leftMarginPx: 80, rightMarginPx: 80 },
        fileSizeBytes: 1000,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        isMock: false,
      },
    });

    const fileBName = 'ast_reel_draft_active_inflight_candidate.mp4';
    const fileBPath = path.join(invariantDir, fileBName);
    await fs.writeFile(fileBPath, createSyntheticMp4Buffer({ durationSeconds: 2 }));
    await fs.utimes(fileBPath, pastDate, pastDate);

    const fileCName = 'ast_reel_fresh_orphan.mp4';
    const fileCPath = path.join(invariantDir, fileCName);
    await fs.writeFile(fileCPath, createSyntheticMp4Buffer({ durationSeconds: 2 }));
    const freshDate = new Date(Date.now() - 10_000);
    await fs.utimes(fileCPath, freshDate, freshDate);

    const fileDName = 'ast_reel_old_orphan.mp4';
    const fileDPath = path.join(invariantDir, fileDName);
    await fs.writeFile(fileDPath, createSyntheticMp4Buffer({ durationSeconds: 2 }));
    await fs.utimes(fileDPath, pastDate, pastDate);

    const invariantService = new MediaMaintenanceService({
      draftsRepo: context.repositories.drafts,
      assetStoreDir: invariantDir,
      safetyAgeMs: 300_000,
      activeDraftIds: () => new Set(['draft_active_inflight']),
      sweepOnStartup: true,
      intervalMs: 86_400_000,
    });

    invariantService.start();

    // Wait for sweep to complete unlinking File D
    let oldOrphanCleaned = false;
    for (let i = 0; i < 25; i++) {
      const exists = await fs.stat(fileDPath).catch(() => null);
      if (!exists) {
        oldOrphanCleaned = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    assert.ok(await fs.stat(fileAPath).catch(() => null), 'DB-referenced asset must be preserved indefinitely');
    assert.ok(await fs.stat(fileBPath).catch(() => null), 'Active in-flight candidate must be protected');
    assert.ok(await fs.stat(fileCPath).catch(() => null), 'Fresh candidate under safetyAgeMs must be preserved');
    assert.equal(oldOrphanCleaned, true, 'Old unreferenced orphan must be swept');

    await invariantService.stop();
    console.log('  [PASS] 12. Startup Sweep Invariant Protection');
    testsPassed++;
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
    if (dbInstance) {
      try {
        dbInstance.close();
      } catch {}
    }
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }

  return {
    success: testsPassed === totalTests,
    testsPassed,
    totalTests,
  };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-step57-lifecycle-gating.ts')) {
  runStep57LifecycleGatingTests()
    .then((res) => {
      if (!res.success) {
        console.error(`\nFAILED: Only ${res.testsPassed}/${res.totalTests} tests passed.`);
        process.exit(1);
      }
      console.log(`\nALL STEP 57.6 TESTS PASSED: ${res.testsPassed}/${res.totalTests}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('\nFATAL ERROR in Step 57.6 test suite:', err);
      process.exit(1);
    });
}
