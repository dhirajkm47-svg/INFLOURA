import type { MarketingOpportunity } from '../opportunity-engine/types.js';
import type {
  ContentPillar,
  HookStrategy,
  HookType,
  NarrativePattern,
  PositioningApproach,
} from './types.js';

/**
 * Deterministically select the Narrative Pattern for an opportunity
 */
export function resolveNarrativePattern(
  opportunity: MarketingOpportunity,
  pillar: ContentPillar,
  positioning: PositioningApproach
): NarrativePattern {
  if (positioning === 'CONTRAST') {
    return 'MISTAKE_CONSEQUENCE_BETTER_APPROACH';
  }

  if (positioning === 'PRODUCT_LED') {
    return 'BEFORE_AFTER';
  }

  if (pillar === 'INDUSTRY_INSIGHT' || opportunity.opportunityType === 'TREND_JACKING') {
    return 'TREND_IMPLICATION_RESPONSE';
  }

  if (pillar === 'OBJECTION_HANDLING') {
    return 'MYTH_REALITY';
  }

  if (pillar === 'HOW_TO') {
    return 'QUESTION_EXPLANATION_ACTION';
  }

  return 'PROBLEM_INSIGHT_SOLUTION';
}

/**
 * Deterministically select the Hook Strategy blueprint (Hypotheses only)
 */
export function resolveHookStrategy(
  opportunity: MarketingOpportunity,
  positioning: PositioningApproach,
  narrative: NarrativePattern
): HookStrategy {
  let hookType: HookType = 'PROBLEM';
  let psychologicalAngle = 'Highlight immediate operational friction in manual Instagram DM response.';
  let painPointTargeted = 'Time drain and lost inbound leads from slow manual messaging.';
  let recommendedAngle = 'Lead with the frustration of checking DMs hours too late.';
  const antiPatternsToAvoid: string[] = [
    'Do not use clickbait claims with fake percentage lifts.',
    'Do not make unsubstantiated revenue promises.',
  ];

  switch (positioning) {
    case 'PROBLEM_FIRST':
      hookType = 'PROBLEM';
      psychologicalAngle = 'Loss aversion regarding lost prospects dropped between comments and bio.';
      painPointTargeted = 'Followers asking for resources in comments never convert on external links.';
      recommendedAngle = `Highlight why manually replying to "${opportunity.title.replace('Opportunity: ', '')}" bottlenecks growth.`;
      break;

    case 'CONTRAST':
      hookType = 'CONTRARIAN';
      psychologicalAngle = 'Challenging standard industry habit of relying on static link-in-bio.';
      painPointTargeted = 'Link-in-bio forms suffer from multi-step friction and high bounce rates.';
      recommendedAngle = 'Contrast traditional bio link drop-off against instant automated DM delivery.';
      antiPatternsToAvoid.push('Do not disparage specific competitor brands by name without verified proof.');
      break;

    case 'EDUCATIONAL':
      hookType = narrative === 'QUESTION_EXPLANATION_ACTION' ? 'QUESTION' : 'HOW_TO';
      psychologicalAngle = 'Competence and mastery of modern creator automation playbooks.';
      painPointTargeted = 'Uncertainty about how to build automated lead magnet delivery safely.';
      recommendedAngle = `Provide actionable blueprint for "${opportunity.title.replace('Opportunity: ', '')}".`;
      break;

    case 'PRODUCT_LED':
      hookType = 'CURIOSITY';
      psychologicalAngle = 'Visual proof and simplicity of automated keyword triggers.';
      painPointTargeted = 'Fear of complex tech setups or robotic spam appearance.';
      recommendedAngle = 'Demonstrate the exact user experience when a keyword comment triggers instant resource delivery.';
      break;

    case 'AUTHORITY':
      hookType = opportunity.supportingEvidenceUrls.length > 0 ? 'DATA' : 'QUESTION';
      psychologicalAngle = 'Strategic foresight regarding platform algorithm direction.';
      painPointTargeted = 'Falling behind on emerging Instagram distribution shifts.';
      recommendedAngle = `Break down macro shifts behind "${opportunity.title.replace('Opportunity: ', '')}".`;
      break;

    case 'OUTCOME_FIRST':
    default:
      hookType = 'HOW_TO';
      psychologicalAngle = 'Speed to value and immediate lead capture lift.';
      painPointTargeted = 'Need for predictable inbound inquiries from social posts.';
      recommendedAngle = 'Focus on instant delivery speed and 24/7 lead capture capability.';
      break;
  }

  return {
    hookType,
    psychologicalAngle,
    painPointTargeted,
    recommendedAngle,
    antiPatternsToAvoid,
  };
}
