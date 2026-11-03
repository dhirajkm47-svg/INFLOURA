import type { TargetOutcome } from '../opportunity-engine/types.js';
import type { FunnelStage } from './types.js';

/**
 * Deterministically map a business outcome to the primary content funnel stage
 */
export function resolveFunnelStage(outcome: TargetOutcome): {
  primaryStage: FunnelStage;
  secondaryStage?: FunnelStage;
  strategicIntent: string;
} {
  switch (outcome) {
    case 'QUALIFIED_AWARENESS':
      return {
        primaryStage: 'AWARENESS',
        secondaryStage: 'CONSIDERATION',
        strategicIntent: 'Educate audience on emerging platform shifts and workflow inefficiencies.',
      };
    case 'WEBSITE_TRAFFIC':
      return {
        primaryStage: 'CONSIDERATION',
        secondaryStage: 'AWARENESS',
        strategicIntent: 'Provide in-depth breakdown and tactical guide driving traffic to web resources.',
      };
    case 'SIGNUPS':
      return {
        primaryStage: 'CONVERSION',
        secondaryStage: 'CONSIDERATION',
        strategicIntent: 'Demonstrate immediate workflow capability and drive free trial registration.',
      };
    case 'INSTAGRAM_CONNECTIONS':
      return {
        primaryStage: 'ACTIVATION',
        secondaryStage: 'CONVERSION',
        strategicIntent: 'Guide user through connecting Instagram account to unlock automation.',
      };
    case 'ACTIVATED_USERS':
      return {
        primaryStage: 'ACTIVATION',
        secondaryStage: 'RETENTION',
        strategicIntent: 'Provide step-by-step walkthrough for building first live comment-to-DM trigger.',
      };
    case 'PAID_CONVERSIONS':
      return {
        primaryStage: 'CONVERSION',
        secondaryStage: 'RETENTION',
        strategicIntent: 'Demonstrate scalability, ROI, and volume handling for high-tier conversions.',
      };
    default:
      return {
        primaryStage: 'AWARENESS',
        secondaryStage: 'CONSIDERATION',
        strategicIntent: 'Build qualified awareness for InstaFlow capabilities.',
      };
  }
}
