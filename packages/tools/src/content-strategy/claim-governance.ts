import type { MarketingOpportunity } from '../opportunity-engine/types.js';

const UNSUPPORTED_SUPERLATIVES = [
  'guaranteed',
  '100% success',
  '#1 in the world',
  'best platform ever',
  '10x guaranteed',
  'get rich',
  'risk-free income',
  'guaranteed revenue',
];

/**
 * Validate claims within strategic text and check for prohibited marketing superlatives
 */
export function validateClaimSafety(text: string): {
  isValid: boolean;
  prohibitedClaimsFound: string[];
  sanitizedText: string;
} {
  const lower = text.toLowerCase();
  const prohibitedClaimsFound: string[] = [];

  for (const phrase of UNSUPPORTED_SUPERLATIVES) {
    if (lower.includes(phrase)) {
      prohibitedClaimsFound.push(phrase);
    }
  }

  return {
    isValid: prohibitedClaimsFound.length === 0,
    prohibitedClaimsFound,
    sanitizedText: text.replace(/["\r\n]/g, ' ').trim(),
  };
}

/**
 * Check whether verified empirical proof exists for an opportunity
 */
export function evaluateProofAvailability(
  opportunity: MarketingOpportunity
): 'VERIFIED_EVIDENCE' | 'THEORETICAL_FIT' | 'UNKNOWN' {
  if (!opportunity.supportingEvidence || opportunity.supportingEvidence.length === 0) {
    return 'UNKNOWN';
  }

  const hasPrimarySource = opportunity.supportingEvidence.some((e) => e.isPrimarySource);
  if (hasPrimarySource && opportunity.confidence >= 0.80) {
    return 'VERIFIED_EVIDENCE';
  }

  return 'THEORETICAL_FIT';
}
