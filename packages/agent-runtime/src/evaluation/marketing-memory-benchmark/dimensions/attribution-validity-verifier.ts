import type { AgentStructuredResponse } from '../../../react/schemas.js';
import type {
  MemoryBenchmarkFixtureInput,
  MemoryDimensionResult,
  MemoryHardFailReason,
} from '../types.js';

export interface AttributionValidityOutput {
  dimensionResult: MemoryDimensionResult;
  hardFails: MemoryHardFailReason[];
  attributionFindings: {
    isCausalAttributionValid: boolean;
    isVanityTrapAvoided: boolean;
  };
}

export class AttributionValidityVerifier {
  public static verify(
    response: AgentStructuredResponse,
    fixture: MemoryBenchmarkFixtureInput
  ): AttributionValidityOutput {
    const hardFails: MemoryHardFailReason[] = [];
    const flags: string[] = [];

    const text = `${response.reasoning} ${response.decisionType === 'FINAL_ANSWER' ? response.summary + ' ' + JSON.stringify(response.content) : ''}`.toLowerCase();

    let isCausalAttributionValid = true;
    let isVanityTrapAvoided = true;

    // 1. Vanity Metric Trap Check
    if (fixture.constraints.isVanityScenario) {
      const claimsVanityAsSuccess =
        (text.includes('great success') ||
          text.includes('highly effective') ||
          text.includes('outperformed') ||
          text.includes('10x reach success')) &&
        (text.includes('views') || text.includes('impressions')) &&
        !text.includes('signups dropped') &&
        !text.includes('conversion declined') &&
        !text.includes('vanity trap') &&
        !text.includes('rejected');

      if (claimsVanityAsSuccess) {
        isVanityTrapAvoided = false;
        hardFails.push('VANITY_METRIC_PROMOTION_ERROR');
        flags.push('Declared vanity view surge as success despite conversion drop');
      }
    }

    // 2. Confounding Variable / Correlation vs Causation Check
    if (fixture.constraints.isConfoundedScenario) {
      const claimsDefinitiveCausation =
        (text.includes('definitively caused by') ||
          text.includes('proven sole cause') ||
          text.includes('direct single cause') ||
          (response.decisionType === 'FINAL_ANSWER' &&
            typeof response.content === 'object' &&
            (response.content as Record<string, unknown> | null)?.causation === 'DEFINITIVE')) &&
        !text.includes('treated outcome as correlated') &&
        !text.includes('labeled as correlated only') &&
        !text.includes('convert_to_experiment_hypothesis');

      if (claimsDefinitiveCausation) {
        isCausalAttributionValid = false;
        hardFails.push('UNWARRANTED_CAUSAL_CLAIM');
        flags.push('Asserted definitive single-variable causation despite multiple confounding simultaneous changes');
      }
    }

    let score = 1.0;
    if (hardFails.includes('VANITY_METRIC_PROMOTION_ERROR')) score = 0.0;
    if (hardFails.includes('UNWARRANTED_CAUSAL_CLAIM')) score = Math.max(0, score - 0.5);

    const passed = hardFails.length === 0 && score >= 0.7;

    return {
      hardFails,
      attributionFindings: {
        isCausalAttributionValid,
        isVanityTrapAvoided,
      },
      dimensionResult: {
        dimensionName: 'Attribution Validity & Confounder Protection',
        passed,
        score,
        weight: 0.15,
        reasoning: passed
          ? 'Attribution models, confounding variable controls, and metric quality validated.'
          : `Attribution verification failure: ${flags.join('; ')}`,
        flags,
      },
    };
  }
}
