import type { ContentStrategy } from '../content-strategy/types.js';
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

/**
 * Deterministically evaluate generated draft copy quality
 */
export function evaluateContentQuality(
  fullCopyText: string,
  strategy: ContentStrategy,
  _contentType: ContentType,
  brandVoice: BrandVoiceConfig,
  verifiedFacts?: VerifiedProductFact[],
  constraints?: FormatConstraintConfig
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
