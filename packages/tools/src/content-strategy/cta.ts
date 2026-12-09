import type { MarketingOpportunity } from '../opportunity-engine/types.js';
import type { CtaStrategy, DistributionChannel, FunnelStage, StrategicCtaType } from './types.js';

/**
 * Deterministically select the Call-To-Action Strategy
 */
export function resolveCtaStrategy(
  opportunity: MarketingOpportunity,
  funnelStage: FunnelStage,
  channel: DistributionChannel,
  isSensitive: boolean,
  brandContext?: { brandName: string; marketingObjective?: string | undefined }
): CtaStrategy {
  const brandName = brandContext?.brandName?.trim() || 'InstaFlow';
  const isLegacyInstaFlow = brandName === 'InstaFlow';
  const objectiveIntent = brandContext?.marketingObjective
    ? `Advance campaign objective: ${brandContext.marketingObjective}.`
    : undefined;

  if (isSensitive) {
    return {
      ctaType: 'VISIT_WEBSITE',
      strategicIntent: 'Sensitive context: do not deploy promotional keyword automations.',
      destinationUrlTarget: isLegacyInstaFlow ? 'https://instaflow.io' : undefined,
    };
  }

  let ctaType: StrategicCtaType = 'COMMENT_KEYWORD';
  let strategicIntent = 'Drive comment keyword interaction to trigger automated DM delivery.';
  let suggestedKeywordTrigger: string | undefined = isLegacyInstaFlow ? 'LEADS' : undefined;
  let destinationUrlTarget: string | undefined;

  switch (funnelStage) {
    case 'AWARENESS':
      if (channel === 'INSTAGRAM') {
        ctaType = 'SAVE_FOR_LATER';
        strategicIntent = 'Encourage saves to boost algorithmic distribution without forcing immediate conversion.';
        suggestedKeywordTrigger = undefined;
      } else {
        ctaType = 'FOLLOW_FOR_MORE';
        strategicIntent = 'Build follower audience for ongoing education.';
        suggestedKeywordTrigger = undefined;
      }
      break;

    case 'CONSIDERATION':
      if (channel === 'INSTAGRAM' && isLegacyInstaFlow) {
        ctaType = 'COMMENT_KEYWORD';
        strategicIntent = 'Offer free tactical blueprint in exchange for keyword comment trigger.';
        suggestedKeywordTrigger = 'FLOW';
      } else {
        ctaType = 'VISIT_WEBSITE';
        strategicIntent = objectiveIntent || `Direct audience to explore ${brandName} resources and detailed guidance.`;
        destinationUrlTarget = isLegacyInstaFlow ? 'https://instaflow.io/guides/creator-funnels' : undefined;
      }
      break;

    case 'CONVERSION':
      if (opportunity.primaryOutcome === 'SIGNUPS') {
        ctaType = 'SIGNUP_FREE_TRIAL';
        strategicIntent = isLegacyInstaFlow
          ? 'Direct high-intent prospects to start 14-day free trial.'
          : objectiveIntent || `Invite high-intent prospects to engage with ${brandName}.`;
        destinationUrlTarget = isLegacyInstaFlow ? 'https://app.instaflow.io/signup' : undefined;
      } else if (isLegacyInstaFlow) {
        ctaType = 'DM_KEYWORD';
        strategicIntent = 'Invite prospect to DM a specific keyword to see the automated qualification flow in action.';
        suggestedKeywordTrigger = 'START';
      } else {
        ctaType = 'VISIT_WEBSITE';
        strategicIntent = objectiveIntent || `Invite prospects to learn more about ${brandName}.`;
        suggestedKeywordTrigger = undefined;
      }
      break;

    case 'ACTIVATION':
      ctaType = isLegacyInstaFlow ? 'DM_KEYWORD' : 'VISIT_WEBSITE';
      strategicIntent = isLegacyInstaFlow
        ? 'Direct user to test live keyword connection immediately in Instagram DMs.'
        : objectiveIntent || `Encourage first-step onboarding with ${brandName}.`;
      suggestedKeywordTrigger = isLegacyInstaFlow ? 'CONNECT' : undefined;
      break;

    case 'RETENTION':
      ctaType = 'SHARE_WITH_PEER';
      strategicIntent = 'Encourage active users to share playbooks with peers.';
      suggestedKeywordTrigger = undefined;
      break;

    default:
      ctaType = isLegacyInstaFlow ? 'COMMENT_KEYWORD' : 'SAVE_FOR_LATER';
      strategicIntent = objectiveIntent || 'Encourage audience engagement.';
      suggestedKeywordTrigger = isLegacyInstaFlow ? 'LEADS' : undefined;
      break;
  }

  return {
    ctaType,
    strategicIntent,
    suggestedKeywordTrigger,
    destinationUrlTarget,
  };
}
