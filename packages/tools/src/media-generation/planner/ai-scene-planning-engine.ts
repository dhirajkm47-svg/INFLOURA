import {
  ScenePlanV1Schema,
  type AiPlanningTokenUsage,
  type VideoAiPlanningJob,
  type VideoScenePlanRecord,
} from '@infloura/schemas';
import type {
  IMediaAssetRepository,
  IVideoProjectRepository,
  IVideoScenePlanRepository,
} from '@infloura/database';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import { analyzeContentForPlanning } from '../intelligence/content-intelligence.js';
import { AssetIntelligenceService } from '../intelligence/asset-intelligence.js';
import type { IAiScenePlannerProvider, ScenePlanningRequest } from './scene-planner.interface.js';
import { ScenePlannerProviderError } from './scene-planner-provider.js';

export interface AiScenePlanningTelemetry {
  planningJobId: string;
  correlationId: string;
  durationMs: number;
  providerName: string;
  modelId?: string | undefined;
  tokenUsage?: AiPlanningTokenUsage | undefined;
  estimatedCostUsd: number;
  isCostEstimate: true;
  repairAttempts: number;
  eligibleAssetCount: number;
}

export interface AiScenePlanningExecutionResult {
  planRecord: VideoScenePlanRecord;
  telemetry: AiScenePlanningTelemetry;
}

export class AiScenePlanningValidationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryable = false
  ) {
    super(message);
    this.name = 'AiScenePlanningValidationError';
  }
}

export interface AiScenePlanningEngineOptions {
  projectRepo: IVideoProjectRepository;
  assetRepo: IMediaAssetRepository;
  scenePlanRepo: IVideoScenePlanRepository;
  provider: IAiScenePlannerProvider;
  store?: IStreamingMediaObjectStore | undefined;
  maxRepairAttempts?: number | undefined;
  actorSubject?: string | undefined;
}

/**
 * Combines M6.3 Content Intelligence, M6.4 Asset Intelligence, M6.2 Provider Integration,
 * strict schema/ownership/asset validation, and M6.1 immutable ScenePlan persistence.
 */
export class AiScenePlanningEngine {
  private readonly projectRepo: IVideoProjectRepository;
  private readonly scenePlanRepo: IVideoScenePlanRepository;
  private readonly provider: IAiScenePlannerProvider;
  private readonly assetIntel: AssetIntelligenceService;
  private readonly maxRepairAttempts: number;
  private readonly actorSubject: string;

  constructor(options: AiScenePlanningEngineOptions) {
    this.projectRepo = options.projectRepo;
    this.scenePlanRepo = options.scenePlanRepo;
    this.provider = options.provider;
    this.assetIntel = new AssetIntelligenceService({
      assetRepo: options.assetRepo,
      store: options.store,
    });
    this.maxRepairAttempts = Math.min(2, Math.max(0, options.maxRepairAttempts ?? 1));
    this.actorSubject = options.actorSubject ?? 'ai_scene_planning_engine';
  }

  public async executePlanningJob(
    job: VideoAiPlanningJob,
    options?: {
      signal?: AbortSignal | undefined;
      isLeaseFenced?: (() => boolean) | undefined;
    }
  ): Promise<AiScenePlanningExecutionResult> {
    const startMs = Date.now();
    if (options?.signal?.aborted || options?.isLeaseFenced?.()) {
      throw new AiScenePlanningValidationError('Planning aborted before start.', 'CANCELLED', false);
    }

    // 1. Verify project & workspace ownership
    const project = await this.projectRepo.getByIdInWorkspace(job.videoProjectId, job.workspaceId);
    if (!project) {
      throw new AiScenePlanningValidationError(
        `Project "${job.videoProjectId}" not found in workspace "${job.workspaceId}".`,
        'PROJECT_NOT_FOUND',
        false
      );
    }
    if (project.status === 'ARCHIVED') {
      throw new AiScenePlanningValidationError(
        `Cannot execute AI planning for archived project "${project.id}".`,
        'PROJECT_ARCHIVED',
        false
      );
    }

    // 2. Run M6.3 Content Intelligence
    const contentAnalysis = await analyzeContentForPlanning(job.briefJson, {
      promptVersion: job.promptVersion,
      signal: options?.signal,
    });

    // 3. Run M6.4 Asset Intelligence
    const assetMatchResult = await this.assetIntel.matchAssetsForProject({
      projectId: project.id,
      workspaceId: job.workspaceId,
      profile: job.briefJson.profile,
      segments: contentAnalysis.segments,
    });

    const eligibleAssetIds = new Set(assetMatchResult.eligibleAssets.map((a) => a.id));

    // Determine next revision safely (repository re-checks atomically in tx.immediate())
    const existingPlans = await this.scenePlanRepo.listByProject(project.id, job.workspaceId);
    const currentRevision = existingPlans.length > 0 ? Math.max(...existingPlans.map((p) => p.planRevision)) : 0;
    const nextPlanRevision = currentRevision + 1;

    const baseRequest: ScenePlanningRequest = {
      projectId: project.id,
      workspaceId: job.workspaceId,
      planningJobId: job.id,
      nextPlanRevision,
      promptVersion: job.promptVersion,
      correlationId: job.correlationId,
      brief: job.briefJson,
      verifiedAssetCatalog: assetMatchResult.verifiedCatalog,
      userPromptOverride: JSON.stringify({
        projectId: project.id,
        workspaceId: job.workspaceId,
        planRevision: nextPlanRevision,
        sourcePlanningJobId: job.id,
        promptVersion: job.promptVersion,
        profile: job.briefJson.profile,
        targetDurationMs: job.briefJson.targetDurationMs,
        brief: contentAnalysis.normalizedBrief,
        script: contentAnalysis.normalizedScript,
        detectedLanguage: contentAnalysis.detectedLanguage,
        recommendedSegments: contentAnalysis.segments,
        verifiedAssetCatalog: assetMatchResult.verifiedCatalog,
        recommendedBackgroundAudioAssetId: assetMatchResult.recommendedBackgroundAudioAssetId,
      }),
    };

    // 4. Bounded provider invocation + repair loop on validation failure
    let repairAttempts = 0;
    let lastValidationError = '';

    for (let attempt = 0; attempt <= this.maxRepairAttempts; attempt++) {
      if (options?.signal?.aborted || options?.isLeaseFenced?.()) {
        throw new AiScenePlanningValidationError('Planning aborted or fenced.', 'CANCELLED', false);
      }

      const reqPayload: ScenePlanningRequest =
        attempt === 0
          ? baseRequest
          : {
              ...baseRequest,
              userPromptOverride: JSON.stringify({
                repairInstruction: `Previous proposal failed strict validation: ${lastValidationError}. Fix ALL issues and use ONLY verifiedAssetCatalog IDs.`,
                originalRequest: JSON.parse(baseRequest.userPromptOverride!),
              }),
            };

      try {
        const providerResp = await this.provider.generateScenePlan(reqPayload, {
          signal: options?.signal,
        });

        // Strict ownership & structural re-validation
        const parsed = ScenePlanV1Schema.safeParse(providerResp.scenePlan);
        if (!parsed.success) {
          throw new AiScenePlanningValidationError(
            `ScenePlan schema invalid: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
            'SCENE_PLAN_SCHEMA_INVALID',
            false
          );
        }

        const plan = parsed.data;
        if (plan.projectId !== project.id || plan.workspaceId !== job.workspaceId) {
          throw new AiScenePlanningValidationError(
            'ScenePlan projectId/workspaceId mismatch.',
            'OWNERSHIP_MISMATCH',
            false
          );
        }

        // Verify ALL suggested asset IDs belong to the verified project catalog
        for (const sc of plan.scenes) {
          if (sc.suggestedAssetId && !eligibleAssetIds.has(sc.suggestedAssetId)) {
            throw new AiScenePlanningValidationError(
              `Scene "${sc.sceneId}" referenced unverified or unlinked assetId "${sc.suggestedAssetId}".`,
              'HALLUCINATED_ASSET_ID',
              false
            );
          }
        }
        if (plan.audioPlan?.voiceoverAssetId && !eligibleAssetIds.has(plan.audioPlan.voiceoverAssetId)) {
          throw new AiScenePlanningValidationError(
            `Audio plan referenced unverified voiceoverAssetId "${plan.audioPlan.voiceoverAssetId}".`,
            'HALLUCINATED_ASSET_ID',
            false
          );
        }
        if (
          plan.audioPlan?.backgroundMusicAssetId &&
          !eligibleAssetIds.has(plan.audioPlan.backgroundMusicAssetId)
        ) {
          throw new AiScenePlanningValidationError(
            `Audio plan referenced unverified backgroundMusicAssetId "${plan.audioPlan.backgroundMusicAssetId}".`,
            'HALLUCINATED_ASSET_ID',
            false
          );
        }

        if (options?.signal?.aborted || options?.isLeaseFenced?.()) {
          throw new AiScenePlanningValidationError('Planning fenced prior to persistence.', 'LEASE_FENCED', false);
        }

        // Persist immutable PROPOSED scene plan (never alters video_project_edls!)
        const planRecord = await this.scenePlanRepo.saveProposedPlan({
          videoProjectId: project.id,
          workspaceId: job.workspaceId,
          planningJobId: job.id,
          scenePlan: {
            ...plan,
            planRevision: nextPlanRevision,
          },
          expectedRevision: currentRevision,
          modelId: providerResp.modelId ?? null,
          createdBy: this.actorSubject,
        });

        const totalTokens = providerResp.tokenUsage?.totalTokens ?? 0;
        const estimatedCostUsd = Number(((totalTokens / 1000) * 0).toFixed(6)); // Free-first baseline estimate

        return {
          planRecord,
          telemetry: {
            planningJobId: job.id,
            correlationId: job.correlationId,
            durationMs: Math.max(0, Date.now() - startMs),
            providerName: providerResp.providerName,
            modelId: providerResp.modelId,
            tokenUsage: providerResp.tokenUsage,
            estimatedCostUsd,
            isCostEstimate: true,
            repairAttempts,
            eligibleAssetCount: eligibleAssetIds.size,
          },
        };
      } catch (err: unknown) {
        const isRepairableValidation =
          err instanceof AiScenePlanningValidationError &&
          (err.code === 'SCENE_PLAN_SCHEMA_INVALID' || err.code === 'HALLUCINATED_ASSET_ID');
        const isMalformedProvider =
          err instanceof ScenePlannerProviderError &&
          (err.code === 'MALFORMED_JSON' || err.code === 'SCHEMA_INVALID');

        if ((isRepairableValidation || isMalformedProvider) && attempt < this.maxRepairAttempts) {
          repairAttempts++;
          lastValidationError = err instanceof Error ? err.message : String(err);
          continue;
        }
        throw err;
      }
    }

    throw new AiScenePlanningValidationError(
      'AI scene planning failed after maximum repair attempts.',
      'REPAIR_EXHAUSTED',
      false
    );
  }
}
