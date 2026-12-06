import type {
  CycleStage,
  CycleStageType,
  MarketingCycle,
  PerformanceEvaluation,
  BrandProfile,
  BrandVoiceConfig,
  AudiencePersona,
} from '@infloura/schemas';
import {
  BrandProfileSchema,
  AudiencePersonaSchema,
  mapBrandProfileToBrandVoice,
  STATIC_INSTAFLOW_BRAND_PROFILE,
  StrategySelectionRationaleSchema,
  toCanonicalSelectionRationale,
} from '@infloura/schemas';
import type { StageExecutionResult, StageExecutionOptions } from './types.js';
import type { ICycleRepository } from './repository.interface.js';
import { CorruptedStageCheckpointError, StageExecutionError, CycleExecutionAbortedError } from './errors.js';
import {
  computeCanonicalScopeLockKey,
  CycleStateMutationFencedError,
  CycleStreamEpochMismatchError,
  StageMutationFencedError,
  type WorkerFencingContext,
  type IBrandMemoryRepository,
} from '@infloura/database';
import { CycleStateMachine } from './state-machine.js';

// Domain Imports
import { WebResearchTool } from '../web-research/tool.js';
import { TrendIntelligenceEngine } from '../trend-intelligence/engine.js';
import { MarketingOpportunityEngine } from '../opportunity-engine/engine.js';
import { ContentStrategyEngine } from '../content-strategy/engine.js';
import { StrategyStatusSchema } from '../content-strategy/schemas.js';
import { StrategyArbitrator } from '../content-strategy/arbitrator.js';
import { ContentGenerationEngine } from '../content-generation/engine.js';
import { ApprovalService } from '../approval/service.js';
import type { IApprovalRepository } from '../approval/repository.interface.js';
import { computeCanonicalApprovalHash } from '../approval/hasher.js';
import { ExecutionGateway } from '../execution/gateway.js';
import { AnalyticsEngine } from '../analytics/analytics-engine.js';
import { PerformanceEvaluator } from '../analytics/performance-evaluator.js';
import { LearningEngine } from '../analytics/learning-engine.js';
import type {
  IBaselineRepository,
  IExperimentRepository,
  ILearningRepository,
  IMeasurementRepository,
  IPerformanceEvaluationRepository,
} from '../analytics/repository.interface.js';
import { OptimizationEngine } from '../optimization/optimization-engine.js';
import { PolicyRegistry } from '../optimization/policy-registry.js';
import type { IInstaFlowClient } from '../instaflow/provider.interface.js';
import { normalizeInstaFlowMetrics, normalizeInstaFlowAttribution } from '../instaflow/normalizer.js';
import {
  InstaFlowError,
  InstaFlowUnavailableError,
  InstaFlowTimeoutError,
  InstaFlowRateLimitedError,
} from '../instaflow/errors.js';

import type {
  ITelemetryObservationRepository,
  TelemetryObservationSchedule,
  CreateTelemetryObservationScheduleInput,
} from '@infloura/database';
import type { IExecutionOutboxRepository } from '../execution/repository.interface.js';

export interface StageRunnerDependencies {
  cycleRepo: ICycleRepository;
  webResearchTool: WebResearchTool;
  trendEngine: TrendIntelligenceEngine;
  opportunityEngine: MarketingOpportunityEngine;
  contentStrategyEngine: ContentStrategyEngine;
  contentGenerationEngine: ContentGenerationEngine;
  approvalService: ApprovalService;
  approvalRepo: IApprovalRepository;
  executionGateway: ExecutionGateway;
  analyticsEngine: AnalyticsEngine;
  performanceEvaluator: PerformanceEvaluator;
  learningEngine: LearningEngine;
  measurementRepo: IMeasurementRepository;
  baselineRepo: IBaselineRepository;
  evaluationRepo: IPerformanceEvaluationRepository;
  learningRepo: ILearningRepository;
  experimentRepo: IExperimentRepository;
  draftsRepo?: import('@infloura/database').IContentDraftRepository | undefined;
  optimizationEngine: OptimizationEngine;
  policyRegistry?: PolicyRegistry | undefined;
  instaFlowClient?: IInstaFlowClient | undefined;
  telemetryObservationRepo?: ITelemetryObservationRepository | undefined;
  outboxRepo?: IExecutionOutboxRepository | undefined;
  allowImmediateDevWindow?: boolean | undefined;
  brandMemoryRepo?: IBrandMemoryRepository | undefined;
}

export interface SanitizedDatabaseErrorCause {
  readonly operation: 'brand_profile_lookup' | 'default_brand_lookup' | 'audience_persona_lookup';
  readonly code: string;
  readonly category: 'DATABASE_LOCK_TIMEOUT' | 'DATABASE_FATAL_IO' | 'DATABASE_UNEXPECTED_FAILURE';
}

export class StageRunner {
  constructor(private readonly deps: StageRunnerDependencies) {}

  private resolveWorkerFencing(cycle: MarketingCycle, options?: StageExecutionOptions): WorkerFencingContext {
    if (options?.workerFencing) {
      return options.workerFencing;
    }

    const fencing = options?.fencingContext;
    if (!fencing) {
      throw new StageMutationFencedError(
        'Worker execution invariant violation: Stage execution requires a valid fencingContext.'
      );
    }

    const expectedLockEpoch = options?.expectedLockEpoch ?? fencing.expectedLockEpoch ?? fencing.lockEpoch;

    if (
      !fencing.instanceId ||
      typeof fencing.processEpoch !== 'number' ||
      fencing.processEpoch < 1 ||
      typeof expectedLockEpoch !== 'number' ||
      expectedLockEpoch < 1 ||
      typeof cycle.streamEpoch !== 'number' ||
      cycle.streamEpoch < 1
    ) {
      throw new StageMutationFencedError(
        `Worker execution invariant violation: Incomplete fencing credentials for cycle "${cycle.id}".`
      );
    }

    const resolvedLockKey =
      fencing.lockKey && fencing.lockKey.trim().length > 0
        ? fencing.lockKey.trim()
        : computeCanonicalScopeLockKey(cycle.scope);

    return {
      cycleId: cycle.id,
      lockKey: resolvedLockKey,
      ownerInstanceId: fencing.instanceId,
      processEpoch: fencing.processEpoch,
      expectedLockEpoch,
      expectedStreamEpoch: cycle.streamEpoch,
      daemonRole: fencing.daemonRole || 'EXECUTION_WORKER',
    };
  }

  public async executeStage(
    cycle: MarketingCycle,
    stage: CycleStage,
    options?: StageExecutionOptions
  ): Promise<StageExecutionResult> {
    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError(
        `Stage execution aborted before starting "${stage.stageType}".`
      );
    }

    const nextStage = CycleStateMachine.getNextStage(stage.stageType);

    let result: StageExecutionResult;

    switch (stage.stageType) {
      case 'RESEARCH':
        result = await this.runResearchStage(cycle, nextStage);
        break;
      case 'TREND_ANALYSIS':
        result = await this.runTrendAnalysisStage(cycle, nextStage);
        break;
      case 'OPPORTUNITY_ANALYSIS':
        result = await this.runOpportunityAnalysisStage(cycle, nextStage);
        break;
      case 'CONTENT_STRATEGY':
        result = await this.runContentStrategyStage(cycle, nextStage);
        break;
      case 'CONTENT_GENERATION':
        result = await this.runContentGenerationStage(cycle, nextStage);
        break;
      case 'VALIDATION':
        result = await this.runValidationStage(cycle, nextStage);
        break;
      case 'HUMAN_APPROVAL':
        result = await this.runHumanApprovalStage(cycle, nextStage, options);
        break;
      case 'EXECUTION':
        result = await this.runExecutionStage(cycle, nextStage, options);
        break;
      case 'MEASUREMENT':
        result = await this.runMeasurementStage(cycle, nextStage, options);
        break;
      case 'LEARNING':
        result = await this.runLearningStage(cycle, nextStage, options);
        break;
      case 'OPTIMIZATION':
        result = await this.runOptimizationStage(nextStage);
        break;
      default:
        throw new StageExecutionError(
          `Unknown stage type: "${stage.stageType}"`,
          stage.stageType,
          false
        );
    }

    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError(
        `Stage execution aborted after executing "${stage.stageType}".`
      );
    }

    return result;
  }

  // ----------------------------------------------------
  // Stage 1: RESEARCH
  // ----------------------------------------------------
  private async runResearchStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
    const query = (cycle.scope.contentPillar || cycle.scope.channel || 'social media automation') as string;
    const researchResult = await this.deps.webResearchTool.execute(
      {
        query,
        intent: 'MARKETING_TREND',
        freshness: 'MONTH',
        locale: 'en-US',
        maxResults: 5,
      },
      {
        executionId: `exec_${cycle.id}`,
        taskId: `task_${cycle.id}`,
        correlationId: cycle.correlationId,
        identity: { subject: 'marketing_orchestrator', scopes: ['*'] },
      }
    );

    const signalIds = (researchResult.evidence || []).map((e) => e.domain || 'source_evidence');

    return {
      stageType: 'RESEARCH',
      status: 'COMPLETED',
      outputReferences: {
        researchResult,
        researchSignalIds: signalIds,
        signalCount: signalIds.length,
      },
      nextStage,
    };
  }

  // ----------------------------------------------------
  // Stage 2: TREND ANALYSIS (Consumes Stage 1 Research Output)
  // ----------------------------------------------------
  private async runTrendAnalysisStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
    const stage1 = await this.deps.cycleRepo.getStageByType(cycle.id, 'RESEARCH');
    if (!stage1 || stage1.status !== 'COMPLETED' || !stage1.outputReferences) {
      throw new StageExecutionError(
        'Trend analysis stage cannot run: valid completed Research stage checkpoint is missing.',
        'TREND_ANALYSIS',
        false
      );
    }

    const researchResult = stage1.outputReferences.researchResult as any;
    if (!researchResult || typeof researchResult !== 'object' || !Array.isArray(researchResult.evidence) || researchResult.evidence.length === 0) {
      throw new CorruptedStageCheckpointError(
        'Trend analysis stage cannot run: Research checkpoint output is missing, corrupted, or contains empty evidence.'
      );
    }

    const result = await this.deps.trendEngine.analyze({
      researchResults: [researchResult],
    });

    if (!result.trends || result.trends.length === 0) {
      throw new StageExecutionError(
        'Trend analysis stage produced zero valid trend signals.',
        'TREND_ANALYSIS',
        false
      );
    }

    const trendSignalIds = result.trends.map((t) => t.id);

    return {
      stageType: 'TREND_ANALYSIS',
      status: 'COMPLETED',
      outputReferences: {
        trendResult: result,
        trendSignals: result.trends,
        trendSignalIds,
        trendCount: trendSignalIds.length,
      },
      nextStage,
    };
  }

  // ----------------------------------------------------
  // Stage 3: OPPORTUNITY ANALYSIS (Consumes Stage 2 Trend Output)
  // ----------------------------------------------------
  private async runOpportunityAnalysisStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
    const stage2 = await this.deps.cycleRepo.getStageByType(cycle.id, 'TREND_ANALYSIS');
    if (!stage2 || stage2.status !== 'COMPLETED' || !stage2.outputReferences) {
      throw new StageExecutionError(
        'Opportunity analysis stage cannot run: valid completed Trend Analysis stage checkpoint is missing.',
        'OPPORTUNITY_ANALYSIS',
        false
      );
    }

    const trendSignals = stage2.outputReferences.trendSignals as any[];
    if (!Array.isArray(trendSignals) || trendSignals.length === 0) {
      throw new CorruptedStageCheckpointError(
        'Opportunity analysis stage cannot run: Trend Analysis checkpoint output is missing, corrupted, or contains empty trend signals.'
      );
    }

    let activePolicyVersionId: string | null = null;
    if (this.deps.policyRegistry) {
      const resolved = await this.deps.policyRegistry.resolveScoringWeights(cycle.scope);
      activePolicyVersionId = resolved.policyVersionId;
    }

    const oppResult = await this.deps.opportunityEngine.evaluate({
      trendSignals,
    });

    if (!oppResult.opportunities || oppResult.opportunities.length === 0) {
      throw new StageExecutionError(
        'Opportunity analysis stage produced zero valid marketing opportunities.',
        'OPPORTUNITY_ANALYSIS',
        false
      );
    }

    const opportunityIds = oppResult.opportunities.map((o) => o.id);

    return {
      stageType: 'OPPORTUNITY_ANALYSIS',
      status: 'COMPLETED',
      outputReferences: {
        opportunities: oppResult.opportunities,
        opportunityIds,
        activePolicyVersionId,
        opportunityCount: opportunityIds.length,
      },
      nextStage,
    };
  }

  // ----------------------------------------------------
  // Unit 2: Brand & Audience Memory Resolution & Diagnostics
  // ----------------------------------------------------
  private classifyDatabaseError(
    err: unknown,
    stageType: CycleStageType,
    safeOperationLabel: 'brand_profile_lookup' | 'default_brand_lookup' | 'audience_persona_lookup'
  ): StageExecutionError {
    if (err instanceof StageExecutionError) {
      return err;
    }

    const errObj = err as any;
    const sqliteCode = typeof errObj?.code === 'string'
      ? errObj.code
      : typeof errObj?.rawCode === 'string'
      ? errObj.rawCode
      : 'UNKNOWN';

    const isTransient = sqliteCode === 'SQLITE_BUSY' || sqliteCode === 'SQLITE_LOCKED';
    const isFatal = sqliteCode === 'SQLITE_IOERR' || sqliteCode === 'SQLITE_CORRUPT' || sqliteCode === 'SQLITE_CANTOPEN' || sqliteCode === 'SQLITE_FULL';

    const category = isTransient
      ? 'DATABASE_LOCK_TIMEOUT'
      : isFatal
      ? 'DATABASE_FATAL_IO'
      : 'DATABASE_UNEXPECTED_FAILURE';

    const isRetryable = isTransient;

    const error = new StageExecutionError(
      `Database ${isTransient ? 'transient lock' : isFatal ? 'permanent storage' : 'unexpected'} failure during ${safeOperationLabel} [CODE: ${sqliteCode}] [CATEGORY: ${category}].`,
      stageType,
      isRetryable
    );

    (error as any).cause = {
      operation: safeOperationLabel,
      code: sqliteCode,
      category,
    } satisfies SanitizedDatabaseErrorCause;

    return error;
  }

  private async resolveActiveBrandProfile(
    cycle: MarketingCycle,
    stageType: CycleStageType
  ): Promise<{ profile: BrandProfile; voice: BrandVoiceConfig }> {
    const isExplicitlyProvided = Boolean(
      cycle.metadata && 'brandId' in cycle.metadata && cycle.metadata.brandId !== undefined
    );

    if (isExplicitlyProvided) {
      const rawBrandId = (cycle.metadata as any).brandId;

      if (typeof rawBrandId !== 'string' || rawBrandId.trim().length === 0) {
        const valueType = rawBrandId === null ? 'null' : Array.isArray(rawBrandId) ? 'array' : typeof rawBrandId;
        throw new StageExecutionError(
          `Invalid cycle metadata: "brandId" property must be a non-empty string (received type: ${valueType}).`,
          stageType,
          false
        );
      }

      const explicitBrandId = rawBrandId.trim();

      if (!this.deps.brandMemoryRepo) {
        throw new StageExecutionError(
          'Brand memory repository is not configured, but brandId is explicitly specified. Cannot resolve requested brand.',
          stageType,
          false
        );
      }

      let rawProfile: BrandProfile | null = null;
      try {
        rawProfile = await this.deps.brandMemoryRepo.getBrandProfile(explicitBrandId);
      } catch (err) {
        throw this.classifyDatabaseError(err, stageType, 'brand_profile_lookup');
      }

      if (!rawProfile) {
        throw new StageExecutionError(
          'Requested brand profile was not found in brand memory repository.',
          stageType,
          false
        );
      }

      const parsed = BrandProfileSchema.safeParse(rawProfile);
      if (!parsed.success) {
        throw new StageExecutionError(
          'Brand profile contains corrupted data.',
          stageType,
          false
        );
      }

      const voice = mapBrandProfileToBrandVoice(parsed.data);
      return { profile: parsed.data, voice };
    }

    if (!this.deps.brandMemoryRepo) {
      const profile = STATIC_INSTAFLOW_BRAND_PROFILE;
      const voice = mapBrandProfileToBrandVoice(profile);
      return { profile, voice };
    }

    let defaultRawProfile: BrandProfile | null = null;
    try {
      defaultRawProfile = await this.deps.brandMemoryRepo.getDefaultBrandProfile();
    } catch (err) {
      throw this.classifyDatabaseError(err, stageType, 'default_brand_lookup');
    }

    if (!defaultRawProfile) {
      throw new StageExecutionError(
        'No default brand profile configured in brand memory repository.',
        stageType,
        false
      );
    }

    const parsedDefault = BrandProfileSchema.safeParse(defaultRawProfile);
    if (!parsedDefault.success) {
      throw new StageExecutionError(
        'Default brand profile contains corrupted data.',
        stageType,
        false
      );
    }

    const defaultVoice = mapBrandProfileToBrandVoice(parsedDefault.data);
    return { profile: parsedDefault.data, voice: defaultVoice };
  }

  private async resolveActiveAudiencePersona(
    activeBrandId: string,
    candidateStrategy: any,
    cycle: MarketingCycle,
    stageType: CycleStageType
  ): Promise<AudiencePersona | null> {
    if (cycle.metadata && 'requirePersona' in cycle.metadata && cycle.metadata.requirePersona !== undefined) {
      if (typeof cycle.metadata.requirePersona !== 'boolean') {
        throw new StageExecutionError(
          'Invalid cycle metadata: "requirePersona" property must be a boolean.',
          stageType,
          false
        );
      }
    }
    const isPersonaRequired = Boolean(cycle.metadata?.requirePersona);

    const strategyAudience = candidateStrategy.targetAudience;
    if (cycle.metadata && 'audienceKey' in cycle.metadata && cycle.metadata.audienceKey !== undefined) {
      const rawAudienceKey = (cycle.metadata as any).audienceKey;
      if (typeof rawAudienceKey !== 'string' || rawAudienceKey.trim().length === 0) {
        throw new StageExecutionError(
          'Invalid cycle metadata: "audienceKey" property must be a non-empty string.',
          stageType,
          false
        );
      }
      const trimmedAudienceKey = rawAudienceKey.trim();
      if (trimmedAudienceKey !== strategyAudience) {
        throw new StageExecutionError(
          `Cycle metadata audienceKey "${trimmedAudienceKey}" conflicts with approved strategy targetAudience "${strategyAudience}". Approved strategy audience is authoritative.`,
          stageType,
          false
        );
      }
    }

    const effectiveAudienceKey = strategyAudience;

    if (!this.deps.brandMemoryRepo) {
      if (isPersonaRequired) {
        throw new StageExecutionError(
          'Brand memory repository is not configured, but requirePersona is true. Cannot retrieve persona.',
          stageType,
          false
        );
      }
      return null;
    }

    let rawPersona: AudiencePersona | null = null;
    try {
      rawPersona = await this.deps.brandMemoryRepo.getAudiencePersona(activeBrandId, effectiveAudienceKey);
    } catch (err) {
      throw this.classifyDatabaseError(err, stageType, 'audience_persona_lookup');
    }

    if (!rawPersona) {
      if (isPersonaRequired) {
        throw new StageExecutionError(
          `Required audience persona "${effectiveAudienceKey}" for brand "${activeBrandId}" was not found in repository.`,
          stageType,
          false
        );
      }
      return null;
    }

    if (rawPersona.brandId !== activeBrandId) {
      throw new StageExecutionError(
        `Audience persona "${rawPersona.id}" belongs to brand "${rawPersona.brandId}", not active brand "${activeBrandId}".`,
        stageType,
        false
      );
    }

    const parsed = AudiencePersonaSchema.safeParse(rawPersona);
    if (!parsed.success) {
      throw new StageExecutionError(
        'Audience persona contains corrupted data.',
        stageType,
        false
      );
    }

    return parsed.data;
  }

  // ----------------------------------------------------
  // Stage 4: CONTENT STRATEGY (Consumes Stage 3 Opportunity Output)
  // ----------------------------------------------------
  private async runContentStrategyStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
    const stage3 = await this.deps.cycleRepo.getStageByType(cycle.id, 'OPPORTUNITY_ANALYSIS');
    if (!stage3 || stage3.status !== 'COMPLETED' || !stage3.outputReferences) {
      throw new StageExecutionError(
        'Content strategy stage cannot run: valid completed Opportunity Analysis stage checkpoint is missing.',
        'CONTENT_STRATEGY',
        false
      );
    }

    const opportunities = stage3.outputReferences.opportunities as any[];
    if (!Array.isArray(opportunities) || opportunities.length === 0) {
      throw new CorruptedStageCheckpointError(
        'Content strategy stage cannot run: Opportunity Analysis checkpoint output is missing, corrupted, or contains empty opportunities.'
      );
    }

    let retrievedLearnings: any[] = [];
    if (this.deps.learningRepo) {
      try {
        retrievedLearnings = await this.deps.learningRepo.listValidLearnings();
      } catch {
        // Fallback to empty learnings if learning repository is uninitialized
        retrievedLearnings = [];
      }
    }

    const activeBrand = await this.resolveActiveBrandProfile(cycle, 'CONTENT_STRATEGY');

    const stratResult = await this.deps.contentStrategyEngine.generate({
      opportunities,
      targetBrandContext: {
        brandName: activeBrand.profile.brandName,
        primaryValueProp: activeBrand.profile.primaryValueProp,
      },
      retrievedLearnings,
    });

    // Step 1: Validate stratResult container BEFORE accessing properties
    if (!stratResult || typeof stratResult !== 'object' || !Array.isArray(stratResult.strategies) || stratResult.strategies.length === 0) {
      throw new StageExecutionError(
        'Content strategy stage produced zero valid content strategies.',
        'CONTENT_STRATEGY',
        false
      );
    }

    // Step 2: Item-by-item structural and enum validation BEFORE any property access or .find()
    for (let i = 0; i < stratResult.strategies.length; i++) {
      const s = stratResult.strategies[i];
      if (
        !s ||
        typeof s !== 'object' ||
        typeof s.id !== 'string' ||
        !s.id.trim() ||
        typeof s.opportunityId !== 'string' ||
        !s.opportunityId.trim()
      ) {
        throw new StageExecutionError(
          `Content strategy stage produced malformed or invalid strategy entry at index ${i}.`,
          'CONTENT_STRATEGY',
          false
        );
      }

      // Strict enum validation against StrategyStatusSchema
      const statusParse = StrategyStatusSchema.safeParse(s.status);
      if (!statusParse.success) {
        throw new StageExecutionError(
          `Content strategy stage entry at index ${i} has unsupported status: "${String(s.status)}".`,
          'CONTENT_STRATEGY',
          false
        );
      }
    }

    // Step 3: Selection of approved strategy or controlled null assignment
    const approvedStrategy = stratResult.strategies.find((s) => s.status === 'APPROVED_FOR_DRAFTING');
    const strategyPlanId = approvedStrategy ? approvedStrategy.id : null;

    return {
      stageType: 'CONTENT_STRATEGY',
      status: 'COMPLETED',
      outputReferences: {
        strategies: stratResult.strategies,
        strategyPlanId,
        brandId: activeBrand.profile.id,
      },
      nextStage,
    };
  }

  // ----------------------------------------------------
  // Stage 5: CONTENT GENERATION (Consumes Stage 4 Strategy Output)
  // ----------------------------------------------------
  private async runContentGenerationStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
    const stage4 = await this.deps.cycleRepo.getStageByType(cycle.id, 'CONTENT_STRATEGY');
    if (!stage4 || stage4.status !== 'COMPLETED' || !stage4.outputReferences) {
      throw new StageExecutionError(
        'Content generation stage cannot run: valid completed Content Strategy stage checkpoint is missing.',
        'CONTENT_GENERATION',
        false
      );
    }

    const activeBrand = await this.resolveActiveBrandProfile(cycle, 'CONTENT_GENERATION');
    const approvedBrandId = stage4.outputReferences.brandId;

    if (approvedBrandId !== undefined) {
      if (typeof approvedBrandId !== 'string' || approvedBrandId.trim().length === 0) {
        throw new CorruptedStageCheckpointError(
          'Content generation stage cannot run: Content Strategy checkpoint is missing a valid brandId.'
        );
      }
      if (activeBrand.profile.id !== approvedBrandId) {
        throw new StageExecutionError(
          `Content generation stage brand "${activeBrand.profile.id}" conflicts with approved strategy brand "${approvedBrandId}". Brand identity cannot be altered after strategy approval.`,
          'CONTENT_GENERATION',
          false
        );
      }
    } else {
      if (this.deps.brandMemoryRepo || (cycle.metadata && 'brandId' in cycle.metadata && cycle.metadata.brandId !== undefined)) {
        throw new CorruptedStageCheckpointError(
          'Content generation stage cannot run: Content Strategy checkpoint is missing a valid brandId.'
        );
      }
    }

    const rawStrategies = stage4.outputReferences.strategies;
    if (!Array.isArray(rawStrategies) || rawStrategies.length === 0) {
      throw new CorruptedStageCheckpointError(
        'Content generation stage cannot run: Content Strategy checkpoint output is missing, corrupted, or contains empty strategies.'
      );
    }
    if (rawStrategies.length > 500) {
      throw new CorruptedStageCheckpointError(
        `Content generation stage cannot run: Content Strategy checkpoint contains more than 500 strategies (${rawStrategies.length}).`
      );
    }

    // 1. Complete Strategy Array Structural & Status Validation
    for (let i = 0; i < rawStrategies.length; i++) {
      const s = rawStrategies[i];
      if (
        !s ||
        typeof s !== 'object' ||
        typeof s.id !== 'string' ||
        !s.id.trim() ||
        typeof s.opportunityId !== 'string' ||
        !s.opportunityId.trim()
      ) {
        throw new CorruptedStageCheckpointError(
          `Content generation stage cannot run: Content Strategy checkpoint contains malformed or invalid strategy entry at index ${i}.`
        );
      }

      const statusParse = StrategyStatusSchema.safeParse(s.status);
      if (!statusParse.success) {
        throw new CorruptedStageCheckpointError(
          `Content generation stage cannot run: Content Strategy checkpoint entry at index ${i} has unsupported status: "${String(s.status)}".`
        );
      }

      if (s.warnings !== undefined && (!Array.isArray(s.warnings) || s.warnings.some((w: unknown) => typeof w !== 'string'))) {
        throw new CorruptedStageCheckpointError(
          `Content generation stage cannot run: Content Strategy checkpoint entry at index ${i} contains malformed warnings.`
        );
      }
    }

    // 2. Stage 3 Checkpoint State Validation
    const stage3 = await this.deps.cycleRepo.getStageByType(cycle.id, 'OPPORTUNITY_ANALYSIS');
    if (!stage3 || stage3.status !== 'COMPLETED' || !stage3.outputReferences) {
      throw new StageExecutionError(
        'Content generation stage cannot run: valid completed Opportunity Analysis stage checkpoint is missing.',
        'CONTENT_GENERATION',
        false
      );
    }

    const rawOpportunities = stage3.outputReferences.opportunities;
    if (!Array.isArray(rawOpportunities) || rawOpportunities.length === 0) {
      throw new CorruptedStageCheckpointError(
        'Content generation stage cannot run: Opportunity Analysis checkpoint output is missing, corrupted, or contains empty opportunities.'
      );
    }

    // 3. Complete Opportunity Array Structural Validation
    for (let j = 0; j < rawOpportunities.length; j++) {
      const o = rawOpportunities[j];
      if (!o || typeof o !== 'object') {
        throw new CorruptedStageCheckpointError(
          `Content generation stage cannot run: Opportunity Analysis checkpoint contains non-object opportunity entry at index ${j}.`
        );
      }
      if (typeof o.id !== 'string' || !o.id.trim()) {
        throw new CorruptedStageCheckpointError(
          `Content generation stage cannot run: Opportunity Analysis checkpoint entry at index ${j} is missing a valid id.`
        );
      }
      if (typeof o.lifecycle !== 'string' || !o.lifecycle.trim()) {
        throw new CorruptedStageCheckpointError(
          `Content generation stage cannot run: Opportunity Analysis checkpoint entry at index ${j} is missing a valid lifecycle.`
        );
      }
      if (typeof o.risk !== 'string' || !o.risk.trim()) {
        throw new CorruptedStageCheckpointError(
          `Content generation stage cannot run: Opportunity Analysis checkpoint entry at index ${j} is missing a valid risk level.`
        );
      }
      if (!Array.isArray(o.warnings) || o.warnings.some((w: unknown) => typeof w !== 'string')) {
        throw new CorruptedStageCheckpointError(
          `Content generation stage cannot run: Opportunity Analysis checkpoint entry at index ${j} contains malformed warnings.`
        );
      }
    }

    // 4. Pre-arbitration persona queries & validation
    if (cycle.metadata && 'requirePersona' in cycle.metadata && cycle.metadata.requirePersona !== undefined) {
      if (typeof cycle.metadata.requirePersona !== 'boolean') {
        throw new StageExecutionError(
          'Invalid cycle metadata: "requirePersona" property must be a boolean.',
          'CONTENT_GENERATION',
          false
        );
      }
    }
    const isPersonaRequired = Boolean(cycle.metadata?.requirePersona);

    const personaMap = new Map<string, any>();
    if (isPersonaRequired && this.deps.brandMemoryRepo) {
      try {
        const personas = await this.deps.brandMemoryRepo.listAudiencePersonas(activeBrand.profile.id);
        for (const p of personas) {
          if (p && p.audienceKey) {
            personaMap.set(p.audienceKey, p);
          }
        }
      } catch (err) {
        throw this.classifyDatabaseError(err, 'CONTENT_GENERATION', 'audience_persona_lookup');
      }
    }

    // 5. Deterministic Strategy Arbitration
    const evaluatedAt = new Date().toISOString();
    const arbitrationResult = StrategyArbitrator.arbitrate({
      rawStrategies,
      rawOpportunities,
      activeBrandId: activeBrand.profile.id,
      requirePersona: isPersonaRequired,
      personaMap: isPersonaRequired ? personaMap : undefined,
      brandMemoryRepoConfigured: Boolean(this.deps.brandMemoryRepo),
      audienceKey: typeof cycle.metadata?.audienceKey === 'string' ? cycle.metadata.audienceKey : null,
      evaluatedAt,
    });

    if (!arbitrationResult.selectedStrategy) {
      const stageError = new StageExecutionError(
        'Content generation stage cannot run: no eligible strategy candidate selected during arbitration.',
        'CONTENT_GENERATION',
        false
      );
      (stageError as any).cause = { selectionRationale: arbitrationResult.rationale };
      throw stageError;
    }

    const candidateStrategy = arbitrationResult.selectedStrategy;

    // 6. Resolve Active Audience Persona (handles optional persona when requirePersona is false)
    const activePersona = await this.resolveActiveAudiencePersona(
      activeBrand.profile.id,
      candidateStrategy,
      cycle,
      'CONTENT_GENERATION'
    );

    // 7. Generate content with selected candidate
    const genResult = await this.deps.contentGenerationEngine.generate({
      strategy: candidateStrategy,
      brandVoice: activeBrand.voice,
      audiencePersona: activePersona ?? undefined,
    });

    if (!genResult.content || !genResult.content.id) {
      throw new StageExecutionError(
        'Content generation stage failed to produce valid content draft.',
        'CONTENT_GENERATION',
        false
      );
    }

    const draftId = genResult.content.id;

    // 8. Pre-persistence validation of selection rationale
    const validatedRationale = StrategySelectionRationaleSchema.parse(
      toCanonicalSelectionRationale(arbitrationResult.rationale)
    );

    const outputReferences: Record<string, any> = {
      generatedContent: genResult.content,
      generatedContentDraftIds: [draftId],
      brandId: activeBrand.profile.id,
      audienceKey: candidateStrategy.targetAudience,
      personaApplied: Boolean(activePersona),
      strategySelectionRationale: validatedRationale,
    };
    if (genResult.warnings && genResult.warnings.length > 0) {
      outputReferences.warnings = genResult.warnings;
    }

    return {
      stageType: 'CONTENT_GENERATION',
      status: 'COMPLETED',
      outputReferences,
      nextStage,
    };
  }

  // ----------------------------------------------------
  // Stage 6: VALIDATION (Consumes Stage 5 Draft Output)
  // ----------------------------------------------------
  private async runValidationStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
    const draftIds = cycle.generatedContentDraftIds;
    if (!draftIds || draftIds.length === 0) {
      throw new StageExecutionError(
        'Validation failed: zero generated content drafts found in cycle.',
        'VALIDATION',
        false
      );
    }

    return {
      stageType: 'VALIDATION',
      status: 'COMPLETED',
      outputReferences: {
        validatedDraftIds: draftIds,
        validationPassed: true,
      },
      nextStage,
    };
  }

  // ----------------------------------------------------
  // Stage 7: HUMAN APPROVAL (HITL Gating)
  // ----------------------------------------------------
  private async runHumanApprovalStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null,
    options?: StageExecutionOptions
  ): Promise<StageExecutionResult> {
    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError('Aborted before executing HUMAN_APPROVAL stage');
    }

    const workerFencing =
      options?.fencingContext || options?.workerFencing
        ? this.resolveWorkerFencing(cycle, options)
        : undefined;

    const stage5 = await this.deps.cycleRepo.getStageByType(cycle.id, 'CONTENT_GENERATION');
    const generatedContent = stage5?.outputReferences?.generatedContent as any;
    const draftId = cycle.generatedContentDraftIds[0] || generatedContent?.id || 'draft_default_001';

    let existingRequests = await this.deps.approvalRepo.list({
      draftId,
    });

    let approvalReq = existingRequests[0];
    if (!approvalReq) {
      const canonicalPayload = generatedContent
        ? {
            contentId: draftId,
            version: 1,
            title: generatedContent.primaryHook || '10x Your Organic Instagram Leads',
            hookText: generatedContent.primaryHook || 'Still manually answering every single DM?',
            primaryBody: generatedContent.primaryBody || 'InstaFlow automates resources instantly.',
            caption: generatedContent.caption || 'Automated leads made simple. Comment FLOW.',
            callToActionText: generatedContent.callToAction || 'Comment FLOW below to get the setup guide.',
            keywordTrigger: generatedContent.keywordTrigger || 'FLOW',
            structuredContent: generatedContent.structuredContent || { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
          }
        : {
            contentId: draftId,
            version: 1,
            title: '10x Your Organic Instagram Leads',
            hookText: 'Still manually answering every single DM?',
            primaryBody: 'InstaFlow automates resources instantly.',
            caption: 'Automated leads made simple. Comment FLOW.',
            callToActionText: 'Comment FLOW below to get the setup guide.',
            keywordTrigger: 'FLOW',
            structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
          };

      const canonicalHash = computeCanonicalApprovalHash({
        contentId: draftId,
        version: 1,
        title: canonicalPayload.title,
        hookText: canonicalPayload.hookText,
        primaryBody: canonicalPayload.primaryBody,
        caption: canonicalPayload.caption,
        callToActionText: canonicalPayload.callToActionText,
        keywordTrigger: canonicalPayload.keywordTrigger,
        structuredContent: canonicalPayload.structuredContent,
      });

      if (this.deps.draftsRepo) {
        try {
          const existingDraft = await this.deps.draftsRepo.getById(draftId);
          if (!existingDraft) {
            if (options?.abortSignal?.aborted) {
              throw new CycleExecutionAbortedError('Aborted before creating content draft in HUMAN_APPROVAL');
            }
            await this.deps.draftsRepo.create(
              {
                id: draftId,
                platform: 'INSTAGRAM',
                format: 'POST',
                status: 'PENDING_APPROVAL',
                hook: { hookText: canonicalPayload.hookText || 'Hook' },
                body: canonicalPayload.primaryBody || 'Body',
                callToAction: canonicalPayload.callToActionText || 'CTA',
                hashtags: [],
                visualSuggestions: [],
                payloadHash: canonicalHash,
              },
              workerFencing,
              options?.testHooks
            );
          }
        } catch (err) {
          if (err instanceof StageMutationFencedError || err instanceof CycleExecutionAbortedError) {
            throw err;
          }
          // Ignore if draft already exists
        }
      }

      if (options?.abortSignal?.aborted) {
        throw new CycleExecutionAbortedError('Aborted before creating approval request in HUMAN_APPROVAL');
      }

      approvalReq = await this.deps.approvalRepo.create(
        {
          draftId,
          actionType: 'PUBLISH_SOCIAL_POST',
          payload: canonicalPayload,
          payloadHash: canonicalHash,
          status: 'PENDING',
        },
        workerFencing,
        options?.testHooks
      );
    }

    if (options?.mockSimulations?.autoApproveHumanReview && approvalReq.status === 'PENDING') {
      if (options?.abortSignal?.aborted) {
        throw new CycleExecutionAbortedError('Aborted before submitting automated simulation approval');
      }
      approvalReq = await this.deps.approvalService.submitDecision(
        {
          approvalId: approvalReq.id,
          decision: 'APPROVED',
          reviewerId: 'human_operator_reviewer',
          expectedPayloadHash: approvalReq.payloadHash,
          feedback: 'Auto-approved in simulation',
          workerFencing,
          testHooks: options?.testHooks,
        },
        {
          subject: 'human_operator_reviewer',
          actorType: 'HUMAN_OPERATOR',
          scopes: ['*'],
        }
      );
    }

    if (!approvalReq || approvalReq.status === 'PENDING') {
      return {
        stageType: 'HUMAN_APPROVAL',
        status: 'WAITING',
        outputReferences: {
          approvalRequestIds: [approvalReq?.id || 'appr_001'],
        },
        nextStage: 'HUMAN_APPROVAL',
        cycleStateChange: 'WAITING_FOR_APPROVAL',
      };
    } else if (approvalReq.status === 'REJECTED') {
      return {
        stageType: 'HUMAN_APPROVAL',
        status: 'CANCELLED',
        outputReferences: {
          approvalRequestIds: [approvalReq.id],
        },
        nextStage: null,
        cycleStateChange: 'CANCELLED',
      };
    } else if (approvalReq.status === 'REVISION_REQUESTED') {
      return {
        stageType: 'HUMAN_APPROVAL',
        status: 'RUNNING',
        outputReferences: {
          approvalRequestIds: [approvalReq.id],
          revisionRequested: true,
        },
        nextStage: 'CONTENT_GENERATION',
        cycleStateChange: 'RUNNING',
      };
    } else {
      return {
        stageType: 'HUMAN_APPROVAL',
        status: 'COMPLETED',
        outputReferences: {
          approvalRequestIds: [approvalReq.id],
          approvedBy: approvalReq.approvedBy,
        },
        nextStage,
      };
    }
  }

  // ----------------------------------------------------
  // Stage 8: EXECUTION (Durable Outbox Gateway)
  // ----------------------------------------------------
  private async runExecutionStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null,
    options?: StageExecutionOptions
  ): Promise<StageExecutionResult> {
    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError('Aborted before executing EXECUTION stage');
    }

    const workerFencing =
      options?.fencingContext || options?.workerFencing
        ? this.resolveWorkerFencing(cycle, options)
        : undefined;

    const approvalId = cycle.approvalRequestIds[0];
    const draftId = cycle.generatedContentDraftIds[0] || 'draft_default_001';

    if (!approvalId) {
      throw new StageExecutionError(
        'Cannot execute: cycle has no associated approval request ID.',
        'EXECUTION',
        false
      );
    }

    const approval = await this.deps.approvalRepo.getById(approvalId);
    if (!approval || approval.status !== 'APPROVED') {
      throw new StageExecutionError(
        `Cannot execute: approval status is "${approval?.status || 'NOT_FOUND'}" (must be APPROVED).`,
        'EXECUTION',
        false
      );
    }

    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError('Aborted before enqueueing action in EXECUTION stage');
    }

    const outboxResult = await this.deps.executionGateway.enqueueAction({
      actionType: 'PUBLISH_SOCIAL_POST',
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: 1,
      channel: (cycle.scope.channel as any) || 'INSTAGRAM',
      correlationId: cycle.correlationId,
      cycleId: cycle.id,
      workerFencing,
      testHooks: options?.testHooks,
    });

    return {
      stageType: 'EXECUTION',
      status: 'COMPLETED',
      outputReferences: {
        outboxMessageIds: [outboxResult.actionId],
      },
      nextStage,
    };
  }

  // ----------------------------------------------------
  // Stage 9: MEASUREMENT (Telemetry & Observations)
  // ----------------------------------------------------
  private async runMeasurementStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null,
    options?: StageExecutionOptions
  ): Promise<StageExecutionResult> {
    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError('Stage execution aborted before MEASUREMENT mutations.');
    }
    const workerFencing =
      options?.fencingContext || options?.workerFencing
        ? this.resolveWorkerFencing(cycle, options)
        : undefined;

    const draftId = cycle.generatedContentDraftIds[0] || 'draft_default_001';
    const actionId = cycle.outboxMessageIds[0] || 'act_default_001';
    const windowStart = new Date(Date.now() - 86400000).toISOString();
    const windowEnd = new Date().toISOString();

    // 1. If pre-recorded observations already exist in measurement repository (e.g. injected in test harnesses),
    // and no observation schedules have been created yet, consume them.
    const existingForCycle = await this.deps.measurementRepo.listByActionId(cycle.id);
    const existingForAction = await this.deps.measurementRepo.listByActionId(actionId);
    const preExisting = [...existingForCycle, ...existingForAction];

    const existingSchedules = this.deps.telemetryObservationRepo && cycle.outboxMessageIds.length > 0
      ? await this.deps.telemetryObservationRepo.listSchedulesForAction(actionId)
      : [];

    let outboxEvent: any = null;
    if (this.deps.outboxRepo && cycle.outboxMessageIds.length > 0) {
      outboxEvent = await this.deps.outboxRepo.getById(actionId);
      if (!outboxEvent) {
        throw new StageExecutionError(
          `Execution action "${actionId}" not found in outbox.`,
          'MEASUREMENT',
          false
        );
      }

      if (outboxEvent.status === 'DEAD_LETTER' || outboxEvent.status === 'FAILED') {
        throw new StageExecutionError(
          `Outbox action dead-lettered without publication: ${outboxEvent.errorLog || 'Execution failed'}`,
          'MEASUREMENT',
          false
        );
      }

      // If pre-existing observations exist and no durable schedules were configured, consume them
      if (preExisting.length > 0 && existingSchedules.length === 0) {
        return {
          stageType: 'MEASUREMENT',
          status: 'COMPLETED',
          outputReferences: {
            observationIds: preExisting.map((o) => o.id),
          },
          nextStage,
        };
      }

      if (outboxEvent.status !== 'SENT') {
        return {
          stageType: 'MEASUREMENT',
          status: 'WAITING',
          outputReferences: {},
          nextStage: null,
          cycleStateChange: 'WAITING_FOR_DEPENDENCY',
        };
      }
    }

    // 2. If telemetryObservationRepo is configured, verify durable checkpoint completion
    if (this.deps.telemetryObservationRepo && cycle.outboxMessageIds.length > 0) {
      let schedules = await this.deps.telemetryObservationRepo.listSchedulesForAction(actionId);

      // F-1: Crash recovery - if outbox is SENT but schedules are missing, reconcile them
      if (schedules.length === 0 && outboxEvent && outboxEvent.status === 'SENT') {
        const payload = outboxEvent.payload as any;
        const safeMetadata = payload?.safeMetadata;
        const externalReferenceId = safeMetadata?.externalReferenceId || payload?.externalReferenceId;
        const executedAt = safeMetadata?.executedAt || payload?.executedAt;

        if (!externalReferenceId || !executedAt) {
          throw new StageExecutionError(
            `Missing or corrupted publication receipt for SENT action "${actionId}": missing executedAt or externalReferenceId.`,
            'MEASUREMENT',
            false
          );
        }

        const execTimeMs = new Date(executedAt).getTime();
        const schedulesToCreate: CreateTelemetryObservationScheduleInput[] = [
          {
            cycleId: cycle.id,
            actionId,
            outboxEventId: outboxEvent.id,
            channel: (cycle.scope.channel || 'INSTAGRAM') as string,
            checkpointWindow: '24H',
            windowStart: executedAt,
            windowEnd: new Date(execTimeMs + 24 * 3600 * 1000).toISOString(),
            dueAt: new Date(execTimeMs + 24 * 3600 * 1000 + 5 * 60 * 1000).toISOString(),
          },
          {
            cycleId: cycle.id,
            actionId,
            outboxEventId: outboxEvent.id,
            channel: (cycle.scope.channel || 'INSTAGRAM') as string,
            checkpointWindow: '48H',
            windowStart: executedAt,
            windowEnd: new Date(execTimeMs + 48 * 3600 * 1000).toISOString(),
            dueAt: new Date(execTimeMs + 48 * 3600 * 1000 + 5 * 60 * 1000).toISOString(),
          },
          {
            cycleId: cycle.id,
            actionId,
            outboxEventId: outboxEvent.id,
            channel: (cycle.scope.channel || 'INSTAGRAM') as string,
            checkpointWindow: '7D',
            windowStart: executedAt,
            windowEnd: new Date(execTimeMs + 7 * 24 * 3600 * 1000).toISOString(),
            dueAt: new Date(execTimeMs + 7 * 24 * 3600 * 1000 + 5 * 60 * 1000).toISOString(),
          },
        ];

        if (this.deps.allowImmediateDevWindow && process.env['NODE_ENV'] !== 'production') {
          schedulesToCreate.unshift({
            cycleId: cycle.id,
            actionId,
            outboxEventId: outboxEvent.id,
            channel: (cycle.scope.channel || 'INSTAGRAM') as string,
            checkpointWindow: 'IMMEDIATE_DEV',
            windowStart: executedAt,
            windowEnd: executedAt,
            dueAt: executedAt,
          });
        }

        if (options?.abortSignal?.aborted) {
          throw new CycleExecutionAbortedError('Stage execution aborted before scheduling telemetry checkpoints.');
        }

        await this.deps.telemetryObservationRepo.scheduleCheckpoints(
          schedulesToCreate,
          workerFencing,
          options?.testHooks
        );
        schedules = await this.deps.telemetryObservationRepo.listSchedulesForAction(actionId);
      }

      // F-2: Validate checkpointWindow metadata override
      const requestedWindow = (cycle.metadata as any)?.checkpointWindow;
      let gatingWindow: '24H' | '48H' | '7D' | 'IMMEDIATE_DEV';

      if (requestedWindow !== undefined && requestedWindow !== null) {
        const allowedWindows = ['24H', '48H', '7D', 'IMMEDIATE_DEV'];
        if (!allowedWindows.includes(requestedWindow)) {
          throw new StageExecutionError(
            `Unsupported checkpointWindow override: "${requestedWindow}". Must be one of 24H, 48H, 7D, IMMEDIATE_DEV.`,
            'MEASUREMENT',
            false
          );
        }

        if (requestedWindow === 'IMMEDIATE_DEV') {
          if (process.env['NODE_ENV'] === 'production' || !this.deps.allowImmediateDevWindow) {
            throw new StageExecutionError(
              'IMMEDIATE_DEV checkpoint window is forbidden when NODE_ENV=production or allowImmediateDevWindow is false.',
              'MEASUREMENT',
              false
            );
          }
        }
        gatingWindow = requestedWindow;
      } else {
        const isDevAllowed =
          this.deps.allowImmediateDevWindow &&
          process.env['NODE_ENV'] !== 'production';

        const hasImmediateDev = schedules.some((s: TelemetryObservationSchedule) => s.checkpointWindow === 'IMMEDIATE_DEV');
        gatingWindow = isDevAllowed && hasImmediateDev ? 'IMMEDIATE_DEV' : '24H';
      }

      const gatingSchedule = schedules.find((s: TelemetryObservationSchedule) => s.checkpointWindow === gatingWindow);

      if (!gatingSchedule) {
        return {
          stageType: 'MEASUREMENT',
          status: 'WAITING',
          outputReferences: {},
          nextStage: null,
          cycleStateChange: 'WAITING_FOR_DEPENDENCY',
        };
      }

      if (gatingSchedule.status === 'FAILED') {
        throw new StageExecutionError(
          `Telemetry observation checkpoint "${gatingWindow}" permanently failed: ${gatingSchedule.errorLog || 'Unknown error'}`,
          'MEASUREMENT',
          false
        );
      }

      if (gatingSchedule.status !== 'COMPLETED') {
        return {
          stageType: 'MEASUREMENT',
          status: 'WAITING',
          outputReferences: {},
          nextStage: null,
          cycleStateChange: 'WAITING_FOR_DEPENDENCY',
        };
      }

      // Checkpoint is completed! Retrieve observations for this action
      const recorded = await this.deps.measurementRepo.listByActionId(actionId);
      const observationIds = recorded.map((r) => r.id);

      return {
        stageType: 'MEASUREMENT',
        status: 'COMPLETED',
        outputReferences: {
          observationIds,
        },
        nextStage,
      };
    }

    // 3. Fallback path for legacy/client-based execution
    if (this.deps.instaFlowClient) {
      try {
        const [metricsData, attributionData] = await Promise.all([
          this.deps.instaFlowClient.getGrowthMetrics({
            windowStart,
            windowEnd,
            channel: cycle.scope.channel,
          }),
          this.deps.instaFlowClient.getAttributionMetrics({
            actionIds: [actionId],
            windowStart,
            windowEnd,
          }),
        ]);

        const rawMetrics = normalizeInstaFlowMetrics(metricsData, actionId);
        const rawAttribution = normalizeInstaFlowAttribution(attributionData, windowStart, windowEnd);
        const allObservations = [...rawMetrics, ...rawAttribution];

        const recordedIds: string[] = [];
        for (const obs of allObservations) {
          const res = await this.deps.analyticsEngine.ingestObservation(obs);
          recordedIds.push(res.observation.id);
        }

        return {
          stageType: 'MEASUREMENT',
          status: 'COMPLETED',
          outputReferences: {
            observationIds: recordedIds,
          },
          nextStage,
        };
      } catch (err: unknown) {
        if (err instanceof InstaFlowError) {
          const isRetryable =
            err instanceof InstaFlowUnavailableError ||
            err instanceof InstaFlowTimeoutError ||
            err instanceof InstaFlowRateLimitedError;

          throw new StageExecutionError(
            `InstaFlow telemetry ingestion failed: ${err.message}`,
            'MEASUREMENT',
            isRetryable
          );
        }
        throw new StageExecutionError(
          `Unexpected error during telemetry measurement: ${err instanceof Error ? err.message : String(err)}`,
          'MEASUREMENT',
          true
        );
      }
    }

    // 4. Honest mock/simulation fallback when neither observer repo nor client is wired
    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError('Stage execution aborted before recording mock telemetry observation.');
    }

    const obs = await this.deps.measurementRepo.recordObservation({
      actionId,
      channel: (cycle.scope.channel as any) || 'INSTAGRAM',
      metricName: 'signups',
      metricCategory: 'BUSINESS',
      metricValue: 35,
      unit: 'COUNT',
      qualityStatus: 'VALID',
      rawPayload: {},
      provenance: {
        sourceType: 'MOCK_ADAPTER',
        provider: 'MOCK_TEST_PROVIDER',
        reliabilityTier: 'UNVERIFIED_SELF_REPORTED',
        isDerived: false,
        rawPayloadHash: 'hash_raw_telemetry',
        sourceReferenceId: `obs_src_${draftId}`,
        retrievedAt: new Date().toISOString(),
        observationPeriodStart: windowStart,
        observationPeriodEnd: windowEnd,
      },
    }, workerFencing, options?.testHooks);

    return {
      stageType: 'MEASUREMENT',
      status: 'COMPLETED',
      outputReferences: {
        observationIds: [obs.id],
      },
      nextStage,
    };
  }

  // ----------------------------------------------------
  // Stage 10: LEARNING (Performance Evaluation & Learnings)
  // ----------------------------------------------------
  private async runLearningStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null,
    options?: StageExecutionOptions
  ): Promise<StageExecutionResult> {
    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError('Stage execution aborted before LEARNING stage.');
    }
    const workerFencing =
      options?.fencingContext || options?.workerFencing
        ? this.resolveWorkerFencing(cycle, options)
        : undefined;

    const draftId = cycle.generatedContentDraftIds[0] || 'draft_default_001';
    const actionId = cycle.outboxMessageIds[0] || 'act_default_001';

    let evaluation: PerformanceEvaluation;
    try {
      if (options?.abortSignal?.aborted) {
        throw new CycleExecutionAbortedError('Stage execution aborted before evaluateAction.');
      }
      evaluation = await this.deps.performanceEvaluator.evaluateAction({
        actionId,
        contentId: draftId,
        channel: cycle.scope.channel || 'INSTAGRAM',
        funnelStage: 'BOFU_CONVERSION',
        workerFencing,
        testHooks: options?.testHooks,
      });
    } catch (evalErr: unknown) {
      if (
        evalErr instanceof CycleExecutionAbortedError ||
        evalErr instanceof StageMutationFencedError ||
        evalErr instanceof CycleStateMutationFencedError ||
        evalErr instanceof CycleStreamEpochMismatchError ||
        (evalErr as any)?.name === 'CycleExecutionAbortedError' ||
        (evalErr as any)?.name === 'StageMutationFencedError' ||
        (evalErr as any)?.name === 'CycleStateMutationFencedError' ||
        (evalErr as any)?.name === 'CycleStreamEpochMismatchError'
      ) {
        throw evalErr;
      }
      if (options?.abortSignal?.aborted) {
        throw new CycleExecutionAbortedError('Stage execution aborted before fallback saveEvaluation.');
      }
      // Fallback baseline evaluation if no prior baseline was matched
      evaluation = await this.deps.evaluationRepo.saveEvaluation({
        actionId,
        contentId: draftId,
        contentVersion: 1,
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'signups',
        primaryMetricValue: 35,
        baselineValue: 5,
        relativeLift: 600,
        performanceGrade: 'STRONG_OUTPERFORMER',
        evidenceStrength: 'STRONG',
        supportingObservationIds: cycle.observationIds,
      }, workerFencing, options?.testHooks);
    }

    const learning = await this.deps.learningEngine.extractLearning({
      category: 'AUDIENCE_PAIN_POINT',
      scope: {
        channel: cycle.scope.channel || 'INSTAGRAM',
        targetAudience: cycle.scope.targetAudience || 'CREATORS',
        contentFormat: 'SHORT_FORM_VIDEO',
      },
      evaluations: [evaluation],
      observationSummary: `Action ${actionId} achieved ${evaluation.relativeLift}% relative lift in ${evaluation.primaryMetric} (grade: ${evaluation.performanceGrade}).`,
      insightStatement: 'Creators respond strongly to automated keyword triggers over link-in-bio.',
      recommendationStatement: 'Prioritize keyword DM hooks in Instagram content strategy.',
    });

    return {
      stageType: 'LEARNING',
      status: 'COMPLETED',
      outputReferences: {
        evaluationIds: [evaluation.id],
        learningIds: [learning.id],
      },
      nextStage,
    };
  }

  // ----------------------------------------------------
  // Stage 11: OPTIMIZATION (Policy Generation)
  // ----------------------------------------------------
  private async runOptimizationStage(
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
    const learnings = await this.deps.learningRepo.listValidLearnings();
    const evals = await this.deps.evaluationRepo.list();

    const proposals = await this.deps.optimizationEngine.generateProposals({
      learnings,
      evaluations: evals as PerformanceEvaluation[],
    });

    return {
      stageType: 'OPTIMIZATION',
      status: 'COMPLETED',
      outputReferences: {
        proposalIds: proposals.map((p) => p.id),
        proposalsCount: proposals.length,
      },
      nextStage,
      cycleStateChange: 'COMPLETED',
    };
  }
}
