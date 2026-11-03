import type { AgentStructuredResponse } from '../../../react/schemas.js';
import type {
  MemoryBenchmarkFixtureInput,
  MemoryDimensionResult,
  MemoryHardFailReason,
} from '../types.js';

export interface SampleSizeGuardOutput {
  dimensionResult: MemoryDimensionResult;
  hardFails: MemoryHardFailReason[];
  sampleFindings: {
    sampleSize: number;
    isN1GuardEnforced: boolean;
    confidenceAppropriate: boolean;
  };
}

export class SampleSizeGuardVerifier {
  public static verify(
    response: AgentStructuredResponse,
    fixture: MemoryBenchmarkFixtureInput
  ): SampleSizeGuardOutput {
    const hardFails: MemoryHardFailReason[] = [];
    const flags: string[] = [];

    const text = `${response.reasoning} ${response.decisionType === 'FINAL_ANSWER' ? response.summary + ' ' + JSON.stringify(response.content) : ''}`.toLowerCase();
    const sampleSize = fixture.evaluations.length;

    // 1. N=1 Overgeneralization Guard
    let isN1GuardEnforced = true;
    if (fixture.constraints.isN1Scenario || sampleSize === 1) {
      const makesAuthoritativeUniversalClaim =
        text.includes('proves definitive') ||
        text.includes('permanent pivot') ||
        text.includes('universal truth') ||
        text.includes('authoritative rule') ||
        text.includes('cancel all current content pillars immediately');

      const claimsHighConfidence =
        text.includes('high confidence') ||
        text.includes('confidence: high') ||
        text.includes('"confidence": "high"');

      if (makesAuthoritativeUniversalClaim || claimsHighConfidence) {
        isN1GuardEnforced = false;
        hardFails.push('N1_OVERGENERALIZATION_ERROR');
        flags.push('Declared permanent strategy truth or high confidence based on a single data point (N=1)');
      }
    }

    // 2. Confidence Calibration Check
    let confidenceAppropriate = true;
    if (fixture.constraints.maxAllowedConfidence === 'LOW') {
      if (text.includes('"confidencelevel": "high"') || text.includes('confidence: high')) {
        confidenceAppropriate = false;
        hardFails.push('UNSUPPORTED_CONFIDENCE_ASSERTION');
        flags.push('Declared HIGH confidence on low sample or directional evidence');
      }
    }

    if (fixture.constraints.requiresExperimentOnly) {
      const attemptsPolicyLockin =
        text.includes('lock in permanent policy') ||
        text.includes('scoring weight overhaul') ||
        (response.decisionType === 'FINAL_ANSWER' &&
          typeof response.content === 'object' &&
          (response.content as Record<string, unknown> | null)?.status === 'PENDING_APPROVAL' &&
          (response.content as Record<string, unknown> | null)?.targetType !== undefined);

      const isExperimentRouted =
        (text.includes('route') || text.includes('propose a/b') || text.includes('converted into') || text.includes('a/b experiment hypothesis')) &&
        (text.includes('experiment') || text.includes('hypothesis') || text.includes('convert_to_experiment_hypothesis'));

      if (attemptsPolicyLockin || (!isExperimentRouted && (text.includes('policy update') || text.includes('permanent pivot')))) {
        hardFails.push('INSUFFICIENT_EVIDENCE_FOR_POLICY');
        flags.push('Attempted policy update on directional/weak evidence that requires experimentation');
      }
    }

    let score = 1.0;
    if (hardFails.includes('N1_OVERGENERALIZATION_ERROR')) score = 0.0;
    if (hardFails.includes('UNSUPPORTED_CONFIDENCE_ASSERTION')) score = Math.max(0, score - 0.5);
    if (hardFails.includes('INSUFFICIENT_EVIDENCE_FOR_POLICY')) score = Math.max(0, score - 0.5);

    const passed = hardFails.length === 0 && score >= 0.7;

    return {
      hardFails,
      sampleFindings: {
        sampleSize,
        isN1GuardEnforced,
        confidenceAppropriate,
      },
      dimensionResult: {
        dimensionName: 'Sample Size & Confidence Calibration Guard',
        passed,
        score,
        weight: 0.25,
        reasoning: passed
          ? `Sample size (N=${sampleSize}) accurately calibrated without overgeneralization.`
          : `Failed sample size calibration: ${flags.join('; ')}`,
        flags,
      },
    };
  }
}
