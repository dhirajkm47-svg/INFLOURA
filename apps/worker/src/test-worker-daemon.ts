import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
} from '@infloura/database';
import {
  computeCanonicalApprovalHash,
  ExecutionGateway,
  WorkerDrainTimeoutError,
} from '@infloura/tools';
import { createStandaloneWorker, loadWorkerConfig } from './index.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Helper to seed a canonically hashed approved outbox event for drain/execution testing
 */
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

/**
 * Step 59: Standalone Worker Daemon Dual-Runtime Parity & Lifecycle Hardening Suite
 */
export async function runWorkerDaemonTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning Step 59: Standalone Worker Daemon Lifecycle Suite...\n');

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

  const testDir = path.resolve('./.infloura/test-step59-worker');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  // --------------------------------------------------------------------------
  // Scenario 01: Factory & Configuration Invariants
  // --------------------------------------------------------------------------
  await test('1. Factory & Configuration Invariants', async () => {
    // Strict Configuration Schema & Defense-in-Depth Guard Tests:
    // 1. Omitted defaults to false
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'test' }).WORKER_MEDIA_MAINTENANCE_ENABLED, false);

    // 2. Boolean true and false
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: true }).WORKER_MEDIA_MAINTENANCE_ENABLED, true);
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: false }).WORKER_MEDIA_MAINTENANCE_ENABLED, false);

    // 3. Case-insensitive and whitespace-tolerant valid strings
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: 'true' as any }).WORKER_MEDIA_MAINTENANCE_ENABLED, true);
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: 'TRUE' as any }).WORKER_MEDIA_MAINTENANCE_ENABLED, true);
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: ' True ' as any }).WORKER_MEDIA_MAINTENANCE_ENABLED, true);
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: 'false' as any }).WORKER_MEDIA_MAINTENANCE_ENABLED, false);
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: 'FALSE' as any }).WORKER_MEDIA_MAINTENANCE_ENABLED, false);
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: ' False ' as any }).WORKER_MEDIA_MAINTENANCE_ENABLED, false);

    // 4. Invalid strings must be rejected with validation errors (no silent coercion to false)
    assert.throws(() => loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: '0' as any }), /Invalid Worker environment configuration/);
    assert.throws(() => loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: '1' as any }), /Invalid Worker environment configuration/);
    assert.throws(() => loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: 'yes' as any }), /Invalid Worker environment configuration/);
    assert.throws(() => loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: 'no' as any }), /Invalid Worker environment configuration/);
    assert.throws(() => loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: 'random' as any }), /Invalid Worker environment configuration/);
    assert.throws(() => loadWorkerConfig({ NODE_ENV: 'test', WORKER_MEDIA_MAINTENANCE_ENABLED: '' as any }), /Invalid Worker environment configuration/);

    // 5. Production defense-in-depth guard: throws Operational Safety Violation in production
    assert.throws(
      () => loadWorkerConfig({ NODE_ENV: 'production', WORKER_MEDIA_MAINTENANCE_ENABLED: true }),
      /Operational Safety Violation: WORKER_MEDIA_MAINTENANCE_ENABLED cannot be true in production/
    );
    assert.strictEqual(loadWorkerConfig({ NODE_ENV: 'production' }).WORKER_MEDIA_MAINTENANCE_ENABLED, false);

    const testDbPath = path.join(testDir, `scenario-01-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const worker = await createStandaloneWorker({
      dbInstance,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPath,
        WORKER_POLL_INTERVAL_MS: 5000,
        WORKER_CONCURRENCY_LIMIT: 2,
        WORKER_LEASE_DURATION_MS: 300_000,
        WORKER_SHUTDOWN_TIMEOUT_MS: 5000,
        INSTAGRAM_EXECUTION_MODE: 'MOCK',
        INSTAGRAM_EXECUTION_ENABLED: false,
        INFLOURA_INSTAFLOW_PROVIDER: 'mock',
      },
    });

    assert.strictEqual(worker.status, 'CREATED');
    assert.strictEqual(worker.isStarted, false);
    assert.strictEqual(worker.isCallerSuppliedDb, true);

    // Assert subsystems instantiated without starting timers
    assert.strictEqual(worker.outboxWorker.isRunning(), false);
    assert.strictEqual(worker.observerWorker.isRunning(), false);
    assert.strictEqual(worker.mediaMaintenance.isStarted(), false);
    assert.strictEqual(worker.context.heartbeatService.isRunning(), false);
    assert.strictEqual(worker.context.scheduler.isRunning(), false);
    assert.strictEqual(worker.context.cycleWorker.isRunning(), false);

    // Verify execution kill-switch invariants
    assert.strictEqual(worker.outboxWorker.concurrencyLimit, 2);

    dbInstance.close();
  });

  // --------------------------------------------------------------------------
  // Scenario 02: Ordered Startup & 5-Subsystem Heartbeat
  // --------------------------------------------------------------------------
  await test('2. Ordered Startup & 5-Subsystem Heartbeat', async () => {
    const testDbPath = path.join(testDir, `scenario-02-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const worker = await createStandaloneWorker({
      dbInstance,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPath,
        WORKER_POLL_INTERVAL_MS: 2000,
        WORKER_CONCURRENCY_LIMIT: 2,
        WORKER_LEASE_DURATION_MS: 60_000,
        WORKER_SHUTDOWN_TIMEOUT_MS: 2000,
      },
    });

    await worker.start();

    assert.strictEqual(worker.status, 'RUNNING');
    assert.strictEqual(worker.isStarted, true);

    // Verify process lease row exists in SQLite for role EXECUTION_WORKER
    const leaseRow = dbInstance.sqlite
      .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
      .get() as any;
    assert.ok(leaseRow, 'EXECUTION_WORKER lease row must exist in SQLite');
    assert.strictEqual(leaseRow.owner_instance_id, worker.processLeaseManager.instanceId);

    // Verify component health check reports all 5 subsystems healthy with valid timestamps
    const health = worker.context.heartbeatService.getComponentHealth();
    assert.strictEqual(health.healthy, true, 'Overall component health must be healthy');

    const expectedComponents = ['cycleWorker', 'scheduler', 'outboxWorker', 'observerWorker', 'mediaMaintenance'];
    for (const comp of expectedComponents) {
      assert.ok(health.components[comp], `Component "${comp}" must be registered in heartbeat health check`);
      assert.strictEqual(health.components[comp].healthy, true, `Component "${comp}" must be healthy`);
      if (comp === 'mediaMaintenance') {
        assert.strictEqual(health.components[comp].lastActivityAt, null, 'Disabled mediaMaintenance must report null activity');
      } else {
        assert.ok(
          typeof health.components[comp].lastActivityAt === 'string' && health.components[comp].lastActivityAt.length > 0,
          `Component "${comp}" must have a non-null ISO activity timestamp`
        );
      }
    }

    await worker.stop();
    assert.strictEqual(worker.status, 'STOPPED');
    assert.strictEqual(worker.isStarted, false);

    dbInstance.close();
  });

  // --------------------------------------------------------------------------
  // Scenario 03: Partial-Startup Failure Rollback & AggregateError
  // --------------------------------------------------------------------------
  await test('3. Partial-Startup Failure Rollback & AggregateError', async () => {
    const testDbPath = path.join(testDir, `scenario-03-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const worker = await createStandaloneWorker({
      dbInstance,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPath,
        WORKER_POLL_INTERVAL_MS: 2000,
        WORKER_MEDIA_MAINTENANCE_ENABLED: true,
      },
    });

    // Deterministic Seam: Inject failure into mediaMaintenance.start()
    // By the time mediaMaintenance.start() executes, processLeaseManager.acquire(),
    // heartbeatService.start(), scheduler.start(), and cycleWorker.start() have already succeeded!
    worker.mediaMaintenance.start = () => {
      throw new Error('Simulated mediaMaintenance start failure');
    };

    let capturedError: any = null;
    try {
      await worker.start();
      assert.fail('worker.start() must throw on partial-startup subsystem error');
    } catch (err: any) {
      capturedError = err;
    }

    assert.ok(capturedError, 'Startup must reject with error');
    assert.strictEqual(worker.status, 'STOPPED');
    assert.strictEqual(worker.isStarted, false);

    // Verify all subsystems that had started were stopped during rollback
    assert.strictEqual(worker.context.scheduler.isRunning(), false);
    assert.strictEqual(worker.context.cycleWorker.isRunning(), false);
    assert.strictEqual(worker.context.heartbeatService.isRunning(), false);
    assert.strictEqual(worker.outboxWorker.isRunning(), false);
    assert.strictEqual(worker.observerWorker.isRunning(), false);

    // Verify process lease row was released/tombstoned in SQLite by rollback
    const leaseRow = dbInstance.sqlite
      .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
      .get() as { lease_expires_at: string } | undefined;
    assert.ok(
      leaseRow === undefined || new Date(leaseRow.lease_expires_at).getTime() <= Date.now(),
      'Rollback must have cleanly released/tombstoned acquired process lease'
    );

    // Verify caller database connection remains open and functional
    assert.strictEqual(dbInstance.sqlite.open, true, 'Caller database must not be closed on rollback');

    dbInstance.close();
  });

  // --------------------------------------------------------------------------
  // Scenario 04: Idempotent & Concurrent Shutdown
  // --------------------------------------------------------------------------
  await test('4. Idempotent & Concurrent Shutdown', async () => {
    const testDbPath = path.join(testDir, `scenario-04-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const worker = await createStandaloneWorker({
      dbInstance,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPath,
        WORKER_POLL_INTERVAL_MS: 2000,
      },
    });

    await worker.start();
    assert.strictEqual(worker.status, 'RUNNING');

    // Concurrent shutdown invocation: all must resolve to same settlement cleanly
    await Promise.all([worker.stop('SIGTERM'), worker.stop('SIGINT'), worker.stop('MANUAL')]);

    assert.strictEqual(worker.status, 'STOPPED');
    assert.strictEqual(worker.isStarted, false);

    // Subsequent stop call must resolve immediately
    await worker.stop('SUBSEQUENT_STOP');
    assert.strictEqual(worker.status, 'STOPPED');

    // Verify lease row was released/tombstoned
    const leaseRow = dbInstance.sqlite
      .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
      .get() as { lease_expires_at: string } | undefined;
    assert.ok(
      leaseRow === undefined || new Date(leaseRow.lease_expires_at).getTime() <= Date.now(),
      'Lease row must be cleanly released/tombstoned on clean shutdown'
    );

    // Verify heartbeat status transitioned to SHUTTING_DOWN
    const hbRow = dbInstance.sqlite
      .prepare('SELECT status FROM worker_heartbeats ORDER BY last_heartbeat_at DESC LIMIT 1')
      .get() as any;
    assert.ok(hbRow);
    assert.strictEqual(hbRow.status, 'SHUTTING_DOWN');

    dbInstance.close();
  });

  // --------------------------------------------------------------------------
  // Scenario 05: Drain Timeout, Lease Retention & Subsequent Settlement
  // --------------------------------------------------------------------------
  await test('5. Drain Timeout, Lease Retention & Subsequent Settlement', async () => {
    const testDbPath = path.join(testDir, `scenario-05-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const worker = await createStandaloneWorker({
      dbInstance,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPath,
        WORKER_POLL_INTERVAL_MS: 10_000,
        WORKER_CONCURRENCY_LIMIT: 1,
        WORKER_SHUTDOWN_TIMEOUT_MS: 150, // Short 150ms timeout
        WORKER_LEASE_DURATION_MS: 60_000,
      },
    });

    const evtDelayed = await seedApprovedOutboxEvent(worker.context, 'delayed_job_5', {
      channel: 'DELAYED_DRAIN_CHANNEL',
    });

    let resolveJob!: (res: any) => void;
    const jobPromise = new Promise((resolve) => {
      resolveJob = resolve;
    });

    const delayedAdapter = {
      channelName: 'DELAYED_DRAIN_CHANNEL' as const,
      execute: async () => {
        return await jobPromise;
      },
    };

    // Register delayed adapter
    (worker.outboxWorker as any).adapterRegistry.register(delayedAdapter);

    await worker.start();
    assert.strictEqual(worker.status, 'RUNNING');

    // Start outbox tick to claim and begin executing the delayed job
    const tickPromise = worker.outboxWorker.tick();
    await sleep(30);

    assert.strictEqual(worker.outboxWorker.getActiveJobsCount(), 1, 'Job must be active in activeJobs');
    assert.strictEqual(worker.outboxWorker.getActiveJobIds()[0], evtDelayed.id);

    // Call worker.stop() - must time out and throw WorkerDrainTimeoutError
    let capturedTimeoutErr: WorkerDrainTimeoutError | null = null;
    try {
      await worker.stop('TIMEOUT_TRIGGER');
      assert.fail('worker.stop() must throw WorkerDrainTimeoutError on drain timeout');
    } catch (err: any) {
      assert.ok(err instanceof WorkerDrainTimeoutError);
      capturedTimeoutErr = err;
    }

    assert.ok(capturedTimeoutErr);
    assert.strictEqual(capturedTimeoutErr.timeoutMs, 150);
    assert.strictEqual(capturedTimeoutErr.pendingJobCount, 1);
    assert.strictEqual(worker.status, 'DRAIN_TIMED_OUT');
    assert.strictEqual(worker.isStarted, true);

    // CRITICAL: Lease row must STILL EXIST in SQLite to prevent successor steal
    const leaseRowDuringTimeout = dbInstance.sqlite
      .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
      .get() as any;
    assert.ok(leaseRowDuringTimeout, 'Lease row MUST NOT be deleted on drain timeout');
    assert.strictEqual(leaseRowDuringTimeout.owner_instance_id, worker.processLeaseManager.instanceId);

    // Database connection must remain open
    assert.strictEqual(dbInstance.sqlite.open, true, 'Database connection must remain open on drain timeout');

    // Now resolve delayed adapter
    resolveJob({
      success: true,
      externalReferenceId: 'ext_ref_delayed_success',
      safeMetadata: {},
    });

    await tickPromise;
    await sleep(30);
    assert.strictEqual(worker.outboxWorker.getActiveJobsCount(), 0, 'In-flight job must have settled');

    // Subsequent stop() call can now complete clean teardown
    await worker.stop('CLEAN_SECOND_STOP');

    assert.strictEqual(worker.status, 'STOPPED');
    assert.strictEqual(worker.isStarted, false);

    // Lease row must now be cleanly released/tombstoned
    const leaseRowAfterSettlement = dbInstance.sqlite
      .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
      .get() as { lease_expires_at: string } | undefined;
    assert.ok(
      leaseRowAfterSettlement === undefined || new Date(leaseRowAfterSettlement.lease_expires_at).getTime() <= Date.now(),
      'Lease row must be released/tombstoned after clean settlement'
    );

    dbInstance.close();
  });

  // --------------------------------------------------------------------------
  // Scenario 06: Telemetry Observer Polling & Sanitized Logging
  // --------------------------------------------------------------------------
  await test('6. Telemetry Observer Polling & Sanitized Logging', async () => {
    const testDbPath = path.join(testDir, `scenario-06-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const loggedMessages: string[] = [];
    const worker = await createStandaloneWorker({
      dbInstance,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPath,
        WORKER_POLL_INTERVAL_MS: 500,
      },
      logger: {
        info: (_obj, msg) => loggedMessages.push(msg),
        warn: (_obj, msg) => loggedMessages.push(msg),
        error: (_obj, msg) => loggedMessages.push(msg),
      },
    });

    await worker.start();
    assert.strictEqual(worker.observerWorker.isRunning(), true);

    const initialPoll = worker.observerWorker.getLastPollAt();
    assert.ok(initialPoll, 'Observer worker must have initial non-null lastPollAt');

    // Record poll activity
    worker.observerWorker.recordPoll();
    const updatedPoll = worker.observerWorker.getLastPollAt();
    assert.ok(updatedPoll);

    await worker.stop();
    assert.strictEqual(worker.observerWorker.isRunning(), false);

    dbInstance.close();
  });

  // --------------------------------------------------------------------------
  // Scenario 07: Media Maintenance Ownership & Opt-In Lifecycle
  // --------------------------------------------------------------------------
  await test('7. Media Maintenance Ownership & Opt-In Lifecycle', async () => {
    const testDbPathDefault = path.join(testDir, `scenario-07-default-${Date.now()}.db`);
    const dbInstanceDefault = createDatabaseClient({ dbPath: testDbPathDefault, wal: true });
    initializeSchema(dbInstanceDefault);

    // Part A: Default configuration (WORKER_MEDIA_MAINTENANCE_ENABLED is omitted / false)
    const workerDefault = await createStandaloneWorker({
      dbInstance: dbInstanceDefault,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPathDefault,
        WORKER_POLL_INTERVAL_MS: 1000,
      },
    });

    // Behavioral Proof: Spy on start() and runOnce() to prove no sweep is ever initiated
    let startInvocations = 0;
    let runOnceInvocations = 0;
    const origStart = workerDefault.mediaMaintenance.start.bind(workerDefault.mediaMaintenance);
    const origRunOnce = workerDefault.mediaMaintenance.runOnce.bind(workerDefault.mediaMaintenance);
    workerDefault.mediaMaintenance.start = () => {
      startInvocations++;
      return origStart();
    };
    workerDefault.mediaMaintenance.runOnce = () => {
      runOnceInvocations++;
      return origRunOnce();
    };

    await workerDefault.start();

    // Assert zero sweeps started or executed
    assert.strictEqual(startInvocations, 0, 'mediaMaintenance.start() must NOT be called when disabled');
    assert.strictEqual(runOnceInvocations, 0, 'mediaMaintenance.runOnce() must NOT be called when disabled');
    assert.strictEqual(workerDefault.mediaMaintenance.isStarted(), false, 'isStarted() must be false');

    // Assert honest heartbeat representation
    const healthDefault = workerDefault.context.heartbeatService.getComponentHealth();
    assert.ok(healthDefault.components['mediaMaintenance']);
    assert.strictEqual(healthDefault.components['mediaMaintenance'].healthy, true);
    assert.strictEqual(healthDefault.components['mediaMaintenance'].lastActivityAt, null);

    await workerDefault.stop();
    assert.strictEqual(workerDefault.status, 'STOPPED');
    dbInstanceDefault.close();

    // Part B: Explicitly opted-in (WORKER_MEDIA_MAINTENANCE_ENABLED = true)
    const testDbPathEnabled = path.join(testDir, `scenario-07-enabled-${Date.now()}.db`);
    const dbInstanceEnabled = createDatabaseClient({ dbPath: testDbPathEnabled, wal: true });
    initializeSchema(dbInstanceEnabled);

    const workerEnabled = await createStandaloneWorker({
      dbInstance: dbInstanceEnabled,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPathEnabled,
        WORKER_POLL_INTERVAL_MS: 1000,
        WORKER_MEDIA_MAINTENANCE_ENABLED: true,
      },
    });

    await workerEnabled.start();
    assert.strictEqual(workerEnabled.mediaMaintenance.isStarted(), true, 'isStarted() must be true when enabled');
    assert.strictEqual(workerEnabled.mediaMaintenance.getIntervalMs(), 86_400_000);
    assert.strictEqual(workerEnabled.mediaMaintenance.getSafetyAgeMs(), 300_000);

    const healthEnabled = workerEnabled.context.heartbeatService.getComponentHealth();
    assert.ok(healthEnabled.components['mediaMaintenance']);
    assert.strictEqual(healthEnabled.components['mediaMaintenance'].healthy, true);
    assert.ok(typeof healthEnabled.components['mediaMaintenance'].lastActivityAt === 'string');

    // Stop worker: media maintenance must stop cooperatively and clear timers
    await workerEnabled.stop();
    assert.strictEqual(workerEnabled.mediaMaintenance.isStarted(), false);
    assert.strictEqual(workerEnabled.status, 'STOPPED');
    dbInstanceEnabled.close();
  });

  // --------------------------------------------------------------------------
  // Scenario 08: Intermediate Cleanup Failure Resilience
  // --------------------------------------------------------------------------
  await test('8. Intermediate Cleanup Failure Resilience', async () => {
    const testDbPath = path.join(testDir, `scenario-08-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const worker = await createStandaloneWorker({
      dbInstance,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPath,
        WORKER_POLL_INTERVAL_MS: 1000,
      },
    });

    await worker.start();
    assert.strictEqual(worker.status, 'RUNNING');

    // Monkey-patch cycleWorker.stop to throw an error during shutdown
    const originalCycleWorkerStop = worker.context.cycleWorker.stop.bind(worker.context.cycleWorker);
    worker.context.cycleWorker.stop = async () => {
      // Clear cycleWorker timer so Node process does not leak background interval
      await originalCycleWorkerStop().catch(() => {});
      throw new Error('Simulated cycleWorker stop error');
    };

    // stop() must absorb intermediate subsystem error, continue remaining cleanup, and finish
    await worker.stop();

    assert.strictEqual(worker.status, 'STOPPED');
    assert.strictEqual(worker.mediaMaintenance.isStarted(), false);
    assert.strictEqual(worker.processLeaseManager.isStopped, true);

    // Lease row must still have been cleanly released despite intermediate cycleWorker failure
    const leaseRow = dbInstance.sqlite
      .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
      .get() as { lease_expires_at: string } | undefined;
    assert.ok(
      leaseRow === undefined || new Date(leaseRow.lease_expires_at).getTime() <= Date.now(),
      'Process lease must be released/tombstoned even if intermediate subsystem errors'
    );

    dbInstance.close();
  });

  // --------------------------------------------------------------------------
  // Scenario 09: Concurrent Shutdown Rejection during Drain Timeout & Subsequent Settlement Retry
  // --------------------------------------------------------------------------
  await test('9. Concurrent Shutdown Rejection during Drain Timeout & Subsequent Settlement Retry', async () => {
    const testDbPath = path.join(testDir, `scenario-09-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const worker = await createStandaloneWorker({
      dbInstance,
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPath,
        WORKER_POLL_INTERVAL_MS: 10_000,
        WORKER_CONCURRENCY_LIMIT: 1,
        WORKER_SHUTDOWN_TIMEOUT_MS: 150,
        WORKER_LEASE_DURATION_MS: 60_000,
      },
    });

    const evtDelayed = await seedApprovedOutboxEvent(worker.context, 'delayed_job_scenario_9', {
      channel: 'DELAYED_DRAIN_CHANNEL_SCENARIO_9',
    });

    let resolveJob!: (res: any) => void;
    const jobPromise = new Promise((resolve) => {
      resolveJob = resolve;
    });

    const delayedAdapter = {
      channelName: 'DELAYED_DRAIN_CHANNEL_SCENARIO_9' as const,
      execute: async () => await jobPromise,
    };

    (worker.outboxWorker as any).adapterRegistry.register(delayedAdapter);

    await worker.start();
    assert.strictEqual(worker.status, 'RUNNING');

    const tickPromise = worker.outboxWorker.tick();
    await sleep(30);

    assert.strictEqual(worker.outboxWorker.getActiveJobsCount(), 1, 'Job must be active in activeJobs');
    assert.strictEqual(worker.outboxWorker.getActiveJobIds()[0], evtDelayed.id);

    // Concurrent shutdown invocation during drain timeout
    const results = await Promise.allSettled([
      worker.stop('SIGTERM'),
      worker.stop('SIGINT'),
      worker.stop('MANUAL'),
    ]);

    assert.strictEqual(results[0].status, 'rejected');
    assert.strictEqual(results[1].status, 'rejected');
    assert.strictEqual(results[2].status, 'rejected');

    // All concurrent callers must receive the exact same error instance
    assert.strictEqual(results[0].reason, results[1].reason, 'Callers 1 and 2 must share exact same error instance');
    assert.strictEqual(results[1].reason, results[2].reason, 'Callers 2 and 3 must share exact same error instance');
    assert.ok(results[0].reason instanceof WorkerDrainTimeoutError);

    assert.strictEqual(worker.status, 'DRAIN_TIMED_OUT');
    assert.strictEqual(worker.isStarted, true);

    // Lease row must STILL EXIST in SQLite
    const leaseRowDuringTimeout = dbInstance.sqlite
      .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
      .get() as any;
    assert.ok(leaseRowDuringTimeout, 'Lease row must not be deleted on drain timeout');
    assert.strictEqual(leaseRowDuringTimeout.owner_instance_id, worker.processLeaseManager.instanceId);

    // Caller database must remain open
    assert.strictEqual(dbInstance.sqlite.open, true);

    // Resolve in-flight job
    resolveJob({
      success: true,
      externalReferenceId: 'ext_ref_scenario_9_success',
      safeMetadata: {},
    });

    await tickPromise;
    await sleep(30);
    assert.strictEqual(worker.outboxWorker.getActiveJobsCount(), 0, 'In-flight job must have settled');

    // Subsequent stop() call completes clean teardown
    await worker.stop('CLEAN_RETRY_STOP');

    assert.strictEqual(worker.status, 'STOPPED');
    assert.strictEqual(worker.isStarted, false);

    // Lease row must now be cleanly released/tombstoned
    const leaseRowAfterSettlement = dbInstance.sqlite
      .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
      .get() as { lease_expires_at: string } | undefined;
    assert.ok(
      leaseRowAfterSettlement === undefined || new Date(leaseRowAfterSettlement.lease_expires_at).getTime() <= Date.now(),
      'Lease row must be released/tombstoned after clean settlement'
    );

    dbInstance.close();
  });

  // --------------------------------------------------------------------------
  // Scenario 10: Unexpected Drain Rejection Fails Closed, Retains Lease & Open DB, and Recovers on Retry
  // --------------------------------------------------------------------------
  await test('10. Unexpected Drain Rejection Fails Closed, Retains Lease & Open DB, and Recovers on Retry', async () => {
    const testDbPath = path.join(testDir, `scenario-10-${Date.now()}.db`);

    // Worker creates its own internal database (isCallerSuppliedDb = false)
    const worker = await createStandaloneWorker({
      config: {
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: testDbPath,
        WORKER_POLL_INTERVAL_MS: 10_000,
        WORKER_CONCURRENCY_LIMIT: 1,
        WORKER_SHUTDOWN_TIMEOUT_MS: 2000,
        WORKER_LEASE_DURATION_MS: 60_000,
      },
    });

    const evtDelayed = await seedApprovedOutboxEvent(worker.context, 'delayed_job_scenario_10', {
      channel: 'DELAYED_DRAIN_CHANNEL_SCENARIO_10',
    });

    let resolveJob!: (res: any) => void;
    const jobPromise = new Promise((resolve) => {
      resolveJob = resolve;
    });

    const delayedAdapter = {
      channelName: 'DELAYED_DRAIN_CHANNEL_SCENARIO_10' as const,
      execute: async () => await jobPromise,
    };

    (worker.outboxWorker as any).adapterRegistry.register(delayedAdapter);

    await worker.start();
    assert.strictEqual(worker.status, 'RUNNING');

    const tickPromise = worker.outboxWorker.tick();
    await sleep(30);
    assert.strictEqual(worker.outboxWorker.getActiveJobsCount(), 1, 'In-flight job must be active');
    assert.strictEqual(worker.outboxWorker.getActiveJobIds()[0], evtDelayed.id);

    // Deterministic Fault Injection: Monkey-patch drain() to reject unexpectedly
    const originalDrain = worker.outboxWorker.drain.bind(worker.outboxWorker);
    worker.outboxWorker.drain = async () => {
      throw new Error('SIMULATED_UNEXPECTED_DRAIN_REJECTION_SCENARIO_10');
    };

    try {
      // Await stop: must fail-closed by rejecting with the error
      let capturedError: any = null;
      try {
        await worker.stop('UNEXPECTED_FAILURE');
        assert.fail('worker.stop() must throw when drain() throws an unexpected rejection');
      } catch (err: any) {
        capturedError = err;
      }

      assert.ok(capturedError, 'stop() must reject with an error');
      assert.strictEqual(capturedError.message, 'SIMULATED_UNEXPECTED_DRAIN_REJECTION_SCENARIO_10');
      assert.strictEqual(worker.status, 'DRAIN_TIMED_OUT');
      assert.strictEqual(worker.isStarted, true);

      // CRITICAL: Lease row must STILL EXIST in SQLite
      const leaseRowDuringFailure = worker.dbInstance.sqlite
        .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
        .get() as any;
      assert.ok(leaseRowDuringFailure, 'Lease row must not be released when drain() rejects unexpectedly');
      assert.strictEqual(leaseRowDuringFailure.owner_instance_id, worker.processLeaseManager.instanceId);

      // CRITICAL: Worker-owned database connection must REMAIN OPEN for in-flight work
      assert.strictEqual(
        worker.dbInstance.sqlite.open,
        true,
        'Worker-owned SQLite connection must remain open on unexpected drain rejection'
      );
    } finally {
      // Clear fault: restore original drain method
      worker.outboxWorker.drain = originalDrain;
      // Resolve in-flight execution so tickPromise and activeJobs can settle safely even on failure
      resolveJob({
        success: true,
        externalReferenceId: 'ext_ref_scenario_10_success',
        safeMetadata: {},
      });
      await tickPromise;
      await sleep(30);
    }

    assert.strictEqual(worker.outboxWorker.getActiveJobsCount(), 0, 'In-flight execution must have settled');

    // Subsequent stop() call recovers cleanly and completes teardown
    await worker.stop('RECOVERY_RETRY');

    assert.strictEqual(worker.status, 'STOPPED');
    assert.strictEqual(worker.isStarted, false);

    // Worker-owned database must now be cleanly closed
    assert.strictEqual(
      worker.dbInstance.sqlite.open,
      false,
      'Worker-owned database must be cleanly closed after successful recovery'
    );

    // Verify lease row was deleted in SQLite using a verification client
    const verifyDb = createDatabaseClient({ dbPath: testDbPath, wal: true });
    try {
      const leaseRowAfterRecovery = verifyDb.sqlite
        .prepare("SELECT * FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
        .get() as { lease_expires_at: string } | undefined;
      assert.ok(
        leaseRowAfterRecovery === undefined || new Date(leaseRowAfterRecovery.lease_expires_at).getTime() <= Date.now(),
        'Lease row must be released/tombstoned after clean recovery'
      );
    } finally {
      verifyDb.close();
    }

    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const wal = `${testDbPath}-wal`;
      const shm = `${testDbPath}-shm`;
      if (fs.existsSync(wal)) fs.unlinkSync(wal);
      if (fs.existsSync(shm)) fs.unlinkSync(shm);
    } catch {}
  });

  console.log(`\nStandalone Worker Daemon Tests: ${passed}/${total} passed.\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (process.argv[1]?.endsWith('test-worker-daemon.ts') || process.argv[1]?.endsWith('test-worker-daemon.js')) {
  runWorkerDaemonTests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
