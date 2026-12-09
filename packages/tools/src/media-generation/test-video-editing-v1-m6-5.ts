import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoProjectRepository,
  SqliteMediaAssetRepository,
  SqliteVideoAiPlanningJobRepository,
  SqliteVideoScenePlanRepository,
} from '@infloura/database';
import {
  LocalFilesystemMediaObjectStore,
  ActiveUploadWriterRegistry,
  UploadIngestionCoordinator,
  AiScenePlanningEngine,
  AiScenePlanningWorker,
  AiScenePlanningValidationError,
  MockScenePlannerProvider,
  ScenePlannerProviderError,
  type IAiScenePlannerProvider,
} from './index.js';

function buildMinimalPng(width = 1080, height = 1920): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(13, 0);
  return Buffer.concat([
    sig,
    len,
    Buffer.from('IHDR', 'ascii'),
    ihdr,
    Buffer.alloc(4),
    Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
  ]);
}

export async function runVideoEditingV1M65Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 6.5 AI Scene Planning Engine & Worker Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m65-'));
  let nowMs = Date.parse('2026-11-26T18:00:00.000Z');
  const clock = () => new Date(nowMs).toISOString();

  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  const projectRepo = new SqliteVideoProjectRepository(db, { clock });
  const assetRepo = new SqliteMediaAssetRepository(db, { clock });
  const jobRepo = new SqliteVideoAiPlanningJobRepository(db, { clock });
  const scenePlanRepo = new SqliteVideoScenePlanRepository(db, { clock });
  const store = new LocalFilesystemMediaObjectStore({ rootDir: tmpRoot });
  const writerRegistry = new ActiveUploadWriterRegistry();
  const coordinator = new UploadIngestionCoordinator({ assetRepo, store, writerRegistry });

  try {
    const project = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'M6.5 Planning Project',
      createdBy: 'human_operator',
    });

    const png = buildMinimalPng();
    const imgInit = await assetRepo.initiateUpload({
      workspaceId: 'default',
      mediaKind: 'IMAGE',
      originalFilename: 'hero.png',
      declaredMimeType: 'image/png',
      expectedSizeBytes: png.length,
      idempotencyKey: 'idem_m65_img_1',
      requestHash: 'hash_m65_img_1',
      createdBy: 'human_operator',
    });
    const imgAsset = await coordinator.executeUploadPut({
      assetId: imgInit.asset.id,
      workspaceId: 'default',
      stream: Readable.from(png),
      actorSubject: 'human_operator',
    });
    await assetRepo.linkAssetToProject({
      videoProjectId: project.id,
      assetId: imgAsset.id,
      workspaceId: 'default',
      role: 'OVERLAY_IMAGE',
      sortOrder: 0,
    });

    // 1-2. Disabled worker never claims; Mock engine + worker completes job & saves immutable PROPOSED plan
    {
      const engine = new AiScenePlanningEngine({
        projectRepo,
        assetRepo,
        scenePlanRepo,
        provider: new MockScenePlannerProvider(),
        store,
      });

      const disabledWorker = new AiScenePlanningWorker({ jobRepo, engine, enabled: false });
      assert.equal(await disabledWorker.pollOnce(), 0);

      const enq = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m65_job_1',
        requestHash: 'hash_m65_job_1',
        brief: {
          profile: 'REEL_9_16',
          targetDurationMs: 10_000,
          brief: 'Launch product video!',
          script: 'Wait for this! Click the link now!',
          maxAttempts: 2,
        },
        promptVersion: 'scene-planner-v1.0',
        correlationId: 'corr_m65_1',
        actorSubject: 'human_operator',
      });

      const worker = new AiScenePlanningWorker({ jobRepo, engine, enabled: true });
      assert.equal(await worker.pollOnce(), 1);
      const stopped = await worker.stop();
      assert.equal(stopped.drained, true);

      const done = await jobRepo.getByIdInWorkspace(enq.job.id, 'default');
      assert.equal(done?.status, 'COMPLETED');
      assert.equal(done?.tokenUsageJson?.totalTokens, 170);

      const plans = await scenePlanRepo.listByProject(project.id, 'default');
      assert.equal(plans.length, 1);
      assert.equal(plans[0]!.status, 'PROPOSED');

      // Ensure video_project_edls still empty
      const edlCnt = db.sqlite
        .prepare('SELECT COUNT(*) AS cnt FROM video_project_edls WHERE video_project_id = ?;')
        .get(project.id) as { cnt: number };
      assert.equal(edlCnt.cnt, 0);
      testsPassed += 2;
    }

    // 3-4. Bounded repair attempt succeeds after 1 hallucinated assetId; rejects after repair exhausted
    {
      let calls = 0;
      const repairingProvider: IAiScenePlannerProvider = {
        providerName: 'repair-test',
        generateScenePlan: async (req) => {
          calls++;
          const base = await new MockScenePlannerProvider().generateScenePlan(req);
          if (calls === 1) {
            base.scenePlan.scenes[0]!.suggestedAssetId = 'ast_hallucinated_nonexistent';
          }
          return base;
        },
      };

      const engine = new AiScenePlanningEngine({
        projectRepo,
        assetRepo,
        scenePlanRepo,
        provider: repairingProvider,
        store,
        maxRepairAttempts: 1,
      });

      const enq = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m65_repair_ok',
        requestHash: 'hash_m65_repair_ok',
        brief: { profile: 'REEL_9_16', targetDurationMs: 8000, brief: 'Repair ok', maxAttempts: 2 },
        promptVersion: 'scene-planner-v1.0',
        correlationId: 'corr_repair_ok',
        actorSubject: 'human_operator',
      });
      const worker = new AiScenePlanningWorker({ jobRepo, engine, enabled: true });
      await worker.pollOnce();
      await worker.stop();

      assert.equal(calls, 2);
      assert.equal((await jobRepo.getByIdInWorkspace(enq.job.id, 'default'))?.status, 'COMPLETED');

      // Always-hallucinating provider fails permanently after maxRepairAttempts
      const alwaysBadProvider: IAiScenePlannerProvider = {
        providerName: 'always-bad',
        generateScenePlan: async (req) => {
          const base = await new MockScenePlannerProvider().generateScenePlan(req);
          base.scenePlan.scenes[0]!.suggestedAssetId = 'ast_still_bad';
          return base;
        },
      };
      const badEngine = new AiScenePlanningEngine({
        projectRepo,
        assetRepo,
        scenePlanRepo,
        provider: alwaysBadProvider,
        store,
        maxRepairAttempts: 1,
      });
      const claimedBad = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m65_bad',
        requestHash: 'hash_m65_bad',
        brief: { profile: 'REEL_9_16', targetDurationMs: 8000, brief: 'Bad asset', maxAttempts: 2 },
        promptVersion: 'scene-planner-v1.0',
        correlationId: 'corr_bad',
        actorSubject: 'human_operator',
      });
      const badJob = await jobRepo.claimNextDueJob('w_bad', 10_000);
      assert.ok(badJob);
      await assert.rejects(
        () => badEngine.executePlanningJob(badJob),
        (err: any) => err instanceof AiScenePlanningValidationError && err.code === 'HALLUCINATED_ASSET_ID'
      );
      await jobRepo.failOrRetryJob(claimedBad.job.id, 'w_bad', badJob.leaseEpoch, 'HALLUCINATED_ASSET_ID', false);
      testsPassed += 2;
    }

    // 5-6. Retryable provider error schedules RETRY_WAIT then recovers on next attempt
    {
      let attempt = 0;
      const flakyProvider: IAiScenePlannerProvider = {
        providerName: 'flaky-test',
        generateScenePlan: async (req) => {
          attempt++;
          if (attempt === 1) {
            throw new ScenePlannerProviderError('Transient 429', 'RATE_LIMIT', true, 429);
          }
          return new MockScenePlannerProvider().generateScenePlan(req);
        },
      };

      const engine = new AiScenePlanningEngine({
        projectRepo,
        assetRepo,
        scenePlanRepo,
        provider: flakyProvider,
        store,
      });
      const enq = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m65_retry',
        requestHash: 'hash_m65_retry',
        brief: { profile: 'REEL_9_16', targetDurationMs: 8000, brief: 'Retry test', maxAttempts: 3 },
        promptVersion: 'scene-planner-v1.0',
        correlationId: 'corr_retry',
        actorSubject: 'human_operator',
      });

      const worker = new AiScenePlanningWorker({
        jobRepo,
        engine,
        enabled: true,
        retryBackoffBaseMs: 1000,
      });
      await worker.pollOnce();
      await worker.stop();
      assert.equal((await jobRepo.getByIdInWorkspace(enq.job.id, 'default'))?.status, 'RETRY_WAIT');

      nowMs += 5000;
      const worker2 = new AiScenePlanningWorker({ jobRepo, engine, enabled: true });
      await worker2.pollOnce();
      await worker2.stop();
      assert.equal((await jobRepo.getByIdInWorkspace(enq.job.id, 'default'))?.status, 'COMPLETED');
      testsPassed += 2;
    }

    // 7-8. Lease fencing prevents fenced attempt from completing & respects cancellation signal
    {
      const engine = new AiScenePlanningEngine({
        projectRepo,
        assetRepo,
        scenePlanRepo,
        provider: new MockScenePlannerProvider(),
        store,
      });
      const enq = await jobRepo.enqueueJob({
        videoProjectId: project.id,
        workspaceId: 'default',
        idempotencyKey: 'idem_m65_fence',
        requestHash: 'hash_m65_fence',
        brief: { profile: 'REEL_9_16', targetDurationMs: 8000, brief: 'Fence test', maxAttempts: 2 },
        promptVersion: 'scene-planner-v1.0',
        correlationId: 'corr_fence',
        actorSubject: 'human_operator',
      });
      const job = await jobRepo.claimNextDueJob('w_fence', 10_000);
      assert.ok(job);

      const ac = new AbortController();
      ac.abort();
      await assert.rejects(
        () => engine.executePlanningJob(job, { signal: ac.signal }),
        (err: any) => err.code === 'CANCELLED'
      );

      await assert.rejects(
        () =>
          engine.executePlanningJob(job, {
            isLeaseFenced: () => true,
          }),
        (err: any) => err.code === 'CANCELLED' || err.code === 'LEASE_FENCED'
      );
      await jobRepo.failOrRetryJob(enq.job.id, 'w_fence', job.leaseEpoch, 'CANCELLED', false);
      testsPassed += 2;
    }

    console.log(`\nAI Video Editing V1 M6.5 Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    db.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m6-5.ts')) {
  runVideoEditingV1M65Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
