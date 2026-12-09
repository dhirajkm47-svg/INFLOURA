import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteMediaAssetRepository,
  SqliteVideoProjectRepository,
  type DatabaseInstance,
} from '@infloura/database';
import {
  createApplicationContext,
  LocalFilesystemMediaObjectStore,
  ActiveUploadWriterRegistry,
  UploadIngestionCoordinator,
  MediaAssetReconciler,
  MediaValidationRunner,
  type ApplicationContext,
  type AiScenePlanningWorker,
  type DatabaseProcessLeaseManager,
  type ScheduledBackupService,
  type VideoEditingWorker,
} from '@infloura/tools';
import { loadConfig, type EnvConfig, resolveAllowedOrigins } from './config/index.js';
import type { ApiRepositories } from './plugins/container.js';
import { errorHandler } from './plugins/error-handler.js';
import {
  DevAuthenticator,
  ApiKeyAuthenticator,
  CompositeAuthenticator,
  SqliteWorkspaceAuthorizationService,
  type IAuthenticator,
  type IWorkspaceAuthorizationService,
  sanitizeLogUrl,
} from './security/index.js';
import { healthRoutes } from './routes/v1/health.js';
import { v1Routes } from './routes/v1/index.js';
import type { ContentDraftRoutesOptions } from './routes/v1/content-drafts.js';
import type { VideoProjectRoutesOptions } from './routes/v1/video-projects.js';
import type { MediaAssetRoutesOptions } from './routes/v1/media-assets.js';
import { createMediaRuntimeServices, type MediaRuntimeServices } from './media-runtime.js';
import { webConsolePlugin } from './plugins/web-console.js';

export interface ServerOptions {
  config?: EnvConfig;
  dbInstance?: DatabaseInstance;
  context?: ApplicationContext;
  repositories?: ApiRepositories;
  authenticator?: IAuthenticator;
  workspaceAuthService?: IWorkspaceAuthorizationService;
  logger?: FastifyServerOptions['logger'];
  autoInitSchema?: boolean;
  contentDraftOptions?: ContentDraftRoutesOptions | undefined;
  videoProjectOptions?: VideoProjectRoutesOptions | undefined;
  mediaAssetOptions?: MediaAssetRoutesOptions | undefined;
  mediaRuntime?: MediaRuntimeServices | undefined;
  videoEditingWorker?: VideoEditingWorker | undefined;
  aiScenePlanningWorker?: AiScenePlanningWorker | undefined;
  processLeaseManager?: DatabaseProcessLeaseManager | undefined;
  backupScheduler?: ScheduledBackupService | undefined;
  probeR2Network?: boolean | undefined;
  managedMediaDir?: string | undefined;
  webStaticDir?: string | false | undefined;
  corsOrigins?: string[] | undefined;
}

/**
 * Fastify Server Factory
 * Builds a completely configured application instance ready for listening or testing via inject().
 */
export async function buildServer(options?: ServerOptions): Promise<FastifyInstance> {
  const config = options?.config ?? loadConfig();

  let loggerOption: any;
  if (options?.logger === false) {
    loggerOption = false;
  } else {
    const baseLogger =
      typeof options?.logger === 'object' && options.logger !== null
        ? (options.logger as Record<string, any>)
        : {};

    loggerOption = {
      level: config.LOG_LEVEL === 'silent' ? 'silent' : config.LOG_LEVEL,
      ...baseLogger,
      serializers: {
        req(req: any) {
          return {
            method: req.method,
            url: sanitizeLogUrl(req.url),
            version: req.headers && req.headers['accept-version'],
            hostname: req.hostname,
            remoteAddress: req.ip,
            remotePort: req.socket?.remotePort,
          };
        },
        ...(baseLogger.serializers || {}),
      },
      redact: {
        paths: [
          'req.headers["x-media-ticket"]',
          'req.query.ticket',
          'headers["x-media-ticket"]',
        ],
        censor: '[REDACTED]',
        ...(baseLogger.redact || {}),
      },
    };
  }

  const app = Fastify({
    logger: loggerOption,
  }).withTypeProvider<ZodTypeProvider>();

  // 1. Configure Zod schema compiler & serializer
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // 2. Register CORS plugin with strict origin allowlist
  const allowedOrigins = resolveAllowedOrigins(config, options?.corsOrigins);

  await app.register(cors, {
    origin: (origin, callback) => {
      // 1. Missing Origin header: same-origin navigation, curl, worker, or direct server calls
      if (!origin) {
        return callback(null, true);
      }

      // 2. Strict allowlist match
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      // 3. Reject untrusted origin: omits Access-Control-Allow-Origin, denies preflights
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Idempotency-Key',
      'Range',
      'x-api-key',
      'x-correlation-id',
      'x-media-ticket',
      'x-workspace-id',
      'x-dev-subject',
      'x-dev-scopes',
    ],
    exposedHeaders: ['Accept-Ranges', 'Content-Range', 'Content-Length', 'Content-Disposition'],
    credentials: true,
    maxAge: 86400,
  });

  // 3. Register Centralized Error Handler
  app.setErrorHandler(errorHandler);

  // 4. Initialize Database & Application Context
  const isInternalDb = !options?.dbInstance && !options?.context;
  const dbInstance =
    options?.dbInstance ??
    createDatabaseClient({
      dbPath: config.INFLOURA_DB_PATH,
      wal: true,
    });

  if (options?.autoInitSchema !== false && !options?.context) {
    initializeSchema(dbInstance);
  }

  const context: ApplicationContext =
    options?.context ??
    (options?.repositories
      ? createApplicationContext({
          cycleRepo: options.repositories.cycles,
          approvalRepo: options.repositories.approvals,
          outboxRepo: options.repositories.outbox,
          signalsRepo: options.repositories.signals,
          trendsRepo: options.repositories.trends,
          opportunitiesRepo: options.repositories.opportunities,
          draftsRepo: options.repositories.drafts,
          measurementRepo: options.repositories.measurements,
          baselineRepo: options.repositories.baselines,
          evaluationRepo: options.repositories.evaluations,
          learningRepo: options.repositories.learnings,
          experimentRepo: options.repositories.experiments,
          attributionRepo: options.repositories.attributions,
          policyRepo: options.repositories.policies,
        })
      : createApplicationContext({ dbInstance }));

  // 5. Initialize Security / Authenticator
  const authenticator =
    options?.authenticator ??
    (config.NODE_ENV === 'production'
      ? new ApiKeyAuthenticator()
      : new CompositeAuthenticator([
          new ApiKeyAuthenticator(),
          new DevAuthenticator({ nodeEnv: config.NODE_ENV }),
        ]));

  const workspaceAuthService =
    options?.workspaceAuthService ??
    new SqliteWorkspaceAuthorizationService(dbInstance, { nodeEnv: config.NODE_ENV });

  // 6. Register Root Health & Diagnostics Probes (/health, /health/readiness)
  const readinessDb = options?.dbInstance ?? (!options?.context ? dbInstance : context.db);
  await app.register(
    healthRoutes(context, authenticator, {
      dbInstance: readinessDb,
      mediaRuntime: options?.mediaRuntime,
      videoEditingWorker: options?.videoEditingWorker,
      aiScenePlanningWorker: options?.aiScenePlanningWorker,
      processLeaseManager: options?.processLeaseManager,
      backupScheduler: options?.backupScheduler,
      probeR2Network: options?.probeR2Network ?? config.INFLOURA_R2_READINESS_PROBE,
      backupDir: config.INFLOURA_DB_BACKUP_DIR,
    })
  );

  // 6b. Prepare Media Asset Ingestion & Startup Reconciliation (when storage or mediaRuntime is configured)
  const rt = options?.mediaRuntime;
  const effectiveMediaDir =
    rt?.managedMediaDir ?? options?.managedMediaDir ?? options?.contentDraftOptions?.managedMediaDir;
  const mediaAssetRepo =
    options?.mediaAssetOptions?.assetRepo ?? rt?.assetRepo ?? new SqliteMediaAssetRepository(dbInstance);
  const mediaProjectRepo =
    options?.mediaAssetOptions?.projectRepo ??
    options?.videoProjectOptions?.videoProjectRepo ??
    rt?.projectRepo ??
    new SqliteVideoProjectRepository(dbInstance);
  const mediaStore =
    options?.mediaAssetOptions?.store ??
    rt?.store ??
    (effectiveMediaDir ? new LocalFilesystemMediaObjectStore({ rootDir: effectiveMediaDir }) : undefined);
  const mediaWriterRegistry =
    options?.mediaAssetOptions?.writerRegistry ?? rt?.writerRegistry ?? new ActiveUploadWriterRegistry();
  const mediaCoordinator =
    options?.mediaAssetOptions?.coordinator ??
    rt?.coordinator ??
    (mediaStore
      ? new UploadIngestionCoordinator({
          assetRepo: mediaAssetRepo,
          store: mediaStore,
          writerRegistry: mediaWriterRegistry,
        })
      : undefined);
  const mediaValidationRunner =
    options?.mediaAssetOptions?.validationRunner ??
    rt?.validationRunner ??
    (mediaStore
      ? new MediaValidationRunner({
          assetRepo: mediaAssetRepo,
          store: mediaStore,
        })
      : undefined);
  const mediaReconciler =
    options?.mediaAssetOptions?.reconciler ??
    rt?.reconciler ??
    (mediaStore
      ? new MediaAssetReconciler({
          assetRepo: mediaAssetRepo,
          outputRepo: options?.videoProjectOptions?.videoRenderOutputRepo ?? rt?.outputRepo,
          store: mediaStore,
          writerRegistry: mediaWriterRegistry,
          validationRunner: mediaValidationRunner,
        })
      : undefined);

  if (mediaReconciler) {
    app.addHook('onReady', async () => {
      try {
        const summary = await mediaReconciler.runStartupReconciliation();
        app.log.info({ summary }, 'Media asset startup reconciliation completed.');
      } catch (err) {
        app.log.error({ err }, 'Media asset startup reconciliation failed; continuing startup.');
      }
    });
  }

  // 7. Register Versioned API Routes (/v1)
  await app.register(
    v1Routes(context, authenticator, {
      workspaceAuthService,
      contentDrafts: {
        ...options?.contentDraftOptions,
        workspaceAuthService: options?.contentDraftOptions?.workspaceAuthService ?? workspaceAuthService,
      },
      videoProjects: {
        ...options?.videoProjectOptions,
        workspaceAuthService: options?.videoProjectOptions?.workspaceAuthService ?? workspaceAuthService,
        dbInstance: options?.videoProjectOptions?.dbInstance ?? dbInstance,
        videoEdlRepo: options?.videoProjectOptions?.videoEdlRepo ?? rt?.edlRepo,
        videoRenderOutputRepo: options?.videoProjectOptions?.videoRenderOutputRepo ?? rt?.outputRepo,
        videoAiPlanningJobRepo: options?.videoProjectOptions?.videoAiPlanningJobRepo ?? rt?.aiPlanningJobRepo,
        videoScenePlanRepo: options?.videoProjectOptions?.videoScenePlanRepo ?? rt?.scenePlanRepo,
        videoScenePlanReviewRepo:
          options?.videoProjectOptions?.videoScenePlanReviewRepo ?? rt?.scenePlanReviewRepo,
        videoQualityEvalRepo:
          options?.videoProjectOptions?.videoQualityEvalRepo ?? rt?.qualityEvalRepo,
        videoRevisionProposalRepo:
          options?.videoProjectOptions?.videoRevisionProposalRepo ?? rt?.revisionProposalRepo,
        videoIntelligentWorkflowRepo:
          options?.videoProjectOptions?.videoIntelligentWorkflowRepo ?? rt?.intelligentWorkflowRepo,
        binaryResolver: options?.videoProjectOptions?.binaryResolver ?? rt?.binaryResolver,
        aiProviderRegistry: options?.videoProjectOptions?.aiProviderRegistry ?? rt?.aiProviderRegistry,
        mediaAssetRepo: options?.videoProjectOptions?.mediaAssetRepo ?? mediaAssetRepo,
        mediaStore: options?.videoProjectOptions?.mediaStore ?? mediaStore,
      },
      mediaAssets: {
        ...options?.mediaAssetOptions,
        workspaceAuthService: options?.mediaAssetOptions?.workspaceAuthService ?? workspaceAuthService,
        dbInstance: options?.mediaAssetOptions?.dbInstance ?? dbInstance,
        assetRepo: mediaAssetRepo,
        projectRepo: mediaProjectRepo,
        store: mediaStore,
        writerRegistry: mediaWriterRegistry,
        coordinator: mediaCoordinator,
        reconciler: mediaReconciler,
        validationRunner: mediaValidationRunner,
        managedMediaDir: options?.mediaAssetOptions?.managedMediaDir ?? effectiveMediaDir,
      },
      managedMediaDir: effectiveMediaDir,
    }),
    { prefix: '/v1' }
  );

  // 8. Register Web Console Static Serving (/ui/*, /)
  await app.register(webConsolePlugin, {
    webStaticDir: options?.webStaticDir,
  });

  // 9. Register Clean Shutdown Hook for DB Connection if created internally
  if (isInternalDb) {
    app.addHook('onClose', async () => {
      try {
        dbInstance.close();
        app.log.info('Database connection closed cleanly.');
      } catch (err) {
        app.log.error({ err }, 'Error closing database connection.');
      }
    });
  }

  return app as unknown as FastifyInstance;
}

/**
 * Standalone API Server Starter (Explicitly Named API-Only Entry Point)
 * Starts Fastify HTTP Gateway only without background workers.
 */
export async function startStandaloneApiServer(options?: ServerOptions): Promise<FastifyInstance> {
  const config = options?.config ?? loadConfig();
  const dbInstance =
    options?.dbInstance ??
    createDatabaseClient({
      dbPath: config.INFLOURA_DB_PATH,
      wal: true,
    });
  if (options?.autoInitSchema !== false && !options?.context) {
    initializeSchema(dbInstance);
  }
  const mediaRuntime =
    options?.mediaRuntime ??
    (await createMediaRuntimeServices({
      config,
      dbInstance,
      managedMediaDir: options?.managedMediaDir,
    }));
  const server = await buildServer({
    ...options,
    config,
    dbInstance,
    autoInitSchema: false,
    mediaRuntime,
    managedMediaDir: mediaRuntime.managedMediaDir,
  });

  const shutdown = async (signal: string) => {
    server.log.info(`Received ${signal}, initiating graceful shutdown of standalone API...`);
    try {
      await server.close();
      server.log.info('Standalone API shutdown completed successfully.');
      process.exit(0);
    } catch (err) {
      server.log.error({ err }, 'Error occurred during standalone API shutdown.');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  const address = await server.listen({
    port: config.PORT,
    host: config.HOST,
  });
  server.log.info(`INFLOURA Standalone API listening at ${address} (environment: ${config.NODE_ENV})`);
  return server;
}

