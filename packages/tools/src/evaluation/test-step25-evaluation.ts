import assert from 'node:assert/strict';
import path from 'node:path';
import { LiveE2EEvaluationHarness } from './live-e2e-evaluation.js';
import { FailureInjectionEvaluator } from './failure-injection-evaluation.js';
import { EvaluationReportGenerator } from './report-generator.js';
import type { EvaluationReportData } from './types.js';

/**
 * Step 25 Evaluation Test Suite & Report Generator
 */
export async function runStep25EvaluationTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
  reportData: EvaluationReportData;
}> {
  let passed = 0;
  let total = 0;

  const test = async (name: string, fn: () => Promise<void>) => {
    total++;
    try {
      await fn();
      passed++;
      // console.log(`[PASS] ${name}`);
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  const harness = new LiveE2EEvaluationHarness();
  const failureEvaluator = new FailureInjectionEvaluator();
  const reportGenerator = new EvaluationReportGenerator();

  let finalReportData: EvaluationReportData;

  // 1. FULL_LIVE mode fails closed if any external dependency is mock/unavailable
  await test('1. FULL_LIVE mode fails closed with BLOCKED_EXTERNAL_DEPENDENCY when mock adapters present', async () => {
    const liveRes = await harness.runEvaluation({ mode: 'FULL_LIVE' });
    assert.strictEqual(liveRes.selectedMode, 'FULL_LIVE');
    assert.strictEqual(liveRes.overallResult, 'BLOCKED_EXTERNAL_DEPENDENCY');
    assert.ok(liveRes.productionReadinessConclusion.blockers.length >= 1);
  });

  // 2. DETERMINISTIC_OFFLINE mode executes hermetically without network
  await test('2. DETERMINISTIC_OFFLINE mode executes complete 11-stage cycle with zero network dependency', async () => {
    const offlineRes = await harness.runEvaluation({ mode: 'DETERMINISTIC_OFFLINE' });
    assert.strictEqual(offlineRes.selectedMode, 'DETERMINISTIC_OFFLINE');
    assert.strictEqual(offlineRes.overallResult, 'PASS');
    assert.strictEqual(offlineRes.cycleExecution?.finalState, 'COMPLETED');
    assert.strictEqual(offlineRes.cycleExecution?.stages.length, 11);
  });

  // 3. CONTROLLED_INTEGRATION mode executes real 11-stage cycle with strict HITL and outbox
  await test('3. CONTROLLED_INTEGRATION mode executes real 11-stage cycle with HITL and outbox dispatch', async () => {
    const controlledRes = await harness.runEvaluation({ mode: 'CONTROLLED_INTEGRATION' });
    assert.strictEqual(controlledRes.selectedMode, 'CONTROLLED_INTEGRATION');
    assert.strictEqual(controlledRes.overallResult, 'PASS');
    assert.strictEqual(controlledRes.cycleExecution?.finalState, 'COMPLETED');
    assert.strictEqual(controlledRes.cycleExecution?.stages.length, 11);

    // Verify stage ordering 1 to 11
    const stages = controlledRes.cycleExecution!.stages;
    assert.strictEqual(stages[0]?.stageType, 'RESEARCH');
    assert.strictEqual(stages[1]?.stageType, 'TREND_ANALYSIS');
    assert.strictEqual(stages[2]?.stageType, 'OPPORTUNITY_ANALYSIS');
    assert.strictEqual(stages[3]?.stageType, 'CONTENT_STRATEGY');
    assert.strictEqual(stages[4]?.stageType, 'CONTENT_GENERATION');
    assert.strictEqual(stages[5]?.stageType, 'VALIDATION');
    assert.strictEqual(stages[6]?.stageType, 'HUMAN_APPROVAL');
    assert.strictEqual(stages[7]?.stageType, 'EXECUTION');
    assert.strictEqual(stages[8]?.stageType, 'MEASUREMENT');
    assert.strictEqual(stages[9]?.stageType, 'LEARNING');
    assert.strictEqual(stages[10]?.stageType, 'OPTIMIZATION');

    // Verify artifacts & lineage
    const artifacts = controlledRes.cycleExecution!.persistedArtifacts;
    assert.ok(artifacts.researchSignalCount >= 1);
    assert.ok(artifacts.trendSignalCount >= 1);
    assert.ok(artifacts.opportunityCount >= 1);
    assert.ok(artifacts.draftId);
    assert.strictEqual(artifacts.approvalStatus, 'APPROVED');
    assert.strictEqual(artifacts.outboxStatus, 'SENT');
    assert.ok(artifacts.learningCount >= 1);
    assert.ok(artifacts.proposalCount >= 1);

    // Verify no secret leakage in telemetry
    assert.strictEqual(controlledRes.cycleExecution!.observabilityTrace.secretsFound, false);

    finalReportData = controlledRes;
  });

  // 4. Run Failure Injection Suite (10 Scenarios)
  await test('4. Failure Injection Suite passes all 10 resilience and fault-recovery scenarios', async () => {
    const failureResults = await failureEvaluator.runAllScenarios();
    assert.strictEqual(failureResults.length, 10);
    for (const f of failureResults) {
      assert.strictEqual(f.passed, true, `Failure scenario ${f.id} (${f.name}) failed!`);
    }

    if (finalReportData) {
      finalReportData.failureInjectionResults = failureResults;
    }
  });

  // 5. Generate and save evaluation report
  await test('5. Generate markdown production-readiness report docs/evaluations/step25-live-e2e-report.md', async () => {
    const markdown = reportGenerator.generateMarkdownReport(finalReportData);
    const reportPath = path.resolve(process.cwd(), 'docs/evaluations/step25-live-e2e-report.md');
    reportGenerator.writeReportToFile(reportPath, markdown);
    assert.ok(markdown.length > 500);
  });

  return {
    success: true,
    testsPassed: passed,
    totalTests: total,
    reportData: finalReportData!,
  };
}
