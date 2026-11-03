import type { MarketingOpportunity } from '../opportunity-engine/types.js';
import type {
  ContentFormat,
  DistributionChannel,
  FunnelStage,
  StrategyScoreBreakdown,
} from './types.js';

export const STRATEGY_SCORING_WEIGHTS = {
  OPPORTUNITY_ALIGNMENT: 0.25,
  AUDIENCE_FIT: 0.25,
  OBJECTIVE_CLARITY: 0.20,
  CHANNEL_FIT: 0.15,
  FEASIBILITY: 0.15,
} as const;

/**
 * Calculate deterministic Strategy Quality Score
 */
export function calculateStrategyScore(
  opportunity: MarketingOpportunity,
  funnelStage: FunnelStage,
  channel: DistributionChannel,
  format: ContentFormat
): StrategyScoreBreakdown {
  // 1. Opportunity Alignment (0 to 1)
  const opportunityAlignment = Math.max(0, Math.min(1, opportunity.opportunityScore / 100));

  // 2. Audience Fit (0 to 1)
  let audienceFit = 0.80;
  if (
    (opportunity.targetAudience === 'CREATORS' && channel === 'INSTAGRAM') ||
    (opportunity.targetAudience === 'COACHES_CONSULTANTS' && channel === 'INSTAGRAM') ||
    (opportunity.targetAudience === 'MARKETING_AGENCIES' && channel === 'LINKEDIN') ||
    (opportunity.targetAudience === 'GROWTH_MARKETERS' && channel === 'LINKEDIN')
  ) {
    audienceFit = 0.95;
  } else if (opportunity.targetAudience === 'SMALL_BUSINESSES' && channel === 'INSTAGRAM') {
    audienceFit = 0.90;
  }

  // 3. Objective Clarity (0 to 1)
  const objectiveClarity = funnelStage ? 0.95 : 0.70;

  // 4. Channel Format Synergy (0 to 1)
  let channelFormatSynergy = 0.80;
  if (channel === 'INSTAGRAM' && (format === 'SHORT_FORM_VIDEO' || format === 'CAROUSEL' || format === 'STORY')) {
    channelFormatSynergy = 1.0;
  } else if (channel === 'LINKEDIN' && (format === 'CAROUSEL' || format === 'THREAD' || format === 'CASE_STUDY')) {
    channelFormatSynergy = 0.95;
  } else if (channel === 'WEBSITE' && (format === 'BLOG' || format === 'TUTORIAL' || format === 'CASE_STUDY')) {
    channelFormatSynergy = 0.90;
  }

  // 5. Execution Feasibility (0 to 1)
  let executionFeasibility = 0.80;
  switch (format) {
    case 'CAROUSEL':
    case 'THREAD':
    case 'STATIC_POST':
      executionFeasibility = 0.90;
      break;
    case 'SHORT_FORM_VIDEO':
    case 'STORY':
      executionFeasibility = 0.80;
      break;
    case 'CASE_STUDY':
    case 'TUTORIAL':
    case 'BLOG':
      executionFeasibility = 0.70;
      break;
    default:
      executionFeasibility = 0.75;
  }

  const rawComposite =
    STRATEGY_SCORING_WEIGHTS.OPPORTUNITY_ALIGNMENT * opportunityAlignment +
    STRATEGY_SCORING_WEIGHTS.AUDIENCE_FIT * audienceFit +
    STRATEGY_SCORING_WEIGHTS.OBJECTIVE_CLARITY * objectiveClarity +
    STRATEGY_SCORING_WEIGHTS.CHANNEL_FIT * channelFormatSynergy +
    STRATEGY_SCORING_WEIGHTS.FEASIBILITY * executionFeasibility;

  const compositeScore = Math.max(0, Math.min(1, Number(rawComposite.toFixed(4))));
  const totalScore = Math.max(0, Math.min(100, Math.round(compositeScore * 1000) / 10));

  return {
    opportunityAlignment,
    audienceFit,
    objectiveClarity,
    channelFormatSynergy,
    executionFeasibility,
    compositeScore,
    totalScore,
  };
}
