import type {
  OptimizationProposal,
  PolicyScope,
  ProposalConfidence,
  ProposalRiskLevel,
  ProposalStatus,
} from '@infloura/schemas';
import type { IOptimizationRepository } from './repository.interface.js';
import type { GenerateProposalsInput } from './types.js';
import { SCORING_WEIGHTS } from '../opportunity-engine/scoring.js';
import { IncomparableEvidenceError } from './errors.js';

export class ProposalGenerator {
  constructor(private readonly optRepo: IOptimizationRepository) {}

  /**
   * Evaluates validated Step 16 learnings and generates scoped OptimizationProposal records.
   */
  public async generateProposals(input: GenerateProposalsInput): Promise<OptimizationProposal[]> {
    const proposals: OptimizationProposal[] = [];
    const nowMs = Date.now();

    for (const learning of input.learnings) {
      // 1. Evidence Validation Gate
      if (!learning.supportingEvaluationIds || learning.supportingEvaluationIds.length === 0) {
        throw new IncomparableEvidenceError(
          `Learning "${learning.id}" cannot generate proposal: zero supporting evaluation IDs.`
        );
      }

      // 2. Ignore Expired, Contested, Superseded, or Archived Learnings
      if (learning.validUntil && new Date(learning.validUntil).getTime() < nowMs) {
        continue;
      }
      if (
        learning.learningStatus === 'CONTESTED' ||
        learning.learningStatus === 'SUPERSEDED' ||
        learning.learningStatus === 'EXPIRED' ||
        learning.learningStatus === 'ARCHIVED'
      ) {
        continue;
      }

      // 3. Find matching supporting evaluations
      const matchingEvals = input.evaluations.filter((e) =>
        learning.supportingEvaluationIds.includes(e.id)
      );

      if (matchingEvals.length === 0) {
        throw new IncomparableEvidenceError(
          `Learning "${learning.id}" references evaluation IDs that do not exist in the evaluation set.`
        );
      }

      // 4. Determine Scope (Strict Scope Preservation)
      const targetScope: PolicyScope = {
        channel: learning.scope.channel as any,
        targetAudience: learning.scope.targetAudience as any,
        funnelStage: learning.scope.funnelStage as any,
        contentFormat: learning.scope.contentFormat as any,
        contentPillar: learning.scope.contentPillar as any,
        validUntil: learning.validUntil,
      };

      // 5. Vanity Metric & Objective Degradation Protection
      // Check if views increased while conversions decreased significantly
      const hasVanityDegradation = matchingEvals.some((e) => {
        if (e.funnelStage.includes('CONVERSION') || e.funnelStage.includes('BOFU')) {
          if (e.primaryMetric === 'signups' && e.relativeLift !== null && e.relativeLift <= -10) {
            return true; // Conversion drop >= 10%
          }
        }
        return false;
      });

      // 6. Calculate Confidence from Sample Size and Evidence Strength
      let confidence: ProposalConfidence = 'LOW';
      if (learning.sampleSize >= 10 && learning.confidenceLevel === 'HIGH') {
        confidence = 'HIGH';
      } else if (learning.sampleSize >= 3 && learning.confidenceLevel !== 'LOW') {
        confidence = 'MEDIUM';
      } else {
        confidence = 'LOW';
      }

      // 7. Route by Learning Category
      if (learning.learningCategory === 'AUDIENCE_PAIN_POINT') {
        // Opportunity Scoring Weight Proposal
        const currentConfig = {
          relevance: SCORING_WEIGHTS.RELEVANCE,
          audienceFit: SCORING_WEIGHTS.AUDIENCE_FIT,
          confidence: SCORING_WEIGHTS.CONFIDENCE,
          urgency: SCORING_WEIGHTS.URGENCY,
          feasibility: SCORING_WEIGHTS.FEASIBILITY,
        };

        // Propose tuning audience fit weight +0.05 and rebalancing
        const proposedConfig = {
          relevance: 0.30,
          audienceFit: 0.30,
          confidence: 0.15,
          urgency: 0.15,
          feasibility: 0.10,
        };

        const isHighImpact = !targetScope.channel && !targetScope.targetAudience; // Global scope
        const riskLevel: ProposalRiskLevel = isHighImpact ? 'HIGH' : 'MEDIUM';

        let status: ProposalStatus = 'PENDING_APPROVAL';
        if (hasVanityDegradation) {
          status = 'REJECTED';
        } else if (confidence === 'LOW') {
          status = 'EXPERIMENT_REQUIRED';
        }

        const proposal = await this.optRepo.createProposal({
          targetType: 'OPPORTUNITY_SCORING',
          targetScope,
          currentConfiguration: currentConfig,
          proposedConfiguration: proposedConfig,
          supportingLearningIds: [learning.id],
          supportingEvaluationIds: learning.supportingEvaluationIds,
          evidenceSummary: learning.observationSummary,
          rationale: learning.insightStatement,
          expectedImpact: learning.recommendationStatement,
          confidence,
          riskLevel,
          rollbackConfiguration: currentConfig,
          expiresAt: learning.validUntil,
        });

        if (status as ProposalStatus !== 'DRAFT') {
          await this.optRepo.updateProposalStatus(proposal.id, status);
          proposal.status = status;
        }

        proposals.push(proposal);
      } else {
        // Content Strategy / Hook / CTA / Format Selection Proposal
        const currentConfig = {
          preferredHookTypes: ['PROBLEM'],
          preferredFormats: ['SHORT_FORM_VIDEO'],
          priorityMultiplier: 1.0,
        };

        let proposedHook = 'QUESTION';
        if (learning.insightStatement.toLowerCase().includes('problem')) proposedHook = 'PROBLEM';
        else if (learning.insightStatement.toLowerCase().includes('how_to')) proposedHook = 'HOW_TO';

        const proposedConfig = {
          preferredHookTypes: [proposedHook],
          preferredFormats: targetScope.contentFormat ? [targetScope.contentFormat] : ['SHORT_FORM_VIDEO'],
          priorityMultiplier: 1.35,
          rationale: learning.insightStatement,
        };

        const riskLevel: ProposalRiskLevel = targetScope.channel ? 'LOW' : 'MEDIUM';
        let status: ProposalStatus = 'PENDING_APPROVAL';

        if (hasVanityDegradation) {
          status = 'REJECTED';
        } else if (confidence === 'LOW') {
          status = 'EXPERIMENT_REQUIRED';
        }

        const proposal = await this.optRepo.createProposal({
          targetType: 'CONTENT_STRATEGY',
          targetScope,
          currentConfiguration: currentConfig,
          proposedConfiguration: proposedConfig,
          supportingLearningIds: [learning.id],
          supportingEvaluationIds: learning.supportingEvaluationIds,
          evidenceSummary: learning.observationSummary,
          rationale: learning.insightStatement,
          expectedImpact: learning.recommendationStatement,
          confidence,
          riskLevel,
          rollbackConfiguration: currentConfig,
          expiresAt: learning.validUntil,
        });

        if (status as ProposalStatus !== 'DRAFT') {
          await this.optRepo.updateProposalStatus(proposal.id, status);
          proposal.status = status;
        }

        proposals.push(proposal);
      }
    }

    return proposals;
  }
}
