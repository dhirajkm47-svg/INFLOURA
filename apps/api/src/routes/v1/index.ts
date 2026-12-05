import type { FastifyPluginAsync } from 'fastify';
import type { ApplicationContext } from '@infloura/tools';
import { createApplicationContext } from '@infloura/tools';
import type { ApiRepositories } from '../../plugins/container.js';
import type { IAuthenticator } from '../../security/index.js';
import { healthRoutes } from './health.js';
import { authRoutes } from './auth.js';
import { trendRoutes } from './trends.js';
import { opportunityRoutes } from './opportunities.js';
import { contentDraftRoutes, type ContentDraftRoutesOptions } from './content-drafts.js';
import { approvalRoutes } from './approvals.js';
import { outboxRoutes } from './outbox.js';
import { cycleRoutes } from './cycles.js';
import { analyticsRoutes } from './analytics.js';
import { optimizationRoutes } from './optimization.js';
import { instaflowRoutes } from './instaflow.js';
import { schedulerRoutes } from './scheduler.js';
import { workerRoutes } from './worker.js';
import { mediaRoutes } from './media.js';
import { socialRoutes, type SocialRoutesOptions } from './social.js';

export interface V1RoutesOptions {
  contentDrafts?: ContentDraftRoutesOptions | undefined;
  managedMediaDir?: string | undefined;
  socialOptions?: SocialRoutesOptions | undefined;
}

export const v1Routes = (
  contextOrRepos: ApplicationContext | ApiRepositories,
  authenticator: IAuthenticator,
  options?: V1RoutesOptions
): FastifyPluginAsync => {
  return async (fastify) => {
    // Resolve full ApplicationContext if only ApiRepositories was provided
    let context: ApplicationContext;
    if ('orchestrator' in contextOrRepos) {
      context = contextOrRepos as ApplicationContext;
    } else {
      const repos = contextOrRepos as ApiRepositories;
      context = createApplicationContext({
        cycleRepo: repos.cycles,
        approvalRepo: repos.approvals,
        outboxRepo: repos.outbox,
        signalsRepo: repos.signals,
        trendsRepo: repos.trends,
        opportunitiesRepo: repos.opportunities,
        draftsRepo: repos.drafts,
        scheduleRepo: repos.schedules,
        heartbeatRepo: repos.heartbeats,
        measurementRepo: repos.measurements,
        baselineRepo: repos.baselines,
        evaluationRepo: repos.evaluations,
        learningRepo: repos.learnings,
        experimentRepo: repos.experiments,
        attributionRepo: repos.attributions,
        policyRepo: repos.policies,
      });
    }

    // 1. Health & Diagnostics
    await fastify.register(healthRoutes(context, authenticator));

    // 2. Authenticated Identity & Permissions Probe (Step 52)
    await fastify.register(authRoutes(authenticator));

    // 3. Trend & Opportunity Intelligence
    await fastify.register(trendRoutes(context.repositories, authenticator));
    await fastify.register(opportunityRoutes(context.repositories, authenticator));

    // 3. Content Drafts, Media Streaming & Human Approvals
    await fastify.register(contentDraftRoutes(context.repositories, authenticator, options?.contentDrafts));
    await fastify.register(
      mediaRoutes(context.repositories, authenticator, {
        managedMediaDir: options?.managedMediaDir ?? options?.contentDrafts?.managedMediaDir,
      })
    );
    await fastify.register(approvalRoutes(context.repositories, authenticator));
    await fastify.register(outboxRoutes(context.repositories, authenticator));

    // 4. Step 18–23 Marketing Cycles & Durable Orchestrator
    await fastify.register(cycleRoutes(context, authenticator));

    // 5. Step 16/22 Analytics & Conversion Attribution
    await fastify.register(analyticsRoutes(context, authenticator));

    // 6. Step 17 Autonomous Optimization & Policy Registry
    await fastify.register(optimizationRoutes(context, authenticator));

    // 7. Step 21 Controlled InstaFlow API Boundary
    await fastify.register(instaflowRoutes(context, authenticator));

    // 8. Step 24 Background Scheduler & Worker Endpoints
    await fastify.register(schedulerRoutes(context, authenticator));
    await fastify.register(workerRoutes(context, authenticator));

    // 9. Step 5D Phase 2 Fastify OAuth Routes (YouTube & LinkedIn)
    await fastify.register(socialRoutes(contextOrRepos, authenticator, options?.socialOptions));
  };
};
