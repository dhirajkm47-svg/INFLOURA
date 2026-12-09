import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteWorkspaceMembershipRepository,
  SqliteVideoProjectRepository,
  SqliteMediaAssetRepository,
} from '@infloura/database';
import {
  LocalFilesystemMediaObjectStore,
  ActiveUploadWriterRegistry,
  analyzeContentForPlanning,
  AssetIntelligenceService,
} from './index.js';

export async function runVideoEditingV1M64Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 6.4 Asset Intelligence & Matching Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m64-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  const memberRepo = new SqliteWorkspaceMembershipRepository(db);
  await memberRepo.upsertMembership({
    workspaceId: 'ws_other',
    principalSubject: 'human_operator',
    role: 'OPERATOR',
    isActive: true,
  });

  const projectRepo = new SqliteVideoProjectRepository(db);
  const assetRepo = new SqliteMediaAssetRepository(db);
  const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
  const writerRegistry = new ActiveUploadWriterRegistry();

  const proj = await projectRepo.createProject({
    workspaceId: 'default',
    title: 'M6.4 Match Project',
    createdBy: 'human_operator',
  });
  const otherProj = await projectRepo.createProject({
    workspaceId: 'ws_other',
    title: 'Other WS',
    createdBy: 'human_operator',
  });

  async function seedAsset(opts: {
    workspaceId: string;
    suffix: string;
    filename: string;
    kind: 'VIDEO' | 'IMAGE' | 'AUDIO';
    durationMs?: number;
    width?: number;
    height?: number;
    validate?: boolean;
    writeFile?: boolean;
    linkProject?: string;
  }) {
    const bytes = Buffer.from(`bytes_${opts.suffix}`);
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const init = await assetRepo.initiateUpload({
      workspaceId: opts.workspaceId,
      mediaKind: opts.kind,
      originalFilename: opts.filename,
      declaredMimeType: opts.kind === 'VIDEO' ? 'video/mp4' : opts.kind === 'AUDIO' ? 'audio/mpeg' : 'image/png',
      expectedSizeBytes: bytes.length,
      idempotencyKey: `idem_m64_${opts.suffix}`,
      requestHash: `hash_m64_${opts.suffix}`,
      createdBy: 'human_operator',
    });
    const claim = await assetRepo.claimUploadPut({
      assetId: init.asset.id,
      workspaceId: opts.workspaceId,
      writerInstanceId: writerRegistry.bootId,
      uploadAttemptToken: `tok_${opts.suffix}`,
      actorSubject: 'human_operator',
    });
    await store.putStreamToStaging({
      stagingKey: claim.stagingKey,
      stream: Readable.from(bytes),
      maxBytes: 100_000,
      expectedBytes: bytes.length,
    });
    if (opts.writeFile !== false) {
      await store.commitStagedObject({
        stagingKey: claim.stagingKey,
        storageKey: claim.storageKey,
        contentType: 'application/octet-stream',
        expectedSizeBytes: bytes.length,
      });
    }
    await assetRepo.completeUploadPut({
      assetId: init.asset.id,
      workspaceId: opts.workspaceId,
      uploadAttemptToken: `tok_${opts.suffix}`,
      expectedUploadVersion: claim.uploadVersion,
      actualSizeBytes: bytes.length,
      sha256Hex: sha,
      detectedMimeType: opts.kind === 'VIDEO' ? 'video/mp4' : opts.kind === 'AUDIO' ? 'audio/mpeg' : 'image/png',
      actorSubject: 'human_operator',
    });
    if (opts.validate === false) {
      return init.asset;
    }
    await assetRepo.transitionCompletedToValidationPending(init.asset.id, opts.workspaceId, 'human_operator');
    const val = await assetRepo.claimForValidation(init.asset.id, opts.workspaceId, 'validator');
    assert.ok(val);
    const fin = await assetRepo.finishValidationSuccess({
      assetId: init.asset.id,
      workspaceId: opts.workspaceId,
      validationEpoch: val.validationEpoch,
      detectedMimeType: opts.kind === 'VIDEO' ? 'video/mp4' : opts.kind === 'AUDIO' ? 'audio/mpeg' : 'image/png',
      metadata: {
        containerFormat: opts.kind === 'VIDEO' ? 'mp4' : opts.kind === 'AUDIO' ? 'mp3' : 'png',
        mediaKind: opts.kind,
        durationMs: opts.durationMs,
        width: opts.width,
        height: opts.height,
        fps: opts.kind === 'VIDEO' ? 30 : undefined,
        videoCodec: opts.kind === 'VIDEO' ? 'h264' : undefined,
        audioCodec: opts.kind !== 'IMAGE' ? 'aac' : undefined,
        audioChannels: opts.kind !== 'IMAGE' ? 2 : undefined,
        sampleRate: opts.kind !== 'IMAGE' ? 48000 : undefined,
        sizeBytes: bytes.length,
        sha256Hex: sha,
      },
      actorSubject: 'validator',
    });
    if (opts.linkProject) {
      await assetRepo.linkAssetToProject({
        videoProjectId: opts.linkProject,
        assetId: fin.id,
        workspaceId: opts.workspaceId,
        role: opts.kind === 'AUDIO' ? 'AUDIO_TRACK' : 'SOURCE',
        sortOrder: 0,
      });
    }
    return fin;
  }

  try {
    const goodPortrait = await seedAsset({
      workspaceId: 'default',
      suffix: 'portrait',
      filename: 'hook_product_demo.mp4',
      kind: 'VIDEO',
      durationMs: 12_000,
      width: 1080,
      height: 1920,
      linkProject: proj.id,
    });
    const landscapeClip = await seedAsset({
      workspaceId: 'default',
      suffix: 'landscape',
      filename: 'outro_wide.mp4',
      kind: 'VIDEO',
      durationMs: 12_000,
      width: 1920,
      height: 1080,
      linkProject: proj.id,
    });
    const shortClip = await seedAsset({
      workspaceId: 'default',
      suffix: 'short',
      filename: 'hook_tiny.mp4',
      kind: 'VIDEO',
      durationMs: 500, // shorter than 5s scene -> must be rejected for video duration
      width: 1080,
      height: 1920,
      linkProject: proj.id,
    });
    const unlinked = await seedAsset({
      workspaceId: 'default',
      suffix: 'unlinked',
      filename: 'hook_unlinked.mp4',
      kind: 'VIDEO',
      durationMs: 15_000,
      width: 1080,
      height: 1920,
    });
    const otherWsAsset = await seedAsset({
      workspaceId: 'ws_other',
      suffix: 'otherws',
      filename: 'hook_other_ws.mp4',
      kind: 'VIDEO',
      durationMs: 15_000,
      width: 1080,
      height: 1920,
      linkProject: otherProj.id,
    });
    const bgm = await seedAsset({
      workspaceId: 'default',
      suffix: 'bgm',
      filename: 'upbeat_bgm.mp3',
      kind: 'AUDIO',
      durationMs: 30_000,
      linkProject: proj.id,
    });

    const content = await analyzeContentForPlanning({
      profile: 'REEL_9_16',
      targetDurationMs: 10_000,
      brief: 'Product hook and outro CTA',
      script: 'Watch this hook demo! End with our outro CTA today!',
      maxAttempts: 3,
    });

    const matcher = new AssetIntelligenceService({ assetRepo, store });
    const res = await matcher.matchAssetsForProject({
      projectId: proj.id,
      workspaceId: 'default',
      profile: 'REEL_9_16',
      segments: content.segments,
      explicitAssetIds: [unlinked.id, otherWsAsset.id, 'ast_does_not_exist'],
    });

    // 1. Always explicitly labels metadata-only matching
    assert.equal(res.matchingBasis, 'VERIFIED_METADATA_ONLY');
    testsPassed++;

    // 2. Rejects unlinked, cross-workspace, and missing assets
    assert.ok(res.ineligibleAssets.some((i) => i.assetId === unlinked.id && i.reasons.includes('NOT_LINKED_TO_PROJECT')));
    assert.ok(res.ineligibleAssets.some((i) => i.assetId === otherWsAsset.id && i.reasons.includes('NOT_FOUND_OR_CROSS_WORKSPACE')));
    assert.ok(res.ineligibleAssets.some((i) => i.assetId === 'ast_does_not_exist'));
    testsPassed++;

    // 3. Rejects short clip (500ms < 5000ms) & selects portrait keyword-matched clip for scene 0
    assert.equal(res.segmentMatches[0]!.selectedAssetId, goodPortrait.id);
    assert.equal(res.segmentMatches[0]!.candidates.some((c) => c.assetId === shortClip.id), false);
    testsPassed++;

    // 4. Duplicate handling encourages second clip (outro_wide / landscapeClip) on scene 1, keeping determinism
    assert.equal(res.segmentMatches[1]!.selectedAssetId, landscapeClip.id);
    testsPassed++;

    // 5. Audio assets excluded from visual candidates, recommended as background audio instead
    assert.equal(res.segmentMatches[0]!.candidates.some((c) => c.assetId === bgm.id), false);
    assert.equal(res.recommendedBackgroundAudioAssetId, bgm.id);
    testsPassed++;

    // 6. Deterministic matching across repeated calls
    const res2 = await matcher.matchAssetsForProject({
      projectId: proj.id,
      workspaceId: 'default',
      profile: 'REEL_9_16',
      segments: content.segments,
    });
    assert.equal(res2.segmentMatches[0]!.selectedAssetId, res.segmentMatches[0]!.selectedAssetId);
    assert.equal(res2.segmentMatches[1]!.selectedAssetId, res.segmentMatches[1]!.selectedAssetId);
    testsPassed++;

    // 7-8. Physically missing file on disk fails eligibility even when DB row says VALIDATED
    const keyToDelete = goodPortrait.storageKey!;
    await store.delete(keyToDelete);
    const resAfterUnlink = await matcher.matchAssetsForProject({
      projectId: proj.id,
      workspaceId: 'default',
      profile: 'REEL_9_16',
      segments: content.segments,
    });
    assert.ok(resAfterUnlink.ineligibleAssets.some((i) => i.assetId === goodPortrait.id && i.reasons.includes('PHYSICAL_OBJECT_MISSING')));
    assert.notEqual(resAfterUnlink.segmentMatches[0]!.selectedAssetId, goodPortrait.id);
    testsPassed += 2;

    console.log(`\nAI Video Editing V1 M6.4 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    db.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m6-4.ts')) {
  runVideoEditingV1M64Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
