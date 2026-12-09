import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoProjectRepository,
  SqliteVideoEditingJobRepository,
  VideoEditingLeaseFencedError,
} from '@infloura/database';
import {
  VideoEditingWorker,
  VideoEditingWorkerConfigError,
  type IMediaObjectStore,
  type IVideoEditingJobProcessor,
} from './index.js';

function createTempReadyProject(
  db: ReturnType<typeof createDatabaseClient>,
  workspaceId = 'default'
) {
  const projectRepo = new SqliteVideoProjectRepository(db);
  return projectRepo.createProject({
    workspaceId,
    title: 'M2 Test Project',
    createdBy: 'human_operator',
  }).then((p) => projectRepo.transitionToReady(p.id, workspaceId, p.version));
}

export async function runVideoEditingV1M2Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 24;

  console.log('\nRunning AI Video Editing V1 Milestone 2 Worker, Fencing & Recovery Tests...\n');

  // Helper to create fresh DB + clock
  const makeEnv = (startIso = '2026-11-25T10:00:00.000Z') => {
    let nowMs = Date.parse(startIso);
    const clock = () => new Date(nowMs).toISOString();
    const advanceMs = (ms: number) => {
      nowMs += ms;
    };
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);
    const projectRepo = new SqliteVideoProjectRepository(db, { clock });
    const jobRepo = new SqliteVideoEditingJobRepository(db, { clock });
    return { db, projectRepo, jobRepo, clock, advanceMs };
  };

  // 1. Worker disabled by default & 2. Not started when disabled
  {
    const { db, projectRepo, jobRepo } = makeEnv();
    const proj = await createTempReadyProject(db);
    const { job } = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_disabled_0001',
      requestHash: 'hash_1',
    });

    const worker = new VideoEditingWorker({ jobRepo });
    assert.equal(worker.enabled, false);
    assert.equal(worker.concurrencyLimit, 1);
    worker.start();
    assert.equal(worker.getStatus().isRunning, false);
    const claimed = await worker.pollOnce();
    assert.equal(claimed, 0);

    const stillQueued = await jobRepo.getByIdInWorkspace(job.id, 'default');
    assert.equal(stillQueued?.status, 'QUEUED');
    assert.equal(stillQueued?.attemptCount, 0);
    await worker.stop();
    db.close();
    testsPassed += 2;
    console.log('  [PASS] 1-2. Worker disabled by default, never starts or claims when disabled');
    void projectRepo;
  }

  // 3. Enabled worker with missing processor fails closed
  {
    const { db, jobRepo } = makeEnv();
    assert.throws(
      () => new VideoEditingWorker({ jobRepo, enabled: true }),
      (e: unknown) => e instanceof VideoEditingWorkerConfigError
    );
    db.close();
    testsPassed++;
    console.log('  [PASS] 3. Enabled worker without processor fails closed');
  }

  // 4 & 5. Operation A terminalizes expired exhausted RUNNING job without incrementing counters
  {
    const { db, jobRepo, advanceMs } = makeEnv();
    const proj = await createTempReadyProject(db);
    const { job } = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_op_a_0001',
      requestHash: 'hash_opa',
      maxAttempts: 2,
    });

    // Claim 1 -> fail retryable -> Claim 2 -> expire lease
    const c1 = await jobRepo.claimNextDueJob('w1', 10_000);
    assert.equal(c1?.attemptCount, 1);
    await jobRepo.failOrRetryJob(job.id, 'w1', c1!.leaseEpoch, 'TRANSIENT', true, 0);

    const c2 = await jobRepo.claimNextDueJob('w1', 10_000);
    assert.equal(c2?.attemptCount, 2);
    assert.equal(c2?.totalAttempts, 2);
    assert.equal(c2?.leaseEpoch, 2);

    advanceMs(15_000); // Lease expires!

    // Next claim runs Operation A -> terminalizes exhausted job -> returns null
    const c3 = await jobRepo.claimNextDueJob('w2', 10_000);
    assert.equal(c3, null);

    const terminal = await jobRepo.getByIdInWorkspace(job.id, 'default');
    assert.equal(terminal?.status, 'FAILED');
    assert.equal(terminal?.attemptCount, 2, 'Operation A must NOT increment attempt_count');
    assert.equal(terminal?.totalAttempts, 2, 'Operation A must NOT increment total_attempts');
    assert.equal(terminal?.leaseEpoch, 2, 'Operation A must NOT increment lease_epoch');
    assert.equal(terminal?.leaseOwner, null);
    assert.equal(terminal?.leaseExpiresAt, null);
    assert.equal(terminal?.lastErrorCode, 'LEASE_EXPIRED_MAX_ATTEMPTS');

    db.close();
    testsPassed += 2;
    console.log('  [PASS] 4-5. Operation A terminalizes expired exhausted job without incrementing counters');
  }

  // 6, 7, 8, 9, 10, 11. Operation B claims QUEUED, due RETRY_WAIT, eligible expired RUNNING; concurrent claims; exact counter increments
  {
    const { db, jobRepo, advanceMs } = makeEnv();
    const proj = await createTempReadyProject(db);
    const { job } = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_op_b_0001',
      requestHash: 'hash_opb',
      maxAttempts: 3,
    });

    // Concurrent claim attempts: only 1 wins
    const [w1Claim, w2Claim] = await Promise.all([
      jobRepo.claimNextDueJob('worker-a', 10_000),
      jobRepo.claimNextDueJob('worker-b', 10_000),
    ]);
    const winner = w1Claim ?? w2Claim;
    const loser = w1Claim ? w2Claim : w1Claim;
    assert.ok(winner !== null);
    assert.equal(loser, null);
    assert.equal(winner!.attemptCount, 1);
    assert.equal(winner!.totalAttempts, 1);
    assert.equal(winner!.leaseEpoch, 1);

    // Retryable failure -> RETRY_WAIT with 5s backoff
    await jobRepo.failOrRetryJob(job.id, winner!.leaseOwner!, winner!.leaseEpoch, 'NET_ERR', true, 5_000);
    assert.equal(await jobRepo.claimNextDueJob('worker-a', 10_000), null, 'Not due yet');

    advanceMs(5_000);
    const retryClaim = await jobRepo.claimNextDueJob('worker-b', 10_000);
    assert.equal(retryClaim?.status, 'RUNNING');
    assert.equal(retryClaim?.attemptCount, 2);
    assert.equal(retryClaim?.totalAttempts, 2);
    assert.equal(retryClaim?.leaseEpoch, 2);

    // Expire lease -> eligible expired RUNNING reclaimed (attempt_count 2 < 3)
    advanceMs(15_000);
    const takeover = await jobRepo.claimNextDueJob('worker-c', 10_000);
    assert.equal(takeover?.leaseOwner, 'worker-c');
    assert.equal(takeover?.attemptCount, 3);
    assert.equal(takeover?.totalAttempts, 3);
    assert.equal(takeover?.leaseEpoch, 3);

    // Expire again -> exhausted, cannot be reclaimed
    advanceMs(15_000);
    assert.equal(await jobRepo.claimNextDueJob('worker-d', 10_000), null);
    assert.equal((await jobRepo.getByIdInWorkspace(job.id, 'default'))?.status, 'FAILED');

    db.close();
    testsPassed += 6;
    console.log('  [PASS] 6-11. Operation B claims QUEUED/RETRY_WAIT/expired RUNNING, isolates concurrency, increments once');
  }

  // 12. Archived projects cannot be claimed
  {
    const { db, projectRepo, jobRepo } = makeEnv();
    const proj = await createTempReadyProject(db);
    await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_arch_0001',
      requestHash: 'hash_arch',
    });
    // Force project to ARCHIVED in DB to test defensive claim guard
    db.sqlite.prepare("UPDATE video_projects SET status = 'ARCHIVED' WHERE id = ?").run(proj.id);
    assert.equal(await jobRepo.claimNextDueJob('w1', 10_000), null);
    db.close();
    testsPassed++;
    console.log('  [PASS] 12. Archived projects cannot be claimed');
    void projectRepo;
  }

  // 13, 14, 15, 16. Lease renewal succeeds for valid owner/epoch, rejects expired/stale epoch/wrong owner
  {
    const { db, jobRepo, advanceMs } = makeEnv();
    const proj = await createTempReadyProject(db);
    const { job } = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_fence_0001',
      requestHash: 'hash_fence',
      maxAttempts: 3,
    });

    const claimed = await jobRepo.claimNextDueJob('w1', 10_000);
    advanceMs(5_000);
    const renewed = await jobRepo.renewLease(job.id, 'w1', claimed!.leaseEpoch, 10_000);
    assert.ok(renewed.leaseExpiresAt! > claimed!.leaseExpiresAt!);

    // Wrong owner & stale epoch rejected
    await assert.rejects(
      () => jobRepo.renewLease(job.id, 'w2', claimed!.leaseEpoch, 10_000),
      (e: unknown) => e instanceof VideoEditingLeaseFencedError
    );
    await assert.rejects(
      () => jobRepo.completeJob(job.id, 'w1', claimed!.leaseEpoch + 99),
      (e: unknown) => e instanceof VideoEditingLeaseFencedError
    );

    // Expire lease -> renewal & completion rejected even before another worker claims
    advanceMs(15_000);
    await assert.rejects(
      () => jobRepo.renewLease(job.id, 'w1', claimed!.leaseEpoch, 10_000),
      (e: unknown) => e instanceof VideoEditingLeaseFencedError
    );
    await assert.rejects(
      () => jobRepo.completeJob(job.id, 'w1', claimed!.leaseEpoch),
      (e: unknown) => e instanceof VideoEditingLeaseFencedError
    );
    await assert.rejects(
      () => jobRepo.failOrRetryJob(job.id, 'w1', claimed!.leaseEpoch, 'ERR', true),
      (e: unknown) => e instanceof VideoEditingLeaseFencedError
    );

    db.close();
    testsPassed += 4;
    console.log('  [PASS] 13-16. Lease renewal and fencing reject expired leases, stale epochs, and wrong owners');
  }

  // 17, 18, 19. Retryable, non-retryable, and exhausted failure transitions
  {
    const { db, jobRepo } = makeEnv();
    const proj = await createTempReadyProject(db);
    const { job: jNonRetry } = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_fail_nonretry',
      requestHash: 'h1',
      maxAttempts: 3,
    });
    const c1 = await jobRepo.claimNextDueJob('w1', 10_000);
    const f1 = await jobRepo.failOrRetryJob(jNonRetry.id, 'w1', c1!.leaseEpoch, 'BAD_INPUT', false);
    assert.equal(f1.status, 'FAILED');
    assert.equal(f1.attemptCount, 1);

    const { job: jExhaust } = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_fail_exhaust',
      requestHash: 'h2',
      maxAttempts: 1,
    });
    const c2 = await jobRepo.claimNextDueJob('w1', 10_000);
    const f2 = await jobRepo.failOrRetryJob(jExhaust.id, 'w1', c2!.leaseEpoch, 'ERR_1', true);
    assert.equal(f2.status, 'FAILED', 'Exhausted attempt_count == max_attempts must transition to FAILED');
    assert.equal(f2.attemptCount, 1);

    db.close();
    testsPassed += 3;
    console.log('  [PASS] 17-19. Retryable, non-retryable, and exhausted attempt transitions verified');
  }

  // 20, 21, 22, 23. Shutdown stops new claims, drain waits, drain timeout preserves lease, repeated stop safe
  {
    const { db, jobRepo } = makeEnv();
    const proj = await createTempReadyProject(db);
    await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_drain_0001',
      requestHash: 'h_drain1',
    });

    let releaseTask!: () => void;
    let startedTask!: () => void;
    const taskStartedPromise = new Promise<void>((r) => { startedTask = r; });
    const processor: IVideoEditingJobProcessor = {
      async process() {
        startedTask();
        await new Promise<void>((r) => { releaseTask = r; });
        return { ok: true };
      },
    };

    const worker = new VideoEditingWorker({
      jobRepo,
      processor,
      enabled: true,
      pollIntervalMs: 50,
      shutdownTimeoutMs: 100,
    });
    worker.start();
    await taskStartedPromise;

    // Stop with short timeout -> times out cleanly without corrupting RUNNING lease
    const timeoutDrain = await worker.stop(50);
    assert.equal(timeoutDrain.drained, false);
    assert.equal(timeoutDrain.timedOutCount, 1);
    assert.equal(worker.getStatus().isRunning, false);

    // Repeated stop returns same safe result
    const repeatStop = await worker.stop(50);
    assert.equal(repeatStop.drained, false);

    // Job is still RUNNING with intact lease (not falsely COMPLETED)
    const jobs = await jobRepo.listByProjectInWorkspace(proj.id, 'default');
    assert.equal(jobs[0]?.status, 'RUNNING');
    assert.ok(jobs[0]?.leaseOwner);

    releaseTask();
    await new Promise((r) => setTimeout(r, 30));

    // Clean drain test
    await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_drain_0002',
      requestHash: 'h_drain2',
    });
    let releaseTask2!: () => void;
    let startedTask2!: () => void;
    const task2Started = new Promise<void>((r) => { startedTask2 = r; });
    const worker2 = new VideoEditingWorker({
      jobRepo,
      processor: {
        async process() {
          startedTask2();
          await new Promise<void>((r) => { releaseTask2 = r; });
          return { ok: true };
        },
      },
      enabled: true,
      pollIntervalMs: 50,
      shutdownTimeoutMs: 2_000,
    });
    worker2.start();
    await task2Started;
    setTimeout(() => releaseTask2(), 30);
    const cleanDrain = await worker2.stop(2_000);
    assert.equal(cleanDrain.drained, true);
    assert.equal(cleanDrain.timedOutCount, 0);

    db.close();
    testsPassed += 4;
    console.log('  [PASS] 20-23. Shutdown, bounded drain, drain timeout lease safety, and repeated stop verified');
  }

  // 24. SQLite transaction rollback & IMediaObjectStore contract verification
  {
    const { db, jobRepo } = makeEnv();
    const proj = await createTempReadyProject(db);
    await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'default',
      idempotencyKey: 'm2_rb_0001',
      requestHash: 'h_rb',
    });

    assert.throws(() => {
      const tx = db.sqlite.transaction(() => {
        db.sqlite.prepare("UPDATE video_editing_jobs SET status = 'COMPLETED' WHERE video_project_id = ?").run(proj.id);
        db.sqlite.exec('INVALID SQL STATEMENT;');
      });
      tx.immediate();
    });

    const jobs = await jobRepo.listByProjectInWorkspace(proj.id, 'default');
    assert.equal(jobs[0]?.status, 'QUEUED');

    // Verify IMediaObjectStore contract shape with in-memory stub
    const memMap = new Map<string, { body: Buffer; contentType: string }>();
    const store: IMediaObjectStore = {
      async put({ objectKey, body, contentType }) {
        const buf = Buffer.from(body);
        memMap.set(objectKey, { body: buf, contentType });
        return { objectKey, sizeBytes: buf.byteLength };
      },
      async get(objectKey) {
        const item = memMap.get(objectKey);
        return item ? { body: item.body, contentType: item.contentType, sizeBytes: item.body.byteLength } : null;
      },
      async head(objectKey) {
        const item = memMap.get(objectKey);
        return item ? { objectKey, sizeBytes: item.body.byteLength, contentType: item.contentType } : null;
      },
      async delete(objectKey) {
        return memMap.delete(objectKey);
      },
      async exists(objectKey) {
        return memMap.has(objectKey);
      },
    };
    await store.put({ objectKey: 'k1', body: Buffer.from('abc'), contentType: 'video/mp4' });
    assert.equal(await store.exists('k1'), true);
    assert.equal((await store.head('k1'))?.sizeBytes, 3);
    assert.equal(await store.delete('k1'), true);
    assert.equal(await store.exists('k1'), false);

    db.close();
    testsPassed++;
    console.log('  [PASS] 24. SQLite transaction rollback and IMediaObjectStore contract verified');
  }

  console.log(`\nAI Video Editing V1 M2 Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (
  process.argv[1]?.endsWith('test-video-editing-v1-m2.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m2.js')
) {
  runVideoEditingV1M2Tests()
    .then((res) => process.exit(res.success ? 0 : 1))
    .catch((err) => {
      console.error('AI Video Editing V1 M2 Tests failed:', err);
      process.exit(1);
    });
}
