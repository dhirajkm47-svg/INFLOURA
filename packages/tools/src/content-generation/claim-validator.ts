import type { ContentStrategy } from '../content-strategy/types.js';
import type { VerifiedProductFact } from './types.js';

export const PROHIBITED_SUPERLATIVES = [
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

export const FABRICATED_TESTIMONIAL_PATTERNS = [
  /\b(?:john|sarah|mike|david|lisa|alex|emily|james|dhiraj|robert|emma|chris|anna|mark|dan)\s+from\s+[a-z\s]{2,30}\s+(?:said|claims|stated|shared|posted)\b/i,
  /\b(?:customer|client|user|founder|creator)\s+[a-z]{2,20}\s+(?:said|claims|stated|shared)\b/i,
  /\b(?:customer|client|user|member)\s+[a-z0-9_\-\s]{1,30}\s+(?:made|earned|generated|saved)\s+[\$₹€£]?[0-9,]+/i,
  /\bcustomer\s+[a-z]+\s+made\s+[\$₹€£]?[0-9,]+/i,
  /\bclient\s+[a-z]+\s+earned\s+[\$₹€£]?[0-9,]+/i,
];

export const DIRECT_PRODUCT_METRIC_PATTERNS = [
  /(?:instaflow|our platform|our tool|our software)\s+(?:increases|boosts|delivers|guarantees|generates|yields|drives|gives|provides)\s+(?:\w+\s+){0,3}(\d+(?:\.\d+)?%|\d+x)/i,
  /(\d+(?:\.\d+)?%|\d+x)\s+(?:increase|boost|lift|higher|growth|improvement|more|roi|conversion)\s+(?:with|using|from|by)\s+instaflow/i,
];

/**
 * Normalizes copy text for claim safety evaluation:
 * - Applies Unicode NFKC normalization
 * - Maps common Cyrillic and Greek homoglyphs to ASCII equivalents
 * - Collapses repeated whitespace and newlines
 */
export function normalizeClaimText(input: string): string {
  if (!input || typeof input !== 'string') return '';
  let s = input.normalize('NFKC');
  const homoglyphs: Record<string, string> = {
    'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'ѕ': 's', 'і': 'i', 'ј': 'j',
    'А': 'A', 'Е': 'E', 'О': 'O', 'Р': 'P', 'С': 'C', 'У': 'Y', 'Х': 'X', 'Ѕ': 'S', 'І': 'I', 'Ј': 'J',
    'υ': 'u', 'ο': 'o', 'α': 'a', 'ε': 'e',
  };
  s = s.replace(/[аеорсухѕіјАЕОРСУХЅІЈυοαε]/g, (ch) => homoglyphs[ch] || ch);
  s = s.replace(/\s+/g, ' ');
  return s.toLowerCase().trim();
}

/**
 * Strips punctuation characters to detect claims separated by hyphens, underscores, or commas
 */
export function stripPunctuationForClaims(input: string): string {
  return input
    .replace(/[-_.,!?;:()[\]{}'"\\/|@#$%^&*+=~`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Validates standalone draft copy against prohibited superlatives and fabricated testimonials
 */
export function validateDraftCopySafety(text: string): {
  isValid: boolean;
  prohibitedSuperlativesFound: string[];
  fabricatedTestimonialsFound: string[];
  warnings: string[];
} {
  const normalized = normalizeClaimText(text);
  const stripped = stripPunctuationForClaims(normalized);
  const prohibitedSuperlativesFound: string[] = [];
  const fabricatedTestimonialsFound: string[] = [];
  const warnings: string[] = [];

  for (const sup of PROHIBITED_SUPERLATIVES) {
    const normSup = normalizeClaimText(sup);
    const stripSup = stripPunctuationForClaims(normSup);
    if (normalized.includes(normSup) || stripped.includes(stripSup)) {
      prohibitedSuperlativesFound.push(sup);
      warnings.push(`Prohibited superlative claim detected: "${sup}".`);
    }
  }

  for (const pattern of FABRICATED_TESTIMONIAL_PATTERNS) {
    if (pattern.test(normalized) || pattern.test(text)) {
      fabricatedTestimonialsFound.push(pattern.source);
      warnings.push('Unverified customer testimonial pattern detected.');
    }
  }

  return {
    isValid: prohibitedSuperlativesFound.length === 0 && fabricatedTestimonialsFound.length === 0,
    prohibitedSuperlativesFound,
    fabricatedTestimonialsFound,
    warnings,
  };
}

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
  const normalized = normalizeClaimText(text);
  const stripped = stripPunctuationForClaims(normalized);
  const prohibitedSuperlativesFound: string[] = [];
  const unverifiedNumericClaimsFound: string[] = [];
  const unverifiedProductAttributionsFound: string[] = [];
  const fabricatedTestimonialsFound: string[] = [];
  const warnings: string[] = [];

  // 1. Prohibited Superlatives
  for (const sup of PROHIBITED_SUPERLATIVES) {
    const normSup = normalizeClaimText(sup);
    const stripSup = stripPunctuationForClaims(normSup);
    if (normalized.includes(normSup) || stripped.includes(stripSup)) {
      prohibitedSuperlativesFound.push(sup);
      warnings.push(`Prohibited superlative claim detected: "${sup}".`);
    }
  }

  // 2. Fabricated Testimonials
  for (const pattern of FABRICATED_TESTIMONIAL_PATTERNS) {
    if (pattern.test(normalized) || pattern.test(text)) {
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

