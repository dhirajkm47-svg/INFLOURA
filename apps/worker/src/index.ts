import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  type DatabaseInstance,
} from '@infloura/database';
import {
  createApplicationContext,
  ExecutionWorker,
  TelemetryObserverWorker,
  MockTelemetryObserverProvider,
  AdapterRegistry,
  MockExecutionAdapter,
  InstagramExecutionAdapter,
  MediaMaintenanceService,
  WorkerDrainTimeoutError,
  DatabaseProcessLeaseManager,
  type ApplicationContext,
} from '@infloura/tools';
import { SecretSanitizer } from '@infloura/shared';
import { loadWorkerConfig, type WorkerConfig } from './config.js';

export * from './config.js';

export type StandaloneWorkerStatus =
  | 'CREATED'
  | 'STARTING'
  | 'RUNNING'
  | 'STOPPING'
  | 'DRAIN_TIMED_OUT'
  | 'STOPPED';

export interface StandaloneWorkerOptions {
  config?: (Partial<WorkerConfig> & Record<string, unknown>) | undefined;
  dbInstance?: DatabaseInstance | undefined;
  logger?: {
    info?: (obj: unknown, msg: string) => void;
    warn?: (obj: unknown, msg: string) => void;
    error?: (obj: unknown, msg: string) => void;
  } | undefined;
}

export interface StandaloneWorkerInstance {
  readonly context: ApplicationContext;
  readonly dbInstance: DatabaseInstance;
  readonly outboxWorker: ExecutionWorker;
  readonly observerWorker: TelemetryObserverWorker;
  readonly mediaMaintenance: MediaMaintenanceService;
  readonly processLeaseManager: DatabaseProcessLeaseManager;
  readonly status: StandaloneWorkerStatus;
  readonly isStarted: boolean;
  readonly isCallerSuppliedDb: boolean;
  start: () => Promise<void>;
  stop: (signal?: string) => Promise<void>;
}

/**
 * Factory for the Standalone Background Worker Runtime.
 * Achieves dual-runtime parity with the Unified API Launcher for telemetry observation,
 * media maintenance, subsystem heartbeat registration, and bounded graceful shutdown.
 */
export async function createStandaloneWorker(
  options?: StandaloneWorkerOptions
): Promise<StandaloneWorkerInstance> {
  const config = loadWorkerConfig({
    NODE_ENV: (process.env.NODE_ENV as any) || 'test',
    ...options?.config,
  });
  const isCallerSuppliedDb = Boolean(options?.dbInstance);
  const dbInstance = options?.dbInstance ?? createDatabaseClient({ dbPath: config.INFLOURA_DB_PATH, wal: true });

  if (!isCallerSuppliedDb) {
    initializeSchema(dbInstance);
  }

  const context = createApplicationContext({ dbInstance });

  const logSanitized = (level: 'info' | 'warn' | 'error', obj: unknown, msg: string) => {
    const sanitizedMsg = SecretSanitizer.sanitizeString(msg);
    let sanitizedObj: unknown = obj;
    if (obj && typeof obj === 'object') {
      try {
        sanitizedObj = JSON.parse(SecretSanitizer.sanitizeString(JSON.stringify(obj)));
      } catch {
        sanitizedObj = '[UNSERIALIZABLE_OBJ]';
      }
    }
    if (options?.logger?.[level]) {
      options.logger[level]!(sanitizedObj, sanitizedMsg);
    } else {
      if (level === 'error') {
        console.error(`[INFLOURA Worker] ${sanitizedMsg}`, sanitizedObj);
      } else if (level === 'warn') {
        console.warn(`[INFLOURA Worker] ${sanitizedMsg}`, sanitizedObj);
      } else {
        console.log(`[INFLOURA Worker] ${sanitizedMsg}`, sanitizedObj);
      }
    }
  };

  const adapterRegistry = new AdapterRegistry();
  adapterRegistry.register(
    new InstagramExecutionAdapter(context.instaFlowClient, {
      config: {
        executionMode: config.INSTAGRAM_EXECUTION_MODE,
        executionEnabled: config.INSTAGRAM_EXECUTION_ENABLED,
      },
    })
  );
  adapterRegistry.register(new MockExecutionAdapter('MOCK_SOCIAL'));
  adapterRegistry.register(new MockExecutionAdapter('INSTAFLOW_API'));

  let outboxTimer: NodeJS.Timeout | null = null;
  let observerTimer: NodeJS.Timeout | null = null;

  const processLeaseManager = new DatabaseProcessLeaseManager(dbInstance.sqlite, {
    role: 'EXECUTION_WORKER',
    leaseDurationMs: config.WORKER_LEASE_DURATION_MS,
    onFenced: () => {
      logSanitized('warn', {}, 'EXECUTION_WORKER process lease fenced. Halting background outbox worker.');
      outboxWorker.markStopped();
      if (outboxTimer) {
        clearInterval(outboxTimer);
        outboxTimer = null;
      }
    },
  });

  context.cycleWorker.setProcessLeaseManager(processLeaseManager);
  context.orchestrator.setProcessLeaseManager(processLeaseManager);

  const outboxWorker = new ExecutionWorker(
    context.repositories.outbox,
    adapterRegistry,
    {
      workerId: processLeaseManager.instanceId,
      processLeaseManager,
      leaseDurationMs: config.WORKER_LEASE_DURATION_MS,
      observationRepo: context.repositories.observations,
      approvalRepo: context.repositories.approvals,
      allowImmediateDevWindow: process.env['NODE_ENV'] !== 'production',
      concurrencyLimit: config.WORKER_CONCURRENCY_LIMIT,
      shutdownTimeoutMs: config.WORKER_SHUTDOWN_TIMEOUT_MS,
    }
  );

  const observerProvider = new MockTelemetryObserverProvider();
  const observerWorker = new TelemetryObserverWorker(
    context.repositories.observations,
    context.analyticsEngine,
    observerProvider,
    {
      leaseDurationMs: config.WORKER_LEASE_DURATION_MS,
    }
  );

  let lastMediaMaintenanceAt: string | null = null;
  let lastMediaMaintenanceError: string | null = null;

  const mediaMaintenance = new MediaMaintenanceService({
    draftsRepo: context.repositories.drafts,
    assetStoreDir: path.resolve('./.infloura/assets/reels'),
    activeDraftIds: () => new Set<string>(), // In standalone worker Topology B, renders originate on API host
    intervalMs: 86_400_000,
    safetyAgeMs: 300_000,
    logger: {
      info: (obj: unknown, msg: string) => logSanitized('info', obj, msg),
      warn: (obj: unknown, msg: string) => {
        lastMediaMaintenanceError = typeof msg === 'string' ? msg : 'Media maintenance warning';
        logSanitized('warn', obj, msg);
      },
      error: (obj: unknown, msg: string) => {
        lastMediaMaintenanceError = typeof msg === 'string' ? msg : 'Media maintenance error';
        logSanitized('error', obj, msg);
      },
    },
  });

  let status: StandaloneWorkerStatus = 'CREATED';
  let isStarted = false;
  let activeShutdownPromise: Promise<void> | null = null;

  const start = async (): Promise<void> => {
    if (status !== 'CREATED' && status !== 'STOPPED') {
      throw new Error(`StandaloneWorker cannot start from state "${status}".`);
    }
    status = 'STARTING';

    try {
      // 1. Register component health checks with heartbeat service
      context.heartbeatService.registerComponent('outboxWorker', {
        name: 'outboxWorker',
        isHealthy: () => !outboxWorker.isStalled(),
        getLastActivityAt: () => outboxWorker.getLastPollAt(),
      });

      context.heartbeatService.registerComponent('observerWorker', {
        name: 'observerWorker',
        isHealthy: () => !observerWorker.isStalled(),
        getLastActivityAt: () => observerWorker.getLastPollAt(),
      });

      context.heartbeatService.registerComponent('mediaMaintenance', {
        name: 'mediaMaintenance',
        isHealthy: () => lastMediaMaintenanceError === null,
        getLastActivityAt: () =>
          config.WORKER_MEDIA_MAINTENANCE_ENABLED
            ? lastMediaMaintenanceAt ?? new Date().toISOString()
            : null,
      });

      // 2. Acquire single-process execution lease in SQLite
      await processLeaseManager.acquire();

      // 3. Launch background subsystems
      context.heartbeatService.start();
      context.scheduler.start();
      context.cycleWorker.start();
      if (config.WORKER_MEDIA_MAINTENANCE_ENABLED) {
        mediaMaintenance.start();
        lastMediaMaintenanceAt = new Date().toISOString();
      } else {
        logSanitized(
          'info',
          {},
          'MediaMaintenanceService disabled in standalone worker daemon (API host owns media reconciliation)'
        );
      }
      outboxWorker.markStarted();
      observerWorker.markStarted();

      // 4. Start polling timers
      outboxTimer = setInterval(() => {
        void outboxWorker.tick().catch((err) => {
          logSanitized('warn', { err }, 'Outbox worker tick error');
        });
      }, config.WORKER_POLL_INTERVAL_MS);

      observerTimer = setInterval(() => {
        void (async () => {
          try {
            await observerWorker.runOnce();
          } catch (err) {
            logSanitized('warn', { err }, 'Telemetry observer worker runOnce error');
          }
        })();
      }, config.WORKER_POLL_INTERVAL_MS);

      status = 'RUNNING';
      isStarted = true;
    } catch (startupErr) {
      status = 'STOPPED';
      isStarted = false;

      if (outboxTimer) {
        clearInterval(outboxTimer);
        outboxTimer = null;
      }
      if (observerTimer) {
        clearInterval(observerTimer);
        observerTimer = null;
      }
      outboxWorker.markStopped();
      observerWorker.markStopped();

      const rollbackErrors: unknown[] = [];

      try {
        await processLeaseManager.release();
      } catch (err) {
        rollbackErrors.push(err);
        logSanitized('error', { err }, 'Rollback failure in processLeaseManager.release');
      }

      try {
        await context.cycleWorker.stop();
      } catch (err) {
        rollbackErrors.push(err);
        logSanitized('error', { err }, 'Rollback failure in cycleWorker.stop');
      }

      if (config.WORKER_MEDIA_MAINTENANCE_ENABLED) {
        try {
          await mediaMaintenance.stop();
        } catch (err) {
          rollbackErrors.push(err);
          logSanitized('error', { err }, 'Rollback failure in mediaMaintenance.stop');
        }
      }

      try {
        context.scheduler.stop();
      } catch (err) {
        rollbackErrors.push(err);
        logSanitized('error', { err }, 'Rollback failure in scheduler.stop');
      }

      try {
        await context.heartbeatService.stop();
      } catch (err) {
        rollbackErrors.push(err);
        logSanitized('error', { err }, 'Rollback failure in heartbeatService.stop');
      }

      try {
        await observerWorker.stop();
      } catch (err) {
        rollbackErrors.push(err);
        logSanitized('error', { err }, 'Rollback failure in observerWorker.stop');
      }

      if (!isCallerSuppliedDb) {
        try {
          dbInstance.close();
        } catch (err) {
          rollbackErrors.push(err);
          logSanitized('error', { err }, 'Rollback failure in dbInstance.close');
        }
      }

      if (rollbackErrors.length > 0) {
        throw new AggregateError(
          [startupErr, ...rollbackErrors],
          'StandaloneWorker startup failed and rollback encountered secondary cleanup errors.'
        );
      }

      throw startupErr;
    }
  };

  const stop = async (signal = 'MANUAL'): Promise<void> => {
    if (status === 'STOPPING') {
      return activeShutdownPromise ?? Promise.resolve();
    }
    if (status === 'STOPPED') {
      return Promise.resolve();
    }

    status = 'STOPPING';

    const performShutdown = async (): Promise<void> => {
      logSanitized('info', { signal }, 'Initiating coordinated shutdown of standalone worker daemon');
      // 1. Halt polling timers immediately
      outboxWorker.markStopped();
      observerWorker.markStopped();
      if (outboxTimer) {
        clearInterval(outboxTimer);
        outboxTimer = null;
      }
      if (observerTimer) {
        clearInterval(observerTimer);
        observerTimer = null;
      }

      // 2. Bounded execution drain (Fail-Closed contract)
      let drainClean = false;
      let drainFailure: Error | null = null;

      try {
        const drainResult = await outboxWorker.drain(config.WORKER_SHUTDOWN_TIMEOUT_MS);
        if (drainResult.drained) {
          drainClean = true;
        } else {
          drainFailure = new WorkerDrainTimeoutError(
            `OutboxWorker drain timed out after ${config.WORKER_SHUTDOWN_TIMEOUT_MS}ms with ${drainResult.timedOutCount} active jobs in flight.`,
            config.WORKER_SHUTDOWN_TIMEOUT_MS,
            drainResult.activeJobIds
          );
          logSanitized(
            'warn',
            {
              timeoutMs: config.WORKER_SHUTDOWN_TIMEOUT_MS,
              timedOutCount: drainResult.timedOutCount,
              activeJobIds: drainResult.activeJobIds,
            },
            'ExecutionWorker drain timed out with active jobs still in flight'
          );
        }
      } catch (err: unknown) {
        drainClean = false;
        drainFailure = err instanceof Error ? err : new Error(String(err));
        logSanitized('error', { err: drainFailure }, 'Error during outboxWorker.drain');
      }

      // 3. Process lease handling:
      // ONLY release lease if drain is verified clean AND no error occurred!
      if (drainClean && !drainFailure) {
        try {
          await processLeaseManager.release();
        } catch (err) {
          logSanitized('error', { err }, 'Error during processLeaseManager.release');
        }
      } else {
        logSanitized(
          'warn',
          { role: 'EXECUTION_WORKER', instanceId: processLeaseManager.instanceId },
          'Retaining execution worker process lease because drain timed out or failed with unresolved executions.'
        );
      }

      // 4. Stop Scheduler
      try {
        context.scheduler.stop();
      } catch (err) {
        logSanitized('error', { err }, 'Error during scheduler.stop');
      }

      // 5. Stop Cycle Worker
      try {
        await context.cycleWorker.stop();
      } catch (err) {
        logSanitized('error', { err }, 'Error during cycleWorker.stop');
      }

      // 6. Stop Media Maintenance Service (cooperative cancellation)
      if (config.WORKER_MEDIA_MAINTENANCE_ENABLED) {
        try {
          await mediaMaintenance.stop();
        } catch (err) {
          logSanitized('error', { err }, 'Error during mediaMaintenance.stop');
        }
      }

      // 7. Stop Observer Worker
      try {
        await observerWorker.stop();
      } catch (err) {
        logSanitized('error', { err }, 'Error during observerWorker.stop');
      }

      // 8. Stop Heartbeat Service (emits SHUTTING_DOWN)
      try {
        await context.heartbeatService.stop();
      } catch (err) {
        logSanitized('error', { err }, 'Error during heartbeatService.stop');
      }

      // 9. Conditional Database Closure:
      // If drain is not clean or failed, DO NOT CLOSE SQLITE to avoid crashing in-flight writes.
      if (!isCallerSuppliedDb) {
        if (drainClean && !drainFailure) {
          if (dbInstance.sqlite.open) {
            try {
              dbInstance.close();
            } catch (err) {
              logSanitized('error', { err }, 'Error during dbInstance.close');
            }
          }
        } else {
          logSanitized(
            'error',
            {},
            'Preserving open SQLite database connection: in-flight executions remain unresolved.'
          );
        }
      }

      // 10. State Finalization
      if (drainFailure) {
        status = 'DRAIN_TIMED_OUT';
        isStarted = true;
        throw drainFailure;
      } else {
        status = 'STOPPED';
        isStarted = false;
      }
    };

    activeShutdownPromise = performShutdown().finally(() => {
      activeShutdownPromise = null;
    });

    return activeShutdownPromise;
  };

  return {
    context,
    dbInstance,
    outboxWorker,
    observerWorker,
    mediaMaintenance,
    processLeaseManager,
    get status() {
      return status;
    },
    get isStarted() {
      return isStarted;
    },
    get isCallerSuppliedDb() {
      return isCallerSuppliedDb;
    },
    start,
    stop,
  };
}

/**
 * Production CLI Startup Entrypoint
 */
export async function startWorkerDaemon(): Promise<void> {
  console.log('[INFLOURA Worker] Starting Standalone Worker Daemon...');
  const worker = await createStandaloneWorker();
  await worker.start();
  console.log(
    '[INFLOURA Worker] Worker Daemon running. Subsystems active: Scheduler, MarketingCycleWorker, OutboxWorker, ObserverWorker, MediaMaintenanceService, HeartbeatService'
  );

  let isShuttingDown = false;
  const shutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n[INFLOURA Worker] Received ${signal}. Initiating graceful shutdown...`);
    try {
      await worker.stop(signal);
      console.log('[INFLOURA Worker] Shutdown completed cleanly.');
      process.exit(0);
    } catch (err) {
      console.error('[INFLOURA Worker] Error during graceful shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

if (process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js')) {
  startWorkerDaemon().catch((err) => {
    console.error('[INFLOURA Worker] Fatal error in worker daemon:', err);
    process.exit(1);
  });
}
