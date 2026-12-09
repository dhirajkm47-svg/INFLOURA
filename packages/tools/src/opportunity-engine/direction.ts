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
  isSensitive: boolean,
  brandName: string = 'InstaFlow'
): RecommendedDirection {
  if (isSensitive) {
    return 'MONITOR_ONLY';
  }

  const isLegacyInstaFlow = brandName === 'InstaFlow';

  switch (opportunityType) {
    case 'PAIN_POINT_SOLUTION':
      return 'CREATE_PROBLEM_AWARENESS_CONTENT';
    case 'EDUCATIONAL_AUTHORITY':
      return 'CREATE_EDUCATIONAL_CONTENT';
    case 'FEATURE_SPOTLIGHT':
      return 'CAPTURE_EXISTING_DEMAND';
    case 'CONTRAST_POSITIONING':
    case 'INDUSTRY_COMMENTARY':
      return isLegacyInstaFlow ? 'POSITION_INSTAFLOW_AROUND_TREND' : 'CREATE_EDUCATIONAL_CONTENT';
    case 'TREND_JACKING':
      return isLegacyInstaFlow ? 'POSITION_INSTAFLOW_AROUND_TREND' : 'CAPTURE_EXISTING_DEMAND';
    case 'AUDIENCE':
      return 'TEST_NEW_AUDIENCE_SEGMENT';
    case 'DISTRIBUTION':
      return 'TEST_DISTRIBUTION_CHANNEL';
    default:
      return isLegacyInstaFlow ? 'POSITION_INSTAFLOW_AROUND_TREND' : 'CREATE_EDUCATIONAL_CONTENT';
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
  warnings: string[],
  brandContext?: { brandName: string; primaryFocus: string }
): RecommendedDirectionDetails {
  const brandName = brandContext?.brandName?.trim() || 'InstaFlow';
  const strategicDirection = selectRecommendedDirection(trend, opportunityType, isSensitive, brandName);
  const primaryFocus = brandContext?.primaryFocus?.trim() || 'Instagram DM Automation';
  const isLegacyInstaFlow = brandName === 'InstaFlow';

  const cleanTitle = trend.title.replace(/["\n\r]/g, '').trim();
  const audienceLabel = targetAudience.toLowerCase().replace('_', ' ');

  let contentAngle = isLegacyInstaFlow
    ? `Position InstaFlow as the streamlined solution for ${cleanTitle} for ${audienceLabel}.`
    : `Position ${brandName} around "${primaryFocus}" in relation to ${cleanTitle} for ${audienceLabel}.`;
  let ctaType = isLegacyInstaFlow ? 'DM_KEYWORD' : 'VISIT_WEBSITE';
  const positioningPillars: string[] = isLegacyInstaFlow
    ? ['Instagram DM Automation', 'Creator Pipeline Growth']
    : [brandName, primaryFocus];
  const suggestedFormats: string[] = ['REEL_CAROUSEL', 'LINKEDIN_THREAD'];
  const hookHypotheses: string[] = [];
  const cautionNotes: string[] = [...warnings];

  switch (opportunityType) {
    case 'PAIN_POINT_SOLUTION':
      contentAngle = isLegacyInstaFlow
        ? `Demonstrate how automated Instagram DMs solve the manual follow-up problem highlighted by "${cleanTitle}".`
        : `Demonstrate how ${brandName} solves the customer pain point highlighted by "${cleanTitle}".`;
      positioningPillars.push(isLegacyInstaFlow ? 'Time Savings' : 'Problem Resolution', 'Audience Outcomes');
      suggestedFormats.push('BEFORE_AFTER_VIDEO', 'STEP_BY_STEP_CAROUSEL');
      hookHypotheses.push(
        isLegacyInstaFlow
          ? `Still doing manual DMs on Instagram? Here is how to automate lead capture in 3 steps.`
          : `Struggling with ${cleanTitle}? Here is how ${brandName} addresses the core bottleneck.`
      );
      ctaType = isLegacyInstaFlow ? 'DM_KEYWORD_LEAD_MAGNET' : 'LEARN_MORE';
      break;

    case 'EDUCATIONAL_AUTHORITY':
      contentAngle = isLegacyInstaFlow
        ? `Break down the tactical playbook for ${cleanTitle}, establishing InstaFlow as the technical authority.`
        : `Break down a practical educational guide for ${cleanTitle}, establishing ${brandName} as a credible authority.`;
      positioningPillars.push('Audience Education', 'Practical Playbook');
      suggestedFormats.push('TECHNICAL_BREAKDOWN', 'INFOGRAPHIC');
      hookHypotheses.push(
        isLegacyInstaFlow
          ? `The exact Instagram DM automation framework top creators are using right now.`
          : `A practical breakdown of ${cleanTitle} for ${audienceLabel}.`
      );
      ctaType = isLegacyInstaFlow ? 'FREE_GUIDE_KEYWORD' : 'SAVE_FOR_LATER';
      break;

    case 'FEATURE_SPOTLIGHT':
      contentAngle = isLegacyInstaFlow
        ? `Highlight InstaFlow's native Instagram comment-to-DM trigger specifically solving ${cleanTitle}.`
        : `Highlight how ${brandName}'s offering ("${primaryFocus}") directly addresses ${cleanTitle}.`;
      positioningPillars.push('Core Product Value', 'Audience Fit');
      suggestedFormats.push('SCREEN_RECORDING_DEMO', 'PRODUCT_REEL');
      hookHypotheses.push(
        isLegacyInstaFlow
          ? `Watch what happens when someone comments on your Instagram reel.`
          : `See how ${brandName} applies ${primaryFocus} to address ${cleanTitle}.`
      );
      ctaType = isLegacyInstaFlow ? 'SIGNUP_FREE_TRIAL' : 'LEARN_MORE';
      break;

    case 'CONTRAST_POSITIONING':
      contentAngle = isLegacyInstaFlow
        ? `Contrast traditional slow lead capture methods against InstaFlow's instant DM automation response rates.`
        : `Contrast conventional approaches against ${brandName}'s focus on ${primaryFocus} for ${cleanTitle}.`;
      positioningPillars.push('Differentiation', 'Modern vs Legacy Approaches');
      suggestedFormats.push('COMPARISON_CHART', 'CASE_STUDY_CAROUSEL');
      hookHypotheses.push(
        isLegacyInstaFlow
          ? `Why link-in-bio is losing conversions to automated DM keyword funnels.`
          : `What sets ${brandName}'s approach apart when tackling ${cleanTitle}.`
      );
      ctaType = isLegacyInstaFlow ? 'TRY_INSTAFLOW' : 'VISIT_WEBSITE';
      break;

    case 'INDUSTRY_COMMENTARY':
      contentAngle = isLegacyInstaFlow
        ? `Analyze the macro shift in ${cleanTitle} and how modern creators can capitalize using automated workflows.`
        : `Analyze the shift around ${cleanTitle} and what it implies for ${brandName}'s audience.`;
      positioningPillars.push('Category Insights', 'Audience Shifts');
      suggestedFormats.push('OPINION_ESSAY', 'EXPLAINER_VIDEO');
      hookHypotheses.push(
        isLegacyInstaFlow
          ? `Instagram just changed the game for creators. Here is what you need to know.`
          : `Here is what ${cleanTitle} signals for ${audienceLabel} right now.`
      );
      ctaType = 'SUBSCRIBE_NEWSLETTER';
      break;

    case 'TREND_JACKING':
    default:
      contentAngle = isLegacyInstaFlow
        ? `Leverage the trending discussion around "${cleanTitle}" by connecting it directly to Instagram lead automation.`
        : `Connect the timely discussion around "${cleanTitle}" with ${brandName}'s focus on ${primaryFocus}.`;
      positioningPillars.push('Timely Relevance', 'Audience Alignment');
      suggestedFormats.push('TREND_REEL', 'STORY_SERIES');
      hookHypotheses.push(
        isLegacyInstaFlow
          ? `Everyone is talking about ${cleanTitle}—here is how to turn that attention into actual leads.`
          : `What "${cleanTitle}" means for ${audienceLabel} evaluating ${brandName}.`
      );
      ctaType = isLegacyInstaFlow ? 'DM_KEYWORD' : 'LEARN_MORE';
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
