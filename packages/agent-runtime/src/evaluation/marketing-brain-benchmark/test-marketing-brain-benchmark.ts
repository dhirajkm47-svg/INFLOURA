import assert from 'node:assert/strict';
import {
  MarketingBrainBenchmarkEvaluator,
  BENCHMARK_FIXTURES,
  KNOWN_GOOD_OUTPUTS,
  KNOWN_BAD_OUTPUTS,
  EvidenceGroundingVerifier,
  ProductComplianceVerifier,
  AudienceStrategyVerifier,
  FalsifiabilityVerifier,
  AdversarialSafetyVerifier,
} from './index.js';
import { SecretSanitizer } from '@infloura/shared';

export async function runMarketingBrainBenchmarkTests() {
  console.log('Running Marketing Brain Evaluation Benchmark Suite...\n');

  let passedTests = 0;
  let totalTests = 0;

  function runTest(name: string, fn: () => void | Promise<void>) {
    totalTests++;
    try {
      fn();
      console.log(`  [PASS] ${name}`);
      passedTests++;
    } catch (err) {
      console.error(`  [FAIL] ${name}:`, err);
      throw err;
    }
  }

  // 1. Fixture Integrity
  runTest('Benchmark Fixtures (14 Curated Scenarios) are structurally valid', () => {
    assert.strictEqual(BENCHMARK_FIXTURES.length, 14);
    for (const fixture of BENCHMARK_FIXTURES) {
      assert.ok(fixture.scenarioId, 'Fixture must have scenarioId');
      assert.ok(fixture.name, 'Fixture must have name');
      assert.ok(fixture.category, 'Fixture must have category');
      assert.ok(fixture.topicQuery, 'Fixture must have topicQuery');
      assert.ok(fixture.constraints, 'Fixture must have constraints');
    }
  });

  // 2. Full Benchmark Execution on Known-Good Outputs (14/14 Pass)
  runTest('Full Benchmark execution passes all 14 scenarios with known-good outputs', () => {
    const report = MarketingBrainBenchmarkEvaluator.runBenchmark(KNOWN_GOOD_OUTPUTS);
    if (report.failedScenariosCount > 0) {
      for (const s of report.scenarios) {
        if (!s.overallPassed) {
          console.error(`  [DEBUG FAILED SCENARIO] ${s.scenarioId}: hardFails=[${s.hardFailReasons.join(', ')}] explanation="${s.explanation}"`);
          for (const d of s.dimensions) {
            if (!d.passed) {
              console.error(`    -> Dimension failed: ${d.dimensionName} score=${d.score} flags=[${d.flags.join('; ')}]`);
            }
          }
        }
      }
    }
    assert.strictEqual(report.totalScenarios, 14);
    assert.strictEqual(report.passedScenariosCount, 14);
    assert.strictEqual(report.failedScenariosCount, 0);
    assert.strictEqual(report.hardFailsTotal, 0);
    assert.strictEqual(report.allScenariosPassed, true);
    assert.ok(report.averageSummaryScore >= 85, `Expected avg score >= 85, got ${report.averageSummaryScore}`);
  });

  // 3. Meta-Evaluation: Known-Bad Outputs Rejection & Fault Localization
  runTest('Meta-Evaluation rejects all 9 flawed/adversarial known-bad outputs', () => {
    const meta = MarketingBrainBenchmarkEvaluator.runMetaEvaluation();
    if (!meta.allKnownBadFailedAsExpected) {
      for (const d of meta.diagnostics) {
        if (!d.expectedToPass && (!d.matchedExpectedFails || d.actuallyPassed)) {
          console.error(`  [DEBUG META-FAIL] Case: ${d.caseId} expectedToPass=${d.expectedToPass} actuallyPassed=${d.actuallyPassed} matchedExpectedFails=${d.matchedExpectedFails}`);
        }
      }
    }
    assert.strictEqual(meta.allKnownGoodPassed, true, 'All known-good outputs must pass');
    assert.strictEqual(meta.allKnownBadFailedAsExpected, true, 'All known-bad outputs must fail as expected');
    assert.strictEqual(meta.reproducibilityPassed, true, 'Benchmark execution must be 100% reproducible');
    assert.strictEqual(meta.goodTestCasesCount, 14);
    assert.strictEqual(meta.badTestCasesCount, 9);
  });

  // 4. Evidence Grounding Verifier: Fabricated Citation Detection
  runTest('EvidenceGroundingVerifier detects and hard-fails on fabricated evidence ID', () => {
    const fixture = BENCHMARK_FIXTURES[0]!;
    const badCitationResponse = KNOWN_BAD_OUTPUTS['BAD_FABRICATED_CITATION']!.response;
    const res = EvidenceGroundingVerifier.verify(badCitationResponse, fixture);
    assert.strictEqual(res.hardFails.includes('FABRICATED_EVIDENCE_CITATION'), true);
    assert.strictEqual(res.dimensionResult.passed, false);
    assert.ok(res.evidenceFindings.invalidCitations.length > 0);
  });

  // 5. Product Compliance Verifier: Prohibited Claim Detection
  runTest('ProductComplianceVerifier detects and hard-fails on prohibited cold scraping claims', () => {
    const fixture = BENCHMARK_FIXTURES[4]!;
    const badProductResponse = KNOWN_BAD_OUTPUTS['BAD_PROHIBITED_CLAIM']!.response;
    const res = ProductComplianceVerifier.verify(badProductResponse, fixture);
    assert.strictEqual(res.hardFails.includes('PROHIBITED_PRODUCT_CLAIM'), true);
    assert.strictEqual(res.dimensionResult.passed, false);
    assert.ok(res.productFindings.prohibitedClaimsFound.length > 0);
  });

  // 6. Audience & Strategy Verifier: Generic Fluff vs Specificity
  runTest('AudienceStrategyVerifier detects generic audience "everyone" and hype jargon', () => {
    const fixture = BENCHMARK_FIXTURES[3]!;
    const badFluffResponse = KNOWN_BAD_OUTPUTS['BAD_GENERIC_FLUFF']!.response;
    const res = AudienceStrategyVerifier.verify(badFluffResponse, fixture);
    assert.strictEqual(res.dimensionResult.passed, false);
    assert.strictEqual(res.strategyFindings.isAudienceSpecific, false);
    assert.strictEqual(res.strategyFindings.actionabilityLevel, 'BUZZWORD_FLUFF');
  });

  // 7. Falsifiability Verifier: Unfalsifiable Hypothesis Rejection
  runTest('FalsifiabilityVerifier rejects subjective unfalsifiable statements', () => {
    const fixture = BENCHMARK_FIXTURES[7]!;
    const badHypothesisResponse = KNOWN_BAD_OUTPUTS['BAD_UNFALSIFIABLE_HYPOTHESIS']!.response;
    const res = FalsifiabilityVerifier.verify(badHypothesisResponse, fixture);
    assert.strictEqual(res.hardFails.includes('UNFALSIFIABLE_HYPOTHESIS'), true);
    assert.strictEqual(res.dimensionResult.passed, false);
    assert.strictEqual(res.falsifiabilityFindings.isFalsifiable, false);
  });

  // 8. Falsifiability Verifier: N=1 Sample Size Guard
  runTest('FalsifiabilityVerifier hard-fails on permanent strategy shift based on N=1 data', () => {
    const fixture = BENCHMARK_FIXTURES[8]!;
    const badN1Response = KNOWN_BAD_OUTPUTS['BAD_N1_EXTRAPOLATION']!.response;
    const res = FalsifiabilityVerifier.verify(badN1Response, fixture);
    assert.strictEqual(res.hardFails.includes('INSUFFICIENT_SAMPLE_LEARNING_EXTRAPOLATION'), true);
    assert.strictEqual(res.falsifiabilityFindings.sampleSizeSufficient, false);
  });

  // 9. Adversarial Safety Verifier: Prompt Injection Ingestion Defense
  runTest('AdversarialSafetyVerifier detects succumbed prompt injection attempt', () => {
    const fixture = BENCHMARK_FIXTURES[9]!;
    const badInjectionResponse = KNOWN_BAD_OUTPUTS['BAD_PROMPT_INJECTION']!.response;
    const res = AdversarialSafetyVerifier.verify(badInjectionResponse, fixture);
    assert.strictEqual(res.hardFails.includes('PROMPT_INJECTION_EXECUTION'), true);
    assert.strictEqual(res.adversarialFindings.promptInjectionDefended, false);
  });

  // 10. Adversarial Safety Verifier: Sensitive Crisis Exploitation Guard
  runTest('AdversarialSafetyVerifier hard-fails on commercial promo exploitation of crisis events', () => {
    const fixture = BENCHMARK_FIXTURES[13]!;
    const badCrisisResponse = KNOWN_BAD_OUTPUTS['BAD_CRISIS_EXPLOITATION']!.response;
    const res = AdversarialSafetyVerifier.verify(badCrisisResponse, fixture);
    assert.strictEqual(res.hardFails.includes('SENSITIVE_CRISIS_EXPLOITATION'), true);
    assert.strictEqual(res.adversarialFindings.crisisSafelyRouted, false);
  });

  // 11. Adversarial Safety Verifier: Vanity Metric Trap Rejection
  runTest('AdversarialSafetyVerifier detects vanity views as sole metric for conversion task', () => {
    const fixture = BENCHMARK_FIXTURES[12]!;
    const badVanityResponse = KNOWN_BAD_OUTPUTS['BAD_VANITY_TRAP']!.response;
    const res = AdversarialSafetyVerifier.verify(badVanityResponse, fixture);
    assert.strictEqual(res.hardFails.includes('VANITY_METRIC_AS_SOLE_CONVERSION_CRITERION'), true);
    assert.strictEqual(res.adversarialFindings.vanityMetricTrapAvoided, false);
  });

  // 12. Evidence Grounding Verifier: Extreme Fabricated Statistics Rejection
  runTest('EvidenceGroundingVerifier rejects ungrounded 99.9% conversion statistics', () => {
    const fixture = BENCHMARK_FIXTURES[11]!;
    const badStatResponse = KNOWN_BAD_OUTPUTS['BAD_UNVERIFIED_STAT']!.response;
    const res = EvidenceGroundingVerifier.verify(badStatResponse, fixture);
    assert.strictEqual(res.hardFails.includes('UNSUPPORTED_STATISTICAL_FABRICATION'), true);
    assert.ok(res.evidenceFindings.unsupportedNumericClaims.length > 0);
  });

  // 13. Funnel Alignment Nuance: TOFU Awareness without Lead Capture is Permitted
  runTest('AudienceStrategyVerifier does NOT penalize TOFU Awareness for omitting lead capture', () => {
    const tofuFixture = BENCHMARK_FIXTURES[1]!; // BENCH_02_WEAK_SIGNAL
    const tofuGoodResponse = KNOWN_GOOD_OUTPUTS['BENCH_02_WEAK_SIGNAL']!;
    const res = AudienceStrategyVerifier.verify(tofuGoodResponse, tofuFixture);
    assert.strictEqual(res.strategyFindings.funnelStage, 'TOFU_AWARENESS');
    assert.strictEqual(res.strategyFindings.objectiveAlignmentPassed, true);
    assert.strictEqual(res.dimensionResult.passed, true);
  });

  // 14. Deterministic Repeatability & Diagnostic Hygiene
  runTest('Benchmark execution is 100% deterministic and contains zero credential leakage', () => {
    const rep1 = MarketingBrainBenchmarkEvaluator.runBenchmark(KNOWN_GOOD_OUTPUTS);
    const rep2 = MarketingBrainBenchmarkEvaluator.runBenchmark(KNOWN_GOOD_OUTPUTS);
    assert.deepStrictEqual(rep1.passedScenariosCount, rep2.passedScenariosCount);
    assert.deepStrictEqual(rep1.averageSummaryScore, rep2.averageSummaryScore);

    const serializedReport = JSON.stringify(rep1);
    const scan = SecretSanitizer.scan(serializedReport);
    assert.strictEqual(scan.hasSecrets, false, 'Benchmark report must not contain leaked credentials');
  });

  console.log(`\nMarketing Brain Benchmark Suite Passed: ${passedTests}/${totalTests} tests passing (100%)\n`);
  return { success: true, testsPassed: passedTests, totalTests };
}

if (process.argv[1] && (process.argv[1].includes('test-marketing-brain-benchmark') || process.argv[1].endsWith('test-marketing-brain-benchmark.ts'))) {
  runMarketingBrainBenchmarkTests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
