import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  WorkerStatusReportSchema,
  createApiResponseSchema,
} from '@infloura/schemas';
import type { ApplicationContext } from '@infloura/tools';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

const RecoverStaleResponseSchema = z.object({
  reapedWorkersCount: z.number().int().nonnegative(),
  timestamp: z.string(),
});

export const workerRoutes = (
  context: ApplicationContext,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 1. GET /v1/worker/status - Real cross-process worker liveness probe
    app.get(
      '/worker/status',
      {
        preValidation: requireAuth(authenticator, ['worker:read']),
        schema: {
          response: {
            200: createApiResponseSchema(WorkerStatusReportSchema),
          },
        },
      },
      async () => {
        // Reap dead workers that haven't sent a heartbeat in 60s
        await context.heartbeatService.reapDeadWorkers(60_000);

        // Fetch all worker heartbeats
        const allWorkers = await context.repositories.heartbeats.listHeartbeats();

        const livenessThresholdMs = Date.now() - 60_000;
        const onlineWorkers = allWorkers.filter(
          (w) => w.status === 'ONLINE' && new Date(w.lastHeartbeatAt).getTime() > livenessThresholdMs
        );

        let overallStatus: 'ONLINE' | 'DEGRADED' | 'OFFLINE' = 'OFFLINE';
        if (onlineWorkers.length > 0) {
          overallStatus = 'ONLINE';
        }

        const totalActiveJobs = onlineWorkers.reduce((sum, w) => sum + w.activeJobsCount, 0);

        return {
          success: true,
          data: {
            overallStatus,
            activeWorkersCount: onlineWorkers.length,
            totalActiveJobs,
            workers: allWorkers,
            timestamp: new Date().toISOString(),
          },
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 2. POST /v1/worker/recover-stale - Safe sweep of dead workers and expired locks
    app.post(
      '/worker/recover-stale',
      {
        preValidation: requireAuth(authenticator, ['worker:manage']),
        schema: {
          response: {
            200: createApiResponseSchema(RecoverStaleResponseSchema),
          },
        },
      },
      async () => {
        const reapedCount = await context.heartbeatService.reapDeadWorkers(60_000);

        return {
          success: true,
          data: {
            reapedWorkersCount: reapedCount,
            timestamp: new Date().toISOString(),
          },
          timestamp: new Date().toISOString(),
        };
      }
    );
  };
};
