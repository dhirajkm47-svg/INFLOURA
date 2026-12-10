import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseClient, initializeSchema } from './client.js';
import {
  SqliteRawSignalRepository,
  SqliteTrendRepository,
  SqliteOpportunityRepository,
  SqliteContentDraftRepository,
  SqliteApprovalRepository,
  SqliteOutboxRepository,
  SqliteCycleRepository,
  SqliteLearningRepository,
  SqliteMeasurementRepository,
  SqlitePerformanceEvaluationRepository,
  SqliteBaselineRepository,
  SqliteExperimentRepository,
  SqliteOptimizationRepository,
  SqliteAttributionRepository,
} from './repositories/index.js';

/**
 * Comprehensive Repository Layer Test Suite
 */
export async function runRepositoryTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const testDir = path.resolve('./.infloura/test-repo-db');
  const testDbPath = path.join(testDir, `repo-test-${Date.now()}.db`);

  let instance = createDatabaseClient({
    dbPath: testDbPath,
    wal: true,
  });

  let testsPassed = 0;
  const totalTests = 21;

  try {
    // Initialize schema
    initializeSchema(instance);

    const signalRepo = new SqliteRawSignalRepository(instance.db);
    const trendRepo = new SqliteTrendRepository(instance.db);
    const oppRepo = new SqliteOpportunityRepository(instance.db);
    const draftRepo = new SqliteContentDraftRepository(instance.db);
    const approvalRepo = new SqliteApprovalRepository(instance.db);
    const outboxRepo = new SqliteOutboxRepository(instance);

    // Test 1: Raw Signal Create + Get + List
    const signal = await signalRepo.create({
      sourceType: 'RSS',
      sourceUrl: 'https://example.com/feed/test-1',
      title: 'Test AI Marketing Trend',
      content: 'Creators are adopting agentic workflows in large numbers.',
      metadata: { priority: 'high', tags: ['ai', 'growth'] },
    });
    const retrievedSignal = await signalRepo.getById(signal.id);
    if (!retrievedSignal || retrievedSignal.title !== signal.title) {
      throw new Error(`Test 1 Failed: Signal retrieval mismatch`);
    }
    const signalList = await signalRepo.list({ sourceType: 'RSS' });
    if (signalList.length !== 1) {
      throw new Error(`Test 1 Failed: Signal list count mismatch`);
    }
    testsPassed++;

    // Test 2: Trend Create + List by Score
    const trend = await trendRepo.create({
      signalId: signal.id,
      status: 'RAW',
      topic: 'Agentic Marketing Workflows',
      summary: 'Automating content distribution with AI operators.',
      keywords: ['agents', 'automation', 'growth'],
      score: {
        keywordVelocity: 0.85,
        audienceRelevance: 0.9,
        freshnessDecay: 0.75,
        compositeScore: 0.84,
      },
    });
    const retrievedTrend = await trendRepo.getById(trend.id);
    if (!retrievedTrend || retrievedTrend.score.compositeScore !== 0.84) {
      throw new Error(`Test 2 Failed: Trend retrieval mismatch`);
    }
    const highScoringTrends = await trendRepo.list({ minCompositeScore: 0.8 });
    if (highScoringTrends.length !== 1) {
      throw new Error(`Test 2 Failed: Trend list filter mismatch`);
    }
    testsPassed++;

    // Test 3: Opportunity Create + List by Pillar
    const opp = await oppRepo.create({
      trendId: trend.id,
      status: 'IDENTIFIED',
      title: 'How InstaFlow Automates Growth with AI',
      angle: 'Solo founder automation blueprint',
      targetAudience: 'Early-stage SaaS founders',
      contentPillar: 'PRODUCT_LED_GROWTH',
      scoring: {
        relevance: 0.9,
        instaFlowAlignment: 0.95,
        viralityPotential: 0.8,
        executionFeasibility: 0.85,
        compositeScore: 0.88,
      },
    });
    const retrievedOpp = await oppRepo.getById(opp.id);
    if (!retrievedOpp || retrievedOpp.contentPillar !== 'PRODUCT_LED_GROWTH') {
      throw new Error(`Test 3 Failed: Opportunity retrieval mismatch`);
    }
    const oppList = await oppRepo.list({ contentPillar: 'PRODUCT_LED_GROWTH' });
    if (oppList.length !== 1) {
      throw new Error(`Test 3 Failed: Opportunity filter count mismatch`);
    }
    testsPassed++;

    // Test 4: Content Draft Create + Update Content + Get
    const draft = await draftRepo.create({
      opportunityId: opp.id,
      platform: 'X_TWITTER',
      format: 'THREAD',
      status: 'DRAFT',
      hook: {
        hookText: 'Most SaaS founders waste 10 hours a week on manual social posts.',
        hookPattern: 'Problem/Agitation',
        targetEmotion: 'Frustration',
      },
      body: 'Here is the step-by-step system to automate it with InstaFlow...',
      callToAction: 'Try InstaFlow free today.',
      hashtags: ['buildinpublic', 'saasgrowth'],
      visualSuggestions: ['Slide 1: Founder calendar vs Automated pipeline'],
      payloadHash: 'hash_abc_123456789',
    });
    const retrievedDraft = await draftRepo.getById(draft.id);
    if (!retrievedDraft || retrievedDraft.hashtags.length !== 2) {
      throw new Error(`Test 4 Failed: Draft retrieval mismatch`);
    }
    const updatedDraft = await draftRepo.updateContent(draft.id, {
      body: 'Updated body copy with more context...',
    });
    if (!updatedDraft || updatedDraft.body !== 'Updated body copy with more context...') {
      throw new Error(`Test 4 Failed: Draft updateContent mismatch`);
    }
    testsPassed++;

    // Test 5: Approval Request Create + Update Status
    const approval = await approvalRepo.create({
      draftId: draft.id,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { draftId: draft.id, text: draft.body },
      payloadHash: draft.payloadHash,
      status: 'PENDING',
    });
    const retrievedApproval = await approvalRepo.getById(approval.id);
    if (!retrievedApproval || retrievedApproval.status !== 'PENDING') {
      throw new Error(`Test 5 Failed: Approval retrieval mismatch`);
    }
    const updatedApproval = await approvalRepo.updateStatus(approval.id, 'APPROVED', {
      approvedBy: 'operator_1',
      approvedAt: new Date().toISOString(),
      reviewerFeedback: 'Looks great to publish.',
    });
    if (!updatedApproval || updatedApproval.status !== 'APPROVED') {
      throw new Error(`Test 5 Failed: Approval status update mismatch`);
    }
    testsPassed++;

    // Test 6: Approval Audit Append + History Retrieval
    await approvalRepo.appendAuditEntry({
      approvalId: approval.id,
      previousStatus: 'PENDING',
      newStatus: 'APPROVED',
      actor: 'HUMAN_OPERATOR',
      metadata: { reviewer: 'operator_1', reason: 'High confidence copy' },
    });
    const auditHistory = await approvalRepo.getAuditHistory(approval.id);
    if (auditHistory.length !== 1 || auditHistory[0]?.newStatus !== 'APPROVED') {
      throw new Error(`Test 6 Failed: Audit history mismatch`);
    }
    testsPassed++;

    // Test 7: Outbox Enqueue + Retrieval
    const outboxEvent = await outboxRepo.enqueue({
      eventType: 'CAMPAIGN_CREATED',
      payload: { campaignId: 'camp_101', name: 'PLG Launch Campaign' },
      maxRetries: 3,
    });
    const retrievedEvent = await outboxRepo.getById(outboxEvent.id);
    if (!retrievedEvent || retrievedEvent.eventType !== 'CAMPAIGN_CREATED') {
      throw new Error(`Test 7 Failed: Outbox retrieval mismatch`);
    }
    testsPassed++;

    // Test 8: Outbox Claim Concurrency / Double-Claim Prevention
    const claimedFirst = await outboxRepo.claimEligibleEvents({ batchSize: 10 });
    if (claimedFirst.length !== 1 || claimedFirst[0]?.id !== outboxEvent.id) {
      throw new Error(`Test 8 Failed: Outbox initial claim failed`);
    }
    // Sequential claim attempt immediately after should find 0 eligible events (already claimed / locked)
    const claimedSecond = await outboxRepo.claimEligibleEvents({ batchSize: 10 });
    if (claimedSecond.length !== 0) {
      throw new Error(`Test 8 Failed: Outbox double-claimed an already locked event`);
    }
    // Mark as sent
    const sentEvent = await outboxRepo.markSent(outboxEvent.id, {
      claimToken: claimedFirst[0]!.claimToken!,
      expectedClaimEpoch: claimedFirst[0]!.claimEpoch!,
    });
    if (!sentEvent || sentEvent.status !== 'SENT') {
      throw new Error(`Test 8 Failed: Outbox markSent mismatch`);
    }
    testsPassed++;

    // Test 9: Consistent Not-Found Behavior (null)
    const nonExistentSignal = await signalRepo.getById('non_existent_id');
    const nonExistentTrend = await trendRepo.getById('non_existent_id');
    const nonExistentOpp = await oppRepo.getById('non_existent_id');
    const nonExistentDraft = await draftRepo.getById('non_existent_id');
    const nonExistentApproval = await approvalRepo.getById('non_existent_id');
    const nonExistentOutbox = await outboxRepo.getById('non_existent_id');

    if (
      nonExistentSignal !== null ||
      nonExistentTrend !== null ||
      nonExistentOpp !== null ||
      nonExistentDraft !== null ||
      nonExistentApproval !== null ||
      nonExistentOutbox !== null
    ) {
      throw new Error(`Test 9 Failed: Not-found returned non-null value`);
    }
    testsPassed++;

    // Test 10: SqliteCycleRepository Cycle CRUD + State Transitions
    const cycleRepo = new SqliteCycleRepository(instance.db);
    const nowIso10 = new Date().toISOString();
    const expiresAtIso10 = new Date(Date.now() + 300_000).toISOString();
    instance.sqlite.prepare(`
      INSERT INTO worker_process_leases (
        role, owner_instance_id, process_id, hostname,
        lease_epoch, lease_expires_at, created_at, updated_at
      ) VALUES ('EXECUTION_WORKER', 'inst_repo_test', 1234, 'localhost', 1, ?, ?, ?)
      ON CONFLICT(role) DO UPDATE SET
        owner_instance_id = 'inst_repo_test',
        lease_epoch = 1,
        lease_expires_at = ?,
        updated_at = ?
    `).run(expiresAtIso10, nowIso10, nowIso10, expiresAtIso10, nowIso10);

    const cycle = await cycleRepo.createCycle({
      triggerType: 'SCHEDULED_CRON',
      correlationId: 'corr_test_10',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      idempotencyKey: 'idem_cycle_test_10',
      metadata: { env: 'test' },
    });
    const retrievedCycle = await cycleRepo.getCycleById(cycle.id);
    if (!retrievedCycle || retrievedCycle.correlationId !== 'corr_test_10' || retrievedCycle.state !== 'CREATED') {
      throw new Error(`Test 10 Failed: Cycle retrieval mismatch`);
    }
    const cycleByIdem = await cycleRepo.getCycleByIdempotencyKey('idem_cycle_test_10');
    if (!cycleByIdem || cycleByIdem.id !== cycle.id) {
      throw new Error(`Test 10 Failed: Cycle idempotency lookup mismatch`);
    }

    const lockKey10 = 'lock_scope_CREATORS_INSTAGRAM';
    await cycleRepo.acquireLock(lockKey10, cycle.id, 300_000, {
      instanceId: 'inst_repo_test',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });

    const updatedCycle = await cycleRepo.updateCycleState(cycle.id, 'RUNNING', {
      startedAt: new Date().toISOString(),
      currentStage: 'RESEARCH',
    }, {
      instanceId: 'inst_repo_test',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
      expectedPriorState: 'CREATED',
      expectedLockEpoch: 1,
    });
    if (updatedCycle.state !== 'RUNNING' || updatedCycle.currentStage !== 'RESEARCH') {
      throw new Error(`Test 10 Failed: Cycle state update mismatch`);
    }
    const cycleList = await cycleRepo.listCycles({ state: 'RUNNING' });
    if (cycleList.length === 0 || cycleList[0]?.id !== cycle.id) {
      throw new Error(`Test 10 Failed: Cycle list filter mismatch`);
    }
    testsPassed++;

    // Test 11: SqliteCycleRepository Stage CRUD + Stage By Type
    const stage1 = await cycleRepo.createStage({
      cycleId: cycle.id,
      stageType: 'RESEARCH',
      sequenceOrder: 0,
      idempotencyKey: `idem_stg_${cycle.id}_RESEARCH`,
    });
    const retrievedStage = await cycleRepo.getStageById(stage1.id);
    if (!retrievedStage || retrievedStage.stageType !== 'RESEARCH' || retrievedStage.status !== 'PENDING') {
      throw new Error(`Test 11 Failed: Stage retrieval mismatch`);
    }
    const stageByType = await cycleRepo.getStageByType(cycle.id, 'RESEARCH');
    if (!stageByType || stageByType.id !== stage1.id) {
      throw new Error(`Test 11 Failed: Stage by type lookup mismatch`);
    }
    const updatedStage = await cycleRepo.updateStage(stage1.id, {
      status: 'COMPLETED',
      completedAt: new Date().toISOString(),
      outputReferences: { researchSignalIds: ['sig_1', 'sig_2'] },
    }, {
      cycleId: cycle.id,
      instanceId: 'inst_repo_test',
      processEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
      expectedStageStatus: 'PENDING',
      expectedLockEpoch: 1,
    });
    if (updatedStage.status !== 'COMPLETED' || !updatedStage.outputReferences.researchSignalIds) {
      throw new Error(`Test 11 Failed: Stage update mismatch`);
    }
    const allStages = await cycleRepo.getStagesByCycleId(cycle.id);
    if (allStages.length !== 1 || allStages[0]?.id !== stage1.id) {
      throw new Error(`Test 11 Failed: Cycle stages list mismatch`);
    }
    // Release the test 10/11 lock so subsequent lock tests can acquire lock_scope_CREATORS_INSTAGRAM
    await cycleRepo.releaseLock(lockKey10, cycle.id, {
      instanceId: 'inst_repo_test',
      processEpoch: 1,
      lockEpoch: 1,
      daemonRole: 'EXECUTION_WORKER',
    });
    testsPassed++;

    // Test 12: SqliteCycleRepository Event Audit Ledger Append + Query
    const evt = await cycleRepo.recordEvent({
      cycleId: cycle.id,
      stageType: 'RESEARCH',
      eventType: 'STAGE_COMPLETED',
      correlationId: cycle.correlationId,
      actorType: 'SYSTEM',
      actorId: 'marketing_orchestrator',
      payload: { outputSignals: 2 },
    });
    const events = await cycleRepo.getEventsByCycleId(cycle.id);
    if (events.length !== 1 || events[0]?.id !== evt.id || events[0]?.eventType !== 'STAGE_COMPLETED') {
      throw new Error(`Test 12 Failed: Cycle events retrieval mismatch`);
    }
    testsPassed++;

    // Test 13: SqliteCycleRepository Concurrency Locking & Expiry
    const lockKey = 'lock_scope_CREATORS_INSTAGRAM';
    // 1. Acquire lock for cycle
    const lockAcquired = await cycleRepo.acquireLock(lockKey, cycle.id, 60000);
    if (!lockAcquired) {
      throw new Error(`Test 13 Failed: Lock acquisition failed`);
    }
    // 2. Competing cycle must be blocked
    const rivalBlocked = await cycleRepo.acquireLock(lockKey, 'rival_cycle_id', 60000);
    if (rivalBlocked) {
      throw new Error(`Test 13 Failed: Rival cycle acquired unexpired lock`);
    }
    // 3. Same cycle TTL renewal via renewLock succeeds
    const reentrantAcquired = await cycleRepo.renewLock(lockKey, cycle.id, 120000);
    if (!reentrantAcquired) {
      throw new Error(`Test 13 Failed: Re-entrant lock renewal failed`);
    }
    // 4. Release lock
    const released = await cycleRepo.releaseLock(lockKey, cycle.id);
    if (!released) {
      throw new Error(`Test 13 Failed: Lock release failed`);
    }
    const lockAfterRelease = await cycleRepo.getLock(lockKey);
    if (lockAfterRelease !== null) {
      throw new Error(`Test 13 Failed: Lock still present after release`);
    }
    testsPassed++;

    // Test 14: SqliteLearningRepository Persistence, Lifecycle & Restart Verification
    const learningRepo = new SqliteLearningRepository(instance.db);
    const validUntilDate = new Date(Date.now() + 60 * 86400000).toISOString();
    const createdLearning = await learningRepo.saveLearning({
      learningCategory: 'AUDIENCE_PAIN_POINT',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS', contentFormat: 'REEL' },
      observationSummary: 'Creator DM bottleneck',
      insightStatement: 'Automated DM keyword triggers increase creator conversion by 400%',
      recommendationStatement: 'Use keyword DM CTA on all creator tutorials',
      confidenceLevel: 'HIGH',
      sampleSize: 12,
      supportingEvaluationIds: ['eval_001', 'eval_002'],
      learningStatus: 'ACTIVE',
      evidenceGrade: 'STRONG',
      validUntil: validUntilDate,
    });

    if (!createdLearning.id || createdLearning.learningStatus !== 'ACTIVE' || createdLearning.evidenceGrade !== 'STRONG') {
      throw new Error(`Test 14 Failed: Initial learning creation or status mismatch`);
    }

    // Update to CONTESTED
    const updatedLearning = await learningRepo.updateLearning(createdLearning.id, {
      learningStatus: 'CONTESTED',
      contradictedByLearningId: 'lrn_conflicting_test_id',
    });

    if (!updatedLearning || updatedLearning.learningStatus !== 'CONTESTED' || updatedLearning.contradictedByLearningId !== 'lrn_conflicting_test_id') {
      throw new Error(`Test 14 Failed: Learning lifecycle update failed`);
    }

    // Verify Disk Persistence Across Database Client Restart
    instance.close();
    const reopenedInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    const restartedRepo = new SqliteLearningRepository(reopenedInstance.db);

    const reloaded = await restartedRepo.getById(createdLearning.id);
    if (!reloaded) {
      throw new Error(`Test 14 Failed: Learning record not found after database restart`);
    }
    if (reloaded.learningStatus !== 'CONTESTED') {
      throw new Error(`Test 14 Failed: learningStatus not persisted across restart: got ${reloaded.learningStatus}`);
    }
    if (reloaded.contradictedByLearningId !== 'lrn_conflicting_test_id') {
      throw new Error(`Test 14 Failed: contradictedByLearningId not persisted across restart: got ${reloaded.contradictedByLearningId}`);
    }
    if (reloaded.scope.targetAudience !== 'CREATORS' || reloaded.sampleSize !== 12) {
      throw new Error(`Test 14 Failed: JSON scope or sample size corrupted across restart`);
    }
    reopenedInstance.close();
    // Re-open instance so subsequent tests can continue
    instance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    testsPassed++;

    // Test 15: SqliteMeasurementRepository - Create, Idempotency, List, and Restart Persistence
    const measurementRepo = new SqliteMeasurementRepository(instance.db);
    const observation = await measurementRepo.recordObservation({
      actionId: 'act_test_step46_001',
      externalReferenceId: 'ext_ref_step46_999',
      channel: 'INSTAGRAM',
      metricName: 'IMPRESSIONS',
      metricCategory: 'AWARENESS',
      metricValue: 1250,
      unit: 'COUNT',
      provenance: {
        sourceType: 'PLATFORM_API',
        provider: 'INSTAGRAM_INSIGHTS',
        sourceReferenceId: 'post_step46_001',
        retrievedAt: new Date().toISOString(),
        observationPeriodStart: '2026-10-01T00:00:00.000Z',
        observationPeriodEnd: '2026-10-02T00:00:00.000Z',
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: 'hash_step46_test_obs',
      },
      qualityStatus: 'VALID',
      rawPayload: { impressions: 1250, reach: 980 },
    });

    if (!observation.id || observation.metricValue !== 1250 || observation.channel !== 'INSTAGRAM') {
      throw new Error(`Test 15 Failed: Observation record mismatch`);
    }

    const fetchedObs = await measurementRepo.getById(observation.id);
    if (!fetchedObs || fetchedObs.id !== observation.id) {
      throw new Error(`Test 15 Failed: getById mismatch`);
    }

    const fetchedByIdempotency = await measurementRepo.getByIdempotencyKey(observation.idempotencyKey);
    if (!fetchedByIdempotency || fetchedByIdempotency.id !== observation.id) {
      throw new Error(`Test 15 Failed: getByIdempotencyKey mismatch`);
    }

    // Atomic idempotency deduplication test
    const duplicateObservation = await measurementRepo.recordObservation({
      actionId: 'act_test_step46_001',
      externalReferenceId: 'ext_ref_step46_999',
      channel: 'INSTAGRAM',
      metricName: 'IMPRESSIONS',
      metricCategory: 'AWARENESS',
      metricValue: 1250,
      unit: 'COUNT',
      provenance: {
        sourceType: 'PLATFORM_API',
        provider: 'INSTAGRAM_INSIGHTS',
        sourceReferenceId: 'post_step46_001',
        retrievedAt: new Date().toISOString(),
        observationPeriodStart: '2026-10-01T00:00:00.000Z',
        observationPeriodEnd: '2026-10-02T00:00:00.000Z',
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: 'hash_step46_test_obs',
      },
      qualityStatus: 'VALID',
      rawPayload: { impressions: 1250, reach: 980 },
    });
    if (duplicateObservation.id !== observation.id) {
      throw new Error(`Test 15 Failed: Idempotency deduplication returned different ID: ${duplicateObservation.id} vs ${observation.id}`);
    }

    const actionObsList = await measurementRepo.listByActionId('act_test_step46_001');
    if (actionObsList.length !== 1 || actionObsList[0]!.id !== observation.id) {
      throw new Error(`Test 15 Failed: listByActionId count or ID mismatch`);
    }

    const filteredObsList = await measurementRepo.list({
      channel: 'INSTAGRAM',
      metricName: 'IMPRESSIONS',
    });
    if (filteredObsList.length !== 1 || filteredObsList[0]!.id !== observation.id) {
      throw new Error(`Test 15 Failed: filtered list mismatch`);
    }

    // Verify Disk Persistence Across Database Client Restart for Measurements
    instance.close();
    const reopenedMeasInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    const restartedMeasRepo = new SqliteMeasurementRepository(reopenedMeasInstance.db);

    const reloadedObs = await restartedMeasRepo.getById(observation.id);
    if (!reloadedObs) {
      throw new Error(`Test 15 Failed: Observation not found after database restart`);
    }
    if (reloadedObs.metricValue !== 1250) {
      throw new Error(`Test 15 Failed: metricValue not persisted across restart: got ${reloadedObs.metricValue}`);
    }
    if (reloadedObs.provenance.provider !== 'INSTAGRAM_INSIGHTS') {
      throw new Error(`Test 15 Failed: provenance JSON corrupted across restart`);
    }
    if ((reloadedObs.rawPayload as Record<string, unknown>).impressions !== 1250) {
      throw new Error(`Test 15 Failed: rawPayload JSON corrupted across restart`);
    }
    reopenedMeasInstance.close();
    instance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    testsPassed++;

    // Test 16: SqlitePerformanceEvaluationRepository - Create, List, and Restart Persistence
    const evalRepo = new SqlitePerformanceEvaluationRepository(instance.db);
    const evaluation = await evalRepo.saveEvaluation({
      actionId: 'act_test_step46_001',
      contentId: 'draft_test_step46_001',
      contentVersion: 1,
      strategyId: 'strat_test_step46_001',
      opportunityId: 'opp_test_step46_001',
      funnelStage: 'TOP_OF_FUNNEL',
      primaryMetric: 'IMPRESSIONS',
      primaryMetricValue: 1250,
      baselineValue: 1000,
      relativeLift: 0.25,
      performanceGrade: 'STRONG_OUTPERFORMER',
      evidenceStrength: 'STRONG',
      supportingObservationIds: [observation.id],
    });

    if (!evaluation.id || evaluation.primaryMetricValue !== 1250 || evaluation.relativeLift !== 0.25) {
      throw new Error(`Test 16 Failed: Evaluation save mismatch`);
    }

    const fetchedEval = await evalRepo.getById(evaluation.id);
    if (!fetchedEval || fetchedEval.id !== evaluation.id) {
      throw new Error(`Test 16 Failed: getById mismatch`);
    }

    const actionEvals = await evalRepo.listByActionId('act_test_step46_001');
    if (actionEvals.length !== 1 || actionEvals[0]!.id !== evaluation.id) {
      throw new Error(`Test 16 Failed: listByActionId mismatch`);
    }

    const stratEvals = await evalRepo.listByStrategyId('strat_test_step46_001');
    if (stratEvals.length !== 1 || stratEvals[0]!.id !== evaluation.id) {
      throw new Error(`Test 16 Failed: listByStrategyId mismatch`);
    }

    const allEvals = await evalRepo.list();
    if (allEvals.length !== 1 || allEvals[0]!.id !== evaluation.id) {
      throw new Error(`Test 16 Failed: list mismatch`);
    }

    // Verify Disk Persistence Across Database Client Restart for Performance Evaluations
    instance.close();
    const reopenedEvalInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    const restartedEvalRepo = new SqlitePerformanceEvaluationRepository(reopenedEvalInstance.db);

    const reloadedEval = await restartedEvalRepo.getById(evaluation.id);
    if (!reloadedEval) {
      throw new Error(`Test 16 Failed: Evaluation not found after database restart`);
    }
    if (reloadedEval.performanceGrade !== 'STRONG_OUTPERFORMER') {
      throw new Error(`Test 16 Failed: performanceGrade not persisted across restart: got ${reloadedEval.performanceGrade}`);
    }
    if (reloadedEval.relativeLift !== 0.25) {
      throw new Error(`Test 16 Failed: relativeLift not persisted across restart: got ${reloadedEval.relativeLift}`);
    }
    if (reloadedEval.supportingObservationIds.length !== 1 || reloadedEval.supportingObservationIds[0] !== observation.id) {
      throw new Error(`Test 16 Failed: supportingObservationIds JSON corrupted across restart`);
    }
    reopenedEvalInstance.close();
    instance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    testsPassed++;

    // Test 17: SqliteBaselineRepository - Save, Get by Cohort, Update/Idempotency, and Restart Persistence
    const baselineRepo = new SqliteBaselineRepository(instance.db);
    const baseline = await baselineRepo.saveBaseline({
      id: 'base_test_step47_001',
      baselineType: 'FORMAT_SPECIFIC',
      channel: 'INSTAGRAM',
      cohortKey: 'INSTAGRAM::SHORT_FORM_VIDEO::EDUCATIONAL',
      sampleCount: 42,
      windowDays: 30,
      metrics: {
        medianEngagementRate: 0.048,
        medianViews: 5200,
        medianClickThroughRate: 0.015,
      },
      calculatedAt: new Date().toISOString(),
    });

    if (!baseline.id || baseline.sampleCount !== 42 || baseline.channel !== 'INSTAGRAM') {
      throw new Error('Test 17 Failed: Baseline save mismatch');
    }

    const fetchedBaseline = await baselineRepo.getByCohort('INSTAGRAM', 'INSTAGRAM::SHORT_FORM_VIDEO::EDUCATIONAL');
    if (!fetchedBaseline || fetchedBaseline.id !== baseline.id) {
      throw new Error('Test 17 Failed: getByCohort mismatch');
    }
    if (fetchedBaseline.metrics.medianViews !== 5200) {
      throw new Error(`Test 17 Failed: metrics.medianViews mismatch: ${fetchedBaseline.metrics.medianViews}`);
    }

    // Update existing cohort benchmark (verify no duplicate row created)
    const updatedBaseline = await baselineRepo.saveBaseline({
      id: baseline.id,
      baselineType: 'FORMAT_SPECIFIC',
      channel: 'INSTAGRAM',
      cohortKey: 'INSTAGRAM::SHORT_FORM_VIDEO::EDUCATIONAL',
      sampleCount: 50,
      windowDays: 30,
      metrics: {
        medianEngagementRate: 0.052,
        medianViews: 5800,
      },
      calculatedAt: new Date().toISOString(),
    });

    if (updatedBaseline.sampleCount !== 50 || updatedBaseline.metrics.medianViews !== 5800) {
      throw new Error('Test 17 Failed: Baseline update failed');
    }

    const allBaselines = await baselineRepo.list();
    if (allBaselines.length !== 1) {
      throw new Error(`Test 17 Failed: Expected 1 baseline after update, got ${allBaselines.length}`);
    }

    // Verify Disk Persistence Across Database Client Restart for Baselines
    instance.close();
    const reopenedBaseInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    const restartedBaseRepo = new SqliteBaselineRepository(reopenedBaseInstance.db);

    const reloadedBase = await restartedBaseRepo.getByCohort('INSTAGRAM', 'INSTAGRAM::SHORT_FORM_VIDEO::EDUCATIONAL');
    if (!reloadedBase) {
      throw new Error('Test 17 Failed: Baseline not found after database restart');
    }
    if (reloadedBase.sampleCount !== 50) {
      throw new Error(`Test 17 Failed: sampleCount not persisted across restart: got ${reloadedBase.sampleCount}`);
    }
    if (reloadedBase.metrics.medianEngagementRate !== 0.052 || reloadedBase.metrics.medianViews !== 5800) {
      throw new Error('Test 17 Failed: metrics JSON corrupted across restart');
    }
    reopenedBaseInstance.close();
    instance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    testsPassed++;

    // Test 18: SqliteExperimentRepository - Create, Update Status & Outcome, List, and Restart Persistence
    const experimentRepo = new SqliteExperimentRepository(instance.db);
    const experiment = await experimentRepo.createExperiment({
      name: 'Hook Strategy A/B Test',
      hypothesis: 'Direct problem hook increases Reel view-through rate by 20%',
      primaryMetric: 'VIEW_THROUGH_RATE',
      secondaryMetrics: ['SHARES', 'SAVES'],
      funnelStage: 'TOP_OF_FUNNEL',
      channel: 'INSTAGRAM',
      minimumSampleSize: 60,
      variants: [
        {
          variantId: 'var_test_control',
          name: 'Standard Question Hook',
          contentId: 'draft_ctrl_001',
          isControl: true,
        },
        {
          variantId: 'var_test_challenger',
          name: 'Direct Problem Hook',
          contentId: 'draft_challenger_001',
          isControl: false,
        },
      ],
    });

    if (!experiment.id || experiment.status !== 'DRAFT' || experiment.minimumSampleSize !== 60) {
      throw new Error('Test 18 Failed: Experiment creation mismatch');
    }
    if (experiment.variants.length !== 2 || experiment.variants[0]!.isControl !== true) {
      throw new Error('Test 18 Failed: Experiment variants mismatch');
    }

    const fetchedExp = await experimentRepo.getById(experiment.id);
    if (!fetchedExp || fetchedExp.id !== experiment.id) {
      throw new Error('Test 18 Failed: getById mismatch');
    }

    // Update status to CONCLUDED_WINNER with outcome
    const updatedExp = await experimentRepo.updateStatus(experiment.id, 'CONCLUDED_WINNER', {
      winnerVariantId: 'var_test_challenger',
      outcomeConfidence: 'HIGH_CONFIDENCE',
      summary: { relativeLift: 0.28, pValue: 0.008, significant: true },
    });

    if (!updatedExp || updatedExp.status !== 'CONCLUDED_WINNER') {
      throw new Error('Test 18 Failed: Experiment status update failed');
    }
    if (updatedExp.winnerVariantId !== 'var_test_challenger') {
      throw new Error(`Test 18 Failed: winnerVariantId mismatch: ${updatedExp.winnerVariantId}`);
    }
    if (updatedExp.outcomeConfidence !== 'HIGH_CONFIDENCE') {
      throw new Error(`Test 18 Failed: outcomeConfidence mismatch: ${updatedExp.outcomeConfidence}`);
    }

    const allExps = await experimentRepo.list();
    if (allExps.length !== 1 || allExps[0]!.id !== experiment.id) {
      throw new Error('Test 18 Failed: list mismatch');
    }

    // Verify Disk Persistence Across Database Client Restart for Experiments
    instance.close();
    const reopenedExpInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    const restartedExpRepo = new SqliteExperimentRepository(reopenedExpInstance.db);

    const reloadedExp = await restartedExpRepo.getById(experiment.id);
    if (!reloadedExp) {
      throw new Error('Test 18 Failed: Experiment not found after database restart');
    }
    if (reloadedExp.status !== 'CONCLUDED_WINNER') {
      throw new Error(`Test 18 Failed: status not persisted across restart: got ${reloadedExp.status}`);
    }
    if (reloadedExp.winnerVariantId !== 'var_test_challenger') {
      throw new Error(`Test 18 Failed: winnerVariantId not persisted across restart: got ${reloadedExp.winnerVariantId}`);
    }
    if (reloadedExp.outcomeConfidence !== 'HIGH_CONFIDENCE') {
      throw new Error(`Test 18 Failed: outcomeConfidence not persisted across restart: got ${reloadedExp.outcomeConfidence}`);
    }
    if (reloadedExp.variants.length !== 2 || reloadedExp.variants[1]!.variantId !== 'var_test_challenger') {
      throw new Error('Test 18 Failed: variants JSON corrupted across restart');
    }
    if ((reloadedExp.summary as Record<string, unknown>).pValue !== 0.008) {
      throw new Error('Test 18 Failed: summary JSON corrupted across restart');
    }
    reopenedExpInstance.close();
    instance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    testsPassed++;

    // Test 19: SqliteOptimizationRepository - Proposals, Policy Versions, Audits, and Restart Persistence
    const optRepo = new SqliteOptimizationRepository(instance.db);

    // 19A. Proposals
    const proposal = await optRepo.createProposal({
      targetType: 'OPPORTUNITY_SCORING',
      targetScope: { channel: 'INSTAGRAM', contentFormat: 'SHORT_FORM_VIDEO' },
      currentConfiguration: { relevance: 0.35, audienceFit: 0.25 },
      proposedConfiguration: { relevance: 0.30, audienceFit: 0.30 },
      supportingLearningIds: ['lrn_opt_test_001'],
      supportingEvaluationIds: ['eval_opt_test_001'],
      evidenceSummary: 'Video demo pairing produced 5x baseline conversions',
      rationale: 'Shift weight toward audience fit for creators',
      expectedImpact: '+15% BOFU conversion',
      confidence: 'HIGH',
      riskLevel: 'LOW',
      rollbackConfiguration: { relevance: 0.35, audienceFit: 0.25 },
    });

    if (!proposal.id || proposal.status !== 'DRAFT' || proposal.confidence !== 'HIGH') {
      throw new Error('Test 19 Failed: Proposal creation mismatch');
    }

    const fetchedProp = await optRepo.getProposalById(proposal.id);
    if (!fetchedProp || fetchedProp.id !== proposal.id) {
      throw new Error('Test 19 Failed: getProposalById mismatch');
    }

    const updatedProp = await optRepo.updateProposalStatus(proposal.id, 'PENDING_APPROVAL', {
      approvalRequestId: 'appr_req_step48_test',
    });
    if (!updatedProp || updatedProp.status !== 'PENDING_APPROVAL' || updatedProp.approvalRequestId !== 'appr_req_step48_test') {
      throw new Error('Test 19 Failed: Proposal status update failed');
    }

    const propList = await optRepo.listProposals({ targetType: 'OPPORTUNITY_SCORING' });
    if (propList.length !== 1 || propList[0]!.id !== proposal.id) {
      throw new Error('Test 19 Failed: listProposals mismatch');
    }

    // 19B. Policy Versions (sequential versioning)
    const policyV1 = await optRepo.createPolicyVersion({
      targetType: 'OPPORTUNITY_SCORING',
      scope: { channel: 'INSTAGRAM' },
      configuration: { relevance: 0.35, audienceFit: 0.25 },
      configurationHash: 'hash_v1_test',
      activatedBy: 'operator_001',
    });

    if (policyV1.versionNumber !== 1 || policyV1.status !== 'ACTIVE') {
      throw new Error(`Test 19 Failed: Policy V1 version number or status mismatch: got ${policyV1.versionNumber}`);
    }

    const policyV2 = await optRepo.createPolicyVersion({
      targetType: 'OPPORTUNITY_SCORING',
      scope: { channel: 'INSTAGRAM', contentFormat: 'SHORT_FORM_VIDEO' },
      configuration: { relevance: 0.30, audienceFit: 0.30 },
      configurationHash: 'hash_v2_test',
      proposalId: proposal.id,
      parentVersionId: policyV1.id,
      activatedBy: 'operator_001',
    });

    if (policyV2.versionNumber !== 2 || policyV2.status !== 'ACTIVE') {
      throw new Error(`Test 19 Failed: Policy V2 version number mismatch: got ${policyV2.versionNumber}`);
    }

    const policies = await optRepo.listPolicyVersions('OPPORTUNITY_SCORING');
    if (policies.length !== 2 || policies[0]!.versionNumber !== 2) {
      throw new Error('Test 19 Failed: listPolicyVersions sorting mismatch');
    }

    // Supersede V1
    const supersededV1 = await optRepo.updatePolicyStatus(policyV1.id, 'SUPERSEDED');
    if (!supersededV1 || supersededV1.status !== 'SUPERSEDED') {
      throw new Error('Test 19 Failed: updatePolicyStatus failed');
    }

    const activePolicies = await optRepo.getActivePolicies('OPPORTUNITY_SCORING');
    if (activePolicies.length !== 1 || activePolicies[0]!.id !== policyV2.id) {
      throw new Error('Test 19 Failed: getActivePolicies mismatch');
    }

    // 19C. Audit Logs
    const auditEntry = await optRepo.recordAuditEntry({
      proposalId: proposal.id,
      policyId: policyV2.id,
      actionType: 'POLICY_ACTIVATED',
      actorType: 'AGENT',
      actorId: 'agent_step48_test',
      details: { versionActivated: 2 },
    });

    if (!auditEntry.id || auditEntry.actionType !== 'POLICY_ACTIVATED') {
      throw new Error('Test 19 Failed: Audit entry recording failed');
    }

    const auditList = await optRepo.listAuditEntries(proposal.id);
    if (auditList.length !== 1 || auditList[0]!.id !== auditEntry.id) {
      throw new Error('Test 19 Failed: listAuditEntries mismatch');
    }

    // 19D. Verify Disk Persistence Across Database Client Restart
    instance.close();
    const reopenedOptInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    const restartedOptRepo = new SqliteOptimizationRepository(reopenedOptInstance.db);

    const reloadedProp = await restartedOptRepo.getProposalById(proposal.id);
    if (!reloadedProp) {
      throw new Error('Test 19 Failed: Proposal not found after database restart');
    }
    if (reloadedProp.status !== 'PENDING_APPROVAL' || reloadedProp.approvalRequestId !== 'appr_req_step48_test') {
      throw new Error('Test 19 Failed: Proposal status or approvalRequestId corrupted across restart');
    }
    if (reloadedProp.supportingLearningIds[0] !== 'lrn_opt_test_001') {
      throw new Error('Test 19 Failed: Proposal supportingLearningIds JSON corrupted across restart');
    }

    const reloadedV2 = await restartedOptRepo.getPolicyById(policyV2.id);
    if (!reloadedV2) {
      throw new Error('Test 19 Failed: Policy V2 not found after database restart');
    }
    if (reloadedV2.versionNumber !== 2 || reloadedV2.status !== 'ACTIVE') {
      throw new Error('Test 19 Failed: Policy V2 fields corrupted across restart');
    }
    if ((reloadedV2.configuration as Record<string, unknown>).audienceFit !== 0.30) {
      throw new Error('Test 19 Failed: Policy configuration JSON corrupted across restart');
    }

    const reloadedV1 = await restartedOptRepo.getPolicyById(policyV1.id);
    if (!reloadedV1 || reloadedV1.status !== 'SUPERSEDED') {
      throw new Error('Test 19 Failed: Policy V1 status corrupted across restart');
    }

    const reloadedAudits = await restartedOptRepo.listAuditEntries(proposal.id);
    if (reloadedAudits.length !== 1 || (reloadedAudits[0]!.details as Record<string, unknown>).versionActivated !== 2) {
      throw new Error('Test 19 Failed: Audit entry details corrupted across restart');
    }

    reopenedOptInstance.close();
    instance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    testsPassed++;

    // Test 20: SqliteAttributionRepository - Record, GetById, ListByActionId, Update, List, and Restart Persistence
    const attributionRepo = new SqliteAttributionRepository(instance.db);
    const attribution = await attributionRepo.recordAttribution({
      id: 'attr_test_step49_001',
      actionId: 'action_test_step49_001',
      contentId: 'draft_test_step49_001',
      conversionEvent: 'FREE_TRIAL_START',
      attributionType: 'DIRECTLY_OBSERVED',
      evidenceStrength: 'HIGH',
      attributionModel: 'DIRECT_UTM_MATCH',
      supportingObservationIds: ['obs_test_step49_001', 'obs_test_step49_002'],
      conversionTimestamp: new Date().toISOString(),
      metadata: { utm_source: 'instagram', campaign: 'rehearsal_launch', value: 49.99 },
    });

    if (!attribution.id || attribution.conversionEvent !== 'FREE_TRIAL_START') {
      throw new Error('Test 20 Failed: Attribution record mismatch');
    }
    if (attribution.supportingObservationIds.length !== 2) {
      throw new Error('Test 20 Failed: supportingObservationIds length mismatch');
    }

    const fetchedAttr = await attributionRepo.getById(attribution.id);
    if (!fetchedAttr || fetchedAttr.id !== attribution.id) {
      throw new Error('Test 20 Failed: getById mismatch');
    }
    if (fetchedAttr.metadata.campaign !== 'rehearsal_launch') {
      throw new Error(`Test 20 Failed: metadata JSON mismatch`);
    }

    const actionAttrs = await attributionRepo.listByActionId('action_test_step49_001');
    if (actionAttrs.length !== 1 || actionAttrs[0]!.id !== attribution.id) {
      throw new Error('Test 20 Failed: listByActionId mismatch');
    }

    // Update existing attribution record (idempotency check)
    const updatedAttr = await attributionRepo.recordAttribution({
      ...attribution,
      metadata: { ...attribution.metadata, status: 'confirmed', upgraded: true },
    });
    if (updatedAttr.metadata.status !== 'confirmed') {
      throw new Error('Test 20 Failed: Attribution update failed');
    }

    const allAttrs = await attributionRepo.list();
    if (allAttrs.length !== 1 || allAttrs[0]!.id !== attribution.id) {
      throw new Error(`Test 20 Failed: list mismatch: expected 1, got ${allAttrs.length}`);
    }

    // Verify Disk Persistence Across Database Client Restart for Attribution Records
    instance.close();
    const reopenedAttrInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    const restartedAttrRepo = new SqliteAttributionRepository(reopenedAttrInstance.db);

    const reloadedAttr = await restartedAttrRepo.getById(attribution.id);
    if (!reloadedAttr) {
      throw new Error('Test 20 Failed: Attribution record not found after database restart');
    }
    if (reloadedAttr.attributionModel !== 'DIRECT_UTM_MATCH') {
      throw new Error(`Test 20 Failed: attributionModel not persisted across restart: got ${reloadedAttr.attributionModel}`);
    }
    if (reloadedAttr.evidenceStrength !== 'HIGH') {
      throw new Error(`Test 20 Failed: evidenceStrength not persisted across restart: got ${reloadedAttr.evidenceStrength}`);
    }
    if (reloadedAttr.supportingObservationIds.length !== 2 || reloadedAttr.supportingObservationIds[0] !== 'obs_test_step49_001') {
      throw new Error('Test 20 Failed: supportingObservationIds JSON corrupted across restart');
    }
    if (reloadedAttr.metadata.campaign !== 'rehearsal_launch' || reloadedAttr.metadata.upgraded !== true) {
      throw new Error('Test 20 Failed: metadata JSON corrupted across restart');
    }

    reopenedAttrInstance.close();
    instance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    testsPassed++;

    // Test 21 (Step 55.2): Indexed Media Reference Lookup
    // Verify:
    // a) Exact matches return true
    // b) Missing references return false
    // c) Suffix collision resistance (e.g. promotional_draft_01.mp4 does NOT match draft_01.mp4)
    // d) Multiple drafts referencing the same media asset (survives deletion of one draft)
    // e) Malformed / invalid inputs return false safely
    // f) Covering B-Tree index utilization (query plan check)
    // g) Update / attachment updates the indexed media reference

    const indexedDraftRepo = new SqliteContentDraftRepository(instance.db);

    // a) Missing reference returns false
    const missingRef = await indexedDraftRepo.isMediaFilenameReferenced('ast_nonexistent.mp4');
    if (missingRef !== false) {
      throw new Error('Test 21 Failed: Nonexistent filename must return false');
    }

    // Invalid/empty filename handling
    if (await indexedDraftRepo.isMediaFilenameReferenced('')) {
      throw new Error('Test 21 Failed: Empty filename must return false');
    }
    if (await indexedDraftRepo.isMediaFilenameReferenced(null as any)) {
      throw new Error('Test 21 Failed: Null filename must return false');
    }

    // b) Create draft with mediaAsset and verify exact lookup
    const targetFilename = 'ast_target_reel_21.mp4';
    const draftWithMedia = await indexedDraftRepo.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
      hook: { hookText: 'Hook 21' },
      body: 'Script text 21',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_21_a',
      mediaAsset: {
        assetId: 'ast_target_reel_21',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: `C:\\infloura\\managed\\${targetFilename}`,
        localPreviewUrl: `/v1/media/reels/${targetFilename}`,
        publicMediaUrl: null,
        durationSeconds: 15,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: 'a'.repeat(64),
        fileSizeBytes: 2048,
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
        isMock: false,
      },
    });

    const targetFound = await indexedDraftRepo.isMediaFilenameReferenced(targetFilename);
    if (!targetFound) {
      throw new Error('Test 21 Failed: Referenced media filename must return true');
    }

    // c) Suffix collision defense:
    // Create draft with promotional_ast_target_reel_21.mp4
    const longSuffixFilename = `promotional_${targetFilename}`;
    const draftWithLongSuffix = await indexedDraftRepo.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
      hook: { hookText: 'Hook 21 Suffix' },
      body: 'Script text 21 Suffix',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_21_suffix',
      mediaAsset: {
        assetId: 'ast_target_reel_21_suffix',
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: `/var/data/reels/${longSuffixFilename}`,
        localPreviewUrl: `http://localhost:4000/v1/media/reels/${longSuffixFilename}`,
        publicMediaUrl: null,
        durationSeconds: 20,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codec: { video: 'h264', audio: 'aac' },
        sha256Hash: 'b'.repeat(64),
        renderedAt: new Date().toISOString(),
        rendererEngine: 'ffmpeg',
        safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
        isMock: false,
      },
    });

    // Delete the original draft to ensure only the long suffix draft remains
    await indexedDraftRepo.delete(draftWithMedia.id);

    // Query for short targetFilename - MUST return false even though longSuffixFilename ends with it!
    const suffixCollisionResult = await indexedDraftRepo.isMediaFilenameReferenced(targetFilename);
    if (suffixCollisionResult !== false) {
      throw new Error('Test 21 Failed: Suffix collision must not match unreferenced filename');
    }
    // Query for exact longSuffixFilename - MUST return true
    const exactLongSuffixResult = await indexedDraftRepo.isMediaFilenameReferenced(longSuffixFilename);
    if (exactLongSuffixResult !== true) {
      throw new Error('Test 21 Failed: Exact long suffix filename must return true');
    }

    // Clean up long suffix draft
    await indexedDraftRepo.delete(draftWithLongSuffix.id);

    // d) Multiple drafts referencing the same media asset
    const sharedFilename = 'ast_shared_video_21.mp4';
    const sharedAsset = {
      assetId: 'ast_shared_21',
      mediaType: 'VIDEO_REEL' as const,
      storageMode: 'LOCAL_FILE' as const,
      filePath: `/tmp/reels/${sharedFilename}`,
      localPreviewUrl: `/v1/media/reels/${sharedFilename}`,
      publicMediaUrl: null,
      durationSeconds: 10,
      dimensions: { width: 1080, height: 1920 },
      fps: 30,
      codec: { video: 'h264', audio: 'aac' },
      sha256Hash: 'c'.repeat(64),
      renderedAt: new Date().toISOString(),
      rendererEngine: 'ffmpeg',
      safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
      isMock: false,
    };

    const draftA = await indexedDraftRepo.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
      hook: { hookText: 'Hook 21 Draft A' },
      body: 'Script A',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_shared_a',
      mediaAsset: sharedAsset,
    });

    const draftB = await indexedDraftRepo.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
      hook: { hookText: 'Hook 21 Draft B' },
      body: 'Script B',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_shared_b',
      mediaAsset: sharedAsset,
    });

    if (!(await indexedDraftRepo.isMediaFilenameReferenced(sharedFilename))) {
      throw new Error('Test 21 Failed: Shared media must be referenced when multiple drafts exist');
    }

    // Delete Draft A -> Draft B still holds the reference -> must still be true
    await indexedDraftRepo.delete(draftA.id);
    if (!(await indexedDraftRepo.isMediaFilenameReferenced(sharedFilename))) {
      throw new Error('Test 21 Failed: Shared media must remain referenced after deleting one of multiple drafts');
    }

    // Delete Draft B -> zero references remain -> must now return false
    await indexedDraftRepo.delete(draftB.id);
    if (await indexedDraftRepo.isMediaFilenameReferenced(sharedFilename)) {
      throw new Error('Test 21 Failed: Shared media must return false after all referencing drafts are deleted');
    }

    // e) Malformed stored references resilience
    // Direct raw insert with invalid / malformed media_asset JSON
    instance.sqlite.prepare(`
      INSERT INTO content_drafts (
        id, platform, format, status, hook, body, hashtags, visual_suggestions, media_asset, media_filename, payload_hash, created_at, updated_at
      ) VALUES (
        'drf_malformed_test', 'INSTAGRAM', 'SHORT_VIDEO_SCRIPT', 'DRAFT', '{}', 'Malformed test', '[]', '[]',
        '{"corrupted": true, "filePath": null, "localPreviewUrl": 12345}', NULL, 'hash_malformed', '2026-10-20T00:00:00Z', '2026-10-20T00:00:00Z'
      )
    `).run();

    const malformedResult = await indexedDraftRepo.isMediaFilenameReferenced('corrupted.mp4');
    if (malformedResult !== false) {
      throw new Error('Test 21 Failed: Malformed media_asset record must not match and must not throw');
    }

    // Clean up malformed test row
    await indexedDraftRepo.delete('drf_malformed_test');

    // f) Verify query plan uses covering index on media_filename for BOTH hits and misses (zero full-table scans)
    const hitPlan = instance.sqlite
      .prepare('EXPLAIN QUERY PLAN SELECT id FROM content_drafts WHERE media_filename = ? LIMIT 1')
      .all('ast_target_reel_21.mp4') as Array<{ detail: string }>;

    const missPlan = instance.sqlite
      .prepare('EXPLAIN QUERY PLAN SELECT id FROM content_drafts WHERE media_filename = ? LIMIT 1')
      .all('ast_completely_nonexistent.mp4') as Array<{ detail: string }>;

    const hitUsesIndex = hitPlan.some((step) =>
      step.detail.includes('USING COVERING INDEX content_drafts_media_filename_idx') ||
      step.detail.includes('USING INDEX content_drafts_media_filename_idx')
    );
    const missUsesIndex = missPlan.some((step) =>
      step.detail.includes('USING COVERING INDEX content_drafts_media_filename_idx') ||
      step.detail.includes('USING INDEX content_drafts_media_filename_idx')
    );

    const hitHasScan = hitPlan.some((step) => step.detail.includes('SCAN content_drafts'));
    const missHasScan = missPlan.some((step) => step.detail.includes('SCAN content_drafts'));

    if (!hitUsesIndex || !missUsesIndex || hitHasScan || missHasScan) {
      throw new Error(`Test 21 Failed: Both hit and miss query plans must use covering index without table scans: ${JSON.stringify({ hitPlan, missPlan })}`);
    }

    testsPassed++;

    return {
      success: true,
      testsPassed,
      totalTests,
    };
  } finally {
    // Cleanup test database
    instance.close();
    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const walPath = `${testDbPath}-wal`;
      const shmPath = `${testDbPath}-shm`;
      if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
      if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
      if (fs.existsSync(testDir)) fs.rmdirSync(testDir);
    } catch {
      // Ignore test cleanup errors
    }
  }
}

// Direct execution
if (
  process.argv[1]?.endsWith('test-repositories.ts') ||
  process.argv[1]?.endsWith('test-repositories.js')
) {
  runRepositoryTests()
    .then((result) => {
      console.log('Repository Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Repository Tests FAILED:', err);
      process.exit(1);
    });
}
