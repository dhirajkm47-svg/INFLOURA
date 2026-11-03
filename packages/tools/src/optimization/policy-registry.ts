import type {
  ContentStrategyRules,
  OpportunityScoringWeights,
  OptimizationPolicyVersion,
  OptimizationProposal,
  PolicyScope,
} from '@infloura/schemas';
import type { IOptimizationRepository } from './repository.interface.js';
import type { ResolvedPolicy, RollbackPolicyInput, RollbackPolicyResult } from './types.js';
import {
  calculateScopeSpecificity,
  computeCanonicalConfigurationHash,
} from './hasher.js';
import { SCORING_WEIGHTS } from '../opportunity-engine/scoring.js';
import {
  ConflictingPolicyError,
  InvalidWeightConfigurationError,
  PolicyNotFoundError,
} from './errors.js';

export class PolicyRegistry {
  constructor(private readonly optRepo: IOptimizationRepository) {}

  /**
   * Deterministically resolves applicable OpportunityScoringWeights for a target scope.
   * Resolves most-specific matching policy, falls back to baseline, fails closed on conflicts.
   */
  public async resolveScoringWeights(
    scope: PolicyScope
  ): Promise<ResolvedPolicy<OpportunityScoringWeights>> {
    const activePolicies = await this.optRepo.getActivePolicies('OPPORTUNITY_SCORING');
    const matched = this.filterAndScoreMatchingPolicies(activePolicies, scope);

    if (matched.length === 0) {
      // Default System Baseline (Step 11)
      const baselineConfig: OpportunityScoringWeights = {
        relevance: SCORING_WEIGHTS.RELEVANCE,
        audienceFit: SCORING_WEIGHTS.AUDIENCE_FIT,
        confidence: SCORING_WEIGHTS.CONFIDENCE,
        urgency: SCORING_WEIGHTS.URGENCY,
        feasibility: SCORING_WEIGHTS.FEASIBILITY,
      };

      return {
        policyVersionId: 'pol_baseline_default_scoring',
        versionNumber: 1,
        targetType: 'OPPORTUNITY_SCORING',
        scope: {},
        configuration: baselineConfig,
        isDefaultBaseline: true,
        specificityScore: 0,
      };
    }

    // Top ranked policy by specificity
    const topScore = matched[0]!.score;
    const topCandidates = matched.filter((m) => m.score === topScore);

    if (topCandidates.length > 1) {
      // Check if configurations are identical or conflicting
      const firstHash = topCandidates[0]!.policy.configurationHash;
      const isConflicting = topCandidates.some((c) => c.policy.configurationHash !== firstHash);

      if (isConflicting) {
        throw new ConflictingPolicyError(
          `Equal-specificity policy conflict detected for target type "OPPORTUNITY_SCORING" (score ${topScore}). Failing closed.`
        );
      }
    }

    const winningPolicy = topCandidates[0]!.policy;
    const config = winningPolicy.configuration as unknown as OpportunityScoringWeights;

    // Validate safe bounds and sum
    this.validateScoringWeights(config);

    return {
      policyVersionId: winningPolicy.id,
      versionNumber: winningPolicy.versionNumber,
      targetType: 'OPPORTUNITY_SCORING',
      scope: winningPolicy.scope,
      configuration: config,
      isDefaultBaseline: false,
      specificityScore: topScore,
    };
  }

  /**
   * Deterministically resolves ContentStrategyRules for a target scope.
   */
  public async resolveStrategyRules(
    scope: PolicyScope
  ): Promise<ResolvedPolicy<ContentStrategyRules>> {
    const activePolicies = await this.optRepo.getActivePolicies('CONTENT_STRATEGY');
    const matched = this.filterAndScoreMatchingPolicies(activePolicies, scope);

    if (matched.length === 0) {
      // Default System Baseline (Step 12)
      const baselineRules: ContentStrategyRules = {
        preferredHookTypes: ['PROBLEM', 'QUESTION'],
        preferredFormats: ['SHORT_FORM_VIDEO', 'CAROUSEL'],
        preferredCtas: ['SIGNUP_FREE_TRIAL', 'VISIT_WEBSITE'],
        preferredPositioning: ['PROBLEM_FIRST', 'OUTCOME_FIRST'],
        preferredNarratives: ['PROBLEM_INSIGHT_SOLUTION'],
        priorityMultiplier: 1.0,
      };

      return {
        policyVersionId: 'pol_baseline_default_strategy',
        versionNumber: 1,
        targetType: 'CONTENT_STRATEGY',
        scope: {},
        configuration: baselineRules,
        isDefaultBaseline: true,
        specificityScore: 0,
      };
    }

    const topScore = matched[0]!.score;
    const topCandidates = matched.filter((m) => m.score === topScore);

    if (topCandidates.length > 1) {
      const firstHash = topCandidates[0]!.policy.configurationHash;
      const isConflicting = topCandidates.some((c) => c.policy.configurationHash !== firstHash);

      if (isConflicting) {
        throw new ConflictingPolicyError(
          `Equal-specificity policy conflict detected for target type "CONTENT_STRATEGY" (score ${topScore}). Failing closed.`
        );
      }
    }

    const winningPolicy = topCandidates[0]!.policy;
    const config = winningPolicy.configuration as unknown as ContentStrategyRules;

    return {
      policyVersionId: winningPolicy.id,
      versionNumber: winningPolicy.versionNumber,
      targetType: 'CONTENT_STRATEGY',
      scope: winningPolicy.scope,
      configuration: config,
      isDefaultBaseline: false,
      specificityScore: topScore,
    };
  }

  /**
   * Atomically activates an approved proposal into an immutable policy version.
   */
  public async activateProposal(
    proposal: OptimizationProposal,
    activatedBy: string
  ): Promise<OptimizationPolicyVersion> {
    const configHash = computeCanonicalConfigurationHash(proposal.proposedConfiguration);

    // 1. Locate previous active policy for this targetType & scope
    const existingActive = await this.optRepo.getActivePolicies(proposal.targetType);
    const prevMatching = existingActive.find(
      (p) => JSON.stringify(p.scope) === JSON.stringify(proposal.targetScope)
    );

    // 2. Create immutable new policy version
    const newPolicy = await this.optRepo.createPolicyVersion({
      targetType: proposal.targetType,
      scope: proposal.targetScope,
      configuration: proposal.proposedConfiguration,
      configurationHash: configHash,
      proposalId: proposal.id,
      parentVersionId: prevMatching ? prevMatching.id : null,
      activatedBy,
    });

    // 3. Supersede all previous matching versions
    for (const p of existingActive) {
      if (JSON.stringify(p.scope) === JSON.stringify(proposal.targetScope)) {
        await this.optRepo.updatePolicyStatus(p.id, 'SUPERSEDED');
      }
    }

    // 4. Update proposal status
    await this.optRepo.updateProposalStatus(proposal.id, 'ACTIVATED');

    // 5. Record Audit
    await this.optRepo.recordAuditEntry({
      policyId: newPolicy.id,
      proposalId: proposal.id,
      actionType: 'POLICY_ACTIVATED',
      actorType: activatedBy.startsWith('human:') || activatedBy.startsWith('usr_') ? 'HUMAN_OPERATOR' : 'SYSTEM',
      actorId: activatedBy,
      details: {
        versionNumber: newPolicy.versionNumber,
        targetType: newPolicy.targetType,
        configurationHash: configHash,
      },
    });

    return newPolicy;
  }

  /**
   * Atomically rolls back an active policy to a previous historical version.
   */
  public async rollbackPolicy(input: RollbackPolicyInput): Promise<RollbackPolicyResult> {
    const targetPolicy = await this.optRepo.getPolicyById(input.rollbackToVersionId);
    if (!targetPolicy) {
      throw new PolicyNotFoundError(
        `Rollback target policy "${input.rollbackToVersionId}" does not exist.`
      );
    }

    // Find currently active policies of this targetType & scope and mark them rolled back
    const activePolicies = await this.optRepo.getActivePolicies(input.targetType);
    for (const p of activePolicies) {
      if (JSON.stringify(p.scope) === JSON.stringify(targetPolicy.scope) && p.id !== targetPolicy.id) {
        await this.optRepo.updatePolicyStatus(p.id, 'ROLLED_BACK');
      }
    }

    // Reactivate target version
    await this.optRepo.updatePolicyStatus(targetPolicy.id, 'ACTIVE');

    // Record Audit
    const auditEntry = await this.optRepo.recordAuditEntry({
      policyId: targetPolicy.id,
      actionType: 'POLICY_ROLLED_BACK',
      actorType: 'HUMAN_OPERATOR',
      actorId: input.actorId,
      details: {
        restoredVersionNumber: targetPolicy.versionNumber,
        targetType: input.targetType,
        reason: input.reason,
      },
    });

    return {
      restoredPolicyVersion: { ...targetPolicy, status: 'ACTIVE' },
      auditEntryId: auditEntry.id,
    };
  }

  /**
   * Filters policies matching the query scope and ranks by specificity.
   */
  private filterAndScoreMatchingPolicies(
    policies: OptimizationPolicyVersion[],
    queryScope: PolicyScope
  ): Array<{ policy: OptimizationPolicyVersion; score: number }> {
    const matched: Array<{ policy: OptimizationPolicyVersion; score: number }> = [];

    for (const policy of policies) {
      const pScope = policy.scope;
      let isMatch = true;

      if (pScope.channel && pScope.channel !== queryScope.channel) isMatch = false;
      if (pScope.targetAudience && pScope.targetAudience !== queryScope.targetAudience) isMatch = false;
      if (pScope.funnelStage && pScope.funnelStage !== queryScope.funnelStage) isMatch = false;
      if (pScope.contentFormat && pScope.contentFormat !== queryScope.contentFormat) isMatch = false;
      if (pScope.contentPillar && pScope.contentPillar !== queryScope.contentPillar) isMatch = false;
      if (pScope.targetOutcome && pScope.targetOutcome !== queryScope.targetOutcome) isMatch = false;

      if (isMatch) {
        matched.push({
          policy,
          score: calculateScopeSpecificity(pScope),
        });
      }
    }

    // Sort descending by specificity score
    return matched.sort((a, b) => b.score - a.score);
  }

  /**
   * Validates scoring weight boundaries
   */
  private validateScoringWeights(weights: OpportunityScoringWeights): void {
    const sum =
      weights.relevance +
      weights.audienceFit +
      weights.confidence +
      weights.urgency +
      weights.feasibility;

    if (Math.abs(sum - 1.0) > 0.001) {
      throw new InvalidWeightConfigurationError(
        `Scoring weights sum must equal 1.0 (current sum: ${sum.toFixed(4)}).`
      );
    }

    const min = 0.05;
    const max = 0.6;
    for (const [key, val] of Object.entries(weights)) {
      if (typeof val === 'number' && (val < min || val > max)) {
        throw new InvalidWeightConfigurationError(
          `Weight "${key}" value (${val}) is outside safe range [${min}, ${max}].`
        );
      }
    }
  }
}
