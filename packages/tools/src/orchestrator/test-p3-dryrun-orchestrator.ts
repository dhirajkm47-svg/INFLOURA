import path from 'node:path';
import assert from 'node:assert/strict';
import {
  CampaignBriefSchema,
  DryRunExportArtifactSchema,
  normalizeDryRunExportArtifact,
  computeCanonicalApprovalHash,
  type CampaignBrief,
} from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteCycleRepository,
  SqliteContentDraftRepository,
  SqliteApprovalRepository,
  SqliteOutboxRepository,
  SqliteMeasurementRepository,
  SqliteBaselineRepository,
  SqlitePerformanceEvaluationRepository,
  SqliteLearningRepository,
  SqliteExperimentRepository,
  SqliteOptimizationRepository,
  ImmutableDraftError,
} from '@infloura/database';
import { MarketingOrchestrator, UnsupportedExecutionModeError } from './index.js';
import { ApprovalService } from '../approval/index.js';
import { ExecutionGateway } from '../execution/index.js';
import {
  AnalyticsEngine,
  PerformanceEvaluator,
  LearningEngine,
} from '../analytics/index.js';
import { OptimizationEngine, PolicyRegistry } from '../optimization/index.js';
import { WebResearchTool, MockWebResearchProvider } from '../web-research/index.js';
import { TrendIntelligenceEngine } from '../trend-intelligence/index.js';
import { MarketingOpportunityEngine } from '../opportunity-engine/index.js';
import { ContentStrategyEngine } from '../content-strategy/index.js';
import {
  ContentGenerationEngine,
  MockContentGenerationProvider,
} from '../content-generation/index.js';

function createDryRunBrief(): CampaignBrief {
  return CampaignBriefSchema.parse({
    businessName: 'StudioPulse Audio',
    productSummary: 'Compact USB-C creator condenser microphone with hardware gain monitoring.',
    targetAudience: 'Solo podcast hosts and YouTube educators',
    marketingObjective: 'Launch creator bundle across Instagram and LinkedIn',
    platforms: ['INSTAGRAM', 'LINKEDIN'],
    desiredFormats: ['SHORT_VIDEO_SCRIPT', 'POST'],
    brandVoice: 'Crisp, practical, zero hype',
    keyConstraints: ['No income promises', 'No unverified testimonials'],
  });
}

function buildOrchestratorHarness(testDbPath: string) {
  const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
  initializeSchema(dbInstance);

  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + 300_000).toISOString();
  dbInstance.sqlite
    .prepare(
      `INSERT INTO worker_process_leases (
        role, owner_instance_id, process_id, hostname,
        lease_epoch, lease_expires_at, created_at, updated_at
      ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)`
    )
    .run(expiresIso, nowIso, nowIso);

  const cycleRepo = new SqliteCycleRepository(dbInstance.db);
  const draftsRepo = new SqliteContentDraftRepository(dbInstance.db);
  const approvalRepo = new SqliteApprovalRepository(dbInstance.db);
  const outboxRepo = new SqliteOutboxRepository(dbInstance);
  const measurementRepo = new SqliteMeasurementRepository(dbInstance.db);
  const baselineRepo = new SqliteBaselineRepository(dbInstance.db);
  const evaluationRepo = new SqlitePerformanceEvaluationRepository(dbInstance.db);
  const learningRepo = new SqliteLearningRepository(dbInstance.db);
  const experimentRepo = new SqliteExperimentRepository(dbInstance.db);
  const optRepo = new SqliteOptimizationRepository(dbInstance.db);

  const approvalService = new ApprovalService(approvalRepo);
  const executionGateway = new ExecutionGateway(approvalRepo, outboxRepo);

  let enqueueCallCount = 0;
  const origEnqueue = executionGateway.enqueueAction.bind(executionGateway);
  executionGateway.enqueueAction = async (input) => {
    enqueueCallCount++;
    return origEnqueue(input);
  };

  const orchestrator = new MarketingOrchestrator(cycleRepo, {
    webResearchTool: new WebResearchTool({ provider: new MockWebResearchProvider() }),
    trendEngine: new TrendIntelligenceEngine(),
    opportunityEngine: new MarketingOpportunityEngine(),
    contentStrategyEngine: new ContentStrategyEngine(),
    contentGenerationEngine: new ContentGenerationEngine(new MockContentGenerationProvider()),
    approvalService,
    approvalRepo,
    executionGateway,
    analyticsEngine: new AnalyticsEngine(measurementRepo, baselineRepo),
    performanceEvaluator: new PerformanceEvaluator(
      measurementRepo,
      baselineRepo,
      evaluationRepo,
      experimentRepo
    ),
    learningEngine: new LearningEngine(learningRepo),
    measurementRepo,
    baselineRepo,
    evaluationRepo,
    learningRepo,
    experimentRepo,
    draftsRepo,
    optimizationEngine: new OptimizationEngine(optRepo, approvalRepo),
    policyRegistry: new PolicyRegistry(optRepo),
    outboxRepo,
  });

  return {
    dbInstance,
    cycleRepo,
    draftsRepo,
    approvalRepo,
    outboxRepo,
    approvalService,
    orchestrator,
    getEnqueueCallCount: () => enqueueCallCount,
    resetEnqueueCallCount: () => {
      enqueueCallCount = 0;
    },
  };
}

export async function runP3DryRunOrchestratorTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const testDir = path.resolve('./.infloura/test-p3-db');
  const testDbPath = path.join(testDir, `p3-dryrun-${Date.now()}.db`);
  const h = buildOrchestratorHarness(testDbPath);

  let testsPassed = 0;
  const totalTests = 11;

  try {
    // Test 1: CampaignBrief cycle defaults to DRY_RUN_EXPORT and isolates workspace lock
    const brief = createDryRunBrief();
    const cycle1 = await h.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: { channel: 'INSTAGRAM' },
      correlationId: 'corr_p3_orch_1',
      idempotencyKey: 'idem_p3_orch_1',
      brief,
      metadata: { workspaceId: 'ws_test_1' },
    });

    assert.equal(cycle1.metadata?.['executionMode'], 'DRY_RUN_EXPORT');
    assert.equal(cycle1.state, 'WAITING_FOR_APPROVAL');
    assert.equal(h.getEnqueueCallCount(), 0);
    testsPassed++;

    // Test 2: Generated multi-drafts & canonical hashes match persisted SQLite state
    assert.ok(cycle1.generatedContentDraftIds.length >= 2);
    assert.equal(cycle1.approvalRequestIds.length, cycle1.generatedContentDraftIds.length);
    for (const apprId of cycle1.approvalRequestIds) {
      const appr = await h.approvalRepo.getById(apprId);
      assert.ok(appr);
      assert.equal(appr.status, 'PENDING');
      const draft = await h.draftsRepo.getById(appr.draftId);
      assert.ok(draft);
      assert.equal(draft.payloadHash, appr.payloadHash);
    }
    testsPassed++;

    // Test 3: Partial approval keeps DRY_RUN_EXPORT cycle waiting without hitting execution/outbox
    const firstApprId = cycle1.approvalRequestIds[0]!;
    const firstAppr = (await h.approvalRepo.getById(firstApprId))!;
    await h.approvalService.submitDecision(
      {
        approvalId: firstAppr.id,
        decision: 'APPROVED',
        reviewerId: 'human_op_1',
        expectedPayloadHash: firstAppr.payloadHash,
        feedback: 'Approved first item',
      },
      { subject: 'human_op_1', actorType: 'HUMAN_OPERATOR', scopes: ['approvals:write'] }
    );
    await h.draftsRepo.updateStatus(firstAppr.draftId, 'APPROVED');

    const partialResumed = await h.orchestrator.resumeCycle({
      cycleId: cycle1.id,
      actorType: 'HUMAN_OPERATOR',
      actorId: 'human_op_1',
      reason: 'Check partial approval pause',
    });
    assert.equal(partialResumed.state, 'WAITING_FOR_APPROVAL');
    assert.equal(h.getEnqueueCallCount(), 0);
    testsPassed++;

    // Test 4: Atomic edit on second PENDING draft refreshes hash & records DRAFT_EDITED audit
    const secondApprId = cycle1.approvalRequestIds[1]!;
    const secondApprBefore = (await h.approvalRepo.getById(secondApprId))!;
    const secondDraftBefore = (await h.draftsRepo.getById(secondApprBefore.draftId))!;
    const prevHash = secondDraftBefore.payloadHash!;

    const editRes = await h.draftsRepo.editDraftAndSyncApprovalsAtomically!({
      draftId: secondDraftBefore.id,
      updates: {
        title: 'Updated StudioPulse Creator Workflow',
        body: 'Plug in via USB-C and dial your monitoring blend directly on the mic housing.',
        caption: 'Clean creator audio without complex interfaces.',
      },
      editedFields: ['title', 'body', 'caption'],
      editorSubject: 'human_op_1',
      computeHash: (merged, latestPayload) => {
        const ver = typeof latestPayload?.['version'] === 'number' ? latestPayload['version'] : 1;
        const newHash = computeCanonicalApprovalHash({
          contentId: merged.id,
          version: ver,
          title: merged.title ?? '',
          hookText: merged.hook.hookText,
          primaryBody: merged.body,
          caption: merged.caption ?? '',
          callToActionText: merged.callToAction ?? '',
          keywordTrigger:
            typeof latestPayload?.['keywordTrigger'] === 'string'
              ? latestPayload['keywordTrigger']
              : undefined,
          structuredContent: merged.structuredContent ?? {},
        });
        return {
          newHash,
          buildApprovalPayload: (existing) => ({
            ...existing,
            title: merged.title ?? '',
            hookText: merged.hook.hookText,
            primaryBody: merged.body,
            caption: merged.caption ?? '',
            callToActionText: merged.callToAction ?? '',
            structuredContent: merged.structuredContent ?? {},
          }),
        };
      },
    });

    assert.ok(editRes);
    assert.notEqual(editRes.draft.payloadHash, prevHash);
    assert.equal(editRes.updatedApprovals[0]!.payloadHash, editRes.draft.payloadHash);
    assert.equal(editRes.auditEntries[0]!.metadata?.['action'], 'DRAFT_EDITED');
    testsPassed++;

    // Test 5: SQLite SAVEPOINT rollback on failure leaves draft/approval/audit unchanged
    const hashBeforeFail = editRes.draft.payloadHash!;
    await assert.rejects(
      async () => {
        await h.draftsRepo.editDraftAndSyncApprovalsAtomically!({
          draftId: secondDraftBefore.id,
          updates: { title: 'Should Roll Back' },
          editedFields: ['title'],
          editorSubject: 'human_op_1',
          computeHash: () => ({
            newHash: '0'.repeat(64),
            buildApprovalPayload: (e) => e,
          }),
          beforeCommitHook: () => {
            throw new Error('Injected fault after write inside savepoint');
          },
        });
      },
      /Injected fault/
    );
    const afterRollbackDraft = await h.draftsRepo.getById(secondDraftBefore.id);
    const afterRollbackAppr = await h.approvalRepo.getById(secondApprId);
    const auditAfterRollback = await h.approvalRepo.getAuditHistory(secondApprId);
    assert.equal(afterRollbackDraft?.title, 'Updated StudioPulse Creator Workflow');
    assert.equal(afterRollbackDraft?.payloadHash, hashBeforeFail);
    assert.equal(afterRollbackAppr?.payloadHash, hashBeforeFail);
    assert.equal(auditAfterRollback.length, 1);
    testsPassed++;

    // Test 6: Editing an APPROVED draft fails with ImmutableDraftError
    await assert.rejects(
      async () => {
        await h.draftsRepo.editDraftAndSyncApprovalsAtomically!({
          draftId: firstAppr.draftId,
          updates: { title: 'Illegal Edit On Approved Draft' },
          editedFields: ['title'],
          editorSubject: 'human_op_1',
          computeHash: () => ({
            newHash: '1'.repeat(64),
            buildApprovalPayload: (e) => e,
          }),
        });
      },
      (err) => err instanceof ImmutableDraftError
    );
    testsPassed++;

    // Test 7: Approving remaining draft & resuming completes DRY_RUN_EXPORT cleanly with 0 outbox calls
    await h.approvalService.submitDecision(
      {
        approvalId: secondApprId,
        decision: 'APPROVED',
        reviewerId: 'human_op_1',
        expectedPayloadHash: hashBeforeFail,
        feedback: 'Approved edited draft',
      },
      { subject: 'human_op_1', actorType: 'HUMAN_OPERATOR', scopes: ['approvals:write'] }
    );

    const completed = await h.orchestrator.resumeCycle({
      cycleId: cycle1.id,
      actorType: 'HUMAN_OPERATOR',
      actorId: 'human_op_1',
      reason: 'Complete DRY_RUN_EXPORT campaign',
    });

    assert.equal(completed.state, 'COMPLETED');
    assert.equal(completed.outboxMessageIds.length, 0);
    assert.equal(h.getEnqueueCallCount(), 0);
    const outboxList = await h.outboxRepo.list();
    assert.equal(outboxList.length, 0);

    const execStage = await h.cycleRepo.getStageByType(cycle1.id, 'EXECUTION');
    const dryRun = execStage?.outputReferences?.['dryRunResult'] as any;
    assert.ok(dryRun);
    const parsedDryRun = DryRunExportArtifactSchema.parse(dryRun);
    assert.equal(parsedDryRun.mode, 'DRY_RUN_EXPORT');
    assert.equal(parsedDryRun.cycleId, cycle1.id);
    assert.equal(parsedDryRun.externalPublishingDisabled, true);
    assert.equal(parsedDryRun.outboxDispatched, false);
    assert.equal(parsedDryRun.publishedCount, 0);
    assert.equal(parsedDryRun.outboxEnqueuedCount, 0);
    assert.equal(parsedDryRun.approvedDraftCount, cycle1.approvalRequestIds.length);
    testsPassed++;

    // Test 8: Legacy cycle preserves normal outbox execution path (when campaignExecutionMode omitted / no brief)
    h.resetEnqueueCallCount();
    const legacyCycle = await h.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: { channel: 'INSTAGRAM' },
      correlationId: 'corr_p3_legacy_1',
      idempotencyKey: 'idem_p3_legacy_1',
      mockSimulations: { autoApproveHumanReview: true },
    });
    assert.equal(legacyCycle.state, 'WAITING_FOR_DEPENDENCY');
    assert.equal(h.getEnqueueCallCount(), 1);
    assert.equal(legacyCycle.outboxMessageIds.length, 1);
    testsPassed++;

    // Test 9 (P4.1 Defect A): Backward-compatible dryRunResult normalizer + invariant enforcement
    {
      const preP41Row = {
        mode: 'DRY_RUN_EXPORT',
        cycleId: cycle1.id,
        completedAt: new Date().toISOString(),
        publishedCount: 0,
        outboxEnqueuedCount: 0,
        approvedDraftCount: 1,
        exportedDrafts: [
          {
            approvalId: firstApprId,
            draftId: firstAppr.draftId,
            payloadHash: firstAppr.payloadHash,
            platform: 'INSTAGRAM',
            format: 'SHORT_VIDEO_SCRIPT',
            title: 'Legacy P3 Shape',
          },
        ],
      };
      const normalizedPre = normalizeDryRunExportArtifact(preP41Row);
      assert.ok(normalizedPre);
      assert.equal(normalizedPre.externalPublishingDisabled, true);
      assert.equal(normalizedPre.outboxDispatched, false);

      assert.throws(() => {
        normalizeDryRunExportArtifact({ ...preP41Row, publishedCount: 1 });
      });
      testsPassed++;
    }

    // Test 10 (P4.1 Defect B): Programmatic orchestrator rejects LIVE_OUTBOX on CampaignBrief cycles with 0 side effects
    {
      h.resetEnqueueCallCount();
      await assert.rejects(
        async () => {
          await h.orchestrator.startCycle({
            triggerType: 'MANUAL_OPERATOR',
            scope: { channel: 'INSTAGRAM' },
            correlationId: 'corr_p41_live_block',
            idempotencyKey: 'idem_p41_live_block',
            campaignExecutionMode: 'LIVE_OUTBOX',
            brief,
          });
        },
        (err) => err instanceof UnsupportedExecutionModeError
      );
      await assert.rejects(
        async () => {
          await h.orchestrator.startCycle({
            triggerType: 'MANUAL_OPERATOR',
            scope: { channel: 'INSTAGRAM' },
            correlationId: 'corr_p41_meta_live_block',
            idempotencyKey: 'idem_p41_meta_live_block',
            metadata: { executionMode: 'LIVE_OUTBOX' },
            brief,
          });
        },
        (err) => err instanceof UnsupportedExecutionModeError
      );
      assert.equal(await h.cycleRepo.getCycleByIdempotencyKey('idem_p41_live_block'), null);
      assert.equal(h.getEnqueueCallCount(), 0);
      testsPassed++;
    }

    // Test 11 (P4.1 Defect B): Explicit DRY_RUN_EXPORT on startCycle succeeds cleanly
    {
      h.resetEnqueueCallCount();
      const explicitCycle = await h.orchestrator.startCycle({
        triggerType: 'MANUAL_OPERATOR',
        scope: { channel: 'LINKEDIN' },
        correlationId: 'corr_p41_explicit_dry',
        idempotencyKey: 'idem_p41_explicit_dry',
        campaignExecutionMode: 'DRY_RUN_EXPORT',
        brief,
        metadata: { workspaceId: 'ws_explicit_test' },
      });
      assert.equal(explicitCycle.metadata?.['executionMode'], 'DRY_RUN_EXPORT');
      assert.equal(explicitCycle.state, 'WAITING_FOR_APPROVAL');
      assert.equal(h.getEnqueueCallCount(), 0);
      testsPassed++;
    }

    console.log('P3 Dry-Run Orchestrator Tests PASSED:', {
      success: true,
      testsPassed,
      totalTests,
    });
    return { success: true, testsPassed, totalTests };
  } finally {
    h.dbInstance.sqlite.close();
  }
}

if (
  import.meta.url.endsWith((process.argv[1] ?? '').replace(/\\/g, '/')) ||
  (process.argv[1] ?? '').endsWith('test-p3-dryrun-orchestrator.ts')
) {
  runP3DryRunOrchestratorTests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('P3 Dry-Run Orchestrator Tests FAILED:', err);
      process.exit(1);
    });
}
