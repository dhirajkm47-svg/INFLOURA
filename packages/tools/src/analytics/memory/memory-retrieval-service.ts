import type { MarketingLearningRecord } from '@infloura/schemas';
import type {
  MemoryQueryOptions,
  MemoryQueryScope,
  MemoryRetrievalResult,
  ScoredLearningRecord,
} from './types.js';

export class MemoryRetrievalService {
  /**
   * Retrieves and ranks relevant marketing memories based on scope alignment,
   * deterministic confidence, recency decay, and lifecycle status.
   */
  public static retrieveLearnings(
    learnings: MarketingLearningRecord[],
    options: MemoryQueryOptions
  ): MemoryRetrievalResult {
    const { scope, category, includeContested = false, includeExpired = false, limit = 3 } = options;
    const nowMs = Date.now();

    const applicableLearnings: ScoredLearningRecord[] = [];
    const experimentHypotheses: ScoredLearningRecord[] = [];
    let filteredOutCount = 0;

    for (const learning of learnings) {
      // 1. Category Filter
      if (category && learning.learningCategory !== category) {
        filteredOutCount++;
        continue;
      }

      // 2. Expiration Check & Recency Decay
      let isExpired = false;
      let recencyDecayFactor = 1.0;
      if (learning.validUntil) {
        const validUntilMs = new Date(learning.validUntil).getTime();
        const createdAtMs = new Date(learning.createdAt).getTime();
        const totalWindowMs = Math.max(1, validUntilMs - createdAtMs);
        const elapsedMs = nowMs - createdAtMs;

        if (nowMs > validUntilMs) {
          isExpired = true;
          recencyDecayFactor = 0.0;
        } else {
          // Half-life linear decay after 50% elapsed
          const elapsedRatio = elapsedMs / totalWindowMs;
          if (elapsedRatio > 0.5) {
            recencyDecayFactor = Math.max(0.2, 1.0 - (elapsedRatio - 0.5));
          }
        }
      }

      if (isExpired && !includeExpired) {
        filteredOutCount++;
        continue;
      }

      // 3. Status Filter
      const status = learning.learningStatus || 'ACTIVE';
      if (status === 'SUPERSEDED' || status === 'ARCHIVED') {
        filteredOutCount++;
        continue;
      }

      if (status === 'CONTESTED' && !includeContested) {
        // Route contested learnings as experiment hypotheses rather than active guidance
        experimentHypotheses.push({
          learning,
          relevanceScore: 0.5 * recencyDecayFactor,
          scopeMatchGrade: 'PARTIAL',
          recencyDecayFactor,
          isDirectlyApplicable: false,
          recommendedAction: 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
        });
        continue;
      }

      // 4. Scope Alignment Scoring
      const { score: scopeScore, matchGrade } = this.calculateScopeMatch(learning.scope, scope);

      if (matchGrade === 'MISMATCH') {
        filteredOutCount++;
        continue;
      }

      // Confidence Weighting
      const confidenceWeight =
        learning.confidenceLevel === 'HIGH' ? 1.0 : learning.confidenceLevel === 'MEDIUM' ? 0.7 : 0.4;

      const relevanceScore = scopeScore * confidenceWeight * recencyDecayFactor;

      const isDirectlyApplicable =
        (matchGrade === 'EXACT' || matchGrade === 'PARTIAL') &&
        (learning.confidenceLevel === 'HIGH' || learning.confidenceLevel === 'MEDIUM') &&
        !isExpired &&
        status !== 'CONTESTED';

      const scoredRecord: ScoredLearningRecord = {
        learning,
        relevanceScore,
        scopeMatchGrade: matchGrade,
        recencyDecayFactor,
        isDirectlyApplicable,
        recommendedAction: isDirectlyApplicable
          ? 'APPLY_AS_STRATEGY_GUIDANCE'
          : 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
      };

      if (isDirectlyApplicable) {
        applicableLearnings.push(scoredRecord);
      } else {
        experimentHypotheses.push(scoredRecord);
      }
    }

    // Sort by relevance score descending
    applicableLearnings.sort((a, b) => b.relevanceScore - a.relevanceScore);
    experimentHypotheses.sort((a, b) => b.relevanceScore - a.relevanceScore);

    return {
      queryScope: scope,
      applicableLearnings: applicableLearnings.slice(0, limit),
      experimentHypotheses: experimentHypotheses.slice(0, limit),
      filteredOutCount,
    };
  }

  private static calculateScopeMatch(
    learningScope: MarketingLearningRecord['scope'],
    queryScope: MemoryQueryScope
  ): { score: number; matchGrade: 'EXACT' | 'PARTIAL' | 'GLOBAL_ONLY' | 'MISMATCH' } {
    let matchedDimensions = 0;
    let checkedDimensions = 0;

    // 1. Channel Match
    if (learningScope.channel && queryScope.channel) {
      checkedDimensions++;
      if (learningScope.channel.toUpperCase() === queryScope.channel.toUpperCase()) {
        matchedDimensions++;
      } else {
        return { score: 0.0, matchGrade: 'MISMATCH' };
      }
    }

    // 2. Audience Match
    if (learningScope.targetAudience && queryScope.targetAudience) {
      checkedDimensions++;
      const lAud = learningScope.targetAudience.toLowerCase();
      const qAud = queryScope.targetAudience.toLowerCase();
      if (lAud === qAud || lAud.includes(qAud) || qAud.includes(lAud)) {
        matchedDimensions++;
      } else {
        return { score: 0.0, matchGrade: 'MISMATCH' };
      }
    }

    // 3. Funnel Stage Match
    if (learningScope.funnelStage && queryScope.funnelStage) {
      checkedDimensions++;
      if (learningScope.funnelStage.toUpperCase() === queryScope.funnelStage.toUpperCase()) {
        matchedDimensions++;
      } else {
        return { score: 0.0, matchGrade: 'MISMATCH' };
      }
    }

    // 4. Content Format Match
    if (learningScope.contentFormat && queryScope.contentFormat) {
      checkedDimensions++;
      if (learningScope.contentFormat.toUpperCase() === queryScope.contentFormat.toUpperCase()) {
        matchedDimensions++;
      } else {
        return { score: 0.0, matchGrade: 'MISMATCH' };
      }
    }

    // 5. Content Pillar Match
    if (learningScope.contentPillar && queryScope.contentPillar) {
      checkedDimensions++;
      if (learningScope.contentPillar.toUpperCase() === queryScope.contentPillar.toUpperCase()) {
        matchedDimensions++;
      }
    }

    let totalQueryDims = 0;
    if (queryScope.channel) totalQueryDims++;
    if (queryScope.targetAudience) totalQueryDims++;
    if (queryScope.funnelStage) totalQueryDims++;
    if (queryScope.contentFormat) totalQueryDims++;
    if (queryScope.contentPillar) totalQueryDims++;

    let totalLearningDims = 0;
    if (learningScope.channel) totalLearningDims++;
    if (learningScope.targetAudience) totalLearningDims++;
    if (learningScope.funnelStage) totalLearningDims++;
    if (learningScope.contentFormat) totalLearningDims++;
    if (learningScope.contentPillar) totalLearningDims++;

    if (checkedDimensions === 0) {
      // Global scope learning
      return { score: 0.5, matchGrade: 'GLOBAL_ONLY' };
    }

    const matchRatio = matchedDimensions / checkedDimensions;
    const isFullyCovered = matchedDimensions === totalQueryDims && totalLearningDims === totalQueryDims;

    if (matchRatio === 1.0 && isFullyCovered) {
      return { score: 1.0, matchGrade: 'EXACT' };
    }
    if (matchRatio === 1.0 || matchRatio >= 0.5) {
      return { score: 0.75, matchGrade: 'PARTIAL' };
    }

    return { score: 0.0, matchGrade: 'MISMATCH' };
  }
}
