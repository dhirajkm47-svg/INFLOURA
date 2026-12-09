import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  DEFAULT_WORKSPACE_MAX_CONCURRENT_UPLOADS,
  DEFAULT_WORKSPACE_STORAGE_MAX_BYTES,
  isLegalMediaAssetStateCombination,
} from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteContentDraftRepository,
  SqliteWorkspaceMembershipRepository,
  SqliteVideoProjectRepository,
  SqliteVideoEditingJobRepository,
  SqliteMediaAssetRepository,
  MissingWorkspaceQuotaError,
  WorkspaceStorageQuotaExceededError,
  WorkspaceConcurrentUploadsExceededError,
  MediaAssetIdempotencyConflictError,
  MediaAssetStateConflictError,
  UploadAttemptFencedError,
  ValidationLeaseFencedError,
  MediaAssetDeletionBlockedError,
  type DatabaseInstance,
} from './index.js';

async function assertParity(repo: SqliteMediaAssetRepository, workspaceId: string) {
  const parity = await repo.getWorkspaceQuotaAggregateParity(workspaceId);
  assert.equal(
    parity.inParity,
    true,
    `Quota parity mismatch for "${workspaceId}": ${JSON.stringify(parity)}`
  );
  return parity;
}

export async function runVideoEditingV1M41DbTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 16;

  console.log('\nRunning AI Video Editing V1 M4.1 Database, Quota, Fencing & Lifecycle Tests...\n');

  let nowMs = Date.parse('2026-11-26T12:00:00.000Z');
  const clock = () => new Date(nowMs).toISOString();
  const advanceMs = (ms: number) => {
    nowMs += ms;
  };

  // 1. Fresh Migration 62 sets user_version=62 and seeds default workspace quota
  const db: DatabaseInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);
  const repo = new SqliteMediaAssetRepository(db, { clock });
  const membershipRepo = new SqliteWorkspaceMembershipRepository(db, { clock });
  const projectRepo = new SqliteVideoProjectRepository(db, { clock });
  const jobRepo = new SqliteVideoEditingJobRepository(db, { clock });

  {
    const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    assert.ok(ver.user_version >= 62);
    const fk = db.sqlite.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    assert.equal(fk.foreign_keys, 1);

    const defaultQuota = await repo.getWorkspaceQuota('default');
    assert.ok(defaultQuota !== null);
    assert.equal(defaultQuota!.maxTotalBytes, DEFAULT_WORKSPACE_STORAGE_MAX_BYTES);
    assert.equal(defaultQuota!.maxConcurrentUploads, DEFAULT_WORKSPACE_MAX_CONCURRENT_UPLOADS);
    assert.equal(defaultQuota!.usedBytes, 0);
    assert.equal(defaultQuota!.reservedBytes, 0);
    assert.equal(defaultQuota!.activeUploads, 0);
    await assertParity(repo, 'default');
    testsPassed++;
    console.log('  [PASS] 1. Fresh Migration 62 sets user_version=62 and default quota row');
  }

  // 2. Existing v61 DB backfill for pre-existing workspaces and NULL-draft preservation
  {
    const existingDb = createDatabaseClient({ dbPath: ':memory:', wal: false });
    const utcNow = '2026-11-26T00:00:00.000Z';
    existingDb.exec(`
      CREATE TABLE IF NOT EXISTS workspace_memberships (
        workspace_id TEXT NOT NULL,
        principal_subject TEXT NOT NULL,
        role TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, principal_subject)
      );
      CREATE TABLE IF NOT EXISTS video_projects (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        content_draft_id TEXT,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        version INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (id, workspace_id)
      );
      PRAGMA user_version = 61;
    `);
    existingDb.sqlite
      .prepare(
        `INSERT INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
         VALUES ('ws_preexisting', 'op_1', 'OPERATOR', 1, ?, ?);`
      )
      .run(utcNow, utcNow);
    existingDb.sqlite
      .prepare(
        `INSERT INTO video_projects (id, workspace_id, title, status, version, created_by, created_at, updated_at)
         VALUES ('vproj_pre', 'ws_proj_only', 'Pre-Migration Project', 'DRAFT', 1, 'op_1', ?, ?);`
      )
      .run(utcNow, utcNow);

    initializeSchema(existingDb, {
      defaultWorkspaceMaxTotalBytes: 1_000_000,
      defaultWorkspaceMaxConcurrentUploads: 3,
    });
    const migratedVer = existingDb.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    assert.ok(migratedVer.user_version >= 62);

    const existingRepo = new SqliteMediaAssetRepository(existingDb, { clock });
    const qPre = await existingRepo.getWorkspaceQuota('ws_preexisting');
    const qProj = await existingRepo.getWorkspaceQuota('ws_proj_only');
    const qDef = await existingRepo.getWorkspaceQuota('default');
    assert.equal(qPre?.maxTotalBytes, 1_000_000);
    assert.equal(qProj?.maxConcurrentUploads, 3);
    assert.equal(qDef?.maxTotalBytes, 1_000_000);

    // Custom quota updates preserved on idempotent re-run
    await existingRepo.setWorkspaceQuotaLimits({
      workspaceId: 'ws_preexisting',
      maxTotalBytes: 2_500_000,
      maxConcurrentUploads: 4,
    });
    initializeSchema(existingDb, { defaultWorkspaceMaxTotalBytes: 1_000_000 });
    const qPreAfter = await existingRepo.getWorkspaceQuota('ws_preexisting');
    assert.equal(qPreAfter?.maxTotalBytes, 2_500_000);

    const legacyDraftRepo = new SqliteContentDraftRepository(existingDb.db);
    const nullDraft = await legacyDraftRepo.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
      hook: { hookText: 'Legacy Pre-M4' },
      body: 'Body',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_pre_m4',
    });
    assert.equal(nullDraft.workspaceId, null);
    existingDb.close();

    testsPassed++;
    console.log('  [PASS] 2. Existing v61 DB backfills existing workspaces idempotently & preserves custom limits');
  }

  // 3. New workspace membership creation transactionally initializes quota row
  {
    await membershipRepo.upsertMembership({
      workspaceId: 'ws_alpha',
      principalSubject: 'op_alpha',
      role: 'OPERATOR',
      isActive: true,
    });
    const qAlpha = await repo.getWorkspaceQuota('ws_alpha');
    assert.ok(qAlpha !== null);
    assert.equal(qAlpha!.maxTotalBytes, DEFAULT_WORKSPACE_STORAGE_MAX_BYTES);

    await repo.setWorkspaceQuotaLimits({
      workspaceId: 'ws_alpha',
      maxTotalBytes: 1_000,
      maxConcurrentUploads: 2,
    });
    // Upserting second member keeps existing custom quota limits intact
    await membershipRepo.upsertMembership({
      workspaceId: 'ws_alpha',
      principalSubject: 'viewer_alpha',
      role: 'VIEWER',
      isActive: true,
    });
    const qAlphaAfter = await repo.getWorkspaceQuota('ws_alpha');
    assert.equal(qAlphaAfter?.maxTotalBytes, 1_000);
    await assertParity(repo, 'ws_alpha');

    testsPassed++;
    console.log('  [PASS] 3. New workspace membership transactionally creates finite quota row');
  }

  // 4. Missing quota row fails closed (repository + direct SQL FK)
  {
    await assert.rejects(
      () =>
        repo.initiateUpload({
          workspaceId: 'ws_uninitialized',
          mediaKind: 'VIDEO',
          originalFilename: 'clip.mp4',
          declaredMimeType: 'video/mp4',
          expectedSizeBytes: 100,
          idempotencyKey: 'idem_missing_quota_1',
          requestHash: 'hash_missing_1',
          createdBy: 'op_x',
        }),
      (err: unknown) => err instanceof MissingWorkspaceQuotaError
    );

    const now = clock();
    assert.throws(() =>
      db.sqlite
        .prepare(
          `INSERT INTO media_assets (
             id, workspace_id, status, storage_state, media_kind, original_filename, declared_mime_type,
             expected_size_bytes, quota_reserved_bytes, quota_used_bytes, upload_slot_held,
             idempotency_key, request_hash, upload_version, upload_expires_at, created_by, created_at, updated_at
           ) VALUES ('mast_fk_fail', 'ws_uninitialized', 'UPLOAD_INITIATED', 'NONE', 'VIDEO', 'a.mp4', 'video/mp4',
             100, 100, 0, 0, 'idem_fk_fail_1', 'h1', 1, ?, 'op', ?, ?);`
        )
        .run(now, now, now)
    );

    testsPassed++;
    console.log('  [PASS] 4. Missing quota row fails closed in repository and SQL FK');
  }

  // 5. Atomic quota reservation, concurrent initiations, and idempotency replay/conflict
  {
    const init1 = await repo.initiateUpload({
      workspaceId: 'ws_alpha',
      mediaKind: 'VIDEO',
      originalFilename: 'a.mp4',
      declaredMimeType: 'video/mp4',
      expectedSizeBytes: 400,
      idempotencyKey: 'idem_alpha_001',
      requestHash: 'hash_alpha_1',
      createdBy: 'op_alpha',
    });
    assert.equal(init1.idempotentReplay, false);
    assert.equal(init1.quota.reservedBytes, 400);

    // Replay returns existing asset WITHOUT double-reserving quota
    const replay = await repo.initiateUpload({
      workspaceId: 'ws_alpha',
      mediaKind: 'VIDEO',
      originalFilename: 'a.mp4',
      declaredMimeType: 'video/mp4',
      expectedSizeBytes: 400,
      idempotencyKey: 'idem_alpha_001',
      requestHash: 'hash_alpha_1',
      createdBy: 'op_alpha',
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.asset.id, init1.asset.id);
    assert.equal(replay.quota.reservedBytes, 400);

    // Payload conflict on same idempotencyKey -> error
    await assert.rejects(
      () =>
        repo.initiateUpload({
          workspaceId: 'ws_alpha',
          mediaKind: 'VIDEO',
          originalFilename: 'a.mp4',
          declaredMimeType: 'video/mp4',
          expectedSizeBytes: 400,
          idempotencyKey: 'idem_alpha_001',
          requestHash: 'hash_DIFFERENT',
          createdBy: 'op_alpha',
        }),
      (err: unknown) => err instanceof MediaAssetIdempotencyConflictError
    );

    // Concurrent initiation race for 350 bytes each (600 remaining out of 1000 -> at most 1 wins)
    const [rA, rB] = await Promise.allSettled([
      repo.initiateUpload({
        workspaceId: 'ws_alpha',
        mediaKind: 'VIDEO',
        originalFilename: 'b.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: 350,
        idempotencyKey: 'idem_alpha_race_a',
        requestHash: 'hash_race_a',
        createdBy: 'op_alpha',
      }),
      repo.initiateUpload({
        workspaceId: 'ws_alpha',
        mediaKind: 'VIDEO',
        originalFilename: 'c.mp4',
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: 350,
        idempotencyKey: 'idem_alpha_race_b',
        requestHash: 'hash_race_b',
        createdBy: 'op_alpha',
      }),
    ]);
    const fulfilled = [rA, rB].filter((r) => r.status === 'fulfilled');
    const rejected = [rA, rB].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok((rejected[0] as PromiseRejectedResult).reason instanceof WorkspaceStorageQuotaExceededError);
    await assertParity(repo, 'ws_alpha');

    testsPassed++;
    console.log('  [PASS] 5. Atomic quota reservation, concurrent headroom guard & idempotency verified');
  }

  // 6-7. Provisional writer registration, concurrent upload slots, & tx failure cleanup
  let alphaFirstId = '';
  let alphaFirstToken = '';
  let alphaFirstVer = 0;
  {
    const assets = await repo.listByWorkspace('ws_alpha');
    assert.equal(assets.length, 2);
    alphaFirstId = assets.find((a) => a.expectedSizeBytes === 400)!.id; // a.mp4 (400 bytes)
    const secondId = assets.find((a) => a.expectedSizeBytes === 350)!.id; // winner of race (350 bytes)

    // Create 3rd small asset (250 bytes -> total 1000/1000!)
    const third = await repo.initiateUpload({
      workspaceId: 'ws_alpha',
      mediaKind: 'IMAGE',
      originalFilename: 'img.png',
      declaredMimeType: 'image/png',
      expectedSizeBytes: 250,
      idempotencyKey: 'idem_alpha_img_1',
      requestHash: 'hash_img_1',
      createdBy: 'op_alpha',
    });

    // Provisional in-memory writer registry simulator
    const registry = new Map<string, { assetId: string; version?: number; stagingKey?: string }>();
    const makeRegKey = (id: string, tok: string) => `${id}:${tok}`;

    // Claim 1: synchronous binding via onClaimedInTx before SQLite releases write lock
    const tok1 = crypto.randomUUID();
    registry.set(makeRegKey(alphaFirstId, tok1), { assetId: alphaFirstId });
    const c1 = await repo.claimUploadPut(
      {
        assetId: alphaFirstId,
        workspaceId: 'ws_alpha',
        writerInstanceId: 'boot_1',
        uploadAttemptToken: tok1,
        actorSubject: 'op_alpha',
      },
      {
        onClaimedInTx: (claimed) => {
          const entry = registry.get(makeRegKey(alphaFirstId, tok1))!;
          entry.version = claimed.uploadVersion;
          entry.stagingKey = claimed.stagingKey;
        },
      }
    );
    alphaFirstToken = tok1;
    alphaFirstVer = c1.uploadVersion;
    assert.equal(c1.asset.activeWriterVersion, 2);
    assert.equal(c1.asset.uploadSlotHeld, 1);
    assert.equal(registry.get(makeRegKey(alphaFirstId, tok1))?.version, 2);

    // Simultaneous second claim on same asset -> rejected (not UPLOAD_INITIATED)
    await assert.rejects(
      () =>
        repo.claimUploadPut({
          assetId: alphaFirstId,
          workspaceId: 'ws_alpha',
          writerInstanceId: 'boot_1',
          uploadAttemptToken: crypto.randomUUID(),
          actorSubject: 'op_alpha',
        }),
      (err: unknown) => err instanceof MediaAssetStateConflictError
    );

    // Claim 2 reaches max_concurrent_uploads=2
    const c2 = await repo.claimUploadPut({
      assetId: secondId,
      workspaceId: 'ws_alpha',
      writerInstanceId: 'boot_1',
      uploadAttemptToken: crypto.randomUUID(),
      actorSubject: 'op_alpha',
    });
    assert.equal(c2.uploadVersion, 2);

    // Claim 3 hits max_concurrent_uploads=2: provisional entry cleaned in catch & tx rolls back!
    const tok3 = crypto.randomUUID();
    registry.set(makeRegKey(third.asset.id, tok3), { assetId: third.asset.id });
    await assert.rejects(
      () =>
        repo.claimUploadPut(
          {
            assetId: third.asset.id,
            workspaceId: 'ws_alpha',
            writerInstanceId: 'boot_1',
            uploadAttemptToken: tok3,
            actorSubject: 'op_alpha',
          },
          {
            onClaimedInTx: () => {
              // unreachable because UPDATE quotas throws WorkspaceConcurrentUploadsExceededError
              throw new Error('Should not invoke onClaimedInTx when quota slot fails');
            },
          }
        ),
      (err: unknown) => err instanceof WorkspaceConcurrentUploadsExceededError
    ).catch((err) => {
      throw err;
    });
    registry.delete(makeRegKey(third.asset.id, tok3));
    const thirdRow = await repo.getByIdInWorkspace(third.asset.id, 'ws_alpha');
    assert.equal(thirdRow?.status, 'UPLOAD_INITIATED');
    assert.equal(thirdRow?.uploadSlotHeld, 0);
    await assertParity(repo, 'ws_alpha');

    testsPassed += 2;
    console.log('  [PASS] 6-7. Upload slot cap, sync provisional binding & failed claim rollback verified');
  }

  // 8. Capacity formula (no double-counting reservation at 100% quota!) + image validation
  {
    const completed1 = await repo.completeUploadPut({
      assetId: alphaFirstId,
      workspaceId: 'ws_alpha',
      uploadAttemptToken: alphaFirstToken,
      expectedUploadVersion: alphaFirstVer,
      actualSizeBytes: 400,
      sha256Hex: 'a'.repeat(64),
      detectedMimeType: 'video/mp4',
      actorSubject: 'op_alpha',
    });
    assert.equal(completed1.status, 'UPLOAD_COMPLETED');
    assert.equal(completed1.storageState, 'COMMITTED');
    assert.equal(completed1.quotaReservedBytes, 0);
    assert.equal(completed1.quotaUsedBytes, 400);
    assert.equal(completed1.uploadSlotHeld, 0);
    assert.equal(completed1.activeWriterVersion, null);

    // Now test image claim + complete exceeding max_total_bytes (450 instead of reserved 250 -> 400+350+450=1200 > 1000)
    const assets = await repo.listByWorkspace('ws_alpha');
    const imgAsset = assets.find((a) => a.mediaKind === 'IMAGE')!;
    const imgTok = crypto.randomUUID();
    const imgClaim = await repo.claimUploadPut({
      assetId: imgAsset.id,
      workspaceId: 'ws_alpha',
      writerInstanceId: 'boot_1',
      uploadAttemptToken: imgTok,
      actorSubject: 'op_alpha',
    });

    await assert.rejects(
      () =>
        repo.completeUploadPut({
          assetId: imgAsset.id,
          workspaceId: 'ws_alpha',
          uploadAttemptToken: imgTok,
          expectedUploadVersion: imgClaim.uploadVersion,
          actualSizeBytes: 251, // workspace is at exact 1000/1000! 400 used + 600 reserved - 250 + 251 = 1001 > 1000
          sha256Hex: 'b'.repeat(64),
          detectedMimeType: 'image/png',
          actorSubject: 'op_alpha',
        }),
      (err: unknown) => err instanceof WorkspaceStorageQuotaExceededError
    );

    // Exact 250 bytes passes without double-counting 250! (400 + 600 - 250 + 250 = 1000 <= 1000)
    const imgDone = await repo.completeUploadPut({
      assetId: imgAsset.id,
      workspaceId: 'ws_alpha',
      uploadAttemptToken: imgTok,
      expectedUploadVersion: imgClaim.uploadVersion,
      actualSizeBytes: 250,
      sha256Hex: 'b'.repeat(64),
      detectedMimeType: 'image/png',
      actorSubject: 'op_alpha',
    });
    assert.equal(imgDone.quotaUsedBytes, 250);

    const imgVal = await repo.markCompletedImageValidated({
      assetId: imgAsset.id,
      workspaceId: 'ws_alpha',
      detectedMimeType: 'image/png',
      metadata: {
        containerFormat: 'png',
        mediaKind: 'IMAGE',
        width: 1080,
        height: 1920,
        sizeBytes: 250,
        sha256Hex: 'b'.repeat(64),
      },
      actorSubject: 'op_alpha',
    });
    assert.equal(imgVal.status, 'VALIDATED');
    await assertParity(repo, 'ws_alpha');

    testsPassed++;
    console.log('  [PASS] 8. Exact net capacity formula avoids double-counting at 100% quota & image validation');
  }

  // 9. Upload attempt fencing & preserving original activeWriterVersion on expiry
  {
    const assets = await repo.listByWorkspace('ws_alpha');
    const staleCandidate = assets.find((a) => a.status === 'UPLOAD_IN_PROGRESS')!;
    const originalToken = staleCandidate.uploadAttemptToken!;
    const preFenceVer = staleCandidate.uploadVersion; // 2
    assert.equal(staleCandidate.activeWriterVersion, preFenceVer);

    // Advance clock past 15-min upload TTL
    advanceMs(16 * 60_000);
    const fenced = await repo.fenceExpiredUpload(staleCandidate.id, 'ws_alpha', 'expiry_reconciler');
    assert.ok(fenced !== null);
    assert.equal(fenced!.preFenceUploadVersion, preFenceVer);
    assert.equal(fenced!.uploadAttemptToken, originalToken);
    assert.equal(fenced!.slotReleased, true);
    // DB bumped upload_version (2 -> 3) YET preserved activeWriterVersion=2, stagingKey, storageKey, & reservedBytes=350!
    assert.equal(fenced!.asset.status, 'EXPIRED');
    assert.equal(fenced!.asset.storageState, 'DELETION_PENDING');
    assert.equal(fenced!.asset.uploadVersion, preFenceVer + 1);
    assert.equal(fenced!.asset.activeWriterVersion, preFenceVer);
    assert.equal(fenced!.asset.quotaReservedBytes, 350);
    assert.equal(fenced!.asset.uploadSlotHeld, 0);

    // Stale writer (with original v2 or even guessing v3) is fenced!
    await assert.rejects(
      () =>
        repo.completeUploadPut({
          assetId: staleCandidate.id,
          workspaceId: 'ws_alpha',
          uploadAttemptToken: originalToken,
          expectedUploadVersion: preFenceVer,
          actualSizeBytes: 350,
          sha256Hex: 'c'.repeat(64),
          actorSubject: 'op_alpha',
        }),
      (err: unknown) => err instanceof UploadAttemptFencedError
    );
    await assert.rejects(
      () =>
        repo.completeUploadPut({
          assetId: staleCandidate.id,
          workspaceId: 'ws_alpha',
          uploadAttemptToken: originalToken,
          expectedUploadVersion: fenced!.asset.uploadVersion,
          actualSizeBytes: 350,
          sha256Hex: 'c'.repeat(64),
          actorSubject: 'op_alpha',
        }),
      (err: unknown) => err instanceof UploadAttemptFencedError
    );

    // Finalize purge fails without verified physical absence
    await assert.rejects(
      () =>
        repo.finalizePurgeAndReleaseQuota({
          assetId: staleCandidate.id,
          workspaceId: 'ws_alpha',
          actorSubject: 'expiry_reconciler',
          physicalAbsenceVerified: false,
        }),
      (err: unknown) => err instanceof MediaAssetStateConflictError
    );

    // Once verified absent -> releases 350 reserved_bytes once, keeping EXPIRED status
    const purgedExp = await repo.finalizePurgeAndReleaseQuota({
      assetId: staleCandidate.id,
      workspaceId: 'ws_alpha',
      actorSubject: 'expiry_reconciler',
      physicalAbsenceVerified: true,
    });
    assert.equal(purgedExp.status, 'EXPIRED');
    assert.equal(purgedExp.storageState, 'DELETED');
    assert.equal(purgedExp.quotaReservedBytes, 0);
    await assertParity(repo, 'ws_alpha');

    testsPassed++;
    console.log('  [PASS] 9. Expiry fencing preserves pre-fence writer version, locks quota until purge, blocks stale PUT');
  }

  // 10. Pre-commit PUT abort protocol fails closed without physicalAbsenceVerified & releases once
  {
    const abortInit = await repo.initiateUpload({
      workspaceId: 'ws_alpha',
      mediaKind: 'AUDIO',
      originalFilename: 'voice.wav',
      declaredMimeType: 'audio/wav',
      expectedSizeBytes: 200,
      idempotencyKey: 'idem_abort_audio_1',
      requestHash: 'hash_abort_1',
      createdBy: 'op_alpha',
    });
    const abTok = crypto.randomUUID();
    const abClaim = await repo.claimUploadPut({
      assetId: abortInit.asset.id,
      workspaceId: 'ws_alpha',
      writerInstanceId: 'boot_1',
      uploadAttemptToken: abTok,
      actorSubject: 'op_alpha',
    });

    await assert.rejects(
      () =>
        repo.abortUploadPut({
          assetId: abortInit.asset.id,
          workspaceId: 'ws_alpha',
          uploadAttemptToken: abTok,
          expectedUploadVersion: abClaim.uploadVersion,
          reason: 'CLIENT_DISCONNECT',
          actorSubject: 'op_alpha',
          physicalAbsenceVerified: false,
        }),
      (err: unknown) => err instanceof MediaAssetStateConflictError
    );

    const aborted = await repo.abortUploadPut({
      assetId: abortInit.asset.id,
      workspaceId: 'ws_alpha',
      uploadAttemptToken: abTok,
      expectedUploadVersion: abClaim.uploadVersion,
      reason: 'CLIENT_DISCONNECT',
      actorSubject: 'op_alpha',
      physicalAbsenceVerified: true,
    });
    assert.equal(aborted.status, 'REJECTED');
    assert.equal(aborted.storageState, 'DELETED');
    assert.equal(aborted.quotaReservedBytes, 0);
    await assertParity(repo, 'ws_alpha');

    testsPassed++;
    console.log('  [PASS] 10. abortUploadPut fails closed on unverified absence and releases quota once');
  }

  // 11-12. Validation lease recovery, epoch fencing, post-commit rejection & rollback-safe quota purge
  {
    await repo.transitionCompletedToValidationPending(alphaFirstId, 'ws_alpha', 'system');
    const cVal1 = await repo.claimForValidation(alphaFirstId, 'ws_alpha', 'validator_1', {
      leaseDurationMs: 10_000,
      maxValidationAttempts: 2,
    });
    assert.ok(cVal1 !== null);
    assert.equal(cVal1!.validationEpoch, 1);

    // Expire validation lease & re-claim (epoch=2, attempt=2)
    advanceMs(15_000);
    const cVal2 = await repo.claimForValidation(alphaFirstId, 'ws_alpha', 'validator_2', {
      leaseDurationMs: 10_000,
      maxValidationAttempts: 2,
    });
    assert.ok(cVal2 !== null);
    assert.equal(cVal2!.validationEpoch, 2);

    // Stale epoch=1 fenced
    await assert.rejects(
      () =>
        repo.finishValidationFailure({
          assetId: alphaFirstId,
          workspaceId: 'ws_alpha',
          validationEpoch: 1,
          reason: 'STALE',
          retryable: false,
          maxValidationAttempts: 2,
          actorSubject: 'validator_1',
        }),
      (err: unknown) => err instanceof ValidationLeaseFencedError
    );

    // Exhaust attempt 2 -> REJECTED + DELETION_PENDING, keeping quotaUsedBytes = 400 charged!
    const rejectedAsset = await repo.finishValidationFailure({
      assetId: alphaFirstId,
      workspaceId: 'ws_alpha',
      validationEpoch: 2,
      reason: 'UNSUPPORTED_CODEC',
      retryable: false,
      maxValidationAttempts: 2,
      actorSubject: 'validator_2',
    });
    assert.equal(rejectedAsset.status, 'REJECTED');
    assert.equal(rejectedAsset.storageState, 'DELETION_PENDING');
    assert.equal(rejectedAsset.quotaUsedBytes, 400);
    const qBeforePurge = await repo.getWorkspaceQuota('ws_alpha');
    assert.equal(qBeforePurge?.usedBytes, 650); // 400 rejected (pending purge) + 250 validated image

    // Simulated crash in finalizePurgeAndReleaseQuota rolls back cleanly leaving quota locked!
    await assert.rejects(() =>
      repo.finalizePurgeAndReleaseQuota({
        assetId: alphaFirstId,
        workspaceId: 'ws_alpha',
        actorSubject: 'purge_reconciler',
        physicalAbsenceVerified: true,
        beforeQuotaReleaseHook: () => {
          throw new Error('Simulated crash prior to quota release');
        },
      })
    );
    const qAfterRollback = await repo.getWorkspaceQuota('ws_alpha');
    assert.equal(qAfterRollback?.usedBytes, 650);

    // Succeed purge & repeat purge call -> decrements 400 ONCE ONLY!
    const purgedRej = await repo.finalizePurgeAndReleaseQuota({
      assetId: alphaFirstId,
      workspaceId: 'ws_alpha',
      actorSubject: 'purge_reconciler',
      physicalAbsenceVerified: true,
    });
    assert.equal(purgedRej.status, 'REJECTED');
    assert.equal(purgedRej.storageState, 'DELETED');
    assert.equal(purgedRej.quotaUsedBytes, 0);

    await repo.finalizePurgeAndReleaseQuota({
      assetId: alphaFirstId,
      workspaceId: 'ws_alpha',
      actorSubject: 'purge_reconciler',
      physicalAbsenceVerified: true,
    });
    const qAfterPurge = await repo.getWorkspaceQuota('ws_alpha');
    assert.equal(qAfterPurge?.usedBytes, 250);
    await assertParity(repo, 'ws_alpha');

    testsPassed += 2;
    console.log('  [PASS] 11-12. Validation lease fencing, REJECTED quota hold, rollback safety & single release verified');
  }

  // 13. Idempotent DELETE across all states & active-job blocking guard
  {
    const assets = await repo.listByWorkspace('ws_alpha');
    const validImg = assets.find((a) => a.status === 'VALIDATED')!;
    const rejDeleted = assets.find((a) => a.status === 'REJECTED' && a.storageState === 'DELETED')!;
    const expDeleted = assets.find((a) => a.status === 'EXPIRED' && a.storageState === 'DELETED')!;

    // Link validated image to project with active render job -> DELETE blocked
    const proj = await projectRepo.createProject({
      workspaceId: 'ws_alpha',
      title: 'Alpha Project',
      createdBy: 'op_alpha',
    });
    await repo.linkAssetToProject({
      videoProjectId: proj.id,
      assetId: validImg.id,
      workspaceId: 'ws_alpha',
    });
    await projectRepo.transitionToReady(proj.id, 'ws_alpha', 1);
    const activeJob = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'ws_alpha',
      idempotencyKey: 'idem_proj_job_1',
      requestHash: 'h_proj_job_1',
    });
    await assert.rejects(
      () => repo.requestDeleteAsset(validImg.id, 'ws_alpha', 'op_alpha'),
      (err: unknown) => err instanceof MediaAssetDeletionBlockedError
    );

    // Cancel active job -> DELETE transitions VALIDATED+COMMITTED -> DELETION_REQUESTED+DELETION_PENDING
    await jobRepo.cancelJob(activeJob.job.id, 'ws_alpha', 'op_alpha');
    const del1 = await repo.requestDeleteAsset(validImg.id, 'ws_alpha', 'op_alpha');
    assert.equal(del1.asset.status, 'DELETION_REQUESTED');
    assert.equal(del1.asset.storageState, 'DELETION_PENDING');
    assert.equal(del1.purgeRequired, true);
    assert.equal((await repo.listAssetsByProject(proj.id, 'ws_alpha')).length, 0);

    // Repeated DELETE while DELETION_REQUESTED -> idempotent non-error retry
    const delRetry = await repo.requestDeleteAsset(validImg.id, 'ws_alpha', 'op_alpha');
    assert.equal(delRetry.asset.status, 'DELETION_REQUESTED');
    assert.equal(delRetry.purgeRequired, true);

    // Finalize purge -> DELETED + DELETED -> repeated DELETE returns alreadyDeleted=true cleanly
    const delDone = await repo.finalizePurgeAndReleaseQuota({
      assetId: validImg.id,
      workspaceId: 'ws_alpha',
      actorSubject: 'purge_worker',
      physicalAbsenceVerified: true,
    });
    assert.equal(delDone.status, 'DELETED');
    assert.equal(delDone.storageState, 'DELETED');
    const delRepeat = await repo.requestDeleteAsset(validImg.id, 'ws_alpha', 'op_alpha');
    assert.equal(delRepeat.alreadyDeleted, true);
    assert.equal(delRepeat.asset.status, 'DELETED');

    // REJECTED+DELETED & EXPIRED+DELETED -> DELETED+DELETED directly with 0 quota delta
    const delRej = await repo.requestDeleteAsset(rejDeleted.id, 'ws_alpha', 'op_alpha');
    const delExp = await repo.requestDeleteAsset(expDeleted.id, 'ws_alpha', 'op_alpha');
    assert.equal(delRej.asset.status, 'DELETED');
    assert.equal(delExp.asset.status, 'DELETED');
    assert.equal(delRej.purgeRequired, false);
    assert.equal(delExp.purgeRequired, false);
    await assertParity(repo, 'ws_alpha');

    testsPassed++;
    console.log('  [PASS] 13. Idempotent DELETE matrix & active-job protection verified');
  }

  // 14. CHECK constraints, project-link guards & DELETED/workspace immutability triggers
  {
    assert.equal(isLegalMediaAssetStateCombination('VALIDATED', 'NONE', 0, 100, 0), false);
    assert.equal(isLegalMediaAssetStateCombination('VALIDATED', 'COMMITTED', 0, 100, 0), true);

    const delAsset = (await repo.listByWorkspace('ws_alpha', 'DELETED'))[0]!;
    // Direct SQL cannot insert illegal (status, storage_state) combination
    assert.throws(() =>
      db.sqlite
        .prepare(
          `INSERT INTO media_assets (
             id, workspace_id, status, storage_state, media_kind, original_filename, declared_mime_type,
             expected_size_bytes, quota_reserved_bytes, quota_used_bytes, upload_slot_held,
             idempotency_key, request_hash, upload_version, upload_expires_at, created_by, created_at, updated_at
           ) VALUES ('mast_bad_chk', 'ws_alpha', 'VALIDATED', 'NONE', 'IMAGE', 'x.png', 'image/png',
             100, 0, 100, 0, 'idem_bad_chk_1', 'h', 1, ?, 'op', ?, ?);`
        )
        .run(clock(), clock(), clock())
    );

    // Resurrecting DELETED asset fails via trigger
    assert.throws(() =>
      db.sqlite
        .prepare(`UPDATE media_assets SET status = 'VALIDATED', storage_state = 'COMMITTED', quota_used_bytes = 5 WHERE id = ?;`)
        .run(delAsset.id)
    );

    // Mutating workspace_id fails via trigger
    assert.throws(() =>
      db.sqlite.prepare(`UPDATE media_assets SET workspace_id = 'default' WHERE id = ?;`).run(delAsset.id)
    );

    // Non-VALIDATED / cross-workspace link blocked by trigger & composite FK
    const proj = (await projectRepo.listByWorkspace('ws_alpha'))[0]!;
    assert.throws(() =>
      db.sqlite
        .prepare(
          `INSERT INTO video_project_assets (video_project_id, asset_id, workspace_id, role, sort_order, created_at)
           VALUES (?, ?, 'ws_alpha', 'SOURCE', 0, ?);`
        )
        .run(proj.id, delAsset.id, clock())
    );

    testsPassed++;
    console.log('  [PASS] 14. CHECK constraints, immutability triggers, and project-link guards verified');
  }

  // 15. Append-only media_asset_events immutability & tombstone retention
  {
    const assets = await repo.listByWorkspace('ws_alpha', 'DELETED');
    const target = assets[0]!;
    const eventsBefore = await repo.listEventsByAssetInWorkspace(target.id, 'ws_alpha');
    assert.ok(eventsBefore.length >= 3);

    // Updating or deleting events or hard-deleting media_assets blocked by triggers
    assert.throws(() =>
      db.sqlite.prepare(`UPDATE media_asset_events SET event_type = 'TAMPERED' WHERE id = ?;`).run(eventsBefore[0]!.id)
    );
    assert.throws(() =>
      db.sqlite.prepare(`DELETE FROM media_asset_events WHERE id = ?;`).run(eventsBefore[0]!.id)
    );
    assert.throws(() =>
      db.sqlite.prepare(`DELETE FROM media_assets WHERE id = ?;`).run(target.id)
    );

    const eventsAfter = await repo.listEventsByAssetInWorkspace(target.id, 'ws_alpha');
    assert.equal(eventsAfter.length, eventsBefore.length);
    // Cross-workspace event query returns empty
    assert.equal((await repo.listEventsByAssetInWorkspace(target.id, 'default')).length, 0);

    testsPassed++;
    console.log('  [PASS] 15. Append-only audit events, tombstone retention & workspace isolation verified');
  }

  // 16. Direct raw-SQL quota drift guard, PRAGMA foreign_key_check & clean shutdown
  {
    assert.throws(() =>
      db.sqlite
        .prepare(`UPDATE workspace_storage_quotas SET used_bytes = 999 WHERE workspace_id = 'ws_alpha';`)
        .run()
    );
    const fkViolations = db.sqlite.prepare('PRAGMA foreign_key_check').all();
    assert.equal(fkViolations.length, 0);
    await assertParity(repo, 'ws_alpha');
    await assertParity(repo, 'default');
    db.close();
    void advanceMs;

    testsPassed++;
    console.log('  [PASS] 16. Direct quota drift trigger blocked, PRAGMA foreign_key_check clean, DB closed');
  }

  console.log(`\nAI Video Editing V1 M4.1 DB Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (
  process.argv[1]?.endsWith('test-video-editing-v1-m4-1.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m4-1.js')
) {
  runVideoEditingV1M41DbTests()
    .then((res) => process.exit(res.success ? 0 : 1))
    .catch((err) => {
      console.error('AI Video Editing V1 M4.1 DB Tests failed:', err);
      process.exit(1);
    });
}
