import assert from 'node:assert/strict';
import {
  VideoEdlV1Schema,
  framesToMs,
  msToFrames,
  framesToSecondsFixed,
  convertSourceFramesToProjectFrames,
  normalizeRationalFps,
} from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoProjectRepository,
  SqliteVideoEditingJobRepository,
  SqliteMediaAssetRepository,
  SqliteVideoEdlRepository,
  SqliteVideoRenderOutputRepository,
  VideoEdlRevisionConflictError,
  VideoEdlAssetValidationError,
  VideoRenderOutputFencedError,
  WorkspaceStorageQuotaExceededError,
} from './index.js';

export async function runVideoEditingV1M51Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 12;

  console.log('\nRunning AI Video Editing V1 Milestone 5.1 EDL Schema, Migration 64, Quota & Recovery Tests...\n');

  let nowMs = Date.parse('2026-11-26T14:00:00.000Z');
  const clock = () => new Date(nowMs).toISOString();

  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  // 1. Migration 64 user_version & tables
  {
    const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    assert.ok(ver.user_version >= 64, `Expected user_version >= 64, got ${ver.user_version}`);
    const tables = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('video_project_edls', 'video_render_outputs');")
      .all() as Array<{ name: string }>;
    assert.equal(tables.length, 2);
    testsPassed++;
  }

  // 2. Integer/BigInt rational timeline math (zero float drift, cross-FPS conversion)
  {
    assert.deepEqual(normalizeRationalFps(60000, 2002), { fpsNum: 30000, fpsDen: 1001 });
    assert.equal(framesToMs(30, 30, 1), 1000);
    assert.equal(framesToMs(45, 30, 1), 1500);
    assert.equal(msToFrames(1500, 30, 1), 45);
    assert.equal(framesToSecondsFixed(45, 30, 1), '1.500000');
    assert.equal(framesToSecondsFixed(30, 24, 1), '1.250000');
    // 24fps source (48 frames = 2s) -> 30fps project (60 frames)
    assert.equal(convertSourceFramesToProjectFrames(48, 24, 1, 30, 1), 60);
    // VFR ms timebase (1000/1): 2500ms -> 75 frames at 30fps
    assert.equal(convertSourceFramesToProjectFrames(2500, 1000, 1, 30, 1), 75);
    testsPassed++;
  }

  const projectRepo = new SqliteVideoProjectRepository(db, { clock });
  const jobRepo = new SqliteVideoEditingJobRepository(db, { clock });
  const assetRepo = new SqliteMediaAssetRepository(db, { clock });
  const edlRepo = new SqliteVideoEdlRepository(db, { clock });
  const outputRepo = new SqliteVideoRenderOutputRepository(db, { clock });

  const project = await projectRepo.createProject({
    workspaceId: 'default',
    title: 'M5.1 Test Project',
    createdBy: 'human_operator',
  });

  // Helper to create & validate an asset
  async function createValidatedAsset(idSuffix: string, kind: 'VIDEO' | 'AUDIO', sizeBytes: number) {
    const init = await assetRepo.initiateUpload({
      workspaceId: 'default',
      mediaKind: kind,
      originalFilename: `src_${idSuffix}.${kind === 'VIDEO' ? 'mp4' : 'mp3'}`,
      declaredMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
      expectedSizeBytes: sizeBytes,
      idempotencyKey: `idem_m51_${idSuffix}`,
      requestHash: `hash_m51_${idSuffix}`,
      createdBy: 'human_operator',
    });
    const claim = await assetRepo.claimUploadPut({
      assetId: init.asset.id,
      workspaceId: 'default',
      writerInstanceId: 'boot_m51',
      uploadAttemptToken: `tok_${idSuffix}`,
      actorSubject: 'human_operator',
    });
    await assetRepo.completeUploadPut({
      assetId: init.asset.id,
      workspaceId: 'default',
      uploadAttemptToken: `tok_${idSuffix}`,
      expectedUploadVersion: claim.uploadVersion,
      actualSizeBytes: sizeBytes,
      sha256Hex: 'a'.repeat(64),
      detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
      actorSubject: 'human_operator',
    });
    await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'human_operator');
    const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'validator');
    assert.ok(val);
    return assetRepo.finishValidationSuccess({
      assetId: init.asset.id,
      workspaceId: 'default',
      validationEpoch: val.validationEpoch,
      detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
      metadata: {
        containerFormat: kind === 'VIDEO' ? 'mp4' : 'mp3',
        mediaKind: kind,
        durationMs: 10_000,
        width: kind === 'VIDEO' ? 1080 : undefined,
        height: kind === 'VIDEO' ? 1920 : undefined,
        fps: kind === 'VIDEO' ? 30 : undefined,
        videoCodec: kind === 'VIDEO' ? 'h264' : undefined,
        audioCodec: 'aac',
        audioChannels: 2,
        sampleRate: 48000,
        sizeBytes,
        sha256Hex: 'a'.repeat(64),
      },
      actorSubject: 'validator',
    });
  }

  const clipA = await createValidatedAsset('clipA', 'VIDEO', 10_000);
  const clipB = await createValidatedAsset('clipB', 'VIDEO', 12_000);
  const bgm = await createValidatedAsset('bgm', 'AUDIO', 5_000);
  await assetRepo.linkAssetToProject({ videoProjectId: project.id, assetId: clipA.id, workspaceId: 'default', role: 'SOURCE', sortOrder: 0 });
  await assetRepo.linkAssetToProject({ videoProjectId: project.id, assetId: clipB.id, workspaceId: 'default', role: 'SOURCE', sortOrder: 1 });
  await assetRepo.linkAssetToProject({ videoProjectId: project.id, assetId: bgm.id, workspaceId: 'default', role: 'AUDIO_TRACK', sortOrder: 2 });

  const validEdl1 = VideoEdlV1Schema.parse({
    schemaVersion: '1.0',
    projectId: project.id,
    workspaceId: 'default',
    edlRevision: 1,
    profile: 'REEL_9_16',
    canvas: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1, sar: '1:1' },
    safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
    videoClips: [
      {
        id: 'clip_1',
        assetId: clipA.id,
        sourceInFrame: 0,
        sourceOutFrame: 90,
        sourceFpsNum: 30,
        sourceFpsDen: 1,
        timelineStartFrame: 0,
        timelineEndFrame: 90,
        scaleMode: 'COVER_CENTER',
        padColorHex: '#000000',
        transitionIn: { type: 'NONE', durationFrames: 0 },
        clipVolume: 1,
      },
      {
        id: 'clip_2',
        assetId: clipB.id,
        sourceInFrame: 0,
        sourceOutFrame: 90,
        sourceFpsNum: 30,
        sourceFpsDen: 1,
        timelineStartFrame: 75,
        timelineEndFrame: 165,
        scaleMode: 'CONTAIN_PAD',
        padColorHex: '#111827',
        transitionIn: { type: 'CROSSFADE', durationFrames: 15 },
        clipVolume: 0.8,
      },
    ],
    audioTracks: [
      {
        id: 'aud_1',
        trackKind: 'BACKGROUND_MUSIC',
        assetId: bgm.id,
        sourceInFrame: 0,
        sourceOutFrame: 165,
        sourceFpsNum: 30,
        sourceFpsDen: 1,
        timelineStartFrame: 0,
        timelineEndFrame: 165,
        gain: 0.3,
        fadeInFrames: 15,
        fadeOutFrames: 15,
        ducking: { enabled: true, duckGain: 0.2 },
      },
    ],
    subtitles: {
      enabled: true,
      source: {
        kind: 'INLINE_CUES',
        cues: [{ id: 'cue_1', startFrame: 0, endFrame: 60, text: 'Hello Infloura' }],
      },
    },
  });

  // 3. EDL invalid cases rejected by Zod
  {
    // Gap between clips
    const badGap = VideoEdlV1Schema.safeParse({
      ...validEdl1,
      videoClips: [
        validEdl1.videoClips[0],
        { ...validEdl1.videoClips[1]!, transitionIn: { type: 'NONE', durationFrames: 0 }, timelineStartFrame: 100, timelineEndFrame: 190 },
      ],
    });
    assert.equal(badGap.success, false);

    // Crossfade longer than clip
    const badFade = VideoEdlV1Schema.safeParse({
      ...validEdl1,
      videoClips: [
        validEdl1.videoClips[0],
        { ...validEdl1.videoClips[1]!, timelineStartFrame: 0, timelineEndFrame: 90, transitionIn: { type: 'CROSSFADE', durationFrames: 90 } },
      ],
    });
    assert.equal(badFade.success, false);
    testsPassed++;
  }

  // 4. Save EDL revision 1, optimistic concurrency conflict, and revision 2
  {
    const rev1 = await edlRepo.saveRevision({
      videoProjectId: project.id,
      workspaceId: 'default',
      edl: validEdl1,
      expectedRevision: 0,
      createdBy: 'human_operator',
    });
    assert.equal(rev1.revision, 1);
    assert.equal(rev1.isCurrent, true);

    await assert.rejects(
      () =>
        edlRepo.saveRevision({
          videoProjectId: project.id,
          workspaceId: 'default',
          edl: { ...validEdl1, edlRevision: 2 },
          expectedRevision: 0,
          createdBy: 'human_operator',
        }),
      VideoEdlRevisionConflictError
    );

    const rev2 = await edlRepo.saveRevision({
      videoProjectId: project.id,
      workspaceId: 'default',
      edl: { ...validEdl1, edlRevision: 2 },
      expectedRevision: 1,
      createdBy: 'human_operator',
    });
    assert.equal(rev2.revision, 2);
    assert.equal(rev2.isCurrent, true);

    const allRevs = await edlRepo.listRevisions(project.id, 'default');
    assert.equal(allRevs.length, 2);
    assert.equal(allRevs[1]!.isCurrent, false);
    testsPassed++;
  }

  // 5. EDL revision immutability triggers
  {
    assert.throws(() => {
      db.sqlite.prepare("UPDATE video_project_edls SET edl_json = '{}' WHERE revision = 1;").run();
    }, /VIDEO_PROJECT_EDL_REVISIONS_ARE_IMMUTABLE/);
    assert.throws(() => {
      db.sqlite.prepare('DELETE FROM video_project_edls WHERE revision = 1;').run();
    }, /VIDEO_PROJECT_EDL_REVISIONS_CANNOT_BE_DELETED/);
    testsPassed++;
  }

  // 6. Rejects unlinked asset reference in EDL
  {
    const unlinked = await createValidatedAsset('unlinked', 'VIDEO', 4_000);
    await assert.rejects(
      () =>
        edlRepo.saveRevision({
          videoProjectId: project.id,
          workspaceId: 'default',
          edl: {
            ...validEdl1,
            edlRevision: 3,
            videoClips: [{ ...validEdl1.videoClips[0]!, assetId: unlinked.id }],
          },
          expectedRevision: 2,
          createdBy: 'human_operator',
        }),
      VideoEdlAssetValidationError
    );
    testsPassed++;
  }

  // 7-9. Render output reservation, commit, lease fencing & combined quota parity
  await projectRepo.transitionToReady(project.id, 'default', project.version);
  await jobRepo.enqueueJob({
    videoProjectId: project.id,
    workspaceId: 'default',
    idempotencyKey: 'idem_m51_job_01',
    requestHash: 'hash_m51_job_01',
  });
  const claimedJob = await jobRepo.claimNextDueJob('worker_m51', 60_000);
  assert.ok(claimedJob);

  let outputId = '';
  {
    const staged = await outputRepo.reserveStagingOutput({
      videoProjectId: project.id,
      videoEditingJobId: claimedJob.id,
      workspaceId: 'default',
      edlRevision: 2,
      compilerVersion: '1.0.0',
      compilerPlanHash: 'b'.repeat(64),
      leaseEpoch: claimedJob.leaseEpoch,
      attemptNumber: claimedJob.totalAttempts,
      estimatedBytes: 50_000,
      stagingKey: '.tmp/default/render_1.mp4.part',
      storageKey: `workspaces/default/renders/${project.id}/${claimedJob.id}/output.mp4`,
    });
    outputId = staged.id;
    assert.equal(staged.status, 'STAGING');

    const parityStaging = await assetRepo.getWorkspaceQuotaAggregateParity('default');
    assert.equal(parityStaging.inParity, true);
    assert.equal(parityStaging.sumReservedBytes, 50_000);

    // Wrong leaseEpoch fenced
    await assert.rejects(
      () =>
        outputRepo.commitRenderOutput({
          outputId: staged.id,
          workspaceId: 'default',
          videoEditingJobId: claimedJob.id,
          expectedLeaseEpoch: claimedJob.leaseEpoch + 1,
          fileSizeBytes: 42_000,
          sha256Hex: 'c'.repeat(64),
          durationMs: 5500,
          width: 1080,
          height: 1920,
          fps: 30,
          videoCodec: 'h264',
          audioCodec: 'aac',
        }),
      VideoRenderOutputFencedError
    );

    // Commit with valid leaseEpoch
    const committed = await outputRepo.commitRenderOutput({
      outputId: staged.id,
      workspaceId: 'default',
      videoEditingJobId: claimedJob.id,
      expectedLeaseEpoch: claimedJob.leaseEpoch,
      fileSizeBytes: 42_000,
      sha256Hex: 'c'.repeat(64),
      durationMs: 5500,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    assert.equal(committed.status, 'COMMITTED');
    assert.equal(committed.quotaUsedBytes, 42_000);

    const parityCommitted = await assetRepo.getWorkspaceQuotaAggregateParity('default');
    assert.equal(parityCommitted.inParity, true);
    assert.equal(parityCommitted.sumReservedBytes, 0);
    assert.equal(parityCommitted.sumUsedBytes, 10_000 + 12_000 + 5_000 + 4_000 + 42_000);
    testsPassed += 3;
  }

  // 10. Output deletion & idempotent quota release
  {
    const delReq = await outputRepo.requestDeleteOutput(outputId, 'default');
    assert.equal(delReq.purgeRequired, true);
    const purged = await outputRepo.finalizePurgeAndReleaseQuota({
      outputId,
      workspaceId: 'default',
      physicalAbsenceVerified: true,
    });
    assert.equal(purged.status, 'DELETED');
    assert.equal(purged.quotaUsedBytes, 0);

    const delReplay = await outputRepo.requestDeleteOutput(outputId, 'default');
    assert.equal(delReplay.alreadyDeleted, true);
    const parityAfter = await assetRepo.getWorkspaceQuotaAggregateParity('default');
    assert.equal(parityAfter.inParity, true);
    assert.equal(parityAfter.sumUsedBytes, 10_000 + 12_000 + 5_000 + 4_000);
    testsPassed++;
  }

  // 11. Staging quota exceeded fails closed
  {
    await assert.rejects(
      () =>
        outputRepo.reserveStagingOutput({
          videoProjectId: project.id,
          videoEditingJobId: claimedJob.id,
          workspaceId: 'default',
          edlRevision: 2,
          compilerVersion: '1.0.0',
          compilerPlanHash: 'd'.repeat(64),
          leaseEpoch: claimedJob.leaseEpoch + 1,
          attemptNumber: 2,
          estimatedBytes: 500_000_000,
          stagingKey: '.tmp/default/huge.part',
          storageKey: 'workspaces/default/renders/huge.mp4',
        }),
      WorkspaceStorageQuotaExceededError
    );
    testsPassed++;
  }

  // 12. listValidationRecoveryCandidates recovers VALIDATION_PENDING & expired VALIDATING only
  {
    const pend = await assetRepo.initiateUpload({
      workspaceId: 'default',
      mediaKind: 'VIDEO',
      originalFilename: 'pend_rec.mp4',
      declaredMimeType: 'video/mp4',
      expectedSizeBytes: 1000,
      idempotencyKey: 'idem_m51_valrec_1',
      requestHash: 'hash_m51_valrec_1',
      createdBy: 'human_operator',
    });
    const c1 = await assetRepo.claimUploadPut({
      assetId: pend.asset.id,
      workspaceId: 'default',
      writerInstanceId: 'boot_m51',
      uploadAttemptToken: 'tok_vr1',
      actorSubject: 'human_operator',
    });
    await assetRepo.completeUploadPut({
      assetId: pend.asset.id,
      workspaceId: 'default',
      uploadAttemptToken: 'tok_vr1',
      expectedUploadVersion: c1.uploadVersion,
      actualSizeBytes: 1000,
      sha256Hex: 'e'.repeat(64),
      detectedMimeType: 'video/mp4',
      actorSubject: 'human_operator',
    });
    await assetRepo.transitionCompletedToValidationPending(pend.asset.id, 'default', 'human_operator');

    const expVal = await assetRepo.initiateUpload({
      workspaceId: 'default',
      mediaKind: 'VIDEO',
      originalFilename: 'exp_val.mp4',
      declaredMimeType: 'video/mp4',
      expectedSizeBytes: 1000,
      idempotencyKey: 'idem_m51_valrec_2',
      requestHash: 'hash_m51_valrec_2',
      createdBy: 'human_operator',
    });
    const c2 = await assetRepo.claimUploadPut({
      assetId: expVal.asset.id,
      workspaceId: 'default',
      writerInstanceId: 'boot_m51',
      uploadAttemptToken: 'tok_vr2',
      actorSubject: 'human_operator',
    });
    await assetRepo.completeUploadPut({
      assetId: expVal.asset.id,
      workspaceId: 'default',
      uploadAttemptToken: 'tok_vr2',
      expectedUploadVersion: c2.uploadVersion,
      actualSizeBytes: 1000,
      sha256Hex: 'f'.repeat(64),
      detectedMimeType: 'video/mp4',
      actorSubject: 'human_operator',
    });
    await assetRepo.transitionCompletedToValidationPending(expVal.asset.id, 'default', 'human_operator');
    await assetRepo.claimForValidation(expVal.asset.id, 'default', 'crashed_worker', { leaseDurationMs: 1000 });

    nowMs += 5000; // expire expVal's validation lease
    const candidates = await assetRepo.listValidationRecoveryCandidates(50);
    const ids = candidates.map((c) => c.id);
    assert.ok(ids.includes(pend.asset.id));
    assert.ok(ids.includes(expVal.asset.id));
    testsPassed++;
  }

  db.close();
  console.log(`\nAI Video Editing V1 M5.1 Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m5-1.ts')) {
  runVideoEditingV1M51Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
