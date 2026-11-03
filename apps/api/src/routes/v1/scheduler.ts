import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  MarketingScheduleSchema,
  CreateScheduleInputSchema,
  UpdateScheduleInputSchema,
  MarketingCycleSchema,
  createApiResponseSchema,
} from '@infloura/schemas';
import type { ApplicationContext } from '@infloura/tools';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

const ScheduleParamSchema = z.object({
  id: z.string().min(1),
});

const ListSchedulesQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  enabled: z.coerce.boolean().optional(),
});

export const schedulerRoutes = (
  context: ApplicationContext,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 1. GET /v1/scheduler/schedules - List recurring schedules
    app.get(
      '/scheduler/schedules',
      {
        preValidation: requireAuth(authenticator, ['scheduler:read']),
        schema: {
          querystring: ListSchedulesQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(MarketingScheduleSchema)),
          },
        },
      },
      async (request) => {
        const schedules = await context.repositories.schedules.listSchedules({
          enabled: request.query.enabled,
          limit: request.query.limit,
          offset: request.query.offset,
        });

        return {
          success: true,
          data: schedules,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 2. POST /v1/scheduler/schedules - Create a recurring schedule
    app.post(
      '/scheduler/schedules',
      {
        preValidation: requireAuth(authenticator, ['scheduler:write']),
        schema: {
          body: CreateScheduleInputSchema,
          response: {
            201: createApiResponseSchema(MarketingScheduleSchema),
            400: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const created = await context.repositories.schedules.createSchedule(request.body);

        return reply.status(201).send({
          success: true,
          data: created,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 3. PATCH /v1/scheduler/schedules/:id - Update or enable/disable schedule
    app.patch(
      '/scheduler/schedules/:id',
      {
        preValidation: requireAuth(authenticator, ['scheduler:write']),
        schema: {
          params: ScheduleParamSchema,
          body: UpdateScheduleInputSchema,
          response: {
            200: createApiResponseSchema(MarketingScheduleSchema),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const existing = await context.repositories.schedules.getScheduleById(request.params.id);
        if (!existing) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Schedule with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const updated = await context.repositories.schedules.updateSchedule(
          request.params.id,
          request.body
        );

        return {
          success: true,
          data: updated,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 4. POST /v1/scheduler/schedules/:id/trigger - Trigger schedule immediately
    app.post(
      '/scheduler/schedules/:id/trigger',
      {
        preValidation: requireAuth(authenticator, ['scheduler:write']),
        schema: {
          params: ScheduleParamSchema,
          response: {
            200: createApiResponseSchema(MarketingCycleSchema),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const existing = await context.repositories.schedules.getScheduleById(request.params.id);
        if (!existing) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Schedule with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const cycle = await context.scheduler.triggerSchedule(request.params.id);

        return {
          success: true,
          data: cycle,
          timestamp: new Date().toISOString(),
        };
      }
    );
  };
};
