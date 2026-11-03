import type { TrendSignal } from '../trend-intelligence/types.js';
import type {
  OpportunityScoreBreakdown,
  OpportunityType,
  QualitativeLevel,
  TargetAudience,
} from './types.js';

/**
 * V1 Deterministic Scoring Weight Constants
 * Note: These weights are domain heuristics, not an empirical revenue forecast.
 */
export const SCORING_WEIGHTS = {
  RELEVANCE: 0.30,
  AUDIENCE_FIT: 0.25,
  CONFIDENCE: 0.20,
  URGENCY: 0.15,
  FEASIBILITY: 0.10,
} as const;

/**
 * Sensitive and high-risk terms that should elevate risk or trigger caution
 */
const SENSITIVE_KEYWORDS = [
  'protest',
  'tragedy',
  'crisis',
  'lawsuit',
  'election',
  'political',
  'violence',
  'war',
  'scandal',
  'disaster',
  'fraud',
  'investigation',
];

/**
 * Calculate deterministic audience fit for a given persona and trend
 */
export function calculateAudienceFit(
  trend: TrendSignal,
  targetAudience: TargetAudience
): number {
  const text = `${trend.title} ${trend.summary} ${trend.keywords.join(' ')}`.toLowerCase();

  // Consumer entertainment signals with zero business/creator monetization context
  const isConsumerEntertainment =
    (text.includes('dance') || text.includes('celebrity') || text.includes('meme') || text.includes('entertainment')) &&
    !text.includes('lead') &&
    !text.includes('monetiz') &&
    !text.includes('funnel') &&
    !text.includes('automation');

  if (isConsumerEntertainment) {
    return 0.15;
  }

  switch (targetAudience) {
    case 'CREATORS': {
      if (text.includes('creator') || text.includes('influencer') || text.includes('reels') || text.includes('content creator')) {
        return 0.95;
      }
      if (text.includes('instagram') || text.includes('dm') || text.includes('social media marketing')) {
        return 0.85;
      }
      return 0.40;
    }
    case 'COACHES_CONSULTANTS': {
      if (text.includes('coach') || text.includes('consultant') || text.includes('course') || text.includes('high-ticket')) {
        return 0.95;
      }
      if (text.includes('lead generation') || text.includes('dm funnel') || text.includes('sales')) {
        return 0.80;
      }
      return 0.30;
    }
    case 'MARKETING_AGENCIES': {
      if (text.includes('agency') || text.includes('client') || text.includes('b2b') || text.includes('service provider')) {
        return 0.95;
      }
      if (text.includes('automation') || text.includes('pipeline') || text.includes('growth')) {
        return 0.80;
      }
      return 0.30;
    }
    case 'GROWTH_MARKETERS': {
      if (text.includes('growth') || text.includes('marketer') || text.includes('conversion') || text.includes('funnel')) {
        return 0.95;
      }
      if (text.includes('analytics') || text.includes('scaling') || text.includes('acquisition')) {
        return 0.85;
      }
      return 0.35;
    }
    case 'SMALL_BUSINESSES': {
      if (text.includes('small business') || text.includes('smb') || text.includes('local business') || text.includes('e-commerce')) {
        return 0.90;
      }
      if (text.includes('customer service') || text.includes('dm sales')) {
        return 0.75;
      }
      return 0.25;
    }
    case 'SERVICE_PROVIDERS': {
      if (text.includes('service provider') || text.includes('freelancer') || text.includes('booking') || text.includes('appointments')) {
        return 0.90;
      }
      if (text.includes('leads') || text.includes('inquiries')) {
        return 0.75;
      }
      return 0.25;
    }
    default:
      return 0.30;
  }
}

/**
 * Calculate deterministic urgency score from trend lifecycle and temporal recency
 */
export function calculateUrgencyScore(trend: TrendSignal): number {
  const recency = trend.score.recencyScore;
  switch (trend.lifecycle) {
    case 'GROWING':
      return recency >= 0.8 ? 0.90 : 0.80;
    case 'EMERGING':
      return recency >= 0.7 ? 0.70 : 0.60;
    case 'STABLE':
      return 0.50;
    case 'DECLINING':
      return 0.20;
    case 'UNKNOWN':
    default:
      return recency > 0 ? Math.min(0.50, Math.max(0.20, recency * 0.5)) : 0.30;
  }
}

/**
 * Calculate deterministic execution feasibility score
 */
export function calculateFeasibilityScore(
  trend: TrendSignal,
  opportunityType: OpportunityType
): number {
  // If relevance is near zero, feasibility to market InstaFlow around it is minimal
  if (trend.score.instaFlowRelevance < 0.20) {
    return 0.30;
  }

  switch (opportunityType) {
    case 'CONTENT':
    case 'EDUCATIONAL_AUTHORITY':
    case 'PAIN_POINT_SOLUTION':
      return 0.85; // Highly feasible with standard content & copywriting assets
    case 'POSITIONING':
    case 'TREND_JACKING':
    case 'CONTRAST_POSITIONING':
      return 0.80; // Feasible with narrative adjustments
    case 'INDUSTRY_COMMENTARY':
    case 'EXPERIMENT':
      return 0.75;
    case 'FEATURE_SPOTLIGHT':
    case 'DEMAND_CAPTURE':
      return 0.70;
    case 'DISTRIBUTION':
    case 'PRODUCT_MARKETING':
    case 'AUDIENCE':
      return 0.60; // Requires targeted campaign setups
    default:
      return 0.70;
  }
}


/**
 * Calculate the composite Opportunity Score and return the full breakdown
 */
export function calculateOpportunityScore(
  trend: TrendSignal,
  targetAudience: TargetAudience,
  opportunityType: OpportunityType,
  weightsOverride?: {
    relevance?: number;
    audienceFit?: number;
    confidence?: number;
    urgency?: number;
    feasibility?: number;
  }
): OpportunityScoreBreakdown {
  const relevance = Math.max(0, Math.min(1, trend.score.instaFlowRelevance));
  const audienceFit = Math.max(0, Math.min(1, calculateAudienceFit(trend, targetAudience)));
  const trendConfidence = Math.max(0, Math.min(1, trend.score.confidenceScore));
  const urgency = Math.max(0, Math.min(1, calculateUrgencyScore(trend)));
  const feasibility = Math.max(0, Math.min(1, calculateFeasibilityScore(trend, opportunityType)));

  const weights = {
    relevance: weightsOverride?.relevance ?? SCORING_WEIGHTS.RELEVANCE,
    audienceFit: weightsOverride?.audienceFit ?? SCORING_WEIGHTS.AUDIENCE_FIT,
    confidence: weightsOverride?.confidence ?? SCORING_WEIGHTS.CONFIDENCE,
    urgency: weightsOverride?.urgency ?? SCORING_WEIGHTS.URGENCY,
    feasibility: weightsOverride?.feasibility ?? SCORING_WEIGHTS.FEASIBILITY,
  };

  const rawComposite =
    weights.relevance * relevance +
    weights.audienceFit * audienceFit +
    weights.confidence * trendConfidence +
    weights.urgency * urgency +
    weights.feasibility * feasibility;

  const compositeScore = Math.max(0, Math.min(1, Number(rawComposite.toFixed(4))));
  const total = Math.max(0, Math.min(100, Math.round(compositeScore * 1000) / 10));

  const rationale =
    `Composite ${total}/100 based on Relevance (${Math.round(relevance * 100)}%), ` +
    `Audience Fit (${Math.round(audienceFit * 100)}%), ` +
    `Trend Confidence (${Math.round(trendConfidence * 100)}%), ` +
    `Urgency (${Math.round(urgency * 100)}%), and Feasibility (${Math.round(feasibility * 100)}%).`;

  return {
    relevance,
    audienceFit,
    trendConfidence,
    urgency,
    feasibility,
    compositeScore,
    total,
    rationale,
  };
}

/**
 * Determine qualitative Urgency level
 */
export function classifyUrgencyLevel(urgencyScore: number, trend: TrendSignal): QualitativeLevel {
  if (trend.lifecycle === 'UNKNOWN' && trend.score.recencyScore === 0) {
    return 'UNKNOWN';
  }
  if (urgencyScore >= 0.75) return 'HIGH';
  if (urgencyScore >= 0.45) return 'MEDIUM';
  return 'LOW';
}

/**
 * Determine qualitative Expected Impact level
 */
export function classifyExpectedImpact(
  relevance: number,
  audienceFit: number
): QualitativeLevel {
  const combinedImpact = relevance * audienceFit;
  if (combinedImpact >= 0.65) return 'HIGH';
  if (combinedImpact >= 0.35) return 'MEDIUM';
  return 'LOW';
}

/**
 * Determine qualitative Effort level
 */
export function classifyEffort(opportunityType: OpportunityType): QualitativeLevel {
  switch (opportunityType) {
    case 'CONTENT':
    case 'EDUCATIONAL_AUTHORITY':
    case 'PAIN_POINT_SOLUTION':
    case 'INDUSTRY_COMMENTARY':
      return 'LOW';
    case 'POSITIONING':
    case 'TREND_JACKING':
    case 'CONTRAST_POSITIONING':
    case 'EXPERIMENT':
      return 'MEDIUM';
    case 'DISTRIBUTION':
    case 'PRODUCT_MARKETING':
    case 'AUDIENCE':
    case 'DEMAND_CAPTURE':
      return 'HIGH';
    default:
      return 'MEDIUM';
  }
}

/**
 * Determine qualitative Risk level and identify sensitive topic triggers
 */
export function classifyRisk(trend: TrendSignal): {
  riskLevel: QualitativeLevel;
  isSensitive: boolean;
  warnings: string[];
} {
  const text = `${trend.title} ${trend.summary} ${trend.keywords.join(' ')}`.toLowerCase();
  const matchedSensitive = SENSITIVE_KEYWORDS.filter((kw) => text.includes(kw));

  const warnings: string[] = [];

  if (matchedSensitive.length > 0) {
    warnings.push(`Sensitive content trigger detected (${matchedSensitive.join(', ')}). Requires careful brand governance.`);
    return {
      riskLevel: 'HIGH',
      isSensitive: true,
      warnings,
    };
  }

  if (trend.score.confidenceScore < 0.45) {
    warnings.push('Low trend confidence score indicates unverified market signal.');
    return {
      riskLevel: 'MEDIUM',
      isSensitive: false,
      warnings,
    };
  }

  return {
    riskLevel: 'LOW',
    isSensitive: false,
    warnings,
  };
}
