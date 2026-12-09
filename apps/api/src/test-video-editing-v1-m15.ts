import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import type { VideoEditingJob } from '@infloura/schemas';
import { VideoEditingLeaseFencedError, type IVideoEditingJobRepository } from '@infloura/database';
import {
  LocalScratchWorkspace,
  VideoEditingWorker,
} from '@infloura/tools';
import { createUnifiedLauncher } from './launcher.js';

function createMockJob(overrides?: Partial<VideoEditingJob>): VideoEditingJob {
  const now = new Date('2026-12-03T12:00:00.000Z').toISOString();
  return {
    id: 'vedit_m15_job_1',
    videoProjectId: 'vproj_1',
    workspaceId: 'default',
    status: 'RUNNING',
    idempotencyKey: 'idem_m15_job_1',
    requestHash: 'hash_m15_1',
    attemptCount: 1,
    maxAttempts: 3,
    totalAttempts: 1,
    retryGeneration: 0,
    leaseOwner: 'worker_a',
    leaseExpiresAt: now,
    leaseEpoch: 1,
    version: 1,
    availableAt: now,
    startedAt: now,
    completedAt: null,
    lastErrorCode: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export async function runVideoEditingV1M15Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m15-'));
  let passed = 0;
  const total = 6;

  try {
    // 1. Fake-clock automatic lease renewal without processor calling renewLease(), plus no overlapping renewals
    {
      mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
      try {
        let currentJob: VideoEditingJob | null = createMockJob();
        let activeRenewInFlight = 0;
        let maxConcurrentRenews = 0;
        let renewCalls = 0;
        let completedEpoch = 0;

        let finishRenew: (() => void) | null = null;
        let holdNextRenew = false;

        const fakeRepo = {
          claimNextDueJob: async () => {
            const j = currentJob;
            currentJob = null;
            return j;
          },
          renewLease: async (_id: string, _workerId: string, expectedEpoch: number) => {
            activeRenewInFlight++;
            maxConcurrentRenews = Math.max(maxConcurrentRenews, activeRenewInFlight);
            renewCalls++;
            try {
              if (holdNextRenew) {
                await new Promise<void>((res) => {
                  finishRenew = res;
                });
              }
              const next: VideoEditingJob = {
                ...createMockJob(),
                leaseEpoch: expectedEpoch,
              };
              return next;
            } finally {
              activeRenewInFlight--;
            }
          },
          completeJob: async (_id: string, _workerId: string, epoch: number) => {
            completedEpoch = epoch;
            return createMockJob();
          },
          failOrRetryJob: async () => createMockJob(),
        } as unknown as IVideoEditingJobRepository;

        const flushMicrotasks = async () => {
          for (let i = 0; i < 10; i++) {
            await Promise.resolve();
          }
        };

        let finishWork!: () => void;
        const worker = new VideoEditingWorker({
          jobRepo: fakeRepo,
          enabled: true,
          workerId: 'worker_a',
          leaseDurationMs: 6_000,
          leaseRenewIntervalMs: 1_000,
          processor: {
            process: () =>
              new Promise((resolve) => {
                finishWork = () => resolve({ ok: true });
              }),
          },
        });

        const claimed = await worker.pollOnce();
        assert.equal(claimed, 1);

        // Advance fake clock cleanly through two sequential renewal intervals
        mock.timers.tick(1_000);
        await flushMicrotasks();
        mock.timers.tick(1_000);
        await flushMicrotasks();

        assert.equal(renewCalls, 2);
        assert.equal(maxConcurrentRenews, 1);

        // Verify non-overlapping guard: while a renew call is pending, extra ticks do NOT overlap
        holdNextRenew = true;
        mock.timers.tick(1_000);
        await flushMicrotasks();
        assert.equal(renewCalls, 3);
        mock.timers.tick(1_000);
        mock.timers.tick(1_000);
        await flushMicrotasks();
        assert.equal(renewCalls, 3);
        assert.equal(maxConcurrentRenews, 1);
        holdNextRenew = false;
        (finishRenew as (() => void) | null)?.();
        await flushMicrotasks();

        finishWork();
        await flushMicrotasks();
        await worker.stop();
        assert.equal(completedEpoch, 1);

        // Interval is cleaned up on completion (advancing fake timers triggers no new renews)
        const renewsAfterComplete = renewCalls;
        mock.timers.tick(5_000);
        await flushMicrotasks();
        assert.equal(renewCalls, renewsAfterComplete);
        passed++;
      } finally {
        mock.timers.reset();
      }
    }

    // 2. Lost-lease fencing aborts processor signal & prevents unsafe completeJob/failOrRetryJob
    {
      let fencedAborted = false;
      let completeCalled = false;
      let failCalled = false;
      let jobAvailable = true;

      const repo = {
        claimNextDueJob: async () => {
          if (!jobAvailable) return null;
          jobAvailable = false;
          return createMockJob({ id: 'vedit_fenced' });
        },
        renewLease: async () => {
          throw new VideoEditingLeaseFencedError('Lease epoch lost to successor');
        },
        completeJob: async () => {
          completeCalled = true;
          return createMockJob();
        },
        failOrRetryJob: async () => {
          failCalled = true;
          return createMockJob();
        },
      } as unknown as IVideoEditingJobRepository;

      const worker = new VideoEditingWorker({
        jobRepo: repo,
        enabled: true,
        workerId: 'worker_fenced',
        leaseDurationMs: 300,
        leaseRenewIntervalMs: 30,
        processor: {
          process: (_job, ctx) =>
            new Promise((resolve) => {
              ctx.abortSignal.addEventListener(
                'abort',
                () => {
                  fencedAborted = true;
                  resolve({ ok: true });
                },
                { once: true }
              );
            }),
        },
      });

      await worker.pollOnce();
      await new Promise((r) => setTimeout(r, 120));
      await worker.stop();

      assert.equal(fencedAborted, true);
      assert.equal(completeCalled, false);
      assert.equal(failCalled, false);
      passed++;
    }

    // 3. Shutdown timeout aborts uncooperative processors and reports timedOutCount cleanly
    {
      let shutdownAborted = false;
      let jobAvailable = true;
      const repo = {
        claimNextDueJob: async () => {
          if (!jobAvailable) return null;
          jobAvailable = false;
          return createMockJob({ id: 'vedit_hang' });
        },
        renewLease: async () => createMockJob({ id: 'vedit_hang' }),
        completeJob: async () => createMockJob({ id: 'vedit_hang' }),
        failOrRetryJob: async () => createMockJob({ id: 'vedit_hang' }),
      } as unknown as IVideoEditingJobRepository;

      const worker = new VideoEditingWorker({
        jobRepo: repo,
        enabled: true,
        leaseDurationMs: 10_000,
        leaseRenewIntervalMs: 2_000,
        shutdownTimeoutMs: 40,
        processor: {
          process: (_job, ctx) =>
            new Promise((resolve) => {
              ctx.abortSignal.addEventListener('abort', () => {
                shutdownAborted = true;
                resolve({ ok: false, errorCode: 'ABORTED', retryable: true });
              });
            }),
        },
      });

      await worker.pollOnce();
      const drainRes = await worker.stop(40);
      assert.equal(drainRes.drained, false);
      assert.equal(drainRes.timedOutCount, 1);
      assert.equal(shutdownAborted, true);
      passed++;
    }

    // 4. Unified Launcher defaults keep VideoEditingWorker & AiScenePlanningWorker disabled + R2 parity
    {
      const unifiedMediaDir = path.join(tmpRoot, 'unified-media');
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: path.join(tmpRoot, 'unified.sqlite'),
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: unifiedMediaDir,
          INFLOURA_MEDIA_LIMITS_PROFILE: 'render_free',
          INFLOURA_MEDIA_STORAGE_PROVIDER: 'local',
        },
        workerConfig: {
          NODE_ENV: 'test',
          WORKER_POLL_INTERVAL_MS: 5000,
          WORKER_SHUTDOWN_TIMEOUT_MS: 1000,
        },
      });
      try {
        assert.equal(launcher.videoEditingWorker.enabled, false);
        assert.equal(launcher.videoEditingWorker.getStatus().isRunning, false);
        assert.equal(launcher.aiScenePlanningWorker.enabled, false);
        assert.equal(launcher.mediaRuntime.managedMediaDir, path.resolve(unifiedMediaDir));
        await launcher.start();
        await launcher.stop('M15_TEST');
        assert.equal(launcher.status, 'STOPPED');
      } finally {
        if (launcher.dbInstance.sqlite.open) {
          launcher.dbInstance.close();
        }
      }
      passed++;
    }

    // 5. Cross-process scratch protection: live owner PID directory is never purged as orphan; dead PID IS cleaned
    {
      const scratchDir = path.join(tmpRoot, 'scratch-proc-guard');
      await fs.mkdir(scratchDir, { recursive: true });
      const livePidDir = path.join(scratchDir, 'scratch_live_other');
      const deadPidDir = path.join(scratchDir, 'scratch_dead_other');
      await fs.mkdir(livePidDir, { recursive: true });
      await fs.mkdir(deadPidDir, { recursive: true });

      // Simulate another live process (use parent/current process PID or PID 1 only when alive; wait:
      // process.pid is tested cleanly via another live PID or PPID! Use process.ppid if > 0, else self).
      const liveOtherPid = process.ppid && process.ppid > 0 ? process.ppid : process.pid;
      await fs.writeFile(path.join(livePidDir, '.owner.pid'), String(liveOtherPid));
      await fs.writeFile(path.join(deadPidDir, '.owner.pid'), '99999999');

      const oldEpochSec = Math.floor((Date.now() - 3_600_000) / 1000);
      await fs.utimes(livePidDir, oldEpochSec, oldEpochSec);
      await fs.utimes(deadPidDir, oldEpochSec, oldEpochSec);

      const ws = new LocalScratchWorkspace({ scratchRootDir: scratchDir });
      const res = await ws.reconcileStaleScratchDirs({ maxAgeMs: 60_000, nowMs: Date.now() });

      // Live owner directory protected, dead owner cleaned!
      assert.equal(fsSync.existsSync(livePidDir), true);
      assert.equal(fsSync.existsSync(deadPidDir), false);
      assert.equal(res.deleted, 1);
      passed++;
    }

    // 6. Structural validation of Dockerfile & .dockerignore (pinned base, ffmpeg, tini, non-root, safe ENV defaults)
    {
      const repoRoot = path.resolve(process.cwd());
      const dockerfile = await fs.readFile(path.join(repoRoot, 'Dockerfile'), 'utf8');
      const dockerignore = await fs.readFile(path.join(repoRoot, '.dockerignore'), 'utf8');

      assert.ok(dockerfile.includes('FROM node:22.14.0-bookworm-slim'));
      assert.ok(dockerfile.includes('ffmpeg'));
      assert.ok(dockerfile.includes('tini'));
      assert.ok(dockerfile.includes('USER node'));
      assert.ok(dockerfile.includes('STOPSIGNAL SIGTERM'));
      assert.ok(dockerfile.includes('HEALTHCHECK'));
      assert.ok(dockerfile.includes('INSTAGRAM_EXECUTION_ENABLED=false'));
      assert.ok(dockerfile.includes('INSTAGRAM_EXECUTION_MODE=MOCK'));
      assert.ok(dockerfile.includes('VIDEO_EDITING_WORKER_ENABLED=false'));
      assert.ok(dockerfile.includes('AI_SCENE_PLANNING_WORKER_ENABLED=false'));
      assert.ok(dockerfile.includes('WORKER_MEDIA_MAINTENANCE_ENABLED=false'));
      assert.ok(dockerignore.includes('.env'));
      assert.ok(dockerignore.includes('.infloura'));
      assert.ok(dockerignore.includes('*.sqlite'));
      passed++;
    }

    return {
      success: true,
      testsPassed: passed,
      totalTests: total,
    };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

if (
  process.argv[1]?.endsWith('test-video-editing-v1-m15.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m15.js')
) {
  runVideoEditingV1M15Tests()
    .then((r) => {
      console.log('M15 Worker & Docker Hardening Tests PASSED:', JSON.stringify(r));
      process.exit(0);
    })
    .catch((err) => {
      console.error('M15 Worker & Docker Hardening Tests FAILED:', err);
      process.exit(1);
    });
}
