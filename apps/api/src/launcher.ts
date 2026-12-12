import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import {
  createDatabaseClient,
  initializeSchema,
  checkpointDatabaseSafely,
  DatabaseBackupService,
  SqliteOAuthCredentialRepository,
  SqliteOAuthRevocationJobRepository,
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
  DraftMediaMutex,
  WorkerDrainTimeoutError,
  DatabaseProcessLeaseManager,
  VaultCipher,
  OAuthRevocationWorker,
  OAuthLifecycleService,
  VideoEditingWorker,
  AiScenePlanningWorker,
  ScheduledBackupService,
  R2MediaObjectStore,
  type ApplicationContext,
  type IOAuthPlatformClient,
} from '@infloura/tools';
import { SecretSanitizer } from '@infloura/shared';
import { loadConfig, type EnvConfig, loadWorkerConfig, type WorkerConfig } from './config/index.js';
import { buildServer } from './server.js';
import { createMediaRuntimeServices, type MediaRuntimeServices } from './media-runtime.js';
import { defaultProcessLimiter } from './routes/v1/content-drafts.js';

export type UnifiedRuntimeStatus =
  | 'CREATED'
  | 'STARTING'
  | 'RUNNING'
  | 'STOPPING'
  | 'DRAIN_TIMED_OUT'
  | 'STOPPED';

export interface UnifiedLauncherOptions {
  apiConfig?: EnvConfig | undefined;
  workerConfig?: (Partial<WorkerConfig> & Record<string, unknown>) | undefined;
  dbInstance?: DatabaseInstance | undefined;
  draftMediaMutex?: DraftMediaMutex | undefined;
  managedMediaDir?: string | undefined;
  contentDraftOptions?: any | undefined;
  socialLifecycleOptions?: {
    vault?: Aes256GcmVault | undefined;
    platformClientResolver?: ((provider: SocialPlatform) => IOAuthPlatformClient) | undefined;
    fetchImpl?: typeof fetch | undefined;
  } | undefined;
}

export interface UnifiedRuntimeInstance {
  server: FastifyInstance;
  context: ApplicationContext;
  dbInstance: DatabaseInstance;
  outboxWorker: ExecutionWorker;
  observerWorker: TelemetryObserverWorker;
  socialRefreshWorker: CredentialRefreshWorker;
  socialRevocationWorker: CredentialRevocationWorker;
  mediaMaintenance: MediaMaintenanceService;
  processLeaseManager: DatabaseProcessLeaseManager;
  draftMediaMutex: DraftMediaMutex;
  managedMediaDir: string;
  mediaRuntime: MediaRuntimeServices;
  videoEditingWorker: VideoEditingWorker;
  aiScenePlanningWorker: AiScenePlanningWorker;
  backupService: DatabaseBackupService;
  backupScheduler: ScheduledBackupService;
  revocationWorker?: OAuthRevocationWorker | undefined;
  lifecycleService?: OAuthLifecycleService | undefined;
  readonly status: UnifiedRuntimeStatus;
  readonly isStarted: boolean;
  start: () => Promise<string>;
  stop: (signal?: string) => Promise<void>;
}

/**
 * Factory for the Unified Production Runtime
 * Coordinates both Fastify REST API and Background Workers within a single process and persistent database boundary.
 */
export async function createUnifiedLauncher(options?: UnifiedLauncherOptions): Promise<UnifiedRuntimeInstance> {
  // 1. Validate Configurations before starting any component
  const apiConfig = options?.apiConfig ?? loadConfig();
  const workerConfigOverrides: Partial<WorkerConfig> = {
    NODE_ENV: apiConfig.NODE_ENV,
    INFLOURA_DB_PATH: apiConfig.INFLOURA_DB_PATH,
    LOG_LEVEL: apiConfig.LOG_LEVEL,
    ...(apiConfig.INFLOURA_MANAGED_MEDIA_DIR
      ? { INFLOURA_MANAGED_MEDIA_DIR: apiConfig.INFLOURA_MANAGED_MEDIA_DIR }
      : {}),
    ...(options?.managedMediaDir ? { INFLOURA_MANAGED_MEDIA_DIR: options.managedMediaDir } : {}),
    ...(options?.workerConfig as Partial<WorkerConfig> | undefined),
  };
  const workerConfig = loadWorkerConfig(workerConfigOverrides);

  // 1b. Resolve and prepare canonical managed media directory
  const rawMediaDir =
    options?.managedMediaDir ||
    apiConfig.INFLOURA_MANAGED_MEDIA_DIR ||
    workerConfig.INFLOURA_MANAGED_MEDIA_DIR ||
    process.env.INFLOURA_MANAGED_MEDIA_DIR ||
    './.infloura/assets/reels';
  const canonicalManagedMediaDir = path.resolve(rawMediaDir);

  try {
    await fs.mkdir(canonicalManagedMediaDir, { recursive: true });
    await fs.access(canonicalManagedMediaDir, constants.R_OK | constants.W_OK);
  } catch (err: unknown) {
    console.error(`[INFLOURA] Fatal error: Managed media directory "${canonicalManagedMediaDir}" is not accessible:`, err);
    throw err;
  }

  // 1c. Instantiate singleton shared DraftMediaMutex
  const draftMediaMutex = options?.draftMediaMutex ?? new DraftMediaMutex();

  // 2. Initialize Single Shared SQLite Connection with WAL mode
  const dbPath = apiConfig.INFLOURA_DB_PATH;
  const dbInstance =
    options?.dbInstance ??
    createDatabaseClient({
      dbPath,
      wal: true,
    });

  // Ensure schema tables exist
  initializeSchema(dbInstance);

  // 3. Create Shared Composition Root with SQLite Repositories & Unified Media Runtime
  const allowImmediateDevWindow = process.env['NODE_ENV'] !== 'production';
  const context = createApplicationContext({
    dbInstance,
    allowImmediateDevWindow,
  });
  const mediaRuntime = await createMediaRuntimeServices({
    config: apiConfig,
    dbInstance,
    managedMediaDir: canonicalManagedMediaDir,
  });

  // 4. Configure Execution Adapters
  const adapterRegistry = new AdapterRegistry();
  adapterRegistry.register(
    new InstagramExecutionAdapter(context.instaFlowClient, {
      config: {
        executionMode: workerConfig.INSTAGRAM_EXECUTION_MODE,
        executionEnabled: workerConfig.INSTAGRAM_EXECUTION_ENABLED,
      },
    })
  );
  adapterRegistry.register(new MockExecutionAdapter('MOCK_SOCIAL'));
  adapterRegistry.register(new MockExecutionAdapter('INSTAFLOW_API'));

  const processLeaseManager = new DatabaseProcessLeaseManager(dbInstance.sqlite, {
    role: 'EXECUTION_WORKER',
    leaseDurationMs: workerConfig.WORKER_LEASE_DURATION_MS,
    onFenced: () => {
      server.log.warn('EXECUTION_WORKER process lease fenced. Halting background workers.');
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
      leaseDurationMs: workerConfig.WORKER_LEASE_DURATION_MS,
      observationRepo: context.repositories.observations,
      approvalRepo: context.repositories.approvals,
      allowImmediateDevWindow: process.env['NODE_ENV'] !== 'production',
      concurrencyLimit: workerConfig.WORKER_CONCURRENCY_LIMIT,
      shutdownTimeoutMs: workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS,
    }
  );

  const observerProvider = new MockTelemetryObserverProvider();
  const observerWorker = new TelemetryObserverWorker(
    context.repositories.observations,
    context.analyticsEngine,
    observerProvider,
    {
      leaseDurationMs: workerConfig.WORKER_LEASE_DURATION_MS,
    }
  );

  // 4b. Initialize Video Editing, AI Scene Planning, Opt-In Backup Scheduler & Step 5D Social Lifecycle Daemons
  const videoEditingJobRepo = new SqliteVideoEditingJobRepository(dbInstance);
  const videoEditingWorker = new VideoEditingWorker({
    jobRepo: videoEditingJobRepo,
    processor: mediaRuntime.renderProcessor,
    enabled: workerConfig.VIDEO_EDITING_WORKER_ENABLED === true,
    concurrencyLimit: 1,
    shutdownTimeoutMs: workerConfig.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS,
  });

  const aiScenePlanningWorker = new AiScenePlanningWorker({
    jobRepo: mediaRuntime.aiPlanningJobRepo,
    engine: mediaRuntime.aiScenePlanningEngine,
    workflowRepo: mediaRuntime.intelligentWorkflowRepo,
    orchestrator: mediaRuntime.intelligentOrchestrator,
    enabled: workerConfig.AI_SCENE_PLANNING_WORKER_ENABLED === true,
    concurrencyLimit: 1,
    shutdownTimeoutMs: workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS,
  });

  const backupService = new DatabaseBackupService({
    sqlite: dbInstance.sqlite,
    backupDir: path.resolve(apiConfig.INFLOURA_DB_BACKUP_DIR ?? './.infloura/backups'),
    retentionCount: workerConfig.INFLOURA_BACKUP_RETENTION_COUNT,
    minExpectedSchemaVersion: 69,
  });

  const backupScheduler = new ScheduledBackupService({
    backupService,
    enabled: workerConfig.BACKUP_SCHEDULER_ENABLED === true,
    intervalMs: workerConfig.INFLOURA_BACKUP_INTERVAL_MS,
    retentionCount: workerConfig.INFLOURA_BACKUP_RETENTION_COUNT,
    backupNamespace: apiConfig.INFLOURA_BACKUP_NAMESPACE ?? 'default',
    processLeaseManager,
    r2Store: mediaRuntime.store instanceof R2MediaObjectStore ? mediaRuntime.store : undefined,
    uploadToR2:
      apiConfig.INFLOURA_BACKUP_R2_UPLOAD_ENABLED === true && mediaRuntime.store instanceof R2MediaObjectStore,
  });

  const effectiveIsProduction =
    workerConfig.NODE_ENV === 'production' || process.env['NODE_ENV'] === 'production';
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
      nodeEnv: effectiveIsProduction ? 'production' : workerConfig.NODE_ENV,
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
        nodeEnv: effectiveIsProduction ? 'production' : workerConfig.NODE_ENV,
        timeoutMs: workerConfig.SOCIAL_OAUTH_TIMEOUT_MS,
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
    refreshLeaseDurationMs: workerConfig.SOCIAL_REFRESH_LEASE_DURATION_MS,
    logger: {
      info: (obj: unknown, msg: string) => server.log.info(obj, msg),
      warn: (obj: unknown, msg: string) => server.log.warn(obj, msg),
      error: (obj: unknown, msg: string) => server.log.error(obj, msg),
    },
  });

  const socialRefreshWorker = new CredentialRefreshWorker({
    credentialVaultRepo,
    leaseManager: socialRefreshLeaseManager,
    pollIntervalMs: workerConfig.SOCIAL_LIFECYCLE_POLL_INTERVAL_MS,
    refreshWindowMs: workerConfig.SOCIAL_REFRESH_WINDOW_MS,
    logger: {
      info: (obj: unknown, msg: string) => server.log.info(obj, msg),
      warn: (obj: unknown, msg: string) => server.log.warn(obj, msg),
      error: (obj: unknown, msg: string) => server.log.error(obj, msg),
    },
  });

  const socialRevocationWorker = new CredentialRevocationWorker({
    credentialVaultRepo,
    vaultProvider: resolveSocialVault,
    platformClientResolver: resolveSocialPlatformClient,
    pollIntervalMs: workerConfig.SOCIAL_LIFECYCLE_POLL_INTERVAL_MS,
    leaseDurationMs: workerConfig.SOCIAL_REFRESH_LEASE_DURATION_MS,
    maxAttempts: workerConfig.SOCIAL_REVOCATION_MAX_ATTEMPTS,
    logger: {
      info: (obj: unknown, msg: string) => server.log.info(obj, msg),
      warn: (obj: unknown, msg: string) => server.log.warn(obj, msg),
      error: (obj: unknown, msg: string) => server.log.error(obj, msg),
    },
  });

  // 5. Build Fastify Server with Shared Context & Live Readiness Subsystems
  const server = await buildServer({
    config: apiConfig,
    dbInstance,
    context,
    autoInitSchema: false,
    mediaRuntime,
    videoEditingWorker,
    aiScenePlanningWorker,
    processLeaseManager,
    backupScheduler,
    probeR2Network: apiConfig.INFLOURA_R2_READINESS_PROBE,
    managedMediaDir: canonicalManagedMediaDir,
    contentDraftOptions: {
      ...options?.contentDraftOptions,
      managedMediaDir: canonicalManagedMediaDir,
      draftMediaMutex,
    },
  });

  // 6. Initialize Background Media Maintenance Service (disabled by default; gated by WORKER_MEDIA_MAINTENANCE_ENABLED)
  let lastMediaMaintenanceAt: string | null = null;
  let lastMediaMaintenanceError: string | null = null;

  const mediaMaintenance = new MediaMaintenanceService({
    draftsRepo: context.repositories.drafts,
    assetStoreDir: canonicalManagedMediaDir,
    draftMediaMutex,
    activeDraftIds: () => defaultProcessLimiter.getActiveDraftIds(),
    intervalMs: 86_400_000,
    safetyAgeMs: 300_000,
    logger: {
      info: (obj: unknown, msg: string) => server.log.info(obj, msg),
      warn: (obj: unknown, msg: string) => {
        lastMediaMaintenanceError = typeof msg === 'string' ? msg : 'Media maintenance warning';
        server.log.warn(obj, msg);
      },
      error: (obj: unknown, msg: string) => {
        lastMediaMaintenanceError = typeof msg === 'string' ? msg : 'Media maintenance error';
        server.log.error(obj, msg);
      },
    },
  });

  // 7. Initialize M18B OAuth Lifecycle and Revocation Subsystems (Strictly Opt-In; Disabled by Default)
  let vaultCipher: VaultCipher | undefined;
  let revocationWorker: OAuthRevocationWorker | undefined;
  let lifecycleService: OAuthLifecycleService | undefined;

  if (apiConfig.INFLOURA_M18B_OAUTH_VAULT_ENABLED === true) {
    try {
      vaultCipher = VaultCipher.fromEnvironment();
    } catch {
      // Gracefully omitted if master keys are unconfigured
    }

    if (vaultCipher) {
      const credRepo = new SqliteOAuthCredentialRepository(dbInstance);
      const revJobRepo = new SqliteOAuthRevocationJobRepository(dbInstance);
      revocationWorker = new OAuthRevocationWorker({
        revocationJobRepo: revJobRepo,
        credentialRepo: credRepo,
        vaultCipher,
      });
      lifecycleService = new OAuthLifecycleService({
        credentialRepo: credRepo,
        vaultCipher,
      });
    }
  }

  let outboxTimer: NodeJS.Timeout | null = null;
  let observerTimer: NodeJS.Timeout | null = null;
  let status: UnifiedRuntimeStatus = 'CREATED';
  let isStarted = false;
  let activeShutdownPromise: Promise<void> | null = null;

  const logCleanupError = (stepName: string, err: unknown) => {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitizedMsg = SecretSanitizer.sanitizeString(rawMsg);
    try {
      server.log.warn(
        { step: stepName, error: sanitizedMsg },
        `Warning: Secondary error encountered during cleanup (${stepName})`
      );
    } catch {
      console.warn(`[INFLOURA Cleanup Warning] ${stepName}: ${sanitizedMsg}`);
    }
  };

  const start = async (): Promise<string> => {
    if (status === 'RUNNING' || status === 'STARTING' || isStarted) {
      throw new Error('UnifiedRuntime is already started. Duplicate startup rejected.');
    }
    status = 'STARTING';

    // Start Fastify HTTP Server
    const address = await server.listen({
      port: apiConfig.PORT,
      host: apiConfig.HOST,
    });

    try {
      // Register execution outbox worker health check
      context.heartbeatService.registerComponent('outboxWorker', {
        name: 'outboxWorker',
        isHealthy: () => !outboxWorker.isStalled(),
        getLastActivityAt: () => outboxWorker.getLastPollAt(),
      });

      // Register telemetry observer worker health check
      context.heartbeatService.registerComponent('observerWorker', {
        name: 'observerWorker',
        isHealthy: () => !observerWorker.isStalled(),
        getLastActivityAt: () => observerWorker.getLastPollAt(),
      });

      // Register social lifecycle worker health checks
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

      // Register media maintenance health check (reports null lastActivityAt when disabled)
      context.heartbeatService.registerComponent('mediaMaintenance', {
        name: 'mediaMaintenance',
        isHealthy: () => lastMediaMaintenanceError === null,
        getLastActivityAt: () =>
          workerConfig.WORKER_MEDIA_MAINTENANCE_ENABLED
            ? lastMediaMaintenanceAt ?? new Date().toISOString()
            : null,
      });

      // Acquire single-process execution lease in SQLite
      await processLeaseManager.acquire();

      // Start Background Subsystems
      context.heartbeatService.start();
      context.scheduler.start();
      context.cycleWorker.start();
      if (workerConfig.WORKER_MEDIA_MAINTENANCE_ENABLED === true) {
        mediaMaintenance.start();
        lastMediaMaintenanceAt = new Date().toISOString();
      }
      if (revocationWorker) {
        revocationWorker.start();
      }
      if (videoEditingWorker.enabled) {
        videoEditingWorker.start();
      }
      if (aiScenePlanningWorker.enabled) {
        aiScenePlanningWorker.start();
      }
      if (backupScheduler.enabled) {
        backupScheduler.start();
      }
      outboxWorker.markStarted();
      observerWorker.markStarted();
      socialRefreshWorker.start();
      socialRevocationWorker.start();

      // Start Outbox Polling Loop using internalized tick mutex
      outboxTimer = setInterval(() => {
        void outboxWorker.tick().catch((err) => {
          server.log.warn({ err }, 'Background outbox worker tick error');
        });
      }, workerConfig.WORKER_POLL_INTERVAL_MS);

      // Start Observer Polling Loop
      observerTimer = setInterval(() => {
        void (async () => {
          try {
            await observerWorker.runOnce();
          } catch {
            // Safe observer error absorption
          }
        })();
      }, workerConfig.WORKER_POLL_INTERVAL_MS);

      status = 'RUNNING';
      isStarted = true;
      return address;
    } catch (startupErr) {
      // Startup Rollback: Cleanly tear down any components started so far, close HTTP listener and DB
      status = 'STOPPED';
      isStarted = false;

      outboxWorker.markStopped();
      observerWorker.markStopped();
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
        await processLeaseManager.release();
      } catch (err) {
        logCleanupError('processLeaseManager.release', err);
      }
      try {
        await context.cycleWorker.stop();
      } catch (err) {
        logCleanupError('cycleWorker.stop', err);
      }
      try {
        await mediaMaintenance.stop();
      } catch (err) {
        logCleanupError('mediaMaintenance.stop', err);
      }
      try {
        await videoEditingWorker.stop();
      } catch (err) {
        logCleanupError('videoEditingWorker.stop', err);
      }
      try {
        await aiScenePlanningWorker.stop();
      } catch (err) {
        logCleanupError('aiScenePlanningWorker.stop', err);
      }
      try {
        await backupScheduler.stop();
      } catch (err) {
        logCleanupError('backupScheduler.stop', err);
      }
      try {
        context.scheduler.stop();
      } catch (err) {
        logCleanupError('scheduler.stop', err);
      }
      try {
        await observerWorker.stop();
      } catch (err) {
        logCleanupError('observerWorker.stop', err);
      }
      try {
        await context.heartbeatService.stop();
      } catch (err) {
        logCleanupError('heartbeatService.stop', err);
      }
      try {
        await server.close();
      } catch (err) {
        logCleanupError('server.close', err);
      }
      if (!options?.dbInstance) {
        try {
          dbInstance.close();
        } catch (err) {
          logCleanupError('dbInstance.close', err);
        }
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
      server.log.info({ signal }, 'Initiating coordinated shutdown of unified production runtime...');

      // Coordinated Bounded Shutdown Sequence:
      // Step 1: Stop accepting new work immediately across all polling/scheduling loops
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
        logCleanupError('scheduler.stop', err);
      }

      // Step 2: Bounded execution, video, backup & social lifecycle drain (Fail-Closed contract)
      let drainClean = false;
      let drainFailure: Error | null = null;

      try {
        const timeoutMs = workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS;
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
          server.log.warn(
            {
              timeoutMs,
              timedOutCount: timedOutIds.length,
              activeIds: timedOutIds,
            },
            'Background worker drain timed out with active jobs or social credential tasks still in flight. Skipping SQLite connection closure and lease release to prevent in-flight write corruption.'
          );
        } else {
          drainClean = true;
        }
      } catch (err: unknown) {
        drainClean = false;
        drainFailure = err instanceof Error ? err : new Error(String(err));
        logCleanupError('worker.drain', drainFailure);
      }

      // Step 3: Stop Cycle, Media Maintenance, Observer, and OAuth Revocation workers
      try {
        await context.cycleWorker.stop();
      } catch (err) {
        logCleanupError('cycleWorker.stop', err);
      }
      try {
        await mediaMaintenance.stop();
      } catch (err) {
        logCleanupError('mediaMaintenance.stop', err);
      }
      try {
        await observerWorker.stop();
      } catch (err) {
        logCleanupError('observerWorker.stop', err);
      }
      if (revocationWorker) {
        try {
          await revocationWorker.stop();
        } catch (err) {
          logCleanupError('revocationWorker.stop', err);
        }
      }

      // Step 4: Drain Video Editing, AI Scene Planning, and Scheduled Backup workers before lease release / SQLite close
      try {
        const videoDrain = await videoEditingWorker.stop();
        if (!videoDrain.drained) {
          drainClean = false;
          const videoTimeoutErr = new WorkerDrainTimeoutError(
            `VideoEditingWorker drain timed out after ${workerConfig.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS}ms with ${videoDrain.timedOutCount} active render job(s) still settling.`,
            workerConfig.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS,
            []
          );
          drainFailure ??= videoTimeoutErr;
          server.log.warn(
            {
              timeoutMs: workerConfig.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS,
              timedOutCount: videoDrain.timedOutCount,
            },
            'VideoEditingWorker drain timed out. Retaining process lease and keeping SQLite open.'
          );
        }
      } catch (err: unknown) {
        drainClean = false;
        const wrapped = err instanceof Error ? err : new Error(String(err));
        drainFailure ??= wrapped;
        logCleanupError('videoEditingWorker.stop', wrapped);
      }

      try {
        const aiDrain = await aiScenePlanningWorker.stop();
        if (!aiDrain.drained) {
          drainClean = false;
          const aiTimeoutErr = new WorkerDrainTimeoutError(
            `AiScenePlanningWorker drain timed out after ${workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS}ms with ${aiDrain.timedOutCount} active task(s) still settling.`,
            workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS,
            []
          );
          drainFailure ??= aiTimeoutErr;
          server.log.warn(
            {
              timeoutMs: workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS,
              timedOutCount: aiDrain.timedOutCount,
            },
            'AiScenePlanningWorker drain timed out. Retaining process lease and keeping SQLite open.'
          );
        }
      } catch (err: unknown) {
        drainClean = false;
        const wrapped = err instanceof Error ? err : new Error(String(err));
        drainFailure ??= wrapped;
        logCleanupError('aiScenePlanningWorker.stop', wrapped);
      }

      try {
        const backupDrain = await backupScheduler.stop(workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS);
        if (!backupDrain.drained) {
          drainClean = false;
          const backupTimeoutErr = new WorkerDrainTimeoutError(
            `ScheduledBackupService drain timed out after ${workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS}ms.`,
            workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS,
            []
          );
          drainFailure ??= backupTimeoutErr;
          server.log.warn(
            { timeoutMs: workerConfig.WORKER_SHUTDOWN_TIMEOUT_MS },
            'ScheduledBackupService drain timed out. Retaining process lease and keeping SQLite open.'
          );
        }
      } catch (err: unknown) {
        drainClean = false;
        const wrapped = err instanceof Error ? err : new Error(String(err));
        drainFailure ??= wrapped;
        logCleanupError('backupScheduler.stop', wrapped);
      }

      // Step 5: Close Fastify HTTP Server (Bounded with 10s timeout)
      let serverCloseClean = true;
      if (server.server?.listening) {
        try {
          const serverCloseTimeoutMs = 10_000;
          const closePromise = server.close();
          const timeoutPromise = new Promise<void>((_, reject) => {
            const t = setTimeout(
              () => reject(new Error(`ServerCloseTimeoutError: server.close() exceeded ${serverCloseTimeoutMs}ms`)),
              serverCloseTimeoutMs
            );
            if (typeof t.unref === 'function') t.unref();
          });
          await Promise.race([closePromise, timeoutPromise]);
        } catch (err: unknown) {
          serverCloseClean = false;
          drainClean = false;
          drainFailure ??= err instanceof Error ? err : new Error(String(err));
          logCleanupError('server.close', err);
        }
      }

      // Step 6: Drain Draft Media Mutex (Allow in-flight render operations to finish within 10s)
      let mediaDrainClean = true;
      try {
        const drained = await draftMediaMutex.drain({ gracePeriodMs: 10_000 });
        if (!drained) {
          mediaDrainClean = false;
          drainClean = false;
          drainFailure ??= new Error(
            'MediaMutexDrainTimeoutError: In-flight media operations did not drain within 10,000ms.'
          );
          server.log.warn(
            { timeoutMs: 10_000 },
            'DraftMediaMutex drain timed out with active render operations still in flight.'
          );
        }
      } catch (err: unknown) {
        mediaDrainClean = false;
        drainClean = false;
        drainFailure ??= err instanceof Error ? err : new Error(String(err));
        logCleanupError('draftMediaMutex.drain', err);
      }

      const safeToFinalizeResources = drainClean && mediaDrainClean && serverCloseClean && !drainFailure;

      // Step 7: Conditional Process Lease Release (ONLY after ALL workers, HTTP, backups, and media drained cleanly!)
      if (safeToFinalizeResources) {
        try {
          await processLeaseManager.release();
        } catch (err) {
          logCleanupError('processLeaseManager.release', err);
        }
      } else {
        server.log.warn(
          { role: 'EXECUTION_WORKER', instanceId: processLeaseManager.instanceId },
          'Retaining EXECUTION_WORKER process lease in SQLite because worker, server, or media drain did not complete cleanly.'
        );
      }

      // Step 8: Stop Heartbeat Service (transitions status to SHUTTING_DOWN in SQLite while DB is open)
      try {
        await context.heartbeatService.stop();
      } catch (err) {
        logCleanupError('heartbeatService.stop', err);
      }

      // Step 9: Close SQLite Database Connection (ONLY IF internally owned AND all work drained cleanly!)
      if (safeToFinalizeResources) {
        draftMediaMutex.destroy();
        if (!options?.dbInstance && dbInstance.sqlite.open) {
          try {
            const ckpt = checkpointDatabaseSafely(dbInstance.sqlite, { mode: 'TRUNCATE' });
            if (ckpt.busy) {
              server.log.warn(
                { busyCount: ckpt.busyCount, logFrames: ckpt.logFrames },
                'SQLite shutdown WAL checkpoint reported busy readers/writers; proceeding cleanly to close.'
              );
            }
          } catch (err) {
            logCleanupError('checkpointDatabaseSafely', err);
          }
          try {
            dbInstance.close();
          } catch (err) {
            logCleanupError('dbInstance.close', err);
          }
        }
      } else if (!options?.dbInstance) {
        server.log.error(
          'Refusing to close SQLite database connection because unresolved executions, active workers, server close, or media operations did not drain cleanly.'
        );
      }

      // Step 11: State Finalization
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
    server,
    context,
    dbInstance,
    outboxWorker,
    observerWorker,
    socialRefreshWorker,
    socialRevocationWorker,
    mediaMaintenance,
    processLeaseManager,
    draftMediaMutex,
    managedMediaDir: canonicalManagedMediaDir,
    mediaRuntime,
    videoEditingWorker,
    aiScenePlanningWorker,
    backupService,
    backupScheduler,
    revocationWorker,
    lifecycleService,
    get status() {
      return status;
    },
    get isStarted() {
      return isStarted;
    },
    start,
    stop,
  };
}

/**
 * Production CLI Startup Entrypoint
 */
export async function startUnifiedProductionDaemon(): Promise<void> {
  console.log('[INFLOURA] Starting Unified Production Service (API + Worker)...');
  const launcher = await createUnifiedLauncher();

  const shutdownHandler = async (signal: string) => {
    console.log(`\n[INFLOURA] Received ${signal}. Executing coordinated shutdown...`);
    try {
      await launcher.stop(signal);
      console.log('[INFLOURA] Shutdown completed cleanly.');
      process.exit(0);
    } catch (err) {
      console.error('[INFLOURA] Error during coordinated shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdownHandler('SIGINT'));
  process.on('SIGTERM', () => void shutdownHandler('SIGTERM'));

  try {
    const address = await launcher.start();
    console.log(`[INFLOURA] Unified Production Service online at ${address}`);
    console.log('[INFLOURA] Active subsystems: Fastify API v1, IntervalScheduler, MarketingCycleWorker, OutboxWorker, HeartbeatService');
  } catch (err) {
    console.error('[INFLOURA] Fatal error during unified service startup:', err);
    process.exit(1);
  }
}
