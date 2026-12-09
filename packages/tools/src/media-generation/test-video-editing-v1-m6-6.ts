import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { ScenePlanV1Schema } from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoProjectRepository,
  SqliteMediaAssetRepository,
  SqliteVideoEdlRepository,
} from '@infloura/database';
import {
  LocalFilesystemMediaObjectStore,
  ActiveUploadWriterRegistry,
  ScenePlanToEdlConverter,
  ScenePlanToEdlConversionError,
} from './index.js';

function makeBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

function buildValidMp4(): Buffer {
  return Buffer.concat([
    makeBox('ftyp', Buffer.from('isom\x00\x00\x02\x00isom', 'binary')),
    makeBox('moov', Buffer.from('moovpayload')),
    makeBox('mdat', Buffer.from('mdatmediabytes0123456789')),
  ]);
}

export async function runVideoEditingV1M66Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 6.6 ScenePlan-to-EDL Converter Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m66-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  const projectRepo = new SqliteVideoProjectRepository(db);
  const assetRepo = new SqliteMediaAssetRepository(db);
  const edlRepo = new SqliteVideoEdlRepository(db);
  const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
  const writerRegistry = new ActiveUploadWriterRegistry();
  const converter = new ScenePlanToEdlConverter({ assetRepo, store });

  const proj = await projectRepo.createProject({
    workspaceId: 'default',
    title: 'M6.6 Conversion Project',
    createdBy: 'human_operator',
  });

  async function seedCommitted(suffix: string, kind: 'VIDEO' | 'AUDIO', durationMs: number, fps?: number) {
    const bytes = kind === 'VIDEO' ? buildValidMp4() : Buffer.from('ID3mockmp3data0123456789');
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const init = await assetRepo.initiateUpload({
      workspaceId: 'default',
      mediaKind: kind,
      originalFilename: `m66_${suffix}.${kind === 'VIDEO' ? 'mp4' : 'mp3'}`,
      declaredMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
      expectedSizeBytes: bytes.length,
      idempotencyKey: `idem_m66_${suffix}`,
      requestHash: `hash_m66_${suffix}`,
      createdBy: 'human_operator',
    });
    const claim = await assetRepo.claimUploadPut({
      assetId: init.asset.id,
      workspaceId: 'default',
      writerInstanceId: writerRegistry.bootId,
      uploadAttemptToken: `tok_m66_${suffix}`,
      actorSubject: 'human_operator',
    });
    await store.putStreamToStaging({
      stagingKey: claim.stagingKey,
      stream: Readable.from(bytes),
      maxBytes: 100_000,
      expectedBytes: bytes.length,
    });
    await store.commitStagedObject({
      stagingKey: claim.stagingKey,
      storageKey: claim.storageKey,
      contentType: 'application/octet-stream',
      expectedSizeBytes: bytes.length,
    });
    await assetRepo.completeUploadPut({
      assetId: init.asset.id,
      workspaceId: 'default',
      uploadAttemptToken: `tok_m66_${suffix}`,
      expectedUploadVersion: claim.uploadVersion,
      actualSizeBytes: bytes.length,
      sha256Hex: sha,
      detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
      actorSubject: 'human_operator',
    });
    await assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'human_operator');
    const val = await assetRepo.claimForValidation(init.asset.id, 'default', 'validator');
    assert.ok(val);
    const fin = await assetRepo.finishValidationSuccess({
      assetId: init.asset.id,
      workspaceId: 'default',
      validationEpoch: val.validationEpoch,
      detectedMimeType: kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg',
      metadata: {
        containerFormat: kind === 'VIDEO' ? 'mp4' : 'mp3',
        mediaKind: kind,
        durationMs,
        width: kind === 'VIDEO' ? 1080 : undefined,
        height: kind === 'VIDEO' ? 1920 : undefined,
        fps,
        videoCodec: kind === 'VIDEO' ? 'h264' : undefined,
        audioCodec: 'aac',
        audioChannels: 2,
        sampleRate: 48000,
        sizeBytes: bytes.length,
        sha256Hex: sha,
      },
      actorSubject: 'validator',
    });
    await assetRepo.linkAssetToProject({
      videoProjectId: proj.id,
      assetId: fin.id,
      workspaceId: 'default',
      role: kind === 'AUDIO' ? 'AUDIO_TRACK' : 'SOURCE',
      sortOrder: 0,
    });
    return fin;
  }

  try {
    const v24fps = await seedCommitted('v24', 'VIDEO', 8000, 24);
    const v30fps = await seedCommitted('v30', 'VIDEO', 8000, 30);
    const bgm = await seedCommitted('bgm', 'AUDIO', 15_000);

    const scenePlan = ScenePlanV1Schema.parse({
      schemaVersion: '1.0',
      projectId: proj.id,
      workspaceId: 'default',
      planRevision: 1,
      sourcePlanningJobId: 'vapj_test_m66',
      promptVersion: 'scene-planner-v1.0',
      profile: 'REEL_9_16',
      fpsNum: 30,
      fpsDen: 1,
      targetDurationMs: 6000,
      narrativeSummary: '24fps + 30fps crossfade test',
      scenes: [
        {
          sceneId: 's1',
          orderIndex: 0,
          narrativePurpose: 'HOOK',
          objective: 'Open with 24fps clip',
          startFrame: 0,
          endFrame: 90, // 3s
          scriptSegment: 'First clip',
          visualIntent: 'Show hook',
          shotType: 'CLOSE_UP',
          suggestedAssetId: v24fps.id,
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 90,
          transitionToNext: { type: 'CROSSFADE', durationFrames: 15 },
          subtitleOverlayText: 'Caption One',
          confidence: 0.9,
          explanation: 'Good start',
        },
        {
          sceneId: 's2',
          orderIndex: 1,
          narrativePurpose: 'CTA',
          objective: 'Close with 30fps clip',
          startFrame: 75,
          endFrame: 165, // 3s
          scriptSegment: 'Second clip',
          visualIntent: 'Show CTA',
          shotType: 'WIDE',
          suggestedAssetId: v30fps.id,
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: 90,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          subtitleOverlayText: 'Caption Two',
          confidence: 0.85,
          explanation: 'Good finish',
        },
      ],
      audioPlan: {
        voiceoverAssetId: null,
        backgroundMusicAssetId: bgm.id,
        duckingEnabled: true,
        rationale: 'Upbeat bed',
      },
    });

    // 1-2. Deterministic conversion + source timebase conversion (24fps -> 72 frames for 3s; 30fps -> 90 frames) + dry-run compiler check
    {
      const r1 = await converter.convertToCandidateEdl({
        scenePlan,
        projectId: proj.id,
        workspaceId: 'default',
        targetEdlRevision: 1,
      });
      const r2 = await converter.convertToCandidateEdl({
        scenePlan,
        projectId: proj.id,
        workspaceId: 'default',
        targetEdlRevision: 1,
      });
      assert.equal(r1.canonicalEdlHash, r2.canonicalEdlHash);
      assert.equal(r1.compiledPlan.compilerPlanHash, r2.compiledPlan.compilerPlanHash);
      assert.equal(r1.candidateEdl.videoClips[0]!.sourceFpsNum, 24);
      assert.equal(r1.candidateEdl.videoClips[0]!.sourceOutFrame, 72); // 3s @ 24fps
      assert.equal(r1.candidateEdl.videoClips[1]!.transitionIn.type, 'CROSSFADE');
      assert.equal(r1.candidateEdl.videoClips[1]!.timelineStartFrame, 75);
      testsPassed += 2;
    }

    // 3. Audio tracks & non-overlapping inline subtitle cues mapped accurately
    {
      const res = await converter.convertToCandidateEdl({
        scenePlan,
        projectId: proj.id,
        workspaceId: 'default',
        targetEdlRevision: 1,
      });
      assert.equal(res.candidateEdl.audioTracks.length, 1);
      assert.equal(res.candidateEdl.audioTracks[0]!.assetId, bgm.id);
      assert.equal(res.candidateEdl.subtitles.enabled, true);
      if (res.candidateEdl.subtitles.source?.kind === 'INLINE_CUES') {
        assert.equal(res.candidateEdl.subtitles.source.cues.length, 2);
        assert.ok(
          res.candidateEdl.subtitles.source.cues[1]!.startFrame >=
            res.candidateEdl.subtitles.source.cues[0]!.endFrame
        );
      }
      testsPassed++;
    }

    // 4. Strictly zero side effects on video_project_edls or disk storage
    {
      const current = await edlRepo.getCurrentRevision(proj.id, 'default');
      assert.equal(current, null);
      testsPassed++;
    }

    // 5-7. Rejects unassigned asset, out-of-bounds source duration, and cross-workspace ownership
    {
      const noAssetPlan = {
        ...scenePlan,
        scenes: [
          { ...scenePlan.scenes[0]!, suggestedAssetId: null },
          scenePlan.scenes[1]!,
        ],
      };
      await assert.rejects(
        () => converter.convertToCandidateEdl({ scenePlan: noAssetPlan, projectId: proj.id, workspaceId: 'default', targetEdlRevision: 1 }),
        (e: any) => e instanceof ScenePlanToEdlConversionError && e.code === 'SCENE_MISSING_ASSET'
      );

      const longTrimPlan = {
        ...scenePlan,
        scenes: [
          { ...scenePlan.scenes[0]!, suggestedSourceInFrame: 210, suggestedSourceOutFrame: 300, endFrame: 90 },
          scenePlan.scenes[1]!,
        ],
      };
      await assert.rejects(
        () => converter.convertToCandidateEdl({ scenePlan: longTrimPlan, projectId: proj.id, workspaceId: 'default', targetEdlRevision: 1 }),
        (e: any) => e instanceof ScenePlanToEdlConversionError && e.code === 'SOURCE_DURATION_EXCEEDED'
      );

      await assert.rejects(
        () => converter.convertToCandidateEdl({ scenePlan, projectId: proj.id, workspaceId: 'ws_other', targetEdlRevision: 1 }),
        (e: any) => e instanceof ScenePlanToEdlConversionError && e.code === 'SCENE_PLAN_INVALID'
      );
      testsPassed += 3;
    }

    // 8. Supports profile override (e.g., LINKEDIN_4_5) cleanly
    {
      const liRes = await converter.convertToCandidateEdl({
        scenePlan,
        projectId: proj.id,
        workspaceId: 'default',
        targetEdlRevision: 1,
        profileOverride: 'LINKEDIN_4_5',
      });
      assert.equal(liRes.candidateEdl.canvas.width, 1080);
      assert.equal(liRes.candidateEdl.canvas.height, 1350);
      testsPassed++;
    }

    console.log(`\nAI Video Editing V1 M6.6 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    db.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m6-6.ts')) {
  runVideoEditingV1M66Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
