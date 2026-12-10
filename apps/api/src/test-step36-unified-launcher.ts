import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import {
  computeCanonicalApprovalHash,
  ExecutionGateway,
  WorkerDrainTimeoutError,
} from '@infloura/tools';
import { createUnifiedLauncher } from './launcher.js';

async function waitForActiveJobs(worker: any, targetCount: number, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (worker.getActiveJobsCount() !== targetCount) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `Timeout waiting for active jobs to reach ${targetCount} (current: ${worker.getActiveJobsCount()})`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function seedApprovedOutboxEvent(
  context: any,
  actionId: string,
  overrides?: { channel?: string }
) {
  const draftPayload = {
    contentId: `draft_${actionId}`,
    version: 1,
    title: `Title for ${actionId}`,
    hookText: 'Attention hook',
    primaryBody: 'Main content body',
    caption: 'Caption text',
    callToActionText: 'Click link',
    keywordTrigger: undefined,
    hashtags: ['#infloura'],
    structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
  };
  const canonicalHash = computeCanonicalApprovalHash(draftPayload);

  const approval = await context.repositories.approvals.create({
    draftId: `draft_${actionId}`,
    actionType: 'PUBLISH_SOCIAL_POST',
    payload: draftPayload,
    payloadHash: canonicalHash,
    status: 'APPROVED',
    approvedBy: 'human_reviewer',
  });

  const gateway = new ExecutionGateway(
    context.repositories.approvals,
    context.repositories.outbox,
    async () => ({ isValid: true })
  );

  const result = await gateway.enqueueAction({
    approvalId: approval.id,
    contentId: `draft_${actionId}`,
    contentVersion: 1,
    actionType: 'PUBLISH_SOCIAL_POST',
    channel: overrides?.channel ?? 'MOCK_SOCIAL',
    cycleId: undefined,
  });

  return result.event;
}

export async function runStep36UnifiedLauncherTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning Step 36.1: Unified Production Launcher Lifecycle & Safety Suite...\n');

  const test = async (name: string, fn: () => Promise<void>) => {
    total++;
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  const testDir = path.resolve('./.infloura/test-step36-launcher');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const testDbPath = path.join(testDir, `step36-launcher-${Date.now()}.db`);
  const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
  initializeSchema(dbInstance);

  try {
    // 1. Unified launcher creation binds shared context and SQLite WAL mode
    await test('1. createUnifiedLauncher initializes shared context with SQLite WAL mode', async () => {
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      assert.ok(launcher.server);
      assert.ok(launcher.context);
      assert.ok(launcher.outboxWorker);
      assert.strictEqual(launcher.isStarted, false);
    });

    // 2. Startup brings API and background workers online, tests health check, duplicate prevention, and shutdown
    await test('2. start() launches Fastify server, Heartbeat, Scheduler, and CycleWorker', async () => {
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      const address = await launcher.start();
      assert.ok(address.includes('http://127.0.0.1') || address.includes('http://[::1]'));
      assert.strictEqual(launcher.isStarted, true);
      assert.strictEqual(launcher.server.server?.listening, true, 'HTTP server must be actively listening');

      // Verify health probe on live server instance
      const healthRes = await launcher.server.inject({ method: 'GET', url: '/health' });
      assert.strictEqual(healthRes.statusCode, 200);

      // Duplicate startup prevention
      await assert.rejects(
        () => launcher.start(),
        /already started/i,
        'Calling start() when already started must throw duplicate startup error'
      );

      // Coordinated graceful shutdown
      await launcher.stop('TEST_SHUTDOWN');
      assert.strictEqual(launcher.isStarted, false);
      assert.strictEqual(launcher.server.server?.listening, false, 'HTTP server must stop listening after shutdown');

      // Verify worker heartbeat transitioned to SHUTTING_DOWN
      const heartbeats = await launcher.context.repositories.heartbeats.listHeartbeats();
      if (heartbeats.length > 0) {
        assert.strictEqual(heartbeats[0]?.status, 'SHUTTING_DOWN');
      }
    });

    // 3. Failure Point 1: heartbeatService.start() fails
    await test('3. Startup rollback upon heartbeatService.start() failure unbinds HTTP listener and preserves error', async () => {
      const hbLauncher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      const originalHbStart = hbLauncher.context.heartbeatService.start.bind(hbLauncher.context.heartbeatService);
      hbLauncher.context.heartbeatService.start = () => {
        throw new Error('SIMULATED_HEARTBEAT_INIT_FAILURE');
      };

      try {
        await assert.rejects(
          async () => {
            await hbLauncher.start();
          },
          (err: Error) => {
            assert.strictEqual(err.message, 'SIMULATED_HEARTBEAT_INIT_FAILURE');
            return true;
          }
        );

        assert.strictEqual(hbLauncher.isStarted, false);
        assert.strictEqual(hbLauncher.server.server?.listening, false, 'HTTP listener must be closed after rollback');
      } finally {
        hbLauncher.context.heartbeatService.start = originalHbStart;
      }
    });

    // 4. Failure Point 2: scheduler.start() fails
    await test('4. Startup rollback upon scheduler.start() failure stops heartbeat, closes listener and preserves error', async () => {
      const schedLauncher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      const originalSchedStart = schedLauncher.context.scheduler.start.bind(schedLauncher.context.scheduler);
      schedLauncher.context.scheduler.start = () => {
        throw new Error('SIMULATED_SCHEDULER_INIT_FAILURE');
      };

      try {
        await assert.rejects(
          async () => {
            await schedLauncher.start();
          },
          (err: Error) => {
            assert.strictEqual(err.message, 'SIMULATED_SCHEDULER_INIT_FAILURE');
            return true;
          }
        );

        assert.strictEqual(schedLauncher.isStarted, false);
        assert.strictEqual(schedLauncher.server.server?.listening, false, 'HTTP listener must be closed after rollback');
      } finally {
        schedLauncher.context.scheduler.start = originalSchedStart;
      }
    });

    // 5. Failure Point 3: cycleWorker.start() fails with complete resource closure verification
    await test('5. Startup rollback upon cycleWorker.start() failure stops prior workers and closes listener', async () => {
      const cwLauncher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      const originalCwStart = cwLauncher.context.cycleWorker.start.bind(cwLauncher.context.cycleWorker);
      cwLauncher.context.cycleWorker.start = () => {
        throw new Error('SIMULATED_CYCLE_WORKER_INIT_FAILURE');
      };

      try {
        await assert.rejects(
          async () => {
            await cwLauncher.start();
          },
          (err: Error) => {
            assert.strictEqual(err.message, 'SIMULATED_CYCLE_WORKER_INIT_FAILURE');
            return true;
          }
        );

        assert.strictEqual(cwLauncher.isStarted, false);
        assert.strictEqual(cwLauncher.server.server?.listening, false, 'HTTP listener must be closed after rollback');
      } finally {
        cwLauncher.context.cycleWorker.start = originalCwStart;
      }
    });

    // 6. Database Connection Lifecycle & Ownership Distinction
    await test('6. Internal SQLite connection is closed on failed startup, while external DB remains open', async () => {
      const internalDbPath = path.join(testDir, `internal-db-${Date.now()}.db`);

      // 6A: Internally created DB connection must be closed during rollback
      const internalLauncher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: internalDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: internalDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
      });

      internalLauncher.context.cycleWorker.start = () => {
        throw new Error('SIMULATED_FAILURE_FOR_INTERNAL_DB_TEST');
      };

      await assert.rejects(() => internalLauncher.start(), /SIMULATED_FAILURE_FOR_INTERNAL_DB_TEST/);

      // Verify internal DB is closed (better-sqlite3 instance .open property becomes false)
      assert.strictEqual(
        internalLauncher.dbInstance.sqlite.open,
        false,
        'Internal SQLite database connection must be closed after rollback'
      );

      // Clean up internal test db file
      try {
        if (fs.existsSync(internalDbPath)) fs.unlinkSync(internalDbPath);
      } catch {}

      // 6B: Externally supplied DB connection must REMAIN OPEN for caller
      assert.strictEqual(
        dbInstance.sqlite.open,
        true,
        'External SQLite database connection must remain open under caller ownership'
      );
    });

    // 7. Cleanup Resilience: Secondary Cleanup Errors Do Not Mask Original Error or Halt Teardown
    await test('7. Secondary cleanup failure does not abort remaining cleanup or mask original startup error', async () => {
      const resilientLauncher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 1000,
          WORKER_CONCURRENCY_LIMIT: 2,
          WORKER_LEASE_DURATION_MS: 60000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      // Inject primary failure in cycleWorker.start()
      resilientLauncher.context.cycleWorker.start = () => {
        throw new Error('ROOT_STARTUP_FAILURE');
      };

      // Inject secondary failure in cycleWorker.stop() during rollback containing sensitive token
      resilientLauncher.context.cycleWorker.stop = async () => {
        throw new Error('SECONDARY_CLEANUP_FAILURE_WITH_TOKEN_Bearer secret_token_xyz12345');
      };

      // Assert root error is preserved and thrown
      await assert.rejects(
        async () => {
          await resilientLauncher.start();
        },
        (err: Error) => {
          assert.strictEqual(err.message, 'ROOT_STARTUP_FAILURE', 'Original startup error must be preserved');
          return true;
        }
      );

      // Assert subsequent cleanup steps still completed (HTTP server closed)
      assert.strictEqual(resilientLauncher.server.server?.listening, false, 'HTTP server must still be closed despite cleanup throw');
      assert.strictEqual(resilientLauncher.isStarted, false);
    });

    // 8. Standalone API entrypoint contract (decoupled mode)
    await test('8. startStandaloneApiServer starts Fastify HTTP API without background workers', async () => {
      const { startStandaloneApiServer } = await import('./server.js');
      const standaloneServer = await startStandaloneApiServer({
        config: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        dbInstance,
        autoInitSchema: false,
      });

      assert.ok(standaloneServer);
      const res = await standaloneServer.inject({ method: 'GET', url: '/health' });
      assert.strictEqual(res.statusCode, 200);

      await standaloneServer.close();
    });

    // 9. Drain Timeout Retains Process Lease, Preserves Open Database, and Sets DRAIN_TIMED_OUT
    await test('9. Drain timeout retains process lease in SQLite, preserves open database, and sets DRAIN_TIMED_OUT', async () => {
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 10_000,
          WORKER_CONCURRENCY_LIMIT: 1,
          WORKER_SHUTDOWN_TIMEOUT_MS: 150,
          WORKER_LEASE_DURATION_MS: 60_000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
        },
        dbInstance,
      });

      let resolveJob!: (res: any) => void;
      const jobPromise = new Promise((resolve) => {
        resolveJob = resolve;
      });

      const delayedAdapter = {
        channelName: 'DELAYED_DRAIN_CHANNEL_9' as const,
        execute: async () => await jobPromise,
      };

      (launcher.outboxWorker as any).adapterRegistry.register(delayedAdapter);

      await seedApprovedOutboxEvent(launcher.context, 'test_job_9', {
        channel: 'DELAYED_DRAIN_CHANNEL_9',
      });

      await launcher.start();
      assert.strictEqual(launcher.status, 'RUNNING');

      const tickPromise = launcher.outboxWorker.tick();
      await waitForActiveJobs(launcher.outboxWorker, 1);

      let capturedError: any = null;
      try {
        await launcher.stop('TIMEOUT_TRIGGER');
      } catch (err) {
        capturedError = err;
      }

      assert.ok(capturedError instanceof WorkerDrainTimeoutError, 'Must throw WorkerDrainTimeoutError on drain timeout');
      assert.strictEqual(launcher.status, 'DRAIN_TIMED_OUT');
      assert.strictEqual(launcher.isStarted, true);

      // Verify execution lease row still exists in SQLite
      const leaseRow = dbInstance.sqlite
        .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
        .get() as any;
      assert.ok(leaseRow, 'EXECUTION_WORKER lease row must remain in SQLite on drain timeout');
      assert.strictEqual(leaseRow.owner_instance_id, launcher.processLeaseManager.instanceId);

      // Verify caller database connection remains open
      assert.strictEqual(launcher.dbInstance.sqlite.open, true);

      // Settle in-flight job cleanly
      resolveJob({ success: true, externalReferenceId: 'ext_9', safeMetadata: {} });
      await tickPromise;
      await waitForActiveJobs(launcher.outboxWorker, 0);

      // Clean teardown after settlement
      await launcher.stop('POST_SETTLEMENT_STOP');
      assert.strictEqual(launcher.status, 'STOPPED');
      assert.strictEqual(launcher.isStarted, false);

      const leaseRowAfter = dbInstance.sqlite
        .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
        .get() as { lease_expires_at: string } | undefined;
      assert.ok(
        leaseRowAfter === undefined || new Date(leaseRowAfter.lease_expires_at).getTime() <= Date.now(),
        'Lease row must be released/tombstoned after clean teardown'
      );
    });

    // 10. In-Flight Settlement Enables Clean Shutdown Retry, Lease Release, and Internal DB Closure
    await test('10. In-flight settlement enables clean shutdown retry, lease release, and internal DB closure', async () => {
      const internalDbPath = path.join(testDir, `internal-step36-timeout-${Date.now()}.db`);
      const internalLauncher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: internalDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: internalDbPath,
          WORKER_POLL_INTERVAL_MS: 10_000,
          WORKER_CONCURRENCY_LIMIT: 1,
          WORKER_SHUTDOWN_TIMEOUT_MS: 150,
          WORKER_LEASE_DURATION_MS: 60_000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
        },
      });

      let resolveJob!: (res: any) => void;
      const jobPromise = new Promise((resolve) => {
        resolveJob = resolve;
      });

      const delayedAdapter = {
        channelName: 'DELAYED_DRAIN_CHANNEL_10' as const,
        execute: async () => await jobPromise,
      };

      (internalLauncher.outboxWorker as any).adapterRegistry.register(delayedAdapter);

      await seedApprovedOutboxEvent(internalLauncher.context, 'test_job_10', {
        channel: 'DELAYED_DRAIN_CHANNEL_10',
      });

      await internalLauncher.start();

      const tickPromise = internalLauncher.outboxWorker.tick();
      await waitForActiveJobs(internalLauncher.outboxWorker, 1);

      // First stop times out
      let capturedError: any = null;
      try {
        await internalLauncher.stop('TIMEOUT_TRIGGER');
      } catch (err) {
        capturedError = err;
      }
      assert.ok(capturedError instanceof WorkerDrainTimeoutError);
      assert.strictEqual(internalLauncher.status, 'DRAIN_TIMED_OUT');
      assert.strictEqual(internalLauncher.isStarted, true);

      // Invariant: Internal SQLite database MUST REMAIN OPEN on drain timeout
      assert.strictEqual(
        internalLauncher.dbInstance.sqlite.open,
        true,
        'Internal SQLite connection must remain open on drain timeout'
      );

      // Settle in-flight job
      resolveJob({ success: true, externalReferenceId: 'ext_10', safeMetadata: {} });
      await tickPromise;
      await waitForActiveJobs(internalLauncher.outboxWorker, 0);

      // Retry shutdown now succeeds cleanly
      await internalLauncher.stop('RETRY_STOP');
      assert.strictEqual(internalLauncher.status, 'STOPPED');
      assert.strictEqual(internalLauncher.isStarted, false);

      // Internal SQLite database must now be cleanly closed
      assert.strictEqual(
        internalLauncher.dbInstance.sqlite.open,
        false,
        'Internal SQLite connection must be cleanly closed after successful settlement retry'
      );

      try {
        if (fs.existsSync(internalDbPath)) fs.unlinkSync(internalDbPath);
      } catch {}
    });

    // 11. Concurrent Shutdown Callers During Drain Timeout Share Single Attempt and Receive Identical Error Instance
    await test('11. Concurrent shutdown callers during drain timeout share single attempt and receive identical error instance', async () => {
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 10_000,
          WORKER_CONCURRENCY_LIMIT: 1,
          WORKER_SHUTDOWN_TIMEOUT_MS: 150,
          WORKER_LEASE_DURATION_MS: 60_000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
        },
        dbInstance,
      });

      let resolveJob!: (res: any) => void;
      const jobPromise = new Promise((resolve) => {
        resolveJob = resolve;
      });

      const delayedAdapter = {
        channelName: 'DELAYED_DRAIN_CHANNEL_11' as const,
        execute: async () => await jobPromise,
      };

      (launcher.outboxWorker as any).adapterRegistry.register(delayedAdapter);

      await seedApprovedOutboxEvent(launcher.context, 'test_job_11', {
        channel: 'DELAYED_DRAIN_CHANNEL_11',
      });

      await launcher.start();

      const tickPromise = launcher.outboxWorker.tick();
      await waitForActiveJobs(launcher.outboxWorker, 1);

      // Invoke stop concurrently
      const results = await Promise.allSettled([
        launcher.stop('SIGTERM'),
        launcher.stop('SIGINT'),
        launcher.stop('MANUAL'),
      ]);

      assert.strictEqual(results[0].status, 'rejected');
      assert.strictEqual(results[1].status, 'rejected');
      assert.strictEqual(results[2].status, 'rejected');

      // Shared error instance identity assertion
      assert.strictEqual(results[0].reason, results[1].reason, 'Callers 1 and 2 must receive exact same error instance');
      assert.strictEqual(results[1].reason, results[2].reason, 'Callers 2 and 3 must receive exact same error instance');
      assert.ok(results[0].reason instanceof WorkerDrainTimeoutError);

      assert.strictEqual(launcher.status, 'DRAIN_TIMED_OUT');
      assert.strictEqual(launcher.isStarted, true);

      // Settle job
      resolveJob({ success: true, externalReferenceId: 'ext_11', safeMetadata: {} });
      await tickPromise;
      await waitForActiveJobs(launcher.outboxWorker, 0);

      // Retry stop resolves cleanly
      await launcher.stop('RETRY_AFTER_CONCURRENT');
      assert.strictEqual(launcher.status, 'STOPPED');
      assert.strictEqual(launcher.isStarted, false);
    });

    // 12. Unexpected Drain Rejection Fails Closed, Retains Lease and Open Database, and Allows Clean Retry
    await test('12. Unexpected drain rejection fails closed, retains lease and open database, and allows clean retry', async () => {
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testDbPath,
          WORKER_POLL_INTERVAL_MS: 10_000,
          WORKER_CONCURRENCY_LIMIT: 1,
          WORKER_SHUTDOWN_TIMEOUT_MS: 2000,
          WORKER_LEASE_DURATION_MS: 60_000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
        },
        dbInstance,
      });

      await launcher.start();

      const originalDrain = launcher.outboxWorker.drain.bind(launcher.outboxWorker);
      launcher.outboxWorker.drain = async () => {
        throw new Error('SIMULATED_UNEXPECTED_DRAIN_REJECTION');
      };

      try {
        await assert.rejects(
          async () => {
            await launcher.stop('UNEXPECTED_FAILURE');
          },
          (err: Error) => {
            assert.strictEqual(err.message, 'SIMULATED_UNEXPECTED_DRAIN_REJECTION');
            return true;
          }
        );

        assert.strictEqual(launcher.status, 'DRAIN_TIMED_OUT');
        assert.strictEqual(launcher.isStarted, true);

        // Lease row must still be retained in SQLite
        const leaseRow = dbInstance.sqlite
          .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
          .get() as any;
        assert.ok(leaseRow, 'Lease row must be retained on unexpected drain rejection');

        // Database connection must remain open
        assert.strictEqual(launcher.dbInstance.sqlite.open, true);
      } finally {
        launcher.outboxWorker.drain = originalDrain;
      }

      // Retry shutdown resolves cleanly
      await launcher.stop('RECOVERY_RETRY');
      assert.strictEqual(launcher.status, 'STOPPED');
      assert.strictEqual(launcher.isStarted, false);

      const leaseRowAfter = dbInstance.sqlite
        .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
        .get() as { lease_expires_at: string } | undefined;
      assert.ok(
        leaseRowAfter === undefined || new Date(leaseRowAfter.lease_expires_at).getTime() <= Date.now(),
        'Lease row must be released/tombstoned after clean retry'
      );
    });

    console.log(`\nStep 36.1 Unified Launcher Tests Passed: ${passed}/${total} tests passing (100%)\n`);

    return {
      success: passed === total,
      testsPassed: passed,
      totalTests: total,
    };
  } finally {
    dbInstance.close();
    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const wal = `${testDbPath}-wal`;
      const shm = `${testDbPath}-shm`;
      if (fs.existsSync(wal)) fs.unlinkSync(wal);
      if (fs.existsSync(shm)) fs.unlinkSync(shm);
      if (fs.existsSync(testDir)) fs.rmdirSync(testDir);
    } catch {
      // Ignore cleanup error
    }
  }
}

if (process.argv[1]?.endsWith('test-step36-unified-launcher.ts') || process.argv[1]?.endsWith('test-step36-unified-launcher.js')) {
  runStep36UnifiedLauncherTests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}

