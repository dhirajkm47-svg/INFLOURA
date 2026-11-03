import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  TrendRecordSchema,
  CreateTrendRecordInputSchema,
  TrendStatusSchema,
  createApiResponseSchema,
} from '@infloura/schemas';
import type { ApiRepositories } from '../../plugins/container.js';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

const TrendListQuerySchema = z.object({
  status: TrendStatusSchema.optional(),
  minCompositeScore: z.coerce.number().min(0).max(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const TrendParamSchema = z.object({
  id: z.string().min(1),
});

export const trendRoutes = (
  repos: ApiRepositories,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // GET /v1/trends
    app.get(
      '/trends',
      {
        preValidation: requireAuth(authenticator, ['trends:read']),
        schema: {
          querystring: TrendListQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(TrendRecordSchema)),
          },
        },
      },
      async (request, _reply) => {
        const items = await repos.trends.list(request.query);
        return {
          success: true,
          data: items,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // GET /v1/trends/:id
    app.get(
      '/trends/:id',
      {
        preValidation: requireAuth(authenticator, ['trends:read']),
        schema: {
          params: TrendParamSchema,
          response: {
            200: createApiResponseSchema(TrendRecordSchema),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const item = await repos.trends.getById(request.params.id);

        if (!item) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Trend with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        return {
          success: true,
          data: item,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // POST /v1/trends
    app.post(
      '/trends',
      {
        preValidation: requireAuth(authenticator, ['trends:write']),
        schema: {
          body: CreateTrendRecordInputSchema,
          response: {
            201: createApiResponseSchema(TrendRecordSchema),
          },
        },
      },
      async (request, reply) => {
        const created = await repos.trends.create(request.body);

        return reply.status(201).send({
          success: true,
          data: created,
          timestamp: new Date().toISOString(),
        });
      }
    );
  };
};
