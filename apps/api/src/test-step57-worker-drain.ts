import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import type { DatabaseInstance } from '@infloura/database';
import {
  createDatabaseClient,
  initializeSchema,
} from '@infloura/database';
import {
  createApplicationContext,
  ExecutionGateway,
  ExecutionWorker,
  WorkerDrainTimeoutError,
  AdapterRegistry,
  MockExecutionAdapter,
  computeCanonicalApprovalHash,
} from '@infloura/tools';
import { createUnifiedLauncher } from './launcher.js';
import { WorkerConfigSchema } from './config/worker-config.js';

export interface Step57WorkerDrainResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Helper to generate a canonically hashed approved outbox event
 */
async function seedApprovedOutboxEvent(
  context: any,
  actionId: string,
  overrides?: { caption?: string; channel?: string }
) {
  const draftPayload = {
    contentId: `draft_${actionId}`,
    version: 1,
    title: `Title for ${actionId}`,
    hookText: 'Attention hook',
    primaryBody: 'Main content body',
    caption: overrides?.caption ?? 'Caption text',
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

/**
 * Step 57.9: Outbox Worker Polling Mutex & Graceful Shutdown Drain Test Suite
 *
 * Verifies:
 * 1. In-Process Polling Mutex Prevents Overlapping Claims & Concurrent Execution
 * 2. Active Execution Tracking & Graceful Shutdown Drain before SQLite Closure
 * 3. Claiming Strictly Halts Once Shutdown Starts (No New Leases Established)
 * 4. Bounded Shutdown Timeout with Unresolved Adapter, Observable WorkerDrainTimeoutError, Open SQLite Retention & Eventual Settlement
 * 5. Dual Runtime Lifecycle Parity, isRunning Tracking & Configuration Validation
 */
export async function runStep57WorkerDrainTests(): Promise<Step57WorkerDrainResult> {
  console.log('\nRunning Step 57.9: Outbox Worker Polling Mutex & Graceful Shutdown Drain Suite...\n');

  let testsPassed = 0;
  const totalTests = 5;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-step57-9-drain-'));
  const dbPath = path.join(tempDir, 'step57-9-drain.db');

  let dbInstance!: DatabaseInstance;

  try {
    dbInstance = createDatabaseClient({ dbPath, wal: true });
    initializeSchema(dbInstance);

    const context = createApplicationContext({ dbInstance });

    // --------------------------------------------------------------------------
    // Test 1: In-Process Polling Mutex Prevents Overlapping Ticks
    // --------------------------------------------------------------------------
    {
      dbInstance.sqlite.exec('DELETE FROM telemetry_observation_schedules; DELETE FROM instaflow_outbox_events; DELETE FROM approval_requests;');
      const evt1 = await seedApprovedOutboxEvent(context, 'mutex_1');
      const evt2 = await seedApprovedOutboxEvent(context, 'mutex_2');
      assert.ok(evt1);
      assert.ok(evt2);

      let adapterCallCount = 0;
      const delayedAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          await sleep(200);
          return {
            success: true,
            externalReferenceId: 'ext_ref_mutex',
            safeMetadata: {},
          };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(delayedAdapter as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        concurrencyLimit: 1,
        leaseDurationMs: 60_000,
        approvalRepo: context.repositories.approvals,
      });
      worker.markStarted();

      assert.strictEqual(worker.isPollingActive(), false);
      assert.strictEqual(worker.getActiveJobsCount(), 0);

      // Trigger two ticks concurrently
      const [tick1, tick2] = await Promise.all([worker.tick(), worker.tick()]);

      // Exactly one tick should have acquired the mutex and claimed work
      const completedTick = tick1 || tick2;
      const skippedTick = tick1 ? tick2 : tick1;

      assert.ok(completedTick, 'One tick must successfully claim and execute');
      assert.strictEqual(completedTick.status, 'COMPLETED');
      assert.strictEqual(skippedTick, null, 'Second concurrent tick must return null due to mutex / concurrency gate');
      assert.strictEqual(adapterCallCount, 1, 'Adapter must be executed exactly once');
      assert.strictEqual(worker.isPollingActive(), false, 'isPolling mutex must be released after tick settles');
      assert.strictEqual(worker.getActiveJobsCount(), 0, 'activeJobs must be cleared after settlement');

      testsPassed++;
      console.log('  [PASS] 1. In-process polling mutex prevents overlapping claims (1/5)');
    }

    // --------------------------------------------------------------------------
    // Test 2: Active Execution Tracking & Graceful Shutdown Drain
    // --------------------------------------------------------------------------
    {
      dbInstance.sqlite.exec('DELETE FROM telemetry_observation_schedules; DELETE FROM instaflow_outbox_events; DELETE FROM approval_requests;');
      const evtDrain = await seedApprovedOutboxEvent(context, 'drain_clean', { channel: 'SLOW_CHANNEL' });

      let executionFinished = false;
      const slowAdapter = {
        channelName: 'SLOW_CHANNEL' as const,
        execute: async () => {
          await sleep(150);
          executionFinished = true;
          return {
            success: true,
            externalReferenceId: 'ext_ref_drain_clean',
            safeMetadata: {},
          };
        },
      };

      const customRegistry = new AdapterRegistry();
      customRegistry.register(slowAdapter as any);

      const worker = new ExecutionWorker(
        context.repositories.outbox,
        customRegistry,
        {
          observationRepo: context.repositories.observations,
          approvalRepo: context.repositories.approvals,
          concurrencyLimit: 1,
          leaseDurationMs: 60_000,
          shutdownTimeoutMs: 3000,
        }
      );
      worker.markStarted();

      // Launch tick (starts in-flight execution)
      const tickPromise = worker.tick();

      // Give worker 30ms to claim and enter executeJob
      await sleep(30);
      assert.strictEqual(worker.getActiveJobsCount(), 1, 'activeJobs must track 1 in-flight execution');
      assert.strictEqual(worker.getActiveJobIds()[0], evtDrain.id);

      // Initiate graceful drain with 3000ms timeout (execution takes 150ms)
      const drainResult = await worker.drain(3000);

      assert.strictEqual(drainResult.drained, true);
      assert.strictEqual(drainResult.completedCount, 1);
      assert.strictEqual(drainResult.timedOutCount, 0);
      assert.strictEqual(drainResult.activeJobIds.length, 0);
      assert.strictEqual(executionFinished, true, 'Execution must have completed during drain');

      await tickPromise;

      // Verify row state in SQLite WAL: must be SENT
      const updatedRow = await context.repositories.outbox.getById(evtDrain.id);
      assert.ok(updatedRow);
      assert.strictEqual(updatedRow.status, 'SENT');

      // Verify observation schedules created in SQLite
      const actionSchedules = await context.repositories.observations.getCheckpointsByActionId((evtDrain.payload as any).actionId);
      assert.ok(actionSchedules.length >= 3, 'Observation schedules must be inserted within sharedTx');

      testsPassed++;
      console.log('  [PASS] 2. Active execution tracking & graceful shutdown drain before SQLite closure (2/5)');
    }

    // --------------------------------------------------------------------------
    // Test 3: Claiming Strictly Halts Once Shutdown Starts
    // --------------------------------------------------------------------------
    {
      dbInstance.sqlite.exec('DELETE FROM telemetry_observation_schedules; DELETE FROM instaflow_outbox_events; DELETE FROM approval_requests;');
      const evtHalt1 = await seedApprovedOutboxEvent(context, 'halt_1');
      const evtHalt2 = await seedApprovedOutboxEvent(context, 'halt_2');

      const mockAdapter = new MockExecutionAdapter('MOCK_SOCIAL');
      const registry = new AdapterRegistry();
      registry.register(mockAdapter);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        concurrencyLimit: 1,
        approvalRepo: context.repositories.approvals,
      });

      // Worker is not started (isRunningFlag = false)
      assert.strictEqual(worker.isRunning(), false);

      const tickBeforeStart = await worker.tick();
      assert.strictEqual(tickBeforeStart, null, 'tick must return null when worker is not started');

      // Now start and then stop
      worker.markStarted();
      assert.strictEqual(worker.isRunning(), true);
      assert.strictEqual(worker.isStopping(), false);

      worker.markStopped();
      assert.strictEqual(worker.isRunning(), false);
      assert.strictEqual(worker.isStopping(), true);

      const claimAfterStop = await worker.claimEligibleJob();
      const tickAfterStop = await worker.tick();
      assert.strictEqual(claimAfterStop, null, 'claimEligibleJob must return null once shutdown starts (isStopping = true)');
      assert.strictEqual(tickAfterStop, null, 'tick must return null once shutdown starts (isStopping = true)');

      // Verify events in database remain untouched
      const row1 = await context.repositories.outbox.getById(evtHalt1.id);
      const row2 = await context.repositories.outbox.getById(evtHalt2.id);
      assert.strictEqual(row1?.status, 'PENDING');
      assert.strictEqual(row1?.retryCount, 0);
      assert.strictEqual(row2?.status, 'PENDING');
      assert.strictEqual(row2?.retryCount, 0);

      testsPassed++;
      console.log('  [PASS] 3. Claiming strictly halts once shutdown starts (3/5)');
    }

    // --------------------------------------------------------------------------
    // Test 4: Bounded Shutdown Timeout, WorkerDrainTimeoutError & Safe DB Retention
    // --------------------------------------------------------------------------
    {
      const testLauncherDbPath = path.join(tempDir, 'launcher-timeout-test.db');
      const launcherDbInstance = createDatabaseClient({ dbPath: testLauncherDbPath, wal: true });
      initializeSchema(launcherDbInstance);

      const launcherContext = createApplicationContext({ dbInstance: launcherDbInstance });
      const evtHanging = await seedApprovedOutboxEvent(launcherContext, 'hanging_job', { channel: 'HANGING_CHANNEL' });

      let hangingResolved = false;
      let resolveHangingAdapter!: (val: any) => void;
      const hangingPromise = new Promise<any>((resolve) => {
        resolveHangingAdapter = resolve;
      });

      const hangingAdapter = {
        channelName: 'HANGING_CHANNEL' as const,
        execute: async () => {
          const res = await hangingPromise;
          hangingResolved = true;
          return res;
        },
      };

      const launcher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: testLauncherDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: testLauncherDbPath,
          WORKER_POLL_INTERVAL_MS: 10000,
          WORKER_CONCURRENCY_LIMIT: 1,
          WORKER_LEASE_DURATION_MS: 60000,
          WORKER_SHUTDOWN_TIMEOUT_MS: 150, // Short 150ms timeout
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance: launcherDbInstance,
      });

      // Register hanging adapter on launcher's outbox worker adapter registry
      (launcher.outboxWorker as any).adapterRegistry.register(hangingAdapter);

      await launcher.start();

      // Launch tick (begins in-flight execution of hanging adapter)
      const tickPromise = launcher.outboxWorker.tick();
      await sleep(30);

      assert.strictEqual(launcher.outboxWorker.getActiveJobsCount(), 1, 'Job must be active in activeJobs');
      assert.strictEqual(launcher.outboxWorker.getActiveJobIds()[0], evtHanging.id);

      // Attempt launcher.stop() - must time out and throw WorkerDrainTimeoutError
      let capturedTimeoutError: WorkerDrainTimeoutError | null = null;
      try {
        await launcher.stop('TEST_TIMEOUT');
        assert.fail('launcher.stop() must throw WorkerDrainTimeoutError when drain times out');
      } catch (err: any) {
        assert.ok(err instanceof WorkerDrainTimeoutError, `Expected WorkerDrainTimeoutError but got: ${err}`);
        capturedTimeoutError = err;
      }

      assert.ok(capturedTimeoutError);
      assert.strictEqual(capturedTimeoutError.timeoutMs, 150);
      assert.strictEqual(capturedTimeoutError.pendingJobCount, 1);
      assert.strictEqual(capturedTimeoutError.activeJobIds[0], evtHanging.id);

      // Sanitized Diagnostics Assertion: error message must not contain secret tokens or passwords
      assert.ok(!capturedTimeoutError.message.includes('Bearer '));
      assert.ok(!capturedTimeoutError.message.includes('api_key'));

      // Critical Safety: SQLite database MUST REMAIN OPEN while execution is active
      const checkStmt = launcherDbInstance.sqlite.prepare('SELECT status FROM instaflow_outbox_events WHERE id = ?');
      const checkRow = checkStmt.get(evtHanging.id) as any;
      assert.ok(checkRow, 'Database must be open and readable');
      assert.strictEqual(checkRow.status, 'PENDING', 'Row must remain PENDING; must NOT be forged as SENT or DEAD_LETTER');

      // Repeated Stop Call Determinism: calling stop() again while still unresolved consistently throws WorkerDrainTimeoutError
      try {
        await launcher.stop('TEST_REPEAT_TIMEOUT');
        assert.fail('Repeated stop() while unresolved must throw WorkerDrainTimeoutError');
      } catch (repeatErr: any) {
        assert.ok(repeatErr instanceof WorkerDrainTimeoutError, 'Repeated stop must throw WorkerDrainTimeoutError');
      }

      // Now resolve the hanging adapter in the background
      resolveHangingAdapter({
        success: true,
        externalReferenceId: 'ext_ref_eventual_success',
        safeMetadata: {},
      });

      // Await tick completion: because SQLite was kept open, it commits safely without connection errors
      const tickResult = await tickPromise;
      assert.ok(tickResult);
      assert.strictEqual(tickResult.status, 'COMPLETED');
      assert.strictEqual(hangingResolved, true);

      // Verify outbox row transitioned to SENT in SQLite
      const settledRow = checkStmt.get(evtHanging.id) as any;
      assert.strictEqual(settledRow.status, 'SENT', 'Eventual settlement writes SENT cleanly');

      // Final stop() after eventual settlement succeeds cleanly and closes SQLite
      await launcher.stop('TEST_FINAL_CLEAN');
      assert.strictEqual(launcher.isStarted, false);

      testsPassed++;
      console.log('  [PASS] 4. Bounded shutdown timeout, WorkerDrainTimeoutError, open DB retention & eventual settlement (4/5)');
    }

    // --------------------------------------------------------------------------
    // Test 5: Dual Runtime Lifecycle Parity & Configuration Validation
    // --------------------------------------------------------------------------
    {
      // 1. WorkerConfigSchema bounds validation
      const validConfig = WorkerConfigSchema.safeParse({
        WORKER_SHUTDOWN_TIMEOUT_MS: 10000,
        WORKER_CONCURRENCY_LIMIT: 1,
      });
      assert.strictEqual(validConfig.success, true);
      assert.strictEqual(validConfig.data?.WORKER_SHUTDOWN_TIMEOUT_MS, 10000);
      assert.strictEqual(validConfig.data?.WORKER_CONCURRENCY_LIMIT, 1);

      // Default values
      const defaultConfig = WorkerConfigSchema.safeParse({});
      assert.strictEqual(defaultConfig.success, true);
      assert.strictEqual(defaultConfig.data?.WORKER_SHUTDOWN_TIMEOUT_MS, 10000);
      assert.strictEqual(defaultConfig.data?.WORKER_CONCURRENCY_LIMIT, 1);

      // Reject too small (< 100)
      const invalidLow = WorkerConfigSchema.safeParse({ WORKER_SHUTDOWN_TIMEOUT_MS: 50 });
      assert.strictEqual(invalidLow.success, false);

      // Reject too large (> 120000)
      const invalidHigh = WorkerConfigSchema.safeParse({ WORKER_SHUTDOWN_TIMEOUT_MS: 150000 });
      assert.strictEqual(invalidHigh.success, false);

      // 2. Launcher lifecycle parity
      const parityLauncher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: dbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: dbPath,
          WORKER_POLL_INTERVAL_MS: 5000,
          WORKER_CONCURRENCY_LIMIT: 1,
          WORKER_LEASE_DURATION_MS: 60000,
          WORKER_SHUTDOWN_TIMEOUT_MS: 10000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance,
      });

      assert.strictEqual(parityLauncher.outboxWorker.isRunning(), false);
      await parityLauncher.start();
      assert.strictEqual(parityLauncher.outboxWorker.isRunning(), true);
      assert.strictEqual(parityLauncher.isStarted, true);

      await parityLauncher.stop();
      assert.strictEqual(parityLauncher.outboxWorker.isRunning(), false);
      assert.strictEqual(parityLauncher.isStarted, false);

      testsPassed++;
      console.log('  [PASS] 5. Dual runtime lifecycle parity & configuration validation (5/5)');
    }

    console.log(`\nStep 57.9: 5/5 tests passed successfully.\n`);
    return {
      success: true,
      testsPassed,
      totalTests,
    };
  } finally {
    if (dbInstance) {
      try {
        dbInstance.close();
      } catch {}
    }
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

// Standalone CLI Execution Entry Point
if (process.argv[1] && process.argv[1].endsWith('test-step57-worker-drain.ts')) {
  runStep57WorkerDrainTests()
    .then((result) => {
      if (!result.success) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Test suite execution failed:', err);
      process.exit(1);
    });
}
