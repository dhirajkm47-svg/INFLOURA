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
  type DatabaseInstance,
} from '@infloura/database';
import {
  createApplicationContext,
  type ApplicationContext,
} from '@infloura/tools';
import { loadConfig, resolveAllowedCorsOrigins, DEFAULT_DEVELOPMENT_ORIGINS, type EnvConfig } from './config/index.js';
import type { ApiRepositories } from './plugins/container.js';
import { errorHandler } from './plugins/error-handler.js';
import {
  DevAuthenticator,
  ApiKeyAuthenticator,
  CompositeAuthenticator,
  type IAuthenticator,
  sanitizeLogUrl,
} from './security/index.js';
import { healthRoutes } from './routes/v1/health.js';
import { v1Routes } from './routes/v1/index.js';
import type { ContentDraftRoutesOptions } from './routes/v1/content-drafts.js';
import type { SocialRoutesOptions } from './routes/v1/social.js';
import { webConsolePlugin } from './plugins/web-console.js';

export const PRODUCTION_ALLOWED_HEADERS = [
  'Content-Type',
  'Authorization',
  'x-api-key',
  'x-correlation-id',
];

export const DEVELOPMENT_ALLOWED_HEADERS = [
  ...PRODUCTION_ALLOWED_HEADERS,
  'x-dev-subject',
  'x-dev-scopes',
];

export interface ServerOptions {
  config?: EnvConfig;
  corsAllowedOrigins?: string[];
  dbInstance?: DatabaseInstance;
  context?: ApplicationContext;
  repositories?: ApiRepositories;
  authenticator?: IAuthenticator;
  logger?: FastifyServerOptions['logger'];
  autoInitSchema?: boolean;
  contentDraftOptions?: ContentDraftRoutesOptions | undefined;
  managedMediaDir?: string | undefined;
  webStaticDir?: string | false | undefined;
  socialOptions?: SocialRoutesOptions | undefined;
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
          'req.query.code',
          'req.query.state',
          'req.query.error',
          'req.query.error_description',
          'req.headers.authorization',
          'req.headers["x-api-key"]',
          'req.headers.cookie',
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

  // 2. Resolve Allowed CORS Origins & Register CORS Plugin
  const allowedOrigins =
    options?.corsAllowedOrigins ??
    (config.INFLOURA_CORS_ALLOWED_ORIGINS
      ? resolveAllowedCorsOrigins(config.INFLOURA_CORS_ALLOWED_ORIGINS, config.NODE_ENV)
      : config.NODE_ENV === 'production'
      ? ['https://infloura-staging.onrender.com']
      : [...DEFAULT_DEVELOPMENT_ORIGINS]);

  const allowedHeaders =
    config.NODE_ENV === 'production'
      ? PRODUCTION_ALLOWED_HEADERS
      : DEVELOPMENT_ALLOWED_HEADERS;

  await app.register(cors, {
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders,
    credentials: false,
    strictPreflight: true,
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

  // 6. Register Root Health & Diagnostics Probes (/health, /health/readiness)
  await app.register(healthRoutes(context, authenticator));

  // 7. Register Versioned API Routes (/v1)
  await app.register(
    v1Routes(context, authenticator, {
      contentDrafts: options?.contentDraftOptions,
      managedMediaDir: options?.managedMediaDir ?? options?.contentDraftOptions?.managedMediaDir,
      socialOptions: {
        ...options?.socialOptions,
        dbInstance: options?.socialOptions?.dbInstance ?? dbInstance,
        platformNodeEnv: options?.socialOptions?.platformNodeEnv ?? config.NODE_ENV,
      },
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
  const server = await buildServer({ ...options, config });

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

