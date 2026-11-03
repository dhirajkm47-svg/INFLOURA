import type { MarketingOpportunity } from '../opportunity-engine/types.js';
import type { ContentPillar, PositioningApproach } from './types.js';

/**
 * Deterministically resolve the primary Content Pillar for an opportunity
 */
export function resolveContentPillar(opportunity: MarketingOpportunity): ContentPillar {
  const oppType = opportunity.opportunityType;
  const outcome = opportunity.primaryOutcome;
  const text = `${opportunity.title} ${opportunity.description}`.toLowerCase();

  if (outcome === 'ACTIVATED_USERS' || outcome === 'INSTAGRAM_CONNECTIONS') {
    return 'HOW_TO';
  }

  if (oppType === 'PAIN_POINT_SOLUTION') {
    return 'PROBLEM_AWARENESS';
  }

  if (oppType === 'EDUCATIONAL_AUTHORITY') {
    return 'EDUCATION';
  }

  if (oppType === 'FEATURE_SPOTLIGHT' || oppType === 'PRODUCT_MARKETING') {
    return 'PRODUCT_VALUE';
  }

  if (oppType === 'CONTRAST_POSITIONING') {
    return 'COMPARISON';
  }

  if (oppType === 'INDUSTRY_COMMENTARY') {
    return 'INDUSTRY_INSIGHT';
  }

  if (text.includes('case study') || text.includes('proof') || text.includes('results')) {
    return 'SOCIAL_PROOF';
  }

  if (text.includes('myth') || text.includes('objection') || text.includes('spam')) {
    return 'OBJECTION_HANDLING';
  }

  return 'EDUCATION';
}

/**
 * Deterministically resolve the primary Positioning Approach for an opportunity
 */
export function resolvePositioningApproach(opportunity: MarketingOpportunity): PositioningApproach {
  const oppType = opportunity.opportunityType;

  switch (oppType) {
    case 'PAIN_POINT_SOLUTION':
      return 'PROBLEM_FIRST';
    case 'EDUCATIONAL_AUTHORITY':
      return 'EDUCATIONAL';
    case 'FEATURE_SPOTLIGHT':
    case 'PRODUCT_MARKETING':
      return 'PRODUCT_LED';
    case 'CONTRAST_POSITIONING':
      return 'CONTRAST';
    case 'INDUSTRY_COMMENTARY':
      return 'AUTHORITY';
    case 'TREND_JACKING':
      return 'OUTCOME_FIRST';
    default:
      return 'EDUCATIONAL';
  }
}
