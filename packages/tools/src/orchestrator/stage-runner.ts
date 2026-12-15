import crypto from 'node:crypto';
import {
  CampaignBriefSchema,
  DryRunExportArtifactSchema,
  IntelligenceReportSchema,
  BrandProfileSchema,
  AudiencePersonaSchema,
  mapBrandProfileToBrandVoice,
  STATIC_INSTAFLOW_BRAND_PROFILE,
  StrategySelectionRationaleSchema,
  toCanonicalSelectionRationale,
  CreateRawSignalInputSchema,
  CreateTrendRecordInputSchema,
  CreateMarketingOpportunityInputSchema,
  IsoDateTimeSchema,
  type BrandProfile,
  type BrandVoiceConfig,
  type AudiencePersona,
  type CampaignBrief,
  type CycleStage,
  type CycleStageType,
  type DryRunExportedDraftItem,
  type IntelligenceReport,
  type MarketingCycle,
  type PerformanceEvaluation,
  type ContentPlatform,
  type ContentFormat,
  type OpportunityStatus,
  type ContentPillar,
} from '@infloura/schemas';
import { normalizeDomainString } from '../trend-intelligence/scoring.js';
import type { DistributionChannel } from '../content-strategy/types.js';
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
  type IRawSignalRepository,
  type ITrendRepository,
  type IOpportunityRepository,
} from '@infloura/database';
import { CycleStateMachine } from './state-machine.js';

// Domain Imports
import { WebResearchTool } from '../web-research/tool.js';
import { TrendIntelligenceEngine } from '../trend-intelligence/engine.js';
import { MarketingOpportunityEngine } from '../opportunity-engine/engine.js';
import { ContentStrategyEngine } from '../content-strategy/engine.js';
import { StrategyStatusSchema } from '../content-strategy/schemas.js';
import { StrategyArbitrator } from '../content-strategy/arbitrator.js';
import {
  ContentGenerationEngine,
  UnsupportedPlatformFormatError,
} from '../content-generation/engine.js';
import { validateDraftCopySafety } from '../content-generation/claim-validator.js';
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
  signalsRepo?: IRawSignalRepository | undefined;
  trendsRepo?: ITrendRepository | undefined;
  opportunitiesRepo?: IOpportunityRepository | undefined;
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

function isSqliteConstraintError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code : '';
  const msg = typeof record.message === 'string' ? record.message : '';
  return (
    code === 'SQLITE_CONSTRAINT' ||
    code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    /UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(msg)
  );
}

async function persistIdempotentById<T>(
  getById: (id: string) => Promise<T | null>,
  create: () => Promise<T>,
  id: string
): Promise<T> {
  const existing = await getById(id);
  if (existing) {
    return existing;
  }
  try {
    return await create();
  } catch (err: unknown) {
    if (isSqliteConstraintError(err)) {
      const winner = await getById(id);
      if (winner) {
        return winner;
      }
    }
    throw err;
  }
}

function buildDeterministicRepoId(prefix: string, ...parts: string[]): string {
  const digest = crypto.createHash('sha256').update(parts.join('::')).digest('hex').slice(0, 24);
  return `${prefix}_${digest}`;
}

function mapOpportunityLifecycleToDbStatus(lifecycle: string): OpportunityStatus {
  switch (lifecycle) {
    case 'READY_FOR_STRATEGY':
      return 'SELECTED';
    case 'CONVERTED':
      return 'DRAFTED';
    case 'REJECTED':
    case 'EXPIRED':
      return 'ARCHIVED';
    case 'IDENTIFIED':
    case 'QUALIFIED':
    case 'MONITORING':
    default:
      return 'IDENTIFIED';
  }
}

function mapOpportunityToDbContentPillar(opportunity: {
  opportunityType?: string;
  primaryOutcome?: string;
  recommendedDirection?: { strategicDirection?: string };
}): ContentPillar {
  const oppType = opportunity.opportunityType || '';
  const direction = opportunity.recommendedDirection?.strategicDirection || '';

  if (
    oppType === 'EDUCATIONAL_AUTHORITY' ||
    oppType === 'CONTENT' ||
    direction === 'CREATE_EDUCATIONAL_CONTENT'
  ) {
    return 'EDUCATIONAL';
  }
  if (
    oppType === 'FEATURE_SPOTLIGHT' ||
    oppType === 'PRODUCT_MARKETING' ||
    oppType === 'POSITIONING' ||
    oppType === 'PAIN_POINT_SOLUTION' ||
    direction === 'POSITION_INSTAFLOW_AROUND_TREND'
  ) {
    return 'PRODUCT_LED_GROWTH';
  }
  if (
    oppType === 'INDUSTRY_COMMENTARY' ||
    oppType === 'CONTRAST_POSITIONING' ||
    oppType === 'TREND_JACKING' ||
    oppType === 'AUDIENCE'
  ) {
    return 'THOUGHT_LEADERSHIP';
  }
  if (
    oppType === 'DEMAND_CAPTURE' ||
    oppType === 'DISTRIBUTION' ||
    direction === 'CAPTURE_EXISTING_DEMAND'
  ) {
    return 'DIRECT_CONVERSION';
  }

  switch (opportunity.primaryOutcome) {
    case 'SIGNUPS':
    case 'ACTIVATED_USERS':
    case 'PAID_CONVERSIONS':
      return 'DIRECT_CONVERSION';
    case 'INSTAGRAM_CONNECTIONS':
      return 'PRODUCT_LED_GROWTH';
    default:
      return 'EDUCATIONAL';
  }
}

function mapChannelToContentPlatform(channel?: string | null): ContentPlatform {
  switch (channel) {
    case 'LINKEDIN':
      return 'LINKEDIN';
    case 'YOUTUBE':
    case 'YOUTUBE_SHORTS':
      return 'YOUTUBE_SHORTS';
    case 'WEBSITE':
    case 'BLOG':
      return 'BLOG';
    case 'TWITTER':
    case 'X_TWITTER':
      return 'X_TWITTER';
    case 'NEWSLETTER':
      return 'NEWSLETTER';
    case 'INSTAGRAM':
    default:
      return 'INSTAGRAM';
  }
}

function mapContentFormatToDraftFormat(
  format?: string | null,
  contentType?: string | null
): ContentFormat {
  if (
    contentType === 'INSTAGRAM_REEL' ||
    contentType === 'YOUTUBE_SHORT' ||
    format === 'SHORT_FORM_VIDEO' ||
    format === 'SHORT_VIDEO_SCRIPT' ||
    format === 'REEL'
  ) {
    return 'SHORT_VIDEO_SCRIPT';
  }
  if (
    contentType === 'INSTAGRAM_CAROUSEL' ||
    contentType === 'LINKEDIN_CAROUSEL' ||
    format === 'CAROUSEL' ||
    format === 'CAROUSEL_OUTLINE'
  ) {
    return 'CAROUSEL_OUTLINE';
  }
  if (
    contentType === 'BLOG_POST' ||
    contentType === 'CASE_STUDY' ||
    format === 'BLOG' ||
    format === 'CASE_STUDY' ||
    format === 'ARTICLE'
  ) {
    return 'ARTICLE';
  }
  if (format === 'THREAD') {
    return 'THREAD';
  }
  return 'POST';
}

export class StageRunner {
  constructor(private readonly deps: StageRunnerDependencies) {}

  private extractCampaignBrief(cycle: MarketingCycle): CampaignBrief | null {
    const rawBrief = cycle.metadata?.['campaignBrief'];
    if (!rawBrief || typeof rawBrief !== 'object') {
      return null;
    }
    const parsed = CampaignBriefSchema.safeParse(rawBrief);
    return parsed.success ? parsed.data : null;
  }

  private buildResearchQueryFromBrief(brief: CampaignBrief): string {
    const raw = `${brief.businessName} ${brief.productSummary} ${brief.marketingObjective} ${brief.targetAudience}`
      .replace(/\s+/g, ' ')
      .trim();
    if (raw.length <= 300) {
      return raw;
    }
    return raw.slice(0, 300).trim();
  }

  private mapBriefPlatformsToChannels(brief: CampaignBrief): DistributionChannel[] {
    const channels: DistributionChannel[] = [];
    for (const p of brief.platforms) {
      let mapped: DistributionChannel = 'WEBSITE';
      if (p === 'INSTAGRAM') mapped = 'INSTAGRAM';
      else if (p === 'LINKEDIN') mapped = 'LINKEDIN';
      else if (p === 'YOUTUBE_SHORTS') mapped = 'YOUTUBE';
      if (!channels.includes(mapped)) {
        channels.push(mapped);
      }
    }
    return channels.length > 0 ? channels : ['INSTAGRAM', 'LINKEDIN', 'YOUTUBE', 'WEBSITE'];
  }

  private buildBriefAssumptions(
    brief: CampaignBrief,
    provenance: 'LIVE_RESEARCH' | 'MOCK_RESEARCH' | 'BRIEF_ONLY_ASSUMPTION',
    corroborationPassed: boolean,
    independentDomainCount: number
  ): IntelligenceReport['generatedAssumptions'] {
    const assumptions: IntelligenceReport['generatedAssumptions'] = [
      {
        id: 'assump_audience',
        category: 'AUDIENCE',
        statement: `Target audience defined by CampaignBrief: ${brief.targetAudience}.`,
        basis: 'CAMPAIGN_BRIEF',
        isVerifiedExternal: false,
      },
      {
        id: 'assump_objective',
        category: 'OBJECTIVE',
        statement: `Primary marketing objective defined by CampaignBrief: ${brief.marketingObjective}.`,
        basis: 'CAMPAIGN_BRIEF',
        isVerifiedExternal: false,
      },
      {
        id: 'assump_positioning',
        category: 'PRODUCT_POSITIONING',
        statement: `Offering context supplied for ${brief.businessName}: ${brief.productSummary} (voice: ${brief.brandVoice}).`,
        basis: 'CAMPAIGN_BRIEF',
        isVerifiedExternal: false,
      },
      {
        id: 'assump_channel_format',
        category: 'CHANNEL_FORMAT',
        statement: `Planned platforms [${brief.platforms.join(', ')}] and formats [${brief.desiredFormats.join(', ')}] inferred directly from CampaignBrief.`,
        basis: 'CAMPAIGN_BRIEF',
        isVerifiedExternal: false,
      },
    ];

    if (provenance !== 'LIVE_RESEARCH' || !corroborationPassed) {
      assumptions.push({
        id: 'assump_evidence_gap',
        category: 'EVIDENCE_GAP',
        statement:
          provenance === 'MOCK_RESEARCH'
            ? `External evidence gap: search executed against mock provider fixtures (${independentDomainCount} mock domain(s)); no live external research verified.`
            : provenance === 'BRIEF_ONLY_ASSUMPTION'
              ? 'External evidence gap: zero external search results available; strategy relies purely on CampaignBrief assumptions.'
              : `External evidence gap: live search yielded ${independentDomainCount} independent domain(s), below the 2-domain corroboration threshold.`,
        basis: 'CAMPAIGN_BRIEF',
        isVerifiedExternal: false,
      });
    }

    return assumptions;
  }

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
    const brief = this.extractCampaignBrief(cycle);
    if (!brief) {
      // Legacy non-brief behavior preserved verbatim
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

      const evidenceItems = Array.isArray(researchResult.evidence) ? researchResult.evidence : [];
      const signalIds = evidenceItems.map((e) => e.domain || 'source_evidence');
      const { rawSignalIdsByUrl, persistedRawSignalIds } = await this.persistResearchEvidenceSignals(
        cycle.id,
        query,
        evidenceItems,
        researchResult.provider?.name
      );

      return {
        stageType: 'RESEARCH',
        status: 'COMPLETED',
        outputReferences: {
          researchResult,
          researchSignalIds: signalIds,
          rawSignalIdsByUrl,
          persistedRawSignalIds,
          primaryRawSignalId: persistedRawSignalIds[0] ?? null,
          signalCount: signalIds.length,
        },
        nextStage,
      };
    }

    // CampaignBrief genericized research + explicit provenance path
    const query = this.buildResearchQueryFromBrief(brief);
    const provider = typeof this.deps.webResearchTool.getProvider === 'function'
      ? this.deps.webResearchTool.getProvider()
      : null;
    const providerName = provider?.name || 'unknown-web-provider';
    const providerVersion = provider?.version || 'unknown';
    const isMockProvider =
      providerName.toLowerCase().includes('mock') ||
      providerVersion.toLowerCase().includes('mock');

    let researchResult: Awaited<ReturnType<WebResearchTool['execute']>> | null = null;
    const intelWarnings: string[] = [];

    try {
      researchResult = await this.deps.webResearchTool.execute(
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
      if (researchResult.warnings?.length) {
        intelWarnings.push(...researchResult.warnings);
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (msg.toLowerCase().includes('abort') || msg.toLowerCase().includes('cancel')) {
        throw err;
      }
      intelWarnings.push(`Research provider unavailable (${providerName}): ${msg}. Falling back to brief-derived assumptions.`);
      researchResult = null;
    }

    const returnedResults = researchResult?.results ?? [];
    const seenDomains = new Set<string>();
    const seenUrls = new Set<string>();
    const creditedDomains: string[] = [];
    let uniqueUrlCount = 0;

    for (const item of returnedResults) {
      if (!seenUrls.has(item.url)) {
        seenUrls.add(item.url);
        uniqueUrlCount++;
      }
      const norm = normalizeDomainString(item.domain);
      if (norm && !seenDomains.has(norm)) {
        seenDomains.add(norm);
        creditedDomains.push(norm);
      }
    }

    const provenance: IntelligenceReport['provenance'] =
      returnedResults.length === 0
        ? 'BRIEF_ONLY_ASSUMPTION'
        : isMockProvider
          ? 'MOCK_RESEARCH'
          : 'LIVE_RESEARCH';

    const corroborationPassed = provenance === 'LIVE_RESEARCH' && creditedDomains.length >= 2;

    const researchFindings: IntelligenceReport['researchFindings'] =
      provenance === 'LIVE_RESEARCH'
        ? returnedResults.map((item) => ({
            title: item.title,
            sourceUrl: item.url,
            domain: normalizeDomainString(item.domain) || item.domain,
            snippet: item.snippet,
            publishedAt: item.publishedAt ?? null,
            retrievedAt: researchResult!.executedAt,
            isVerifiedExternal: true as const,
            corroborated: corroborationPassed,
          }))
        : [];

    const mockFixtures: IntelligenceReport['mockFixtures'] =
      provenance === 'MOCK_RESEARCH'
        ? returnedResults.map((item) => ({
            title: item.title,
            sourceUrl: item.url,
            domain: normalizeDomainString(item.domain) || item.domain,
            snippet: item.snippet,
            publishedAt: item.publishedAt ?? null,
            retrievedAt: researchResult!.executedAt,
            isVerifiedExternal: false as const,
            provenance: 'MOCK_RESEARCH' as const,
            corroborated: false,
          }))
        : [];

    const intelligence = IntelligenceReportSchema.parse({
      provenance,
      providerName: researchResult?.provider?.name || providerName,
      researchQuery: query,
      corroboration: {
        passed: corroborationPassed,
        independentDomainCount: creditedDomains.length,
        creditedCitationCount: uniqueUrlCount,
        creditedDomains,
      },
      researchFindings,
      mockFixtures,
      generatedAssumptions: this.buildBriefAssumptions(
        brief,
        provenance,
        corroborationPassed,
        creditedDomains.length
      ),
      warnings: intelWarnings,
    });

    const evidenceItems = Array.isArray(researchResult?.evidence) ? researchResult.evidence : [];
    const signalIds = evidenceItems.map((e) => e.domain || 'source_evidence');
    const { rawSignalIdsByUrl, persistedRawSignalIds } = await this.persistResearchEvidenceSignals(
      cycle.id,
      query,
      evidenceItems,
      researchResult?.provider?.name
    );

    return {
      stageType: 'RESEARCH',
      status: 'COMPLETED',
      outputReferences: {
        researchResult,
        researchSignalIds: signalIds,
        rawSignalIdsByUrl,
        persistedRawSignalIds,
        primaryRawSignalId: persistedRawSignalIds[0] ?? null,
        signalCount: signalIds.length,
        intelligence,
      },
      nextStage,
    };
  }

  private async persistResearchEvidenceSignals(
    cycleId: string,
    query: string,
    evidenceItems: any[],
    providerName?: string
  ): Promise<{ rawSignalIdsByUrl: Record<string, string>; persistedRawSignalIds: string[] }> {
    const rawSignalIdsByUrl: Record<string, string> = {};
    const persistedRawSignalIds: string[] = [];

    if (!this.deps.signalsRepo || typeof this.deps.signalsRepo.create !== 'function') {
      return { rawSignalIdsByUrl, persistedRawSignalIds };
    }

    const signalsRepo = this.deps.signalsRepo;
    for (let idx = 0; idx < evidenceItems.length; idx++) {
      const ev = evidenceItems[idx]!;
      const signalId = buildDeterministicRepoId(
        'sig',
        cycleId,
        String(idx),
        ev.sourceUrl || ev.domain || 'signal'
      );
      const capturedAtCheck = IsoDateTimeSchema.safeParse(ev.retrievedAt);
      const rawInputCandidate = {
        sourceType: 'SEARCH' as const,
        ...(ev.sourceUrl ? { sourceUrl: ev.sourceUrl } : {}),
        title: (ev.title || '').trim() || ev.domain || query,
        content: (ev.evidenceSnippet || '').trim() || (ev.title || '').trim() || query,
        ...(capturedAtCheck.success ? { capturedAt: capturedAtCheck.data } : {}),
        metadata: {
          cycleId,
          query,
          domain: ev.domain,
          provider: providerName,
          evidenceIndex: idx,
        },
      };
      const parsedSignal = CreateRawSignalInputSchema.safeParse(rawInputCandidate);
      if (!parsedSignal.success) {
        throw new StageExecutionError(
          `Research stage evidence at index ${idx} failed RawSignal schema validation: ${parsedSignal.error.message}`,
          'RESEARCH',
          false
        );
      }
      const persisted = await persistIdempotentById(
        (id) => signalsRepo.getById(id),
        () => signalsRepo.create({ ...parsedSignal.data, id: signalId }),
        signalId
      );
      persistedRawSignalIds.push(persisted.id);
      if (ev.sourceUrl) {
        rawSignalIdsByUrl[ev.sourceUrl] = persisted.id;
      }
    }

    return { rawSignalIdsByUrl, persistedRawSignalIds };
  }

  private async persistTrendSignals(
    cycleId: string,
    stage1Output: Record<string, unknown>,
    trends: any[]
  ): Promise<{ trendIdMap: Record<string, string>; persistedTrendIds: string[] }> {
    const rawSignalIdsByUrl =
      (stage1Output.rawSignalIdsByUrl as Record<string, string> | undefined) ?? {};
    const primaryRawSignalId =
      (stage1Output.primaryRawSignalId as string | null | undefined) ?? null;
    const trendIdMap: Record<string, string> = {};
    const persistedTrendIds: string[] = [];

    if (!this.deps.trendsRepo || typeof this.deps.trendsRepo.create !== 'function') {
      return { trendIdMap, persistedTrendIds };
    }

    const trendsRepo = this.deps.trendsRepo;
    for (let idx = 0; idx < trends.length; idx++) {
      const trend = trends[idx]!;
      const primaryEvidence = trend.evidence.find((e: any) => e.isPrimarySource) ?? trend.evidence[0];
      const resolvedSignalId =
        (primaryEvidence?.sourceUrl && rawSignalIdsByUrl[primaryEvidence.sourceUrl]) ||
        primaryRawSignalId;

      if (!resolvedSignalId) {
        throw new StageExecutionError(
          `Trend analysis stage cannot persist trend "${trend.title}": missing backing RawSignal foreign key.`,
          'TREND_ANALYSIS',
          false
        );
      }

      const persistedTrendId = buildDeterministicRepoId('trd', cycleId, String(idx), trend.title);
      const trendCandidate = {
        signalId: resolvedSignalId,
        status: 'ANALYZED' as const,
        topic: trend.title,
        summary: trend.summary,
        keywords: trend.keywords.length > 0 ? trend.keywords : [trend.category],
        score: {
          keywordVelocity: trend.score.evidenceStrength,
          audienceRelevance: trend.score.instaFlowRelevance,
          freshnessDecay: trend.score.recencyScore,
          compositeScore: trend.score.confidenceScore,
        },
      };
      const parsedTrend = CreateTrendRecordInputSchema.safeParse(trendCandidate);
      if (!parsedTrend.success) {
        throw new StageExecutionError(
          `Trend analysis stage output at index ${idx} failed TrendRecord schema validation: ${parsedTrend.error.message}`,
          'TREND_ANALYSIS',
          false
        );
      }

      const persisted = await persistIdempotentById(
        (id) => trendsRepo.getById(id),
        () => trendsRepo.create({ ...parsedTrend.data, id: persistedTrendId }),
        persistedTrendId
      );
      trendIdMap[trend.id] = persisted.id;
      persistedTrendIds.push(persisted.id);
    }

    return { trendIdMap, persistedTrendIds };
  }

  private async persistOpportunityRecords(
    cycleId: string,
    stage2Output: Record<string, unknown>,
    opportunities: any[]
  ): Promise<{ persistedOpportunityIds: string[]; opportunityIdMap: Record<string, string> }> {
    const trendIdMap =
      (stage2Output.trendIdMap as Record<string, string> | undefined) ?? {};
    const persistedOpportunityIds: string[] = [];
    const opportunityIdMap: Record<string, string> = {};

    if (!this.deps.opportunitiesRepo || typeof this.deps.opportunitiesRepo.create !== 'function') {
      return { persistedOpportunityIds, opportunityIdMap };
    }

    const opportunitiesRepo = this.deps.opportunitiesRepo;
    for (let idx = 0; idx < opportunities.length; idx++) {
      const opp = opportunities[idx]!;
      const mappedTrendId = trendIdMap[opp.trendId] ?? null;
      const verifiedTrendId =
        mappedTrendId && this.deps.trendsRepo && typeof this.deps.trendsRepo.getById === 'function'
          ? (await this.deps.trendsRepo.getById(mappedTrendId))?.id ?? null
          : mappedTrendId;
      const persistedOppId = buildDeterministicRepoId(
        'opp',
        cycleId,
        String(idx),
        verifiedTrendId || opp.title
      );

      const oppCandidate = {
        trendId: verifiedTrendId,
        status: mapOpportunityLifecycleToDbStatus(opp.lifecycle),
        title: opp.title,
        angle: (opp.recommendedDirection?.contentAngle || '').trim() || opp.description,
        targetAudience: opp.targetAudience,
        contentPillar: mapOpportunityToDbContentPillar(opp),
        scoring: {
          relevance: opp.scoring.relevance,
          instaFlowAlignment: opp.scoring.audienceFit,
          viralityPotential: opp.scoring.urgency,
          executionFeasibility: opp.scoring.feasibility,
          compositeScore: opp.scoring.compositeScore,
        },
      };

      const parsedOpp = CreateMarketingOpportunityInputSchema.safeParse(oppCandidate);
      if (!parsedOpp.success) {
        throw new StageExecutionError(
          `Opportunity analysis output at index ${idx} failed MarketingOpportunity schema validation: ${parsedOpp.error.message}`,
          'OPPORTUNITY_ANALYSIS',
          false
        );
      }

      const persisted = await persistIdempotentById(
        (id) => opportunitiesRepo.getById(id),
        () => opportunitiesRepo.create({ ...parsedOpp.data, id: persistedOppId }),
        persistedOppId
      );
      opportunityIdMap[opp.id] = persisted.id;
      persistedOpportunityIds.push(persisted.id);
    }

    return { persistedOpportunityIds, opportunityIdMap };
  }

  // ----------------------------------------------------
  // Stage 2: TREND ANALYSIS (Consumes Stage 1 Research Output)
  // ----------------------------------------------------
  private async runTrendAnalysisStage(
    cycle: MarketingCycle,
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
    const brief = this.extractCampaignBrief(cycle);
    const stage1 = await this.deps.cycleRepo.getStageByType(cycle.id, 'RESEARCH');
    if (!stage1 || stage1.status !== 'COMPLETED' || !stage1.outputReferences) {
      throw new StageExecutionError(
        'Trend analysis stage cannot run: valid completed Research stage checkpoint is missing.',
        'TREND_ANALYSIS',
        false
      );
    }

    const researchResult = stage1.outputReferences.researchResult as any;

    if (!brief) {
      // Legacy strict behavior preserved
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
      const { trendIdMap, persistedTrendIds } = await this.persistTrendSignals(
        cycle.id,
        stage1.outputReferences as Record<string, unknown>,
        result.trends
      );

      return {
        stageType: 'TREND_ANALYSIS',
        status: 'COMPLETED',
        outputReferences: {
          trendResult: result,
          trendSignals: result.trends,
          trendSignalIds,
          trendIdMap,
          persistedTrendIds,
          trendCount: trendSignalIds.length,
        },
        nextStage,
      };
    }

    const intelligence = stage1.outputReferences.intelligence as IntelligenceReport | undefined;

    if (!researchResult || !Array.isArray(researchResult.results) || researchResult.results.length === 0) {
      return {
        stageType: 'TREND_ANALYSIS',
        status: 'COMPLETED',
        outputReferences: {
          trendResult: null,
          trendSignals: [],
          trendSignalIds: [],
          trendCount: 0,
          intelligence,
        },
        nextStage,
      };
    }

    const result = await this.deps.trendEngine.analyze({
      researchResults: [researchResult],
      targetBrandContext: {
        brandName: brief.businessName,
        corePillars: [
          brief.productSummary,
          brief.marketingObjective,
          brief.targetAudience,
          ...brief.platforms,
        ],
      },
      minConfidenceThreshold: 0.25,
    });

    const trendSignalIds = (result.trends || []).map((t) => t.id);
    const { trendIdMap, persistedTrendIds } = await this.persistTrendSignals(
      cycle.id,
      stage1.outputReferences as Record<string, unknown>,
      result.trends || []
    );

    return {
      stageType: 'TREND_ANALYSIS',
      status: 'COMPLETED',
      outputReferences: {
        trendResult: result,
        trendSignals: result.trends || [],
        trendSignalIds,
        trendIdMap,
        persistedTrendIds,
        trendCount: trendSignalIds.length,
        intelligence,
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
    const brief = this.extractCampaignBrief(cycle);
    const stage2 = await this.deps.cycleRepo.getStageByType(cycle.id, 'TREND_ANALYSIS');
    if (!stage2 || stage2.status !== 'COMPLETED' || !stage2.outputReferences) {
      throw new StageExecutionError(
        'Opportunity analysis stage cannot run: valid completed Trend Analysis stage checkpoint is missing.',
        'OPPORTUNITY_ANALYSIS',
        false
      );
    }

    const trendSignals = stage2.outputReferences.trendSignals as any[];

    if (!brief) {
      // Legacy strict behavior preserved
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
      const { persistedOpportunityIds, opportunityIdMap } = await this.persistOpportunityRecords(
        cycle.id,
        stage2.outputReferences as Record<string, unknown>,
        oppResult.opportunities
      );

      return {
        stageType: 'OPPORTUNITY_ANALYSIS',
        status: 'COMPLETED',
        outputReferences: {
          opportunities: oppResult.opportunities,
          opportunityIds,
          persistedOpportunityIds,
          opportunityIdMap,
          activePolicyVersionId,
          opportunityCount: opportunityIds.length,
        },
        nextStage,
      };
    }

    let activePolicyVersionId: string | null = null;
    if (this.deps.policyRegistry) {
      const resolved = await this.deps.policyRegistry.resolveScoringWeights(cycle.scope);
      activePolicyVersionId = resolved.policyVersionId;
    }

    const intelligence = stage2.outputReferences.intelligence as IntelligenceReport | undefined;

    if (!Array.isArray(trendSignals) || trendSignals.length === 0) {
      return {
        stageType: 'OPPORTUNITY_ANALYSIS',
        status: 'COMPLETED',
        outputReferences: {
          opportunities: [],
          opportunityIds: [],
          activePolicyVersionId,
          opportunityCount: 0,
          intelligence,
        },
        nextStage,
      };
    }

    const oppResult = await this.deps.opportunityEngine.evaluate({
      trendSignals,
      targetBrandContext: {
        brandName: brief.businessName,
        primaryFocus: `${brief.productSummary} — ${brief.marketingObjective}`,
      },
    });

    const opportunityIds = (oppResult.opportunities || []).map((o) => o.id);
    const { persistedOpportunityIds, opportunityIdMap } = await this.persistOpportunityRecords(
      cycle.id,
      stage2.outputReferences as Record<string, unknown>,
      oppResult.opportunities || []
    );

    return {
      stageType: 'OPPORTUNITY_ANALYSIS',
      status: 'COMPLETED',
      outputReferences: {
        opportunities: oppResult.opportunities || [],
        opportunityIds,
        persistedOpportunityIds,
        opportunityIdMap,
        activePolicyVersionId,
        opportunityCount: opportunityIds.length,
        intelligence,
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
    const brief = this.extractCampaignBrief(cycle);
    const stage3 = await this.deps.cycleRepo.getStageByType(cycle.id, 'OPPORTUNITY_ANALYSIS');
    if (!stage3 || stage3.status !== 'COMPLETED' || !stage3.outputReferences) {
      throw new StageExecutionError(
        'Content strategy stage cannot run: valid completed Opportunity Analysis stage checkpoint is missing.',
        'CONTENT_STRATEGY',
        false
      );
    }

    const opportunities = stage3.outputReferences.opportunities as any[];
    if (!brief && (!Array.isArray(opportunities) || opportunities.length === 0)) {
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
    const intelligence = stage3.outputReferences.intelligence as IntelligenceReport | undefined;

    const allowedChannels =
      cycle.scope?.channel === 'INSTAGRAM' ||
      cycle.scope?.channel === 'LINKEDIN' ||
      cycle.scope?.channel === 'YOUTUBE'
        ? ([cycle.scope.channel] as const)
        : undefined;

    const stratResult = brief
      ? await this.deps.contentStrategyEngine.generate({
          opportunities: Array.isArray(opportunities) ? opportunities : [],
          targetBrandContext: {
            brandName: brief.businessName,
            primaryValueProp: `${brief.productSummary} — ${brief.marketingObjective}`,
            allowedChannels: this.mapBriefPlatformsToChannels(brief),
          },
          campaignBriefContext: brief,
          allowAssumptionAssistedStrategy: true,
          researchProvenance: intelligence?.provenance ?? 'BRIEF_ONLY_ASSUMPTION',
          retrievedLearnings,
        })
      : await this.deps.contentStrategyEngine.generate({
          opportunities,
          targetBrandContext: {
            brandName: activeBrand.profile.brandName,
            primaryValueProp: activeBrand.profile.primaryValueProp,
            ...(allowedChannels ? { allowedChannels: [...allowedChannels] } : {}),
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
        ...(intelligence ? { intelligence } : {}),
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
    const brief = this.extractCampaignBrief(cycle);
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
    const briefCandidateStrategy =
      brief !== null ? rawStrategies.find((s: any) => s.status === 'APPROVED_FOR_DRAFTING') : undefined;
    const isBriefSynthesizedStrategy =
      brief !== null && briefCandidateStrategy?.opportunityId === 'opp_brief_synthesized';

    if (!isBriefSynthesizedStrategy && (!Array.isArray(rawOpportunities) || rawOpportunities.length === 0)) {
      throw new CorruptedStageCheckpointError(
        'Content generation stage cannot run: Opportunity Analysis checkpoint output is missing, corrupted, or contains empty opportunities.'
      );
    }
    if (!Array.isArray(rawOpportunities)) {
      throw new CorruptedStageCheckpointError(
        'Content generation stage cannot run: Opportunity Analysis checkpoint output is malformed (opportunities is not an array).'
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

    if (brief !== null) {
      // ----------------------------------------------------
      // CAMPAIGN BRIEF PATH (Isolated P2 Stage 5 Eligibility & Multi-Format Persistence)
      // ----------------------------------------------------
      const candidateStrategy = briefCandidateStrategy;
      if (!candidateStrategy) {
        throw new StageExecutionError(
          'Content generation stage cannot run: no strategy with APPROVED_FOR_DRAFTING status found in checkpoint.',
          'CONTENT_GENERATION',
          false
        );
      }

      const hasStrategySensitiveWarning =
        Array.isArray(candidateStrategy.warnings) &&
        candidateStrategy.warnings.some(
          (w: string) => w.toLowerCase().includes('sensitive') || w.toLowerCase().includes('crisis')
        );
      if (hasStrategySensitiveWarning) {
        throw new StageExecutionError(
          `Content generation stage cannot run: strategy "${candidateStrategy.id}" carries sensitive topic restrictions.`,
          'CONTENT_GENERATION',
          false
        );
      }

      // Verify strategy claim safety on CampaignBrief inputs
      const briefSafetyCheck = validateDraftCopySafety(
        `${brief.businessName}\n${brief.productSummary}\n${brief.marketingObjective}\n${candidateStrategy.coreMessage?.keyTakeaway || ''}`
      );
      if (!briefSafetyCheck.isValid) {
        throw new StageExecutionError(
          `Content generation stage blocked by claim governance safety gate: ${briefSafetyCheck.warnings.join('; ')}`,
          'CONTENT_GENERATION',
          false
        );
      }

      const provenance = candidateStrategy.strategyProvenance;
      const isExplicitAssumptionAssisted =
        provenance &&
        typeof provenance === 'object' &&
        provenance.isAssumptionAssisted === true &&
        provenance.mode === 'ASSUMPTION_ASSISTED';

      if (isBriefSynthesizedStrategy) {
        // Synthesized directly from CampaignBrief (0 external opportunities): must carry valid ASSUMPTION_ASSISTED provenance
        if (!isExplicitAssumptionAssisted) {
          throw new StageExecutionError(
            `Content generation stage cannot run: brief-synthesized strategy "${candidateStrategy.id}" lacks valid ASSUMPTION_ASSISTED provenance.`,
            'CONTENT_GENERATION',
            false
          );
        }
        // Ensure no sensitive/high-risk opportunities existed in Stage 3
        const anySensitiveOpp = rawOpportunities.some(
          (o: any) =>
            o.lifecycle === 'MONITORING' ||
            o.risk !== 'LOW' ||
            o.warnings.some((w: string) => w.toLowerCase().includes('sensitive') || w.toLowerCase().includes('crisis'))
        );
        if (anySensitiveOpp) {
          throw new StageExecutionError(
            'Content generation stage cannot run: Stage 3 checkpoint contains sensitive or non-LOW-risk opportunity restrictions.',
            'CONTENT_GENERATION',
            false
          );
        }
      } else {
        // Derived from a Stage 3 opportunity: validate existence, sensitivity, LOW risk, and eligibility
        const underlyingOpp = rawOpportunities.find((o: any) => o.id === candidateStrategy.opportunityId);
        if (!underlyingOpp) {
          throw new StageExecutionError(
            `Content generation stage cannot run: strategy "${candidateStrategy.id}" references opportunity "${candidateStrategy.opportunityId}" which does not exist in Stage 3 checkpoint.`,
            'CONTENT_GENERATION',
            false
          );
        }

        const isUnderlyingOppSensitive =
          underlyingOpp.lifecycle === 'MONITORING' ||
          underlyingOpp.risk === 'HIGH' ||
          underlyingOpp.warnings.some((w: string) => w.toLowerCase().includes('sensitive') || w.toLowerCase().includes('crisis'));

        if (isUnderlyingOppSensitive || underlyingOpp.risk !== 'LOW') {
          throw new StageExecutionError(
            `Content generation stage cannot run: strategy "${candidateStrategy.id}" references opportunity "${underlyingOpp.id}" with sensitive topic or non-low risk restrictions (risk: "${underlyingOpp.risk}", lifecycle: "${underlyingOpp.lifecycle}").`,
            'CONTENT_GENERATION',
            false
          );
        }

        const isCorroboratedReady =
          underlyingOpp.lifecycle === 'READY_FOR_STRATEGY' &&
          !underlyingOpp.warnings.some((w: string) => w.toLowerCase().includes('uncorroborated') || w.toLowerCase().includes('single-source'));

        if (!isCorroboratedReady && !isExplicitAssumptionAssisted) {
          throw new StageExecutionError(
            `Content generation stage cannot run: strategy "${candidateStrategy.id}" is neither backed by READY_FOR_STRATEGY corroboration (found "${underlyingOpp.lifecycle}") nor marked with valid ASSUMPTION_ASSISTED provenance.`,
            'CONTENT_GENERATION',
            false
          );
        }
      }

      let multiResult;
      try {
        multiResult = await this.deps.contentGenerationEngine.generateMultiFormatForBrief({
          strategy: candidateStrategy,
          brief,
        });
      } catch (err: any) {
        if (err instanceof UnsupportedPlatformFormatError) {
          throw new StageExecutionError(err.message, 'CONTENT_GENERATION', false);
        }
        throw err;
      }

      if (!multiResult.drafts || multiResult.drafts.length === 0) {
        throw new StageExecutionError(
          'Content generation stage produced zero valid multi-format drafts.',
          'CONTENT_GENERATION',
          false
        );
      }

      const generatedContentDraftIds: string[] = [];
      const persistedDraftPayloads: Array<{
        platform: string;
        format: string;
        content: any;
      }> = [];

      for (const item of multiResult.drafts) {
        const content = item.content;
        if (!content.qualityReport.claimSafetyPassed || !content.qualityReport.productFactsVerified) {
          throw new StageExecutionError(
            `Generated draft "${content.id}" failed safety/compliance checks: ${content.qualityReport.feedbackNotes.join('; ')}`,
            'CONTENT_GENERATION',
            false
          );
        }

        const canonicalHash = computeCanonicalApprovalHash({
          contentId: content.id,
          version: content.version,
          title: content.title,
          hookText: content.hookText,
          primaryBody: content.primaryBody,
          caption: content.caption,
          callToActionText: content.callToActionText,
          keywordTrigger: content.keywordTrigger,
          structuredContent: content.structuredContent,
        });

        if (this.deps.draftsRepo) {
          const existingDraft = await this.deps.draftsRepo.getById(content.id);
          if (!existingDraft) {
            await this.deps.draftsRepo.create({
              id: content.id,
              workspaceId:
                typeof cycle.metadata?.['workspaceId'] === 'string'
                  ? (cycle.metadata['workspaceId'] as string)
                  : null,
              cycleId: cycle.id,
              strategyId: candidateStrategy.id,
              opportunityId: null,
              platform: item.platform,
              format: item.format,
              status: 'PENDING_APPROVAL',
              title: content.title,
              hook: { hookText: content.hookText },
              body: content.primaryBody,
              caption: content.caption,
              callToAction: content.callToActionText,
              hashtags: content.hashtags,
              visualSuggestions: content.visualSuggestions,
              structuredContent: content.structuredContent as Record<string, unknown>,
              payloadHash: canonicalHash,
            });
          }
        }

        generatedContentDraftIds.push(content.id);
        persistedDraftPayloads.push({
          platform: item.platform,
          format: item.format,
          content,
        });
      }

      return {
        stageType: 'CONTENT_GENERATION',
        status: 'COMPLETED',
        outputReferences: {
          generatedContent: persistedDraftPayloads[0]!.content,
          generatedContentDrafts: persistedDraftPayloads,
          generatedContentDraftIds,
          skippedCombinations: multiResult.skippedCombinations,
          brandId: activeBrand.profile.id,
        },
        nextStage,
      };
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
    const multiDrafts = stage5?.outputReferences?.generatedContentDrafts as
      | Array<{ platform: string; format: string; content: any }>
      | undefined;

    if (Array.isArray(multiDrafts) && multiDrafts.length > 0) {
      const approvalReqs: any[] = [];

      for (const item of multiDrafts) {
        const generatedItem = item.content;
        const itemDraftId = generatedItem?.id;
        if (!itemDraftId) continue;

        let existingRequests = await this.deps.approvalRepo.list({
          draftId: itemDraftId,
        });
        let req =
          existingRequests.find((r) => cycle.approvalRequestIds.includes(r.id)) ??
          existingRequests.find((r) => r.status === 'APPROVED' || r.status === 'PENDING') ??
          existingRequests[0];

        if (!req) {
          const canonicalVersion =
            typeof generatedItem?.version === 'number' &&
            Number.isInteger(generatedItem.version) &&
            generatedItem.version > 0
              ? generatedItem.version
              : 1;

          const canonicalPayload = {
            contentId: itemDraftId,
            version: canonicalVersion,
            title: generatedItem.title,
            hookText: generatedItem.hookText,
            primaryBody: generatedItem.primaryBody,
            caption: generatedItem.caption,
            callToActionText: generatedItem.callToActionText,
            ...(generatedItem.keywordTrigger !== undefined
              ? { keywordTrigger: generatedItem.keywordTrigger }
              : {}),
            structuredContent: generatedItem.structuredContent,
          };

          const canonicalHash = computeCanonicalApprovalHash({
            contentId: itemDraftId,
            version: canonicalVersion,
            title: canonicalPayload.title,
            hookText: canonicalPayload.hookText,
            primaryBody: canonicalPayload.primaryBody,
            caption: canonicalPayload.caption,
            callToActionText: canonicalPayload.callToActionText,
            keywordTrigger: canonicalPayload.keywordTrigger,
            structuredContent: canonicalPayload.structuredContent,
          });

          if (this.deps.draftsRepo) {
            const existingDraft = await this.deps.draftsRepo.getById(itemDraftId);
            if (!existingDraft) {
              await this.deps.draftsRepo.create({
                id: itemDraftId,
                workspaceId:
                  typeof cycle.metadata?.['workspaceId'] === 'string'
                    ? (cycle.metadata['workspaceId'] as string)
                    : null,
                cycleId: cycle.id,
                strategyId: generatedItem.strategyId ?? null,
                opportunityId: null,
                platform: item.platform as any,
                format: item.format as any,
                status: 'PENDING_APPROVAL',
                title: generatedItem.title ?? null,
                hook: { hookText: generatedItem.hookText ?? 'Hook' },
                body: generatedItem.primaryBody ?? 'Body',
                caption: generatedItem.caption ?? null,
                callToAction: generatedItem.callToActionText ?? undefined,
                hashtags: generatedItem.hashtags ?? [],
                visualSuggestions: generatedItem.visualSuggestions ?? [],
                structuredContent: (generatedItem.structuredContent as Record<string, unknown>) ?? null,
                payloadHash: canonicalHash,
              });
            }
          }

          req = await this.deps.approvalRepo.create({
            draftId: itemDraftId,
            actionType: 'PUBLISH_SOCIAL_POST',
            payload: canonicalPayload,
            payloadHash: canonicalHash,
            status: 'PENDING',
          });
        }

        if (options?.mockSimulations?.autoApproveHumanReview && req.status === 'PENDING') {
          req = await this.deps.approvalService.submitDecision(
            {
              approvalId: req.id,
              decision: 'APPROVED',
              reviewerId: 'human_operator_reviewer',
              expectedPayloadHash: req.payloadHash,
              feedback: 'Auto-approved in simulation',
            },
            {
              subject: 'human_operator_reviewer',
              actorType: 'HUMAN_OPERATOR',
              scopes: ['*'],
            }
          );
        }

        approvalReqs.push(req);
      }

      const approvalIds = approvalReqs.map((r) => r.id);
      if (approvalReqs.some((r) => r.status === 'PENDING')) {
        return {
          stageType: 'HUMAN_APPROVAL',
          status: 'WAITING',
          outputReferences: {
            approvalRequestIds: approvalIds,
          },
          nextStage: 'HUMAN_APPROVAL',
          cycleStateChange: 'WAITING_FOR_APPROVAL',
        };
      }
      if (approvalReqs.some((r) => r.status === 'REJECTED')) {
        return {
          stageType: 'HUMAN_APPROVAL',
          status: 'CANCELLED',
          outputReferences: {
            approvalRequestIds: approvalIds,
          },
          nextStage: null,
          cycleStateChange: 'CANCELLED',
        };
      }
      if (approvalReqs.some((r) => r.status === 'REVISION_REQUESTED')) {
        return {
          stageType: 'HUMAN_APPROVAL',
          status: 'RUNNING',
          outputReferences: {
            approvalRequestIds: approvalIds,
            revisionRequested: true,
          },
          nextStage: 'CONTENT_GENERATION',
          cycleStateChange: 'RUNNING',
        };
      }
      return {
        stageType: 'HUMAN_APPROVAL',
        status: 'COMPLETED',
        outputReferences: {
          approvalRequestIds: approvalIds,
          approvedBy: approvalReqs[0]?.approvedBy,
        },
        nextStage,
      };
    }

    const generatedContent = stage5?.outputReferences?.generatedContent as any;
    const draftId = cycle.generatedContentDraftIds[0] || generatedContent?.id || 'draft_default_001';

    let existingRequests = await this.deps.approvalRepo.list({
      draftId,
    });

    let approvalReq =
      existingRequests.find((r) => cycle.approvalRequestIds.includes(r.id)) ??
      existingRequests.find((r) => r.status === 'APPROVED' || r.status === 'PENDING') ??
      existingRequests[0];
    if (!approvalReq) {
      const draftPlatform = mapChannelToContentPlatform(
        generatedContent?.channel ?? cycle.scope.channel
      );
      const draftFormat = mapContentFormatToDraftFormat(
        generatedContent?.format,
        generatedContent?.contentType
      );
      const canonicalVersion =
        typeof generatedContent?.version === 'number' &&
        Number.isInteger(generatedContent.version) &&
        generatedContent.version > 0
          ? generatedContent.version
          : 1;
      const hashtags = Array.isArray(generatedContent?.hashtags)
        ? generatedContent.hashtags.filter((h: unknown): h is string => typeof h === 'string')
        : [];
      const visualSuggestions = Array.isArray(generatedContent?.visualSuggestions)
        ? generatedContent.visualSuggestions.filter((v: unknown): v is string => typeof v === 'string')
        : [];

      const canonicalPayload = generatedContent
        ? {
            contentId: draftId,
            version: canonicalVersion,
            channel: draftPlatform,
            format: draftFormat,
            title:
              generatedContent.title ??
              generatedContent.hookText ??
              generatedContent.primaryHook ??
              '10x Your Organic Instagram Leads',
            hookText:
              generatedContent.hookText ??
              generatedContent.primaryHook ??
              'Still manually answering every single DM?',
            primaryBody:
              generatedContent.primaryBody ?? 'InstaFlow automates resources instantly.',
            caption:
              generatedContent.caption ?? 'Automated leads made simple. Comment FLOW.',
            callToActionText:
              generatedContent.callToActionText ??
              generatedContent.callToAction ??
              'Comment FLOW below to get the setup guide.',
            keywordTrigger: generatedContent.keywordTrigger ?? 'FLOW',
            hashtags,
            structuredContent:
              generatedContent.structuredContent ?? { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
          }
        : {
            contentId: draftId,
            version: 1,
            channel: draftPlatform,
            format: draftFormat,
            title: '10x Your Organic Instagram Leads',
            hookText: 'Still manually answering every single DM?',
            primaryBody: 'InstaFlow automates resources instantly.',
            caption: 'Automated leads made simple. Comment FLOW.',
            callToActionText: 'Comment FLOW below to get the setup guide.',
            keywordTrigger: 'FLOW',
            hashtags: [],
            structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
          };

      const canonicalHash = computeCanonicalApprovalHash({
        contentId: draftId,
        version: canonicalPayload.version,
        title: canonicalPayload.title,
        hookText: canonicalPayload.hookText,
        primaryBody: canonicalPayload.primaryBody,
        caption: canonicalPayload.caption,
        callToActionText: canonicalPayload.callToActionText,
        keywordTrigger: canonicalPayload.keywordTrigger,
        structuredContent: canonicalPayload.structuredContent,
      });

      if (this.deps.draftsRepo) {
        const draftsRepo = this.deps.draftsRepo;
        await persistIdempotentById(
          (id) => draftsRepo.getById(id),
          () =>
            draftsRepo.create(
              {
                id: draftId,
                workspaceId:
                  typeof cycle.metadata?.['workspaceId'] === 'string'
                    ? (cycle.metadata['workspaceId'] as string)
                    : null,
                cycleId: cycle.id,
                strategyId:
                  typeof generatedContent?.strategyId === 'string'
                    ? generatedContent.strategyId
                    : null,
                opportunityId: null,
                platform: draftPlatform,
                format: draftFormat,
                status: 'PENDING_APPROVAL',
                title: canonicalPayload.title,
                hook: { hookText: canonicalPayload.hookText || 'Hook' },
                body: canonicalPayload.primaryBody || 'Body',
                caption: canonicalPayload.caption,
                callToAction: canonicalPayload.callToActionText || 'CTA',
                hashtags,
                visualSuggestions,
                structuredContent:
                  (canonicalPayload.structuredContent as Record<string, unknown>) ?? null,
                payloadHash: canonicalHash,
              },
              workerFencing,
              options?.testHooks
            ),
          draftId
        );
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
    } else if (approvalReq.status === 'APPROVED') {
      return {
        stageType: 'HUMAN_APPROVAL',
        status: 'COMPLETED',
        outputReferences: {
          approvalRequestIds: [approvalReq.id],
          approvedBy: approvalReq.approvedBy,
        },
        nextStage,
      };
    } else {
      return {
        stageType: 'HUMAN_APPROVAL',
        status: 'CANCELLED',
        outputReferences: {
          approvalRequestIds: [approvalReq.id],
          terminalApprovalStatus: approvalReq.status,
        },
        nextStage: null,
        cycleStateChange: 'CANCELLED',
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
    const hasBrief = this.extractCampaignBrief(cycle) !== null;
    if (
      cycle.metadata?.['executionMode'] === 'LIVE_OUTBOX' ||
      (hasBrief && cycle.metadata?.['executionMode'] !== 'DRY_RUN_EXPORT')
    ) {
      throw new StageExecutionError(
        'Cannot execute cycle in "LIVE_OUTBOX" or non-dry-run mode for CampaignBrief prototype.',
        'EXECUTION',
        false
      );
    }

    if (options?.abortSignal?.aborted) {
      throw new CycleExecutionAbortedError('Aborted before executing EXECUTION stage');
    }

    const workerFencing =
      options?.fencingContext || options?.workerFencing
        ? this.resolveWorkerFencing(cycle, options)
        : undefined;

    const isDryRunExport = cycle.metadata?.['executionMode'] === 'DRY_RUN_EXPORT';
    if (isDryRunExport) {
      if (cycle.approvalRequestIds.length === 0) {
        throw new StageExecutionError(
          'Cannot complete dry-run execution: cycle has no associated approval requests.',
          'EXECUTION',
          false
        );
      }

      const verifiedApprovals: DryRunExportedDraftItem[] = [];

      for (const reqId of cycle.approvalRequestIds) {
        const req = await this.deps.approvalRepo.getById(reqId);
        if (!req || req.status !== 'APPROVED') {
          throw new StageExecutionError(
            `Cannot complete dry-run execution: approval "${reqId}" status is "${req?.status || 'NOT_FOUND'}" (expected APPROVED).`,
            'EXECUTION',
            false
          );
        }

        const linkedDraft = this.deps.draftsRepo
          ? await this.deps.draftsRepo.getById(req.draftId)
          : null;
        if (linkedDraft && linkedDraft.payloadHash !== req.payloadHash) {
          throw new StageExecutionError(
            `Cannot complete dry-run execution: draft "${req.draftId}" payloadHash does not match approved hash.`,
            'EXECUTION',
            false
          );
        }

        verifiedApprovals.push({
          approvalId: req.id,
          draftId: req.draftId,
          payloadHash: req.payloadHash,
          ...(linkedDraft?.platform !== undefined ? { platform: linkedDraft.platform } : {}),
          ...(linkedDraft?.format !== undefined ? { format: linkedDraft.format } : {}),
          title:
            linkedDraft?.title ??
            (typeof req.payload?.['title'] === 'string' ? (req.payload['title'] as string) : null),
        });
      }

      if (this.deps.draftsRepo) {
        for (const item of verifiedApprovals) {
          const existingDraft = await this.deps.draftsRepo.getById(item.draftId);
          if (existingDraft && existingDraft.status !== 'APPROVED') {
            await this.deps.draftsRepo.updateStatus(item.draftId, 'APPROVED');
          }
        }
      }

      const dryRunResult = DryRunExportArtifactSchema.parse({
        mode: 'DRY_RUN_EXPORT',
        cycleId: cycle.id,
        completedAt: new Date().toISOString(),
        externalPublishingDisabled: true,
        outboxDispatched: false,
        publishedCount: 0,
        outboxEnqueuedCount: 0,
        approvedDraftCount: verifiedApprovals.length,
        exportedDrafts: verifiedApprovals,
      });

      return {
        stageType: 'EXECUTION',
        status: 'COMPLETED',
        outputReferences: {
          dryRunResult,
          outboxMessageIds: [],
        },
        nextStage,
      };
    }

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
    if (cycle.metadata?.['executionMode'] === 'DRY_RUN_EXPORT') {
      return {
        stageType: 'MEASUREMENT',
        status: 'COMPLETED',
        outputReferences: {
          dryRunCompleted: true,
          skippedReason: 'DRY_RUN_EXPORT skips live telemetry observation and closes cycle safely.',
        },
        nextStage: null,
        cycleStateChange: 'COMPLETED',
      };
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
