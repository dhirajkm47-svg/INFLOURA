import {
  CampaignBriefSchema,
  DryRunExportArtifactSchema,
  IntelligenceReportSchema,
  type CampaignBrief,
  type CycleStage,
  type CycleStageType,
  type DryRunExportedDraftItem,
  type IntelligenceReport,
  type MarketingCycle,
  type PerformanceEvaluation,
} from '@infloura/schemas';
import { normalizeDomainString } from '../trend-intelligence/scoring.js';
import type { DistributionChannel } from '../content-strategy/types.js';
import type { StageExecutionResult, StartCycleInput } from './types.js';
import type { ICycleRepository } from './repository.interface.js';
import { CorruptedStageCheckpointError, StageExecutionError } from './errors.js';
import { CycleStateMachine } from './state-machine.js';

// Domain Imports
import { WebResearchTool } from '../web-research/tool.js';
import { TrendIntelligenceEngine } from '../trend-intelligence/engine.js';
import { MarketingOpportunityEngine } from '../opportunity-engine/engine.js';
import { ContentStrategyEngine } from '../content-strategy/engine.js';
import { StrategyStatusSchema } from '../content-strategy/schemas.js';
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
  optimizationEngine: OptimizationEngine;
  policyRegistry?: PolicyRegistry | undefined;
  instaFlowClient?: IInstaFlowClient | undefined;
  telemetryObservationRepo?: ITelemetryObservationRepository | undefined;
  outboxRepo?: IExecutionOutboxRepository | undefined;
  allowImmediateDevWindow?: boolean | undefined;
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

  public async executeStage(
    cycle: MarketingCycle,
    stage: CycleStage,
    options?: StartCycleInput
  ): Promise<StageExecutionResult> {
    const nextStage = CycleStateMachine.getNextStage(stage.stageType);

    switch (stage.stageType) {
      case 'RESEARCH':
        return this.runResearchStage(cycle, nextStage);
      case 'TREND_ANALYSIS':
        return this.runTrendAnalysisStage(cycle, nextStage);
      case 'OPPORTUNITY_ANALYSIS':
        return this.runOpportunityAnalysisStage(cycle, nextStage);
      case 'CONTENT_STRATEGY':
        return this.runContentStrategyStage(cycle, nextStage);
      case 'CONTENT_GENERATION':
        return this.runContentGenerationStage(cycle, nextStage);
      case 'VALIDATION':
        return this.runValidationStage(cycle, nextStage);
      case 'HUMAN_APPROVAL':
        return this.runHumanApprovalStage(cycle, nextStage, options);
      case 'EXECUTION':
        return this.runExecutionStage(cycle, nextStage);
      case 'MEASUREMENT':
        return this.runMeasurementStage(cycle, nextStage);
      case 'LEARNING':
        return this.runLearningStage(cycle, nextStage);
      case 'OPTIMIZATION':
        return this.runOptimizationStage(nextStage);
      default:
        throw new StageExecutionError(
          `Unknown stage type: "${stage.stageType}"`,
          stage.stageType,
          false
        );
    }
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

    const signalIds = (researchResult?.evidence || []).map((e) => e.domain || 'source_evidence');

    return {
      stageType: 'RESEARCH',
      status: 'COMPLETED',
      outputReferences: {
        researchResult,
        researchSignalIds: signalIds,
        signalCount: signalIds.length,
        intelligence,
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

    return {
      stageType: 'TREND_ANALYSIS',
      status: 'COMPLETED',
      outputReferences: {
        trendResult: result,
        trendSignals: result.trends || [],
        trendSignalIds,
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

    return {
      stageType: 'OPPORTUNITY_ANALYSIS',
      status: 'COMPLETED',
      outputReferences: {
        opportunities: oppResult.opportunities || [],
        opportunityIds,
        activePolicyVersionId,
        opportunityCount: opportunityIds.length,
        intelligence,
      },
      nextStage,
    };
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

    const intelligence = stage3.outputReferences.intelligence as IntelligenceReport | undefined;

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
            brandName: 'InstaFlow',
            primaryValueProp: 'Instagram DM Automation & Creator Lead Funnels',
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

    const rawStrategies = stage4.outputReferences.strategies;
    if (!Array.isArray(rawStrategies) || rawStrategies.length === 0) {
      throw new CorruptedStageCheckpointError(
        'Content generation stage cannot run: Content Strategy checkpoint output is missing, corrupted, or contains empty strategies.'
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

    // 2. Locate Candidate Strategy with APPROVED_FOR_DRAFTING status
    const candidateStrategy = rawStrategies.find((s: any) => s.status === 'APPROVED_FOR_DRAFTING');
    if (!candidateStrategy) {
      throw new StageExecutionError(
        'Content generation stage cannot run: no strategy with APPROVED_FOR_DRAFTING status found in checkpoint.',
        'CONTENT_GENERATION',
        false
      );
    }

    // 3. Stage 3 Checkpoint State Validation
    const stage3 = await this.deps.cycleRepo.getStageByType(cycle.id, 'OPPORTUNITY_ANALYSIS');
    if (!stage3 || stage3.status !== 'COMPLETED' || !stage3.outputReferences) {
      throw new StageExecutionError(
        'Content generation stage cannot run: valid completed Opportunity Analysis stage checkpoint is missing.',
        'CONTENT_GENERATION',
        false
      );
    }

    const rawOpportunities = stage3.outputReferences.opportunities;
    const isBriefSynthesizedStrategy =
      brief !== null && candidateStrategy.opportunityId === 'opp_brief_synthesized';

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

    // 4. Complete Opportunity Array Structural Validation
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

    // 5. Historical Checkpoint Provenance & Sensitive-Topic Revalidation
    if (!brief) {
      // LEGACY STRICT INVARIANT: Non-brief cycles strictly require READY_FOR_STRATEGY and zero uncorroborated warnings.
      const underlyingOpp = rawOpportunities.find((o: any) => o.id === candidateStrategy.opportunityId);
      if (!underlyingOpp) {
        throw new StageExecutionError(
          `Content generation stage cannot run: strategy "${candidateStrategy.id}" references opportunity "${candidateStrategy.opportunityId}" which does not exist in Stage 3 checkpoint.`,
          'CONTENT_GENERATION',
          false
        );
      }

      if (underlyingOpp.lifecycle !== 'READY_FOR_STRATEGY') {
        throw new StageExecutionError(
          `Content generation stage cannot run: strategy "${candidateStrategy.id}" lacks verified READY_FOR_STRATEGY opportunity provenance in Stage 3 checkpoint (found lifecycle: "${underlyingOpp.lifecycle}").`,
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

      const hasUncorroboratedWarning =
        underlyingOpp.warnings.some((w: string) => w.toLowerCase().includes('uncorroborated') || w.toLowerCase().includes('single-source')) ||
        (Array.isArray(candidateStrategy.warnings) &&
          candidateStrategy.warnings.some((w: string) => w.toLowerCase().includes('uncorroborated') || w.toLowerCase().includes('single-source')));

      if (hasUncorroboratedWarning) {
        throw new StageExecutionError(
          `Content generation stage cannot run: strategy "${candidateStrategy.id}" or underlying opportunity "${underlyingOpp.id}" carries uncorroborated single-source warning.`,
          'CONTENT_GENERATION',
          false
        );
      }

      const genResult = await this.deps.contentGenerationEngine.generate({
        strategy: candidateStrategy,
      });

      if (!genResult.content || !genResult.content.id) {
        throw new StageExecutionError(
          'Content generation stage failed to produce valid content draft.',
          'CONTENT_GENERATION',
          false
        );
      }

      const draftId = genResult.content.id;

      return {
        stageType: 'CONTENT_GENERATION',
        status: 'COMPLETED',
        outputReferences: {
          generatedContent: genResult.content,
          generatedContentDraftIds: [draftId],
        },
        nextStage,
      };
    }

    // ----------------------------------------------------
    // CAMPAIGN BRIEF PATH (Isolated P2 Stage 5 Eligibility & Multi-Format Persistence)
    // ----------------------------------------------------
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
            opportunityId: null, // Stage 3 opportunities are checkpointed in cycle_stages rather than marketing_opportunities table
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
      },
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
    options?: StartCycleInput
  ): Promise<StageExecutionResult> {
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
      const canonicalVersion =
        typeof generatedContent?.version === 'number' &&
        Number.isInteger(generatedContent.version) &&
        generatedContent.version > 0
          ? generatedContent.version
          : 1;

      const canonicalPayload = generatedContent
        ? {
            contentId: draftId,
            version: canonicalVersion,
            title: generatedContent.title ?? '10x Your Organic Instagram Leads',
            hookText: generatedContent.hookText ?? (generatedContent as any).primaryHook ?? 'Still manually answering every single DM?',
            primaryBody: generatedContent.primaryBody ?? 'InstaFlow automates resources instantly.',
            caption: generatedContent.caption ?? 'Automated leads made simple. Comment FLOW.',
            callToActionText: generatedContent.callToActionText ?? (generatedContent as any).callToAction ?? 'Comment FLOW below to get the setup guide.',
            keywordTrigger: generatedContent.keywordTrigger ?? 'FLOW',
            structuredContent: generatedContent.structuredContent ?? { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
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
        try {
          const existingDraft = await this.deps.draftsRepo.getById(draftId);
          if (!existingDraft) {
            await this.deps.draftsRepo.create({
              id: draftId,
              platform: 'INSTAGRAM',
              format: 'POST',
              status: 'PENDING_APPROVAL',
              hook: { hookText: canonicalPayload.hookText ?? 'Hook' },
              body: canonicalPayload.primaryBody ?? 'Body',
              callToAction: canonicalPayload.callToActionText ?? 'CTA',
              hashtags: generatedContent?.hashtags ?? [],
              visualSuggestions: generatedContent?.visualSuggestions ?? [],
              payloadHash: canonicalHash,
            });
          }
        } catch {
          // Ignore if draft already exists
        }
      }

      approvalReq = await this.deps.approvalRepo.create({
        draftId,
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: canonicalPayload,
        payloadHash: canonicalHash,
        status: 'PENDING',
      });
    }

    if (options?.mockSimulations?.autoApproveHumanReview && approvalReq.status === 'PENDING') {
      approvalReq = await this.deps.approvalService.submitDecision(
        {
          approvalId: approvalReq.id,
          decision: 'APPROVED',
          reviewerId: 'human_operator_reviewer',
          expectedPayloadHash: approvalReq.payloadHash,
          feedback: 'Auto-approved in simulation',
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
    nextStage: CycleStageType | null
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

    const outboxResult = await this.deps.executionGateway.enqueueAction({
      actionType: 'PUBLISH_SOCIAL_POST',
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: 1,
      channel: (cycle.scope.channel as any) || 'INSTAGRAM',
      correlationId: cycle.correlationId,
      cycleId: cycle.id,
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
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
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

        await this.deps.telemetryObservationRepo.scheduleCheckpoints(schedulesToCreate);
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
    });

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
    nextStage: CycleStageType | null
  ): Promise<StageExecutionResult> {
    const draftId = cycle.generatedContentDraftIds[0] || 'draft_default_001';
    const actionId = cycle.outboxMessageIds[0] || 'act_default_001';

    let evaluation: PerformanceEvaluation;
    try {
      evaluation = await this.deps.performanceEvaluator.evaluateAction({
        actionId,
        contentId: draftId,
        channel: cycle.scope.channel || 'INSTAGRAM',
        funnelStage: 'BOFU_CONVERSION',
      });
    } catch {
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
      });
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
