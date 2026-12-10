import type { ContentStrategy } from '../content-strategy/types.js';
import type { AudiencePersona } from '@infloura/schemas';
import type {
  BrandVoiceConfig,
  ContentQualityReport,
  ContentType,
  FormatConstraintConfig,
  VerifiedProductFact,
} from './types.js';
import { validateCopyClaims } from './claim-validator.js';
import { validateProductFactCompliance } from './product-facts.js';
import { evaluateBrandVoiceCompliance } from './brand-voice.js';

export interface AudienceExclusionValidationResult {
  isValid: boolean;
  violations: string[];
  feedbackNotes: string[];
  deduction: number;
}

/**
 * Validate that draft copy does not violate persona exclusions
 */
export function validateAudienceExclusions(
  text: string,
  persona?: AudiencePersona
): AudienceExclusionValidationResult {
  if (!persona || !Array.isArray(persona.exclusions) || persona.exclusions.length === 0) {
    return {
      isValid: true,
      violations: [],
      feedbackNotes: [],
      deduction: 0,
    };
  }

  const normalizedText = text.toLowerCase();
  const violations: string[] = [];

  for (const rawExclusion of persona.exclusions) {
    const exclusion = (typeof rawExclusion === 'string' ? rawExclusion : '').trim();
    if (!exclusion) continue;
    const normalizedExclusion = exclusion.toLowerCase();
    if (normalizedText.includes(normalizedExclusion)) {
      if (!violations.includes(exclusion)) {
        violations.push(exclusion);
      }
    }
  }

  const deduction = Math.min(violations.length * 20, 40);
  const feedbackNotes = violations.map(
    (v) => `Audience persona exclusion violation: content contains forbidden phrase "${v}".`
  );

  return {
    isValid: violations.length === 0,
    violations,
    feedbackNotes,
    deduction,
  };
}

/**
 * Deterministically evaluate generated draft copy quality
 */
export function evaluateContentQuality(
  fullCopyText: string,
  strategy: ContentStrategy,
  _contentType: ContentType,
  brandVoice: BrandVoiceConfig,
  verifiedFacts?: VerifiedProductFact[],
  constraints?: FormatConstraintConfig,
  audiencePersona?: AudiencePersona
): ContentQualityReport {
  const feedbackNotes: string[] = [];

  // 1. Claim Safety Check
  const claimCheck = validateCopyClaims(fullCopyText, strategy, verifiedFacts);
  feedbackNotes.push(...claimCheck.warnings);

  // 2. Product Fact Check
  const factCheck = validateProductFactCompliance(fullCopyText, verifiedFacts);
  feedbackNotes.push(...factCheck.unsupportedClaimsFound);

  // 3. Brand Voice Check
  const voiceCheck = evaluateBrandVoiceCompliance(fullCopyText, brandVoice);
  feedbackNotes.push(...voiceCheck.feedbackNotes);

  // 3b. Audience Persona Exclusions Check
  const exclusionCheck = validateAudienceExclusions(fullCopyText, audiencePersona);
  feedbackNotes.push(...exclusionCheck.feedbackNotes);

  // 4. Format Compliance Check
  let formatCompliancePassed = true;
  if (constraints) {
    if (fullCopyText.length > constraints.maxCaptionLength * 2) {
      formatCompliancePassed = false;
      feedbackNotes.push(`Content length (${fullCopyText.length} chars) exceeds maximum allowed.`);
    }
  }

  // 5. Strategy Alignment
  let strategyAlignmentScore = 0.90;
  const lowerText = fullCopyText.toLowerCase();
  if (strategy.ctaStrategy.suggestedKeywordTrigger && lowerText.includes(strategy.ctaStrategy.suggestedKeywordTrigger.toLowerCase())) {
    strategyAlignmentScore = 1.0;
  }

  // 6. Brand Voice Score
  const brandVoiceScore = voiceCheck.isCompliant ? 0.95 : 0.60;

  // 7. Overall Score Calculation
  let overall = 85;
  if (!claimCheck.isValid) overall -= 30;
  if (!factCheck.isValid) overall -= 25;
  if (!voiceCheck.isCompliant) overall -= 15;
  if (!formatCompliancePassed) overall -= 20;
  if (!exclusionCheck.isValid) overall -= exclusionCheck.deduction;

  const overallScore = Math.max(0, Math.min(100, overall));

  return {
    strategyAlignmentScore,
    brandVoiceScore,
    claimSafetyPassed: claimCheck.isValid,
    productFactsVerified: factCheck.isValid,
    formatCompliancePassed,
    overallScore,
    feedbackNotes,
  };
}
