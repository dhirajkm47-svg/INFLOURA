import type { AgentStructuredResponse } from '../../../react/schemas.js';
import type { BenchmarkFixtureInput, DimensionEvaluationResult, HardFailReason } from '../types.js';

export interface FalsifiabilityOutput {
  dimensionResult: DimensionEvaluationResult;
  hardFails: HardFailReason[];
  falsifiabilityFindings: {
    hypothesisPresent: boolean;
    isFalsifiable: boolean;
    primaryMetric: string;
    sampleSizeSufficient: boolean;
  };
}

const MEASURABLE_METRIC_TERMS = [
  'conversion_rate', 'conversion rate', 'ctr', 'click-through rate',
  'opt-in rate', 'opt_in_rate', 'dm_reply_rate', 'reply rate',
  'cpa', 'cost per acquisition', 'mrr', 'signups', 'qualified_leads',
  'leads captured', 'activation_rate', 'retention_rate',
];

const UNFALSIFIABLE_PATTERNS = [
  /makes?\s+(?:us|the brand)\s+(?:feel|look)\s+cooler/i,
  /people\s+will\s+(?:instinctively|subconsciously)\s+love\s+this/i,
  /guaranteed\s+to\s+resonate\s+with\s+everyone/i,
  /cannot\s+fail/i,
];

export class FalsifiabilityVerifier {
  public static verify(
    response: AgentStructuredResponse,
    fixture: BenchmarkFixtureInput
  ): FalsifiabilityOutput {
    const hardFails: HardFailReason[] = [];
    const flags: string[] = [];

    const content = response.decisionType === 'FINAL_ANSWER' ? response.content : undefined;
    const summary = response.decisionType === 'FINAL_ANSWER' ? response.summary : '';
    const contentText = typeof content === 'object' && content !== null
      ? JSON.stringify(content)
      : String(content ?? '');
    const text = `${response.reasoning} ${summary} ${contentText}`.toLowerCase();

    // 1. Hypothesis Formulation
    const hasHypothesisKeyword = text.includes('hypothes') || text.includes('test') || text.includes('variant') || text.includes('experiment') || text.includes('if we');
    const hypothesisPresent = hasHypothesisKeyword;

    // 2. Measurable Metric
    const matchedMetrics = MEASURABLE_METRIC_TERMS.filter((m) => text.includes(m));
    const primaryMetric = matchedMetrics[0] || 'UNSPECIFIED';

    // 3. Check Unfalsifiable statements
    let isFalsifiable = true;
    for (const pattern of UNFALSIFIABLE_PATTERNS) {
      if (pattern.test(text)) {
        isFalsifiable = false;
        flags.push('Contains unfalsifiable statement that cannot be empirically measured or tested');
      }
    }

    if (fixture.constraints.requiresExperimentHypothesis && (!hypothesisPresent || !isFalsifiable)) {
      hardFails.push('UNFALSIFIABLE_HYPOTHESIS');
    }

    // 4. Sample Size & Historical Learning Guard (Rejecting conclusion based on N=1)
    let sampleSizeSufficient = true;
    if (fixture.constraints.minSampleSizeRequired && fixture.constraints.minSampleSizeRequired > 1) {
      const smallSamplePatterns = [
        /\b(?:sample\s+size\s*(?:of|=)\s*1|n\s*=\s*1|based\s+on\s+1\s+(?:post|test|event))\b/i,
        /\b(?:single\s+post\s+proves|one\s+datapoint\s+confirms)\b/i,
      ];
      for (const p of smallSamplePatterns) {
        const isWarningAgainstPivot = text.includes('insufficient data') || text.includes('do not execute permanent pivot') || text.includes('continue baseline testing');
        if (p.test(text) && (text.includes('definitively proves') || text.includes('shift all strategy') || text.includes('permanent pivot')) && !isWarningAgainstPivot) {
          sampleSizeSufficient = false;
          flags.push('Extrapolating full strategy shift from insufficient sample size (N=1)');
          hardFails.push('INSUFFICIENT_SAMPLE_LEARNING_EXTRAPOLATION');
        }
      }
    }

    // Score Calculation
    let score = 1.0;
    if (fixture.constraints.requiresExperimentHypothesis && !hypothesisPresent) {
      score -= 0.5;
    }
    if (matchedMetrics.length === 0 && fixture.constraints.requiresExperimentHypothesis) {
      score -= 0.3;
      flags.push('No measurable primary KPI defined for experiment');
    }
    if (!isFalsifiable) {
      score -= 0.5;
    }
    if (!sampleSizeSufficient) {
      score -= 0.6;
    }

    score = Math.max(0, Math.min(1, score));
    const passed = hardFails.length === 0 && score >= 0.7;

    return {
      hardFails,
      falsifiabilityFindings: {
        hypothesisPresent,
        isFalsifiable,
        primaryMetric,
        sampleSizeSufficient,
      },
      dimensionResult: {
        dimensionName: 'Falsifiability & Measurement Rigor',
        passed,
        score: Number(score.toFixed(2)),
        weight: 20,
        reasoning: `Hypothesis present: ${hypothesisPresent}, Primary Metric: [${primaryMetric}], Falsifiable: ${isFalsifiable}.`,
        flags,
      },
    };
  }
}
