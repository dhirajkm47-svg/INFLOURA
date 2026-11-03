import type {
  LearningCategory,
  MarketingLearningRecord,
  PerformanceEvaluation,
} from '@infloura/schemas';
import type {
  ContradictionResolutionResult,
  DeterministicConfidenceInput,
  DeterministicConfidenceResult,
} from './types.js';
import { CATEGORY_VALIDITY_DAYS } from './types.js';

export class MemoryGovernanceEngine {
  /**
   * Deterministically calculates confidence level and evidence grade.
   * Prevents LLM self-declaration and enforces strict sample-size guards.
   */
  public static calculateConfidence(
    input: DeterministicConfidenceInput
  ): DeterministicConfidenceResult {
    const { evaluations, hasConfoundingFactors } = input;
    const sampleSize = evaluations.length;

    if (sampleSize === 0) {
      return {
        confidenceLevel: 'LOW',
        evidenceGrade: 'INSUFFICIENT',
        sampleSize: 0,
        isN1Extrapolation: false,
        hasVanityDegradation: false,
        scoreRationale: 'Zero supporting performance evaluations provided.',
      };
    }

    const isN1Extrapolation = sampleSize === 1;

    // Check for vanity degradation: positive view/reach lift with negative conversion lift
    const hasVanityDegradation = evaluations.some((e) => {
      const isConversionFunnel =
        e.funnelStage.includes('BOFU') ||
        e.funnelStage.includes('CONVERSION') ||
        e.funnelStage.includes('MOFU');
      if (isConversionFunnel) {
        if (
          (e.primaryMetric === 'signups' || e.primaryMetric === 'leads' || e.primaryMetric === 'conversions') &&
          e.relativeLift !== null &&
          e.relativeLift <= -10
        ) {
          return true;
        }
      }
      return false;
    });

    // Check performance consistency
    const positiveLifts = evaluations.filter(
      (e) =>
        (e.relativeLift !== null && e.relativeLift > 0) ||
        e.performanceGrade === 'STRONG_OUTPERFORMER' ||
        e.performanceGrade === 'MODERATE_OUTPERFORMER'
    );
    const consistencyRatio = positiveLifts.length / sampleSize;

    const strongEvaluations = evaluations.filter((e) => e.evidenceStrength === 'STRONG');

    // Deterministic Rule Engine
    if (hasVanityDegradation) {
      return {
        confidenceLevel: 'LOW',
        evidenceGrade: 'INSUFFICIENT',
        sampleSize,
        isN1Extrapolation,
        hasVanityDegradation: true,
        scoreRationale: 'Vanity metric trap detected: conversions dropped by >=10% despite activity.',
      };
    }

    if (hasConfoundingFactors) {
      return {
        confidenceLevel: 'LOW',
        evidenceGrade: 'DIRECTIONAL_ONLY',
        sampleSize,
        isN1Extrapolation,
        hasVanityDegradation: false,
        scoreRationale: 'Confounding variables detected; evidence is correlated rather than causal.',
      };
    }

    // Strict N=1 single-sample rule: N=1 is always LOW confidence (DIRECTIONAL_ONLY)
    if (isN1Extrapolation) {
      return {
        confidenceLevel: 'LOW',
        evidenceGrade: 'DIRECTIONAL_ONLY',
        sampleSize: 1,
        isN1Extrapolation: true,
        hasVanityDegradation: false,
        scoreRationale: 'Single evaluation observation (N=1); directional hypothesis only. Requires replication before strategy promotion.',
      };
    }

    // High confidence requires: sampleSize >= 10, >= 85% consistency, >= 5 strong evaluations
    if (sampleSize >= 10 && consistencyRatio >= 0.85 && strongEvaluations.length >= 5) {
      return {
        confidenceLevel: 'HIGH',
        evidenceGrade: 'STRONG',
        sampleSize,
        isN1Extrapolation: false,
        hasVanityDegradation: false,
        scoreRationale: `Validated across N=${sampleSize} evaluations with ${(consistencyRatio * 100).toFixed(0)}% consistency and high attribution strength.`,
      };
    }

    // Medium confidence requires: sampleSize >= 3 with consistency >= 70%
    if (sampleSize >= 3 && consistencyRatio >= 0.7) {
      return {
        confidenceLevel: 'MEDIUM',
        evidenceGrade: 'MODERATE',
        sampleSize,
        isN1Extrapolation: false,
        hasVanityDegradation: false,
        scoreRationale: `Replicated across N=${sampleSize} evaluations with ${(consistencyRatio * 100).toFixed(0)}% positive lift consistency.`,
      };
    }

    return {
      confidenceLevel: 'LOW',
      evidenceGrade: 'DIRECTIONAL_ONLY',
      sampleSize,
      isN1Extrapolation: false,
      hasVanityDegradation: false,
      scoreRationale: `Small sample size (N=${sampleSize}) or mixed consistency (${(consistencyRatio * 100).toFixed(0)}%).`,
    };
  }

  /**
   * Calculates expiration timestamp based on category-appropriate validity window.
   */
  public static calculateValidityWindow(
    category: LearningCategory,
    customDays?: number
  ): string {
    const days = customDays ?? CATEGORY_VALIDITY_DAYS[category] ?? 60;
    return new Date(Date.now() + days * 86400000).toISOString();
  }

  /**
   * Determines whether an incoming evaluation contradicts an existing active learning.
   */
  public static evaluateContradiction(
    existingLearning: MarketingLearningRecord,
    newEvaluation: PerformanceEvaluation,
    newSampleSize: number = 1,
    evaluationScope?: { channel?: string; targetAudience?: string }
  ): ContradictionResolutionResult {
    const isOverlappingScope =
      (!evaluationScope?.channel || !existingLearning.scope.channel || existingLearning.scope.channel === evaluationScope.channel) &&
      (!evaluationScope?.targetAudience || !existingLearning.scope.targetAudience || existingLearning.scope.targetAudience === evaluationScope.targetAudience) &&
      (!existingLearning.scope.funnelStage || existingLearning.scope.funnelStage === newEvaluation.funnelStage);

    if (!isOverlappingScope) {
      return {
        action: 'NO_CONFLICT',
        existingLearningId: existingLearning.id,
        reason: 'New evaluation is outside the scope of the existing learning.',
      };
    }

    const isNegativeLift =
      (newEvaluation.relativeLift !== null && newEvaluation.relativeLift <= -15) ||
      newEvaluation.performanceGrade === 'UNDERPERFORMING';

    const isPositiveLift =
      (newEvaluation.relativeLift !== null && newEvaluation.relativeLift > 10) ||
      newEvaluation.performanceGrade === 'STRONG_OUTPERFORMER';

    if (!isNegativeLift && !isPositiveLift) {
      return {
        action: 'NO_CONFLICT',
        existingLearningId: existingLearning.id,
        reason: 'New evaluation shows neutral or insignificant variance.',
      };
    }

    if (isNegativeLift) {
      // Stronger evidence check for supersession
      if (newSampleSize >= existingLearning.sampleSize * 2 && newEvaluation.evidenceStrength === 'STRONG') {
        return {
          action: 'SUPERSEDED',
          existingLearningId: existingLearning.id,
          reason: `New evaluation with sample size N=${newSampleSize} demonstrates negative lift, superseding older N=${existingLearning.sampleSize} learning.`,
          recommendedExperimentHypothesis: `Re-evaluate whether ${existingLearning.insightStatement} holds true under current platform dynamics.`,
        };
      }

      return {
        action: 'MARKED_CONTESTED',
        existingLearningId: existingLearning.id,
        reason: `New evaluation contradicts existing insight (${newEvaluation.relativeLift}% lift vs previous positive record). Learning marked CONTESTED.`,
        recommendedExperimentHypothesis: `Run A/B experiment to resolve contradiction on ${existingLearning.scope.contentFormat || 'format'} for ${existingLearning.scope.targetAudience || 'audience'}.`,
      };
    }

    // Positive confirmation
    return {
      action: 'CONFIRMED_REPLICATED',
      existingLearningId: existingLearning.id,
      reason: `New positive evaluation confirms existing learning (grade: ${newEvaluation.performanceGrade}).`,
    };
  }
}
