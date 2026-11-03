import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { createApiResponseSchema } from '@infloura/schemas';
import {
  InstaFlowHealthResponseSchema,
  InstaFlowProductInfoSchema,
  InstaFlowGrowthMetricsResponseSchema,
  InstaFlowAttributionResponseSchema,
} from '@infloura/tools';
import type { ApplicationContext } from '@infloura/tools';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

const MetricsQuerySchema = z.object({
  windowStart: z.string().min(1),
  windowEnd: z.string().min(1),
  channel: z.string().optional(),
  campaignId: z.string().optional(),
});

const AttributionQuerySchema = z.object({
  actionIds: z.union([z.string().transform((s) => [s]), z.array(z.string())]).optional(),
  campaignIds: z.union([z.string().transform((s) => [s]), z.array(z.string())]).optional(),
  windowStart: z.string().min(1),
  windowEnd: z.string().min(1),
});

const SyncTelemetryBodySchema = z.object({
  actionId: z.string().min(1),
  contentId: z.string().optional(),
  channel: z.string().default('INSTAGRAM'),
  funnelStage: z.string().default('BOFU_CONVERSION'),
  windowStart: z.string().optional(),
  windowEnd: z.string().optional(),
  keywordTrigger: z.string().optional(),
  utmContent: z.string().optional(),
  cohortKey: z.string().optional(),
});

const SyncTelemetryResultSchema = z.object({
  ingestedCount: z.number().int().nonnegative(),
  attributed: z.boolean(),
  evaluated: z.boolean(),
  learningExtracted: z.boolean(),
  timestamp: z.string(),
});

export const instaflowRoutes = (
  context: ApplicationContext,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 1. GET /v1/instaflow/health - Health probe of InstaFlow external API
    app.get(
      '/instaflow/health',
      {
        preValidation: requireAuth(authenticator, ['instaflow:read']),
        schema: {
          response: {
            200: createApiResponseSchema(InstaFlowHealthResponseSchema),
            502: createApiResponseSchema(z.null()),
            503: createApiResponseSchema(z.null()),
          },
        },
      },
      async () => {
        const health = await context.instaFlowClient.checkHealth();
        return {
          success: true,
          data: health,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 2. GET /v1/instaflow/product - Verified product capabilities info
    app.get(
      '/instaflow/product',
      {
        preValidation: requireAuth(authenticator, ['instaflow:read']),
        schema: {
          response: {
            200: createApiResponseSchema(InstaFlowProductInfoSchema),
            502: createApiResponseSchema(z.null()),
            503: createApiResponseSchema(z.null()),
          },
        },
      },
      async () => {
        const productInfo = await context.instaFlowClient.getProductInfo();
        return {
          success: true,
          data: productInfo,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 3. GET /v1/instaflow/metrics - Fetch growth metrics over a time window
    app.get(
      '/instaflow/metrics',
      {
        preValidation: requireAuth(authenticator, ['instaflow:read']),
        schema: {
          querystring: MetricsQuerySchema,
          response: {
            200: createApiResponseSchema(InstaFlowGrowthMetricsResponseSchema),
            400: createApiResponseSchema(z.null()),
            502: createApiResponseSchema(z.null()),
            503: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request) => {
        const metrics = await context.instaFlowClient.getGrowthMetrics({
          windowStart: request.query.windowStart,
          windowEnd: request.query.windowEnd,
          channel: request.query.channel,
          campaignId: request.query.campaignId,
        });

        return {
          success: true,
          data: metrics,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 4. GET /v1/instaflow/attribution - Fetch campaign attribution telemetry
    app.get(
      '/instaflow/attribution',
      {
        preValidation: requireAuth(authenticator, ['instaflow:read']),
        schema: {
          querystring: AttributionQuerySchema,
          response: {
            200: createApiResponseSchema(InstaFlowAttributionResponseSchema),
            400: createApiResponseSchema(z.null()),
            502: createApiResponseSchema(z.null()),
            503: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request) => {
        const attribution = await context.instaFlowClient.getAttributionMetrics({
          actionIds: request.query.actionIds,
          campaignIds: request.query.campaignIds,
          windowStart: request.query.windowStart,
          windowEnd: request.query.windowEnd,
        });

        return {
          success: true,
          data: attribution,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 5. POST /v1/instaflow/sync - Trigger on-demand telemetry sync and idempotent ingestion
    app.post(
      '/instaflow/sync',
      {
        preValidation: requireAuth(authenticator, ['instaflow:sync']),
        schema: {
          body: SyncTelemetryBodySchema,
          response: {
            200: createApiResponseSchema(SyncTelemetryResultSchema),
            400: createApiResponseSchema(z.null()),
            422: createApiResponseSchema(z.null()),
            502: createApiResponseSchema(z.null()),
            503: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request) => {
        const windowStart = request.body.windowStart || new Date(Date.now() - 86400000).toISOString();
        const windowEnd = request.body.windowEnd || new Date().toISOString();

        // 1. Fetch telemetry via IInstaFlowClient
        const [metricsData, attributionData] = await Promise.all([
          context.instaFlowClient.getGrowthMetrics({
            windowStart,
            windowEnd,
            channel: request.body.channel,
          }),
          context.instaFlowClient.getAttributionMetrics({
            actionIds: [request.body.actionId],
            windowStart,
            windowEnd,
          }),
        ]);

        // 2. Ingest through AnalyticsService
        const result = await context.analyticsService.processInstaFlowTelemetry({
          actionId: request.body.actionId,
          contentId: request.body.contentId,
          channel: request.body.channel,
          funnelStage: request.body.funnelStage,
          metricsData,
          attributionData,
          keywordTrigger: request.body.keywordTrigger,
          utmContent: request.body.utmContent,
          cohortKey: request.body.cohortKey,
          windowStart,
          windowEnd,
        });

        return {
          success: true,
          data: {
            ingestedCount: result.ingestedObservations.length,
            attributed: result.attribution !== undefined,
            evaluated: result.evaluation !== undefined,
            learningExtracted: result.learning !== undefined,
            timestamp: new Date().toISOString(),
          },
          timestamp: new Date().toISOString(),
        };
      }
    );
  };
};
