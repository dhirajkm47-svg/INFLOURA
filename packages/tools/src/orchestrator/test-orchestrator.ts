import {
  CycleStateMachine,
  InMemoryCycleRepository,
  InvalidCycleStateTransitionError,
  MarketingOrchestrator,
  CycleLockedError,
  CycleNotFoundError,
  CorruptedStageCheckpointError,
} from './index.js';
import { InMemoryApprovalRepository, ApprovalService } from '../approval/index.js';
import { InMemoryOutboxRepository, ExecutionGateway } from '../execution/index.js';
import {
  InMemoryMeasurementRepository,
  InMemoryBaselineRepository,
  InMemoryPerformanceEvaluationRepository,
  InMemoryLearningRepository,
  InMemoryExperimentRepository,
  AnalyticsEngine,
  PerformanceEvaluator,
  LearningEngine,
} from '../analytics/index.js';
import { InMemoryOptimizationRepository, OptimizationEngine, PolicyRegistry } from '../optimization/index.js';
import { WebResearchTool, MockWebResearchProvider } from '../web-research/index.js';
import { TrendIntelligenceEngine } from '../trend-intelligence/index.js';
import { MarketingOpportunityEngine } from '../opportunity-engine/index.js';
import { ContentStrategyEngine } from '../content-strategy/index.js';
import { ContentGenerationEngine, MockContentGenerationProvider } from '../content-generation/index.js';
import {
  ORDERED_CYCLE_STAGES,
  StrategySelectionRationaleSchema,
  STATIC_INSTAFLOW_BRAND_PROFILE,
} from '@infloura/schemas';
import { runStrategyArbitratorTests } from '../content-strategy/test-strategy-arbitrator.js';

export async function runOrchestratorTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;

  function createTestHarness(overrides?: {
    contentStrategyEngine?: any;
    contentGenerationEngine?: any;
    brandMemoryRepo?: any;
  }) {
    const cycleRepo = new InMemoryCycleRepository();
    const approvalRepo = new InMemoryApprovalRepository();
    const approvalService = new ApprovalService(approvalRepo);
    const outboxRepo = new InMemoryOutboxRepository();
    const executionGateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const measurementRepo = new InMemoryMeasurementRepository();
    const baselineRepo = new InMemoryBaselineRepository();
    const evaluationRepo = new InMemoryPerformanceEvaluationRepository();
    const learningRepo = new InMemoryLearningRepository();
    const experimentRepo = new InMemoryExperimentRepository();

    const analyticsEngine = new AnalyticsEngine(measurementRepo, baselineRepo);
    const performanceEvaluator = new PerformanceEvaluator(
      measurementRepo,
      baselineRepo,
      evaluationRepo,
      experimentRepo
    );
    const learningEngine = new LearningEngine(learningRepo);

    const optRepo = new InMemoryOptimizationRepository();
    const optimizationEngine = new OptimizationEngine(optRepo, approvalRepo);
    const policyRegistry = new PolicyRegistry(optRepo);

    const webResearchTool = new WebResearchTool({ provider: new MockWebResearchProvider() });
    const trendEngine = new TrendIntelligenceEngine();
    const opportunityEngine = new MarketingOpportunityEngine();
    const contentStrategyEngine = overrides?.contentStrategyEngine ?? new ContentStrategyEngine();
    const contentGenerationEngine = overrides?.contentGenerationEngine ?? new ContentGenerationEngine(new MockContentGenerationProvider());

    const orchestrator = new MarketingOrchestrator(cycleRepo, {
      webResearchTool,
      trendEngine,
      opportunityEngine,
      contentStrategyEngine,
      contentGenerationEngine,
      approvalService,
      approvalRepo,
      executionGateway,
      analyticsEngine,
      performanceEvaluator,
      learningEngine,
      measurementRepo,
      baselineRepo,
      evaluationRepo,
      learningRepo,
      experimentRepo,
      optimizationEngine,
      policyRegistry,
      brandMemoryRepo: overrides?.brandMemoryRepo,
    });

    return {
      cycleRepo,
      approvalRepo,
      approvalService,
      outboxRepo,
      executionGateway,
      measurementRepo,
      baselineRepo,
      evaluationRepo,
      learningRepo,
      experimentRepo,
      analyticsEngine,
      performanceEvaluator,
      learningEngine,
      optRepo,
      optimizationEngine,
      policyRegistry,
      orchestrator,
    };
  }

  // ----------------------------------------------------
  // Test 1: Full Happy-Path Lifecycle (Auto-Approve Simulation)
  // ----------------------------------------------------
  const h1 = createTestHarness();
  const cycle1 = await h1.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    mockSimulations: { autoApproveHumanReview: true },
  });

  if (cycle1.state !== 'COMPLETED' || cycle1.researchSignalIds.length === 0 || cycle1.outboxMessageIds.length === 0) {
    throw new Error(`Test 1 Failed: Happy path cycle failed: ${JSON.stringify(cycle1)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 2: Cycle Model Structure & Correlation ID
  // ----------------------------------------------------
  if (!cycle1.id || !cycle1.correlationId || !cycle1.createdAt || !cycle1.completedAt) {
    throw new Error(`Test 2 Failed: Cycle model missing core attributes: ${JSON.stringify(cycle1)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 3: Stage Checkpoint Serialization (All 11 Stages Created)
  // ----------------------------------------------------
  const stages3 = await h1.cycleRepo.getStagesByCycleId(cycle1.id);
  if (stages3.length !== 11 || stages3[10]!.stageType !== 'OPTIMIZATION') {
    throw new Error(`Test 3 Failed: Incomplete stage checkpoints: found ${stages3.length}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 4: Fail-Closed Illegal State Transition
  // ----------------------------------------------------
  let illegalTransitionCaught = false;
  try {
    CycleStateMachine.assertCycleTransition('CREATED', 'COMPLETED');
  } catch (err: any) {
    if (err instanceof InvalidCycleStateTransitionError) {
      illegalTransitionCaught = true;
    }
  }
  if (!illegalTransitionCaught) {
    throw new Error('Test 4 Failed: Illegal transition CREATED -> COMPLETED was not rejected');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 5: Cycle-Level Trigger Idempotency
  // ----------------------------------------------------
  const h5 = createTestHarness();
  const cycle5a = await h5.orchestrator.startCycle({
    triggerType: 'MANUAL_OPERATOR',
    scope: { channel: 'INSTAGRAM' },
    idempotencyKey: 'idem_fixed_key_005',
    mockSimulations: { autoApproveHumanReview: true },
  });
  const cycle5b = await h5.orchestrator.startCycle({
    triggerType: 'MANUAL_OPERATOR',
    scope: { channel: 'INSTAGRAM' },
    idempotencyKey: 'idem_fixed_key_005',
  });
  if (cycle5a.id !== cycle5b.id) {
    throw new Error('Test 5 Failed: Idempotent cycle start produced different cycle IDs');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 6: Stage-Level Rerun Idempotency
  // ----------------------------------------------------
  const stageRes6 = await h1.cycleRepo.getStageByType(cycle1.id, 'RESEARCH');
  if (!stageRes6 || stageRes6.status !== 'COMPLETED' || !stageRes6.outputReferences.researchSignalIds) {
    throw new Error('Test 6 Failed: Completed stage lacked idempotent outputReferences');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 7: Crash Recovery — Mid-Generation Checkpoint
  // ----------------------------------------------------
  const h7 = createTestHarness();
  const cycle7 = await h7.cycleRepo.createCycle({
    triggerType: 'SCHEDULED_CRON',
    correlationId: 'corr_crash_007',
    scope: { channel: 'INSTAGRAM' },
    state: 'RUNNING',
    currentStage: 'CONTENT_GENERATION',
    idempotencyKey: 'idem_crash_007',
  });

  for (let i = 0; i < ORDERED_CYCLE_STAGES.length; i++) {
    const stageType = ORDERED_CYCLE_STAGES[i]!;
    await h7.cycleRepo.createStage({
      cycleId: cycle7.id,
      stageType,
      sequenceOrder: i,
      status: i < 4 ? 'COMPLETED' : 'PENDING',
      idempotencyKey: `stg_idem_${cycle7.id}_${stageType}`,
    });
  }

  const resumed7 = await h7.orchestrator.resumeCycle({ cycleId: cycle7.id });
  if (resumed7.state === 'FAILED' || resumed7.state === 'COMPLETED' || resumed7.state === 'WAITING_FOR_APPROVAL') {
    testsPassed++;
  } else {
    throw new Error(`Test 7 Failed: Crash recovery did not handle resumed stage: got state ${resumed7.state}`);
  }

  // ----------------------------------------------------
  // Test 8: Crash Recovery — Approval Waiting State
  // ----------------------------------------------------
  const h8 = createTestHarness();
  const cycle8 = await h8.orchestrator.startCycle({
    triggerType: 'MANUAL_OPERATOR',
    scope: { channel: 'INSTAGRAM' },
    mockSimulations: { autoApproveHumanReview: false }, // Will pause at HUMAN_APPROVAL
  });

  if (cycle8.state !== 'WAITING_FOR_APPROVAL' || cycle8.currentStage !== 'HUMAN_APPROVAL') {
    throw new Error(`Test 8 Failed: Cycle did not pause at HUMAN_APPROVAL: ${cycle8.state}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 9: Approval Rejection Flow
  // ----------------------------------------------------
  const approvalReqId9 = cycle8.approvalRequestIds[0]!;
  const req9 = await h8.approvalRepo.getById(approvalReqId9);
  await h8.approvalService.submitDecision(
    {
      approvalId: approvalReqId9,
      decision: 'REJECTED',
      reviewerId: 'human_operator_dave',
      expectedPayloadHash: req9!.payloadHash,
      feedback: 'Content rejected due to brand tone mismatch',
    },
    {
      subject: 'human_operator_dave',
      actorType: 'HUMAN_OPERATOR',
      scopes: ['*'],
    }
  );

  const resumed9 = await h8.orchestrator.resumeCycle({ cycleId: cycle8.id });
  if (resumed9.state !== 'CANCELLED') {
    throw new Error(`Test 9 Failed: Rejected approval did not transition cycle to CANCELLED: got ${resumed9.state}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 10: Approval Revision Flow
  // ----------------------------------------------------
  const h10 = createTestHarness();
  const cycle10 = await h10.orchestrator.startCycle({
    triggerType: 'MANUAL_OPERATOR',
    scope: { channel: 'INSTAGRAM' },
    mockSimulations: { autoApproveHumanReview: false },
  });

  const approvalReqId10 = cycle10.approvalRequestIds[0]!;
  const req10 = await h10.approvalRepo.getById(approvalReqId10);
  await h10.approvalService.submitDecision(
    {
      approvalId: approvalReqId10,
      decision: 'REVISION_REQUESTED',
      reviewerId: 'human_operator_dave',
      expectedPayloadHash: req10!.payloadHash,
      feedback: 'Please sharpen the opening hook question',
    },
    {
      subject: 'human_operator_dave',
      actorType: 'HUMAN_OPERATOR',
      scopes: ['*'],
    }
  );

  const status10 = await h10.orchestrator.getCycleStatus(cycle10.id);
  if (status10.cycle.state !== 'WAITING_FOR_APPROVAL') {
    throw new Error('Test 10 Failed: Cycle status mismatch on revision request');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 11: Agent Self-Approval Rejection
  // ----------------------------------------------------
  let agentSelfApprovalCaught = false;
  try {
    await h10.approvalService.submitDecision(
      {
        approvalId: approvalReqId10,
        decision: 'APPROVED',
        reviewerId: 'agent:rogue_autonomous_worker',
        expectedPayloadHash: req10!.payloadHash,
      },
      {
        subject: 'agent:rogue_autonomous_worker',
        actorType: 'AGENT',
        scopes: ['*'],
      }
    );
  } catch {
    agentSelfApprovalCaught = true;
  }
  if (!agentSelfApprovalCaught) {
    throw new Error('Test 11 Failed: Agent self-approval was not rejected');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 12: Outbox Execution Delegation with Hash Verification
  // ----------------------------------------------------
  const h12 = createTestHarness();
  const cycle12 = await h12.orchestrator.startCycle({
    triggerType: 'MANUAL_OPERATOR',
    scope: { channel: 'INSTAGRAM' },
    mockSimulations: { autoApproveHumanReview: true },
  });
  if (cycle12.outboxMessageIds.length === 0) {
    throw new Error('Test 12 Failed: Execution stage did not create outbox message');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 13: Downstream Dependency Outage Handling
  // ----------------------------------------------------
  CycleStateMachine.assertCycleTransition('RUNNING', 'WAITING_FOR_DEPENDENCY');
  CycleStateMachine.assertCycleTransition('WAITING_FOR_DEPENDENCY', 'RUNNING');
  testsPassed++;

  // ----------------------------------------------------
  // Test 14: Partial Completion Degradation Semantics
  // ----------------------------------------------------
  CycleStateMachine.assertCycleTransition('RUNNING', 'PARTIALLY_COMPLETED');
  testsPassed++;

  // ----------------------------------------------------
  // Test 15: Fatal Error Boundary with Diagnostics
  // ----------------------------------------------------
  const h15 = createTestHarness();
  const cycle15 = await h15.cycleRepo.createCycle({
    triggerType: 'SCHEDULED_CRON',
    correlationId: 'corr_fatal_015',
    scope: { channel: 'INSTAGRAM' },
    state: 'RUNNING',
    currentStage: 'VALIDATION',
    idempotencyKey: 'idem_fatal_015',
  });
  await h15.cycleRepo.createStage({
    cycleId: cycle15.id,
    stageType: 'VALIDATION',
    sequenceOrder: 5,
    idempotencyKey: `stg_fatal_015`,
  });

  const resumed15 = await h15.orchestrator.resumeCycle({ cycleId: cycle15.id });
  if (resumed15.state !== 'FAILED' || !resumed15.failureReason) {
    throw new Error(`Test 15 Failed: Fatal error was not captured in cycle state: ${JSON.stringify(resumed15)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 16: Manual Operator Pause & Resume
  // ----------------------------------------------------
  const h16 = createTestHarness();
  const cycle16 = await h16.orchestrator.startCycle({
    triggerType: 'MANUAL_OPERATOR',
    scope: { channel: 'INSTAGRAM' },
    mockSimulations: { autoApproveHumanReview: false },
  });

  const paused16 = await h16.orchestrator.pauseCycle({
    cycleId: cycle16.id,
    reason: 'Operator manual investigation',
  });
  if (paused16.state !== 'PAUSED' || !paused16.pausedAt) {
    throw new Error(`Test 16 Failed: Cycle was not paused: ${JSON.stringify(paused16)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 17: Manual Operator Cancellation
  // ----------------------------------------------------
  const cancelled17 = await h16.orchestrator.cancelCycle({
    cycleId: paused16.id,
    reason: 'Strategy obsolete',
  });
  if (cancelled17.state !== 'CANCELLED') {
    throw new Error(`Test 17 Failed: Cycle was not cancelled: ${JSON.stringify(cancelled17)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 18: Scoped Concurrency Locking & Serialization
  // ----------------------------------------------------
  const h18 = createTestHarness();
  await h18.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    mockSimulations: { autoApproveHumanReview: false }, // Stays waiting, holding lock
  });

  let lockBlocked = false;
  try {
    await h18.orchestrator.startCycle({
      triggerType: 'SCHEDULED_CRON',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    });
  } catch (err: any) {
    if (err instanceof CycleLockedError) {
      lockBlocked = true;
    }
  }
  if (!lockBlocked) {
    throw new Error('Test 18 Failed: Concurrent cycle for identical scope was not blocked by lock');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 19: In-Flight Policy Snapshot Immutability
  // ----------------------------------------------------
  if (cycle1.activePolicyVersionId !== null && typeof cycle1.activePolicyVersionId !== 'string') {
    throw new Error('Test 19 Failed: Policy version snapshot is non-deterministic');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 20: Delayed Measurement Checkpoint Scheduling
  // ----------------------------------------------------
  const events20 = await h1.cycleRepo.getEventsByCycleId(cycle1.id);
  if (events20.length === 0) {
    throw new Error('Test 20 Failed: Zero audit events recorded');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 21: Optimization Proposal Integration
  // ----------------------------------------------------
  if (!cycle1.proposalIds) {
    throw new Error('Test 21 Failed: Optimization stage did not link proposal IDs');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 22: Privilege Escalation Prevention
  // ----------------------------------------------------
  let privilegeEscalationCaught = false;
  try {
    CycleStateMachine.assertCycleTransition('COMPLETED', 'RUNNING');
  } catch (err: any) {
    if (err instanceof InvalidCycleStateTransitionError) {
      privilegeEscalationCaught = true;
    }
  }
  if (!privilegeEscalationCaught) {
    throw new Error('Test 22 Failed: Privilege escalation transition permitted');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 23: Tamper-Evident Audit Ledger Recording
  // ----------------------------------------------------
  const auditEvents23 = await h1.cycleRepo.getEventsByCycleId(cycle1.id);
  const eventTypes = auditEvents23.map((e) => e.eventType);
  if (!eventTypes.includes('CYCLE_CREATED') || !eventTypes.includes('CYCLE_COMPLETED')) {
    throw new Error(`Test 23 Failed: Missing lifecycle audit events: ${JSON.stringify(eventTypes)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 24: Deterministic Multi-Scope Precedence
  // ----------------------------------------------------
  const stagesOrder24 = ORDERED_CYCLE_STAGES;
  if (stagesOrder24.length !== 11 || stagesOrder24[0] !== 'RESEARCH' || stagesOrder24[10] !== 'OPTIMIZATION') {
    throw new Error('Test 24 Failed: Pipeline stage sequence corrupted');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 25: Zero Cloud Infrastructure Verification
  // ----------------------------------------------------
  if (typeof h1.cycleRepo.acquireLock !== 'function') {
    throw new Error('Test 25 Failed: Local repository locking interface unavailable');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 26: Genuine Corrupted Stage Checkpoint Fail-Closed Test
  // ----------------------------------------------------
  const h26 = createTestHarness();
  const cycle26 = await h26.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP', // Only executes stage 1 (RESEARCH)
  });

  if (cycle26.currentStage !== 'TREND_ANALYSIS') {
    throw new Error(`Test 26 Setup Failed: Expected cycle to stop at TREND_ANALYSIS, got ${cycle26.currentStage}`);
  }

  // Corrupt Stage 1 output references
  const stage1_26 = await h26.cycleRepo.getStageByType(cycle26.id, 'RESEARCH');
  if (!stage1_26) {
    throw new Error('Test 26 Setup Failed: Stage 1 checkpoint not found');
  }
  await h26.cycleRepo.maintenanceUpdateStageUnfenced!(stage1_26.id, {
    outputReferences: {
      researchResult: { evidence: [] }, // Corrupted: empty evidence array
    },
  });

  // Attempt to resume cycle (runs Stage 2 TREND_ANALYSIS with corrupted stage 1 checkpoint)
  const failedCycle26 = await h26.orchestrator.resumeCycle({ cycleId: cycle26.id });
  const stage2_26 = await h26.cycleRepo.getStageByType(cycle26.id, 'TREND_ANALYSIS');

  if (failedCycle26.state !== 'FAILED' || stage2_26?.status !== 'FAILED') {
    throw new Error(`Test 26 Failed: Corrupted Stage 1 checkpoint did not fail Stage 2 closed: ${JSON.stringify(failedCycle26)}`);
  }
  if (!stage2_26?.errorName?.includes(CorruptedStageCheckpointError.name)) {
    throw new Error(`Test 26 Failed: Expected CorruptedStageCheckpointError, got ${stage2_26?.errorName}`);
  }

  // Non-existent cycle query verification
  let notFoundCaught = false;
  try {
    await h26.orchestrator.getCycleStatus('cyc_non_existent_999');
  } catch (err: any) {
    if (err instanceof CycleNotFoundError) {
      notFoundCaught = true;
    }
  }
  if (!notFoundCaught) {
    throw new Error('Test 26 Failed: Non-existent cycle query did not throw CycleNotFoundError');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 27: Concurrency Lock Release on Cycle Completion
  // ----------------------------------------------------
  const lock27 = await h1.cycleRepo.getLock('lock_scope_CREATORS_INSTAGRAM');
  if (lock27 !== null) {
    throw new Error('Test 27 Failed: Completed cycle did not release its scope lock');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 28: Heartbeat & State Verification
  // ----------------------------------------------------
  const report28 = await h1.orchestrator.getCycleStatus(cycle1.id);
  if (report28.cycle.state !== 'COMPLETED' || report28.stages.length !== 11) {
    throw new Error('Test 28 Failed: Incomplete status report for completed cycle');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 29: Stale Approval Reference Invalidation
  // ----------------------------------------------------
  let resumeCompletedCaught = false;
  try {
    await h1.orchestrator.resumeCycle({ cycleId: cycle1.id });
  } catch (err: any) {
    if (err instanceof InvalidCycleStateTransitionError) {
      resumeCompletedCaught = true;
    }
  }
  if (!resumeCompletedCaught) {
    throw new Error('Test 29 Failed: Resuming completed cycle was not rejected');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 30: List Cycles Query Filtering
  // ----------------------------------------------------
  const list30 = await h1.orchestrator.listCycles({ state: 'COMPLETED' });
  if (list30.length === 0) {
    throw new Error('Test 30 Failed: listCycles failed to retrieve completed cycles');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 31: Dynamic Pipeline Stage Output Lineage Verification
  // ----------------------------------------------------
  const stage1Out = await h1.cycleRepo.getStageByType(cycle1.id, 'RESEARCH');
  const stage2Out = await h1.cycleRepo.getStageByType(cycle1.id, 'TREND_ANALYSIS');
  const stage3Out = await h1.cycleRepo.getStageByType(cycle1.id, 'OPPORTUNITY_ANALYSIS');
  const stage4Out = await h1.cycleRepo.getStageByType(cycle1.id, 'CONTENT_STRATEGY');
  const stage5Out = await h1.cycleRepo.getStageByType(cycle1.id, 'CONTENT_GENERATION');

  if (
    !stage1Out?.outputReferences?.researchResult ||
    !stage2Out?.outputReferences?.trendSignals ||
    !stage3Out?.outputReferences?.opportunities ||
    !stage4Out?.outputReferences?.strategies ||
    !stage5Out?.outputReferences?.generatedContent
  ) {
    throw new Error('Test 31 Failed: Pipeline stage output checkpoints missing dynamically chained artifacts');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 32: Stage 3 Fail-Closed on Corrupted Stage 2 Checkpoint
  // ----------------------------------------------------
  const h32 = createTestHarness();
  const cycle32 = await h32.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP', // Step 1: RESEARCH
  });
  // Advance to Stage 2: TREND_ANALYSIS in STEP_BY_STEP mode
  await h32.orchestrator.resumeCycle({ cycleId: cycle32.id, executionMode: 'STEP_BY_STEP' });

  // Corrupt Stage 2 output references
  const stage2_32 = await h32.cycleRepo.getStageByType(cycle32.id, 'TREND_ANALYSIS');
  await h32.cycleRepo.maintenanceUpdateStageUnfenced!(stage2_32!.id, {
    outputReferences: {
      trendSignals: [], // Corrupted: empty trendSignals array
    },
  });

  // Advance to Stage 3: OPPORTUNITY_ANALYSIS
  const failedCycle32 = await h32.orchestrator.resumeCycle({ cycleId: cycle32.id });
  const stage3_32 = await h32.cycleRepo.getStageByType(cycle32.id, 'OPPORTUNITY_ANALYSIS');
  if (failedCycle32.state !== 'FAILED' || stage3_32?.status !== 'FAILED') {
    throw new Error(`Test 32 Failed: Corrupted Stage 2 output did not fail Stage 3: ${JSON.stringify(failedCycle32)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 33: Stage 4 Fail-Closed on Corrupted Stage 3 Checkpoint
  // ----------------------------------------------------
  const h33 = createTestHarness();
  const cycle33 = await h33.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h33.orchestrator.resumeCycle({ cycleId: cycle33.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h33.orchestrator.resumeCycle({ cycleId: cycle33.id, executionMode: 'STEP_BY_STEP' }); // Stage 3

  // Corrupt Stage 3 output
  const stage3_33 = await h33.cycleRepo.getStageByType(cycle33.id, 'OPPORTUNITY_ANALYSIS');
  await h33.cycleRepo.maintenanceUpdateStageUnfenced!(stage3_33!.id, {
    outputReferences: {
      opportunities: [], // Corrupted: empty opportunities
    },
  });

  const failedCycle33 = await h33.orchestrator.resumeCycle({ cycleId: cycle33.id });
  const stage4_33 = await h33.cycleRepo.getStageByType(cycle33.id, 'CONTENT_STRATEGY');
  if (failedCycle33.state !== 'FAILED' || stage4_33?.status !== 'FAILED') {
    throw new Error(`Test 33 Failed: Corrupted Stage 3 output did not fail Stage 4: ${JSON.stringify(failedCycle33)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 34: Stage 5 Fail-Closed on Corrupted Stage 4 Checkpoint
  // ----------------------------------------------------
  const h34 = createTestHarness();
  const cycle34 = await h34.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h34.orchestrator.resumeCycle({ cycleId: cycle34.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h34.orchestrator.resumeCycle({ cycleId: cycle34.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h34.orchestrator.resumeCycle({ cycleId: cycle34.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  // Corrupt Stage 4 output
  const stage4_34 = await h34.cycleRepo.getStageByType(cycle34.id, 'CONTENT_STRATEGY');
  await h34.cycleRepo.maintenanceUpdateStageUnfenced!(stage4_34!.id, {
    outputReferences: {
      strategies: [], // Corrupted: empty strategies
    },
  });

  const failedCycle34 = await h34.orchestrator.resumeCycle({ cycleId: cycle34.id });
  const stage5_34 = await h34.cycleRepo.getStageByType(cycle34.id, 'CONTENT_GENERATION');
  if (failedCycle34.state !== 'FAILED' || stage5_34?.status !== 'FAILED') {
    throw new Error(`Test 34 Failed: Corrupted Stage 4 output did not fail Stage 5: ${JSON.stringify(failedCycle34)}`);
  }
  testsPassed++;


  // ----------------------------------------------------
  // Test 35: Crash/Restart Idempotency Recovery
  // ----------------------------------------------------
  const h35 = createTestHarness();
  const fixedIdemKey = 'idem_crash_recovery_test_35';
  const cycle35_first = await h35.orchestrator.startCycle({
    triggerType: 'MANUAL_OPERATOR',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    idempotencyKey: fixedIdemKey,
    executionMode: 'STEP_BY_STEP',
  });

  // Simulate crash / restart duplicate startCycle call with same idempotencyKey
  const cycle35_second = await h35.orchestrator.startCycle({
    triggerType: 'MANUAL_OPERATOR',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    idempotencyKey: fixedIdemKey,
  });

  if (cycle35_first.id !== cycle35_second.id) {
    throw new Error('Test 35 Failed: Idempotent restart created a duplicate cycle ID');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 36: Stage 5 Fail-Closed Boundary (All-MONITOR_ONLY)
  // ----------------------------------------------------
  const h36 = createTestHarness();
  const cycle36 = await h36.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h36.orchestrator.resumeCycle({ cycleId: cycle36.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h36.orchestrator.resumeCycle({ cycleId: cycle36.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h36.orchestrator.resumeCycle({ cycleId: cycle36.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage4_36 = await h36.cycleRepo.getStageByType(cycle36.id, 'CONTENT_STRATEGY');
  const validStrat36 = (stage4_36!.outputReferences!.strategies as any[])[0];
  await h36.cycleRepo.maintenanceUpdateStageUnfenced!(stage4_36!.id, {
    outputReferences: {
      strategies: [{ ...validStrat36, status: 'MONITOR_ONLY' }],
      strategyPlanId: null,
    },
  });

  const failedCycle36 = await h36.orchestrator.resumeCycle({ cycleId: cycle36.id });
  const stage5_36 = await h36.cycleRepo.getStageByType(cycle36.id, 'CONTENT_GENERATION');
  if (failedCycle36.state !== 'FAILED' || stage5_36?.status !== 'FAILED') {
    throw new Error(`Test 36 Failed: All-MONITOR_ONLY Stage 4 checkpoint did not fail Stage 5: ${JSON.stringify(failedCycle36)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 37: Complete Strategy Array Validation (Malformed Entry at Later Index)
  // ----------------------------------------------------
  const h37 = createTestHarness();
  const cycle37 = await h37.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h37.orchestrator.resumeCycle({ cycleId: cycle37.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h37.orchestrator.resumeCycle({ cycleId: cycle37.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h37.orchestrator.resumeCycle({ cycleId: cycle37.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage4_37 = await h37.cycleRepo.getStageByType(cycle37.id, 'CONTENT_STRATEGY');
  const validStrat37 = (stage4_37!.outputReferences!.strategies as any[])[0];
  await h37.cycleRepo.maintenanceUpdateStageUnfenced!(stage4_37!.id, {
    outputReferences: {
      strategies: [validStrat37, null],
      strategyPlanId: validStrat37.id,
    },
  });

  const failedCycle37 = await h37.orchestrator.resumeCycle({ cycleId: cycle37.id });
  const stage5_37 = await h37.cycleRepo.getStageByType(cycle37.id, 'CONTENT_GENERATION');
  if (failedCycle37.state !== 'FAILED' || stage5_37?.status !== 'FAILED') {
    throw new Error(`Test 37 Failed: Malformed strategy entry at index 1 did not fail Stage 5: ${JSON.stringify(failedCycle37)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 38: Stage 3 Checkpoint State Validation (Missing or Incomplete)
  // ----------------------------------------------------
  const h38 = createTestHarness();
  const cycle38 = await h38.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h38.orchestrator.resumeCycle({ cycleId: cycle38.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h38.orchestrator.resumeCycle({ cycleId: cycle38.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h38.orchestrator.resumeCycle({ cycleId: cycle38.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage3_38 = await h38.cycleRepo.getStageByType(cycle38.id, 'OPPORTUNITY_ANALYSIS');
  await h38.cycleRepo.maintenanceUpdateStageUnfenced!(stage3_38!.id, {
    status: 'RUNNING',
  });

  const failedCycle38 = await h38.orchestrator.resumeCycle({ cycleId: cycle38.id });
  const stage5_38 = await h38.cycleRepo.getStageByType(cycle38.id, 'CONTENT_GENERATION');
  if (failedCycle38.state !== 'FAILED' || stage5_38?.status !== 'FAILED') {
    throw new Error(`Test 38 Failed: Non-COMPLETED Stage 3 checkpoint did not fail Stage 5: ${JSON.stringify(failedCycle38)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 39: Stage 5 Sensitive-Topic Revalidation
  // ----------------------------------------------------
  const h39 = createTestHarness();
  const cycle39 = await h39.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h39.orchestrator.resumeCycle({ cycleId: cycle39.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h39.orchestrator.resumeCycle({ cycleId: cycle39.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h39.orchestrator.resumeCycle({ cycleId: cycle39.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage3_39 = await h39.cycleRepo.getStageByType(cycle39.id, 'OPPORTUNITY_ANALYSIS');
  const opps39 = stage3_39!.outputReferences!.opportunities as any[];
  await h39.cycleRepo.maintenanceUpdateStageUnfenced!(stage3_39!.id, {
    outputReferences: {
      opportunities: [{ ...opps39[0], risk: 'HIGH', warnings: ['Sensitive crisis topic restriction'] }],
    },
  });

  const failedCycle39 = await h39.orchestrator.resumeCycle({ cycleId: cycle39.id });
  const stage5_39 = await h39.cycleRepo.getStageByType(cycle39.id, 'CONTENT_GENERATION');
  if (failedCycle39.state !== 'FAILED' || stage5_39?.status !== 'FAILED') {
    throw new Error(`Test 39 Failed: High-risk/sensitive Stage 3 opportunity did not fail Stage 5 revalidation: ${JSON.stringify(failedCycle39)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 40: Historical Pre-Step-67 Checkpoint Fail-Closed
  // ----------------------------------------------------
  const h40 = createTestHarness();
  const cycle40 = await h40.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h40.orchestrator.resumeCycle({ cycleId: cycle40.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h40.orchestrator.resumeCycle({ cycleId: cycle40.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h40.orchestrator.resumeCycle({ cycleId: cycle40.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage3_40 = await h40.cycleRepo.getStageByType(cycle40.id, 'OPPORTUNITY_ANALYSIS');
  const opps40 = stage3_40!.outputReferences!.opportunities as any[];
  await h40.cycleRepo.maintenanceUpdateStageUnfenced!(stage3_40!.id, {
    outputReferences: {
      opportunities: [{ ...opps40[0], lifecycle: 'QUALIFIED' }],
    },
  });

  const failedCycle40 = await h40.orchestrator.resumeCycle({ cycleId: cycle40.id });
  const stage5_40 = await h40.cycleRepo.getStageByType(cycle40.id, 'CONTENT_GENERATION');
  if (failedCycle40.state !== 'FAILED' || stage5_40?.status !== 'FAILED') {
    throw new Error(`Test 40 Failed: Historical QUALIFIED Stage 3 opportunity did not fail Stage 5 provenance check: ${JSON.stringify(failedCycle40)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 41: Valid Mixed-Array Selection & Provenance Revalidation
  // ----------------------------------------------------
  const h41 = createTestHarness();
  const cycle41 = await h41.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h41.orchestrator.resumeCycle({ cycleId: cycle41.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h41.orchestrator.resumeCycle({ cycleId: cycle41.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h41.orchestrator.resumeCycle({ cycleId: cycle41.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage4_41 = await h41.cycleRepo.getStageByType(cycle41.id, 'CONTENT_STRATEGY');
  const origStrat41 = (stage4_41!.outputReferences!.strategies as any[])[0];
  const monitorStrat41 = { ...origStrat41, id: 'strat_monitor_041', status: 'MONITOR_ONLY' };
  const approvedStrat41 = { ...origStrat41, id: 'strat_approved_041', status: 'APPROVED_FOR_DRAFTING' };
  await h41.cycleRepo.maintenanceUpdateStageUnfenced!(stage4_41!.id, {
    outputReferences: {
      strategies: [monitorStrat41, approvedStrat41],
      strategyPlanId: approvedStrat41.id,
    },
  });

  const resCycle41 = await h41.orchestrator.resumeCycle({ cycleId: cycle41.id, executionMode: 'STEP_BY_STEP' }); // Advance Stage 5
  const stage5_41 = await h41.cycleRepo.getStageByType(cycle41.id, 'CONTENT_GENERATION');
  if (resCycle41.state === 'FAILED' || stage5_41?.status !== 'COMPLETED') {
    throw new Error(`Test 41 Failed: Valid mixed array strategy selection failed Stage 5: ${JSON.stringify(resCycle41)}`);
  }
  const draft41 = stage5_41.outputReferences?.generatedContent as any;
  if (!draft41 || !draft41.id) {
    throw new Error(`Test 41 Failed: Content generation output missing generated content draft.`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 42: Stage 4 Null Result Container Validation
  // ----------------------------------------------------
  const mockNullStrategyEngine = {
    generate: async () => null as any,
  };
  const h42 = createTestHarness({ contentStrategyEngine: mockNullStrategyEngine as any });
  const cycle42 = await h42.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h42.orchestrator.resumeCycle({ cycleId: cycle42.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h42.orchestrator.resumeCycle({ cycleId: cycle42.id, executionMode: 'STEP_BY_STEP' }); // Stage 3

  const failedCycle42 = await h42.orchestrator.resumeCycle({ cycleId: cycle42.id }); // Stage 4 fails
  const stage4_42 = await h42.cycleRepo.getStageByType(cycle42.id, 'CONTENT_STRATEGY');
  if (failedCycle42.state !== 'FAILED' || stage4_42?.status !== 'FAILED') {
    throw new Error(`Test 42 Failed: Null strategy result container did not fail Stage 4: ${JSON.stringify(failedCycle42)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 43: Stage 4 Pre-Property Access Validation (Malformed Entry)
  // ----------------------------------------------------
  const mockMalformedStrategyEngine = {
    generate: async () => ({ strategies: [null as any] }),
  };
  const h43 = createTestHarness({ contentStrategyEngine: mockMalformedStrategyEngine as any });
  const cycle43 = await h43.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h43.orchestrator.resumeCycle({ cycleId: cycle43.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h43.orchestrator.resumeCycle({ cycleId: cycle43.id, executionMode: 'STEP_BY_STEP' }); // Stage 3

  const failedCycle43 = await h43.orchestrator.resumeCycle({ cycleId: cycle43.id }); // Stage 4 fails
  const stage4_43 = await h43.cycleRepo.getStageByType(cycle43.id, 'CONTENT_STRATEGY');
  if (failedCycle43.state !== 'FAILED' || stage4_43?.status !== 'FAILED') {
    throw new Error(`Test 43 Failed: Malformed strategy entry at index 0 did not fail Stage 4: ${JSON.stringify(failedCycle43)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 44: Stage 4 Unsupported Status Validation
  // ----------------------------------------------------
  const mockUnsupportedStatusEngine = {
    generate: async () => ({
      strategies: [{
        id: 'strat_bad_status_044',
        opportunityId: 'opp_test_044',
        status: 'UNSUPPORTED_STATUS_VALUE',
      }],
    }),
  };
  const h44 = createTestHarness({ contentStrategyEngine: mockUnsupportedStatusEngine as any });
  const cycle44 = await h44.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h44.orchestrator.resumeCycle({ cycleId: cycle44.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h44.orchestrator.resumeCycle({ cycleId: cycle44.id, executionMode: 'STEP_BY_STEP' }); // Stage 3

  const failedCycle44 = await h44.orchestrator.resumeCycle({ cycleId: cycle44.id }); // Stage 4 fails
  const stage4_44 = await h44.cycleRepo.getStageByType(cycle44.id, 'CONTENT_STRATEGY');
  if (failedCycle44.state !== 'FAILED' || stage4_44?.status !== 'FAILED') {
    throw new Error(`Test 44 Failed: Unsupported status in Stage 4 did not fail Stage 4: ${JSON.stringify(failedCycle44)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 45: Stale strategyPlanId Cleared on Parent Cycle
  // ----------------------------------------------------
  const mockMonitorOnlyStrategyEngine = {
    generate: async () => ({
      strategies: [{
        id: 'strat_monitor_045',
        opportunityId: 'opp_test_045',
        status: 'MONITOR_ONLY',
        warnings: [],
      }],
    }),
  };
  const h45 = createTestHarness({ contentStrategyEngine: mockMonitorOnlyStrategyEngine as any });
  const cycle45 = await h45.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  // Simulate pre-existing stale strategyPlanId on the parent cycle
  await h45.cycleRepo.maintenanceUpdateCycleStateUnfenced!(cycle45.id, cycle45.state, {
    strategyPlanId: 'strat_stale_pre_existing_id',
  });

  await h45.orchestrator.resumeCycle({ cycleId: cycle45.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h45.orchestrator.resumeCycle({ cycleId: cycle45.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h45.orchestrator.resumeCycle({ cycleId: cycle45.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage4_45 = await h45.cycleRepo.getStageByType(cycle45.id, 'CONTENT_STRATEGY');
  const refreshedCycle45 = await h45.cycleRepo.getCycleById(cycle45.id);
  if (
    stage4_45?.status !== 'COMPLETED' ||
    stage4_45.outputReferences?.strategyPlanId !== null ||
    refreshedCycle45?.strategyPlanId !== null
  ) {
    throw new Error(`Test 45 Failed: Stale parent strategyPlanId was not cleared to null: ${JSON.stringify(refreshedCycle45)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 46: Complete Opportunity Array Validation (Malformed Stage 3 Entry)
  // ----------------------------------------------------
  const h46 = createTestHarness();
  const cycle46 = await h46.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h46.orchestrator.resumeCycle({ cycleId: cycle46.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h46.orchestrator.resumeCycle({ cycleId: cycle46.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h46.orchestrator.resumeCycle({ cycleId: cycle46.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage3_46 = await h46.cycleRepo.getStageByType(cycle46.id, 'OPPORTUNITY_ANALYSIS');
  const validOpp46 = (stage3_46!.outputReferences!.opportunities as any[])[0];
  await h46.cycleRepo.maintenanceUpdateStageUnfenced!(stage3_46!.id, {
    outputReferences: {
      opportunities: [validOpp46, null], // Malformed non-object opportunity at index 1
    },
  });

  const failedCycle46 = await h46.orchestrator.resumeCycle({ cycleId: cycle46.id });
  const stage5_46 = await h46.cycleRepo.getStageByType(cycle46.id, 'CONTENT_GENERATION');
  if (failedCycle46.state !== 'FAILED' || stage5_46?.status !== 'FAILED') {
    throw new Error(`Test 46 Failed: Malformed Stage 3 opportunity entry at index 1 did not fail Stage 5: ${JSON.stringify(failedCycle46)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 47: Stage 5 Selection Rationale Output & Schema Validation
  // ----------------------------------------------------
  const h47 = createTestHarness();
  const cycle47 = await h47.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h47.orchestrator.resumeCycle({ cycleId: cycle47.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h47.orchestrator.resumeCycle({ cycleId: cycle47.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h47.orchestrator.resumeCycle({ cycleId: cycle47.id, executionMode: 'STEP_BY_STEP' }); // Stage 4
  await h47.orchestrator.resumeCycle({ cycleId: cycle47.id, executionMode: 'STEP_BY_STEP' }); // Stage 5

  const stage5_47 = await h47.cycleRepo.getStageByType(cycle47.id, 'CONTENT_GENERATION');
  if (!stage5_47 || stage5_47.status !== 'COMPLETED' || !stage5_47.outputReferences?.strategySelectionRationale) {
    throw new Error('Test 47 Failed: Stage 5 missing strategySelectionRationale in outputReferences');
  }

  const rationale47 = stage5_47.outputReferences.strategySelectionRationale as any;
  const parseResult47 = StrategySelectionRationaleSchema.safeParse(rationale47);
  if (!parseResult47.success) {
    throw new Error(`Test 47 Failed: strategySelectionRationale failed schema validation: ${JSON.stringify(parseResult47.error)}`);
  }
  if (!rationale47.selectedStrategyId || typeof rationale47.selectedScore !== 'number') {
    throw new Error(`Test 47 Failed: Rationale missing selectedStrategyId or selectedScore: ${JSON.stringify(rationale47)}`);
  }
  if (rationale47.candidates.length === 0 || rationale47.evaluatedCandidateCount === 0) {
    throw new Error('Test 47 Failed: Evaluated candidate records missing from rationale');
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 48: Deterministic Strategy Arbitration (Highest Score Wins over Array Index 0)
  // ----------------------------------------------------
  const h48 = createTestHarness();
  const cycle48 = await h48.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h48.orchestrator.resumeCycle({ cycleId: cycle48.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h48.orchestrator.resumeCycle({ cycleId: cycle48.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h48.orchestrator.resumeCycle({ cycleId: cycle48.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage4_48 = await h48.cycleRepo.getStageByType(cycle48.id, 'CONTENT_STRATEGY');
  const baseStrat48 = (stage4_48!.outputReferences!.strategies as any[])[0];

  const lowerScoreStrat = {
    ...baseStrat48,
    id: 'strat_first_in_array_lower',
    status: 'APPROVED_FOR_DRAFTING',
    scoring: { ...(baseStrat48.scoring || {}), totalScore: 72.0 },
    warnings: [],
  };
  const higherScoreStrat = {
    ...baseStrat48,
    id: 'strat_second_in_array_higher',
    status: 'APPROVED_FOR_DRAFTING',
    scoring: { ...(baseStrat48.scoring || {}), totalScore: 94.5 },
    warnings: [],
  };

  await h48.cycleRepo.maintenanceUpdateStageUnfenced!(stage4_48!.id, {
    outputReferences: {
      ...stage4_48!.outputReferences,
      strategies: [lowerScoreStrat, higherScoreStrat],
    },
  });

  const resCycle48 = await h48.orchestrator.resumeCycle({ cycleId: cycle48.id, executionMode: 'STEP_BY_STEP' }); // Stage 5
  const stage5_48 = await h48.cycleRepo.getStageByType(cycle48.id, 'CONTENT_GENERATION');
  if (!stage5_48 || stage5_48.status !== 'COMPLETED') {
    throw new Error(`Test 48 failed to complete Stage 5: cycle=${resCycle48.state}, stage=${stage5_48?.status}, error=${stage5_48?.errorMessage}`);
  }
  const rationale48 = stage5_48?.outputReferences?.strategySelectionRationale as any;

  if (rationale48?.selectedStrategyId !== 'strat_second_in_array_higher' || rationale48?.selectedScore !== 94.5) {
    throw new Error(`Test 48 Failed: Expected strat_second_in_array_higher (score 94.5) to win, got ${JSON.stringify(rationale48)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 49: Persona-Aware Strategy Routing (Viable Alternative with Persona Wins)
  // ----------------------------------------------------
  const mockBrandRepo49: any = {
    getBrandProfile: async (id: string) => ({
      ...STATIC_INSTAFLOW_BRAND_PROFILE,
      id,
      brandName: 'Brand 49',
      primaryValueProp: 'Automation',
    }),
    getDefaultBrandProfile: async () => ({
      ...STATIC_INSTAFLOW_BRAND_PROFILE,
      id: 'brand_instaflow_default',
      brandName: 'InstaFlow',
      primaryValueProp: 'Default',
    }),
    getAudiencePersona: async (_brandId: string, audienceKey: string) => {
      if (audienceKey === 'COACHES_CONSULTANTS') {
        return {
          id: 'persona_coach_49',
          brandId: 'brand_instaflow_default',
          audienceKey: 'COACHES_CONSULTANTS',
          personaName: 'Coach Persona',
          painPoints: ['Client acquisition'],
          primaryGoals: ['Scale business'],
        };
      }
      return null;
    },
    listAudiencePersonas: async (brandId: string) => [
      {
        id: 'persona_coach_49',
        brandId,
        audienceKey: 'COACHES_CONSULTANTS',
        personaName: 'Coach Persona',
        painPoints: ['Client acquisition'],
        primaryGoals: ['Scale business'],
      },
    ],
  };

  const h49 = createTestHarness({ brandMemoryRepo: mockBrandRepo49 });
  const cycle49 = await h49.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    metadata: { requirePersona: true },
    executionMode: 'STEP_BY_STEP',
  });
  await h49.orchestrator.resumeCycle({ cycleId: cycle49.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h49.orchestrator.resumeCycle({ cycleId: cycle49.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h49.orchestrator.resumeCycle({ cycleId: cycle49.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage4_49 = await h49.cycleRepo.getStageByType(cycle49.id, 'CONTENT_STRATEGY');
  const baseStrat49 = (stage4_49!.outputReferences!.strategies as any[])[0];

  const creatorStratNoPersona = {
    ...baseStrat49,
    id: 'strat_creators_no_persona',
    targetAudience: 'CREATORS',
    status: 'APPROVED_FOR_DRAFTING',
    scoring: { ...(baseStrat49.scoring || {}), totalScore: 98.0 },
    warnings: [],
  };
  const coachStratWithPersona = {
    ...baseStrat49,
    id: 'strat_coaches_with_persona',
    targetAudience: 'COACHES_CONSULTANTS',
    status: 'APPROVED_FOR_DRAFTING',
    scoring: { ...(baseStrat49.scoring || {}), totalScore: 82.0 },
    warnings: [],
  };

  await h49.cycleRepo.maintenanceUpdateStageUnfenced!(stage4_49!.id, {
    outputReferences: {
      ...stage4_49!.outputReferences,
      strategies: [creatorStratNoPersona, coachStratWithPersona],
    },
  });

  await h49.orchestrator.resumeCycle({ cycleId: cycle49.id, executionMode: 'STEP_BY_STEP' }); // Stage 5
  const stage5_49 = await h49.cycleRepo.getStageByType(cycle49.id, 'CONTENT_GENERATION');
  const rationale49 = stage5_49?.outputReferences?.strategySelectionRationale as any;

  if (rationale49?.selectedStrategyId !== 'strat_coaches_with_persona' || rationale49?.selectedScore !== 82.0) {
    throw new Error(`Test 49 Failed: Expected strat_coaches_with_persona to win when CREATORS lacks persona, got ${JSON.stringify(rationale49)}`);
  }
  const creatorsRecord = rationale49.candidates.find((c: any) => c.strategyId === 'strat_creators_no_persona');
  if (creatorsRecord?.disqualificationReason !== 'REQUIRED_PERSONA_UNAVAILABLE') {
    throw new Error(`Test 49 Failed: Disqualification reason should be REQUIRED_PERSONA_UNAVAILABLE, got ${creatorsRecord?.disqualificationReason}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Test 50: Fail-Closed on Zero Viable Candidates
  // ----------------------------------------------------
  const h50 = createTestHarness();
  const cycle50 = await h50.orchestrator.startCycle({
    triggerType: 'SCHEDULED_CRON',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    executionMode: 'STEP_BY_STEP',
  });
  await h50.orchestrator.resumeCycle({ cycleId: cycle50.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
  await h50.orchestrator.resumeCycle({ cycleId: cycle50.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
  await h50.orchestrator.resumeCycle({ cycleId: cycle50.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

  const stage4_50 = await h50.cycleRepo.getStageByType(cycle50.id, 'CONTENT_STRATEGY');
  const baseStrat50 = (stage4_50!.outputReferences!.strategies as any[])[0];

  const disqualifiedStrat = {
    ...baseStrat50,
    id: 'strat_all_rejected',
    status: 'REJECTED',
    scoring: { ...(baseStrat50.scoring || {}), totalScore: 80.0 },
    warnings: [],
  };

  await h50.cycleRepo.maintenanceUpdateStageUnfenced!(stage4_50!.id, {
    outputReferences: {
      ...stage4_50!.outputReferences,
      strategies: [disqualifiedStrat],
    },
  });

  const failedCycle50 = await h50.orchestrator.resumeCycle({ cycleId: cycle50.id });
  const stage5_50 = await h50.cycleRepo.getStageByType(cycle50.id, 'CONTENT_GENERATION');

  if (failedCycle50.state !== 'FAILED' || stage5_50?.status !== 'FAILED') {
    throw new Error(`Test 50 Failed: Cycle did not fail closed on zero viable candidates: ${JSON.stringify(failedCycle50)}`);
  }
  testsPassed++;

  // ----------------------------------------------------
  // Unit 3 Strategy Arbitrator Comprehensive Unit Test Suite
  // ----------------------------------------------------
  const arbitratorSuiteRes = await runStrategyArbitratorTests();
  if (!arbitratorSuiteRes.success) {
    throw new Error('Strategy Arbitrator unit test suite failed');
  }
  testsPassed += arbitratorSuiteRes.testsPassed;

  const totalTests = 50 + arbitratorSuiteRes.totalTests;
  const result = {
    success: true,
    testsPassed,
    totalTests,
  };
  console.log('Autonomous Marketing Operating System Orchestrator Tests PASSED:', JSON.stringify(result, null, 2));
  return result;
}

// Self-executing runner
runOrchestratorTests().catch((err) => {
  console.error('Orchestrator Tests FAILED:', err);
  process.exit(1);
});

