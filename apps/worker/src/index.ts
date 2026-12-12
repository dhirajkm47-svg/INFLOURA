import crypto from 'node:crypto';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  checkpointDatabaseSafely,
  SqliteVideoEditingJobRepository,
  SqliteCredentialVaultRepository,
  type DatabaseInstance,
} from '@infloura/database';
import type { SocialPlatform } from '@infloura/schemas';
import {
  createApplicationContext,
  Aes256GcmVault,
  CredentialRefreshLeaseManager,
  CredentialRefreshWorker,
  CredentialRevocationWorker,
  createOAuthPlatformClient,
  loadOAuthProviderConfig,
  ExecutionWorker,
  TelemetryObserverWorker,
  MockTelemetryObserverProvider,
  AdapterRegistry,
  MockExecutionAdapter,
  InstagramExecutionAdapter,
  MediaMaintenanceService,
  WorkerDrainTimeoutError,
  DatabaseProcessLeaseManager,
  createMediaRuntimeCore,
  VideoEditingWorker,
  AiScenePlanningWorker,
  type MediaRuntimeCore,
  type ApplicationContext,
  type IOAuthPlatformClient,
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
  r2FetchFn?: typeof fetch | undefined;
  logger?: {
    info?: (obj: unknown, msg: string) => void;
    warn?: (obj: unknown, msg: string) => void;
    error?: (obj: unknown, msg: string) => void;
  } | undefined;
  socialLifecycleOptions?: {
    vault?: Aes256GcmVault | undefined;
    platformClientResolver?: ((provider: SocialPlatform) => IOAuthPlatformClient) | undefined;
    fetchImpl?: typeof fetch | undefined;
  } | undefined;
}

export interface StandaloneWorkerInstance {
  readonly context: ApplicationContext;
  readonly dbInstance: DatabaseInstance;
  readonly mediaRuntime: MediaRuntimeCore;
  readonly outboxWorker: ExecutionWorker;
  readonly observerWorker: TelemetryObserverWorker;
  readonly socialRefreshWorker: CredentialRefreshWorker;
  readonly socialRevocationWorker: CredentialRevocationWorker;
  readonly mediaMaintenance: MediaMaintenanceService;
  readonly videoEditingWorker: VideoEditingWorker;
  readonly aiScenePlanningWorker: AiScenePlanningWorker;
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

  const allowImmediateDevWindow = process.env['NODE_ENV'] !== 'production';
  const context = createApplicationContext({
    dbInstance,
    allowImmediateDevWindow,
  });

  const resolvedMediaDir = path.resolve(config.INFLOURA_MANAGED_MEDIA_DIR);
  const mediaRuntime = await createMediaRuntimeCore({
    dbInstance,
    managedMediaDir: resolvedMediaDir,
    limitsProfile: config.INFLOURA_MEDIA_LIMITS_PROFILE ?? 'default',
    ffmpegPath: config.FFMPEG_PATH,
    ffprobePath: config.FFPROBE_PATH,
    storageProvider: config.INFLOURA_MEDIA_STORAGE_PROVIDER,
    r2: {
      accountId: config.INFLOURA_R2_ACCOUNT_ID,
      endpoint: config.INFLOURA_R2_ENDPOINT,
      bucket: config.INFLOURA_R2_BUCKET,
      accessKeyId: config.INFLOURA_R2_ACCESS_KEY_ID,
      secretAccessKey: config.INFLOURA_R2_SECRET_ACCESS_KEY,
      region: config.INFLOURA_R2_REGION,
      keyPrefix: config.INFLOURA_R2_KEY_PREFIX,
      scratchRootDir:
        config.INFLOURA_R2_SCRATCH_DIR ?? path.join(resolvedMediaDir, '.tmp', 'r2_scratch'),
      fetchFn: options?.r2FetchFn,
    },
  });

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
      logSanitized('warn', {}, 'EXECUTION_WORKER process lease fenced. Halting background workers.');
      outboxWorker.markStopped();
      socialRefreshWorker.markStopped();
      socialRevocationWorker.markStopped();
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

  // Social Credential Lifecycle Daemons (Step 5D Phase 4, Lazy Parity Guard)
  const effectiveIsProduction =
    config.NODE_ENV === 'production' || process.env['NODE_ENV'] === 'production';
  const credentialVaultRepo = new SqliteCredentialVaultRepository(dbInstance);
  let cachedSocialVault: Aes256GcmVault | null =
    !effectiveIsProduction && options?.socialLifecycleOptions?.vault
      ? options.socialLifecycleOptions.vault
      : null;

  const resolveSocialVault = (): Aes256GcmVault => {
    if (cachedSocialVault) return cachedSocialVault;
    const primaryKey =
      process.env['INFLOURA_CREDENTIAL_VAULT_KEY'] ||
      process.env['INFLOURA_ENCRYPTION_KEY'] ||
      (!effectiveIsProduction ? crypto.randomBytes(32) : undefined);
    cachedSocialVault = new Aes256GcmVault({
      primaryKey,
      keyVersion: 1,
      nodeEnv: effectiveIsProduction ? 'production' : config.NODE_ENV,
    });
    return cachedSocialVault;
  };

  const cachedPlatformClients = new Map<SocialPlatform, IOAuthPlatformClient>();
  const resolveSocialPlatformClient = (provider: SocialPlatform): IOAuthPlatformClient => {
    if (!effectiveIsProduction && options?.socialLifecycleOptions?.platformClientResolver) {
      return options.socialLifecycleOptions.platformClientResolver(provider);
    }
    const cached = cachedPlatformClients.get(provider);
    if (cached) return cached;
    const envConfig = loadOAuthProviderConfig(process.env);
    const client = createOAuthPlatformClient(provider, {
      config: {
        ...envConfig,
        nodeEnv: effectiveIsProduction ? 'production' : config.NODE_ENV,
        timeoutMs: config.SOCIAL_OAUTH_TIMEOUT_MS,
        allowMockOAuthInProd: false,
      },
      fetchImpl: !effectiveIsProduction ? options?.socialLifecycleOptions?.fetchImpl : undefined,
    });
    cachedPlatformClients.set(provider, client);
    return client;
  };

  const socialRefreshLeaseManager = new CredentialRefreshLeaseManager({
    credentialVaultRepo,
    vaultProvider: resolveSocialVault,
    platformClientResolver: resolveSocialPlatformClient,
    refreshLeaseDurationMs: config.SOCIAL_REFRESH_LEASE_DURATION_MS,
    logger: {
      info: (obj: unknown, msg: string) => logSanitized('info', obj, msg),
      warn: (obj: unknown, msg: string) => logSanitized('warn', obj, msg),
      error: (obj: unknown, msg: string) => logSanitized('error', obj, msg),
    },
  });

  const socialRefreshWorker = new CredentialRefreshWorker({
    credentialVaultRepo,
    leaseManager: socialRefreshLeaseManager,
    pollIntervalMs: config.SOCIAL_LIFECYCLE_POLL_INTERVAL_MS,
    refreshWindowMs: config.SOCIAL_REFRESH_WINDOW_MS,
    logger: {
      info: (obj: unknown, msg: string) => logSanitized('info', obj, msg),
      warn: (obj: unknown, msg: string) => logSanitized('warn', obj, msg),
      error: (obj: unknown, msg: string) => logSanitized('error', obj, msg),
    },
  });

  const socialRevocationWorker = new CredentialRevocationWorker({
    credentialVaultRepo,
    vaultProvider: resolveSocialVault,
    platformClientResolver: resolveSocialPlatformClient,
    pollIntervalMs: config.SOCIAL_LIFECYCLE_POLL_INTERVAL_MS,
    leaseDurationMs: config.SOCIAL_REFRESH_LEASE_DURATION_MS,
    maxAttempts: config.SOCIAL_REVOCATION_MAX_ATTEMPTS,
    logger: {
      info: (obj: unknown, msg: string) => logSanitized('info', obj, msg),
      warn: (obj: unknown, msg: string) => logSanitized('warn', obj, msg),
      error: (obj: unknown, msg: string) => logSanitized('error', obj, msg),
    },
  });

  let lastMediaMaintenanceAt: string | null = null;
  let lastMediaMaintenanceError: string | null = null;

  const mediaMaintenance = new MediaMaintenanceService({
    draftsRepo: context.repositories.drafts,
    assetStoreDir: mediaRuntime.managedMediaDir,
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

  const videoEditingJobRepo = new SqliteVideoEditingJobRepository(dbInstance);
  const videoEditingWorker = new VideoEditingWorker({
    jobRepo: videoEditingJobRepo,
    processor: mediaRuntime.renderProcessor,
    enabled: config.VIDEO_EDITING_WORKER_ENABLED === true,
    concurrencyLimit: 1,
    shutdownTimeoutMs: config.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS,
  });

  const aiScenePlanningWorker = new AiScenePlanningWorker({
    jobRepo: mediaRuntime.aiPlanningJobRepo,
    engine: mediaRuntime.aiScenePlanningEngine,
    workflowRepo: mediaRuntime.intelligentWorkflowRepo,
    orchestrator: mediaRuntime.intelligentOrchestrator,
    enabled: config.AI_SCENE_PLANNING_WORKER_ENABLED === true,
    concurrencyLimit: 1,
    shutdownTimeoutMs: config.WORKER_SHUTDOWN_TIMEOUT_MS,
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

      context.heartbeatService.registerComponent('socialRefreshWorker', {
        name: 'socialRefreshWorker',
        isHealthy: () => !socialRefreshWorker.isStalled(),
        getLastActivityAt: () => socialRefreshWorker.getLastPollAt(),
      });

      context.heartbeatService.registerComponent('socialRevocationWorker', {
        name: 'socialRevocationWorker',
        isHealthy: () => !socialRevocationWorker.isStalled(),
        getLastActivityAt: () => socialRevocationWorker.getLastPollAt(),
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
      if (config.VIDEO_EDITING_WORKER_ENABLED) {
        videoEditingWorker.start();
      }
      if (config.AI_SCENE_PLANNING_WORKER_ENABLED) {
        aiScenePlanningWorker.start();
      }
      outboxWorker.markStarted();
      observerWorker.markStarted();
      socialRefreshWorker.start();
      socialRevocationWorker.start();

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
      socialRefreshWorker.markStopped();
      socialRevocationWorker.markStopped();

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
      // 1. Halt polling timers & signal cooperative abort immediately
      outboxWorker.markStopped();
      observerWorker.markStopped();
      videoEditingWorker.markStopped();
      aiScenePlanningWorker.markStopped();
      socialRefreshWorker.markStopped();
      socialRevocationWorker.markStopped();
      if (outboxTimer) {
        clearInterval(outboxTimer);
        outboxTimer = null;
      }
      if (observerTimer) {
        clearInterval(observerTimer);
        observerTimer = null;
      }
      try {
        context.scheduler.stop();
      } catch (err) {
        logSanitized('error', { err }, 'Error during scheduler.stop');
      }

      // 2. Bounded execution & social lifecycle drain (Fail-Closed contract)
      let drainClean = false;
      let drainFailure: Error | null = null;

      try {
        const timeoutMs = config.WORKER_SHUTDOWN_TIMEOUT_MS;
        const [outboxRes, refreshRes, revocationRes] = await Promise.allSettled([
          outboxWorker.drain(timeoutMs),
          socialRefreshWorker.drain(timeoutMs),
          socialRevocationWorker.drain(timeoutMs),
        ]);

        const timedOutIds: string[] = [];
        let firstRejection: Error | null = null;

        if (outboxRes.status === 'rejected') {
          firstRejection =
            outboxRes.reason instanceof Error
              ? outboxRes.reason
              : new Error(String(outboxRes.reason));
        } else if (!outboxRes.value.drained) {
          timedOutIds.push(...outboxRes.value.activeJobIds);
        }

        if (refreshRes.status === 'rejected') {
          firstRejection ??=
            refreshRes.reason instanceof Error
              ? refreshRes.reason
              : new Error(String(refreshRes.reason));
        } else if (!refreshRes.value.drained) {
          timedOutIds.push(...refreshRes.value.activeCredentialIds);
        }

        if (revocationRes.status === 'rejected') {
          firstRejection ??=
            revocationRes.reason instanceof Error
              ? revocationRes.reason
              : new Error(String(revocationRes.reason));
        } else if (!revocationRes.value.drained) {
          timedOutIds.push(...revocationRes.value.activeCredentialIds);
        }

        if (firstRejection) {
          drainFailure = firstRejection;
        } else if (timedOutIds.length > 0) {
          drainFailure = new WorkerDrainTimeoutError(
            `Worker drain timed out after ${timeoutMs}ms with ${timedOutIds.length} active jobs/credentials in flight.`,
            timeoutMs,
            timedOutIds
          );
          logSanitized(
            'warn',
            {
              timeoutMs,
              timedOutCount: timedOutIds.length,
              activeIds: timedOutIds,
            },
            'Background worker drain timed out with active jobs or social credential tasks still in flight'
          );
        } else {
          drainClean = true;
        }
      } catch (err: unknown) {
        drainClean = false;
        drainFailure = err instanceof Error ? err : new Error(String(err));
        logSanitized('error', { err: drainFailure }, 'Error during worker drain');
      }

      // 3. Stop Cycle Worker
      try {
        await context.cycleWorker.stop();
      } catch (err) {
        logSanitized('error', { err }, 'Error during cycleWorker.stop');
      }

      // 4. Stop Media Maintenance Service (cooperative cancellation)
      if (config.WORKER_MEDIA_MAINTENANCE_ENABLED) {
        try {
          await mediaMaintenance.stop();
        } catch (err) {
          logSanitized('error', { err }, 'Error during mediaMaintenance.stop');
        }
      }

      // 5. Stop Observer & Optional Video/AI Workers BEFORE process lease release / SQLite close
      try {
        const videoDrain = await videoEditingWorker.stop();
        if (!videoDrain.drained) {
          drainClean = false;
          drainFailure ??= new WorkerDrainTimeoutError(
            `VideoEditingWorker drain timed out after ${config.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS}ms with ${videoDrain.timedOutCount} active job(s).`,
            config.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS,
            []
          );
          logSanitized('warn', { timedOutCount: videoDrain.timedOutCount }, 'VideoEditingWorker drain timed out');
        }
      } catch (err: unknown) {
        drainClean = false;
        const wrapped = err instanceof Error ? err : new Error(String(err));
        drainFailure ??= wrapped;
        logSanitized('error', { err: wrapped }, 'Error during videoEditingWorker.stop');
      }
      try {
        const aiDrain = await aiScenePlanningWorker.stop();
        if (!aiDrain.drained) {
          drainClean = false;
          drainFailure ??= new WorkerDrainTimeoutError(
            `AiScenePlanningWorker drain timed out after ${config.WORKER_SHUTDOWN_TIMEOUT_MS}ms with ${aiDrain.timedOutCount} active task(s).`,
            config.WORKER_SHUTDOWN_TIMEOUT_MS,
            []
          );
          logSanitized('warn', { timedOutCount: aiDrain.timedOutCount }, 'AiScenePlanningWorker drain timed out');
        }
      } catch (err: unknown) {
        drainClean = false;
        const wrapped = err instanceof Error ? err : new Error(String(err));
        drainFailure ??= wrapped;
        logSanitized('error', { err: wrapped }, 'Error during aiScenePlanningWorker.stop');
      }
      try {
        await observerWorker.stop();
      } catch (err) {
        logSanitized('error', { err }, 'Error during observerWorker.stop');
      }

      // 6. Process lease handling:
      // ONLY release lease if ALL workers drained cleanly AND no error occurred!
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
              const ckpt = checkpointDatabaseSafely(dbInstance.sqlite, { mode: 'TRUNCATE' });
              if (ckpt.busy) {
                logSanitized(
                  'warn',
                  { busyCount: ckpt.busyCount, logFrames: ckpt.logFrames },
                  'SQLite shutdown WAL checkpoint reported busy readers/writers; proceeding cleanly to close'
                );
              }
            } catch (err) {
              logSanitized('error', { err }, 'Error during checkpointDatabaseSafely');
            }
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
    mediaRuntime,
    outboxWorker,
    observerWorker,
    socialRefreshWorker,
    socialRevocationWorker,
    mediaMaintenance,
    videoEditingWorker,
    aiScenePlanningWorker,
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
