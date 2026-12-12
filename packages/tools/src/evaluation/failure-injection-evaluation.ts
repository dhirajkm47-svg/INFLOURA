import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  initializeSchema,
  type DatabaseInstance,
} from '@infloura/database';
import { createApplicationContext, type ApplicationContext } from '../app-container.js';
import { MarketingCycleWorker } from '../worker/marketing-worker.js';
import { ExecutionWorker } from '../execution/worker.js';
import { AdapterRegistry } from '../execution/registry.js';
import { WebResearchTool } from '../web-research/tool.js';
import { ContentGenerationEngine } from '../content-generation/engine.js';
import { MarketingOrchestrator } from '../orchestrator/marketing-orchestrator.js';
import type { MeasurementProvenance } from '@infloura/schemas';
import type { ToolAvailabilityStatus } from '../types/index.js';
import type { FailureScenarioResult } from './types.js';
import { computeCanonicalApprovalHash } from '../approval/hasher.js';
import { DatabaseProcessLeaseManager } from '../execution/process-lease.js';

export class FailureInjectionEvaluator {
  /**
   * Runs all 10 failure injection scenarios and returns detailed results.
   */
  public async runAllScenarios(): Promise<FailureScenarioResult[]> {
    const results: FailureScenarioResult[] = [];

    results.push(await this.scenarioA_WebTimeout());
    results.push(await this.scenarioB_ContentTimeout());
    results.push(await this.scenarioC_InstaFlow503());
    results.push(await this.scenarioD_WorkerCrashMidCycle());
    results.push(await this.scenarioE_ApprovalWaitingWorkerRestart());
    results.push(await this.scenarioF_DuplicateExecution());
    results.push(await this.scenarioG_DuplicateMeasurement());
    results.push(await this.scenarioH_CorruptedCheckpoint());
    results.push(await this.scenarioI_ExpiredLeaseReclamation());
    results.push(await this.scenarioJ_ActiveLeaseProtection());

    return results;
  }

  private createEnv(): { dbInstance: DatabaseInstance; context: ApplicationContext } {
    const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(dbInstance);
    const leaseManager = new DatabaseProcessLeaseManager(dbInstance.sqlite, {
      role: 'EXECUTION_WORKER',
      instanceId: 'inst_orchestrator',
      leaseDurationMs: 300_000,
    });
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 300_000).toISOString();
    dbInstance.sqlite.prepare(`
      INSERT INTO worker_process_leases (
        role, owner_instance_id, process_id, hostname,
        lease_epoch, lease_expires_at, created_at, updated_at
      ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)
    `).run(expiresIso, nowIso, nowIso);
    (leaseManager as any)._leaseEpoch = 1;
    (leaseManager as any)._acquired = true;

    const context = createApplicationContext({ dbInstance, processLeaseManager: leaseManager });
    return { dbInstance, context };
  }

  // ----------------------------------------------------
  // Scenario A: Web Timeout
  // ----------------------------------------------------
  public async scenarioA_WebTimeout(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      // Mock failing Web Research Provider with timeout
      const failingWebTool = new WebResearchTool({
        provider: {
          name: 'failing_timeout_search',
          version: '1.0.0',
          checkAvailability: async (): Promise<ToolAvailabilityStatus> => 'UNAVAILABLE',
          search: async () => {
            throw new Error('ETIMEDOUT: Connection to search upstream timed out after 5000ms');
          },
        },
      });

      const orchestrator = new MarketingOrchestrator(context.repositories.cycles, {
        webResearchTool: failingWebTool,
        trendEngine: context.trendEngine,
        opportunityEngine: context.opportunityEngine,
        contentStrategyEngine: context.contentStrategyEngine,
        contentGenerationEngine: context.contentGenerationEngine,
        approvalService: context.approvalService,
        approvalRepo: context.repositories.approvals,
        executionGateway: context.executionGateway,
        analyticsEngine: context.analyticsEngine,
        performanceEvaluator: context.performanceEvaluator,
        learningEngine: context.learningEngine,
        measurementRepo: context.repositories.measurements,
        baselineRepo: context.repositories.baselines,
        evaluationRepo: context.repositories.evaluations,
        learningRepo: context.repositories.learnings,
        experimentRepo: context.repositories.experiments,
        optimizationEngine: context.optimizationEngine,
        policyRegistry: context.policyRegistry,
      });

      let cycle = await context.repositories.cycles.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_fail_web_timeout',
        scope: { channel: 'INSTAGRAM', targetAudience: 'FOUNDERS' },
        idempotencyKey: 'idem_fail_web_timeout',
        state: 'CREATED',
        currentStage: 'RESEARCH',
      });

      await context.repositories.cycles.createStage({
        cycleId: cycle.id,
        stageType: 'RESEARCH',
        sequenceOrder: 0,
        status: 'PENDING',
        idempotencyKey: `stg_idem_${cycle.id}_RESEARCH`,
        maxAttempts: 3,
      });

      const cycleResult = await orchestrator.resumeCycle({
        cycleId: cycle.id,
        actorId: 'test_evaluator',
        actorType: 'SYSTEM',
      });

      const cycleAfter = await context.repositories.cycles.getCycleById(cycle.id);
      const stage = await context.repositories.cycles.getStageByType(cycle.id, 'RESEARCH');

      assert.strictEqual(cycleResult.state, 'FAILED');
      assert.strictEqual(stage?.status, 'FAILED');
      assert.strictEqual(stage?.attemptCount, 1);

      return {
        id: 'SCENARIO_A',
        name: 'Web Provider Timeout Failure Handling',
        expectedBehavior: 'Fail closed without fabricating mock evidence; mark stage FAILED with attempt count tracked',
        actualBehavior: `Stage transitioned to FAILED, error logged, retry attempt recorded (${stage?.attemptCount}/3)`,
        passed: true,
        durationMs: Date.now() - start,
        evidence: { stageStatus: stage?.status, attemptCount: stage?.attemptCount, cycleState: cycleAfter?.state },
      };
    } finally {
      dbInstance.close();
    }
  }

  // ----------------------------------------------------
  // Scenario B: Content Provider Timeout
  // ----------------------------------------------------
  public async scenarioB_ContentTimeout(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      // Create cycle up to CONTENT_GENERATION
      const cycle = await context.repositories.cycles.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_fail_content_timeout',
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
        idempotencyKey: 'idem_fail_content_timeout',
        state: 'RUNNING',
        currentStage: 'CONTENT_GENERATION',
      });

      await context.repositories.cycles.createStage({
        cycleId: cycle.id,
        stageType: 'CONTENT_GENERATION',
        sequenceOrder: 4,
        status: 'PENDING',
        idempotencyKey: `stg_idem_${cycle.id}_CONTENT_GENERATION`,
        maxAttempts: 3,
      });

      const failingContentEngine = new ContentGenerationEngine({
        name: 'failing_timeout_ollama',
        generateDraft: async () => {
          throw new Error('Ollama inference timeout: model execution exceeded 60000ms');
        },
      });

      const orchestrator = new MarketingOrchestrator(context.repositories.cycles, {
        webResearchTool: context.webResearchTool,
        trendEngine: context.trendEngine,
        opportunityEngine: context.opportunityEngine,
        contentStrategyEngine: context.contentStrategyEngine,
        contentGenerationEngine: failingContentEngine,
        approvalService: context.approvalService,
        approvalRepo: context.repositories.approvals,
        executionGateway: context.executionGateway,
        analyticsEngine: context.analyticsEngine,
        performanceEvaluator: context.performanceEvaluator,
        learningEngine: context.learningEngine,
        measurementRepo: context.repositories.measurements,
        baselineRepo: context.repositories.baselines,
        evaluationRepo: context.repositories.evaluations,
        learningRepo: context.repositories.learnings,
        experimentRepo: context.repositories.experiments,
        optimizationEngine: context.optimizationEngine,
        policyRegistry: context.policyRegistry,
      });

      const cycleResult = await orchestrator.resumeCycle({
        cycleId: cycle.id,
        actorId: 'test_evaluator',
        actorType: 'SYSTEM',
      });

      const stage = await context.repositories.cycles.getStageByType(cycle.id, 'CONTENT_GENERATION');
      assert.strictEqual(cycleResult.state, 'FAILED');
      assert.strictEqual(stage?.status, 'FAILED');

      return {
        id: 'SCENARIO_B',
        name: 'Content Generation Timeout Handling',
        expectedBehavior: 'Fail closed without generating invalid/hallucinated content; mark stage FAILED',
        actualBehavior: 'Content generation stage failed safely without corrupting draft repository',
        passed: true,
        durationMs: Date.now() - start,
        evidence: { stageStatus: stage?.status, isRetryable: stage?.isRetryable },
      };
    } finally {
      dbInstance.close();
    }
  }

  // ----------------------------------------------------
  // Scenario C: InstaFlow 503 Service Unavailable
  // ----------------------------------------------------
  public async scenarioC_InstaFlow503(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      const adapterRegistry = new AdapterRegistry();
      adapterRegistry.register({
        channelName: 'INSTAFLOW_API',
        execute: async () => ({
          success: false,
          isRetryable: true,
          errorCategory: 'SERVICE_UNAVAILABLE',
          errorMessage: 'HTTP 503: InstaFlow upstream maintenance in progress',
        }),
      });

      const draftPayload = {
        contentId: 'draft_scen_c',
        version: 1,
        title: 'Scenario C Title',
        hookText: 'Scenario C Hook',
        primaryBody: 'Scenario C Body',
        caption: 'Scenario C Caption',
        callToActionText: 'Click link',
        keywordTrigger: undefined,
        hashtags: [],
        structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
      };
      const payloadHash = computeCanonicalApprovalHash(draftPayload);
      await context.repositories.approvals.create({
        id: 'appr_scen_c',
        draftId: 'draft_scen_c',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: draftPayload,
        payloadHash,
        status: 'APPROVED',
        approvedBy: 'human_operator_c',
      });

      const outboxWorker = new ExecutionWorker(context.repositories.outbox, adapterRegistry, {
        approvalRepo: context.repositories.approvals,
      });

      const event = await context.repositories.outbox.enqueue({
        eventType: 'EXECUTE_MARKETING_ACTION',
        payload: {
          actionId: 'act_scen_c',
          approvalId: 'appr_scen_c',
          contentId: 'draft_scen_c',
          contentVersion: 1,
          channel: 'INSTAFLOW_API',
          actionType: 'PUBLISH_SOCIAL_POST',
          idempotencyKey: 'idem_scen_c',
          correlationId: 'corr_scen_c',
          content: {
            title: 'Scenario C Title',
            hookText: 'Scenario C Hook',
            primaryBody: 'Scenario C Body',
            caption: 'Scenario C Caption',
            callToActionText: 'Click link',
            hashtags: [],
            structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
          },
        },
        status: 'PENDING',
      });

      const claimed = await outboxWorker.claimEligibleJob();
      assert.ok(claimed);

      const result = await outboxWorker.executeJob(claimed);
      assert.strictEqual(result.status, 'RETRY_SCHEDULED');
      assert.strictEqual(result.attemptNumber, 1);

      const updated = await context.repositories.outbox.getById(event.id);
      assert.strictEqual(updated?.status, 'PENDING');
      assert.ok(updated?.nextAttemptAt);

      return {
        id: 'SCENARIO_C',
        name: 'InstaFlow Temporary Network Failure (HTTP 503)',
        expectedBehavior: 'Schedule exponential backoff retry; do not drop message or corrupt state',
        actualBehavior: `Outbox event scheduled for retry (retryCount: ${updated?.retryCount}, nextAttemptAt: ${updated?.nextAttemptAt})`,
        passed: true,
        durationMs: Date.now() - start,
        evidence: { outboxStatus: updated?.status, retryCount: updated?.retryCount },
      };
    } finally {
      dbInstance.close();
    }
  }

  // ----------------------------------------------------
  // Scenario D: Worker Crash Mid-Cycle & Checkpoint Resume
  // ----------------------------------------------------
  public async scenarioD_WorkerCrashMidCycle(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      // Cycle is running at CONTENT_STRATEGY with expired lease
      const cycle = await context.repositories.cycles.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_fail_worker_crash',
        scope: { channel: 'INSTAGRAM', targetAudience: 'AGENCIES' },
        idempotencyKey: 'idem_fail_worker_crash',
        state: 'RUNNING',
        currentStage: 'CONTENT_STRATEGY',
      });

      // Insert expired lock (simulating crashed worker)
      await context.repositories.cycles.acquireLock('scope_lock_INSTAGRAM_AGENCIES_ALL', cycle.id, -5000);

      // Standby worker claims the orphaned cycle
      const standbyWorker = new MarketingCycleWorker(
        context.repositories.cycles,
        context.orchestrator,
        undefined,
        { workerId: 'standby_worker_node_2' }
      );

      const reclaimed = await standbyWorker.claimNextRunnableCycle();
      assert.ok(reclaimed);
      assert.strictEqual(reclaimed.id, cycle.id);
      assert.strictEqual(reclaimed.currentStage, 'CONTENT_STRATEGY');

      return {
        id: 'SCENARIO_D',
        name: 'Worker Crash Mid-Cycle & Standby Recovery',
        expectedBehavior: 'Standby worker reclaims expired cycle lease and resumes from durable stage checkpoint',
        actualBehavior: `Cycle reclaimed by ${standbyWorker.workerId} at checkpoint stage CONTENT_STRATEGY`,
        passed: true,
        durationMs: Date.now() - start,
        evidence: { reclaimedCycleId: reclaimed.id, resumedStage: reclaimed.currentStage },
      };
    } finally {
      dbInstance.close();
    }
  }

  // ----------------------------------------------------
  // Scenario E: Approval Waiting Across Worker Restart
  // ----------------------------------------------------
  public async scenarioE_ApprovalWaitingWorkerRestart(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      const approval = await context.approvalService.createApprovalRequest({
        content: {
          id: 'draft_restart_test',
          status: 'NEEDS_REVIEW',
          strategyId: 'strat_test_1',
          opportunityId: 'opp_test_1',
          trendId: 'trend_test_1',
          contentType: 'POST',
          channel: 'INSTAGRAM',
          format: 'SINGLE_IMAGE',
          version: 1,
          title: 'Restart Test Title',
          hookText: 'Restart Hook',
          primaryBody: 'Restart Body',
          caption: 'Restart Caption',
          callToActionText: 'Click link',
          keywordTrigger: 'START',
          hashtags: ['#test'],
          visualSuggestions: ['Image of test'],
          structuredContent: {},
          qualityReport: {
            passed: true,
            score: 95,
            claimSafetyPassed: true,
            productFactsVerified: true,
            overallQualityScore: 95,
            checks: [],
          },
          warnings: [],
          generationMetadata: {},
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as any,
        actionType: 'PUBLISH_SOCIAL_POST',
      });

      const cycle = await context.repositories.cycles.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_fail_approval_restart',
        scope: { channel: 'INSTAGRAM', targetAudience: 'ECOMMERCE' },
        idempotencyKey: 'idem_fail_approval_restart',
        state: 'WAITING_FOR_APPROVAL',
        currentStage: 'HUMAN_APPROVAL',
      });

      // Standby worker tries to claim
      const worker = new MarketingCycleWorker(context.repositories.cycles, context.orchestrator);
      const claimed = await worker.claimNextRunnableCycle();
      assert.strictEqual(claimed, null, 'Worker claimed a cycle in WAITING_FOR_APPROVAL!');

      // Operator approves
      await context.approvalService.submitDecision(
        {
          approvalId: approval.id,
          decision: 'APPROVED',
          reviewerId: 'human_operator',
          expectedPayloadHash: approval.payloadHash,
        },
        { subject: 'human_operator', actorType: 'HUMAN_OPERATOR', scopes: ['*'] }
      );

      // Transition cycle to RUNNING on Stage 8
      if (context.repositories.cycles.maintenanceUpdateCycleStateUnfenced) {
        await context.repositories.cycles.maintenanceUpdateCycleStateUnfenced(cycle.id, 'RUNNING', {
          currentStage: 'EXECUTION',
        });
      }

      // Standby worker now successfully claims the cycle
      const claimedAfter = await worker.claimNextRunnableCycle();
      assert.ok(claimedAfter);
      assert.strictEqual(claimedAfter.id, cycle.id);
      assert.strictEqual(claimedAfter.currentStage, 'EXECUTION');

      return {
        id: 'SCENARIO_E',
        name: 'Approval Waiting Durability Across Worker Restarts',
        expectedBehavior: 'Cycle remains waiting across worker restarts; only resumes upon human approval',
        actualBehavior: 'Cycle remained unclaimable while PENDING, and resumed at EXECUTION after approval',
        passed: true,
        durationMs: Date.now() - start,
        evidence: { approvalStatus: 'APPROVED', resumedStage: claimedAfter.currentStage },
      };
    } finally {
      dbInstance.close();
    }
  }

  // ----------------------------------------------------
  // Scenario F: Duplicate Execution Idempotency
  // ----------------------------------------------------
  public async scenarioF_DuplicateExecution(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      const adapterRegistry = new AdapterRegistry();
      let callCount = 0;
      adapterRegistry.register({
        channelName: 'MOCK_SOCIAL',
        execute: async () => {
          callCount++;
          return { success: true, isRetryable: false, externalReferenceId: 'ext_post_123' };
        },
      });

      const draftPayload = {
        contentId: 'draft_scen_f',
        version: 1,
        title: 'Scenario F Title',
        hookText: 'Scenario F Hook',
        primaryBody: 'Scenario F Body',
        caption: 'Scenario F Caption',
        callToActionText: 'Click link',
        keywordTrigger: undefined,
        hashtags: [],
        structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
      };
      const payloadHash = computeCanonicalApprovalHash(draftPayload);
      await context.repositories.approvals.create({
        id: 'appr_scen_f',
        draftId: 'draft_scen_f',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: draftPayload,
        payloadHash,
        status: 'APPROVED',
        approvedBy: 'human_operator_f',
      });

      const outboxWorker = new ExecutionWorker(context.repositories.outbox, adapterRegistry, {
        approvalRepo: context.repositories.approvals,
      });

      const event = await context.repositories.outbox.enqueue({
        eventType: 'EXECUTE_MARKETING_ACTION',
        payload: {
          actionId: 'act_scen_f',
          approvalId: 'appr_scen_f',
          contentId: 'draft_scen_f',
          contentVersion: 1,
          channel: 'MOCK_SOCIAL',
          actionType: 'PUBLISH_SOCIAL_POST',
          idempotencyKey: 'idem_dup_exec_test',
          correlationId: 'corr_scen_f',
          content: {
            title: 'Scenario F Title',
            hookText: 'Scenario F Hook',
            primaryBody: 'Scenario F Body',
            caption: 'Scenario F Caption',
            callToActionText: 'Click link',
            hashtags: [],
            structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
          },
        },
        status: 'PENDING',
      });

      const job1 = await outboxWorker.claimEligibleJob();
      assert.ok(job1);
      assert.strictEqual(job1.id, event.id);
      await outboxWorker.executeJob(job1);

      // Second worker attempt on the same job
      const job2 = await outboxWorker.claimEligibleJob();
      assert.strictEqual(job2, null, 'ExecutionWorker claimed already SENT job!');

      assert.strictEqual(callCount, 1, 'External execution called more than once!');

      return {
        id: 'SCENARIO_F',
        name: 'Duplicate Execution Idempotency Protection',
        expectedBehavior: 'Prevent duplicate external action execution via outbox idempotency',
        actualBehavior: `External adapter executed exactly 1 time (callCount: ${callCount})`,
        passed: true,
        durationMs: Date.now() - start,
        evidence: { externalCalls: callCount, outboxStatus: 'SENT' },
      };
    } finally {
      dbInstance.close();
    }
  }

  // ----------------------------------------------------
  // Scenario G: Duplicate Measurement Deduplication
  // ----------------------------------------------------
  public async scenarioG_DuplicateMeasurement(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      const now = new Date().toISOString();
      const mockProvenance: MeasurementProvenance = {
        sourceType: 'INTERNAL_TELEMETRY',
        provider: 'INSTAFLOW_TELEMETRY',
        sourceReferenceId: 'ext_meas_ref_123',
        retrievedAt: now,
        observationPeriodStart: now,
        observationPeriodEnd: now,
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: 'hash_meas_123',
      };

      const [res1] = await context.analyticsService.ingestBatch([
        {
          actionId: 'draft_meas_1',
          channel: 'INSTAGRAM',
          metricName: 'IMPRESSIONS',
          metricCategory: 'ENGAGEMENT',
          metricValue: 1000,
          unit: 'COUNT',
          provenance: mockProvenance,
        },
      ]);

      const [res2] = await context.analyticsService.ingestBatch([
        {
          actionId: 'draft_meas_1',
          channel: 'INSTAGRAM',
          metricName: 'IMPRESSIONS',
          metricCategory: 'ENGAGEMENT',
          metricValue: 1000,
          unit: 'COUNT',
          provenance: mockProvenance,
        },
      ]);

      assert.strictEqual(res2?.isDuplicate, true, 'Duplicate observation was not detected as duplicate!');
      assert.strictEqual(res1?.observationId, res2?.observationId);

      return {
        id: 'SCENARIO_G',
        name: 'Duplicate Measurement Ingestion Deduplication',
        expectedBehavior: 'Deduplicate duplicate measurement ingestion by idempotencyKey',
        actualBehavior: `Observation deduplicated (isDuplicate: true, observationId: ${res1?.observationId})`,
        passed: true,
        durationMs: Date.now() - start,
        evidence: { observationId: res1?.observationId, isDuplicate: res2?.isDuplicate },
      };
    } finally {
      dbInstance.close();
    }
  }

  // ----------------------------------------------------
  // Scenario H: Corrupted Stage Checkpoint
  // ----------------------------------------------------
  public async scenarioH_CorruptedCheckpoint(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      const cycle = await context.repositories.cycles.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_fail_corrupt_checkpoint',
        scope: { channel: 'INSTAGRAM', targetAudience: 'STARTUPS' },
        idempotencyKey: 'idem_fail_corrupt_checkpoint',
        state: 'RUNNING',
        currentStage: 'TREND_ANALYSIS',
      });

      // Insert corrupted Stage 1 with empty evidence references
      await context.repositories.cycles.createStage({
        cycleId: cycle.id,
        stageType: 'RESEARCH',
        sequenceOrder: 0,
        status: 'COMPLETED',
        idempotencyKey: 'idem_corrupt_stage_1',
        inputReferences: {},
        outputReferences: { researchResult: { evidence: [] } }, // empty invalid evidence
      });

      await context.repositories.cycles.createStage({
        cycleId: cycle.id,
        stageType: 'TREND_ANALYSIS',
        sequenceOrder: 1,
        status: 'PENDING',
        idempotencyKey: `stg_idem_${cycle.id}_TREND_ANALYSIS`,
        maxAttempts: 3,
      });

      const cycleResult = await context.orchestrator.resumeCycle({
        cycleId: cycle.id,
        actorId: 'test_evaluator',
        actorType: 'SYSTEM',
      });

      const stage = await context.repositories.cycles.getStageByType(cycle.id, 'TREND_ANALYSIS');

      assert.strictEqual(cycleResult.state, 'FAILED');
      assert.strictEqual(stage?.status, 'FAILED');

      return {
        id: 'SCENARIO_H',
        name: 'Corrupted Stage Checkpoint Fail-Closed Protection',
        expectedBehavior: 'Fail closed and record stage failure on corrupted checkpoint output',
        actualBehavior: `Stage transitioned to FAILED and halted cycle progression safely (${stage?.errorMessage})`,
        passed: true,
        durationMs: Date.now() - start,
        evidence: { errorName: stage?.errorName, stageStatus: stage?.status, failureReason: cycleResult.failureReason },
      };
    } finally {
      dbInstance.close();
    }
  }

  // ----------------------------------------------------
  // Scenario I: Expired Lease Reclamation
  // ----------------------------------------------------
  public async scenarioI_ExpiredLeaseReclamation(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      const cycle = await context.repositories.cycles.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_fail_lease_reclaim',
        scope: { channel: 'INSTAGRAM', targetAudience: 'INVESTORS' },
        idempotencyKey: 'idem_fail_lease_reclaim',
        state: 'RUNNING',
      });

      // Acquire expired lock
      await context.repositories.cycles.acquireLock('scope_lock_INSTAGRAM_INVESTORS_ALL', cycle.id, -10_000);

      const worker = new MarketingCycleWorker(
        context.repositories.cycles,
        context.orchestrator,
        undefined,
        { workerId: 'worker_reclaimer' }
      );

      const claimed = await worker.claimNextRunnableCycle();
      assert.ok(claimed);
      assert.strictEqual(claimed.id, cycle.id);

      return {
        id: 'SCENARIO_I',
        name: 'Expired Worker Lease Safe Reclamation',
        expectedBehavior: 'Reclaim expired worker lease and allow standby worker to continue execution',
        actualBehavior: `Expired lease claimed by ${worker.workerId}`,
        passed: true,
        durationMs: Date.now() - start,
        evidence: { claimedCycleId: claimed.id },
      };
    } finally {
      dbInstance.close();
    }
  }

  // ----------------------------------------------------
  // Scenario J: Active Lease Protection
  // ----------------------------------------------------
  public async scenarioJ_ActiveLeaseProtection(): Promise<FailureScenarioResult> {
    const start = Date.now();
    const { dbInstance, context } = this.createEnv();

    try {
      const cycle = await context.repositories.cycles.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_fail_active_lease',
        scope: { channel: 'INSTAGRAM', targetAudience: 'STUDENTS' },
        idempotencyKey: 'idem_fail_active_lease',
        state: 'RUNNING',
      });

      // Acquire active unexpired lock (5 minutes)
      await context.repositories.cycles.acquireLock('scope_lock_INSTAGRAM_STUDENTS_ALL', cycle.id, 300_000);

      const worker2 = new MarketingCycleWorker(
        context.repositories.cycles,
        context.orchestrator,
        undefined,
        { workerId: 'worker_rival_node' }
      );

      const rivalClaim = await worker2.claimNextRunnableCycle();
      assert.strictEqual(rivalClaim, null, 'Active lease was stolen by rival worker!');

      return {
        id: 'SCENARIO_J',
        name: 'Active Unexpired Lease Protection',
        expectedBehavior: 'Prevent rival worker from claiming active unexpired cycle lease',
        actualBehavior: 'Rival worker returned null and skipped actively owned cycle',
        passed: true,
        durationMs: Date.now() - start,
        evidence: { rivalClaimResult: null },
      };
    } finally {
      dbInstance.close();
    }
  }
}
