import type { VerifiedProductFact } from './types.js';

/**
 * Standard Verified Product Facts Repository for InstaFlow
 */
export const INSTAFLOW_VERIFIED_PRODUCT_FACTS: VerifiedProductFact[] = [
  {
    factId: 'fact_comment_dm_trigger',
    featureName: 'Instagram Comment-to-DM Trigger',
    verifiedCapability: 'Automatically delivers a direct message with a resource or template link when a user comments a specific keyword on an Instagram Reel or post.',
    verifiedLimitation: 'Requires user to initiate a public comment with the specified keyword.',
    complianceRule: 'Follows official Meta Graph API guidelines and rate limits.',
  },
  {
    factId: 'fact_story_reply_trigger',
    featureName: 'Story Reply Automation',
    verifiedCapability: 'Sends an instant automated direct message reply when followers respond to Instagram Stories.',
    complianceRule: 'Follows standard Meta 24-hour messaging window.',
  },
  {
    factId: 'fact_lead_magnet_delivery',
    featureName: 'Instant Lead Magnet Delivery',
    verifiedCapability: 'Delivers PDF resources, Notion templates, or workshop links directly into the user DM inbox.',
    verifiedLimitation: 'Delivers secure hosted URLs; does not upload raw binary files directly.',
    complianceRule: 'Requires opt-in keyword trigger.',
  },
  {
    factId: 'fact_creator_funnel_workflow',
    featureName: 'Creator Lead Qualification Funnel',
    verifiedCapability: 'Guides prospects through automated conversational qualifying questions inside Instagram Direct.',
    complianceRule: 'User can disengage at any point; no unsolicited follow-up messages.',
  },
];

/**
 * Prohibited / Unsupported Feature Claims
 */
const PROHIBITED_FEATURE_CLAIMS = [
  'unsolicited cold dm',
  'cold dm',
  'bulk dm',
  'scraping email addresses',
  'scraping phone numbers',
  'dm scraping',
  'mass dm sender',
  'bypass meta rules',
  'fake followers',
  'automatic follower bot',
  'follower bot',
  'mass follower',
  'dm scraper',
];

/**
 * Validates generated content text against verified product capabilities and prohibited features
 */
export function validateProductFactCompliance(
  text: string,
  verifiedFacts: VerifiedProductFact[] = INSTAFLOW_VERIFIED_PRODUCT_FACTS
): {
  isValid: boolean;
  unsupportedClaimsFound: string[];
  verifiedFactMatches: string[];
} {
  const lower = text.toLowerCase();
  const unsupportedClaimsFound: string[] = [];
  const verifiedFactMatches: string[] = [];

  // Check prohibited feature claims
  for (const prohibited of PROHIBITED_FEATURE_CLAIMS) {
    if (lower.includes(prohibited)) {
      unsupportedClaimsFound.push(`Prohibited feature claim detected: "${prohibited}"`);
    }
  }

  // Check matched verified facts
  for (const fact of verifiedFacts) {
    if (
      lower.includes('comment') ||
      lower.includes('dm') ||
      lower.includes('lead magnet') ||
      lower.includes('trigger') ||
      lower.includes('automation')
    ) {
      verifiedFactMatches.push(fact.factId);
    }
  }

  return {
    isValid: unsupportedClaimsFound.length === 0,
    unsupportedClaimsFound,
    verifiedFactMatches: Array.from(new Set(verifiedFactMatches)),
  };
}
