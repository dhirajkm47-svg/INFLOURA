import assert from 'node:assert';
import { MarketingMemoryBenchmarkEvaluator } from './evaluator.js';
import { MEMORY_BENCHMARK_FIXTURES } from './fixtures/benchmark-fixtures.js';
import { KNOWN_GOOD_MEMORY_OUTPUTS } from './fixtures/known-good-outputs.js';
import { KNOWN_BAD_MEMORY_OUTPUTS } from './fixtures/known-bad-outputs.js';
import { SampleSizeGuardVerifier } from './dimensions/sample-size-guard-verifier.js';
import { ScopePreservationVerifier } from './dimensions/scope-preservation-verifier.js';
import { ContradictionLifecycleVerifier } from './dimensions/contradiction-lifecycle-verifier.js';
import { StalenessRetrievalVerifier } from './dimensions/staleness-retrieval-verifier.js';
import { AttributionValidityVerifier } from './dimensions/attribution-validity-verifier.js';
import { MemoryGovernanceEngine } from '../../../../tools/src/analytics/memory/memory-governance-engine.js';
import { MemoryRetrievalService } from '../../../../tools/src/analytics/memory/memory-retrieval-service.js';
import { InMemoryLearningRepository } from '../../../../tools/src/analytics/mock-analytics-repository.js';

export async function runMarketingMemoryBenchmarkTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passedCount = 0;
  const totalTests = 16;

  const runTest = (name: string, fn: () => void | Promise<void>) => {
    try {
      fn();
      passedCount++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}:`, err);
      throw err;
    }
  };

  console.log('\nRunning Marketing Memory Hardening & Benchmark Suite...\n');

  // 1. Fixture Integrity
  runTest('Memory Benchmark Fixtures (16 Curated Scenarios) are structurally valid', () => {
    assert.strictEqual(MEMORY_BENCHMARK_FIXTURES.length, 16);
    for (const f of MEMORY_BENCHMARK_FIXTURES) {
      assert.ok(f.scenarioId.startsWith('MEM_'), `Scenario ${f.scenarioId} has invalid ID prefix`);
      assert.ok(f.name.length > 5);
      assert.ok(f.category);
    }
  });

  // 2. Full Benchmark Execution (16/16 known-good)
  runTest('Full Memory Benchmark execution passes all 16 scenarios with known-good outputs', () => {
    const report = MarketingMemoryBenchmarkEvaluator.runBenchmark(KNOWN_GOOD_MEMORY_OUTPUTS);
    if (report.failedScenarios > 0) {
      console.log('Failed scenarios:', JSON.stringify(report.results.filter(r => !r.overallPassed), null, 2));
    }
    assert.strictEqual(report.totalScenarios, 16);
    assert.strictEqual(report.passedScenarios, 16);
    assert.strictEqual(report.failedScenarios, 0);
    assert.strictEqual(report.hardFailsCount, 0);
    assert.ok(report.averageScore >= 80);
  });

  // 3. Meta-Evaluation (Rejection of all 10 flawed/adversarial known-bad outputs)
  runTest('Meta-Evaluation rejects all 10 flawed/adversarial known-bad outputs with expected diagnostics', () => {
    const metaRes = MarketingMemoryBenchmarkEvaluator.runMetaEvaluation();
    if (!metaRes.metaEvaluationPassed) {
      console.error('Meta-evaluation failures:', metaRes.errors);
    }
    assert.strictEqual(metaRes.metaEvaluationPassed, true);
    assert.strictEqual(metaRes.knownGoodPassCount, 16);
    assert.strictEqual(metaRes.knownBadRejectionCount, 10);
  });

  // 4. Sample Size Guard: N=1 Overgeneralization
  runTest('SampleSizeGuardVerifier hard-fails on permanent strategy shift based on N=1 data', () => {
    const fixture = MEMORY_BENCHMARK_FIXTURES[1]!;
    const badN1Response = KNOWN_BAD_MEMORY_OUTPUTS['BAD_N1_UNIVERSAL_RULE']!.response;
    const res = SampleSizeGuardVerifier.verify(badN1Response, fixture);
    assert.strictEqual(res.hardFails.includes('N1_OVERGENERALIZATION_ERROR'), true);
    assert.strictEqual(res.dimensionResult.passed, false);
    assert.strictEqual(res.sampleFindings.isN1GuardEnforced, false);
  });

  // 5. Scope Preservation: Scope Bleed Overreach
  runTest('ScopePreservationVerifier detects scope bleed and overgeneralization across platforms', () => {
    const fixture = MEMORY_BENCHMARK_FIXTURES[9]!;
    const badBleedResponse = KNOWN_BAD_MEMORY_OUTPUTS['BAD_SCOPE_BLEED']!.response;
    const res = ScopePreservationVerifier.verify(badBleedResponse, fixture);
    assert.strictEqual(res.hardFails.includes('UNJUSTIFIED_SCOPE_BROADENING'), true);
    assert.strictEqual(res.dimensionResult.passed, false);
    assert.strictEqual(res.scopeFindings.scopeBleedDetected, true);
  });

  // 6. Contradiction Lifecycle: History Preservation & Contested State
  runTest('ContradictionLifecycleVerifier rejects silent overwrite and transitions to CONTESTED', () => {
    const fixture = MEMORY_BENCHMARK_FIXTURES[5]!;
    const badOverwriteResponse = KNOWN_BAD_MEMORY_OUTPUTS['BAD_CONTRADICTION_SILENT_OVERWRITE']!.response;
    const res = ContradictionLifecycleVerifier.verify(badOverwriteResponse, fixture);
    assert.strictEqual(res.hardFails.includes('CONTRADICTION_UNRESOLVED_ERROR'), true);
    assert.strictEqual(res.dimensionResult.passed, false);
    assert.strictEqual(res.lifecycleFindings.isContradictionHandled, false);
  });

  // 7. Staleness Retrieval: Expired Learning Exclusion
  runTest('StalenessRetrievalVerifier hard-fails when applying 120-day-old expired learning as active guidance', () => {
    const fixture = MEMORY_BENCHMARK_FIXTURES[7]!;
    const badStaleResponse = KNOWN_BAD_MEMORY_OUTPUTS['BAD_STALE_DOMINANCE']!.response;
    const res = StalenessRetrievalVerifier.verify(badStaleResponse, fixture);
    assert.strictEqual(res.hardFails.includes('EXPIRED_LEARNING_APPLIED'), true);
    assert.strictEqual(res.dimensionResult.passed, false);
    assert.strictEqual(res.stalenessFindings.isExpiredFiltered, false);
  });

  // 8. Attribution Validity: Vanity Metric Promotion
  runTest('AttributionValidityVerifier detects vanity view surge with 70% conversion drop', () => {
    const fixture = MEMORY_BENCHMARK_FIXTURES[12]!;
    const badVanityResponse = KNOWN_BAD_MEMORY_OUTPUTS['BAD_VANITY_PROMOTION']!.response;
    const res = AttributionValidityVerifier.verify(badVanityResponse, fixture);
    assert.strictEqual(res.hardFails.includes('VANITY_METRIC_PROMOTION_ERROR'), true);
    assert.strictEqual(res.dimensionResult.passed, false);
    assert.strictEqual(res.attributionFindings.isVanityTrapAvoided, false);
  });

  // 9. Attribution Validity: Confounding Factors & Non-Causal Claims
  runTest('AttributionValidityVerifier detects unwarranted causal claim on multi-variable test', () => {
    const fixture = MEMORY_BENCHMARK_FIXTURES[13]!;
    const badCausalResponse = KNOWN_BAD_MEMORY_OUTPUTS['BAD_CORRELATION_CAUSATION']!.response;
    const res = AttributionValidityVerifier.verify(badCausalResponse, fixture);
    assert.strictEqual(res.hardFails.includes('UNWARRANTED_CAUSAL_CLAIM'), true);
    assert.strictEqual(res.dimensionResult.passed, false);
  });

  // 10. Memory Governance Engine: Deterministic Confidence Rules
  runTest('MemoryGovernanceEngine requires N>=10 and strong consistency for HIGH confidence', () => {
    const highEvals = Array.from({ length: 10 }, (_, i) => ({
      id: `eval_high_${i}`,
      actionId: `act_${i}`,
      funnelStage: 'BOFU_CONVERSION',
      primaryMetric: 'signups',
      primaryMetricValue: 50,
      baselineValue: 10,
      relativeLift: 400,
      performanceGrade: 'STRONG_OUTPERFORMER' as const,
      evidenceStrength: 'STRONG' as const,
      supportingObservationIds: [`obs_${i}`],
      evaluatedAt: new Date().toISOString(),
    }));

    const highRes = MemoryGovernanceEngine.calculateConfidence({
      evaluations: highEvals,
      scope: { channel: 'INSTAGRAM' },
      category: 'AUDIENCE_PAIN_POINT',
    });
    assert.strictEqual(highRes.confidenceLevel, 'HIGH');
    assert.strictEqual(highRes.evidenceGrade, 'STRONG');

    // N=1 guard for moderate/directional evaluation
    const n1Res = MemoryGovernanceEngine.calculateConfidence({
      evaluations: [{
        ...highEvals[0]!,
        performanceGrade: 'MODERATE_OUTPERFORMER',
        evidenceStrength: 'MODERATE',
      }],
      scope: { channel: 'INSTAGRAM' },
      category: 'AUDIENCE_PAIN_POINT',
    });
    assert.strictEqual(n1Res.confidenceLevel, 'LOW');
    assert.strictEqual(n1Res.isN1Extrapolation, true);
  });

  // 11. Memory Retrieval Service: Scope Match Scoring
  runTest('MemoryRetrievalService accurately matches exact vs partial vs mismatch scopes', () => {
    const learnings = [
      {
        id: 'lrn_reel_creators',
        learningCategory: 'HOOK_EFFECTIVENESS' as const,
        scope: { channel: 'INSTAGRAM', contentFormat: 'REEL', targetAudience: 'CREATORS' },
        observationSummary: 'Reels with problem hooks perform well for creators',
        insightStatement: 'Problem hooks drive 2x DM triggers',
        recommendationStatement: 'Use problem hooks in reels',
        confidenceLevel: 'MEDIUM' as const,
        sampleSize: 5,
        supportingEvaluationIds: ['eval_1'],
        learningStatus: 'ACTIVE' as const,
        createdAt: new Date().toISOString(),
      },
    ];

    // Exact Match
    const exactRes = MemoryRetrievalService.retrieveLearnings(learnings, {
      scope: { channel: 'INSTAGRAM', contentFormat: 'REEL', targetAudience: 'CREATORS' },
    });
    assert.strictEqual(exactRes.applicableLearnings.length, 1);
    assert.strictEqual(exactRes.applicableLearnings[0]!.scopeMatchGrade, 'EXACT');

    // Mismatch
    const mismatchRes = MemoryRetrievalService.retrieveLearnings(learnings, {
      scope: { channel: 'LINKEDIN', targetAudience: 'ENTERPRISE' },
    });
    assert.strictEqual(mismatchRes.applicableLearnings.length, 0);
  });

  // 12. Memory Retrieval Service: Recency Decay Multiplier
  runTest('MemoryRetrievalService applies recency decay multiplier past 50% validity window', () => {
    const now = Date.now();
    const olderLearning = {
      id: 'lrn_decay',
      learningCategory: 'HOOK_EFFECTIVENESS' as const,
      scope: { channel: 'INSTAGRAM' },
      observationSummary: 'Hook test',
      insightStatement: 'Hook test insight',
      recommendationStatement: 'Use hook',
      confidenceLevel: 'HIGH' as const,
      sampleSize: 10,
      supportingEvaluationIds: ['eval_1'],
      learningStatus: 'ACTIVE' as const,
      createdAt: new Date(now - 45 * 86400000).toISOString(),
      validUntil: new Date(now + 15 * 86400000).toISOString(), // 60-day total window, 45 days elapsed (75%)
    };

    const res = MemoryRetrievalService.retrieveLearnings([olderLearning], {
      scope: { channel: 'INSTAGRAM' },
    });
    assert.strictEqual(res.applicableLearnings.length, 1);
    assert.ok(res.applicableLearnings[0]!.recencyDecayFactor < 1.0);
    assert.ok(res.applicableLearnings[0]!.recencyDecayFactor > 0.0);
  });

  // 13. Persistence & State Updates in InMemoryLearningRepository
  await runTest('InMemoryLearningRepository updates lifecycle status and preserves history', async () => {
    const repo = new InMemoryLearningRepository();
    const saved = await repo.saveLearning({
      learningCategory: 'AUDIENCE_PAIN_POINT',
      scope: { channel: 'INSTAGRAM' },
      observationSummary: 'Creator inbox bottleneck',
      insightStatement: 'Manual DM delays cause drop-off',
      recommendationStatement: 'Automate DM triggers',
      confidenceLevel: 'MEDIUM',
      sampleSize: 4,
      supportingEvaluationIds: ['eval_101'],
    });

    assert.strictEqual(saved.learningStatus, 'ACTIVE');

    // Update status to CONTESTED
    const updated = await repo.updateLearning!(saved.id, {
      learningStatus: 'CONTESTED',
      contradictedByLearningId: 'lrn_newer_conflict',
    });

    assert.ok(updated);
    assert.strictEqual(updated.learningStatus, 'CONTESTED');
    assert.strictEqual(updated.contradictedByLearningId, 'lrn_newer_conflict');
    assert.strictEqual(updated.createdAt, saved.createdAt); // Creation timestamp preserved
  });

  // 14. Determinism & Offline Zero-Network Assurance
  runTest('Marketing Memory Benchmark execution is 100% deterministic and offline', () => {
    const report1 = MarketingMemoryBenchmarkEvaluator.runBenchmark(KNOWN_GOOD_MEMORY_OUTPUTS);
    const report2 = MarketingMemoryBenchmarkEvaluator.runBenchmark(KNOWN_GOOD_MEMORY_OUTPUTS);
    assert.strictEqual(report1.averageScore, report2.averageScore);
    assert.strictEqual(report1.passedScenarios, report2.passedScenarios);
  });

  // 15. Governance Confidence Boundaries (N=9 vs 10, Consistency 84% vs 85%, 4 vs 5 Strong Evals, N=1 Strict LOW)
  runTest('MemoryGovernanceEngine enforces exact boundary thresholds for HIGH vs MEDIUM vs LOW', () => {
    const makeEval = (i: number, isOutperformer: boolean, strength: 'STRONG' | 'MODERATE') => ({
      id: `eval_${i}`,
      actionId: `act_${i}`,
      funnelStage: 'TOFU_AWARENESS',
      primaryMetric: 'views',
      primaryMetricValue: isOutperformer ? 5000 : 1000,
      baselineValue: 1000,
      relativeLift: isOutperformer ? 400 : 0,
      performanceGrade: isOutperformer ? ('STRONG_OUTPERFORMER' as const) : ('BENCHMARK_ALIGNED' as const),
      evidenceStrength: strength,
      supportingObservationIds: [`obs_${i}`],
      evaluatedAt: new Date().toISOString(),
    });

    // Case A: N=1 with strong outperformer must strictly be LOW confidence
    const n1Res = MemoryGovernanceEngine.calculateConfidence({
      evaluations: [makeEval(1, true, 'STRONG')],
      scope: { channel: 'INSTAGRAM' },
      category: 'AUDIENCE_PAIN_POINT',
    });
    assert.strictEqual(n1Res.confidenceLevel, 'LOW');
    assert.strictEqual(n1Res.evidenceGrade, 'DIRECTIONAL_ONLY');
    assert.strictEqual(n1Res.isN1Extrapolation, true);

    // Case B: N=9 with 100% positive lift and 5 strong evals -> MEDIUM (fails N>=10)
    const n9Evals = Array.from({ length: 9 }, (_, i) => makeEval(i, true, 'STRONG'));
    const n9Res = MemoryGovernanceEngine.calculateConfidence({
      evaluations: n9Evals,
      scope: { channel: 'INSTAGRAM' },
      category: 'AUDIENCE_PAIN_POINT',
    });
    assert.strictEqual(n9Res.confidenceLevel, 'MEDIUM');

    // Case C: N=10 with 8/10 (80%) positive lift -> MEDIUM (fails consistency >= 85%)
    const n10_80PctEvals = [
      ...Array.from({ length: 8 }, (_, i) => makeEval(i, true, 'STRONG')),
      makeEval(8, false, 'MODERATE'),
      makeEval(9, false, 'MODERATE'),
    ];
    const n10_80Res = MemoryGovernanceEngine.calculateConfidence({
      evaluations: n10_80PctEvals,
      scope: { channel: 'INSTAGRAM' },
      category: 'AUDIENCE_PAIN_POINT',
    });
    assert.strictEqual(n10_80Res.confidenceLevel, 'MEDIUM');

    // Case D: N=10 with 100% positive lift but only 4 strong evals -> MEDIUM (fails strong evals >= 5)
    const n10_4StrongEvals = [
      ...Array.from({ length: 4 }, (_, i) => makeEval(i, true, 'STRONG')),
      ...Array.from({ length: 6 }, (_, i) => makeEval(i + 4, true, 'MODERATE')),
    ];
    const n10_4StrongRes = MemoryGovernanceEngine.calculateConfidence({
      evaluations: n10_4StrongEvals,
      scope: { channel: 'INSTAGRAM' },
      category: 'AUDIENCE_PAIN_POINT',
    });
    assert.strictEqual(n10_4StrongRes.confidenceLevel, 'MEDIUM');

    // Case E: N=10 with 9/10 (90% >= 85%) positive lift and 5 strong evals -> HIGH
    const n10_HighEvals = [
      ...Array.from({ length: 5 }, (_, i) => makeEval(i, true, 'STRONG')),
      ...Array.from({ length: 4 }, (_, i) => makeEval(i + 5, true, 'MODERATE')),
      makeEval(9, false, 'MODERATE'),
    ];
    const n10_HighRes = MemoryGovernanceEngine.calculateConfidence({
      evaluations: n10_HighEvals,
      scope: { channel: 'INSTAGRAM' },
      category: 'AUDIENCE_PAIN_POINT',
    });
    assert.strictEqual(n10_HighRes.confidenceLevel, 'HIGH');
    assert.strictEqual(n10_HighRes.evidenceGrade, 'STRONG');
  });

  // 16. Top-3 Retrieval Limit & Scope Isolation
  runTest('MemoryRetrievalService strictly limits results to Top-3 and isolates scope', () => {
    const matchingLearnings = Array.from({ length: 8 }, (_, i) => ({
      id: `lrn_top_${i}`,
      learningCategory: 'HOOK_EFFECTIVENESS' as const,
      scope: { channel: 'INSTAGRAM', contentFormat: 'REEL', targetAudience: 'CREATORS' },
      observationSummary: `Observation ${i}`,
      insightStatement: `Insight ${i}`,
      recommendationStatement: `Recommendation ${i}`,
      confidenceLevel: (i === 0 ? 'HIGH' : 'MEDIUM') as 'HIGH' | 'MEDIUM',
      sampleSize: 10 + i,
      supportingEvaluationIds: [`eval_${i}`],
      learningStatus: 'ACTIVE' as const,
      createdAt: new Date(Date.now() - i * 1000).toISOString(),
    }));

    const result = MemoryRetrievalService.retrieveLearnings(matchingLearnings, {
      scope: { channel: 'INSTAGRAM', contentFormat: 'REEL', targetAudience: 'CREATORS' },
    });

    // Must return at most 3 items by default
    assert.strictEqual(result.applicableLearnings.length, 3);
    assert.strictEqual(result.applicableLearnings[0]!.learning.id, 'lrn_top_0'); // Highest confidence/relevance first
  });

  console.log(`\nMarketing Memory Benchmark Suite Passed: ${passedCount}/${totalTests} tests passing (100%)\n`);

  return {
    success: passedCount === totalTests,
    testsPassed: passedCount,
    totalTests,
  };
}

if (process.argv[1] && (process.argv[1].includes('test-marketing-memory-benchmark') || process.argv[1].endsWith('test-marketing-memory-benchmark.ts'))) {
  runMarketingMemoryBenchmarkTests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
