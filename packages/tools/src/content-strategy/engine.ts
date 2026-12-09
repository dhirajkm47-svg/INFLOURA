import crypto from 'node:crypto';
import type { CampaignBrief, ContentFormat as SharedContentFormat, ContentPlatform } from '@infloura/schemas';
import {
  ContentStrategyInputSchema,
  ContentStrategyResultSchema,
} from './schemas.js';
import type {
  ContentFormat,
  ContentStrategy,
  ContentStrategyInput,
  ContentStrategyResult,
  DistributionChannel,
  IContentStrategyEngine,
  StrategyProvenance,
  StrategyStatus,
} from './types.js';
import { resolveFunnelStage } from './funnel.js';
import { resolveContentPillar, resolvePositioningApproach } from './pillars.js';
import { resolveHookStrategy, resolveNarrativePattern } from './narrative.js';
import { resolveChannelAndFormat } from './format-channel.js';
import { resolveCtaStrategy } from './cta.js';
import { evaluateProofAvailability, validateClaimSafety } from './claim-governance.js';
import { calculateStrategyScore } from './scoring.js';
import { generateStrategyVariants } from './variants.js';
import { deduplicateStrategies, generateStrategyFingerprint } from './deduplication.js';
import { InMemoryContentMemoryProvider, type IContentMemoryProvider } from './memory.js';
import { MemoryRetrievalService } from '../analytics/memory/memory-retrieval-service.js';

/**
 * Content Strategy Engine (Step 12)
 *
 * Transforms qualified MarketingOpportunity[] data into structured,
 * evidence-backed ContentStrategy[] records for InstaFlow.
 */
export class ContentStrategyEngine implements IContentStrategyEngine {
  private memoryProvider: IContentMemoryProvider;

  constructor(memoryProvider?: IContentMemoryProvider) {
    this.memoryProvider = memoryProvider || new InMemoryContentMemoryProvider();
  }

  /**
   * Maps brief platforms into strategy DistributionChannel values while preserving requested order.
   */
  private mapBriefChannels(
    platforms: ContentPlatform[],
    fallbackAllowed: DistributionChannel[]
  ): DistributionChannel[] {
    const mapped: DistributionChannel[] = [];
    for (const p of platforms) {
      let ch: DistributionChannel = 'WEBSITE';
      if (p === 'INSTAGRAM') ch = 'INSTAGRAM';
      else if (p === 'LINKEDIN') ch = 'LINKEDIN';
      else if (p === 'YOUTUBE_SHORTS') ch = 'YOUTUBE';
      if (!mapped.includes(ch)) {
        mapped.push(ch);
      }
    }
    return mapped.length > 0 ? mapped : fallbackAllowed;
  }

  /**
   * Maps brief desiredFormats into ContentStrategy ContentFormat values.
   */
  private mapBriefFormat(desiredFormats: SharedContentFormat[], fallbackFormat: ContentFormat): ContentFormat {
    const first = desiredFormats[0];
    switch (first) {
      case 'SHORT_VIDEO_SCRIPT':
        return 'SHORT_FORM_VIDEO';
      case 'CAROUSEL_OUTLINE':
        return 'CAROUSEL';
      case 'THREAD':
        return 'THREAD';
      case 'ARTICLE':
        return 'BLOG';
      case 'POST':
        return 'STATIC_POST';
      default:
        return fallbackFormat;
    }
  }

  /**
   * Maps a freeform MarketingObjective string to a structured TargetOutcome taxonomy.
   */
  private inferOutcomeFromObjective(objective: string): 'QUALIFIED_AWARENESS' | 'WEBSITE_TRAFFIC' | 'SIGNUPS' | 'PAID_CONVERSIONS' {
    const lower = objective.toLowerCase();
    if (lower.includes('waitlist') || lower.includes('signup') || lower.includes('sign-up') || lower.includes('trial') || lower.includes('lead') || lower.includes('register')) {
      return 'SIGNUPS';
    }
    if (lower.includes('sale') || lower.includes('purchase') || lower.includes('revenue') || lower.includes('demo') || lower.includes('book') || lower.includes('convert')) {
      return 'PAID_CONVERSIONS';
    }
    if (lower.includes('traffic') || lower.includes('visit') || lower.includes('read') || lower.includes('blog')) {
      return 'WEBSITE_TRAFFIC';
    }
    return 'QUALIFIED_AWARENESS';
  }

  /**
   * Builds a strictly labelled assumption-assisted strategy directly from a CampaignBrief
   * when no corroborated external opportunities are available.
   */
  private buildBriefSynthesizedStrategy(
    brief: CampaignBrief,
    researchProvenance: 'LIVE_RESEARCH' | 'MOCK_RESEARCH' | 'BRIEF_ONLY_ASSUMPTION',
    evaluatedAt: string,
    warnings: string[]
  ): ContentStrategy {
    const primaryOutcome = this.inferOutcomeFromObjective(brief.marketingObjective);
    const { primaryStage, secondaryStage, strategicIntent } = resolveFunnelStage(primaryOutcome, brief.businessName);
    const mappedChannels = this.mapBriefChannels(brief.platforms, ['INSTAGRAM', 'LINKEDIN', 'YOUTUBE', 'WEBSITE']);
    const primaryChannel = mappedChannels[0] ?? 'INSTAGRAM';
    const primaryFormat = this.mapBriefFormat(brief.desiredFormats, primaryChannel === 'LINKEDIN' ? 'STATIC_POST' : 'SHORT_FORM_VIDEO');

    const assumptionsUsed = [
      `No corroborated external research available (${researchProvenance}); strategy synthesized directly from CampaignBrief.`,
      `Audience hypothesis grounded in brief targetAudience: "${brief.targetAudience}".`,
      `Channel (${primaryChannel}) and format (${primaryFormat}) prioritized from brief platforms [${brief.platforms.join(', ')}] and formats [${brief.desiredFormats.join(', ')}].`,
    ];

    const syntheticOpp: any = {
      id: `opp_brief_${crypto.randomUUID().slice(0, 8)}`,
      trendId: `trd_brief_none`,
      title: `Brief-Directed Campaign: ${brief.businessName} — ${brief.marketingObjective}`,
      description: brief.productSummary,
      opportunityType: 'EDUCATIONAL_AUTHORITY',
      targetOutcome: primaryOutcome,
      primaryOutcome,
      secondaryOutcomes: [],
      targetAudience: 'GROWTH_MARKETERS',
      rationale: {
        whyNow: `Initiated from operator CampaignBrief objective: "${brief.marketingObjective}".`,
        businessImpactThesis: `Aligns ${brief.businessName} ("${brief.productSummary}") directly with ${brief.targetAudience} to pursue ${brief.marketingObjective}.`,
        strategicFitExplanation: `Campaign fit derived from CampaignBrief parameters with voice "${brief.brandVoice}".`,
        evidenceSummary: `Zero verified external citations (${researchProvenance}); strategy relies on CampaignBrief assumptions.`,
        identifiedUncertainties: ['Zero external research citations; treat market demand assumptions as hypotheses.'],
      },
      supportingEvidence: [],
      supportingEvidenceUrls: [],
      confidence: 0.4,
      opportunityScore: 55,
      urgency: 'MEDIUM',
      expectedImpact: 'MEDIUM',
      effort: 'LOW',
      risk: 'LOW',
      recommendedDirection: {
        strategicDirection: 'CREATE_EDUCATIONAL_CONTENT',
        contentAngle: `Communicate ${brief.businessName}'s "${brief.productSummary}" clearly to ${brief.targetAudience}.`,
        positioningPillars: [brief.businessName, brief.marketingObjective],
        suggestedFormats: brief.desiredFormats,
        hookHypotheses: [`How ${brief.businessName} helps ${brief.targetAudience}: ${brief.productSummary}`],
        callToActionType: 'LEARN_MORE',
        cautionNotes: [...brief.keyConstraints],
      },
      lifecycle: 'QUALIFIED',
      scoring: {
        relevance: 0.7,
        audienceFit: 0.7,
        trendConfidence: 0.4,
        urgency: 0.5,
        feasibility: 0.8,
        compositeScore: 0.62,
        total: 62,
        rationale: 'Synthesized from CampaignBrief assumptions without verified external research corroboration.',
      },
      createdAt: evaluatedAt,
      warnings: [],
    };

    const brandContext = {
      brandName: brief.businessName,
      primaryValueProp: brief.productSummary,
      productSummary: brief.productSummary,
      targetAudience: brief.targetAudience,
      marketingObjective: brief.marketingObjective,
      brandVoice: brief.brandVoice,
    };

    const contentPillar = primaryOutcome === 'SIGNUPS' || primaryOutcome === 'PAID_CONVERSIONS' ? 'PRODUCT_VALUE' : 'EDUCATION';
    const positioning = primaryOutcome === 'SIGNUPS' ? 'OUTCOME_FIRST' : 'EDUCATIONAL';
    const narrativePattern = resolveNarrativePattern(syntheticOpp, contentPillar, positioning);
    const hookStrategy = resolveHookStrategy(syntheticOpp, positioning, narrativePattern, brandContext);
    const ctaStrategy = resolveCtaStrategy(syntheticOpp, primaryStage, primaryChannel, false, brandContext);
    const variants = generateStrategyVariants(
      syntheticOpp,
      positioning,
      narrativePattern,
      primaryFormat,
      primaryChannel,
      hookStrategy,
      ctaStrategy,
      'UNKNOWN',
      brandContext
    );

    const claimValidation = validateClaimSafety(`${brief.businessName} ${brief.productSummary} ${brief.marketingObjective}`);
    if (!claimValidation.isValid) {
      warnings.push(`Prohibited superlative claim phrase detected in CampaignBrief inputs; review constraints.`);
    }

    const governanceNotes = [
      `ASSUMPTION_ASSISTED strategy synthesized from CampaignBrief (${researchProvenance}); zero verified external research citations used.`,
      `Brand voice directive: "${brief.brandVoice}".`,
      ...(brief.keyConstraints.length > 0
        ? [`Enforced key constraints (${brief.keyConstraints.length}): ${brief.keyConstraints.join(' | ')}`]
        : ['No additional brief constraints supplied; standard claim safety applies.']),
    ];

    const provenance: StrategyProvenance = {
      mode: 'ASSUMPTION_ASSISTED',
      isAssumptionAssisted: true,
      researchProvenance,
      opportunityLifecycle: 'BRIEF_SYNTHESIZED',
      assumptionsUsed,
    };

    return {
      id: `strat_${crypto.randomUUID()}`,
      opportunityId: `opp_brief_synthesized`,
      trendId: `trd_brief_synthesized`,
      title: `Content Strategy: ${brief.businessName} — ${brief.marketingObjective}`,
      primaryObjective: primaryOutcome,
      secondaryObjective: secondaryStage ? primaryOutcome : undefined,
      targetAudience: 'GROWTH_MARKETERS',
      funnelStage: primaryStage,
      contentPillar,
      positioning,
      coreMessage: {
        keyTakeaway: `Position ${brief.businessName} ("${brief.productSummary}") for ${brief.targetAudience} to achieve: ${brief.marketingObjective}.`,
        problemHighlighted: `Audience challenge targeted for ${brief.targetAudience} as defined in CampaignBrief.`,
        instaFlowRelevance: `CampaignBrief strategic alignment for ${brief.businessName}: ${brief.marketingObjective}.`,
        supportedClaims: [`Product context supplied by user brief: ${brief.productSummary}`],
        proofAvailability: 'UNKNOWN',
      },
      narrativePattern,
      primaryFormat,
      primaryChannel,
      hookStrategy,
      ctaStrategy,
      variants,
      hypotheses: {
        audiencePainHypothesis: `Hypothesis (unverified): ${brief.targetAudience} seeks solutions matching "${brief.productSummary}".`,
        valuePropositionHypothesis: `Hypothesis (unverified): Framing ${brief.businessName} with tone "${brief.brandVoice}" advances "${brief.marketingObjective}".`,
        formatEfficacyHypothesis: `Selected ${primaryFormat} on ${primaryChannel} aligned with requested brief formats [${brief.desiredFormats.join(', ')}].`,
        expectedConversionMechanism: ctaStrategy.strategicIntent,
      },
      scoring: {
        opportunityAlignment: 0.7,
        audienceFit: 0.7,
        objectiveClarity: 0.85,
        channelFormatSynergy: 0.8,
        executionFeasibility: 0.8,
        compositeScore: 0.76,
        totalScore: 76,
      },
      status: 'APPROVED_FOR_DRAFTING',
      fingerprint: generateStrategyFingerprint(
        `brief_${brief.businessName}`,
        'GROWTH_MARKETERS',
        contentPillar,
        primaryFormat
      ),
      supportingEvidence: [],
      supportingEvidenceUrls: [],
      rationale: {
        whyThisStrategy: `${strategicIntent} Built as an assumption-assisted CampaignBrief strategy (${researchProvenance}).`,
        channelFormatFitExplanation: `Aligned with brief platforms [${brief.platforms.join(', ')}] and desired formats [${brief.desiredFormats.join(', ')}].`,
        expectedFunnelTransition: `Transitions ${brief.targetAudience} from ${primaryStage} toward ${secondaryStage || 'CONVERSION'}.`,
        governanceNotes,
      },
      appliedLearningIds: [],
      experimentHypothesisLearnings: [],
      strategyProvenance: provenance,
      campaignBriefContext: brief,
      createdAt: evaluatedAt,
      warnings: [
        `Assumption-assisted strategy (${researchProvenance}): no verified external research citations backing this plan.`,
      ],
    };
  }

  public async generate(rawInput: ContentStrategyInput): Promise<ContentStrategyResult> {
    const startTime = Date.now();
    const input = ContentStrategyInputSchema.parse(rawInput);
    const evaluatedAt = input.evaluatedAt || new Date().toISOString();

    const warnings: string[] = [];
    const generatedStrategies: ContentStrategy[] = [];
    let rejectedCount = 0;
    let monitorOnlyCount = 0;
    let hasSensitiveOpportunity = false;

    const brief = input.campaignBriefContext;
    const isCustomBrand = Boolean(brief) || input.targetBrandContext.brandName !== 'InstaFlow';
    const effectiveBrandName = brief?.businessName || input.targetBrandContext.brandName;
    const effectiveValueProp = brief?.productSummary || input.targetBrandContext.primaryValueProp;
    const effectiveChannels = brief
      ? this.mapBriefChannels(brief.platforms, input.targetBrandContext.allowedChannels)
      : input.targetBrandContext.allowedChannels;
    const brandContext = isCustomBrand
      ? {
          brandName: effectiveBrandName,
          primaryValueProp: effectiveValueProp,
          productSummary: effectiveValueProp,
          targetAudience: brief?.targetAudience,
          marketingObjective: brief?.marketingObjective,
          brandVoice: brief?.brandVoice,
        }
      : undefined;

    for (const opp of input.opportunities) {
      // 1. Qualified vs Rejected filter
      if (opp.lifecycle === 'REJECTED') {
        rejectedCount++;
        continue;
      }

      const isSensitive =
        opp.lifecycle === 'MONITORING' ||
        opp.risk === 'HIGH' ||
        opp.warnings.some((w) => w.toLowerCase().includes('sensitive') || w.toLowerCase().includes('crisis'));
      if (isSensitive) {
        hasSensitiveOpportunity = true;
      }

      // 2. Resolve Funnel Stage & Objective
      const effectiveOutcome = brief
        ? this.inferOutcomeFromObjective(brief.marketingObjective)
        : opp.primaryOutcome;
      const { primaryStage, secondaryStage, strategicIntent: funnelIntent } = resolveFunnelStage(
        effectiveOutcome,
        effectiveBrandName
      );

      // 3. Resolve Content Pillar & Positioning Approach
      const contentPillar = resolveContentPillar(opp);
      const positioning = resolvePositioningApproach(opp);

      // 4. Resolve Narrative Pattern & Hook Strategy
      const narrativePattern = resolveNarrativePattern(opp, contentPillar, positioning);
      const hookStrategy = resolveHookStrategy(opp, positioning, narrativePattern, brandContext);

      // 5. Resolve Distribution Channel & Format
      const resolvedChannelFormat = resolveChannelAndFormat(
        opp.targetAudience,
        effectiveOutcome,
        effectiveChannels
      );
      const primaryChannel = resolvedChannelFormat.primaryChannel;
      const primaryFormat = brief
        ? this.mapBriefFormat(brief.desiredFormats, resolvedChannelFormat.primaryFormat)
        : resolvedChannelFormat.primaryFormat;
      const channelRationale = brief
        ? `Selected ${primaryChannel} / ${primaryFormat} in alignment with CampaignBrief platforms [${brief.platforms.join(', ')}] and desired formats [${brief.desiredFormats.join(', ')}].`
        : resolvedChannelFormat.channelRationale;

      // 6. Resolve Strategic CTA
      const ctaStrategy = resolveCtaStrategy(opp, primaryStage, primaryChannel, isSensitive, brandContext);

      // 7. Assess Proof Availability & Safety
      const proofAvailability = evaluateProofAvailability(opp);
      const claimValidation = validateClaimSafety(opp.title + ' ' + opp.description);
      if (!claimValidation.isValid) {
        warnings.push(`Prohibited marketing superlative claims filtered out from opportunity "${opp.id}".`);
      }

      // 8. Core Message & Hypotheses
      const cleanOppTitle = opp.title.replace('Opportunity: ', '').trim();
      const audienceLabel = brief?.targetAudience || opp.targetAudience.toLowerCase().replace('_', ' ');
      const coreMessage = isCustomBrand
        ? {
            keyTakeaway: `Position ${effectiveBrandName} ("${effectiveValueProp}") for ${audienceLabel} around "${cleanOppTitle}".`,
            problemHighlighted: opp.rationale.businessImpactThesis,
            instaFlowRelevance: opp.rationale.strategicFitExplanation,
            supportedClaims: opp.supportingEvidence.map((e) => e.snippet),
            proofAvailability,
          }
        : {
            keyTakeaway: `Automating Instagram DM workflows for "${cleanOppTitle}" removes manual friction and captures leads instantly.`,
            problemHighlighted: opp.rationale.businessImpactThesis,
            instaFlowRelevance: opp.rationale.strategicFitExplanation,
            supportedClaims: opp.supportingEvidence.map((e) => e.snippet),
            proofAvailability,
          };

      const hypotheses = isCustomBrand
        ? {
            audiencePainHypothesis: `${audienceLabel} face unmet needs highlighted by "${cleanOppTitle}".`,
            valuePropositionHypothesis: `Positioning ${effectiveBrandName} (${effectiveValueProp}) with tone "${brief?.brandVoice || 'clear and informative'}" advances ${brief?.marketingObjective || effectiveOutcome}.`,
            formatEfficacyHypothesis: `${primaryFormat} on ${primaryChannel} aligns with brief audience communication goals.`,
            expectedConversionMechanism: ctaStrategy.strategicIntent,
          }
        : {
            audiencePainHypothesis: `${opp.targetAudience.toLowerCase().replace('_', ' ')} lose high-intent leads due to manual message delays.`,
            valuePropositionHypothesis: `Demonstrating instant automated lead magnet delivery increases ${opp.primaryOutcome.toLowerCase().replace('_', ' ')}.`,
            formatEfficacyHypothesis: `${primaryFormat} on ${primaryChannel} provides optimal visual context for this workflow.`,
            expectedConversionMechanism: `${ctaStrategy.ctaType} reduces friction compared to static bio links.`,
          };

      // 9. Score Strategy
      const scoring = calculateStrategyScore(opp, primaryStage, primaryChannel, primaryFormat);

      // 10. Memory & Learning Retrieval Integration
      const governanceNotes: string[] = [];
      const appliedLearningIds: string[] = [];
      const experimentHypothesisLearnings: string[] = [];

      if (input.retrievedLearnings && input.retrievedLearnings.length > 0) {
        const retrieval = MemoryRetrievalService.retrieveLearnings(input.retrievedLearnings, {
          scope: {
            channel: primaryChannel,
            contentFormat: primaryFormat,
            contentPillar,
            targetAudience: opp.targetAudience,
            funnelStage: primaryStage,
          },
        });

        for (const app of retrieval.applicableLearnings) {
          appliedLearningIds.push(app.learning.id);
          governanceNotes.push(`Applied marketing memory [${app.learning.id}] (${app.learning.confidenceLevel} confidence): ${app.learning.recommendationStatement}`);
        }

        for (const exp of retrieval.experimentHypotheses) {
          experimentHypothesisLearnings.push(exp.learning.id);
          governanceNotes.push(`Incorporated experiment hypothesis [${exp.learning.id}] (${exp.learning.confidenceLevel} confidence): ${exp.learning.insightStatement}`);
        }
      }

      if (brief) {
        governanceNotes.push(`CampaignBrief voice directive: "${brief.brandVoice}".`);
        if (brief.keyConstraints.length > 0) {
          governanceNotes.push(`CampaignBrief key constraints: ${brief.keyConstraints.join(' | ')}`);
        }
      }

      // 11. Generate Variants
      const variants = generateStrategyVariants(
        opp,
        positioning,
        narrativePattern,
        primaryFormat,
        primaryChannel,
        hookStrategy,
        ctaStrategy,
        proofAvailability,
        brandContext
      );

      // 12. Determine Lifecycle Status & Provenance
      let status: StrategyStatus = 'APPROVED_FOR_DRAFTING';
      const provenanceMode = input.researchProvenance ?? 'LIVE_RESEARCH';
      const hasVerifiedCorroboratedResearch =
        opp.lifecycle === 'READY_FOR_STRATEGY' && provenanceMode === 'LIVE_RESEARCH';
      let strategyProvenance: StrategyProvenance | undefined;

      // Security boundary: Sensitive-topic restrictions NEVER enter drafting approval.
      if (isSensitive) {
        status = 'MONITOR_ONLY';
        monitorOnlyCount++;
        governanceNotes.push('Strategy placed in MONITOR_ONLY due to upstream sensitive topic restriction.');
        if (input.allowAssumptionAssistedStrategy || input.researchProvenance) {
          strategyProvenance = {
            mode: hasVerifiedCorroboratedResearch ? 'CORROBORATED_RESEARCH' : 'ASSUMPTION_ASSISTED',
            isAssumptionAssisted: !hasVerifiedCorroboratedResearch,
            researchProvenance: provenanceMode,
            opportunityLifecycle: opp.lifecycle,
            assumptionsUsed: [],
          };
        }
      } else if (opp.lifecycle === 'READY_FOR_STRATEGY' && (!input.allowAssumptionAssistedStrategy || provenanceMode === 'LIVE_RESEARCH')) {
        governanceNotes.push('Passed strategic claim governance. Ready for Step 13 content drafting.');
        if (input.allowAssumptionAssistedStrategy || input.researchProvenance) {
          strategyProvenance = {
            mode: 'CORROBORATED_RESEARCH',
            isAssumptionAssisted: false,
            researchProvenance: provenanceMode,
            opportunityLifecycle: opp.lifecycle,
            assumptionsUsed: [],
          };
        }
      } else if (input.allowAssumptionAssistedStrategy === true && brief !== undefined) {
        // Explicit isolated CampaignBrief compatibility path when corroboration is insufficient
        // (or when research provider was mock/uncorroborated). Does NOT mutate opp.lifecycle.
        status = 'APPROVED_FOR_DRAFTING';
        const assumptionsUsed = [
          `CampaignBrief assumption-assisted strategy enabled (underlying opportunity lifecycle remains ${opp.lifecycle}).`,
          `Research provenance is ${provenanceMode}; external corroboration insufficient for corroborated gate.`,
          `Audience and objective framed directly from CampaignBrief: "${brief.targetAudience}" / "${brief.marketingObjective}".`,
        ];
        governanceNotes.push(
          `ASSUMPTION_ASSISTED strategy generated under explicit CampaignBrief compatibility path (opportunity lifecycle=${opp.lifecycle}, provenance=${provenanceMode}).`
        );
        strategyProvenance = {
          mode: 'ASSUMPTION_ASSISTED',
          isAssumptionAssisted: true,
          researchProvenance: provenanceMode,
          opportunityLifecycle: opp.lifecycle,
          assumptionsUsed,
        };
      } else {
        // Default strict corroboration gate remains unchanged
        status = 'MONITOR_ONLY';
        monitorOnlyCount++;

        // Diagnostic classification: provide explainable audit trail for operators
        const isUncorroborated =
          opp.warnings.some((w) => w.toLowerCase().includes('uncorroborated') || w.toLowerCase().includes('single-source')) ||
          (opp.rationale?.identifiedUncertainties?.some((u) => u.toLowerCase().includes('corroboration requirement not met')) ?? false) ||
          (opp.rationale?.evidenceSummary?.includes('(uncorroborated; capped at QUALIFIED)') ?? false);

        if (isUncorroborated) {
          governanceNotes.push('Strategy placed in MONITOR_ONLY: opportunity lacks multi-source corroboration (capped at QUALIFIED).');
        } else if (opp.opportunityScore < 70) {
          governanceNotes.push(`Strategy placed in MONITOR_ONLY: opportunity score (${opp.opportunityScore.toFixed(1)}/100) below drafting threshold (70.0).`);
        } else if (opp.risk !== 'LOW') {
          governanceNotes.push(`Strategy placed in MONITOR_ONLY: opportunity risk level (${opp.risk}) requires manual risk assessment before drafting.`);
        } else {
          governanceNotes.push(`Strategy placed in MONITOR_ONLY: opportunity lifecycle status is ${opp.lifecycle}.`);
        }
      }

      // 13. Compute Fingerprint
      const fingerprint = generateStrategyFingerprint(
        opp.id,
        opp.targetAudience,
        contentPillar,
        primaryFormat
      );

      // 14. Construct ContentStrategy
      const strategy: ContentStrategy = {
        id: `strat_${crypto.randomUUID()}`,
        opportunityId: opp.id,
        trendId: opp.trendId,
        title: `Content Strategy: ${cleanOppTitle}`,
        primaryObjective: effectiveOutcome,
        secondaryObjective: opp.secondaryOutcomes[0] || secondaryStage ? effectiveOutcome : undefined,
        targetAudience: opp.targetAudience,
        funnelStage: primaryStage,
        contentPillar,
        positioning,
        coreMessage,
        narrativePattern,
        primaryFormat,
        primaryChannel,
        hookStrategy,
        ctaStrategy,
        variants,
        hypotheses,
        scoring,
        status,
        fingerprint,
        supportingEvidence: opp.supportingEvidence,
        supportingEvidenceUrls: opp.supportingEvidenceUrls,
        rationale: {
          whyThisStrategy: `${funnelIntent} Aligns with opportunity score ${opp.opportunityScore}/100.`,
          channelFormatFitExplanation: channelRationale,
          expectedFunnelTransition: `Transitions ${audienceLabel} from ${primaryStage} toward ${secondaryStage || 'CONVERSION'}.`,
          governanceNotes,
        },
        appliedLearningIds,
        experimentHypothesisLearnings,
        ...(strategyProvenance ? { strategyProvenance } : {}),
        ...(brief ? { campaignBriefContext: brief } : {}),
        createdAt: evaluatedAt,
        warnings: [
          ...opp.warnings,
          ...(strategyProvenance?.isAssumptionAssisted
            ? [`Assumption-assisted strategy (${strategyProvenance.researchProvenance}): verify assumptions before external execution.`]
            : []),
        ],
      };

      // Record in memory provider
      await this.memoryProvider.recordStrategy(strategy);
      generatedStrategies.push(strategy);
    }

    // Brief-derived synthesis fallback when zero usable strategies emerged (and no sensitive blocker)
    if (
      input.allowAssumptionAssistedStrategy === true &&
      brief !== undefined &&
      !hasSensitiveOpportunity &&
      generatedStrategies.filter((s) => s.status === 'APPROVED_FOR_DRAFTING').length === 0
    ) {
      const briefStrategy = this.buildBriefSynthesizedStrategy(
        brief,
        input.researchProvenance ?? 'BRIEF_ONLY_ASSUMPTION',
        evaluatedAt,
        warnings
      );
      await this.memoryProvider.recordStrategy(briefStrategy);
      generatedStrategies.push(briefStrategy);
    }

    // 14. Deduplicate
    const deduplicated = deduplicateStrategies(generatedStrategies);
    const activeStrategiesCount = deduplicated.filter((s) => s.status === 'APPROVED_FOR_DRAFTING').length;
    const durationMs = Date.now() - startTime;

    const result: ContentStrategyResult = {
      evaluatedAt,
      strategies: deduplicated,
      summary: {
        totalOpportunitiesIngested: input.opportunities.length,
        strategiesGenerated: deduplicated.length,
        activeStrategiesCount,
        rejectedOpportunitiesCount: rejectedCount,
        monitorOnlyStrategiesCount: monitorOnlyCount,
        durationMs,
      },
      warnings,
    };

    return ContentStrategyResultSchema.parse(result);
  }
}
