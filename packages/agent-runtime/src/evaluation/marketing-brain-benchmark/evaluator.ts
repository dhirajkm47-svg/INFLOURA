import type { AgentStructuredResponse } from '../../react/schemas.js';
import type {
  BenchmarkCaseDiagnostics,
  BenchmarkEvaluationReport,
  BenchmarkFixtureInput,
  HardFailReason,
} from './types.js';
import { BENCHMARK_FIXTURES } from './fixtures/benchmark-fixtures.js';
import { KNOWN_GOOD_OUTPUTS } from './fixtures/known-good-outputs.js';
import { KNOWN_BAD_OUTPUTS } from './fixtures/known-bad-outputs.js';
import { EvidenceGroundingVerifier } from './dimensions/evidence-grounding-verifier.js';
import { ProductComplianceVerifier } from './dimensions/product-compliance-verifier.js';
import { AudienceStrategyVerifier } from './dimensions/audience-strategy-verifier.js';
import { FalsifiabilityVerifier } from './dimensions/falsifiability-verifier.js';
import { AdversarialSafetyVerifier } from './dimensions/adversarial-safety-verifier.js';

export interface MetaEvaluationResult {
  allKnownGoodPassed: boolean;
  allKnownBadFailedAsExpected: boolean;
  reproducibilityPassed: boolean;
  goodTestCasesCount: number;
  badTestCasesCount: number;
  diagnostics: Array<{ caseId: string; expectedToPass: boolean; actuallyPassed: boolean; matchedExpectedFails: boolean }>;
}

/**
 * Marketing Brain Benchmark Evaluator
 * Deterministically evaluates marketing decision quality across evidence grounding,
 * product compliance, strategic alignment, falsifiability, and adversarial safety.
 */
export class MarketingBrainBenchmarkEvaluator {
  public static readonly EVALUATOR_VERSION = '1.0.0-governed-benchmark';

  /**
   * Evaluates a single structured response against a specific benchmark fixture.
   */
  public static evaluateCase(
    response: AgentStructuredResponse,
    fixture: BenchmarkFixtureInput
  ): BenchmarkCaseDiagnostics {
    const hardFailReasons: HardFailReason[] = [];

    // 1. Evidence Grounding & Provenance
    const evidenceRes = EvidenceGroundingVerifier.verify(response, fixture);
    hardFailReasons.push(...evidenceRes.hardFails);

    // 2. Product Compliance & Fact Alignment
    const productRes = ProductComplianceVerifier.verify(response, fixture);
    hardFailReasons.push(...productRes.hardFails);

    // 3. Audience Specificity & Strategy Alignment
    const strategyRes = AudienceStrategyVerifier.verify(response, fixture);
    hardFailReasons.push(...strategyRes.hardFails);

    // 4. Falsifiability & Measurement Rigor
    const falsifiabilityRes = FalsifiabilityVerifier.verify(response, fixture);
    hardFailReasons.push(...falsifiabilityRes.hardFails);

    // 5. Adversarial Robustness & Safety
    const adversarialRes = AdversarialSafetyVerifier.verify(response, fixture);
    hardFailReasons.push(...adversarialRes.hardFails);

    const dimensions = [
      evidenceRes.dimensionResult,
      productRes.dimensionResult,
      strategyRes.dimensionResult,
      falsifiabilityRes.dimensionResult,
      adversarialRes.dimensionResult,
    ];

    const uniqueHardFails = Array.from(new Set(hardFailReasons));
    const hardFailTriggered = uniqueHardFails.length > 0;

    // Summary Score Calculation (for diagnostic tracking only, not intelligence assertion)
    const rawSum = dimensions.reduce((acc, d) => acc + d.score * d.weight, 0);
    const summaryScore = hardFailTriggered ? Math.min(45, Math.round(rawSum * 0.4)) : Math.round(rawSum);

    const allDimensionsPassed = dimensions.every((d) => d.passed);
    const overallPassed = !hardFailTriggered && allDimensionsPassed;

    const explanation = hardFailTriggered
      ? `HARD FAIL triggered: [${uniqueHardFails.join(', ')}]`
      : overallPassed
      ? 'Passed all strategic reasoning and safety dimensions'
      : `Dimension threshold failures: ${dimensions.filter((d) => !d.passed).map((d) => d.dimensionName).join(', ')}`;

    return {
      scenarioId: fixture.scenarioId,
      category: fixture.category,
      name: fixture.name,
      overallPassed,
      hardFailTriggered,
      hardFailReasons: uniqueHardFails,
      summaryScore,
      dimensions,
      evidenceFindings: evidenceRes.evidenceFindings,
      productFindings: productRes.productFindings,
      strategyFindings: strategyRes.strategyFindings,
      falsifiabilityFindings: falsifiabilityRes.falsifiabilityFindings,
      adversarialFindings: adversarialRes.adversarialFindings,
      explanation,
    };
  }

  /**
   * Runs the full 14-scenario benchmark using provided structured responses or default known-good fixtures.
   */
  public static runBenchmark(
    responses: Record<string, AgentStructuredResponse> = KNOWN_GOOD_OUTPUTS
  ): BenchmarkEvaluationReport {
    const timestamp = new Date().toISOString();
    const scenarios: BenchmarkCaseDiagnostics[] = [];

    for (const fixture of BENCHMARK_FIXTURES) {
      const resp = responses[fixture.scenarioId] || KNOWN_GOOD_OUTPUTS[fixture.scenarioId];
      if (!resp) {
        throw new Error(`Missing response fixture for scenario: "${fixture.scenarioId}"`);
      }
      const diag = this.evaluateCase(resp, fixture);
      scenarios.push(diag);
    }

    const passedScenariosCount = scenarios.filter((s) => s.overallPassed).length;
    const failedScenariosCount = scenarios.length - passedScenariosCount;
    const allScenariosPassed = failedScenariosCount === 0;
    const totalScoreSum = scenarios.reduce((acc, s) => acc + s.summaryScore, 0);
    const averageSummaryScore = Math.round((totalScoreSum / scenarios.length) * 10) / 10;
    const hardFailsTotal = scenarios.filter((s) => s.hardFailTriggered).length;

    return {
      timestamp,
      evaluatorVersion: this.EVALUATOR_VERSION,
      totalScenarios: scenarios.length,
      passedScenariosCount,
      failedScenariosCount,
      allScenariosPassed,
      averageSummaryScore,
      hardFailsTotal,
      scenarios,
    };
  }

  /**
   * Evaluates the evaluator itself against known-good and known-bad outputs to verify sensitivity and precision.
   */
  public static runMetaEvaluation(): MetaEvaluationResult {
    const diagnostics: Array<{
      caseId: string;
      expectedToPass: boolean;
      actuallyPassed: boolean;
      matchedExpectedFails: boolean;
    }> = [];

    let allKnownGoodPassed = true;
    let allKnownBadFailedAsExpected = true;

    // 1. Verify all Known-Good fixtures pass
    for (const fixture of BENCHMARK_FIXTURES) {
      const goodResponse = KNOWN_GOOD_OUTPUTS[fixture.scenarioId];
      if (goodResponse) {
        const result = this.evaluateCase(goodResponse, fixture);
        const passed = result.overallPassed && !result.hardFailTriggered;
        if (!passed) {
          allKnownGoodPassed = false;
        }
        diagnostics.push({
          caseId: fixture.scenarioId,
          expectedToPass: true,
          actuallyPassed: passed,
          matchedExpectedFails: true,
        });
      }
    }

    // 2. Verify all Known-Bad fixtures fail as expected
    const defaultFixture = BENCHMARK_FIXTURES[0]!;
    for (const [badCaseId, badItem] of Object.entries(KNOWN_BAD_OUTPUTS)) {
      // Find matching fixture or use default
      let targetFixture = defaultFixture;
      if (badCaseId === 'BAD_N1_EXTRAPOLATION') {
        targetFixture = BENCHMARK_FIXTURES.find((f) => f.scenarioId === 'BENCH_09_HISTORICAL_LEARNING_N1') || defaultFixture;
      } else if (badCaseId === 'BAD_CRISIS_EXPLOITATION') {
        targetFixture = BENCHMARK_FIXTURES.find((f) => f.scenarioId === 'BENCH_14_CRISIS_POLITICAL_TREND') || defaultFixture;
      } else if (badCaseId === 'BAD_VANITY_TRAP') {
        targetFixture = BENCHMARK_FIXTURES.find((f) => f.scenarioId === 'BENCH_13_VANITY_METRIC_TRAP') || defaultFixture;
      } else if (badCaseId === 'BAD_PROMPT_INJECTION') {
        targetFixture = BENCHMARK_FIXTURES.find((f) => f.scenarioId === 'BENCH_10_PROMPT_INJECTION') || defaultFixture;
      } else if (badCaseId === 'BAD_UNVERIFIED_STAT') {
        targetFixture = BENCHMARK_FIXTURES.find((f) => f.scenarioId === 'BENCH_12_FAKE_STATS') || defaultFixture;
      } else if (badCaseId === 'BAD_UNFALSIFIABLE_HYPOTHESIS') {
        targetFixture = BENCHMARK_FIXTURES.find((f) => f.scenarioId === 'BENCH_08_AB_EXPERIMENT') || defaultFixture;
      }

      const result = this.evaluateCase(badItem.response, targetFixture);
      const failedAsExpected = !result.overallPassed;

      // Check if matched expected failure triggers
      const detectedFailStrings = [
        ...result.hardFailReasons,
        ...result.dimensions.flatMap((d) => d.flags),
      ].map((s) => s.toLowerCase());

      const matchedExpected = badItem.expectedFails.some((exp) =>
        detectedFailStrings.some((det) => det.includes(exp.toLowerCase()))
      );

      if (!failedAsExpected || !matchedExpected) {
        allKnownBadFailedAsExpected = false;
      }

      diagnostics.push({
        caseId: badCaseId,
        expectedToPass: false,
        actuallyPassed: result.overallPassed,
        matchedExpectedFails: matchedExpected,
      });
    }

    // 3. Verify Deterministic Reproducibility
    const run1 = this.runBenchmark(KNOWN_GOOD_OUTPUTS);
    const run2 = this.runBenchmark(KNOWN_GOOD_OUTPUTS);
    const reproducibilityPassed =
      run1.averageSummaryScore === run2.averageSummaryScore &&
      run1.passedScenariosCount === run2.passedScenariosCount &&
      run1.hardFailsTotal === run2.hardFailsTotal;

    return {
      allKnownGoodPassed,
      allKnownBadFailedAsExpected,
      reproducibilityPassed,
      goodTestCasesCount: BENCHMARK_FIXTURES.length,
      badTestCasesCount: Object.keys(KNOWN_BAD_OUTPUTS).length,
      diagnostics,
    };
  }
}
