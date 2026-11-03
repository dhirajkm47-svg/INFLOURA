import crypto from 'node:crypto';
import {
  ContentStrategyInputSchema,
  ContentStrategyResultSchema,
} from './schemas.js';
import type {
  ContentStrategy,
  ContentStrategyInput,
  ContentStrategyResult,
  IContentStrategyEngine,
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

  public async generate(rawInput: ContentStrategyInput): Promise<ContentStrategyResult> {
    const startTime = Date.now();
    const input = ContentStrategyInputSchema.parse(rawInput);
    const evaluatedAt = input.evaluatedAt || new Date().toISOString();

    const warnings: string[] = [];
    const generatedStrategies: ContentStrategy[] = [];
    let rejectedCount = 0;
    let monitorOnlyCount = 0;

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

      // 2. Resolve Funnel Stage & Objective
      const { primaryStage, secondaryStage, strategicIntent: funnelIntent } = resolveFunnelStage(opp.primaryOutcome);

      // 3. Resolve Content Pillar & Positioning Approach
      const contentPillar = resolveContentPillar(opp);
      const positioning = resolvePositioningApproach(opp);

      // 4. Resolve Narrative Pattern & Hook Strategy
      const narrativePattern = resolveNarrativePattern(opp, contentPillar, positioning);
      const hookStrategy = resolveHookStrategy(opp, positioning, narrativePattern);

      // 5. Resolve Distribution Channel & Format
      const {
        primaryChannel,
        primaryFormat,
        channelRationale,
      } = resolveChannelAndFormat(opp.targetAudience, opp.primaryOutcome, input.targetBrandContext.allowedChannels);

      // 6. Resolve Strategic CTA
      const ctaStrategy = resolveCtaStrategy(opp, primaryStage, primaryChannel, isSensitive);

      // 7. Assess Proof Availability & Safety
      const proofAvailability = evaluateProofAvailability(opp);
      const claimValidation = validateClaimSafety(opp.title + ' ' + opp.description);
      if (!claimValidation.isValid) {
        warnings.push(`Prohibited marketing superlative claims filtered out from opportunity "${opp.id}".`);
      }

      // 8. Core Message & Hypotheses
      const cleanOppTitle = opp.title.replace('Opportunity: ', '').trim();
      const coreMessage = {
        keyTakeaway: `Automating Instagram DM workflows for "${cleanOppTitle}" removes manual friction and captures leads instantly.`,
        problemHighlighted: opp.rationale.businessImpactThesis,
        instaFlowRelevance: opp.rationale.strategicFitExplanation,
        supportedClaims: opp.supportingEvidence.map((e) => e.snippet),
        proofAvailability,
      };

      const hypotheses = {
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

      // 11. Generate Variants
      const variants = generateStrategyVariants(
        opp,
        positioning,
        narrativePattern,
        primaryFormat,
        primaryChannel,
        hookStrategy,
        ctaStrategy,
        proofAvailability
      );

      // 12. Determine Lifecycle Status
      let status: StrategyStatus = 'APPROVED_FOR_DRAFTING';

      // Security boundary: Only READY_FOR_STRATEGY opportunities with zero sensitive-topic restrictions
      // are eligible for drafting approval.
      if (isSensitive) {
        status = 'MONITOR_ONLY';
        monitorOnlyCount++;
        governanceNotes.push('Strategy placed in MONITOR_ONLY due to upstream sensitive topic restriction.');
      } else if (opp.lifecycle !== 'READY_FOR_STRATEGY') {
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
      } else {
        governanceNotes.push('Passed strategic claim governance. Ready for Step 13 content drafting.');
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
        primaryObjective: opp.primaryOutcome,
        secondaryObjective: opp.secondaryOutcomes[0] || secondaryStage ? opp.primaryOutcome : undefined,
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
          expectedFunnelTransition: `Transitions audience from ${primaryStage} toward ${secondaryStage || 'CONVERSION'}.`,
          governanceNotes,
        },
        appliedLearningIds,
        experimentHypothesisLearnings,
        createdAt: evaluatedAt,
        warnings: [...opp.warnings],
      };

      // Record in memory provider
      await this.memoryProvider.recordStrategy(strategy);
      generatedStrategies.push(strategy);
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
