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
  proofAvailability: 'VERIFIED_EVIDENCE' | 'THEORETICAL_FIT' | 'UNKNOWN'
): StrategyVariant[] {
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
      psychologicalAngle: 'Challenging outdated manual DM response habits.',
      painPointTargeted: 'Friction of sending manual links to hundreds of comments.',
      recommendedAngle: 'Why relying on bio links is quietly reducing creator conversion rates.',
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
      strategicRationale: 'Alternative angle challenging conventional wisdom to capture high-intent problem-aware creators.',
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
        painPointTargeted: 'Need for verified conversion mechanics before adopting new tools.',
        recommendedAngle: isProofAvailable
          ? 'Break down the exact conversion numbers and workflow steps.'
          : 'Break down the structural workflow framework without fabricating empirical statistics.',
        antiPatternsToAvoid: ['Never invent fake percentage gains or unverified conversion statistics.'],
      },
      ctaStrategy: {
        ctaType: 'VISIT_WEBSITE',
        strategicIntent: 'Direct to in-depth case study and implementation blueprint on website.',
        destinationUrlTarget: 'https://instaflow.io/blueprints',
      },
      strategicRationale: proofRationale,
    });
  }

  return variants;
}
