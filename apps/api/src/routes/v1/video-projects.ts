import crypto from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CreateVideoProjectInputSchema,
  UpdateVideoProjectInputSchema,
  TransitionVideoProjectInputSchema,
  RenderVideoProjectInputSchema,
  VideoProjectStatusSchema,
  PutVideoProjectEdlInputSchema,
  EnqueueAiPlanningJobInputSchema,
  EditScenePlanInputSchema,
  ReviewDecisionInputSchema,
  ApproveEdlFromPlanInputSchema,
  EvaluateVideoQualityInputSchema,
  CreateRevisionProposalInputSchema,
  RevisionDecisionInputSchema,
  StartIntelligentWorkflowInputSchema,
  type VideoEditingJob,
  type PublicVideoEditingJobDto,
  type VideoRenderOutput,
  type PublicVideoRenderOutputDto,
  type VideoAiPlanningJob,
  type PublicVideoAiPlanningJobDto,
  type VideoScenePlanRecord,
  type PublicVideoScenePlanDto,
} from '@infloura/schemas';
import {
  SqliteVideoProjectRepository,
  SqliteVideoEditingJobRepository,
  SqliteVideoEdlRepository,
  SqliteVideoRenderOutputRepository,
  SqliteVideoAiPlanningJobRepository,
  SqliteVideoScenePlanRepository,
  SqliteVideoScenePlanReviewRepository,
  SqliteVideoQualityEvaluationRepository,
  SqliteVideoRevisionProposalRepository,
  SqliteVideoIntelligentWorkflowRepository,
  SqliteMediaAssetRepository,
  DraftNotFoundError,
  DraftWorkspaceUnassignedError,
  CrossWorkspaceDraftLinkError,
  VideoProjectNotFoundError,
  VideoProjectStateConflictError,
  VideoProjectVersionConflictError,
  VideoJobIdempotencyConflictError,
  VideoEditingJobNotFoundError,
  VideoEditingJobStateConflictError,
  VideoEdlRevisionConflictError,
  VideoEdlAssetValidationError,
  VideoRenderOutputNotFoundError,
  VideoRenderOutputStateConflictError,
  VideoAiPlanningJobNotFoundError,
  VideoAiPlanningJobIdempotencyConflictError,
  VideoAiPlanningJobStateConflictError,
  VideoScenePlanNotFoundError,
  VideoScenePlanRevisionConflictError,
  VideoScenePlanReviewConflictError,
  VideoScenePlanApprovalIdempotencyConflictError,
  VideoQualityEvaluationNotFoundError,
  VideoQualityEvaluationIdempotencyConflictError,
  VideoRevisionProposalNotFoundError,
  VideoRevisionProposalIdempotencyConflictError,
  VideoRevisionProposalStateConflictError,
  VideoRevisionCycleLimitExceededError,
  VideoIntelligentWorkflowNotFoundError,
  VideoIntelligentWorkflowIdempotencyConflictError,
  VideoIntelligentWorkflowStateConflictError,
  type DatabaseInstance,
  type IVideoProjectRepository,
  type IVideoEditingJobRepository,
  type IVideoEdlRepository,
  type IVideoRenderOutputRepository,
  type IVideoAiPlanningJobRepository,
  type IVideoScenePlanRepository,
  type IVideoScenePlanReviewRepository,
  type IVideoQualityEvaluationRepository,
  type IVideoRevisionProposalRepository,
  type IVideoIntelligentWorkflowRepository,
  type IMediaAssetRepository,
} from '@infloura/database';
import {
  VideoEdlCompiler,
  EdlCompilationError,
  ScenePlanToEdlConverter,
  ScenePlanToEdlConversionError,
  VideoQualityEvaluator,
  QualityEvaluationInputError,
  ControlledRevisionEngine,
  ControlledRevisionInputError,
  PostRenderQualityEvaluator,
  PostRenderEvaluationError,
  AiVideoProviderRegistry,
  VisionTransportError,
  purgeKeysAndVerifyAbsence,
  FfmpegBinaryResolver,
  type IFfmpegBinaryResolver,
  type IStreamingMediaObjectStore,
} from '@infloura/tools';
import {
  requireAuth,
  requireWorkspaceMembership,
  type IAuthenticator,
  type IWorkspaceAuthorizationService,
  type WorkspaceRole,
} from '../../security/index.js';
import { streamStoredObjectReply } from './media-stream-helper.js';

const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9._-]{8,128}$/;

const ProjectIdParamSchema = z.object({
  projectId: z.string().min(1).max(190),
});

const JobIdParamSchema = z.object({
  jobId: z.string().min(1).max(190),
});

const RenderIdParamSchema = z.object({
  projectId: z.string().min(1).max(190),
  renderId: z.string().min(1).max(190),
});

const PlanIdParamSchema = z.object({
  projectId: z.string().min(1).max(190),
  planId: z.string().min(1).max(190),
});

const EvaluationIdParamSchema = z.object({
  projectId: z.string().min(1).max(190),
  evaluationId: z.string().min(1).max(190),
});

const RevisionProposalIdParamSchema = z.object({
  projectId: z.string().min(1).max(190),
  proposalId: z.string().min(1).max(190),
});

const WorkflowIdParamSchema = z.object({
  projectId: z.string().min(1).max(190),
  workflowId: z.string().min(1).max(190),
});

const WorkflowHumanDecisionBodySchema = z
  .object({
    decision: z.enum(['HUMAN_APPROVED', 'HUMAN_REJECTED']),
    approvedEdlRevision: z.number().int().min(1).optional(),
  })
  .strict();

const ListProjectsQuerySchema = z.object({
  status: VideoProjectStatusSchema.optional(),
});

function sortJsonDeterministically(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonDeterministically);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortJsonDeterministically((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function computeCanonicalRequestHash(payload: unknown): string {
  const canonical = JSON.stringify(sortJsonDeterministically(payload ?? {}));
  return crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex');
}

export function toPublicVideoEditingJobDto(job: VideoEditingJob): PublicVideoEditingJobDto {
  return {
    id: job.id,
    videoProjectId: job.videoProjectId,
    workspaceId: job.workspaceId,
    status: job.status,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    totalAttempts: job.totalAttempts,
    retryGeneration: job.retryGeneration,
    availableAt: job.availableAt,
    startedAt: job.startedAt ?? null,
    completedAt: job.completedAt ?? null,
    lastErrorCode: job.lastErrorCode ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export function toPublicVideoRenderOutputDto(output: VideoRenderOutput): PublicVideoRenderOutputDto {
  return {
    id: output.id,
    videoProjectId: output.videoProjectId,
    videoEditingJobId: output.videoEditingJobId,
    workspaceId: output.workspaceId,
    edlRevision: output.edlRevision,
    compilerVersion: output.compilerVersion,
    compilerPlanHash: output.compilerPlanHash,
    status: output.status,
    fileSizeBytes: output.fileSizeBytes ?? null,
    sha256Hex: output.sha256Hex ?? null,
    durationMs: output.durationMs ?? null,
    width: output.width ?? null,
    height: output.height ?? null,
    fps: output.fps ?? null,
    videoCodec: output.videoCodec ?? null,
    audioCodec: output.audioCodec ?? null,
    objectDeletedAt: output.objectDeletedAt ?? null,
    createdAt: output.createdAt,
    updatedAt: output.updatedAt,
  };
}

export function toPublicVideoAiPlanningJobDto(job: VideoAiPlanningJob): PublicVideoAiPlanningJobDto {
  return {
    id: job.id,
    videoProjectId: job.videoProjectId,
    workspaceId: job.workspaceId,
    status: job.status,
    promptVersion: job.promptVersion,
    correlationId: job.correlationId,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    totalAttempts: job.totalAttempts,
    retryGeneration: job.retryGeneration,
    availableAt: job.availableAt,
    startedAt: job.startedAt ?? null,
    completedAt: job.completedAt ?? null,
    tokenUsageJson: job.tokenUsageJson ?? null,
    lastErrorCode: job.lastErrorCode ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export function toPublicVideoScenePlanDto(plan: VideoScenePlanRecord): PublicVideoScenePlanDto {
  return {
    id: plan.id,
    videoProjectId: plan.videoProjectId,
    workspaceId: plan.workspaceId,
    planningJobId: plan.planningJobId,
    planRevision: plan.planRevision,
    status: plan.status,
    promptVersion: plan.promptVersion,
    scenePlanJson: plan.scenePlanJson,
    planHash: plan.planHash,
    acceptedEdlRevision: plan.acceptedEdlRevision ?? null,
    createdBy: plan.createdBy,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  };
}

export interface VideoProjectRoutesOptions {
  workspaceAuthService?: IWorkspaceAuthorizationService | undefined;
  videoProjectRepo?: IVideoProjectRepository | undefined;
  videoEditingJobRepo?: IVideoEditingJobRepository | undefined;
  videoEdlRepo?: IVideoEdlRepository | undefined;
  videoRenderOutputRepo?: IVideoRenderOutputRepository | undefined;
  videoAiPlanningJobRepo?: IVideoAiPlanningJobRepository | undefined;
  videoScenePlanRepo?: IVideoScenePlanRepository | undefined;
  videoScenePlanReviewRepo?: IVideoScenePlanReviewRepository | undefined;
  videoQualityEvalRepo?: IVideoQualityEvaluationRepository | undefined;
  videoRevisionProposalRepo?: IVideoRevisionProposalRepository | undefined;
  videoIntelligentWorkflowRepo?: IVideoIntelligentWorkflowRepository | undefined;
  binaryResolver?: IFfmpegBinaryResolver | undefined;
  aiProviderRegistry?: AiVideoProviderRegistry | undefined;
  mediaAssetRepo?: IMediaAssetRepository | undefined;
  mediaStore?: IStreamingMediaObjectStore | undefined;
  dbInstance?: DatabaseInstance | undefined;
}

function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string
) {
  return reply.status(statusCode).send({
    success: false,
    error: { code, message },
    timestamp: new Date().toISOString(),
  });
}

function mapDomainError(reply: FastifyReply, err: unknown) {
  if (err instanceof DraftNotFoundError) {
    return sendError(reply, 404, 'DRAFT_NOT_FOUND', err.message);
  }
  if (err instanceof DraftWorkspaceUnassignedError) {
    return sendError(reply, 422, 'DRAFT_WORKSPACE_UNASSIGNED', err.message);
  }
  if (err instanceof CrossWorkspaceDraftLinkError) {
    return sendError(reply, 403, 'CROSS_WORKSPACE_DRAFT_FORBIDDEN', err.message);
  }
  if (err instanceof VideoProjectNotFoundError) {
    return sendError(reply, 404, 'VIDEO_PROJECT_NOT_FOUND', err.message);
  }
  if (err instanceof VideoEditingJobNotFoundError) {
    return sendError(reply, 404, 'VIDEO_EDITING_JOB_NOT_FOUND', err.message);
  }
  if (err instanceof VideoProjectVersionConflictError) {
    return sendError(reply, 409, 'VIDEO_PROJECT_VERSION_CONFLICT', err.message);
  }
  if (err instanceof VideoProjectStateConflictError) {
    return sendError(reply, 409, 'VIDEO_PROJECT_STATE_CONFLICT', err.message);
  }
  if (err instanceof VideoJobIdempotencyConflictError) {
    return sendError(reply, 409, 'IDEMPOTENCY_KEY_CONFLICT', err.message);
  }
  if (err instanceof VideoEditingJobStateConflictError) {
    return sendError(reply, 409, 'VIDEO_EDITING_JOB_STATE_CONFLICT', err.message);
  }
  if (err instanceof VideoEdlRevisionConflictError) {
    return sendError(reply, 409, 'VIDEO_EDL_REVISION_CONFLICT', err.message);
  }
  if (err instanceof VideoEdlAssetValidationError) {
    return sendError(reply, 422, 'VIDEO_EDL_ASSET_INVALID', err.message);
  }
  if (err instanceof EdlCompilationError) {
    return sendError(reply, 422, err.code, err.message);
  }
  if (err instanceof VideoRenderOutputNotFoundError) {
    return sendError(reply, 404, 'VIDEO_RENDER_OUTPUT_NOT_FOUND', err.message);
  }
  if (err instanceof VideoRenderOutputStateConflictError) {
    return sendError(reply, 409, 'VIDEO_RENDER_OUTPUT_STATE_CONFLICT', err.message);
  }
  if (err instanceof VideoAiPlanningJobNotFoundError) {
    return sendError(reply, 404, 'VIDEO_AI_PLANNING_JOB_NOT_FOUND', err.message);
  }
  if (err instanceof VideoAiPlanningJobIdempotencyConflictError) {
    return sendError(reply, 409, 'IDEMPOTENCY_KEY_CONFLICT', err.message);
  }
  if (err instanceof VideoAiPlanningJobStateConflictError) {
    return sendError(reply, 409, 'VIDEO_AI_PLANNING_JOB_STATE_CONFLICT', err.message);
  }
  if (err instanceof VideoScenePlanNotFoundError) {
    return sendError(reply, 404, 'VIDEO_SCENE_PLAN_NOT_FOUND', err.message);
  }
  if (err instanceof VideoScenePlanApprovalIdempotencyConflictError) {
    return sendError(reply, 409, 'IDEMPOTENCY_KEY_CONFLICT', err.message);
  }
  if (err instanceof VideoScenePlanRevisionConflictError || err instanceof VideoScenePlanReviewConflictError) {
    return sendError(reply, 409, 'VIDEO_SCENE_PLAN_CONFLICT', err.message);
  }
  if (err instanceof ScenePlanToEdlConversionError) {
    return sendError(reply, 422, err.code, err.message);
  }
  if (err instanceof VideoQualityEvaluationNotFoundError) {
    return sendError(reply, 404, 'VIDEO_QUALITY_EVALUATION_NOT_FOUND', err.message);
  }
  if (err instanceof VideoQualityEvaluationIdempotencyConflictError) {
    return sendError(reply, 409, 'IDEMPOTENCY_KEY_CONFLICT', err.message);
  }
  if (err instanceof QualityEvaluationInputError) {
    const status =
      err.code === 'PROJECT_NOT_FOUND' || err.code === 'EVALUATION_TARGET_NOT_FOUND' ? 404 : 422;
    return sendError(reply, status, err.code, err.message);
  }
  if (err instanceof VideoRevisionProposalNotFoundError) {
    return sendError(reply, 404, 'VIDEO_REVISION_PROPOSAL_NOT_FOUND', err.message);
  }
  if (err instanceof VideoRevisionProposalIdempotencyConflictError) {
    return sendError(reply, 409, 'IDEMPOTENCY_KEY_CONFLICT', err.message);
  }
  if (err instanceof VideoRevisionProposalStateConflictError) {
    return sendError(reply, 409, 'VIDEO_REVISION_PROPOSAL_CONFLICT', err.message);
  }
  if (err instanceof VideoRevisionCycleLimitExceededError) {
    return sendError(reply, 422, 'REVISION_CYCLE_LIMIT_EXCEEDED', err.message);
  }
  if (err instanceof ControlledRevisionInputError) {
    const status =
      err.code === 'EVALUATION_NOT_FOUND' || err.code === 'BASE_SCENE_PLAN_NOT_FOUND' ? 404 : 422;
    return sendError(reply, status, err.code, err.message);
  }
  if (err instanceof PostRenderEvaluationError) {
    const status =
      err.code === 'PROJECT_NOT_FOUND' || err.code === 'RENDER_OUTPUT_NOT_FOUND' ? 404 : 422;
    return sendError(reply, status, err.code, err.message);
  }
  if (err instanceof VisionTransportError) {
    const status =
      err.code === 'TIMEOUT' || err.code === 'HTTP_ERROR' || err.code === 'OVERSIZED_RESPONSE' ? 502 : 422;
    return sendError(reply, status, `AI_PROVIDER_${err.code}`, err.message);
  }
  if (err instanceof VideoIntelligentWorkflowNotFoundError) {
    return sendError(reply, 404, 'VIDEO_INTELLIGENT_WORKFLOW_NOT_FOUND', err.message);
  }
  if (err instanceof VideoIntelligentWorkflowIdempotencyConflictError) {
    return sendError(reply, 409, 'IDEMPOTENCY_KEY_CONFLICT', err.message);
  }
  if (err instanceof VideoIntelligentWorkflowStateConflictError) {
    return sendError(reply, 409, 'VIDEO_INTELLIGENT_WORKFLOW_CONFLICT', err.message);
  }
  throw err;
}

export const videoProjectRoutes = (
  authenticator: IAuthenticator,
  options: VideoProjectRoutesOptions = {}
): FastifyPluginAsync => {
  const projectRepo =
    options.videoProjectRepo ??
    (options.dbInstance ? new SqliteVideoProjectRepository(options.dbInstance) : undefined);
  const jobRepo =
    options.videoEditingJobRepo ??
    (options.dbInstance ? new SqliteVideoEditingJobRepository(options.dbInstance) : undefined);
  const edlRepo =
    options.videoEdlRepo ??
    (options.dbInstance ? new SqliteVideoEdlRepository(options.dbInstance) : undefined);
  const outputRepo =
    options.videoRenderOutputRepo ??
    (options.dbInstance ? new SqliteVideoRenderOutputRepository(options.dbInstance) : undefined);
  const aiPlanningJobRepo =
    options.videoAiPlanningJobRepo ??
    (options.dbInstance ? new SqliteVideoAiPlanningJobRepository(options.dbInstance) : undefined);
  const scenePlanRepo =
    options.videoScenePlanRepo ??
    (options.dbInstance ? new SqliteVideoScenePlanRepository(options.dbInstance) : undefined);
  const scenePlanReviewRepo =
    options.videoScenePlanReviewRepo ??
    (options.dbInstance ? new SqliteVideoScenePlanReviewRepository(options.dbInstance) : undefined);
  const qualityEvalRepo =
    options.videoQualityEvalRepo ??
    (options.dbInstance ? new SqliteVideoQualityEvaluationRepository(options.dbInstance) : undefined);
  const revisionProposalRepo =
    options.videoRevisionProposalRepo ??
    (options.dbInstance ? new SqliteVideoRevisionProposalRepository(options.dbInstance) : undefined);
  const intelligentWorkflowRepo =
    options.videoIntelligentWorkflowRepo ??
    (options.dbInstance ? new SqliteVideoIntelligentWorkflowRepository(options.dbInstance) : undefined);
  const binaryResolver = options.binaryResolver ?? new FfmpegBinaryResolver();
  const aiProviderRegistry = options.aiProviderRegistry ?? new AiVideoProviderRegistry();
  const assetRepo =
    options.mediaAssetRepo ??
    (options.dbInstance ? new SqliteMediaAssetRepository(options.dbInstance) : undefined);
  const qualityEvaluator =
    projectRepo && assetRepo
      ? new VideoQualityEvaluator({
          projectRepo,
          assetRepo,
          scenePlanRepo,
          edlRepo,
          outputRepo,
        })
      : undefined;
  const revisionEngine =
    qualityEvalRepo && scenePlanRepo && edlRepo && assetRepo && revisionProposalRepo
      ? new ControlledRevisionEngine({
          evalRepo: qualityEvalRepo,
          scenePlanRepo,
          edlRepo,
          assetRepo,
          revisionRepo: revisionProposalRepo,
          store: options.mediaStore,
        })
      : undefined;
  const edlCompiler =
    assetRepo && options.mediaStore
      ? new VideoEdlCompiler({ assetRepo, store: options.mediaStore })
      : undefined;
  const postRenderEvaluator =
    projectRepo && outputRepo && edlRepo && assetRepo && qualityEvalRepo
      ? new PostRenderQualityEvaluator({
          projectRepo,
          outputRepo,
          edlRepo,
          assetRepo,
          evalRepo: qualityEvalRepo,
          scenePlanRepo,
          revisionEngine,
          store: options.mediaStore,
          binaryResolver,
        })
      : undefined;
  const sceneToEdlConverter =
    assetRepo && options.mediaStore
      ? new ScenePlanToEdlConverter({ assetRepo, store: options.mediaStore })
      : undefined;

  const requireWorkspaceGuard = (minimumRole: WorkspaceRole) => {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      if (!options.workspaceAuthService || !projectRepo || !jobRepo) {
        sendError(
          reply,
          503,
          'WORKSPACE_AUTHORIZATION_UNAVAILABLE',
          'Video project authorization or persistence service is not configured.'
        );
        return;
      }
      const guard = requireWorkspaceMembership(options.workspaceAuthService, minimumRole);
      await guard(request, reply);
    };
  };

  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 0. GET /v1/video-projects/media-capabilities — Safe FFmpeg/FFprobe capability check (no internal paths exposed)
    app.get(
      '/video-projects/media-capabilities',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        const caps = binaryResolver.probeCapabilities
          ? await binaryResolver.probeCapabilities()
          : {
              ...(await binaryResolver.checkAvailability()),
              ffmpegAvailable: false,
              ffprobeAvailable: false,
              codecs: { libx264: false, aac: false },
              filters: {
                ass: false,
                subtitles: false,
                xfade: false,
                acrossfade: false,
                ebur128: false,
                silencedetect: false,
                blackdetect: false,
                freezedetect: false,
              },
            };
        return reply.status(200).send({
          success: true,
          data: {
            isAvailable: caps.isAvailable,
            ffmpegAvailable: caps.ffmpegAvailable,
            ffprobeAvailable: caps.ffprobeAvailable,
            source: caps.source ?? null,
            ffmpegVersion: caps.ffmpegVersion ?? null,
            ffprobeVersion: caps.ffprobeVersion ?? null,
            codecs: caps.codecs,
            filters: caps.filters,
            diagnosticHint: caps.diagnosticHint ?? null,
          },
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 1. POST /v1/video-projects
    app.post(
      '/video-projects',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          body: CreateVideoProjectInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        try {
          const project = await projectRepo!.createProject({
            workspaceId: ws.workspaceId,
            title: request.body.title,
            contentDraftId: request.body.contentDraftId ?? null,
            metadataJson: request.body.metadataJson ?? null,
            createdBy: ws.principalSubject,
          });
          return reply.status(201).send({
            success: true,
            data: project,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 2. GET /v1/video-projects
    app.get(
      '/video-projects',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          querystring: ListProjectsQuerySchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        const projects = await projectRepo!.listByWorkspace(ws.workspaceId, request.query.status);
        return reply.status(200).send({
          success: true,
          data: projects,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 3. GET /v1/video-projects/:projectId
    app.get(
      '/video-projects/:projectId',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: ProjectIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        const project = await projectRepo!.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
        if (!project) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_NOT_FOUND',
            `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
          );
        }
        return reply.status(200).send({
          success: true,
          data: project,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 4. PATCH /v1/video-projects/:projectId
    app.patch(
      '/video-projects/:projectId',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: UpdateVideoProjectInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        try {
          const updated = await projectRepo!.updateProject({
            id: request.params.projectId,
            workspaceId: ws.workspaceId,
            expectedVersion: request.body.expectedVersion,
            title: request.body.title,
            contentDraftId: request.body.contentDraftId,
            metadataJson: request.body.metadataJson,
          });
          return reply.status(200).send({
            success: true,
            data: updated,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 5. POST /v1/video-projects/:projectId/ready
    app.post(
      '/video-projects/:projectId/ready',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: TransitionVideoProjectInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        try {
          const updated = await projectRepo!.transitionToReady(
            request.params.projectId,
            ws.workspaceId,
            request.body.expectedVersion
          );
          return reply.status(200).send({
            success: true,
            data: updated,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 6. POST /v1/video-projects/:projectId/archive
    app.post(
      '/video-projects/:projectId/archive',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: TransitionVideoProjectInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        try {
          const updated = await projectRepo!.archiveProject(
            request.params.projectId,
            ws.workspaceId,
            request.body.expectedVersion
          );
          return reply.status(200).send({
            success: true,
            data: updated,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 7. POST /v1/video-projects/:projectId/render (202 Accepted, Idempotent Enqueue Only)
    app.post(
      '/video-projects/:projectId/render',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: RenderVideoProjectInputSchema.optional().default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        const rawKey = request.headers['idempotency-key'];
        if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
          return sendError(
            reply,
            400,
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key header is required and must match /^[a-zA-Z0-9._-]{8,128}$/.'
          );
        }

        const idempotencyKey = rawKey.trim();
        const requestHash = computeCanonicalRequestHash(request.body ?? {});

        try {
          // If project has a saved EDL and compiler is configured, validate current EDL before enqueueing
          if (edlRepo && edlCompiler) {
            const currentEdl = await edlRepo.getCurrentRevision(request.params.projectId, ws.workspaceId);
            if (currentEdl) {
              await edlCompiler.compile({
                edl: currentEdl.edlJson,
                projectId: request.params.projectId,
                workspaceId: ws.workspaceId,
              });
            }
          }

          const result = await jobRepo!.enqueueJob({
            videoProjectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            idempotencyKey,
            requestHash,
            maxAttempts: request.body?.maxAttempts,
          });

          return reply.status(202).send({
            success: true,
            data: {
              ...toPublicVideoEditingJobDto(result.job),
              idempotentReplay: result.idempotentReplay,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 8. GET /v1/video-projects/:projectId/jobs
    app.get(
      '/video-projects/:projectId/jobs',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: ProjectIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        const project = await projectRepo!.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
        if (!project) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_NOT_FOUND',
            `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
          );
        }

        const jobs = await jobRepo!.listByProjectInWorkspace(request.params.projectId, ws.workspaceId);
        return reply.status(200).send({
          success: true,
          data: jobs.map(toPublicVideoEditingJobDto),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 9. GET /v1/video-editing-jobs/:jobId
    app.get(
      '/video-editing-jobs/:jobId',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: JobIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        const job = await jobRepo!.getByIdInWorkspace(request.params.jobId, ws.workspaceId);
        if (!job) {
          return sendError(
            reply,
            404,
            'VIDEO_EDITING_JOB_NOT_FOUND',
            `Video editing job "${request.params.jobId}" not found in workspace "${ws.workspaceId}".`
          );
        }

        return reply.status(200).send({
          success: true,
          data: toPublicVideoEditingJobDto(job),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 10. POST /v1/video-editing-jobs/:jobId/cancel
    app.post(
      '/video-editing-jobs/:jobId/cancel',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: JobIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        try {
          const cancelled = await jobRepo!.cancelJob(
            request.params.jobId,
            ws.workspaceId,
            ws.principalSubject
          );
          return reply.status(200).send({
            success: true,
            data: toPublicVideoEditingJobDto(cancelled),
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 11. POST /v1/video-editing-jobs/:jobId/retry (FAILED -> QUEUED)
    app.post(
      '/video-editing-jobs/:jobId/retry',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: JobIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        try {
          const retried = await jobRepo!.retryFailedJob(
            request.params.jobId,
            ws.workspaceId,
            ws.principalSubject
          );
          return reply.status(200).send({
            success: true,
            data: toPublicVideoEditingJobDto(retried),
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 12. PUT /v1/video-projects/:projectId/edl — Save immutable EDL revision
    app.put(
      '/video-projects/:projectId/edl',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: PutVideoProjectEdlInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!edlRepo) {
          return sendError(reply, 503, 'EDL_REPOSITORY_UNAVAILABLE', 'EDL repository is not configured.');
        }

        // Enforce trusted workspace & path projectId (ignore untrusted body values)
        const normalizedEdl = {
          ...request.body.edl,
          projectId: request.params.projectId,
          workspaceId: ws.workspaceId,
        };

        try {
          if (edlCompiler) {
            await edlCompiler.compile({
              edl: normalizedEdl,
              projectId: request.params.projectId,
              workspaceId: ws.workspaceId,
            });
          }

          const saved = await edlRepo.saveRevision({
            videoProjectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            edl: normalizedEdl,
            expectedRevision: request.body.expectedRevision,
            createdBy: ws.principalSubject,
          });

          return reply.status(200).send({
            success: true,
            data: saved,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 13. GET /v1/video-projects/:projectId/edl — Get current EDL revision
    app.get(
      '/video-projects/:projectId/edl',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: ProjectIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!edlRepo) {
          return sendError(reply, 503, 'EDL_REPOSITORY_UNAVAILABLE', 'EDL repository is not configured.');
        }

        const project = await projectRepo!.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
        if (!project) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_NOT_FOUND',
            `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
          );
        }

        const current = await edlRepo.getCurrentRevision(request.params.projectId, ws.workspaceId);
        if (!current) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_EDL_NOT_FOUND',
            `No EDL found for video project "${request.params.projectId}".`
          );
        }

        return reply.status(200).send({
          success: true,
          data: current,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 14. GET /v1/video-projects/:projectId/renders — List render outputs
    app.get(
      '/video-projects/:projectId/renders',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: ProjectIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!outputRepo) {
          return sendError(reply, 503, 'RENDER_OUTPUT_REPOSITORY_UNAVAILABLE', 'Render output repository is not configured.');
        }

        const project = await projectRepo!.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
        if (!project) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_NOT_FOUND',
            `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
          );
        }

        const outputs = await outputRepo.listByProject(request.params.projectId, ws.workspaceId);
        return reply.status(200).send({
          success: true,
          data: outputs.map(toPublicVideoRenderOutputDto),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 15. GET /v1/video-projects/:projectId/renders/:renderId — Get render output metadata
    app.get(
      '/video-projects/:projectId/renders/:renderId',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: RenderIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!outputRepo) {
          return sendError(reply, 503, 'RENDER_OUTPUT_REPOSITORY_UNAVAILABLE', 'Render output repository is not configured.');
        }

        const output = await outputRepo.getByIdInWorkspace(request.params.renderId, ws.workspaceId);
        if (!output || output.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_RENDER_OUTPUT_NOT_FOUND',
            `Render output "${request.params.renderId}" not found for project "${request.params.projectId}".`
          );
        }

        return reply.status(200).send({
          success: true,
          data: toPublicVideoRenderOutputDto(output),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 16. GET /v1/video-projects/:projectId/renders/:renderId/content — Workspace-authorized MP4 stream
    app.get(
      '/video-projects/:projectId/renders/:renderId/content',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: RenderIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!outputRepo || !options.mediaStore) {
          return sendError(reply, 503, 'RENDER_OUTPUT_STORAGE_UNAVAILABLE', 'Render output storage is not configured.');
        }

        const output = await outputRepo.getByIdInWorkspace(request.params.renderId, ws.workspaceId);
        if (!output || output.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_RENDER_OUTPUT_NOT_FOUND',
            `Render output "${request.params.renderId}" not found for project "${request.params.projectId}".`
          );
        }
        if (output.status !== 'COMMITTED' || !output.storageKey) {
          return sendError(
            reply,
            409,
            'VIDEO_RENDER_OUTPUT_NOT_READY',
            `Render output "${request.params.renderId}" is not in COMMITTED state (current: "${output.status}").`
          );
        }

        const q = request.query as { download?: string | undefined };
        return streamStoredObjectReply({
          request,
          reply,
          store: options.mediaStore,
          objectKey: output.storageKey,
          contentType: 'video/mp4',
          filename: `render-${output.id}.mp4`,
          download: q?.download === '1' || q?.download === 'true',
          missingCode: 'VIDEO_RENDER_OUTPUT_OBJECT_MISSING',
          missingMessage: 'Committed render output object is missing from storage.',
        });
      }
    );

    // 17. DELETE /v1/video-projects/:projectId/renders/:renderId — Idempotent render output purge
    app.delete(
      '/video-projects/:projectId/renders/:renderId',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: RenderIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!outputRepo) {
          return sendError(reply, 503, 'RENDER_OUTPUT_REPOSITORY_UNAVAILABLE', 'Render output repository is not configured.');
        }

        const existing = await outputRepo.getByIdInWorkspace(request.params.renderId, ws.workspaceId);
        if (!existing || existing.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_RENDER_OUTPUT_NOT_FOUND',
            `Render output "${request.params.renderId}" not found for project "${request.params.projectId}".`
          );
        }

        try {
          const reqDel = await outputRepo.requestDeleteOutput(request.params.renderId, ws.workspaceId);
          let finalOut = reqDel.output;

          if (reqDel.purgeRequired && options.mediaStore) {
            const purge = await purgeKeysAndVerifyAbsence(options.mediaStore, {
              stagingKey: reqDel.output.stagingKey,
              storageKey: reqDel.output.storageKey,
            });
            if (purge.physicalAbsenceVerified) {
              finalOut = await outputRepo.finalizePurgeAndReleaseQuota({
                outputId: request.params.renderId,
                workspaceId: ws.workspaceId,
                physicalAbsenceVerified: true,
              });
            }
          }

          return reply.status(200).send({
            success: true,
            data: {
              output: toPublicVideoRenderOutputDto(finalOut),
              alreadyDeleted: reqDel.alreadyDeleted,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 18. POST /v1/video-projects/:projectId/ai-plans/generate — Enqueue durable AI planning job
    app.post(
      '/video-projects/:projectId/ai-plans/generate',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: EnqueueAiPlanningJobInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!aiPlanningJobRepo) {
          return sendError(reply, 503, 'AI_PLANNING_UNAVAILABLE', 'AI planning job repository is not configured.');
        }

        const rawKey = request.headers['idempotency-key'];
        if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
          return sendError(
            reply,
            400,
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key header is required and must match /^[a-zA-Z0-9._-]{8,128}$/.'
          );
        }

        const idempotencyKey = rawKey.trim();
        const requestHash = computeCanonicalRequestHash(request.body);
        const correlationId =
          typeof request.headers['x-correlation-id'] === 'string' && request.headers['x-correlation-id'].trim()
            ? request.headers['x-correlation-id'].trim()
            : `corr_${crypto.randomUUID()}`;

        try {
          const result = await aiPlanningJobRepo.enqueueJob({
            videoProjectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            idempotencyKey,
            requestHash,
            brief: request.body,
            promptVersion: 'scene-planner-v1.0',
            correlationId,
            actorSubject: ws.principalSubject,
            maxAttempts: request.body.maxAttempts,
          });

          return reply.status(202).send({
            success: true,
            data: {
              ...toPublicVideoAiPlanningJobDto(result.job),
              idempotentReplay: result.idempotentReplay,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 19. GET /v1/video-projects/:projectId/ai-plans/jobs — List AI planning jobs for project
    app.get(
      '/video-projects/:projectId/ai-plans/jobs',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: ProjectIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!aiPlanningJobRepo) {
          return sendError(reply, 503, 'AI_PLANNING_UNAVAILABLE', 'AI planning job repository is not configured.');
        }

        const project = await projectRepo!.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
        if (!project) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_NOT_FOUND',
            `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
          );
        }

        const jobs = await aiPlanningJobRepo.listByProjectInWorkspace(request.params.projectId, ws.workspaceId);
        return reply.status(200).send({
          success: true,
          data: jobs.map(toPublicVideoAiPlanningJobDto),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 20. GET /v1/video-ai-planning-jobs/:jobId — Get single AI planning job
    app.get(
      '/video-ai-planning-jobs/:jobId',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: JobIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!aiPlanningJobRepo) {
          return sendError(reply, 503, 'AI_PLANNING_UNAVAILABLE', 'AI planning job repository is not configured.');
        }

        const job = await aiPlanningJobRepo.getByIdInWorkspace(request.params.jobId, ws.workspaceId);
        if (!job) {
          return sendError(
            reply,
            404,
            'VIDEO_AI_PLANNING_JOB_NOT_FOUND',
            `Video AI planning job "${request.params.jobId}" not found in workspace "${ws.workspaceId}".`
          );
        }

        return reply.status(200).send({
          success: true,
          data: toPublicVideoAiPlanningJobDto(job),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 21. POST /v1/video-ai-planning-jobs/:jobId/cancel — Cancel queued/retry-wait planning job
    app.post(
      '/video-ai-planning-jobs/:jobId/cancel',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: JobIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!aiPlanningJobRepo) {
          return sendError(reply, 503, 'AI_PLANNING_UNAVAILABLE', 'AI planning job repository is not configured.');
        }

        try {
          const cancelled = await aiPlanningJobRepo.cancelJob(
            request.params.jobId,
            ws.workspaceId,
            ws.principalSubject
          );
          return reply.status(200).send({
            success: true,
            data: toPublicVideoAiPlanningJobDto(cancelled),
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 22. GET /v1/video-projects/:projectId/ai-plans — List scene plan revisions
    app.get(
      '/video-projects/:projectId/ai-plans',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: ProjectIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!scenePlanRepo) {
          return sendError(reply, 503, 'SCENE_PLAN_REPOSITORY_UNAVAILABLE', 'Scene plan repository is not configured.');
        }

        const project = await projectRepo!.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
        if (!project) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_NOT_FOUND',
            `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
          );
        }

        const plans = await scenePlanRepo.listByProject(request.params.projectId, ws.workspaceId);
        return reply.status(200).send({
          success: true,
          data: plans.map(toPublicVideoScenePlanDto),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 23. GET /v1/video-projects/:projectId/ai-plans/:planId — Get single scene plan revision
    app.get(
      '/video-projects/:projectId/ai-plans/:planId',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: PlanIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!scenePlanRepo) {
          return sendError(reply, 503, 'SCENE_PLAN_REPOSITORY_UNAVAILABLE', 'Scene plan repository is not configured.');
        }

        const plan = await scenePlanRepo.getByIdInWorkspace(request.params.planId, ws.workspaceId);
        if (!plan || plan.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_SCENE_PLAN_NOT_FOUND',
            `Scene plan "${request.params.planId}" not found for project "${request.params.projectId}".`
          );
        }

        return reply.status(200).send({
          success: true,
          data: toPublicVideoScenePlanDto(plan),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 24. GET /v1/video-projects/:projectId/ai-plans/:planId/review — Get human review state & audit trail
    app.get(
      '/video-projects/:projectId/ai-plans/:planId/review',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: PlanIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!scenePlanRepo || !scenePlanReviewRepo) {
          return sendError(reply, 503, 'SCENE_PLAN_REVIEW_UNAVAILABLE', 'Scene plan review repository is not configured.');
        }

        const plan = await scenePlanRepo.getByIdInWorkspace(request.params.planId, ws.workspaceId);
        if (!plan || plan.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_SCENE_PLAN_NOT_FOUND',
            `Scene plan "${request.params.planId}" not found for project "${request.params.projectId}".`
          );
        }

        const review = await scenePlanReviewRepo.getOrInitReview(
          plan.id,
          ws.workspaceId,
          ws.principalSubject
        );
        const auditEvents = await scenePlanReviewRepo.listAuditEvents(plan.id, ws.workspaceId);
        return reply.status(200).send({
          success: true,
          data: {
            plan: toPublicVideoScenePlanDto(plan),
            review,
            auditEvents,
          },
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 25. PUT /v1/video-projects/:projectId/ai-plans/:planId/edit — Human edits scenes & creates immutable revision
    app.put(
      '/video-projects/:projectId/ai-plans/:planId/edit',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: PlanIdParamSchema,
          body: EditScenePlanInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!scenePlanReviewRepo) {
          return sendError(reply, 503, 'SCENE_PLAN_REVIEW_UNAVAILABLE', 'Scene plan review repository is not configured.');
        }

        try {
          const res = await scenePlanReviewRepo.editScenePlanRevision({
            videoProjectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            sourcePlanId: request.params.planId,
            input: request.body,
            actorSubject: ws.principalSubject,
          });
          return reply.status(200).send({
            success: true,
            data: {
              plan: toPublicVideoScenePlanDto(res.plan),
              review: res.review,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 26. POST /v1/video-projects/:projectId/ai-plans/:planId/accept — Accept proposal -> convert & dry-run validate candidate EDL
    app.post(
      '/video-projects/:projectId/ai-plans/:planId/accept',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: PlanIdParamSchema,
          body: ReviewDecisionInputSchema.optional().default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!scenePlanRepo || !scenePlanReviewRepo || !sceneToEdlConverter || !edlRepo) {
          return sendError(reply, 503, 'SCENE_PLAN_CONVERSION_UNAVAILABLE', 'Scene-to-EDL conversion service is not configured.');
        }

        const plan = await scenePlanRepo.getByIdInWorkspace(request.params.planId, ws.workspaceId);
        if (!plan || plan.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_SCENE_PLAN_NOT_FOUND',
            `Scene plan "${request.params.planId}" not found for project "${request.params.projectId}".`
          );
        }

        const currentEdl = await edlRepo.getCurrentRevision(request.params.projectId, ws.workspaceId);
        const nextEdlRev = (currentEdl?.revision ?? 0) + 1;

        try {
          const converted = await sceneToEdlConverter.convertToCandidateEdl({
            scenePlan: plan.scenePlanJson,
            projectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            targetEdlRevision: nextEdlRev,
          });

          const review = await scenePlanReviewRepo.recordCandidateEdlValidation({
            scenePlanId: plan.id,
            workspaceId: ws.workspaceId,
            expectedVersion: request.body?.expectedVersion,
            candidateEdlJson: converted.candidateEdl as unknown as Record<string, unknown>,
            candidateEdlHash: converted.canonicalEdlHash,
            validationErrors: null,
            decisionNotes: request.body?.decisionNotes,
            actorSubject: ws.principalSubject,
          });

          return reply.status(200).send({
            success: true,
            data: {
              review,
              candidateEdl: converted.candidateEdl,
              compilerPlanHash: converted.compiledPlan.compilerPlanHash,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          if (err instanceof ScenePlanToEdlConversionError || err instanceof EdlCompilationError) {
            try {
              await scenePlanReviewRepo.recordCandidateEdlValidation({
                scenePlanId: plan.id,
                workspaceId: ws.workspaceId,
                expectedVersion: request.body?.expectedVersion,
                candidateEdlJson: null,
                candidateEdlHash: null,
                validationErrors: [err.message],
                decisionNotes: request.body?.decisionNotes,
                actorSubject: ws.principalSubject,
              });
            } catch {
              // preserve primary validation error
            }
          }
          return mapDomainError(reply, err);
        }
      }
    );

    // 27. POST /v1/video-projects/:projectId/ai-plans/:planId/reject — Reject proposal
    app.post(
      '/video-projects/:projectId/ai-plans/:planId/reject',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: PlanIdParamSchema,
          body: ReviewDecisionInputSchema.optional().default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!scenePlanRepo || !scenePlanReviewRepo) {
          return sendError(reply, 503, 'SCENE_PLAN_REVIEW_UNAVAILABLE', 'Scene plan review repository is not configured.');
        }

        const plan = await scenePlanRepo.getByIdInWorkspace(request.params.planId, ws.workspaceId);
        if (!plan || plan.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_SCENE_PLAN_NOT_FOUND',
            `Scene plan "${request.params.planId}" not found for project "${request.params.projectId}".`
          );
        }

        try {
          const review = await scenePlanReviewRepo.recordRejectProposal({
            scenePlanId: plan.id,
            workspaceId: ws.workspaceId,
            expectedVersion: request.body?.expectedVersion,
            decisionNotes: request.body?.decisionNotes,
            actorSubject: ws.principalSubject,
          });
          return reply.status(200).send({
            success: true,
            data: review,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 28. POST /v1/video-projects/:projectId/ai-plans/:planId/approve-edl — Explicitly approve validated candidate EDL (NO render/publish)
    app.post(
      '/video-projects/:projectId/ai-plans/:planId/approve-edl',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: PlanIdParamSchema,
          body: ApproveEdlFromPlanInputSchema.optional().default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!scenePlanRepo || !scenePlanReviewRepo) {
          return sendError(reply, 503, 'SCENE_PLAN_REVIEW_UNAVAILABLE', 'Scene plan review repository is not configured.');
        }

        const plan = await scenePlanRepo.getByIdInWorkspace(request.params.planId, ws.workspaceId);
        if (!plan || plan.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_SCENE_PLAN_NOT_FOUND',
            `Scene plan "${request.params.planId}" not found for project "${request.params.projectId}".`
          );
        }

        const rawKey = request.headers['idempotency-key'];
        let idempotencyKey: string | undefined;
        if (rawKey !== undefined) {
          if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
            return sendError(
              reply,
              400,
              'INVALID_IDEMPOTENCY_KEY',
              'Idempotency-Key header must match /^[a-zA-Z0-9._-]{8,128}$/ when provided.'
            );
          }
          idempotencyKey = rawKey.trim();
        }
        const requestHash = idempotencyKey
          ? computeCanonicalRequestHash({
              expectedVersion: request.body?.expectedVersion ?? null,
              expectedEdlRevision: request.body?.expectedEdlRevision ?? null,
              decisionNotes: request.body?.decisionNotes ?? null,
            })
          : undefined;

        try {
          const approved = await scenePlanReviewRepo.approveCandidateEdl({
            scenePlanId: plan.id,
            workspaceId: ws.workspaceId,
            expectedVersion: request.body?.expectedVersion,
            expectedEdlRevision: request.body?.expectedEdlRevision,
            decisionNotes: request.body?.decisionNotes,
            idempotencyKey,
            requestHash,
            actorSubject: ws.principalSubject,
          });
          return reply.status(200).send({
            success: true,
            data: approved,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 29. POST /v1/video-projects/:projectId/quality-evaluations — Run immutable M6.8 quality evaluation
    app.post(
      '/video-projects/:projectId/quality-evaluations',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: EvaluateVideoQualityInputSchema.optional().default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!qualityEvalRepo || !qualityEvaluator) {
          return sendError(reply, 503, 'QUALITY_EVALUATION_UNAVAILABLE', 'Quality evaluation service is not configured.');
        }

        const rawKey = request.headers['idempotency-key'];
        if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
          return sendError(
            reply,
            400,
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key header is required and must match /^[a-zA-Z0-9._-]{8,128}$/.'
          );
        }
        const idempotencyKey = rawKey.trim();
        const requestHash = computeCanonicalRequestHash(request.body ?? {});

        try {
          const report = await qualityEvaluator.evaluateProject({
            projectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            targetKind: request.body?.targetKind,
            scenePlanId: request.body?.scenePlanId,
            edlRevision: request.body?.edlRevision,
            renderOutputId: request.body?.renderOutputId,
            brief: request.body?.brief,
            script: request.body?.script,
            useProviderAssist: request.body?.useProviderAssist,
          });
          const saved = await qualityEvalRepo.saveEvaluation({
            videoProjectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            idempotencyKey,
            requestHash,
            targetKind: report.targetKind,
            targetId: report.targetId,
            report,
            createdBy: ws.principalSubject,
          });
          return reply.status(saved.idempotentReplay ? 200 : 201).send({
            success: true,
            data: {
              ...saved.record,
              idempotentReplay: saved.idempotentReplay,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 30. GET /v1/video-projects/:projectId/quality-evaluations — List evaluation reports
    app.get(
      '/video-projects/:projectId/quality-evaluations',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: ProjectIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!qualityEvalRepo) {
          return sendError(reply, 503, 'QUALITY_EVALUATION_UNAVAILABLE', 'Quality evaluation repository is not configured.');
        }

        const project = await projectRepo!.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
        if (!project) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_NOT_FOUND',
            `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
          );
        }

        const reports = await qualityEvalRepo.listByProjectInWorkspace(request.params.projectId, ws.workspaceId);
        return reply.status(200).send({
          success: true,
          data: reports,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 31. GET /v1/video-projects/:projectId/quality-evaluations/:evaluationId — Fetch evaluation report
    app.get(
      '/video-projects/:projectId/quality-evaluations/:evaluationId',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: EvaluationIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!qualityEvalRepo) {
          return sendError(reply, 503, 'QUALITY_EVALUATION_UNAVAILABLE', 'Quality evaluation repository is not configured.');
        }

        const report = await qualityEvalRepo.getByIdInWorkspace(request.params.evaluationId, ws.workspaceId);
        if (!report || report.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_QUALITY_EVALUATION_NOT_FOUND',
            `Quality evaluation "${request.params.evaluationId}" not found for project "${request.params.projectId}".`
          );
        }
        return reply.status(200).send({
          success: true,
          data: report,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 32. POST /v1/video-projects/:projectId/revision-proposals — Create M6.9 controlled revision proposal
    app.post(
      '/video-projects/:projectId/revision-proposals',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: CreateRevisionProposalInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!revisionEngine) {
          return sendError(reply, 503, 'REVISION_ENGINE_UNAVAILABLE', 'Controlled revision engine is not configured.');
        }

        const rawKey = request.headers['idempotency-key'];
        if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
          return sendError(
            reply,
            400,
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key header is required and must match /^[a-zA-Z0-9._-]{8,128}$/.'
          );
        }
        const idempotencyKey = rawKey.trim();
        const requestHash = computeCanonicalRequestHash(request.body);

        try {
          const result = await revisionEngine.proposeRevision({
            projectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            input: request.body,
            idempotencyKey,
            requestHash,
            actorSubject: ws.principalSubject,
          });
          return reply.status(result.idempotentReplay ? 200 : 201).send({
            success: true,
            data: {
              ...result.proposal,
              idempotentReplay: result.idempotentReplay,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 33. GET /v1/video-projects/:projectId/revision-proposals — List revision proposals
    app.get(
      '/video-projects/:projectId/revision-proposals',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: { params: ProjectIdParamSchema },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!revisionProposalRepo) {
          return sendError(reply, 503, 'REVISION_ENGINE_UNAVAILABLE', 'Revision proposal repository is not configured.');
        }
        const project = await projectRepo!.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
        if (!project) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_NOT_FOUND',
            `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
          );
        }
        const proposals = await revisionProposalRepo.listByProjectInWorkspace(
          request.params.projectId,
          ws.workspaceId
        );
        return reply.status(200).send({
          success: true,
          data: proposals,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 34. GET /v1/video-projects/:projectId/revision-proposals/:proposalId — Fetch proposal & audit trail
    app.get(
      '/video-projects/:projectId/revision-proposals/:proposalId',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: { params: RevisionProposalIdParamSchema },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!revisionProposalRepo) {
          return sendError(reply, 503, 'REVISION_ENGINE_UNAVAILABLE', 'Revision proposal repository is not configured.');
        }
        const proposal = await revisionProposalRepo.getByIdInWorkspace(
          request.params.proposalId,
          ws.workspaceId
        );
        if (!proposal || proposal.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_REVISION_PROPOSAL_NOT_FOUND',
            `Revision proposal "${request.params.proposalId}" not found for project "${request.params.projectId}".`
          );
        }
        const events = await revisionProposalRepo.listEventsInWorkspace(proposal.id, ws.workspaceId);
        return reply.status(200).send({
          success: true,
          data: { proposal, events },
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 35. POST /v1/video-projects/:projectId/revision-proposals/:proposalId/approve — Explicit OPERATOR approval
    app.post(
      '/video-projects/:projectId/revision-proposals/:proposalId/approve',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: RevisionProposalIdParamSchema,
          body: RevisionDecisionInputSchema.optional().default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!revisionProposalRepo) {
          return sendError(reply, 503, 'REVISION_ENGINE_UNAVAILABLE', 'Revision proposal repository is not configured.');
        }
        const proposal = await revisionProposalRepo.getByIdInWorkspace(
          request.params.proposalId,
          ws.workspaceId
        );
        if (!proposal || proposal.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_REVISION_PROPOSAL_NOT_FOUND',
            `Revision proposal "${request.params.proposalId}" not found for project "${request.params.projectId}".`
          );
        }

        const rawKey = request.headers['idempotency-key'];
        let idempotencyKey: string | undefined;
        if (rawKey !== undefined) {
          if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
            return sendError(
              reply,
              400,
              'INVALID_IDEMPOTENCY_KEY',
              'Idempotency-Key header must match /^[a-zA-Z0-9._-]{8,128}$/ when provided.'
            );
          }
          idempotencyKey = rawKey.trim();
        }
        const requestHash = idempotencyKey
          ? computeCanonicalRequestHash(request.body ?? {})
          : undefined;

        try {
          const approved = await revisionProposalRepo.approveProposal({
            proposalId: proposal.id,
            workspaceId: ws.workspaceId,
            expectedVersion: request.body?.expectedVersion,
            expectedEdlRevision: request.body?.expectedEdlRevision,
            decisionNotes: request.body?.decisionNotes,
            idempotencyKey,
            requestHash,
            actorSubject: ws.principalSubject,
          });
          return reply.status(200).send({
            success: true,
            data: approved,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 36. POST /v1/video-projects/:projectId/revision-proposals/:proposalId/reject
    app.post(
      '/video-projects/:projectId/revision-proposals/:proposalId/reject',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: RevisionProposalIdParamSchema,
          body: RevisionDecisionInputSchema.optional().default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!revisionProposalRepo) {
          return sendError(reply, 503, 'REVISION_ENGINE_UNAVAILABLE', 'Revision proposal repository is not configured.');
        }
        const proposal = await revisionProposalRepo.getByIdInWorkspace(
          request.params.proposalId,
          ws.workspaceId
        );
        if (!proposal || proposal.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_REVISION_PROPOSAL_NOT_FOUND',
            `Revision proposal "${request.params.proposalId}" not found for project "${request.params.projectId}".`
          );
        }
        try {
          const updated = await revisionProposalRepo.rejectProposal({
            proposalId: proposal.id,
            workspaceId: ws.workspaceId,
            expectedVersion: request.body?.expectedVersion,
            decisionNotes: request.body?.decisionNotes,
            actorSubject: ws.principalSubject,
          });
          return reply.status(200).send({
            success: true,
            data: updated,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 37. POST /v1/video-projects/:projectId/revision-proposals/:proposalId/cancel
    app.post(
      '/video-projects/:projectId/revision-proposals/:proposalId/cancel',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: RevisionProposalIdParamSchema,
          body: RevisionDecisionInputSchema.optional().default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!revisionProposalRepo) {
          return sendError(reply, 503, 'REVISION_ENGINE_UNAVAILABLE', 'Revision proposal repository is not configured.');
        }
        const proposal = await revisionProposalRepo.getByIdInWorkspace(
          request.params.proposalId,
          ws.workspaceId
        );
        if (!proposal || proposal.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_REVISION_PROPOSAL_NOT_FOUND',
            `Revision proposal "${request.params.proposalId}" not found for project "${request.params.projectId}".`
          );
        }
        try {
          const updated = await revisionProposalRepo.cancelProposal({
            proposalId: proposal.id,
            workspaceId: ws.workspaceId,
            expectedVersion: request.body?.expectedVersion,
            decisionNotes: request.body?.decisionNotes,
            actorSubject: ws.principalSubject,
          });
          return reply.status(200).send({
            success: true,
            data: updated,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 38. POST /v1/video-projects/:projectId/revision-proposals/:proposalId/retry
    app.post(
      '/video-projects/:projectId/revision-proposals/:proposalId/retry',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: { params: RevisionProposalIdParamSchema },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!revisionEngine) {
          return sendError(reply, 503, 'REVISION_ENGINE_UNAVAILABLE', 'Controlled revision engine is not configured.');
        }
        const rawKey = request.headers['idempotency-key'];
        if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
          return sendError(
            reply,
            400,
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key header is required and must match /^[a-zA-Z0-9._-]{8,128}$/.'
          );
        }
        const idempotencyKey = rawKey.trim();
        const requestHash = computeCanonicalRequestHash({ retryOf: request.params.proposalId });
        try {
          const result = await revisionEngine.retryProposal({
            projectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            sourceProposalId: request.params.proposalId,
            idempotencyKey,
            requestHash,
            actorSubject: ws.principalSubject,
          });
          return reply.status(result.idempotentReplay ? 200 : 201).send({
            success: true,
            data: {
              ...result.proposal,
              idempotentReplay: result.idempotentReplay,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 39. POST /v1/video-projects/:projectId/intelligent-workflows — Enqueue M6.12 workflow (202 Accepted)
    app.post(
      '/video-projects/:projectId/intelligent-workflows',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: StartIntelligentWorkflowInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!intelligentWorkflowRepo) {
          return sendError(reply, 503, 'INTELLIGENT_WORKFLOW_UNAVAILABLE', 'Intelligent workflow repository is not configured.');
        }

        const rawKey = request.headers['idempotency-key'];
        if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
          return sendError(
            reply,
            400,
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key header is required and must match /^[a-zA-Z0-9._-]{8,128}$/.'
          );
        }
        const idempotencyKey = rawKey.trim();
        const requestHash = computeCanonicalRequestHash(request.body);
        const correlationId =
          typeof request.headers['x-correlation-id'] === 'string' && request.headers['x-correlation-id'].trim()
            ? request.headers['x-correlation-id'].trim()
            : `corr_${crypto.randomUUID()}`;

        try {
          const result = await intelligentWorkflowRepo.enqueueWorkflow({
            videoProjectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            idempotencyKey,
            requestHash,
            input: request.body,
            correlationId,
            createdBy: ws.principalSubject,
          });
          return reply.status(202).send({
            success: true,
            data: {
              ...result.workflow,
              idempotentReplay: result.idempotentReplay,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 40. GET /v1/video-projects/:projectId/intelligent-workflows
    app.get(
      '/video-projects/:projectId/intelligent-workflows',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: { params: ProjectIdParamSchema },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!intelligentWorkflowRepo) {
          return sendError(reply, 503, 'INTELLIGENT_WORKFLOW_UNAVAILABLE', 'Intelligent workflow repository is not configured.');
        }
        const project = await projectRepo!.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
        if (!project) {
          return sendError(
            reply,
            404,
            'VIDEO_PROJECT_NOT_FOUND',
            `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
          );
        }
        const workflows = await intelligentWorkflowRepo.listByProjectInWorkspace(
          request.params.projectId,
          ws.workspaceId
        );
        return reply.status(200).send({
          success: true,
          data: workflows,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 41. GET /v1/video-projects/:projectId/intelligent-workflows/:workflowId
    app.get(
      '/video-projects/:projectId/intelligent-workflows/:workflowId',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: { params: WorkflowIdParamSchema },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!intelligentWorkflowRepo) {
          return sendError(reply, 503, 'INTELLIGENT_WORKFLOW_UNAVAILABLE', 'Intelligent workflow repository is not configured.');
        }
        const wf = await intelligentWorkflowRepo.getByIdInWorkspace(
          request.params.workflowId,
          ws.workspaceId
        );
        if (!wf || wf.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_INTELLIGENT_WORKFLOW_NOT_FOUND',
            `Workflow "${request.params.workflowId}" not found for project "${request.params.projectId}".`
          );
        }
        const events = await intelligentWorkflowRepo.listEventsInWorkspace(wf.id, ws.workspaceId);
        return reply.status(200).send({
          success: true,
          data: { workflow: wf, events },
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 42. POST /v1/video-projects/:projectId/intelligent-workflows/:workflowId/cancel
    app.post(
      '/video-projects/:projectId/intelligent-workflows/:workflowId/cancel',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: { params: WorkflowIdParamSchema },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!intelligentWorkflowRepo) {
          return sendError(reply, 503, 'INTELLIGENT_WORKFLOW_UNAVAILABLE', 'Intelligent workflow repository is not configured.');
        }
        const wf = await intelligentWorkflowRepo.getByIdInWorkspace(
          request.params.workflowId,
          ws.workspaceId
        );
        if (!wf || wf.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_INTELLIGENT_WORKFLOW_NOT_FOUND',
            `Workflow "${request.params.workflowId}" not found for project "${request.params.projectId}".`
          );
        }
        try {
          const updated = await intelligentWorkflowRepo.cancelWorkflow(
            wf.id,
            ws.workspaceId,
            ws.principalSubject
          );
          return reply.status(200).send({
            success: true,
            data: updated,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 43. POST /v1/video-projects/:projectId/intelligent-workflows/:workflowId/retry
    app.post(
      '/video-projects/:projectId/intelligent-workflows/:workflowId/retry',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: { params: WorkflowIdParamSchema },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!intelligentWorkflowRepo) {
          return sendError(reply, 503, 'INTELLIGENT_WORKFLOW_UNAVAILABLE', 'Intelligent workflow repository is not configured.');
        }
        const wf = await intelligentWorkflowRepo.getByIdInWorkspace(
          request.params.workflowId,
          ws.workspaceId
        );
        if (!wf || wf.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_INTELLIGENT_WORKFLOW_NOT_FOUND',
            `Workflow "${request.params.workflowId}" not found for project "${request.params.projectId}".`
          );
        }
        try {
          const updated = await intelligentWorkflowRepo.retryFailedWorkflow(
            wf.id,
            ws.workspaceId,
            ws.principalSubject
          );
          return reply.status(200).send({
            success: true,
            data: updated,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 44. POST /v1/video-projects/:projectId/intelligent-workflows/:workflowId/human-decision
    app.post(
      '/video-projects/:projectId/intelligent-workflows/:workflowId/human-decision',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: WorkflowIdParamSchema,
          body: WorkflowHumanDecisionBodySchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!intelligentWorkflowRepo) {
          return sendError(reply, 503, 'INTELLIGENT_WORKFLOW_UNAVAILABLE', 'Intelligent workflow repository is not configured.');
        }
        const wf = await intelligentWorkflowRepo.getByIdInWorkspace(
          request.params.workflowId,
          ws.workspaceId
        );
        if (!wf || wf.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_INTELLIGENT_WORKFLOW_NOT_FOUND',
            `Workflow "${request.params.workflowId}" not found for project "${request.params.projectId}".`
          );
        }
        if (request.body.decision === 'HUMAN_APPROVED') {
          const currentEdl = edlRepo
            ? await edlRepo.getCurrentRevision(request.params.projectId, ws.workspaceId)
            : null;
          if (!currentEdl) {
            return sendError(
              reply,
              409,
              'APPROVED_EDL_REQUIRED',
              'Cannot mark workflow HUMAN_APPROVED without an explicitly approved EDL revision.'
            );
          }
          if (
            request.body.approvedEdlRevision !== undefined &&
            request.body.approvedEdlRevision !== currentEdl.revision
          ) {
            return sendError(
              reply,
              409,
              'VIDEO_EDL_REVISION_CONFLICT',
              `Approved EDL revision mismatch: expected ${request.body.approvedEdlRevision}, current is ${currentEdl.revision}.`
            );
          }
        }
        try {
          const updated = await intelligentWorkflowRepo.markHumanDecision({
            workflowId: wf.id,
            workspaceId: ws.workspaceId,
            decision: request.body.decision,
            approvedEdlRevision: request.body.approvedEdlRevision,
            actorSubject: ws.principalSubject,
          });
          return reply.status(200).send({
            success: true,
            data: updated,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 45. POST /v1/video-projects/:projectId/intelligent-workflows/:workflowId/authorize-render
    app.post(
      '/video-projects/:projectId/intelligent-workflows/:workflowId/authorize-render',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: WorkflowIdParamSchema,
          body: RenderVideoProjectInputSchema.optional().default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!intelligentWorkflowRepo || !jobRepo) {
          return sendError(reply, 503, 'INTELLIGENT_WORKFLOW_UNAVAILABLE', 'Intelligent workflow or job service is not configured.');
        }
        const rawKey = request.headers['idempotency-key'];
        if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
          return sendError(
            reply,
            400,
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key header is required and must match /^[a-zA-Z0-9._-]{8,128}$/.'
          );
        }
        const wf = await intelligentWorkflowRepo.getByIdInWorkspace(
          request.params.workflowId,
          ws.workspaceId
        );
        if (!wf || wf.videoProjectId !== request.params.projectId) {
          return sendError(
            reply,
            404,
            'VIDEO_INTELLIGENT_WORKFLOW_NOT_FOUND',
            `Workflow "${request.params.workflowId}" not found for project "${request.params.projectId}".`
          );
        }
        if (wf.status !== 'HUMAN_APPROVED') {
          return sendError(
            reply,
            409,
            'VIDEO_INTELLIGENT_WORKFLOW_CONFLICT',
            `Render authorization requires HUMAN_APPROVED workflow (current="${wf.status}").`
          );
        }

        const idempotencyKey = rawKey.trim();
        const requestHash = computeCanonicalRequestHash(request.body ?? {});

        try {
          if (edlRepo && edlCompiler) {
            const currentEdl = await edlRepo.getCurrentRevision(request.params.projectId, ws.workspaceId);
            if (!currentEdl) {
              return sendError(reply, 422, 'VIDEO_EDL_REQUIRED', 'An approved EDL is required before render authorization.');
            }
            await edlCompiler.compile({
              edl: currentEdl.edlJson,
              projectId: request.params.projectId,
              workspaceId: ws.workspaceId,
            });
          }

          const renderRes = await jobRepo.enqueueJob({
            videoProjectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            idempotencyKey,
            requestHash,
            maxAttempts: request.body?.maxAttempts,
          });
          const updatedWf = await intelligentWorkflowRepo.recordExplicitRenderAuthorization({
            workflowId: wf.id,
            workspaceId: ws.workspaceId,
            renderJobId: renderRes.job.id,
            actorSubject: ws.principalSubject,
          });
          return reply.status(202).send({
            success: true,
            data: {
              workflow: updatedWf,
              renderJob: toPublicVideoEditingJobDto(renderRes.job),
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 46. POST /v1/video-projects/:projectId/renders/:renderId/evaluate — M7.5 Post-render evaluation & controlled re-edit proposal
    app.post(
      '/video-projects/:projectId/renders/:renderId/evaluate',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: RenderIdParamSchema,
          body: z
            .object({
              baseScenePlanId: z.string().min(1).max(190).optional(),
              proposeControlledRevision: z.boolean().optional().default(false),
              cycleKey: z.string().trim().min(1).max(120).optional(),
              maxAttemptsPerCycle: z.number().int().min(1).max(10).optional().default(3),
              useFrameSampling: z.boolean().optional().default(false),
            })
            .strict()
            .optional()
            .default({}),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!postRenderEvaluator) {
          return sendError(reply, 503, 'POST_RENDER_EVALUATION_UNAVAILABLE', 'Post-render quality evaluator is not configured.');
        }

        const rawKey = request.headers['idempotency-key'];
        if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
          return sendError(
            reply,
            400,
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key header is required and must match /^[a-zA-Z0-9._-]{8,128}$/.'
          );
        }
        const idempotencyKey = rawKey.trim();
        const requestHash = computeCanonicalRequestHash(request.body ?? {});

        try {
          const result = await postRenderEvaluator.evaluateRenderedOutput({
            projectId: request.params.projectId,
            workspaceId: ws.workspaceId,
            renderOutputId: request.params.renderId,
            baseScenePlanId: request.body?.baseScenePlanId,
            proposeControlledRevision: request.body?.proposeControlledRevision,
            cycleKey: request.body?.cycleKey,
            maxAttemptsPerCycle: request.body?.maxAttemptsPerCycle,
            useFrameSampling: request.body?.useFrameSampling,
            idempotencyKey,
            requestHash,
            actorSubject: ws.principalSubject,
          });
          return reply.status(result.idempotentReplay ? 200 : 201).send({
            success: true,
            data: {
              evaluation: result.evaluation,
              idempotentReplay: result.idempotentReplay,
              sampledFrameHashes: result.sampledFrameHashes,
              revisionProposal: result.revisionProposal ?? null,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 47. GET /v1/video-projects/ai-providers/status — Truthful runtime AI provider capabilities & status (zero secrets)
    app.get(
      '/video-projects/ai-providers/status',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        return reply.status(200).send({
          success: true,
          data: aiProviderRegistry.listStatuses(ws.workspaceId),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 48. POST /v1/video-projects/ai-providers/configure — Validate & set in-memory workspace AI provider configuration (ADMIN)
    app.post(
      '/video-projects/ai-providers/configure',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('ADMIN'),
        schema: {
          body: z
            .object({
              providerKind: z.enum(['SCENE_PLANNER', 'VISION', 'STT']),
              enabled: z.boolean(),
              baseUrl: z.string().trim().max(500).optional(),
              apiKey: z.string().trim().max(500).optional(),
              model: z.string().trim().max(200).optional(),
              enforceHttps: z.boolean().optional(),
            })
            .strict(),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        try {
          const updated = aiProviderRegistry.configureProvider(ws.workspaceId, request.body);
          return reply.status(200).send({
            success: true,
            data: updated,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );

    // 49. POST /v1/video-projects/ai-providers/test — Live connectivity test (/models probe) without fabricating CONNECTED state
    app.post(
      '/video-projects/ai-providers/test',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          body: z
            .object({
              providerKind: z.enum(['SCENE_PLANNER', 'VISION', 'STT']),
              baseUrl: z.string().trim().max(500).optional(),
              apiKey: z.string().trim().max(500).optional(),
              model: z.string().trim().max(200).optional(),
              enforceHttps: z.boolean().optional(),
              timeoutMs: z.number().int().min(500).max(15_000).optional(),
            })
            .strict(),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        try {
          const tested = await aiProviderRegistry.testConnection(ws.workspaceId, request.body);
          return reply.status(200).send({
            success: true,
            data: tested,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapDomainError(reply, err);
        }
      }
    );
  };
};
