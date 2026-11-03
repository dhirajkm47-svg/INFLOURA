import type { TrendSignal } from '../trend-intelligence/types.js';
import type { TargetAudience, TargetOutcome } from './types.js';

/**
 * Deterministically resolve the primary target audience segment for a trend
 */
export function resolveTargetAudience(
  trend: TrendSignal,
  supportedAudiences: TargetAudience[] = [
    'CREATORS',
    'COACHES_CONSULTANTS',
    'MARKETING_AGENCIES',
    'GROWTH_MARKETERS',
    'SMALL_BUSINESSES',
    'SERVICE_PROVIDERS',
  ]
): TargetAudience {
  const titleLower = trend.title.toLowerCase();
  const text = `${trend.title} ${trend.summary} ${trend.keywords.join(' ')}`.toLowerCase();

  // 1. Check title prominence first
  if (supportedAudiences.includes('COACHES_CONSULTANTS') && (titleLower.includes('coach') || titleLower.includes('consultant'))) {
    return 'COACHES_CONSULTANTS';
  }
  if (supportedAudiences.includes('MARKETING_AGENCIES') && (titleLower.includes('agency') || titleLower.includes('client'))) {
    return 'MARKETING_AGENCIES';
  }
  if (supportedAudiences.includes('GROWTH_MARKETERS') && (titleLower.includes('growth marketer') || titleLower.includes('performance marketer'))) {
    return 'GROWTH_MARKETERS';
  }
  if (supportedAudiences.includes('SMALL_BUSINESSES') && (titleLower.includes('small business') || titleLower.includes('smb'))) {
    return 'SMALL_BUSINESSES';
  }
  if (supportedAudiences.includes('SERVICE_PROVIDERS') && (titleLower.includes('service provider') || titleLower.includes('freelancer'))) {
    return 'SERVICE_PROVIDERS';
  }
  if (supportedAudiences.includes('CREATORS') && (titleLower.includes('creator') || titleLower.includes('influencer') || titleLower.includes('reels'))) {
    return 'CREATORS';
  }

  // 2. Check full text keywords
  if (supportedAudiences.includes('COACHES_CONSULTANTS') && (text.includes('coach') || text.includes('consultant') || text.includes('course') || text.includes('high-ticket'))) {
    return 'COACHES_CONSULTANTS';
  }
  if (supportedAudiences.includes('MARKETING_AGENCIES') && (text.includes('agency') || text.includes('client') || text.includes('b2b service'))) {
    return 'MARKETING_AGENCIES';
  }
  if (supportedAudiences.includes('GROWTH_MARKETERS') && (text.includes('growth marketer') || text.includes('performance') || text.includes('acquisition funnel'))) {
    return 'GROWTH_MARKETERS';
  }
  if (supportedAudiences.includes('SMALL_BUSINESSES') && (text.includes('small business') || text.includes('smb') || text.includes('local business'))) {
    return 'SMALL_BUSINESSES';
  }
  if (supportedAudiences.includes('SERVICE_PROVIDERS') && (text.includes('freelancer') || text.includes('service provider') || text.includes('booking'))) {
    return 'SERVICE_PROVIDERS';
  }
  if (supportedAudiences.includes('CREATORS')) {
    return 'CREATORS';
  }

  return supportedAudiences[0] || 'CREATORS';
}

/**
 * Deterministically resolve primary and secondary business outcomes for a trend
 */
export function resolveTargetOutcomes(
  trend: TrendSignal,
  _audience: TargetAudience
): {
  primaryOutcome: TargetOutcome;
  secondaryOutcomes: TargetOutcome[];
} {
  const text = `${trend.title} ${trend.summary} ${trend.keywords.join(' ')}`.toLowerCase();

  let primaryOutcome: TargetOutcome = 'SIGNUPS';
  const secondaryOutcomes: TargetOutcome[] = [];

  if (text.includes('connect') || text.includes('integration') || text.includes('account setup') || text.includes('instagram connection')) {
    primaryOutcome = 'INSTAGRAM_CONNECTIONS';
    secondaryOutcomes.push('ACTIVATED_USERS', 'SIGNUPS');
  } else if (text.includes('pricing') || text.includes('roi') || text.includes('sales pipeline') || text.includes('paid conversion') || text.includes('high-ticket')) {
    primaryOutcome = 'PAID_CONVERSIONS';
    secondaryOutcomes.push('SIGNUPS', 'QUALIFIED_AWARENESS');
  } else if (text.includes('workflow') || text.includes('activation') || text.includes('automation setup') || text.includes('lead magnet delivery')) {
    primaryOutcome = 'ACTIVATED_USERS';
    secondaryOutcomes.push('SIGNUPS', 'INSTAGRAM_CONNECTIONS');
  } else if (text.includes('awareness') || text.includes('industry report') || text.includes('algorithm update') || text.includes('news')) {
    primaryOutcome = 'QUALIFIED_AWARENESS';
    secondaryOutcomes.push('WEBSITE_TRAFFIC');
  } else if (text.includes('guide') || text.includes('how to') || text.includes('traffic') || text.includes('case study')) {
    primaryOutcome = 'WEBSITE_TRAFFIC';
    secondaryOutcomes.push('SIGNUPS', 'QUALIFIED_AWARENESS');
  } else {
    // Default to SIGNUPS for high-relevance automation trends
    primaryOutcome = 'SIGNUPS';
    secondaryOutcomes.push('INSTAGRAM_CONNECTIONS', 'WEBSITE_TRAFFIC');
  }

  // Deduplicate and remove primary outcome from secondary outcomes
  const uniqueSecondaries = Array.from(new Set(secondaryOutcomes)).filter((o) => o !== primaryOutcome);

  return {
    primaryOutcome,
    secondaryOutcomes: uniqueSecondaries,
  };
}
