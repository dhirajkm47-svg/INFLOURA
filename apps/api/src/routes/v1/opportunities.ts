import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  MarketingOpportunitySchema,
  CreateMarketingOpportunityInputSchema,
  OpportunityStatusSchema,
  ContentPillarSchema,
  createApiResponseSchema,
} from '@infloura/schemas';
import type { ApiRepositories } from '../../plugins/container.js';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

const OpportunityListQuerySchema = z.object({
  status: OpportunityStatusSchema.optional(),
  contentPillar: ContentPillarSchema.optional(),
  minCompositeScore: z.coerce.number().min(0).max(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const OpportunityParamSchema = z.object({
  id: z.string().min(1),
});

export const opportunityRoutes = (
  repos: ApiRepositories,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // GET /v1/opportunities
    app.get(
      '/opportunities',
      {
        preValidation: requireAuth(authenticator, ['opportunities:read']),
        schema: {
          querystring: OpportunityListQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(MarketingOpportunitySchema)),
          },
        },
      },
      async (request, _reply) => {
        const items = await repos.opportunities.list(request.query);
        return {
          success: true,
          data: items,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // GET /v1/opportunities/:id
    app.get(
      '/opportunities/:id',
      {
        preValidation: requireAuth(authenticator, ['opportunities:read']),
        schema: {
          params: OpportunityParamSchema,
          response: {
            200: createApiResponseSchema(MarketingOpportunitySchema),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const item = await repos.opportunities.getById(request.params.id);

        if (!item) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Opportunity with id '${request.params.id}' not found`,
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

    // POST /v1/opportunities
    app.post(
      '/opportunities',
      {
        preValidation: requireAuth(authenticator, ['opportunities:write']),
        schema: {
          body: CreateMarketingOpportunityInputSchema,
          response: {
            201: createApiResponseSchema(MarketingOpportunitySchema),
          },
        },
      },
      async (request, reply) => {
        const created = await repos.opportunities.create(request.body);

        return reply.status(201).send({
          success: true,
          data: created,
          timestamp: new Date().toISOString(),
        });
      }
    );
  };
};
