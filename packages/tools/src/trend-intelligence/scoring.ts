import type {
  ExtractedResearchSignal,
  TrendCategory,
  TrendScoreBreakdown,
} from './types.js';

const DECAY_LAMBDA = 0.0231; // 30-day half-life for exponential recency decay
export const UNDATED_SIGNAL_RECENCY_SCORE = 0.35;
export const CLOCK_SKEW_TOLERANCE_MS = 60_000;

/**
 * 1. Evidence Strength Calculation
 * Based on effective citation volume (penalizing syndicated copies)
 */
export function calculateEvidenceStrength(
  totalSignalsCount: number,
  syndicatedCount: number
): number {
  if (totalSignalsCount === 0) return 0;

  // Syndicated copies contribute only 0.2 of an independent signal
  const independentCount = totalSignalsCount - syndicatedCount;
  const effectiveCount = independentCount + syndicatedCount * 0.2;

  // Normalized to 1.0 at 5 effective citations
  const rawScore = Math.min(1.0, effectiveCount / 5.0);
  return Number(rawScore.toFixed(3));
}

const HOSTNAME_LABEL_REGEX =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

const COMMON_PREFIX_REGEX =
  /^(www\d*|blog|news|app|m|docs|cdn|media)\./;

/**
 * Normalizes a domain or hostname string using zero-dependency common-prefix stripping.
 * Enforces strict ASCII DNS hostname contract without permissive repairs.
 * Explicitly rejects ports, whitespace, URL components, brackets, underscores, and sentinels.
 */
export function normalizeDomainString(rawDomain: unknown): string {
  if (!rawDomain || typeof rawDomain !== 'string') return '';

  // Strict whitespace rejection: no leading, trailing, or internal whitespace (no silent trim)
  if (/\s/.test(rawDomain)) {
    return '';
  }

  // Strict character rejection: no colons/ports, URL schemes, credentials, paths, query, fragments, brackets, underscores
  if (/[\/?#@\[\]_:]/.test(rawDomain) || /[^a-zA-Z0-9.-]/.test(rawDomain)) {
    return '';
  }

  const host = rawDomain.toLowerCase();

  // Hostname length & dot structure validation
  if (
    !host ||
    host.length > 253 ||
    !host.includes('.') ||
    host.startsWith('.') ||
    host.endsWith('.') ||
    host.includes('..')
  ) {
    return '';
  }

  // Validate each hostname label BEFORE common-prefix normalization
  const labels = host.split('.');
  if (labels.length < 2) return '';

  for (const label of labels) {
    if (label.length === 0 || label.length > 63) {
      return '';
    }
    if (!HOSTNAME_LABEL_REGEX.test(label)) {
      return '';
    }
  }

  // Sentinel rejection
  if (
    host === 'unknown' ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === 'null' ||
    host === 'undefined'
  ) {
    return '';
  }

  // Apply standardized common-prefix stripping
  return host.replace(COMMON_PREFIX_REGEX, '');
}

/**
 * 2. Source / Domain Diversity Calculation
 * Ratio of unique independent domains to total citations
 * Calibrated aggregate diversity heuristic:
 * - If N <= 0 or U <= 1, return 0.
 * - Otherwise: round3(min(1, (U - 1) / 2) * min(U, N) / N)
 * where N = totalSignalsCount, U = uniqueDomainCount.
 */
export function calculateSourceDiversity(
  totalSignalsCount: number,
  uniqueDomainCount: number
): number {
  if (totalSignalsCount <= 0 || uniqueDomainCount <= 1) return 0;

  const N = totalSignalsCount;
  const U = uniqueDomainCount;

  const diversity = Math.min(1.0, (U - 1) / 2.0) * (Math.min(U, N) / N);
  return Number(Math.min(1.0, Math.max(0.0, diversity)).toFixed(3));
}

/**
 * 3. Recency Decay Calculation
 * Exponential decay with 30-day half-life: e^(-lambda * dt_days)
 */
export function calculateRecencyScore(
  signals: ExtractedResearchSignal[],
  referenceTimeMs: number = Date.now()
): number {
  if (signals.length === 0) return 0;

  let totalRecency = 0;

  for (const sig of signals) {
    if (!sig.publishedAt || typeof sig.publishedAt !== 'string' || sig.publishedAt.trim().length === 0) {
      totalRecency += UNDATED_SIGNAL_RECENCY_SCORE;
      continue;
    }

    const parsedTime = Date.parse(sig.publishedAt.trim());
    if (isNaN(parsedTime)) {
      totalRecency += UNDATED_SIGNAL_RECENCY_SCORE;
      continue;
    }

    const diffMs = referenceTimeMs - parsedTime;

    // Future timestamp beyond exact 60-second skew boundary receives undated penalty
    if (diffMs < -CLOCK_SKEW_TOLERANCE_MS) {
      totalRecency += UNDATED_SIGNAL_RECENCY_SCORE;
      continue;
    }

    const daysElapsed = Math.max(0, diffMs / (1000 * 60 * 60 * 24));
    const recency = Math.exp(-DECAY_LAMBDA * daysElapsed);
    totalRecency += recency;
  }

  const avgRecency = totalRecency / signals.length;
  return Number(Math.min(1.0, Math.max(0.0, avgRecency)).toFixed(3));
}

/**
 * 4. InstaFlow Relevance Scoring
 * Evaluates semantic and keyword alignment with InstaFlow core marketing value props
 */
export function calculateInstaFlowRelevance(
  keywords: string[],
  category: TrendCategory
): number {
  const keywordSet = new Set(keywords.map((k) => k.toLowerCase()));
  let score = 0.2; // Baseline relevance

  // Category weight
  switch (category) {
    case 'DM_AUTOMATION':
      score += 0.45;
      break;
    case 'INSTAGRAM':
    case 'LEAD_GENERATION':
      score += 0.35;
      break;
    case 'CREATOR_ECONOMY':
    case 'AI_MARKETING':
    case 'CONTENT_FORMAT':
      score += 0.25;
      break;
    case 'AUDIENCE_BEHAVIOR':
    case 'COMPETITOR_ACTIVITY':
      score += 0.15;
      break;
    default:
      score += 0.05;
      break;
  }

  // Key phrase additions
  const highImpactPillars = ['dm', 'inbox', 'automation', 'funnel', 'conversion', 'reels', 'creator'];
  for (const pillar of highImpactPillars) {
    if (keywordSet.has(pillar)) {
      score += 0.05;
    }
  }

  return Number(Math.min(1.0, Math.max(0.0, score)).toFixed(3));
}

/**
 * 4b. Business-Agnostic Brand Relevance Scoring
 * Evaluates token overlap between clustered trend signals and custom corePillars
 * when targeting a brand other than InstaFlow.
 */
export function calculateBrandRelevance(
  keywords: string[],
  titleAndSummary: string,
  corePillars: string[]
): number {
  const signalText = `${keywords.join(' ')} ${titleAndSummary}`.toLowerCase();
  const signalTokens = new Set(
    signalText
      .replace(/[^\w\s-]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3)
  );

  const pillarTokens = Array.from(
    new Set(
      corePillars
        .join(' ')
        .toLowerCase()
        .replace(/[^\w\s-]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3)
    )
  );

  if (pillarTokens.length === 0) {
    return 0.5;
  }

  let matchedCount = 0;
  for (const token of pillarTokens) {
    if (signalTokens.has(token)) {
      matchedCount++;
    }
  }

  const overlapRatio = matchedCount / Math.min(pillarTokens.length, 8);
  // Provide baseline 0.35 for topical search results matching user query, scaled up to 0.95
  const rawScore = Math.min(0.95, 0.35 + overlapRatio * 0.60);
  return Number(rawScore.toFixed(3));
}

/**
 * 5. Composite Confidence Scoring
 * Bounded linear combination of Evidence, Diversity, Recency, and Relevance
 */
export function calculateCompositeConfidence(
  evidenceStrength: number,
  sourceDiversity: number,
  recencyScore: number,
  instaFlowRelevance: number
): TrendScoreBreakdown {
  const confidenceScore =
    0.35 * evidenceStrength +
    0.25 * sourceDiversity +
    0.20 * recencyScore +
    0.20 * instaFlowRelevance;

  const boundedConfidence = Number(Math.min(1.0, Math.max(0.0, confidenceScore)).toFixed(3));

  return {
    evidenceStrength,
    sourceDiversity,
    recencyScore,
    instaFlowRelevance,
    confidenceScore: boundedConfidence,
  };
}
