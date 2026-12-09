import type { MarketingOpportunity } from '../opportunity-engine/types.js';
import type {
  ContentFormat,
  CtaStrategy,
  DistributionChannel,
  HookStrategy,
  NarrativePattern,
  PositioningApproach,
  StrategyVariant,
} from './types.js';

/**
 * Deterministically generate 1 to 3 controlled strategy variants for downstream A/B testing
 */
export function generateStrategyVariants(
  opportunity: MarketingOpportunity,
  primaryPositioning: PositioningApproach,
  primaryNarrative: NarrativePattern,
  primaryFormat: ContentFormat,
  primaryChannel: DistributionChannel,
  primaryHook: HookStrategy,
  primaryCta: CtaStrategy,
  proofAvailability: 'VERIFIED_EVIDENCE' | 'THEORETICAL_FIT' | 'UNKNOWN',
  brandContext?: { brandName: string; targetAudience?: string | undefined }
): StrategyVariant[] {
  const brandName = brandContext?.brandName?.trim() || 'InstaFlow';
  const isLegacyInstaFlow = brandName === 'InstaFlow';
  const audienceLabel = brandContext?.targetAudience?.trim() || 'target audience';
  const variants: StrategyVariant[] = [];

  // Variant A: Primary Angle
  variants.push({
    variantId: 'var_primary_a',
    variantName: `Variant A: Primary ${primaryPositioning.replace('_', ' ')} Angle`,
    positioning: primaryPositioning,
    narrativePattern: primaryNarrative,
    format: primaryFormat,
    channel: primaryChannel,
    hookStrategy: primaryHook,
    ctaStrategy: primaryCta,
    strategicRationale: 'Baseline high-probability angle aligned directly with the primary opportunity taxonomy.',
  });

  // Variant B: Alternative Contrast/Problem Angle (if opportunity is strong enough)
  if (opportunity.opportunityScore >= 50) {
    const altPositioning: PositioningApproach = primaryPositioning === 'CONTRAST' ? 'PROBLEM_FIRST' : 'CONTRAST';
    const altNarrative: NarrativePattern =
      altPositioning === 'CONTRAST' ? 'MISTAKE_CONSEQUENCE_BETTER_APPROACH' : 'BEFORE_AFTER';
    const altFormat: ContentFormat = primaryFormat === 'SHORT_FORM_VIDEO' ? 'CAROUSEL' : 'SHORT_FORM_VIDEO';

    const altHook: HookStrategy = {
      hookType: 'CONTRARIAN',
      psychologicalAngle: isLegacyInstaFlow
        ? 'Challenging outdated manual DM response habits.'
        : `Challenging common misconceptions among ${audienceLabel}.`,
      painPointTargeted: isLegacyInstaFlow
        ? 'Friction of sending manual links to hundreds of comments.'
        : `Friction of outdated approaches that ${brandName} improves.`,
      recommendedAngle: isLegacyInstaFlow
        ? 'Why relying on bio links is quietly reducing creator conversion rates.'
        : `Why conventional habits hold back ${audienceLabel}—and how ${brandName} helps.`,
      antiPatternsToAvoid: primaryHook.antiPatternsToAvoid,
    };

    variants.push({
      variantId: 'var_contrast_b',
      variantName: `Variant B: Contrarian ${altPositioning.replace('_', ' ')} Angle`,
      positioning: altPositioning,
      narrativePattern: altNarrative,
      format: altFormat,
      channel: primaryChannel,
      hookStrategy: altHook,
      ctaStrategy: primaryCta,
      strategicRationale: isLegacyInstaFlow
        ? 'Alternative angle challenging conventional wisdom to capture high-intent problem-aware creators.'
        : `Alternative angle contrasting status-quo assumptions for ${audienceLabel}.`,
    });
  }

  // Variant C: Proof-Led / Authority Teardown (Only if opportunity is high-confidence >= 80)
  if (opportunity.opportunityScore >= 80) {
    const isProofAvailable = proofAvailability === 'VERIFIED_EVIDENCE';
    const proofRationale = isProofAvailable
      ? 'Authority teardown backed by verified primary source evidence.'
      : 'Structural breakdown (empirical proof benchmarks unconfirmed, framing as workflow framework).';

    variants.push({
      variantId: 'var_authority_c',
      variantName: isProofAvailable ? 'Variant C: Proof-Led Case Study' : 'Variant C: Authority Framework Breakdown',
      positioning: isProofAvailable ? 'PROOF_LED' : 'AUTHORITY',
      narrativePattern: 'TREND_IMPLICATION_RESPONSE',
      format: 'CASE_STUDY',
      channel: primaryChannel === 'INSTAGRAM' ? 'LINKEDIN' : primaryChannel,
      hookStrategy: {
        hookType: isProofAvailable ? 'DATA' : 'HOW_TO',
        psychologicalAngle: 'Evidence-backed credibility and tactical implementation.',
        painPointTargeted: 'Need for verified conversion mechanics before adopting new solutions.',
        recommendedAngle: isProofAvailable
          ? 'Break down the exact observed evidence and structured takeaways.'
          : 'Break down the structural framework without fabricating empirical statistics.',
        antiPatternsToAvoid: ['Never invent fake percentage gains or unverified conversion statistics.'],
      },
      ctaStrategy: {
        ctaType: 'VISIT_WEBSITE',
        strategicIntent: `Direct to in-depth teardown and guide for ${brandName}.`,
        destinationUrlTarget: isLegacyInstaFlow ? 'https://instaflow.io/blueprints' : undefined,
      },
      strategicRationale: proofRationale,
    });
  }

  return variants;
}
