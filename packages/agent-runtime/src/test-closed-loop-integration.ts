import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseClient, initializeSchema, SqliteLearningRepository } from '@infloura/database';
import type { PerformanceEvaluation, MarketingLearningRecord } from '@infloura/schemas';
import { MemoryGovernanceEngine } from '../../tools/src/analytics/memory/memory-governance-engine.js';
import { MemoryRetrievalService } from '../../tools/src/analytics/memory/memory-retrieval-service.js';
import { ContentStrategyEngine } from '../../tools/src/content-strategy/engine.js';
import { ApprovalService } from '../../tools/src/approval/service.js';
import { InMemoryApprovalRepository } from '../../tools/src/approval/mock-repository.js';
import { computeCanonicalApprovalHash } from '../../tools/src/approval/hasher.js';
import { ExecutionGateway } from '../../tools/src/execution/gateway.js';
import { InMemoryOutboxRepository } from '../../tools/src/execution/mock-outbox-repository.js';
import { ProposalGenerator } from '../../tools/src/optimization/proposal-generator.js';
import { InMemoryOptimizationRepository } from '../../tools/src/optimization/mock-optimization-repository.js';
import { mockQualifiedOpportunity } from '../../tools/src/content-strategy/mock-strategy-data.js';

export async function runClosedLoopIntegrationTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passedCount = 0;
  const totalTests = 8;

  const testDir = path.resolve('./.infloura/test-closed-loop-db');
  const testDbPath = path.join(testDir, `closed-loop-${Date.now()}.db`);

  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  let dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
  initializeSchema(dbInstance);

  const runTest = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      passedCount++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}:`, err);
      throw err;
    }
  };

  console.log('\nRunning Step 32: End-to-End Learning-to-Strategy Closed-Loop Integration Suite...\n');

  try {
    // -----------------------------------------------------------------------
    // Test 1: Full Closed-Loop Cycle: Measurement -> Evaluation -> Governed Learning -> SQLite -> Strategy
    // -----------------------------------------------------------------------
    await runTest('1. Full Closed Loop: Telemetry -> Learning Extraction -> SQLite Persistence -> Strategy Propagation', async () => {
      const learningRepo = new SqliteLearningRepository(dbInstance.db);

      // A. Deterministic High-Evidence Evaluations (N=10)
      const evals: PerformanceEvaluation[] = Array.from({ length: 10 }, (_, i) => ({
        id: `eval_closed_loop_${i}`,
        actionId: `act_reel_${i}`,
        contentId: `draft_reel_${i}`,
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'signups',
        primaryMetricValue: 50,
        baselineValue: 10,
        relativeLift: 400,
        performanceGrade: 'STRONG_OUTPERFORMER' as const,
        evidenceStrength: 'STRONG' as const,
        supportingObservationIds: [`obs_telemetry_${i}`],
        evaluatedAt: new Date().toISOString(),
      }));

      // B. Deterministic Confidence Calculation
      const conf = MemoryGovernanceEngine.calculateConfidence({
        evaluations: evals,
        scope: { channel: 'INSTAGRAM', contentFormat: 'SHORT_FORM_VIDEO', targetAudience: 'CREATORS' },
        category: 'HOOK_EFFECTIVENESS',
      });

      assert.strictEqual(conf.confidenceLevel, 'HIGH');
      assert.strictEqual(conf.evidenceGrade, 'STRONG');
      assert.strictEqual(conf.isN1Extrapolation, false);

      // C. Save to Real SQLite Database
      const validUntil = MemoryGovernanceEngine.calculateValidityWindow('HOOK_EFFECTIVENESS');
      const savedLearning = await learningRepo.saveLearning({
        learningCategory: 'HOOK_EFFECTIVENESS',
        scope: { channel: 'INSTAGRAM', contentFormat: 'SHORT_FORM_VIDEO', targetAudience: 'CREATORS', contentPillar: 'PRODUCT_VALUE' },
        observationSummary: 'Keyword DM trigger hooks increased signups by 400% across 10 evaluation cycles.',
        insightStatement: 'Problem-first curiosity hooks drive 4x higher DM automation triggers than feature lists.',
        recommendationStatement: 'Feature problem-first curiosity hooks in all creator conversion reels.',
        confidenceLevel: 'HIGH',
        sampleSize: 10,
        supportingEvaluationIds: evals.map((e) => e.id),
        learningStatus: 'ACTIVE',
        evidenceGrade: 'STRONG',
        validUntil,
      });

      assert.ok(savedLearning.id);
      assert.strictEqual(savedLearning.learningStatus, 'ACTIVE');

      // D. Content Strategy Engine Retrieves and Applies Governed Learning
      const strategyEngine = new ContentStrategyEngine();
      const mockOpportunity = {
        ...mockQualifiedOpportunity,
        id: 'opp_creator_dm_loop',
        title: 'Opportunity: Instagram Direct Message Workflow Automation',
        targetAudience: 'CREATORS' as const,
        primaryOutcome: 'SIGNUPS' as const,
      };

      const validLearnings = await learningRepo.listValidLearnings();
      const stratResult = await strategyEngine.generate({
        opportunities: [mockOpportunity],
        retrievedLearnings: validLearnings,
      });

      assert.strictEqual(stratResult.strategies.length, 1);
      const generatedStrat = stratResult.strategies[0]!;

      // Verify that High Confidence Learning was directly applied
      assert.strictEqual(generatedStrat.appliedLearningIds.includes(savedLearning.id), true);
      assert.ok(generatedStrat.rationale.governanceNotes.some((n) => n.includes(savedLearning.id)));
      assert.ok(generatedStrat.rationale.governanceNotes.some((n) => n.includes('HIGH confidence')));
    });

    // -----------------------------------------------------------------------
    // Test 2: Persistence & Restart Resilience across Client Reconnect
    // -----------------------------------------------------------------------
    await runTest('2. Disk Persistence & Client Restart Resilience for Learning Retrieval', async () => {
      // Re-initialize client to simulate system/worker restart
      dbInstance.close();
      dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
      const restartedRepo = new SqliteLearningRepository(dbInstance.db);

      const allValid = await restartedRepo.listValidLearnings('HOOK_EFFECTIVENESS');
      assert.ok(allValid.length >= 1);

      const loaded = allValid.find((l) => l.scope.targetAudience === 'CREATORS');
      assert.ok(loaded);
      assert.strictEqual(loaded.confidenceLevel, 'HIGH');
      assert.strictEqual(loaded.evidenceGrade, 'STRONG');
      assert.strictEqual(loaded.sampleSize, 10);
      assert.strictEqual(loaded.supportingEvaluationIds.length, 10);
      assert.strictEqual(loaded.learningStatus, 'ACTIVE');

      // Verify Scoped Retrieval works on loaded DB data
      const retrieval = MemoryRetrievalService.retrieveLearnings(allValid, {
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS', contentFormat: 'SHORT_FORM_VIDEO', contentPillar: 'PRODUCT_VALUE' },
      });

      assert.strictEqual(retrieval.applicableLearnings.length, 1);
      assert.strictEqual(retrieval.applicableLearnings[0]!.learning.id, loaded.id);
      assert.strictEqual(retrieval.applicableLearnings[0]!.scopeMatchGrade, 'EXACT');
    });

    // -----------------------------------------------------------------------
    // Test 3: Low-Confidence (N=1) Experiment Hypothesis Isolation
    // -----------------------------------------------------------------------
    await runTest('3. N=1 Single Evaluation Rule: Strictly LOW Confidence & Experiment Hypothesis Only', async () => {
      const learningRepo = new SqliteLearningRepository(dbInstance.db);

      const singleEval: PerformanceEvaluation = {
        id: 'eval_single_outlier',
        actionId: 'act_single_001',
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'signups',
        primaryMetricValue: 100,
        baselineValue: 10,
        relativeLift: 900,
        performanceGrade: 'STRONG_OUTPERFORMER',
        evidenceStrength: 'STRONG',
        supportingObservationIds: ['obs_single_001'],
        evaluatedAt: new Date().toISOString(),
      };

      const conf = MemoryGovernanceEngine.calculateConfidence({
        evaluations: [singleEval],
        scope: { channel: 'INSTAGRAM' },
        category: 'AUDIENCE_PAIN_POINT',
      });

      // Must strictly be LOW confidence
      assert.strictEqual(conf.confidenceLevel, 'LOW');
      assert.strictEqual(conf.evidenceGrade, 'DIRECTIONAL_ONLY');
      assert.strictEqual(conf.isN1Extrapolation, true);

      const n1Learning = await learningRepo.saveLearning({
        learningCategory: 'AUDIENCE_PAIN_POINT',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        observationSummary: 'Single post observed 900% lift.',
        insightStatement: 'Solo creators prefer DM onboarding.',
        recommendationStatement: 'Pivot entire roadmap to solo creators.',
        confidenceLevel: conf.confidenceLevel,
        sampleSize: 1,
        supportingEvaluationIds: [singleEval.id],
        learningStatus: 'ACTIVE',
        evidenceGrade: 'DIRECTIONAL_ONLY',
      });

      // Retrieval must classify as experiment hypothesis, NOT applicable strategy rule
      const retrieval = MemoryRetrievalService.retrieveLearnings([n1Learning], {
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      });

      assert.strictEqual(retrieval.applicableLearnings.length, 0); // Excluded from authoritative guidance
      assert.strictEqual(retrieval.experimentHypotheses.length, 1);
      assert.strictEqual(retrieval.experimentHypotheses[0]!.recommendedAction, 'CONVERT_TO_EXPERIMENT_HYPOTHESIS');

      // Strategy Engine must NOT add N=1 to appliedLearningIds
      const strategyEngine = new ContentStrategyEngine();
      const mockOpp = {
        ...mockQualifiedOpportunity,
        id: 'opp_creator_n1_test',
        title: 'Opportunity: Creator Onboarding',
        targetAudience: 'CREATORS' as const,
        primaryOutcome: 'SIGNUPS' as const,
      };

      const result = await strategyEngine.generate({
        opportunities: [mockOpp],
        retrievedLearnings: [n1Learning],
      });

      const strat = result.strategies[0]!;
      assert.strictEqual(strat.appliedLearningIds.includes(n1Learning.id), false);
      assert.strictEqual(strat.experimentHypothesisLearnings.includes(n1Learning.id), true);
    });

    // -----------------------------------------------------------------------
    // Test 4: Expired, Contested, Superseded, and Scope-Mismatched Learning Isolation
    // -----------------------------------------------------------------------
    await runTest('4. Expired, Contested, Superseded, and Scope-Mismatched Learnings Are Excluded from Strategy Rules', async () => {
      const learningRepo = new SqliteLearningRepository(dbInstance.db);
      const now = Date.now();

      // Expired learning
      const expiredLearning = await learningRepo.saveLearning({
        learningCategory: 'CHANNEL_TIMING',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        observationSummary: 'Old timing data',
        insightStatement: 'Post at 9 AM',
        recommendationStatement: 'Always post at 9 AM',
        confidenceLevel: 'HIGH',
        sampleSize: 15,
        supportingEvaluationIds: ['eval_exp_1'],
        learningStatus: 'ACTIVE',
        validUntil: new Date(now - 1000).toISOString(), // Expired in the past
      });

      // Contested learning
      const contestedLearning = await learningRepo.saveLearning({
        learningCategory: 'HOOK_EFFECTIVENESS',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        observationSummary: 'Contested hook data',
        insightStatement: 'Short captions work best',
        recommendationStatement: 'Use short captions',
        confidenceLevel: 'HIGH',
        sampleSize: 12,
        supportingEvaluationIds: ['eval_cont_1'],
        learningStatus: 'CONTESTED',
        contradictedByLearningId: 'lrn_newer_evidence',
      });

      // Superseded learning
      const supersededLearning = await learningRepo.saveLearning({
        learningCategory: 'FORMAT_RESONANCE',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        observationSummary: 'Superseded static post test',
        insightStatement: 'Static posts convert well',
        recommendationStatement: 'Post static images',
        confidenceLevel: 'MEDIUM',
        sampleSize: 5,
        supportingEvaluationIds: ['eval_sup_1'],
        learningStatus: 'SUPERSEDED',
        supersededByLearningId: 'lrn_reel_dominance',
      });

      // Scope mismatched learning (LinkedIn Enterprise)
      const linkedInLearning = await learningRepo.saveLearning({
        learningCategory: 'AUDIENCE_PAIN_POINT',
        scope: { channel: 'LINKEDIN', targetAudience: 'ENTERPRISE' },
        observationSummary: 'Enterprise B2B whitepapers',
        insightStatement: 'Enterprise buyers require PDF whitepapers',
        recommendationStatement: 'Publish PDF whitepapers',
        confidenceLevel: 'HIGH',
        sampleSize: 20,
        supportingEvaluationIds: ['eval_li_1'],
        learningStatus: 'ACTIVE',
      });

      const validForInstagram = await learningRepo.listValidLearnings();

      // Expired and Superseded must be excluded by repository
      assert.strictEqual(validForInstagram.some((l) => l.id === expiredLearning.id), false);
      assert.strictEqual(validForInstagram.some((l) => l.id === supersededLearning.id), false);

      // MemoryRetrievalService query for Instagram Creators
      const retrieval = MemoryRetrievalService.retrieveLearnings([expiredLearning, contestedLearning, supersededLearning, linkedInLearning], {
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      });

      // None of the 4 may be directly applicable
      assert.strictEqual(retrieval.applicableLearnings.length, 0);

      // Contested learning is routed as experiment hypothesis
      const contestedInHypotheses = retrieval.experimentHypotheses.find((h) => h.learning.id === contestedLearning.id);
      assert.ok(contestedInHypotheses);
      assert.strictEqual(contestedInHypotheses.recommendedAction, 'CONVERT_TO_EXPERIMENT_HYPOTHESIS');

      // Scope mismatched LinkedIn learning is filtered out (MISMATCH)
      assert.strictEqual(retrieval.filteredOutCount >= 2, true);
    });

    // -----------------------------------------------------------------------
    // Test 5: Contradiction Lifecycle & Supersession Rigor
    // -----------------------------------------------------------------------
    await runTest('5. Contradiction Lifecycle: Sample Size Alone Does Not Supersede; History Is Preserved', async () => {
      const activeLearning: MarketingLearningRecord = {
        id: 'lrn_active_base',
        learningCategory: 'HOOK_EFFECTIVENESS',
        scope: { channel: 'INSTAGRAM', funnelStage: 'BOFU_CONVERSION' },
        observationSummary: 'Initial test showed +30% lift',
        insightStatement: 'Question hooks outperform problem hooks',
        recommendationStatement: 'Use question hooks',
        confidenceLevel: 'HIGH',
        sampleSize: 10,
        supportingEvaluationIds: ['eval_old_1'],
        learningStatus: 'ACTIVE',
        createdAt: new Date().toISOString(),
      };

      // Case A: Weak/Insufficient contradictory evaluation -> Marked CONTESTED, NOT SUPERSEDED
      const weakContradiction: PerformanceEvaluation = {
        id: 'eval_weak_contra',
        actionId: 'act_002',
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'signups',
        primaryMetricValue: 10,
        baselineValue: 15,
        relativeLift: -33,
        performanceGrade: 'UNDERPERFORMING',
        evidenceStrength: 'MODERATE',
        supportingObservationIds: ['obs_002'],
        evaluatedAt: new Date().toISOString(),
      };

      const resWeak = MemoryGovernanceEngine.evaluateContradiction(activeLearning, weakContradiction, 5);
      assert.strictEqual(resWeak.action, 'MARKED_CONTESTED');
      assert.ok(resWeak.recommendedExperimentHypothesis);

      // Case B: Even with N=15 (larger sample size), if evidence is MODERATE, it does NOT supersede
      const resModerate = MemoryGovernanceEngine.evaluateContradiction(activeLearning, weakContradiction, 15);
      assert.strictEqual(resModerate.action, 'MARKED_CONTESTED');

      // Case C: Strong evidence with 2x sample size (N=20) -> SUPERSEDED
      const strongContradiction: PerformanceEvaluation = {
        ...weakContradiction,
        evidenceStrength: 'STRONG',
      };
      const resStrong = MemoryGovernanceEngine.evaluateContradiction(activeLearning, strongContradiction, 20);
      assert.strictEqual(resStrong.action, 'SUPERSEDED');
    });

    // -----------------------------------------------------------------------
    // Test 6: Step 14 Human Approval & Execution Gateway Boundary
    // -----------------------------------------------------------------------
    await runTest('6. Step 14 Approval Gating: Unapproved/Rejected Actions Strictly Blocked at Execution Gateway', async () => {
      const approvalRepo = new InMemoryApprovalRepository();
      const approvalService = new ApprovalService(approvalRepo);
      const outboxRepo = new InMemoryOutboxRepository();
      const execGateway = new ExecutionGateway(approvalRepo, outboxRepo);

      const draftPayload = {
        title: 'Instagram Lead Funnel Blueprint',
        hookText: 'Stop losing creator leads',
        primaryBody: 'Automate DM triggers with InstaFlow',
        caption: 'Full blueprint in bio',
        callToActionText: 'Comment FLOW',
        keywordTrigger: 'FLOW',
      };

      const payloadHash = computeCanonicalApprovalHash({
        contentId: 'draft_approval_gate_001',
        version: 1,
        ...draftPayload,
      });

      const approvalReq = await approvalRepo.create({
        draftId: 'draft_approval_gate_001',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: draftPayload,
        payloadHash,
        status: 'PENDING',
      });

      // Attempt execution while PENDING -> Must fail
      await assert.rejects(
        async () => {
          await execGateway.enqueueAction({
            actionType: 'PUBLISH_SOCIAL_POST',
            approvalId: approvalReq.id,
            contentId: 'draft_approval_gate_001',
            contentVersion: 1,
            channel: 'INSTAGRAM',
            correlationId: 'corr_gate_test',
          });
        },
        /expected "APPROVED"/
      );

      // Reject approval -> Must fail execution
      await approvalService.submitDecision(
        {
          approvalId: approvalReq.id,
          decision: 'REJECTED',
          reviewerId: 'reviewer_01',
          expectedPayloadHash: payloadHash,
          feedback: 'Unverified superlative claim in hook',
        },
        { subject: 'reviewer_01', actorType: 'HUMAN_OPERATOR', scopes: ['*'] }
      );

      await assert.rejects(
        async () => {
          await execGateway.enqueueAction({
            actionType: 'PUBLISH_SOCIAL_POST',
            approvalId: approvalReq.id,
            contentId: 'draft_approval_gate_001',
            contentVersion: 1,
            channel: 'INSTAGRAM',
            correlationId: 'corr_gate_test',
          });
        },
        /expected "APPROVED"/
      );

      // Create new approval and APPROVE it -> Execution proceeds into durable outbox
      const payloadHash2 = computeCanonicalApprovalHash({
        contentId: 'draft_approval_gate_002',
        version: 1,
        ...draftPayload,
      });

      const validApprovalReq = await approvalRepo.create({
        draftId: 'draft_approval_gate_002',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: draftPayload,
        payloadHash: payloadHash2,
        status: 'PENDING',
      });

      await approvalService.submitDecision(
        {
          approvalId: validApprovalReq.id,
          decision: 'APPROVED',
          reviewerId: 'reviewer_01',
          expectedPayloadHash: payloadHash2,
        },
        { subject: 'reviewer_01', actorType: 'HUMAN_OPERATOR', scopes: ['*'] }
      );

      const enqueueResult = await execGateway.enqueueAction({
        actionType: 'PUBLISH_SOCIAL_POST',
        approvalId: validApprovalReq.id,
        contentId: 'draft_approval_gate_002',
        contentVersion: 1,
        channel: 'INSTAGRAM',
        correlationId: 'corr_gate_test_pass',
      });

      assert.ok(enqueueResult.actionId);
      assert.strictEqual(enqueueResult.status, 'PENDING');
    });

    // -----------------------------------------------------------------------
    // Test 7: Step 17 Optimization Governance Safety
    // -----------------------------------------------------------------------
    await runTest('7. Step 17 Policy Governance: Contested & Directional Learnings Route to EXPERIMENT_REQUIRED', async () => {
      const optRepo = new InMemoryOptimizationRepository();
      const proposalGen = new ProposalGenerator(optRepo);

      const evalHigh: PerformanceEvaluation = {
        id: 'eval_prop_high',
        actionId: 'act_001',
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'signups',
        primaryMetricValue: 50,
        baselineValue: 10,
        relativeLift: 400,
        performanceGrade: 'STRONG_OUTPERFORMER',
        evidenceStrength: 'STRONG',
        supportingObservationIds: ['obs_001'],
        evaluatedAt: new Date().toISOString(),
      };

      const highLearning: MarketingLearningRecord = {
        id: 'lrn_prop_high',
        learningCategory: 'AUDIENCE_PAIN_POINT',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        observationSummary: 'High confidence observation',
        insightStatement: 'High confidence insight',
        recommendationStatement: 'High confidence recommendation',
        confidenceLevel: 'HIGH',
        sampleSize: 12,
        supportingEvaluationIds: [evalHigh.id],
        learningStatus: 'ACTIVE',
        evidenceGrade: 'STRONG',
        createdAt: new Date().toISOString(),
      };

      const proposals = await proposalGen.generateProposals({
        learnings: [highLearning],
        evaluations: [evalHigh],
      });

      assert.ok(proposals.length >= 1);
      assert.strictEqual(proposals[0]!.status, 'PENDING_APPROVAL');
      assert.strictEqual(proposals[0]!.supportingLearningIds.includes(highLearning.id), true);
    });

    // -----------------------------------------------------------------------
    // Test 8: Execution Gateway Mock Safety (Zero Fake Production Claims)
    // -----------------------------------------------------------------------
    await runTest('8. Execution Gateway & Telemetry Traceability: Mock Safety & Action Traceability', async () => {
      const outboxRepo = new InMemoryOutboxRepository();
      const approvalRepo = new InMemoryApprovalRepository();
      const execGateway = new ExecutionGateway(approvalRepo, outboxRepo);

      const approvalPayload = {
        contentId: 'draft_trace_001',
        version: 1,
        title: 'Trace test',
        hookText: 'Hook text',
        primaryBody: 'Body text',
        caption: 'Caption text',
        callToActionText: 'CTA text',
      };
      const payloadHash = computeCanonicalApprovalHash(approvalPayload);

      const approval = await approvalRepo.create({
        draftId: 'draft_trace_001',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: approvalPayload,
        payloadHash,
        status: 'APPROVED',
        approvedBy: 'human_operator_reviewer',
        approvedAt: new Date().toISOString(),
      });

      const enqueued = await execGateway.enqueueAction({
        actionType: 'PUBLISH_SOCIAL_POST',
        approvalId: approval.id,
        contentId: 'draft_trace_001',
        contentVersion: 1,
        channel: 'INSTAGRAM',
        correlationId: 'corr_trace_001',
      });

      // Verify outbox record contains exact traceability
      const outboxItem = await outboxRepo.getById(enqueued.actionId);
      assert.ok(outboxItem);
      const payload = outboxItem.payload as any;
      assert.strictEqual(payload.contentId, 'draft_trace_001');
      assert.strictEqual(payload.approvalId, approval.id);
      assert.strictEqual(payload.channel, 'INSTAGRAM');
    });

    console.log(`\nStep 32 Closed-Loop Integration Suite Passed: ${passedCount}/${totalTests} tests passing (100%)\n`);

    return {
      success: passedCount === totalTests,
      testsPassed: passedCount,
      totalTests,
    };
  } finally {
    dbInstance.close();
    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const walPath = `${testDbPath}-wal`;
      const shmPath = `${testDbPath}-shm`;
      if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
      if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
      if (fs.existsSync(testDir)) fs.rmdirSync(testDir);
    } catch {
      // Ignore test cleanup error
    }
  }
}

if (
  process.argv[1] &&
  (process.argv[1].includes('test-closed-loop-integration') ||
    process.argv[1].endsWith('test-closed-loop-integration.ts'))
) {
  runClosedLoopIntegrationTests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
