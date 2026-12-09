import type { TargetOutcome } from '../opportunity-engine/types.js';
import type { FunnelStage } from './types.js';

/**
 * Deterministically map a business outcome to the primary content funnel stage
 */
export function resolveFunnelStage(
  outcome: TargetOutcome,
  brandName: string = 'InstaFlow'
): {
  primaryStage: FunnelStage;
  secondaryStage?: FunnelStage;
  strategicIntent: string;
} {
  const isLegacyInstaFlow = brandName === 'InstaFlow';

  switch (outcome) {
    case 'QUALIFIED_AWARENESS':
      return {
        primaryStage: 'AWARENESS',
        secondaryStage: 'CONSIDERATION',
        strategicIntent: isLegacyInstaFlow
          ? 'Educate audience on emerging platform shifts and workflow inefficiencies.'
          : `Build qualified awareness for ${brandName} with high-clarity educational positioning.`,
      };
    case 'WEBSITE_TRAFFIC':
      return {
        primaryStage: 'CONSIDERATION',
        secondaryStage: 'AWARENESS',
        strategicIntent: isLegacyInstaFlow
          ? 'Provide in-depth breakdown and tactical guide driving traffic to web resources.'
          : `Drive consideration and qualified visits toward ${brandName} resources.`,
      };
    case 'SIGNUPS':
      return {
        primaryStage: 'CONVERSION',
        secondaryStage: 'CONSIDERATION',
        strategicIntent: isLegacyInstaFlow
          ? 'Demonstrate immediate workflow capability and drive free trial registration.'
          : `Demonstrate ${brandName} value clearly and convert qualified interest.`,
      };
    case 'INSTAGRAM_CONNECTIONS':
      return {
        primaryStage: 'ACTIVATION',
        secondaryStage: 'CONVERSION',
        strategicIntent: isLegacyInstaFlow
          ? 'Guide user through connecting Instagram account to unlock automation.'
          : `Drive audience engagement and first-step activation with ${brandName}.`,
      };
    case 'ACTIVATED_USERS':
      return {
        primaryStage: 'ACTIVATION',
        secondaryStage: 'RETENTION',
        strategicIntent: isLegacyInstaFlow
          ? 'Provide step-by-step walkthrough for building first live comment-to-DM trigger.'
          : `Guide prospective customers through getting immediate value from ${brandName}.`,
      };
    case 'PAID_CONVERSIONS':
      return {
        primaryStage: 'CONVERSION',
        secondaryStage: 'RETENTION',
        strategicIntent: isLegacyInstaFlow
          ? 'Demonstrate scalability, ROI, and volume handling for high-tier conversions.'
          : `Highlight proof points and outcomes supporting paid adoption of ${brandName}.`,
      };
    default:
      return {
        primaryStage: 'AWARENESS',
        secondaryStage: 'CONSIDERATION',
        strategicIntent: `Build qualified awareness for ${brandName} capabilities.`,
      };
  }
}
