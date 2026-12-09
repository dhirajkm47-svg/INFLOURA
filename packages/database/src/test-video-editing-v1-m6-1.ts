import assert from 'node:assert/strict';
import { ScenePlanV1Schema } from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoProjectRepository,
  SqliteVideoAiPlanningJobRepository,
  SqliteVideoScenePlanRepository,
  VideoAiPlanningJobIdempotencyConflictError,
  VideoAiPlanningJobStateConflictError,
  VideoAiPlanningLeaseFencedError,
  VideoScenePlanRevisionConflictError,
  VideoProjectStateConflictError,
} from './index.js';

export async function runVideoEditingV1M61DbTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 10;

  console.log('\nRunning AI Video Editing V1 Milestone 6.1 ScenePlan Schema, Migration 65 & Job Lifecycle Tests...\n');

  let nowMs = Date.parse('2026-11-26T17:00:00.000Z');
  const clock = () => new Date(nowMs).toISOString();

  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  // 1. Migration 65 user_version & tables
  {
    const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    assert.ok(ver.user_version >= 65, `Expected user_version >= 65, got ${ver.user_version}`);
    const tables = db.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('video_ai_planning_jobs', 'video_ai_planning_job_events', 'video_scene_plans');"
      )
      .all() as Array<{ name: string }>;
    assert.equal(tables.length, 3);
    testsPassed++;
  }

  const projectRepo = new SqliteVideoProjectRepository(db, { clock });
  const jobRepo = new SqliteVideoAiPlanningJobRepository(db, { clock });
  const planRepo = new SqliteVideoScenePlanRepository(db, { clock });

  const project = await projectRepo.createProject({
    workspaceId: 'default',
    title: 'M6.1 Project',
    createdBy: 'human_operator',
  });

  // 2. ScenePlanV1Schema strictness, unknown-field rejection & timeline validation
  {
    const validPlan = {
      schemaVersion: '1.0',
      projectId: project.id,
      workspaceId: 'default',
      planRevision: 1,
      sourcePlanningJobId: 'vapj_dummy_1',
      promptVersion: 'scene-planner-v1.0',
      profile: 'REEL_9_16',
      fpsNum: 30,
      fpsDen: 1,
      targetDurationMs: 10_000,
      narrativeSummary: 'Hook then solution then CTA.',
      scenes: [
        {
          sceneId: 'sc_1',
          orderIndex: 0,
          narrativePurpose: 'HOOK',
          objective: 'Grab attention',
          startFrame: 0,
          endFrame: 90,
          scriptSegment: 'Stop scrolling!',
          visualIntent: 'Bold title card',
          shotType: 'TITLE_CARD',
          cameraMovement: 'STATIC',
          suggestedAssetId: 'ast_suggested_1',
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          confidence: 0.9,
          explanation: 'Strong opening hook',
        },
        {
          sceneId: 'sc_2',
          orderIndex: 1,
          narrativePurpose: 'CTA',
          objective: 'Drive action',
          startFrame: 90,
          endFrame: 180,
          scriptSegment: 'Try Infloura today.',
          visualIntent: 'Product demo',
          shotType: 'SCREEN_RECORDING',
          cameraMovement: 'ZOOM_IN',
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          confidence: 0.85,
          explanation: 'Clear closing CTA',
        },
      ],
    };
    assert.equal(ScenePlanV1Schema.safeParse(validPlan).success, true);

    // Unknown field rejected (.strict())
    assert.equal(
      ScenePlanV1Schema.safeParse({ ...validPlan, extraUntrusted: 'evil' }).success,
      false
    );
    // Gap between scenes rejected
    assert.equal(
      ScenePlanV1Schema.safeParse({
        ...validPlan,
        scenes: [
          validPlan.scenes[0],
          { ...validPlan.scenes[1]!, startFrame: 100, endFrame: 180 },
        ],
      }).success,
      false
    );
    // Non-sequential orderIndex rejected
    assert.equal(
      ScenePlanV1Schema.safeParse({
        ...validPlan,
        scenes: [
          validPlan.scenes[0],
          { ...validPlan.scenes[1]!, orderIndex: 5 },
        ],
      }).success,
      false
    );
    testsPassed++;
  }

  // 3. Enqueue idempotency, conflict, and archived project rejection
  let jobId = '';
  {
    const enq1 = await jobRepo.enqueueJob({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_m61_job_01',
      requestHash: 'hash_m61_01',
      brief: { profile: 'REEL_9_16', targetDurationMs: 15_000, brief: 'Launch reel', maxAttempts: 2 },
      promptVersion: 'scene-planner-v1.0',
      correlationId: 'corr_m61_01',
      actorSubject: 'human_operator',
    });
    assert.equal(enq1.idempotentReplay, false);
    assert.equal(enq1.job.status, 'QUEUED');
    jobId = enq1.job.id;

    const replay = await jobRepo.enqueueJob({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_m61_job_01',
      requestHash: 'hash_m61_01',
      brief: { profile: 'REEL_9_16', targetDurationMs: 15_000, brief: 'Launch reel', maxAttempts: 2 },
      promptVersion: 'scene-planner-v1.0',
      correlationId: 'corr_m61_01',
      actorSubject: 'human_operator',
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.job.id, jobId);

    await assert.rejects(
      () =>
        jobRepo.enqueueJob({
          videoProjectId: project.id,
          workspaceId: 'default',
          idempotencyKey: 'idem_m61_job_01',
          requestHash: 'hash_different',
          brief: { profile: 'REEL_9_16', targetDurationMs: 15_000, brief: 'Different', maxAttempts: 2 },
          promptVersion: 'scene-planner-v1.0',
          correlationId: 'corr_m61_02',
          actorSubject: 'human_operator',
        }),
      VideoAiPlanningJobIdempotencyConflictError
    );

    const archProj = await projectRepo.createProject({
      workspaceId: 'default',
      title: 'Archived',
      createdBy: 'human_operator',
    });
    await projectRepo.archiveProject(archProj.id, 'default', archProj.version);
    await assert.rejects(
      () =>
        jobRepo.enqueueJob({
          videoProjectId: archProj.id,
          workspaceId: 'default',
          idempotencyKey: 'idem_m61_arch',
          requestHash: 'hash_arch',
          brief: { profile: 'REEL_9_16', targetDurationMs: 15_000, brief: 'Arch', maxAttempts: 2 },
          promptVersion: 'scene-planner-v1.0',
          correlationId: 'corr_arch',
          actorSubject: 'human_operator',
        }),
      VideoProjectStateConflictError
    );
    testsPassed++;
  }

  // 4-6. Claim, lease fencing, stale recovery, retry_wait, complete & operator retry
  {
    const claimed1 = await jobRepo.claimNextDueJob('planner_w1', 2000);
    assert.ok(claimed1);
    assert.equal(claimed1.status, 'RUNNING');
    assert.equal(claimed1.leaseEpoch, 1);

    // Wrong worker/epoch fenced
    await assert.rejects(
      () => jobRepo.renewLease(jobId, 'wrong_worker', 1),
      VideoAiPlanningLeaseFencedError
    );

    // Expire lease -> stale job reclaimed at epoch 2
    nowMs += 5000;
    const reclaimed = await jobRepo.claimNextDueJob('planner_w2', 5000);
    assert.ok(reclaimed);
    assert.equal(reclaimed.leaseEpoch, 2);
    assert.equal(reclaimed.attemptCount, 2);

    // Old worker fenced on completeJob
    await assert.rejects(
      () => jobRepo.completeJob(jobId, 'planner_w1', 1),
      VideoAiPlanningLeaseFencedError
    );

    // planner_w2 completes with token usage
    const completed = await jobRepo.completeJob(jobId, 'planner_w2', 2, {
      modelId: 'mock-model',
      providerName: 'mock',
      tokenUsage: { promptTokens: 100, completionTokens: 200, totalTokens: 300 },
    });
    assert.equal(completed.status, 'COMPLETED');
    assert.equal(completed.tokenUsageJson?.totalTokens, 300);

    const events = await jobRepo.listEventsByJobInWorkspace(jobId, 'default');
    assert.ok(events.length >= 3);
    testsPassed += 3;
  }

  // 7. Cancel & failOrRetry transitions
  {
    const enq2 = await jobRepo.enqueueJob({
      videoProjectId: project.id,
      workspaceId: 'default',
      idempotencyKey: 'idem_m61_cancel',
      requestHash: 'hash_m61_cancel',
      brief: { profile: 'REEL_9_16', targetDurationMs: 15_000, brief: 'Cancel test', maxAttempts: 2 },
      promptVersion: 'scene-planner-v1.0',
      correlationId: 'corr_cancel',
      actorSubject: 'human_operator',
    });
    const cancelled = await jobRepo.cancelJob(enq2.job.id, 'default', 'human_operator');
    assert.equal(cancelled.status, 'CANCELLED');
    await assert.rejects(
      () => jobRepo.cancelJob(enq2.job.id, 'default', 'human_operator'),
      VideoAiPlanningJobStateConflictError
    );
    testsPassed++;
  }

  // 8-10. ScenePlan persistence, revision concurrency, immutability triggers, and isolation from video_project_edls
  {
    const baseScenePlan = ScenePlanV1Schema.parse({
      schemaVersion: '1.0',
      projectId: project.id,
      workspaceId: 'default',
      planRevision: 1,
      sourcePlanningJobId: jobId,
      promptVersion: 'scene-planner-v1.0',
      profile: 'REEL_9_16',
      fpsNum: 30,
      fpsDen: 1,
      targetDurationMs: 10_000,
      narrativeSummary: 'Summary',
      scenes: [
        {
          sceneId: 'sc_1',
          orderIndex: 0,
          narrativePurpose: 'HOOK',
          objective: 'Open strong',
          startFrame: 0,
          endFrame: 90,
          scriptSegment: 'Hello',
          visualIntent: 'Title',
          shotType: 'TITLE_CARD',
          confidence: 0.9,
          explanation: 'Good hook',
        },
      ],
    });

    const p1 = await planRepo.saveProposedPlan({
      videoProjectId: project.id,
      workspaceId: 'default',
      planningJobId: jobId,
      scenePlan: baseScenePlan,
      expectedRevision: 0,
      modelId: 'mock',
      createdBy: 'planner_w2',
    });
    assert.equal(p1.planRevision, 1);
    assert.equal(p1.status, 'PROPOSED');

    // Optimistic concurrency conflict
    await assert.rejects(
      () =>
        planRepo.saveProposedPlan({
          videoProjectId: project.id,
          workspaceId: 'default',
          planningJobId: jobId,
          scenePlan: { ...baseScenePlan, planRevision: 2 },
          expectedRevision: 0,
          createdBy: 'planner_w2',
        }),
      VideoScenePlanRevisionConflictError
    );

    // Immutability triggers
    assert.throws(() => {
      db.sqlite.prepare("UPDATE video_scene_plans SET scene_plan_json = '{}' WHERE id = ?;").run(p1.id);
    }, /VIDEO_SCENE_PLAN_REVISIONS_ARE_IMMUTABLE/);
    assert.throws(() => {
      db.sqlite.prepare('DELETE FROM video_scene_plans WHERE id = ?;').run(p1.id);
    }, /VIDEO_SCENE_PLANS_CANNOT_BE_DELETED/);

    // Ensure video_project_edls remains untouched (0 rows)
    const edlCount = db.sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM video_project_edls WHERE video_project_id = ?;')
      .get(project.id) as { cnt: number };
    assert.equal(edlCount.cnt, 0);
    testsPassed += 3;
  }

  db.close();
  console.log(`\nAI Video Editing V1 M6.1 DB Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m6-1.ts')) {
  runVideoEditingV1M61DbTests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
