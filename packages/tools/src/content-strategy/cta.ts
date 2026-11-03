import type { MarketingOpportunity } from '../opportunity-engine/types.js';
import type { CtaStrategy, DistributionChannel, FunnelStage, StrategicCtaType } from './types.js';

/**
 * Deterministically select the Call-To-Action Strategy
 */
export function resolveCtaStrategy(
  opportunity: MarketingOpportunity,
  funnelStage: FunnelStage,
  channel: DistributionChannel,
  isSensitive: boolean
): CtaStrategy {
  if (isSensitive) {
    return {
      ctaType: 'VISIT_WEBSITE',
      strategicIntent: 'Sensitive context: do not deploy promotional keyword automations.',
      destinationUrlTarget: 'https://instaflow.io',
    };
  }

  let ctaType: StrategicCtaType = 'COMMENT_KEYWORD';
  let strategicIntent = 'Drive comment keyword interaction to trigger automated DM delivery.';
  let suggestedKeywordTrigger: string | undefined = 'LEADS';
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
      if (channel === 'INSTAGRAM') {
        ctaType = 'COMMENT_KEYWORD';
        strategicIntent = 'Offer free tactical blueprint in exchange for keyword comment trigger.';
        suggestedKeywordTrigger = 'FLOW';
      } else {
        ctaType = 'VISIT_WEBSITE';
        strategicIntent = 'Direct traffic to full workflow teardown guide on website.';
        destinationUrlTarget = 'https://instaflow.io/guides/creator-funnels';
      }
      break;

    case 'CONVERSION':
      if (opportunity.primaryOutcome === 'SIGNUPS') {
        ctaType = 'SIGNUP_FREE_TRIAL';
        strategicIntent = 'Direct high-intent prospects to start 14-day free trial.';
        destinationUrlTarget = 'https://app.instaflow.io/signup';
      } else {
        ctaType = 'DM_KEYWORD';
        strategicIntent = 'Invite prospect to DM a specific keyword to see the automated qualification flow in action.';
        suggestedKeywordTrigger = 'START';
      }
      break;

    case 'ACTIVATION':
      ctaType = 'DM_KEYWORD';
      strategicIntent = 'Direct user to test live keyword connection immediately in Instagram DMs.';
      suggestedKeywordTrigger = 'CONNECT';
      break;

    case 'RETENTION':
      ctaType = 'SHARE_WITH_PEER';
      strategicIntent = 'Encourage active users to share playbooks with peers.';
      suggestedKeywordTrigger = undefined;
      break;

    default:
      ctaType = 'COMMENT_KEYWORD';
      strategicIntent = 'Drive comment triggers.';
      suggestedKeywordTrigger = 'LEADS';
      break;
  }

  return {
    ctaType,
    strategicIntent,
    suggestedKeywordTrigger,
    destinationUrlTarget,
  };
}
