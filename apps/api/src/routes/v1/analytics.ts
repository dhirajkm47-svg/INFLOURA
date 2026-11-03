import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  MeasurementObservationSchema,
  AttributionRecordSchema,
  PerformanceEvaluationSchema,
  MarketingLearningRecordSchema,
  MetricQualityStatusSchema,
  AttributionTypeSchema,
  LearningCategorySchema,
  createApiResponseSchema,
  type AttributionRecord,
  type PerformanceEvaluation,
  type MarketingLearningRecord,
} from '@infloura/schemas';
import type { ApplicationContext } from '@infloura/tools';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

const ListObservationsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  actionId: z.string().optional(),
  channel: z.string().optional(),
  metricName: z.string().optional(),
  qualityStatus: MetricQualityStatusSchema.optional(),
});

const ListAttributionsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  actionId: z.string().optional(),
  conversionEvent: z.string().optional(),
  attributionType: AttributionTypeSchema.optional(),
});

const ListEvaluationsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  actionId: z.string().optional(),
  funnelStage: z.string().optional(),
});

const ListLearningsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  category: LearningCategorySchema.optional(),
  channel: z.string().optional(),
  activeOnly: z.coerce.boolean().optional(),
});

export const analyticsRoutes = (
  context: ApplicationContext,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 1. GET /v1/analytics/observations - Query measurement observations with provenance
    app.get(
      '/analytics/observations',
      {
        preValidation: requireAuth(authenticator, ['analytics:read']),
        schema: {
          querystring: ListObservationsQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(MeasurementObservationSchema)),
          },
        },
      },
      async (request) => {
        const observations = await context.repositories.measurements.list({
          actionId: request.query.actionId,
          channel: request.query.channel,
          metricName: request.query.metricName,
          qualityStatus: request.query.qualityStatus,
          limit: request.query.limit,
          offset: request.query.offset,
        });

        return {
          success: true,
          data: observations,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 2. GET /v1/analytics/attribution - Query conversion attribution records
    app.get(
      '/analytics/attribution',
      {
        preValidation: requireAuth(authenticator, ['analytics:read']),
        schema: {
          querystring: ListAttributionsQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(AttributionRecordSchema)),
          },
        },
      },
      async (request) => {
        let attributions = await context.repositories.attributions.list();

        if (request.query.actionId) {
          attributions = attributions.filter((a: AttributionRecord) => a.actionId === request.query.actionId);
        }
        if (request.query.conversionEvent) {
          attributions = attributions.filter((a: AttributionRecord) => a.conversionEvent === request.query.conversionEvent);
        }
        if (request.query.attributionType) {
          attributions = attributions.filter((a: AttributionRecord) => a.attributionType === request.query.attributionType);
        }

        const offset = request.query.offset || 0;
        const limit = request.query.limit || attributions.length;
        const paged = attributions.slice(offset, offset + limit);

        return {
          success: true,
          data: paged,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 3. GET /v1/analytics/evaluations - Query campaign performance evaluations
    app.get(
      '/analytics/evaluations',
      {
        preValidation: requireAuth(authenticator, ['analytics:read']),
        schema: {
          querystring: ListEvaluationsQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(PerformanceEvaluationSchema)),
          },
        },
      },
      async (request) => {
        let evaluations = await context.repositories.evaluations.list();

        if (request.query.actionId) {
          evaluations = evaluations.filter((e: PerformanceEvaluation) => e.actionId === request.query.actionId);
        }
        if (request.query.funnelStage) {
          evaluations = evaluations.filter((e: PerformanceEvaluation) => e.funnelStage === request.query.funnelStage);
        }

        const offset = request.query.offset || 0;
        const limit = request.query.limit || evaluations.length;
        const paged = evaluations.slice(offset, offset + limit);

        return {
          success: true,
          data: paged,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 4. GET /v1/analytics/learnings - Query evidence-backed marketing learnings
    app.get(
      '/analytics/learnings',
      {
        preValidation: requireAuth(authenticator, ['analytics:read']),
        schema: {
          querystring: ListLearningsQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(MarketingLearningRecordSchema)),
          },
        },
      },
      async (request) => {
        let learnings = request.query.activeOnly
          ? await context.repositories.learnings.listValidLearnings()
          : await context.repositories.learnings.list();

        if (request.query.category) {
          learnings = learnings.filter((l: MarketingLearningRecord) => l.learningCategory === request.query.category);
        }
        if (request.query.channel) {
          learnings = learnings.filter((l: MarketingLearningRecord) => l.scope.channel === request.query.channel);
        }

        const offset = request.query.offset || 0;
        const limit = request.query.limit || learnings.length;
        const paged = learnings.slice(offset, offset + limit);

        return {
          success: true,
          data: paged,
          timestamp: new Date().toISOString(),
        };
      }
    );
  };
};
