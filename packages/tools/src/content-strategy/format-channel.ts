import type { TargetAudience, TargetOutcome } from '../opportunity-engine/types.js';
import type { ContentFormat, DistributionChannel } from './types.js';

/**
 * Deterministically select primary Channel and Format based on Audience and Outcome
 */
export function resolveChannelAndFormat(
  audience: TargetAudience,
  outcome: TargetOutcome,
  allowedChannels: DistributionChannel[] = ['INSTAGRAM', 'LINKEDIN', 'YOUTUBE', 'WEBSITE']
): {
  primaryChannel: DistributionChannel;
  primaryFormat: ContentFormat;
  secondaryFormat: ContentFormat;
  channelRationale: string;
} {
  switch (audience) {
    case 'MARKETING_AGENCIES':
    case 'GROWTH_MARKETERS': {
      const primaryChannel: DistributionChannel = allowedChannels.includes('LINKEDIN') ? 'LINKEDIN' : 'INSTAGRAM';
      const primaryFormat: ContentFormat = outcome === 'WEBSITE_TRAFFIC' || audience === 'GROWTH_MARKETERS' ? 'CASE_STUDY' : 'CAROUSEL';
      const secondaryFormat: ContentFormat = 'THREAD';
      return {
        primaryChannel,
        primaryFormat,
        secondaryFormat,
        channelRationale: 'B2B agencies and growth marketers prioritize text breakdowns, carousels, and case studies on LinkedIn.',
      };
    }

    case 'COACHES_CONSULTANTS':
    case 'SERVICE_PROVIDERS': {
      const primaryChannel: DistributionChannel = allowedChannels.includes('INSTAGRAM') ? 'INSTAGRAM' : 'LINKEDIN';
      const primaryFormat: ContentFormat = 'CAROUSEL';
      const secondaryFormat: ContentFormat = 'SHORT_FORM_VIDEO';
      return {
        primaryChannel,
        primaryFormat,
        secondaryFormat,
        channelRationale: 'Coaches and service providers achieve highest engagement with visual multi-slide carousels and Reels on Instagram.',
      };
    }

    case 'CREATORS':
    case 'SMALL_BUSINESSES':
    default: {
      const primaryChannel: DistributionChannel = allowedChannels.includes('INSTAGRAM') ? 'INSTAGRAM' : 'WEBSITE';
      const primaryFormat: ContentFormat = 'SHORT_FORM_VIDEO';
      const secondaryFormat: ContentFormat = 'CAROUSEL';
      return {
        primaryChannel,
        primaryFormat,
        secondaryFormat,
        channelRationale: 'Creators and SMBs drive maximum comment triggers through short-form video Reels on Instagram.',
      };
    }
  }
}
