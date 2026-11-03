import type { TrendSignal } from '../trend-intelligence/types.js';
import type {
  OpportunityType,
  RecommendedDirection,
  RecommendedDirectionDetails,
  TargetAudience,
  TargetOutcome,
} from './types.js';

/**
 * Deterministically classify the Opportunity Type based on trend properties and content
 */
export function classifyOpportunityType(trend: TrendSignal): OpportunityType {
  const text = `${trend.title} ${trend.summary} ${trend.keywords.join(' ')}`.toLowerCase();

  if (text.includes('problem') || text.includes('struggle') || text.includes('challenge') || text.includes('manual') || text.includes('burnout')) {
    return 'PAIN_POINT_SOLUTION';
  }
  if (text.includes('how to') || text.includes('guide') || text.includes('framework') || text.includes('strategy') || text.includes('tutorial')) {
    return 'EDUCATIONAL_AUTHORITY';
  }
  if (text.includes('feature') || text.includes('dm trigger') || text.includes('keyword automation') || text.includes('lead magnet') || text.includes('auto reply')) {
    return 'FEATURE_SPOTLIGHT';
  }
  if (text.includes('vs') || text.includes('alternative') || text.includes('better than') || text.includes('outdated') || text.includes('compare')) {
    return 'CONTRAST_POSITIONING';
  }
  if (text.includes('report') || text.includes('shift') || text.includes('future') || text.includes('algorithm update') || text.includes('trend analysis')) {
    return 'INDUSTRY_COMMENTARY';
  }

  // If emerging or growing with high recency
  if (trend.lifecycle === 'EMERGING' || trend.lifecycle === 'GROWING') {
    return 'TREND_JACKING';
  }

  return 'EDUCATIONAL_AUTHORITY';
}

/**
 * Deterministically select the Recommended Strategic Direction
 */
export function selectRecommendedDirection(
  _trend: TrendSignal,
  opportunityType: OpportunityType,
  isSensitive: boolean
): RecommendedDirection {
  if (isSensitive) {
    return 'MONITOR_ONLY';
  }

  switch (opportunityType) {
    case 'PAIN_POINT_SOLUTION':
      return 'CREATE_PROBLEM_AWARENESS_CONTENT';
    case 'EDUCATIONAL_AUTHORITY':
      return 'CREATE_EDUCATIONAL_CONTENT';
    case 'FEATURE_SPOTLIGHT':
      return 'CAPTURE_EXISTING_DEMAND';
    case 'CONTRAST_POSITIONING':
    case 'INDUSTRY_COMMENTARY':
    case 'TREND_JACKING':
      return 'POSITION_INSTAFLOW_AROUND_TREND';
    case 'AUDIENCE':
      return 'TEST_NEW_AUDIENCE_SEGMENT';
    case 'DISTRIBUTION':
      return 'TEST_DISTRIBUTION_CHANNEL';
    default:
      return 'POSITION_INSTAFLOW_AROUND_TREND';
  }
}

/**
 * Generate structured strategic direction hypotheses for downstream planning
 */
export function generateDirectionDetails(
  trend: TrendSignal,
  opportunityType: OpportunityType,
  targetAudience: TargetAudience,
  _targetOutcome: TargetOutcome,
  isSensitive: boolean,
  warnings: string[]
): RecommendedDirectionDetails {
  const strategicDirection = selectRecommendedDirection(trend, opportunityType, isSensitive);


  const cleanTitle = trend.title.replace(/["\n\r]/g, '').trim();

  let contentAngle = `Position InstaFlow as the streamlined solution for ${cleanTitle} for ${targetAudience.toLowerCase().replace('_', ' ')}.`;
  let ctaType = 'DM_KEYWORD';
  const positioningPillars: string[] = ['Instagram DM Automation', 'Creator Pipeline Growth'];
  const suggestedFormats: string[] = ['REEL_CAROUSEL', 'LINKEDIN_THREAD'];
  const hookHypotheses: string[] = [];
  const cautionNotes: string[] = [...warnings];

  switch (opportunityType) {
    case 'PAIN_POINT_SOLUTION':
      contentAngle = `Demonstrate how automated Instagram DMs solve the manual follow-up problem highlighted by "${cleanTitle}".`;
      positioningPillars.push('Time Savings', 'Lead Conversion');
      suggestedFormats.push('BEFORE_AFTER_VIDEO', 'STEP_BY_STEP_CAROUSEL');
      hookHypotheses.push(`Still doing manual DMs on Instagram? Here is how to automate lead capture in 3 steps.`);
      ctaType = 'DM_KEYWORD_LEAD_MAGNET';
      break;

    case 'EDUCATIONAL_AUTHORITY':
      contentAngle = `Break down the tactical playbook for ${cleanTitle}, establishing InstaFlow as the technical authority.`;
      positioningPillars.push('Creator Playbook', 'Workflow Blueprint');
      suggestedFormats.push('TECHNICAL_BREAKDOWN', 'INFOGRAPHIC');
      hookHypotheses.push(`The exact Instagram DM automation framework top creators are using right now.`);
      ctaType = 'FREE_GUIDE_KEYWORD';
      break;

    case 'FEATURE_SPOTLIGHT':
      contentAngle = `Highlight InstaFlow's native Instagram comment-to-DM trigger specifically solving ${cleanTitle}.`;
      positioningPillars.push('Native Platform Capabilities', 'Instant Delivery');
      suggestedFormats.push('SCREEN_RECORDING_DEMO', 'PRODUCT_REEL');
      hookHypotheses.push(`Watch what happens when someone comments on your Instagram reel.`);
      ctaType = 'SIGNUP_FREE_TRIAL';
      break;

    case 'CONTRAST_POSITIONING':
      contentAngle = `Contrast traditional slow lead capture methods against InstaFlow's instant DM automation response rates.`;
      positioningPillars.push('Conversion Rate Lift', 'Modern vs Legacy Funnels');
      suggestedFormats.push('COMPARISON_CHART', 'CASE_STUDY_CAROUSEL');
      hookHypotheses.push(`Why link-in-bio is losing conversions to automated DM keyword funnels.`);
      ctaType = 'TRY_INSTAFLOW';
      break;

    case 'INDUSTRY_COMMENTARY':
      contentAngle = `Analyze the macro shift in ${cleanTitle} and how modern creators can capitalize using automated workflows.`;
      positioningPillars.push('Macro Trends', 'Creator Monetization');
      suggestedFormats.push('OPINION_ESSAY', 'EXPLAINER_VIDEO');
      hookHypotheses.push(`Instagram just changed the game for creators. Here is what you need to know.`);
      ctaType = 'SUBSCRIBE_NEWSLETTER';
      break;

    case 'TREND_JACKING':
    default:
      contentAngle = `Leverage the trending discussion around "${cleanTitle}" by connecting it directly to Instagram lead automation.`;
      positioningPillars.push('Timely Marketing', 'Creator Monetization');
      suggestedFormats.push('TREND_REEL', 'STORY_SERIES');
      hookHypotheses.push(`Everyone is talking about ${cleanTitle}—here is how to turn that attention into actual leads.`);
      ctaType = 'DM_KEYWORD';
      break;
  }

  if (isSensitive) {
    cautionNotes.push('Do NOT execute direct marketing campaigns on this topic. Monitor topic evolution only.');
  }

  return {
    strategicDirection,
    contentAngle,
    positioningPillars,
    suggestedFormats,
    hookHypotheses,
    callToActionType: ctaType,
    cautionNotes,
  };
}
