import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  InstaFlowOutboxEventSchema,
  CreateOutboxEventInputSchema,
  createApiResponseSchema,
} from '@infloura/schemas';
import type { ApiRepositories } from '../../plugins/container.js';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

export const outboxRoutes = (
  repos: ApiRepositories,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // POST /v1/outbox
    app.post(
      '/outbox',
      {
        preValidation: requireAuth(authenticator, ['outbox:write']),
        schema: {
          body: CreateOutboxEventInputSchema,
          response: {
            201: createApiResponseSchema(InstaFlowOutboxEventSchema),
            403: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        // Security Gate: Direct enqueue of execution actions via raw outbox route is strictly forbidden
        if (request.body.eventType === 'EXECUTE_MARKETING_ACTION') {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN_EXECUTION_ENQUEUE',
              message:
                'Direct enqueue of "EXECUTE_MARKETING_ACTION" events via /v1/outbox is prohibited. Execution actions must be dispatched through the governed human approval workflow and ExecutionGateway.',
            },
            timestamp: new Date().toISOString(),
          } as any);
        }

        const created = await repos.outbox.enqueue(request.body);

        return reply.status(201).send({
          success: true,
          data: created,
          timestamp: new Date().toISOString(),
        });
      }
    );
  };
};
