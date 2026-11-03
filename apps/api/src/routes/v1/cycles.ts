import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  MarketingCycleSchema,
  CycleStageSchema,
  CycleTriggerTypeSchema,
  CycleStageTypeSchema,
  CycleStateSchema,
  PolicyScopeSchema,
  createApiResponseSchema,
} from '@infloura/schemas';
import type { ApplicationContext } from '@infloura/tools';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

const CycleParamSchema = z.object({
  id: z.string().min(1),
});

const ListCyclesQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  state: CycleStateSchema.optional(),
  currentStage: CycleStageTypeSchema.optional(),
  correlationId: z.string().optional(),
});

const StartCycleBodySchema = z.object({
  triggerType: CycleTriggerTypeSchema.default('MANUAL_OPERATOR'),
  scope: PolicyScopeSchema,
  correlationId: z.string().optional(),
  idempotencyKey: z.string().optional(),
  maxStageAttempts: z.number().int().positive().max(10).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const PauseCycleBodySchema = z.object({
  reason: z.string().min(1),
});

const ResumeCycleBodySchema = z.object({
  reason: z.string().optional(),
});

const CancelCycleBodySchema = z.object({
  reason: z.string().min(1),
});

const RetryStageBodySchema = z.object({
  stageType: CycleStageTypeSchema,
  reason: z.string().default('Operator manual retry'),
});

export const cycleRoutes = (
  context: ApplicationContext,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 1. POST /v1/cycles - Create and start a durable marketing cycle
    app.post(
      '/cycles',
      {
        preValidation: requireAuth(authenticator, ['cycles:write']),
        schema: {
          body: StartCycleBodySchema,
          response: {
            201: createApiResponseSchema(MarketingCycleSchema),
            400: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const correlationId = request.body.correlationId || request.correlationId || `corr_${Date.now()}`;
        const idempotencyKey = request.body.idempotencyKey || `idem_cyc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

        const cycle = await context.orchestrator.startCycle({
          triggerType: request.body.triggerType,
          scope: request.body.scope,
          correlationId,
          idempotencyKey,
          maxStageAttempts: request.body.maxStageAttempts,
          metadata: request.body.metadata,
        });

        return reply.status(201).send({
          success: true,
          data: cycle,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 2. GET /v1/cycles - List marketing cycles with pagination
    app.get(
      '/cycles',
      {
        preValidation: requireAuth(authenticator, ['cycles:read']),
        schema: {
          querystring: ListCyclesQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(MarketingCycleSchema)),
          },
        },
      },
      async (request) => {
        const cycles = await context.repositories.cycles.listCycles({
          state: request.query.state,
          currentStage: request.query.currentStage,
          correlationId: request.query.correlationId,
          limit: request.query.limit,
          offset: request.query.offset,
        });

        return {
          success: true,
          data: cycles,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 3. GET /v1/cycles/:id - Get safe operator status of a cycle
    app.get(
      '/cycles/:id',
      {
        preValidation: requireAuth(authenticator, ['cycles:read']),
        schema: {
          params: CycleParamSchema,
          response: {
            200: createApiResponseSchema(MarketingCycleSchema),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const cycle = await context.repositories.cycles.getCycleById(request.params.id);

        if (!cycle) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Marketing cycle '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        return {
          success: true,
          data: cycle,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 4. GET /v1/cycles/:id/stages - Get stage checkpoints for a cycle
    app.get(
      '/cycles/:id/stages',
      {
        preValidation: requireAuth(authenticator, ['cycles:read']),
        schema: {
          params: CycleParamSchema,
          response: {
            200: createApiResponseSchema(z.array(CycleStageSchema)),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const cycle = await context.repositories.cycles.getCycleById(request.params.id);

        if (!cycle) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Marketing cycle '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const stages = await context.repositories.cycles.getStagesByCycleId(request.params.id);

        return {
          success: true,
          data: stages,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 5. POST /v1/cycles/:id/pause - Pause an active cycle
    app.post(
      '/cycles/:id/pause',
      {
        preValidation: requireAuth(authenticator, ['cycles:write']),
        schema: {
          params: CycleParamSchema,
          body: PauseCycleBodySchema,
          response: {
            200: createApiResponseSchema(MarketingCycleSchema),
            400: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request) => {
        const cycle = await context.orchestrator.pauseCycle({
          cycleId: request.params.id,
          reason: request.body.reason,
        });

        return {
          success: true,
          data: cycle,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 6. POST /v1/cycles/:id/resume - Resume a paused or waiting cycle
    app.post(
      '/cycles/:id/resume',
      {
        preValidation: requireAuth(authenticator, ['cycles:write']),
        schema: {
          params: CycleParamSchema,
          body: ResumeCycleBodySchema.optional(),
          response: {
            200: createApiResponseSchema(MarketingCycleSchema),
            400: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request) => {
        const cycle = await context.orchestrator.resumeCycle({
          cycleId: request.params.id,
          reason: request.body?.reason,
        });

        return {
          success: true,
          data: cycle,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 7. POST /v1/cycles/:id/cancel - Cancel an active cycle
    app.post(
      '/cycles/:id/cancel',
      {
        preValidation: requireAuth(authenticator, ['cycles:write']),
        schema: {
          params: CycleParamSchema,
          body: CancelCycleBodySchema,
          response: {
            200: createApiResponseSchema(MarketingCycleSchema),
            400: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request) => {
        const cycle = await context.orchestrator.cancelCycle({
          cycleId: request.params.id,
          reason: request.body.reason,
        });

        return {
          success: true,
          data: cycle,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 8. POST /v1/cycles/:id/retry - Retry a failed or waiting stage
    app.post(
      '/cycles/:id/retry',
      {
        preValidation: requireAuth(authenticator, ['cycles:write']),
        schema: {
          params: CycleParamSchema,
          body: RetryStageBodySchema,
          response: {
            200: createApiResponseSchema(MarketingCycleSchema),
            400: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request) => {
        const cycle = await context.orchestrator.retryStage({
          cycleId: request.params.id,
          stageType: request.body.stageType,
          reason: request.body.reason,
        });

        return {
          success: true,
          data: cycle,
          timestamp: new Date().toISOString(),
        };
      }
    );
  };
};
