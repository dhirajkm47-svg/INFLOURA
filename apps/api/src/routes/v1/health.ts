import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { APP_NAME, INFLOURA_VERSION } from '@infloura/shared';
import type { ApplicationContext } from '@infloura/tools';
import type { IAuthenticator } from '../../security/index.js';
import { hasAllScopes } from '../../security/scopes.js';
import { attachCorrelationId } from '../../security/guards.js';

const LivenessResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string(),
  version: z.string(),
  uptimeSeconds: z.number(),
  timestamp: z.string(),
});

const ReadinessResponseSchema = z.object({
  status: z.enum(['READY', 'DEGRADED', 'NOT_READY']),
  service: z.string(),
  version: z.string(),
  timestamp: z.string(),
  checks: z.object({
    database: z.object({
      status: z.enum(['OK', 'ERROR']),
      driver: z.string().optional(),
      walEnabled: z.boolean().optional(),
    }),
    orchestrator: z.object({
      status: z.enum(['OK', 'ERROR']),
    }),
    workers: z.object({
      status: z.enum(['OK', 'DEGRADED', 'ERROR', 'INITIALIZING', 'SKIPPED']),
      activeWorkersCount: z.number().int().nonnegative().optional(),
      staleWorkersCount: z.number().int().nonnegative().optional(),
      message: z.string().optional(),
    }),
    instaflow: z.object({
      status: z.enum(['HEALTHY', 'DEGRADED', 'UNAVAILABLE', 'SKIPPED']),
      provider: z.string().optional(),
    }),
  }),
});

const ErrorResponseSchema = z.object({
  success: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
  timestamp: z.string(),
});

function hasCredentialHeaders(request: FastifyRequest): boolean {
  return Boolean(
    request.headers.authorization ||
    request.headers['x-api-key'] ||
    request.headers['x-dev-subject'] ||
    request.headers['x-dev-scopes']
  );
}

export const healthRoutes = (
  context?: ApplicationContext | undefined,
  authenticator?: IAuthenticator | undefined
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 1. GET /v1/health - True process liveness probe (public)
    app.get(
      '/health',
      {
        schema: {
          description: 'Process liveness probe',
          tags: ['System'],
          response: {
            200: LivenessResponseSchema,
          },
        },
      },
      async () => {
        return {
          status: 'ok' as const,
          service: `${APP_NAME}-api`,
          version: INFLOURA_VERSION,
          uptimeSeconds: Math.floor(process.uptime()),
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 2. GET /v1/health/readiness - Dependency & worker readiness probe (dual-mode: public sanitized vs authenticated detailed)
    app.get(
      '/health/readiness',
      {
        schema: {
          description: 'System dependency and worker readiness probe',
          tags: ['System'],
          response: {
            200: ReadinessResponseSchema,
            503: ReadinessResponseSchema,
            401: ErrorResponseSchema,
            403: ErrorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        attachCorrelationId(request);
        let isCallerAuthorized = false;

        // If credentials are supplied, authenticate and authorize them strictly
        if (authenticator && hasCredentialHeaders(request)) {
          const identity = await authenticator.authenticate(request);
          if (!identity) {
            request.log.warn(
              {
                correlationId: request.correlationId,
                method: request.method,
                url: request.url,
                securityEvent: 'AUTH_FAILURE',
              },
              'Unauthenticated API request rejected: invalid credentials'
            );

            return reply.status(401).send({
              success: false,
              error: {
                code: 'UNAUTHORIZED',
                message: 'Invalid credentials provided',
              },
              timestamp: new Date().toISOString(),
            });
          }

          const isAuthorized = hasAllScopes(identity, ['health:read']);
          if (!isAuthorized) {
            request.log.warn(
              {
                correlationId: request.correlationId,
                subject: identity.subject,
                securityEvent: 'AUTHZ_DENIED',
              },
              'Access forbidden: insufficient scopes for detailed health diagnostics'
            );

            return reply.status(403).send({
              success: false,
              error: {
                code: 'FORBIDDEN',
                message: 'You do not have the required permissions to access this resource',
              },
              timestamp: new Date().toISOString(),
            });
          }

          isCallerAuthorized = true;
        }

        let dbOk = false;
        let orchestratorOk = false;
        let workersStatus: 'OK' | 'DEGRADED' | 'ERROR' | 'INITIALIZING' | 'SKIPPED' = 'SKIPPED';
        let activeWorkersCount = 0;
        let staleWorkersCount = 0;
        let workersMessage: string | undefined;
        let instaflowStatus: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE' | 'SKIPPED' = 'SKIPPED';
        let instaflowProvider = 'unknown';

        if (context) {
          try {
            // Test DB query
            await context.repositories.cycles.listCycles({ limit: 1 });
            dbOk = true;
          } catch {
            dbOk = false;
          }

          orchestratorOk = context.orchestrator !== undefined;

          // Check worker heartbeats and background components
          if (context.repositories?.heartbeats) {
            try {
              const allHeartbeats = await context.repositories.heartbeats.listHeartbeats();
              const nowMs = Date.now();
              const staleThresholdMs = 60_000; // 60s stale threshold

              const onlineWorkers = allHeartbeats.filter(
                (w) =>
                  w.status === 'ONLINE' &&
                  nowMs - new Date(w.lastHeartbeatAt).getTime() <= staleThresholdMs &&
                  w.metadata?.allComponentsHealthy !== false
              );
              const failedOrStaleWorkers = allHeartbeats.filter(
                (w) =>
                  w.status === 'DEAD' ||
                  w.metadata?.allComponentsHealthy === false ||
                  (w.status === 'ONLINE' && nowMs - new Date(w.lastHeartbeatAt).getTime() > staleThresholdMs)
              );
              const shuttingDownWorkers = allHeartbeats.filter((w) => w.status === 'SHUTTING_DOWN');

              activeWorkersCount = onlineWorkers.length;
              staleWorkersCount = failedOrStaleWorkers.length;

              if (allHeartbeats.length === 0) {
                const serviceStartGrace = context.heartbeatService?.isRunning()
                  ? Date.now() - context.heartbeatService.getStartedAtMs() < 30_000
                  : process.uptime() < 30;

                if (serviceStartGrace) {
                  workersStatus = 'INITIALIZING';
                  workersMessage = 'Startup grace period active (initializing workers)';
                } else if (context.heartbeatService) {
                  workersStatus = 'ERROR';
                  workersMessage = 'No active background workers registered';
                } else {
                  workersStatus = 'SKIPPED';
                }
              } else if (shuttingDownWorkers.length > 0) {
                workersStatus = 'ERROR';
                workersMessage = 'Worker daemon is shutting down';
              } else if (failedOrStaleWorkers.length > 0) {
                workersStatus = 'ERROR';
                workersMessage = `${failedOrStaleWorkers.length} worker(s) failed or stale, ${activeWorkersCount} active`;
              } else if (activeWorkersCount > 0) {
                workersStatus = 'OK';
              } else {
                workersStatus = 'ERROR';
                workersMessage = 'All background worker heartbeats are stale or offline';
              }
            } catch {
              workersStatus = 'ERROR';
              workersMessage = 'Failed to query worker heartbeats';
            }
          }

          if (context.instaFlowClient) {
            instaflowProvider = context.instaFlowClient.name;
            try {
              const res = await context.instaFlowClient.checkHealth();
              instaflowStatus = res.status === 'HEALTHY' ? 'HEALTHY' : 'DEGRADED';
            } catch {
              instaflowStatus = 'UNAVAILABLE';
            }
          }
        } else {
          dbOk = true;
          orchestratorOk = true;
          workersStatus = 'SKIPPED';
        }

        const workersHealthy =
          workersStatus === 'OK' || workersStatus === 'INITIALIZING' || workersStatus === 'SKIPPED';
        const isReady = dbOk && orchestratorOk && workersHealthy && instaflowStatus !== 'UNAVAILABLE';

        const overallStatus: 'READY' | 'DEGRADED' | 'NOT_READY' = isReady ? 'READY' : 'NOT_READY';
        const statusCode: 200 | 503 = isReady ? 200 : 503;

        const checks = isCallerAuthorized
          ? {
              database: {
                status: dbOk ? ('OK' as const) : ('ERROR' as const),
                driver: 'better-sqlite3',
                walEnabled: true,
              },
              orchestrator: {
                status: orchestratorOk ? ('OK' as const) : ('ERROR' as const),
              },
              workers: {
                status: workersStatus,
                ...(activeWorkersCount > 0 ? { activeWorkersCount } : {}),
                ...(staleWorkersCount > 0 ? { staleWorkersCount } : {}),
                ...(workersMessage ? { message: workersMessage } : {}),
              },
              instaflow: {
                status: instaflowStatus,
                provider: instaflowProvider,
              },
            }
          : {
              database: {
                status: dbOk ? ('OK' as const) : ('ERROR' as const),
              },
              orchestrator: {
                status: orchestratorOk ? ('OK' as const) : ('ERROR' as const),
              },
              workers: {
                status: workersStatus,
              },
              instaflow: {
                status: instaflowStatus,
              },
            };

        return reply.status(statusCode).send({
          status: overallStatus,
          service: `${APP_NAME}-api`,
          version: INFLOURA_VERSION,
          timestamp: new Date().toISOString(),
          checks,
        });
      }
    );
  };
};
