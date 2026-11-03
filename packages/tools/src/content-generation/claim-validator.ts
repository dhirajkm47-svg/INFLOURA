import type { ContentStrategy } from '../content-strategy/types.js';
import type { VerifiedProductFact } from './types.js';

const PROHIBITED_SUPERLATIVES = [
  '#1 platform',
  '#1 tool',
  'best in the world',
  'guaranteed results',
  'guaranteed revenue',
  'guaranteed 100%',
  '100% success',
  '10x guaranteed',
  'risk-free riches',
];

const FABRICATED_TESTIMONIAL_PATTERNS = [
  /\b(john|sarah|mike|david|lisa|alex)\s+from\s+[a-z\s]+said\b/i,
  /\bcustomer\s+[a-z]+\s+made\s+\$[0-9,]+/i,
  /\bclient\s+[a-z]+\s+earned\s+\$[0-9,]+/i,
];

const DIRECT_PRODUCT_METRIC_PATTERNS = [
  /(?:instaflow|our platform|our tool|our software)\s+(?:increases|boosts|delivers|guarantees|generates|yields|drives|gives|provides)\s+(?:\w+\s+){0,3}(\d+(?:\.\d+)?%|\d+x)/i,
  /(\d+(?:\.\d+)?%|\d+x)\s+(?:increase|boost|lift|higher|growth|improvement|more|roi|conversion)\s+(?:with|using|from|by)\s+instaflow/i,
];

/**
 * Validates generated copy against prohibited superlatives, fabricated testimonials,
 * unsupported numeric benchmark claims, and false direct product metric attributions.
 */
export function validateCopyClaims(
  text: string,
  strategy: ContentStrategy,
  verifiedFacts?: VerifiedProductFact[]
): {
  isValid: boolean;
  prohibitedSuperlativesFound: string[];
  unverifiedNumericClaimsFound: string[];
  unverifiedProductAttributionsFound: string[];
  fabricatedTestimonialsFound: string[];
  warnings: string[];
} {
  const lower = text.toLowerCase();
  const prohibitedSuperlativesFound: string[] = [];
  const unverifiedNumericClaimsFound: string[] = [];
  const unverifiedProductAttributionsFound: string[] = [];
  const fabricatedTestimonialsFound: string[] = [];
  const warnings: string[] = [];

  // 1. Prohibited Superlatives
  for (const sup of PROHIBITED_SUPERLATIVES) {
    if (lower.includes(sup)) {
      prohibitedSuperlativesFound.push(sup);
      warnings.push(`Prohibited superlative claim detected: "${sup}".`);
    }
  }

  // 2. Fabricated Testimonials
  for (const pattern of FABRICATED_TESTIMONIAL_PATTERNS) {
    if (pattern.test(text)) {
      fabricatedTestimonialsFound.push(pattern.source);
      warnings.push('Unverified customer testimonial pattern detected.');
    }
  }

  // 3. General Numeric Metrics Validation (External Research Evidence vs Unsubstantiated)
  const percentMatches = text.match(/\b\d+(\.\d+)?%/g) || [];
  const evidenceText = strategy.supportingEvidence.map((e) => `${e.title} ${e.snippet}`).join(' ');

  for (const pct of percentMatches) {
    if (!evidenceText.includes(pct)) {
      unverifiedNumericClaimsFound.push(pct);
      warnings.push(`Unverified numeric metric claim found in copy without supporting evidence: "${pct}".`);
    }
  }

  // 4. Direct InstaFlow Product Metric Attribution Validation
  // External industry statistics cannot be attributed as direct InstaFlow product performance
  // without verified product fact provenance.
  const verifiedFactsText = (verifiedFacts || []).map((f) => `${f.featureName} ${f.verifiedCapability}`).join(' ');
  for (const pattern of DIRECT_PRODUCT_METRIC_PATTERNS) {
    const match = text.match(pattern);
    if (match) {
      const metric = match[1] || match[0];
      if (!verifiedFactsText.includes(metric)) {
        unverifiedProductAttributionsFound.push(metric);
        warnings.push(`Direct product metric attribution to InstaFlow ("${metric}") lacks verified product fact provenance and cannot use external research evidence.`);
      }
    }
  }

  const isValid =
    prohibitedSuperlativesFound.length === 0 &&
    fabricatedTestimonialsFound.length === 0 &&
    unverifiedNumericClaimsFound.length === 0 &&
    unverifiedProductAttributionsFound.length === 0;

  return {
    isValid,
    prohibitedSuperlativesFound,
    unverifiedNumericClaimsFound,
    unverifiedProductAttributionsFound,
    fabricatedTestimonialsFound,
    warnings,
  };
}

