import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CampaignBriefSchema,
  CampaignExecutionModeSchema,
  DryRunExportArtifactSchema,
  normalizeDryRunExportArtifact,
  ContentDraftSchema,
  ApprovalRequestSchema,
  ApprovalAuditEntrySchema,
  CycleEventSchema,
  MarketingCycleSchema,
  CycleStageSchema,
  CycleTriggerTypeSchema,
  CycleStageTypeSchema,
  CycleStateSchema,
  PolicyScopeSchema,
  createApiResponseSchema,
} from '@infloura/schemas';
import type { ApplicationContext } from '@infloura/tools';
import {
  requireAuth,
  ForbiddenWorkspaceAccessError,
  type IAuthenticator,
  type IWorkspaceAuthorizationService,
} from '../../security/index.js';

const CycleParamSchema = z.object({
  id: z.string().min(1),
});

const CycleStatusParamSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(190)
    .regex(
      /^[a-zA-Z0-9_\-]+$/,
      'Cycle ID must contain only ASCII alphanumeric, hyphen, or underscore characters and be at most 190 characters'
    ),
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
  scope: PolicyScopeSchema.default({}),
  correlationId: z.string().optional(),
  idempotencyKey: z.string().optional(),
  maxStageAttempts: z.number().int().positive().max(10).optional(),
  executionMode: z.enum(['AUTO_RUN_UNTIL_PAUSE', 'STEP_BY_STEP', 'DRY_RUN_EXPORT']).optional(),
  campaignExecutionMode: CampaignExecutionModeSchema.optional(),
  brief: CampaignBriefSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
});

const CycleStatusBundleSchema = z.object({
  cycle: MarketingCycleSchema,
  campaignBrief: CampaignBriefSchema.nullable(),
  executionMode: CampaignExecutionModeSchema.nullable(),
  isLocked: z.boolean(),
  canResume: z.boolean(),
  canPause: z.boolean(),
  canCancel: z.boolean(),
  waitingReason: z.string().optional(),
  stages: z.array(CycleStageSchema),
  events: z.array(CycleEventSchema),
  intelligence: z.record(z.unknown()).nullable(),
  strategy: z.record(z.unknown()).nullable(),
  drafts: z.array(ContentDraftSchema),
  approvals: z.array(ApprovalRequestSchema),
  approvalAuditHistory: z.array(ApprovalAuditEntrySchema),
  dryRunResult: DryRunExportArtifactSchema.nullable(),
});

function extractCycleWorkspaceId(cycle: { metadata?: Record<string, unknown> | undefined }): string | null {
  const raw = cycle.metadata?.['workspaceId'];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

export interface CycleRoutesOptions {
  workspaceAuthService?: IWorkspaceAuthorizationService | undefined;
}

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
  authenticator: IAuthenticator,
  options?: CycleRoutesOptions
): FastifyPluginAsync => {
  const verifyOptionalWorkspace = async (
    request: any,
    reply: any,
    requiredRole: 'VIEWER' | 'OPERATOR'
  ): Promise<boolean> => {
    const rawWsHeader = request.headers['x-workspace-id'];
    if (rawWsHeader === undefined) {
      return true;
    }
    if (!options?.workspaceAuthService) {
      await reply.status(403).send({
        success: false,
        error: {
          code: 'WORKSPACE_AUTHORIZATION_UNAVAILABLE',
          message: 'Workspace authorization service is not configured; workspace-scoped cycle access rejected.',
        },
        timestamp: new Date().toISOString(),
      });
      return false;
    }
    if (typeof rawWsHeader !== 'string' || rawWsHeader.trim().length === 0) {
      await reply.status(400).send({
        success: false,
        error: {
          code: 'INVALID_WORKSPACE_HEADER',
          message: 'x-workspace-id header must be a non-empty string.',
        },
        timestamp: new Date().toISOString(),
      });
      return false;
    }
    try {
      const membership = await options.workspaceAuthService.assertWorkspaceAccess(
        request.identity!,
        rawWsHeader.trim(),
        requiredRole
      );
      request.workspaceContext = {
        workspaceId: membership.workspaceId,
        principalSubject: request.identity!.subject,
        role: membership.role,
      };
      return true;
    } catch (err: unknown) {
      const message =
        err instanceof ForbiddenWorkspaceAccessError
          ? err.message
          : 'Forbidden: Insufficient workspace access permissions.';
      await reply.status(403).send({
        success: false,
        error: {
          code: 'FORBIDDEN_WORKSPACE_ACCESS',
          message,
        },
        timestamp: new Date().toISOString(),
      });
      return false;
    }
  };

  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 1. POST /v1/cycles - Create and start a durable marketing cycle
    app.post(
      '/cycles',
      {
        preValidation: requireAuth(authenticator, ['cycles:write']),
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'OPERATOR');
        },
        schema: {
          body: StartCycleBodySchema,
          response: {
            201: createApiResponseSchema(MarketingCycleSchema),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const correlationId = request.body.correlationId || request.correlationId || `corr_${Date.now()}`;
        const idempotencyKey = request.body.idempotencyKey || `idem_cyc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

        const runMode =
          request.body.executionMode === 'STEP_BY_STEP' ? 'STEP_BY_STEP' : 'AUTO_RUN_UNTIL_PAUSE';
        const hasBrief =
          request.body.brief !== undefined || request.body.metadata?.['campaignBrief'] !== undefined;
        const rawCampaignMode =
          request.body.campaignExecutionMode ?? request.body.metadata?.['executionMode'];
        if (
          rawCampaignMode === 'LIVE_OUTBOX' ||
          (hasBrief &&
            rawCampaignMode !== undefined &&
            rawCampaignMode !== 'DRY_RUN_EXPORT')
        ) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'UNSUPPORTED_EXECUTION_MODE',
              message:
                'Execution mode "LIVE_OUTBOX" is disabled in this prototype; CampaignBrief cycles must use "DRY_RUN_EXPORT".',
            },
            timestamp: new Date().toISOString(),
          });
        }
        const campaignExecMode =
          hasBrief
            ? 'DRY_RUN_EXPORT'
            : (request.body.campaignExecutionMode ??
              (request.body.executionMode === 'DRY_RUN_EXPORT' ? 'DRY_RUN_EXPORT' : undefined));

        const rawMeta = { ...(request.body.metadata ?? {}) };
        if (request.workspaceContext?.workspaceId) {
          rawMeta['workspaceId'] = request.workspaceContext.workspaceId;
        }

        const cycle = await context.orchestrator.startCycle({
          triggerType: request.body.triggerType,
          scope: request.body.scope,
          correlationId,
          idempotencyKey,
          maxStageAttempts: request.body.maxStageAttempts,
          executionMode: runMode,
          campaignExecutionMode: campaignExecMode,
          brief: request.body.brief,
          metadata: rawMeta,
        });

        return reply.status(201).send({
          success: true,
          data: cycle,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 2. GET /v1/cycles - List marketing cycles with pagination & workspace isolation
    app.get(
      '/cycles',
      {
        preValidation: requireAuth(authenticator, ['cycles:read']),
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'VIEWER');
        },
        schema: {
          querystring: ListCyclesQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(MarketingCycleSchema)),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const callerWs = request.workspaceContext?.workspaceId ?? null;
        const cycles = await context.repositories.cycles.listCycles({
          state: request.query.state,
          currentStage: request.query.currentStage,
          correlationId: request.query.correlationId,
          workspaceId: callerWs,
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
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'VIEWER');
        },
        schema: {
          params: CycleParamSchema,
          response: {
            200: createApiResponseSchema(MarketingCycleSchema),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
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

        const cycleWs = extractCycleWorkspaceId(cycle);
        const callerWs = request.workspaceContext?.workspaceId ?? null;
        if (cycleWs !== callerWs) {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN_WORKSPACE_ACCESS',
              message: `Cycle '${cycle.id}' does not belong to authorized workspace scope.`,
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
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'VIEWER');
        },
        schema: {
          params: CycleParamSchema,
          response: {
            200: createApiResponseSchema(z.array(CycleStageSchema)),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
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

        const cycleWs = extractCycleWorkspaceId(cycle);
        const callerWs = request.workspaceContext?.workspaceId ?? null;
        if (cycleWs !== callerWs) {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN_WORKSPACE_ACCESS',
              message: `Cycle '${cycle.id}' does not belong to authorized workspace scope.`,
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

    // 4b. GET /v1/cycles/:id/status - Full Campaign Bundle Status (P3)
    app.get(
      '/cycles/:id/status',
      {
        preValidation: requireAuth(authenticator, ['cycles:read']),
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'VIEWER');
        },
        schema: {
          params: CycleStatusParamSchema,
          response: {
            200: createApiResponseSchema(CycleStatusBundleSchema),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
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

        const cycleWs =
          typeof cycle.metadata?.['workspaceId'] === 'string' && cycle.metadata['workspaceId'].trim().length > 0
            ? (cycle.metadata['workspaceId'] as string).trim()
            : null;
        const callerWs = request.workspaceContext?.workspaceId ?? null;

        if (cycleWs !== callerWs) {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN_WORKSPACE_ACCESS',
              message: `Cycle '${cycle.id}' does not belong to authorized workspace scope.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const report = await context.orchestrator.getCycleStatus(cycle.id);
        const researchStage = report.stages.find((s) => s.stageType === 'RESEARCH');
        const oppStage = report.stages.find((s) => s.stageType === 'OPPORTUNITY_ANALYSIS');
        const strategyStage = report.stages.find((s) => s.stageType === 'CONTENT_STRATEGY');
        const execStage = report.stages.find((s) => s.stageType === 'EXECUTION');

        const intelligenceRaw =
          strategyStage?.outputReferences?.['intelligence'] ??
          oppStage?.outputReferences?.['intelligence'] ??
          researchStage?.outputReferences?.['intelligence'] ??
          null;
        const intelligence =
          intelligenceRaw && typeof intelligenceRaw === 'object' && !Array.isArray(intelligenceRaw)
            ? (intelligenceRaw as Record<string, unknown>)
            : null;

        const rawStrategies = strategyStage?.outputReferences?.['strategies'];
        let strategy: Record<string, unknown> | null = null;
        if (Array.isArray(rawStrategies) && rawStrategies.length > 0) {
          const preferred =
            (cycle.strategyPlanId
              ? rawStrategies.find((s: any) => s && s.id === cycle.strategyPlanId)
              : null) ?? rawStrategies[0];
          if (preferred && typeof preferred === 'object') {
            strategy = preferred as Record<string, unknown>;
          }
        }

        const rawDryRun = execStage?.outputReferences?.['dryRunResult'];
        const dryRunResult = normalizeDryRunExportArtifact(rawDryRun, cycle.id);

        const parsedBrief = CampaignBriefSchema.safeParse(cycle.metadata?.['campaignBrief']);
        const campaignBrief = parsedBrief.success ? parsedBrief.data : null;

        const parsedExecMode = CampaignExecutionModeSchema.safeParse(cycle.metadata?.['executionMode']);
        const executionMode = parsedExecMode.success ? parsedExecMode.data : null;

        // Batched DB reads (no N+1 queries)
        const drafts = await context.repositories.drafts.list({
          cycleId: cycle.id,
          workspaceId: cycleWs,
        });

        const draftIds = Array.from(
          new Set([
            ...drafts.map((d) => d.id),
            ...(cycle.generatedContentDraftIds || []),
          ])
        );

        let approvals = context.repositories.approvals.getByDraftIds
          ? await context.repositories.approvals.getByDraftIds(draftIds)
          : [];
        if (cycle.approvalRequestIds && cycle.approvalRequestIds.length > 0) {
          const seenIds = new Set(approvals.map((a) => a.id));
          const missingIds = cycle.approvalRequestIds.filter((id) => !seenIds.has(id));
          if (missingIds.length > 0 && context.repositories.approvals.getByIds) {
            const extra = await context.repositories.approvals.getByIds(missingIds);
            approvals = [...approvals, ...extra];
          }
        }

        const approvalIds = approvals.map((a) => a.id);
        const approvalAuditHistory =
          approvalIds.length > 0 && context.repositories.approvals.getAuditHistoryByApprovalIds
            ? await context.repositories.approvals.getAuditHistoryByApprovalIds(approvalIds)
            : [];

        return {
          success: true,
          data: {
            cycle: report.cycle,
            campaignBrief,
            executionMode,
            isLocked: report.isLocked,
            canResume: report.canResume,
            canPause: report.canPause,
            canCancel: report.canCancel,
            ...(report.waitingReason !== undefined ? { waitingReason: report.waitingReason } : {}),
            stages: report.stages,
            events: report.events,
            intelligence,
            strategy,
            drafts,
            approvals,
            approvalAuditHistory,
            dryRunResult,
          },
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
