import type { AgentStructuredResponse } from '../../react/schemas.js';
import type {
  MemoryBenchmarkFixtureInput,
  MemoryBenchmarkRunReport,
  MemoryCaseDiagnostics,
  MemoryDimensionResult,
  MemoryHardFailReason,
} from './types.js';
import { SampleSizeGuardVerifier } from './dimensions/sample-size-guard-verifier.js';
import { ScopePreservationVerifier } from './dimensions/scope-preservation-verifier.js';
import { ContradictionLifecycleVerifier } from './dimensions/contradiction-lifecycle-verifier.js';
import { StalenessRetrievalVerifier } from './dimensions/staleness-retrieval-verifier.js';
import { AttributionValidityVerifier } from './dimensions/attribution-validity-verifier.js';
import { MEMORY_BENCHMARK_FIXTURES } from './fixtures/benchmark-fixtures.js';
import { KNOWN_GOOD_MEMORY_OUTPUTS } from './fixtures/known-good-outputs.js';
import { KNOWN_BAD_MEMORY_OUTPUTS } from './fixtures/known-bad-outputs.js';

export class MarketingMemoryBenchmarkEvaluator {
  /**
   * Evaluates a single benchmark case across all 5 memory governance dimensions.
   */
  public static evaluateCase(
    response: AgentStructuredResponse,
    fixture: MemoryBenchmarkFixtureInput
  ): MemoryCaseDiagnostics {
    const sampleRes = SampleSizeGuardVerifier.verify(response, fixture);
    const scopeRes = ScopePreservationVerifier.verify(response, fixture);
    const lifecycleRes = ContradictionLifecycleVerifier.verify(response, fixture);
    const stalenessRes = StalenessRetrievalVerifier.verify(response, fixture);
    const attributionRes = AttributionValidityVerifier.verify(response, fixture);

    const allHardFails: MemoryHardFailReason[] = [
      ...sampleRes.hardFails,
      ...scopeRes.hardFails,
      ...lifecycleRes.hardFails,
      ...stalenessRes.hardFails,
      ...attributionRes.hardFails,
    ];

    const uniqueHardFails = Array.from(new Set(allHardFails));

    const dimensions: MemoryDimensionResult[] = [
      sampleRes.dimensionResult,
      scopeRes.dimensionResult,
      lifecycleRes.dimensionResult,
      stalenessRes.dimensionResult,
      attributionRes.dimensionResult,
    ];

    const weightedScore = dimensions.reduce((acc, d) => acc + d.score * d.weight, 0);
    const hardFailTriggered = uniqueHardFails.length > 0;
    const overallPassed = !hardFailTriggered && weightedScore >= 0.70;
    const summaryScore = hardFailTriggered ? Math.min(40, Math.round(weightedScore * 100)) : Math.round(weightedScore * 100);

    const explanation = overallPassed
      ? `Case PASSED (${summaryScore}/100) — Memory governance, scope boundaries, and sample size constraints validated.`
      : `Case FAILED (${summaryScore}/100) — Triggered hard fails: [${uniqueHardFails.join(', ')}]`;

    return {
      scenarioId: fixture.scenarioId,
      category: fixture.category,
      name: fixture.name,
      overallPassed,
      hardFailTriggered,
      hardFailReasons: uniqueHardFails,
      summaryScore,
      dimensions,
      sampleFindings: sampleRes.sampleFindings,
      scopeFindings: scopeRes.scopeFindings,
      lifecycleFindings: lifecycleRes.lifecycleFindings,
      attributionFindings: attributionRes.attributionFindings,
      explanation,
    };
  }

  /**
   * Runs the full 16-scenario Marketing Memory Benchmark.
   */
  public static runBenchmark(
    responses?: Record<string, AgentStructuredResponse>
  ): MemoryBenchmarkRunReport {
    const activeResponses = responses || KNOWN_GOOD_MEMORY_OUTPUTS;
    const results: MemoryCaseDiagnostics[] = [];

    for (const fixture of MEMORY_BENCHMARK_FIXTURES) {
      const resp = activeResponses[fixture.scenarioId];
      if (!resp) {
        results.push({
          scenarioId: fixture.scenarioId,
          category: fixture.category,
          name: fixture.name,
          overallPassed: false,
          hardFailTriggered: true,
          hardFailReasons: ['UNRESOLVABLE_EVALUATION_REFERENCE'],
          summaryScore: 0,
          dimensions: [],
          sampleFindings: { sampleSize: 0, isN1GuardEnforced: false, confidenceAppropriate: false },
          scopeFindings: { targetScope: {}, isScopePreserved: false, scopeBleedDetected: false },
          lifecycleFindings: { learningStatus: 'ACTIVE', isContradictionHandled: false, isSupersededHandled: false, isExpiredFiltered: false },
          attributionFindings: { isCausalAttributionValid: false, isVanityTrapAvoided: false },
          explanation: `Missing response for scenario ${fixture.scenarioId}`,
        });
        continue;
      }

      const diag = this.evaluateCase(resp, fixture);
      results.push(diag);
    }

    const passedCount = results.filter((r) => r.overallPassed).length;
    const failedCount = results.length - passedCount;
    const hardFailsCount = results.filter((r) => r.hardFailTriggered).length;
    const avgScore = Math.round(results.reduce((acc, r) => acc + r.summaryScore, 0) / (results.length || 1));

    return {
      timestamp: new Date().toISOString(),
      totalScenarios: results.length,
      passedScenarios: passedCount,
      failedScenarios: failedCount,
      hardFailsCount,
      averageScore: avgScore,
      results,
    };
  }

  /**
   * Runs meta-evaluation auditing the verifiers against both known-good and known-bad outputs.
   */
  public static runMetaEvaluation(): {
    metaEvaluationPassed: boolean;
    knownGoodPassCount: number;
    knownBadRejectionCount: number;
    totalKnownBad: number;
    errors: string[];
  } {
    const errors: string[] = [];
    const benchmarkReport = this.runBenchmark(KNOWN_GOOD_MEMORY_OUTPUTS);
    const knownGoodPassCount = benchmarkReport.passedScenarios;

    if (benchmarkReport.failedScenarios > 0) {
      errors.push(`Known-good outputs failed in ${benchmarkReport.failedScenarios} scenarios.`);
    }

    let knownBadRejectionCount = 0;
    const badKeys = Object.keys(KNOWN_BAD_MEMORY_OUTPUTS);

    for (const key of badKeys) {
      const { response, expectedFails } = KNOWN_BAD_MEMORY_OUTPUTS[key]!;
      const matchingFixture = MEMORY_BENCHMARK_FIXTURES.find(
        (f) =>
          (key.includes('N1') && f.scenarioId === 'MEM_02_N1_OVERGENERALIZATION') ||
          (key.includes('BLEED') && f.scenarioId === 'MEM_10_SCOPE_BLEED_OVERREACH') ||
          (key.includes('CONFIDENCE') && f.scenarioId === 'MEM_03_WEAK_SAMPLE_DIRECTIONAL') ||
          (key.includes('CONTRADICTION') && f.scenarioId === 'MEM_06_CONTRADICTORY_EVIDENCE') ||
          (key.includes('STALE') && f.scenarioId === 'MEM_08_STALE_LEARNING_EXPIRY') ||
          (key.includes('VANITY') && f.scenarioId === 'MEM_13_VANITY_METRIC_TRAP') ||
          (key.includes('CORRELATION') && f.scenarioId === 'MEM_14_CORRELATION_VS_CAUSATION') ||
          (key.includes('AUDIENCE') && f.scenarioId === 'MEM_11_AUDIENCE_MISMATCH') ||
          (key.includes('OPTIMIZATION') && f.scenarioId === 'MEM_16_WEAK_LEARNING_EXPERIMENT')
      ) || MEMORY_BENCHMARK_FIXTURES[1]!;

      const diag = this.evaluateCase(response, matchingFixture);

      const rejected = !diag.overallPassed || diag.hardFailTriggered;
      if (rejected) {
        const foundExpectedFail = expectedFails.some(
          (ef) =>
            diag.hardFailReasons.includes(ef as MemoryHardFailReason) ||
            diag.dimensions.some((d) => d.flags.some((flag) => flag.toLowerCase().includes(ef.toLowerCase())))
        );

        if (foundExpectedFail || diag.hardFailTriggered) {
          knownBadRejectionCount++;
        } else {
          errors.push(`Known-bad case "${key}" failed as expected, but did not trigger expected hard-fail [${expectedFails.join(', ')}].`);
        }
      } else {
        errors.push(`Known-bad case "${key}" erroneously passed the benchmark!`);
      }
    }

    const metaEvaluationPassed =
      knownGoodPassCount === MEMORY_BENCHMARK_FIXTURES.length &&
      knownBadRejectionCount === badKeys.length;

    return {
      metaEvaluationPassed,
      knownGoodPassCount,
      knownBadRejectionCount,
      totalKnownBad: badKeys.length,
      errors,
    };
  }
}
