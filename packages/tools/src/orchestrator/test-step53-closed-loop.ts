import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteCycleRepository,
  SqliteOutboxRepository,
  SqliteApprovalRepository,
  SqliteMeasurementRepository,
  SqliteBaselineRepository,
  SqlitePerformanceEvaluationRepository,
  SqliteLearningRepository,
  SqliteExperimentRepository,
  SqliteOptimizationRepository,
  SqliteTelemetryObservationRepository,
} from '@infloura/database';
import { ExecutionGateway } from '../execution/gateway.js';
import { ExecutionWorker } from '../execution/worker.js';
import { AdapterRegistry } from '../execution/registry.js';
import { StageRunner } from './stage-runner.js';
import { AnalyticsEngine } from '../analytics/analytics-engine.js';
import { PerformanceEvaluator } from '../analytics/performance-evaluator.js';
import { LearningEngine } from '../analytics/learning-engine.js';
import { OptimizationEngine } from '../optimization/optimization-engine.js';
import { ApprovalService } from '../approval/service.js';
import { WebResearchTool } from '../web-research/tool.js';
import { MockWebResearchProvider } from '../web-research/mock-provider.js';
import { TrendIntelligenceEngine } from '../trend-intelligence/engine.js';
import { MarketingOpportunityEngine } from '../opportunity-engine/engine.js';
import { ContentStrategyEngine } from '../content-strategy/engine.js';
import { ContentGenerationEngine } from '../content-generation/engine.js';
import { MockContentGenerationProvider } from '../content-generation/mock-provider.js';
import { MockTelemetryObserverProvider } from '../observer/mock-provider.js';
import { TelemetryObserverWorker } from '../observer/worker.js';
import { computeCanonicalApprovalHash } from '../approval/hasher.js';
import { MarketingOrchestrator } from './marketing-orchestrator.js';
import { StageExecutionError } from './errors.js';
import type { IExecutionAdapter, AdapterExecutionOutput } from '../execution/adapter.interface.js';
import type { ExecutionContext } from '../execution/types.js';

/**
 * Step 53 Closed Loop & Longitudinal Evaluation Test Suite
 */
export async function runStep53ClosedLoopTests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 10;

  const client = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(client);

  try {
    const cycleRepo = new SqliteCycleRepository(client.db);
    const outboxRepo = new SqliteOutboxRepository(client);
    const approvalRepo = new SqliteApprovalRepository(client.db);
    const measurementRepo = new SqliteMeasurementRepository(client.db);
    const baselineRepo = new SqliteBaselineRepository(client.db);
    const evaluationRepo = new SqlitePerformanceEvaluationRepository(client.db);
    const learningRepo = new SqliteLearningRepository(client.db);
    const experimentRepo = new SqliteExperimentRepository(client.db);
    const policyRepo = new SqliteOptimizationRepository(client.db);
    const observationRepo = new SqliteTelemetryObservationRepository(client);

    const analyticsEngine = new AnalyticsEngine(measurementRepo, baselineRepo);
    const performanceEvaluator = new PerformanceEvaluator(
      measurementRepo,
      baselineRepo,
      evaluationRepo,
      experimentRepo
    );
    const learningEngine = new LearningEngine(learningRepo);
    const optimizationEngine = new OptimizationEngine(policyRepo, approvalRepo);
    const approvalService = new ApprovalService(approvalRepo);
    const executionGateway = new ExecutionGateway(approvalRepo, outboxRepo);

    // Mock Execution Adapter
    class MockChannelAdapter implements IExecutionAdapter {
      public readonly channelName = 'INSTAGRAM';
      public returnInvalidReceipt = false;
      public executionSuccess = true;
      public executeCalls = 0;

      async execute(context: ExecutionContext): Promise<AdapterExecutionOutput> {
        this.executeCalls++;
        if (!this.executionSuccess) {
          return {
            success: false,
            isRetryable: false,
            errorCategory: 'NETWORK_TIMEOUT',
            errorMessage: 'Network timeout during mock execution',
          };
        }
        if (this.returnInvalidReceipt) {
          // Success but missing externalReferenceId
          return {
            success: true,
            isRetryable: false,
            executedAt: new Date().toISOString(),
          };
        }
        return {
          success: true,
          externalReferenceId: `ig_media_${context.actionId}`,
          executedAt: new Date().toISOString(),
          isRetryable: false,
        };
      }
    }

    const adapter = new MockChannelAdapter();
    const adapterRegistry = new AdapterRegistry();
    adapterRegistry.register(adapter);

    const executionWorker = new ExecutionWorker(
      outboxRepo,
      adapterRegistry,
      {
        workerId: 'worker_exec_step53',
        observationRepo,
        approvalRepo,
        allowImmediateDevWindow: true,
      }
    );

    const stageRunner = new StageRunner({
      cycleRepo,
      webResearchTool: new WebResearchTool({ provider: new MockWebResearchProvider() }),
      trendEngine: new TrendIntelligenceEngine(),
      opportunityEngine: new MarketingOpportunityEngine(),
      contentStrategyEngine: new ContentStrategyEngine(),
      contentGenerationEngine: new ContentGenerationEngine(new MockContentGenerationProvider()),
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
      telemetryObservationRepo: observationRepo,
      outboxRepo,
      allowImmediateDevWindow: true,
    });

    // ----------------------------------------------------
    // Test 1: Stage 9 enters WAITING_FOR_DEPENDENCY while outbox is pending
    // ----------------------------------------------------
    // Create an approved action in outbox
    const contentPayload = {
      contentId: 'draft_53_1',
      version: 1,
      title: 'Post Title',
      hookText: 'Post Hook',
      primaryBody: 'Post Body',
      caption: 'Post Caption',
      callToActionText: 'Click here',
      keywordTrigger: undefined,
      structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
    };
    const payloadHash = computeCanonicalApprovalHash(contentPayload);

    const approval = await approvalRepo.create({
      draftId: 'draft_53_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: contentPayload,
      payloadHash,
      status: 'APPROVED',
      approvedBy: 'operator_human_53',
      approvedAt: new Date().toISOString(),
    });

    const enqueueResult = await executionGateway.enqueueAction({
      approvalId: approval.id,
      contentId: 'draft_53_1',
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      cycleId: 'cycle_53_1',
    });

    const initialCycle = await cycleRepo.createCycle({
      id: 'cycle_53_1',
      triggerType: 'MANUAL_OPERATOR',
      idempotencyKey: 'idem_cycle_53_1',
      correlationId: 'corr_cycle_53_1',
      scope: { channel: 'INSTAGRAM' },
    });

    await cycleRepo.createStage({
      cycleId: initialCycle.id,
      stageType: 'MEASUREMENT',
      sequenceOrder: 8,
      status: 'PENDING',
      idempotencyKey: `stg_${initialCycle.id}_MEASUREMENT`,
    });

    // Update cycle to Stage 9 with outboxMessageIds
    await cycleRepo.updateCycleState(initialCycle.id, 'RUNNING', {
      currentStage: 'MEASUREMENT',
      outboxMessageIds: [enqueueResult.actionId],
    });

    const cycleRecord = (await cycleRepo.getCycleById(initialCycle.id))!;
    const measurementStage = (await cycleRepo.getStageByType(initialCycle.id, 'MEASUREMENT'))!;

    const stage9WaitResult = await stageRunner.executeStage(cycleRecord, measurementStage);
    assert.strictEqual(stage9WaitResult.status, 'WAITING');
    assert.strictEqual(
      stage9WaitResult.cycleStateChange,
      'WAITING_FOR_DEPENDENCY',
      'Stage 9 must wait for outbox publication'
    );
    passed++;

    // -------------------------------------------------------------------------
    // Test 2: Invalid publication receipt is dead-lettered with zero observation schedules
    // -------------------------------------------------------------------------
    adapter.returnInvalidReceipt = true;
    const claimedInvalidJob = (await executionWorker.claimEligibleJob())!;
    assert.ok(claimedInvalidJob, 'ExecutionWorker should claim job');

    const execInvalidResult = await executionWorker.executeJob(claimedInvalidJob);
    assert.strictEqual(execInvalidResult.status, 'DEAD_LETTER');
    assert.strictEqual(execInvalidResult.errorCategory, 'INVALID_PUBLICATION_RECEIPT');

    const schedulesForDeadLetter = await observationRepo.getCheckpointsByActionId(enqueueResult.actionId);
    assert.strictEqual(
      schedulesForDeadLetter.length,
      0,
      'Zero observation schedules must be created on invalid publication receipt'
    );
    passed++;

    // -------------------------------------------------------------------------
    // Test 3: Confirmed success creates observation schedules (24H, 48H, 7D, IMMEDIATE_DEV)
    // -------------------------------------------------------------------------
    adapter.returnInvalidReceipt = false;
    // Re-enqueue a new valid action
    const contentPayload2 = {
      ...contentPayload,
      contentId: 'draft_53_valid',
    };
    const payloadHash2 = computeCanonicalApprovalHash(contentPayload2);
    const approval2 = await approvalRepo.create({
      draftId: 'draft_53_valid',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: contentPayload2,
      payloadHash: payloadHash2,
      status: 'APPROVED',
      approvedBy: 'operator_human_53',
      approvedAt: new Date().toISOString(),
    });
    const validCycle = await cycleRepo.createCycle({
      id: 'cycle_53_valid',
      triggerType: 'MANUAL_OPERATOR',
      idempotencyKey: 'idem_cycle_valid',
      correlationId: 'corr_cycle_valid',
      scope: { channel: 'INSTAGRAM' },
    });

    await cycleRepo.createStage({
      cycleId: validCycle.id,
      stageType: 'MEASUREMENT',
      sequenceOrder: 8,
      status: 'PENDING',
      idempotencyKey: `stg_${validCycle.id}_MEASUREMENT`,
    });

    const enqueue2 = await executionGateway.enqueueAction({
      approvalId: approval2.id,
      contentId: 'draft_53_valid',
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      cycleId: validCycle.id,
    });

    const claimedValid = (await executionWorker.claimEligibleJob())!;
    const validExecResult = await executionWorker.executeJob(claimedValid);
    assert.strictEqual(validExecResult.status, 'COMPLETED');
    assert.strictEqual(validExecResult.success, true);

    const createdSchedules = await observationRepo.getCheckpointsByActionId(enqueue2.actionId);
    assert.strictEqual(createdSchedules.length, 4, 'Must create IMMEDIATE_DEV, 24H, 48H, and 7D');
    const windows = createdSchedules.map((s) => s.checkpointWindow);
    assert.ok(windows.includes('IMMEDIATE_DEV'));
    assert.ok(windows.includes('24H'));
    assert.ok(windows.includes('48H'));
    assert.ok(windows.includes('7D'));
    passed++;

    // ----------------------------------------------------
    // Test 4: Stage 9 completes when gating checkpoint (IMMEDIATE_DEV) is completed
    // ----------------------------------------------------
    // Telemetry observer worker claims and completes IMMEDIATE_DEV
    const observerProvider = new MockTelemetryObserverProvider();
    const observerWorker = new TelemetryObserverWorker(
      observationRepo,
      analyticsEngine,
      observerProvider,
      { workerId: 'obs_worker_53' }
    );

    const obsTick = await observerWorker.runOnce();
    assert.strictEqual(obsTick.claimed, 1, 'Should claim IMMEDIATE_DEV (due immediately)');
    assert.strictEqual(obsTick.completed, 1);

    await cycleRepo.updateCycleState(validCycle.id, 'RUNNING', {
      currentStage: 'MEASUREMENT',
      outboxMessageIds: [enqueue2.actionId],
      generatedContentDraftIds: ['draft_53_valid'],
    });

    const measurementStage2 = (await cycleRepo.getStageByType(validCycle.id, 'MEASUREMENT'))!;
    const stage9Result = await stageRunner.executeStage(validCycle, measurementStage2);

    assert.strictEqual(stage9Result.status, 'COMPLETED');
    assert.strictEqual(stage9Result.nextStage, 'LEARNING');
    assert.ok(
      stage9Result.outputReferences.observationIds &&
        (stage9Result.outputReferences.observationIds as string[]).length > 0
    );
    passed++;

    // -------------------------------------------------------------------------
    // Test 5: Post-cycle checkpoints (48H, 7D) persist independently after cycle completion
    // -------------------------------------------------------------------------
    await cycleRepo.updateCycleState(validCycle.id, 'COMPLETED', {
      completedAt: new Date().toISOString(),
    });

    const postCycleSchedules = await observationRepo.getCheckpointsByActionId(enqueue2.actionId);
    assert.strictEqual(postCycleSchedules.length, 4, 'All 4 checkpoints must remain in DB');
    const pendingWindows = postCycleSchedules
      .filter((s) => s.status === 'SCHEDULED')
      .map((s) => s.checkpointWindow);
    assert.ok(pendingWindows.includes('24H'));
    assert.ok(pendingWindows.includes('48H'));
    assert.ok(pendingWindows.includes('7D'));
    passed++;

    // -------------------------------------------------------------------------
    // Test 6: Longitudinal Evaluation Heuristic (30pp Drop, Zero-Division, Monotonicity)
    // -------------------------------------------------------------------------
    // 6a: Valid 30 percentage point drop triggers candidate optimization feedback
    const dropEval = performanceEvaluator.evaluateLongitudinalDrop({
      actionId: 'act_long_1',
      channel: 'INSTAGRAM',
      cohortKey: 'INSTAGRAM::REELS::CREATORS',
      metricName: 'views',
      unit: 'COUNT',
      sourceReferenceId: 'media_long_1',
      baseline24H: 1000,
      observed24H: 1650, // +65.0% lift
      baselineLongitudinal: 2000,
      observedLongitudinal: 2600, // +30.0% lift
      windowLongitudinal: '7D',
      provenanceTier24H: 'AUTHORITATIVE_VERIFIED',
      provenanceTierLongitudinal: 'AUTHORITATIVE_VERIFIED',
    });
    assert.strictEqual(dropEval.isComparable, true);
    assert.strictEqual(dropEval.relativeLift24H, 65.0);
    assert.strictEqual(dropEval.relativeLiftLongitudinal, 30.0);
    assert.strictEqual(dropEval.deltaLift, 35.0, 'Delta lift must be 35.0 percentage points');
    assert.strictEqual(dropEval.triggerOptimizationFeedback, true, '35.0pp >= 30.0pp threshold triggers feedback');

    // 6b: Zero baseline division safety
    const zeroBaseEval = performanceEvaluator.evaluateLongitudinalDrop({
      actionId: 'act_long_2',
      channel: 'INSTAGRAM',
      cohortKey: 'INSTAGRAM::REELS::CREATORS',
      metricName: 'views',
      unit: 'COUNT',
      sourceReferenceId: 'media_long_2',
      baseline24H: 0,
      observed24H: 1000,
      baselineLongitudinal: 2000,
      observedLongitudinal: 2500,
      windowLongitudinal: '7D',
      provenanceTier24H: 'AUTHORITATIVE_VERIFIED',
      provenanceTierLongitudinal: 'AUTHORITATIVE_VERIFIED',
    });
    assert.strictEqual(zeroBaseEval.isComparable, false);
    assert.strictEqual(zeroBaseEval.relativeLift24H, null);
    assert.strictEqual(zeroBaseEval.triggerOptimizationFeedback, false);

    // 6c: Cumulative count monotonicity violation (later window count < 24h count)
    const nonMonotonicEval = performanceEvaluator.evaluateLongitudinalDrop({
      actionId: 'act_long_3',
      channel: 'INSTAGRAM',
      cohortKey: 'INSTAGRAM::REELS::CREATORS',
      metricName: 'views',
      unit: 'COUNT',
      sourceReferenceId: 'media_long_3',
      baseline24H: 1000,
      observed24H: 1500,
      baselineLongitudinal: 2000,
      observedLongitudinal: 1200, // Conflict: 1200 < 1500
      windowLongitudinal: '7D',
      provenanceTier24H: 'AUTHORITATIVE_VERIFIED',
      provenanceTierLongitudinal: 'AUTHORITATIVE_VERIFIED',
    });
    assert.strictEqual(nonMonotonicEval.isComparable, false);
    assert.ok(nonMonotonicEval.abortReason?.includes('CONFLICTING_OBSERVATION'));
    assert.strictEqual(nonMonotonicEval.triggerOptimizationFeedback, false);

    // 6d: Simulated/mock data quarantine (never triggers production optimization)
    const simulatedEval = performanceEvaluator.evaluateLongitudinalDrop({
      actionId: 'act_long_4',
      channel: 'INSTAGRAM',
      cohortKey: 'INSTAGRAM::REELS::CREATORS',
      metricName: 'views',
      unit: 'COUNT',
      sourceReferenceId: 'media_long_4',
      baseline24H: 1000,
      observed24H: 1800, // +80% lift
      baselineLongitudinal: 2000,
      observedLongitudinal: 2200, // +10% lift (delta = 70pp)
      windowLongitudinal: '7D',
      provenanceTier24H: 'UNVERIFIED_SELF_REPORTED', // Mock provenance!
      provenanceTierLongitudinal: 'UNVERIFIED_SELF_REPORTED',
      isSimulated: true,
    });
    assert.strictEqual(simulatedEval.isComparable, true);
    assert.strictEqual(simulatedEval.deltaLift, 70.0);
    assert.strictEqual(
      simulatedEval.triggerOptimizationFeedback,
      false,
      'Simulated data must be quarantined from triggering production optimization feedback'
    );
    passed++;

    // ----------------------------------------------------
    // Test 7: Finding F-1 — Crash Recovery and Missing Schedule Reconciliation
    // ----------------------------------------------------
    // 7a: Worker reconciliation without re-publishing
    const content7 = {
      contentId: 'draft_53_f1',
      version: 1,
      title: 'Crash Recovery Test Post',
      hookText: 'F-1 Hook',
      primaryBody: 'F-1 Body',
      caption: 'F-1 Caption',
      callToActionText: 'Click here',
      keywordTrigger: undefined,
      structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
    };
    const approval7 = await approvalRepo.create({
      draftId: 'draft_53_f1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: content7,
      payloadHash: computeCanonicalApprovalHash(content7),
      status: 'APPROVED',
      approvedBy: 'operator_human_53',
      approvedAt: new Date().toISOString(),
    });

    const cycle7 = await cycleRepo.createCycle({
      id: 'cycle_53_f1',
      triggerType: 'MANUAL_OPERATOR',
      idempotencyKey: 'idem_cycle_53_f1',
      correlationId: 'corr_cycle_53_f1',
      scope: { channel: 'INSTAGRAM' },
    });

    const enq7 = await executionGateway.enqueueAction({
      approvalId: approval7.id,
      contentId: 'draft_53_f1',
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      cycleId: cycle7.id,
    });

    // Simulate crash: outbox event reaches SENT with valid receipt, but schedules were not created
    const executedAt7 = new Date().toISOString();
    await outboxRepo.updateEvent(enq7.actionId, {
      status: 'SENT',
      nextAttemptAt: null,
      errorLog: null,
      payload: {
        actionId: enq7.actionId,
        idempotencyKey: `idem_act_${enq7.actionId}`,
        correlationId: 'corr_cycle_53_f1',
        channel: 'INSTAGRAM',
        cycleId: cycle7.id,
        actionType: 'PUBLISH_SOCIAL_POST',
        content: content7,
        lease: null,
        safeMetadata: {
          externalReferenceId: 'ig_media_f1_rec',
          executedAt: executedAt7,
        },
      } as any,
    });

    // Verify 0 schedules exist initially
    const initSchedules7 = await observationRepo.listSchedulesForAction(enq7.actionId);
    assert.strictEqual(initSchedules7.length, 0, 'No schedules should exist before reconciliation');

    const callsBeforeReconcile = adapter.executeCalls;
    const reconciledSchedules = await executionWorker.reconcileMissingSchedules(enq7.actionId);
    assert.strictEqual(reconciledSchedules.length, 4, 'Reconciled 4 schedules (IMMEDIATE_DEV, 24H, 48H, 7D)');
    assert.strictEqual(adapter.executeCalls, callsBeforeReconcile, 'Reconciliation must never call adapter execution again');

    // Idempotent second call
    const secondReconcile = await executionWorker.reconcileMissingSchedules(enq7.actionId);
    assert.strictEqual(secondReconcile.length, 4, 'Second reconciliation call is idempotent');

    // 7b: Stage 9 in-flight crash recovery
    const content7b = {
      contentId: 'draft_53_f1_b',
      version: 1,
      title: 'Crash Recovery Stage 9 Test Post',
      hookText: 'F-1 Stage 9 Hook',
      primaryBody: 'F-1 Stage 9 Body',
      caption: 'F-1 Stage 9 Caption',
      callToActionText: 'Click here',
      keywordTrigger: undefined,
      structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
    };
    const approval7b = await approvalRepo.create({
      draftId: 'draft_53_f1_b',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: content7b,
      payloadHash: computeCanonicalApprovalHash(content7b),
      status: 'APPROVED',
      approvedBy: 'operator_human_53',
      approvedAt: new Date().toISOString(),
    });

    const cycle7b = await cycleRepo.createCycle({
      id: 'cycle_53_f1_b',
      triggerType: 'MANUAL_OPERATOR',
      idempotencyKey: 'idem_cycle_53_f1_b',
      correlationId: 'corr_cycle_53_f1_b',
      scope: { channel: 'INSTAGRAM' },
    });

    const enq7b = await executionGateway.enqueueAction({
      approvalId: approval7b.id,
      contentId: 'draft_53_f1_b',
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      cycleId: cycle7b.id,
    });

    await outboxRepo.updateEvent(enq7b.actionId, {
      status: 'SENT',
      nextAttemptAt: null,
      errorLog: null,
      payload: {
        actionId: enq7b.actionId,
        idempotencyKey: `idem_act_${enq7b.actionId}`,
        correlationId: 'corr_cycle_53_f1_b',
        channel: 'INSTAGRAM',
        cycleId: cycle7b.id,
        actionType: 'PUBLISH_SOCIAL_POST',
        content: content7b,
        lease: null,
        safeMetadata: {
          externalReferenceId: 'ig_media_f1_stage9',
          executedAt: new Date().toISOString(),
        },
      } as any,
    });

    const stage7b = await cycleRepo.createStage({
      cycleId: cycle7b.id,
      stageType: 'MEASUREMENT',
      sequenceOrder: 8,
      status: 'RUNNING',
      idempotencyKey: `stg_${cycle7b.id}_MEASUREMENT`,
    });

    await cycleRepo.updateCycleState(cycle7b.id, 'RUNNING', {
      currentStage: 'MEASUREMENT',
      outboxMessageIds: [enq7b.actionId],
    });

    const cycleRecord7b = (await cycleRepo.getCycleById(cycle7b.id))!;
    const callsBeforeStage9 = adapter.executeCalls;
    const stage9RecoveryResult = await stageRunner.executeStage(cycleRecord7b, stage7b);
    assert.strictEqual(adapter.executeCalls, callsBeforeStage9, 'Stage 9 recovery must not republish to adapter');
    assert.strictEqual(stage9RecoveryResult.status, 'WAITING');
    assert.strictEqual(stage9RecoveryResult.cycleStateChange, 'WAITING_FOR_DEPENDENCY');

    const stage9RecoveredSchedules = await observationRepo.listSchedulesForAction(enq7b.actionId);
    assert.strictEqual(stage9RecoveredSchedules.length, 4, 'Stage 9 recovered exactly one set of schedules');

    // 7c: Corrupted publication metadata fails with explicit observable terminal error
    const cycle7c = await cycleRepo.createCycle({
      id: 'cycle_53_f1_c',
      triggerType: 'MANUAL_OPERATOR',
      idempotencyKey: 'idem_cycle_53_f1_c',
      correlationId: 'corr_cycle_53_f1_c',
      scope: { channel: 'INSTAGRAM' },
    });

    const enq7c = await outboxRepo.enqueue({
      id: 'act_corrupt_f1',
      eventType: 'EXECUTE_MARKETING_ACTION',
      payload: {
        actionId: 'act_corrupt_f1',
        idempotencyKey: 'idem_act_corrupt_f1',
        correlationId: 'corr_cycle_53_f1_c',
        channel: 'INSTAGRAM',
        cycleId: cycle7c.id,
        actionType: 'PUBLISH_SOCIAL_POST',
        content: content7,
        lease: null,
        safeMetadata: {}, // MISSING executedAt and externalReferenceId!
      } as any,
      status: 'SENT',
    });

    await assert.rejects(
      async () => executionWorker.reconcileMissingSchedules(enq7c.id),
      (err: any) => err.message.includes('missing verified publication receipt')
    );

    const stage7c = await cycleRepo.createStage({
      cycleId: cycle7c.id,
      stageType: 'MEASUREMENT',
      sequenceOrder: 8,
      status: 'RUNNING',
      idempotencyKey: `stg_${cycle7c.id}_MEASUREMENT`,
    });

    await cycleRepo.updateCycleState(cycle7c.id, 'RUNNING', {
      currentStage: 'MEASUREMENT',
      outboxMessageIds: [enq7c.id],
    });

    const cycleRecord7c = (await cycleRepo.getCycleById(cycle7c.id))!;
    await assert.rejects(
      async () => stageRunner.executeStage(cycleRecord7c, stage7c),
      (err: any) => err instanceof StageExecutionError && err.isRetryable === false
    );
    passed++;

    // ----------------------------------------------------
    // Test 8: Finding F-2 — checkpointWindow Validation & Gating Override
    // ----------------------------------------------------
    const cycle8 = await cycleRepo.createCycle({
      id: 'cycle_53_f2',
      triggerType: 'MANUAL_OPERATOR',
      idempotencyKey: 'idem_cycle_53_f2',
      correlationId: 'corr_cycle_53_f2',
      scope: { channel: 'INSTAGRAM' },
      metadata: { checkpointWindow: 'INVALID_10M' },
    });

    const stage8 = await cycleRepo.createStage({
      cycleId: cycle8.id,
      stageType: 'MEASUREMENT',
      sequenceOrder: 8,
      status: 'RUNNING',
      idempotencyKey: `stg_${cycle8.id}_MEASUREMENT`,
    });

    await cycleRepo.updateCycleState(cycle8.id, 'RUNNING', {
      currentStage: 'MEASUREMENT',
      outboxMessageIds: [enq7b.actionId],
    });

    const cycleRecord8Invalid = (await cycleRepo.getCycleById(cycle8.id))!;
    await assert.rejects(
      async () => stageRunner.executeStage(cycleRecord8Invalid, stage8),
      (err: any) => err instanceof StageExecutionError && err.message.includes('Unsupported checkpointWindow override')
    );

    // 8b: Valid 48H gating override
    await cycleRepo.updateCycleState(cycle8.id, 'RUNNING', { metadata: { checkpointWindow: '48H' } });
    const cycleRecord8_48H = (await cycleRepo.getCycleById(cycle8.id))!;

    // Find 24H and IMMEDIATE_DEV schedules for enq7b and mark them COMPLETED, but 48H is SCHEDULED
    client.sqlite.prepare(`
      UPDATE telemetry_observation_schedules
      SET status = 'COMPLETED', observation_ids = '["obs_test"]'
      WHERE action_id = ? AND checkpoint_window IN ('IMMEDIATE_DEV', '24H')
    `).run(enq7b.actionId);

    const res8_waiting = await stageRunner.executeStage(cycleRecord8_48H, stage8);
    assert.strictEqual(
      res8_waiting.status,
      'WAITING',
      'Stage 9 must wait for 48H checkpoint even when 24H is already COMPLETED'
    );
    assert.strictEqual(res8_waiting.cycleStateChange, 'WAITING_FOR_DEPENDENCY');

    // Now complete 48H schedule
    client.sqlite.prepare(`
      UPDATE telemetry_observation_schedules
      SET status = 'COMPLETED', observation_ids = '["obs_test_48_done"]'
      WHERE action_id = ? AND checkpoint_window = '48H'
    `).run(enq7b.actionId);

    const res8_completed = await stageRunner.executeStage(cycleRecord8_48H, stage8);
    assert.strictEqual(
      res8_completed.status,
      'COMPLETED',
      'Stage 9 must complete once specified 48H checkpoint completes'
    );
    passed++;

    // ----------------------------------------------------
    // Test 9: Finding F-3 — Scope Lock Release on WAITING_FOR_DEPENDENCY
    // ----------------------------------------------------
    const orchestratorScope = { targetAudience: 'COMMUNITY', channel: 'INSTAGRAM' };
    const lockKey9 = 'lock_scope_COMMUNITY_INSTAGRAM';

    const stageRunnerDeps = {
      webResearchTool: new WebResearchTool({ provider: new MockWebResearchProvider() }),
      trendEngine: new TrendIntelligenceEngine(),
      opportunityEngine: new MarketingOpportunityEngine(),
      contentStrategyEngine: new ContentStrategyEngine(),
      contentGenerationEngine: new ContentGenerationEngine(new MockContentGenerationProvider()),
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
      telemetryObservationRepo: observationRepo,
      outboxRepo,
      allowImmediateDevWindow: true,
    };

    const orchestrator = new MarketingOrchestrator(cycleRepo, stageRunnerDeps);

    // Create an action in outbox that is PENDING (so Stage 9 will return WAITING_FOR_DEPENDENCY)
    const content9 = {
      contentId: 'draft_53_f3',
      version: 1,
      title: 'Lock Release Test Post',
      hookText: 'F-3 Hook',
      primaryBody: 'F-3 Body',
      caption: 'F-3 Caption',
      callToActionText: 'Click here',
      keywordTrigger: undefined,
      structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
    };
    const approval9 = await approvalRepo.create({
      draftId: 'draft_53_f3',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: content9,
      payloadHash: computeCanonicalApprovalHash(content9),
      status: 'APPROVED',
      approvedBy: 'operator_human_53',
      approvedAt: new Date().toISOString(),
    });

    const cycle9 = await cycleRepo.createCycle({
      id: 'cycle_53_f3',
      triggerType: 'MANUAL_OPERATOR',
      idempotencyKey: 'idem_cycle_53_f3',
      correlationId: 'corr_cycle_53_f3',
      scope: orchestratorScope,
      state: 'WAITING_FOR_DEPENDENCY',
      currentStage: 'MEASUREMENT',
    });

    const enq9 = await executionGateway.enqueueAction({
      approvalId: approval9.id,
      contentId: 'draft_53_f3',
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      cycleId: cycle9.id,
    });

    await cycleRepo.updateCycleState(cycle9.id, 'WAITING_FOR_DEPENDENCY', {
      outboxMessageIds: [enq9.actionId],
    });

    await cycleRepo.createStage({
      cycleId: cycle9.id,
      stageType: 'MEASUREMENT',
      sequenceOrder: 8,
      status: 'PENDING',
      idempotencyKey: `stg_${cycle9.id}_MEASUREMENT`,
    });

    // Simulate active scope lock held by this in-flight cycle
    const lockAcquiredInitial = await cycleRepo.acquireLock(lockKey9, cycle9.idempotencyKey, 300000);
    assert.strictEqual(lockAcquiredInitial, true, 'Initial scope lock acquired for cycle9');

    // Resume cycle into Stage 9: outbox event is PENDING, so it will transition to WAITING_FOR_DEPENDENCY
    const resumedCycle9 = await orchestrator.resumeCycle({ cycleId: cycle9.id });
    assert.strictEqual(resumedCycle9.state, 'WAITING_FOR_DEPENDENCY');

    // Assert scope lock was immediately released!
    const lockAfterWaiting = await cycleRepo.getLock(lockKey9);
    assert.strictEqual(
      lockAfterWaiting,
      null,
      'Scope lock must be immediately released when cycle enters WAITING_FOR_DEPENDENCY'
    );

    // Another cycle on the exact same scope can immediately acquire the lock without TTL wait
    const acquiredByOther = await cycleRepo.acquireLock(lockKey9, 'other_cycle_f3_b', 300000);
    assert.strictEqual(
      acquiredByOther,
      true,
      'Subsequent cycle on same scope must acquire lock immediately without waiting for TTL expiration'
    );

    // Releasing the other lock cleanly
    await cycleRepo.releaseLock(lockKey9, 'other_cycle_f3_b');
    // Clean up enq9 so subsequent tests don't claim it
    await outboxRepo.updateEvent(enq9.actionId, { status: 'DEAD_LETTER' });
    passed++;

    // ----------------------------------------------------
    // Test 10: Finding F-4 — Production Environment Rejection of IMMEDIATE_DEV
    // ----------------------------------------------------
    const originalNodeEnv = process.env['NODE_ENV'];
    try {
      process.env['NODE_ENV'] = 'production';

      // 10a: ExecutionWorker in production never creates IMMEDIATE_DEV schedules
      const content10 = {
        contentId: 'draft_53_f4',
        version: 1,
        title: 'Production Dev Window Quarantine Post',
        hookText: 'F-4 Hook',
        primaryBody: 'F-4 Body',
        caption: 'F-4 Caption',
        callToActionText: 'Click here',
        keywordTrigger: undefined,
        structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
      };
      const approval10 = await approvalRepo.create({
        draftId: 'draft_53_f4',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: content10,
        payloadHash: computeCanonicalApprovalHash(content10),
        status: 'APPROVED',
        approvedBy: 'operator_human_53',
        approvedAt: new Date().toISOString(),
      });

      const cycle10 = await cycleRepo.createCycle({
        id: 'cycle_53_f4',
        triggerType: 'MANUAL_OPERATOR',
        idempotencyKey: 'idem_cycle_53_f4',
        correlationId: 'corr_cycle_53_f4',
        scope: { channel: 'INSTAGRAM' },
      });

      const enq10 = await executionGateway.enqueueAction({
        approvalId: approval10.id,
        contentId: 'draft_53_f4',
        contentVersion: 1,
        actionType: 'PUBLISH_SOCIAL_POST',
        channel: 'INSTAGRAM',
        cycleId: cycle10.id,
      });

      const claimed10 = await executionWorker.claimEligibleJob();
      assert.ok(claimed10, 'Job claimed');
      assert.strictEqual(claimed10.id, enq10.actionId, 'Claimed job must be enq10');
      await executionWorker.executeJob(claimed10);

      const prodSchedules = await observationRepo.listSchedulesForAction(enq10.actionId);
      assert.strictEqual(
        prodSchedules.some((s) => s.checkpointWindow === 'IMMEDIATE_DEV'),
        false,
        'IMMEDIATE_DEV checkpoint must NEVER be scheduled in production'
      );
      assert.deepStrictEqual(
        prodSchedules.map((s) => s.checkpointWindow).sort(),
        ['24H', '48H', '7D'].sort(),
        'Only standard windows 24H, 48H, 7D are scheduled in production'
      );

      // 10b: Stage 9 strictly rejects IMMEDIATE_DEV override in production
      await cycleRepo.updateCycleState(cycle10.id, 'RUNNING', { metadata: { checkpointWindow: 'IMMEDIATE_DEV' } });
      const stage10 = await cycleRepo.createStage({
        cycleId: cycle10.id,
        stageType: 'MEASUREMENT',
        sequenceOrder: 8,
        status: 'RUNNING',
        idempotencyKey: `stg_${cycle10.id}_MEASUREMENT`,
      });

      await cycleRepo.updateCycleState(cycle10.id, 'RUNNING', {
        currentStage: 'MEASUREMENT',
        outboxMessageIds: [enq10.actionId],
      });

      const prodCycleRecord = (await cycleRepo.getCycleById(cycle10.id))!;
      await assert.rejects(
        async () => stageRunner.executeStage(prodCycleRecord, stage10),
        (err: any) =>
          err instanceof StageExecutionError &&
          err.isRetryable === false &&
          err.message.includes('IMMEDIATE_DEV checkpoint window is forbidden when NODE_ENV=production')
      );
      passed++;
    } finally {
      process.env['NODE_ENV'] = originalNodeEnv;
    }

    return { passed, total };
  } finally {
    client.close();
  }
}
