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
  narrative: NarrativePattern,
  brandContext?: {
    brandName: string;
    productSummary?: string | undefined;
    targetAudience?: string | undefined;
    marketingObjective?: string | undefined;
  }
): HookStrategy {
  const brandName = brandContext?.brandName?.trim() || 'InstaFlow';
  const isLegacyInstaFlow = brandName === 'InstaFlow';
  const oppTopic = opportunity.title.replace('Opportunity: ', '').trim();
  const audienceLabel = brandContext?.targetAudience?.trim() || 'target buyers';

  let hookType: HookType = 'PROBLEM';
  let psychologicalAngle = isLegacyInstaFlow
    ? 'Highlight immediate operational friction in manual Instagram DM response.'
    : `Highlight a concrete challenge facing ${audienceLabel} that ${brandName} solves.`;
  let painPointTargeted = isLegacyInstaFlow
    ? 'Time drain and lost inbound leads from slow manual messaging.'
    : `Friction experienced by ${audienceLabel} before adopting ${brandName}.`;
  let recommendedAngle = isLegacyInstaFlow
    ? 'Lead with the frustration of checking DMs hours too late.'
    : `Lead with a relatable problem connected to "${oppTopic}".`;
  const antiPatternsToAvoid: string[] = [
    'Do not use clickbait claims with fake percentage lifts.',
    'Do not make unsubstantiated revenue promises.',
  ];

  switch (positioning) {
    case 'PROBLEM_FIRST':
      hookType = 'PROBLEM';
      psychologicalAngle = isLegacyInstaFlow
        ? 'Loss aversion regarding lost prospects dropped between comments and bio.'
        : `Empathy for customer pain points experienced by ${audienceLabel}.`;
      painPointTargeted = isLegacyInstaFlow
        ? 'Followers asking for resources in comments never convert on external links.'
        : `Challenges highlighted in "${oppTopic}" affecting ${audienceLabel}.`;
      recommendedAngle = isLegacyInstaFlow
        ? `Highlight why manually replying to "${oppTopic}" bottlenecks growth.`
        : `Show how ${brandName} resolves the friction in "${oppTopic}".`;
      break;

    case 'CONTRAST':
      hookType = 'CONTRARIAN';
      psychologicalAngle = isLegacyInstaFlow
        ? 'Challenging standard industry habit of relying on static link-in-bio.'
        : `Comparing conventional options against ${brandName}'s core strengths.`;
      painPointTargeted = isLegacyInstaFlow
        ? 'Link-in-bio forms suffer from multi-step friction and high bounce rates.'
        : `Limitations of status-quo alternatives for ${audienceLabel}.`;
      recommendedAngle = isLegacyInstaFlow
        ? 'Contrast traditional bio link drop-off against instant automated DM delivery.'
        : `Contrast common status-quo habits with ${brandName}'s differentiated approach.`;
      antiPatternsToAvoid.push('Do not disparage specific competitor brands by name without verified proof.');
      break;

    case 'EDUCATIONAL':
      hookType = narrative === 'QUESTION_EXPLANATION_ACTION' ? 'QUESTION' : 'HOW_TO';
      psychologicalAngle = isLegacyInstaFlow
        ? 'Competence and mastery of modern creator automation playbooks.'
        : `Clarity and actionable expertise tailored to ${audienceLabel}.`;
      painPointTargeted = isLegacyInstaFlow
        ? 'Uncertainty about how to build automated lead magnet delivery safely.'
        : `Lack of clear, trustworthy guidance around "${oppTopic}".`;
      recommendedAngle = `Provide actionable breakdown of "${oppTopic}" aligned with ${brandName}.`;
      break;

    case 'PRODUCT_LED':
      hookType = 'CURIOSITY';
      psychologicalAngle = isLegacyInstaFlow
        ? 'Visual proof and simplicity of automated keyword triggers.'
        : `Clear demonstration of ${brandName} (${brandContext?.productSummary || oppTopic}).`;
      painPointTargeted = isLegacyInstaFlow
        ? 'Fear of complex tech setups or robotic spam appearance.'
        : `Uncertainty about how ${brandName} works in practice.`;
      recommendedAngle = isLegacyInstaFlow
        ? 'Demonstrate the exact user experience when a keyword comment triggers instant resource delivery.'
        : `Show ${brandName}'s practical benefit clearly for ${audienceLabel}.`;
      break;

    case 'AUTHORITY':
      hookType = opportunity.supportingEvidenceUrls.length > 0 ? 'DATA' : 'QUESTION';
      psychologicalAngle = isLegacyInstaFlow
        ? 'Strategic foresight regarding platform algorithm direction.'
        : `Informed category perspective relevant to ${audienceLabel}.`;
      painPointTargeted = isLegacyInstaFlow
        ? 'Falling behind on emerging Instagram distribution shifts.'
        : `Navigating market shifts highlighted in "${oppTopic}".`;
      recommendedAngle = `Break down the key context behind "${oppTopic}" for ${audienceLabel}.`;
      break;

    case 'OUTCOME_FIRST':
    default:
      hookType = 'HOW_TO';
      psychologicalAngle = isLegacyInstaFlow
        ? 'Speed to value and immediate lead capture lift.'
        : `Outcome clarity around "${brandContext?.marketingObjective || oppTopic}".`;
      painPointTargeted = isLegacyInstaFlow
        ? 'Need for predictable inbound inquiries from social posts.'
        : `Desire for tangible progress toward ${brandContext?.marketingObjective || 'target outcomes'}.`;
      recommendedAngle = isLegacyInstaFlow
        ? 'Focus on instant delivery speed and 24/7 lead capture capability.'
        : `Focus on the practical outcome ${brandName} enables for ${audienceLabel}.`;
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
