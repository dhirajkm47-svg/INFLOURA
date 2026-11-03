import type { TrendLifecycle, TrendScoreBreakdown } from './types.js';

/**
 * Classifies the evidence-backed lifecycle state for a trend
 */
export function classifyTrendLifecycle(
  signalsCount: number,
  uniqueDomainCount: number,
  score: TrendScoreBreakdown
): TrendLifecycle {
  // 1. Insufficient evidence
  if (signalsCount < 1 || score.confidenceScore < 0.30) {
    return 'UNKNOWN';
  }

  // 2. GROWING: High corroboration, high diversity, and fresh momentum
  if (
    uniqueDomainCount >= 3 &&
    score.confidenceScore >= 0.55 &&
    score.recencyScore >= 0.60
  ) {
    return 'GROWING';
  }

  // 3. EMERGING: Fresh signals, novel emergence with fewer independent domains
  if (
    score.recencyScore >= 0.70 &&
    uniqueDomainCount < 3 &&
    score.confidenceScore >= 0.35
  ) {
    return 'EMERGING';
  }

  // 4. STABLE: Multi-source consensus but moderate/decayed recency
  if (
    uniqueDomainCount >= 2 &&
    score.confidenceScore >= 0.45 &&
    score.recencyScore >= 0.35
  ) {
    return 'STABLE';
  }

  // 5. DECLINING: Old or decaying evidence
  if (score.recencyScore < 0.35 && signalsCount >= 2) {
    return 'DECLINING';
  }

  return 'UNKNOWN';
}
