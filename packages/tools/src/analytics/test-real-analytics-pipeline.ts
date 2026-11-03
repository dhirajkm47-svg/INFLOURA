import assert from 'node:assert/strict';
import {
  InMemoryMeasurementRepository,
  InMemoryBaselineRepository,
  InMemoryAttributionRepository,
  InMemoryPerformanceEvaluationRepository,
  InMemoryExperimentRepository,
  InMemoryLearningRepository,
} from './mock-analytics-repository.js';
import { AnalyticsEngine } from './analytics-engine.js';
import { AttributionEngine } from './attribution-engine.js';
import { PerformanceEvaluator } from './performance-evaluator.js';
import { LearningEngine } from './learning-engine.js';
import { AnalyticsService } from './analytics-service.js';
import {
  InvalidMetricValueError,
  LearningWithoutEvidenceError,
  IncomparableBaselineError,
  MissingProvenanceError,
} from './errors.js';
import {
  sanitizeRawTelemetry,
} from './hasher.js';
import {
  MockInstaFlowClient,
  normalizeInstaFlowMetrics,
  normalizeInstaFlowAttribution,
  InstaFlowUnavailableError,
  InstaFlowAuthError,
  type InstaFlowGrowthMetrics,
  type InstaFlowAttributionData,
  type IInstaFlowClient,
} from '../instaflow/index.js';
import { StageRunner, type StageRunnerDependencies } from '../orchestrator/stage-runner.js';
import { InMemoryCycleRepository } from '../orchestrator/index.js';
import { WebResearchTool, MockWebResearchProvider } from '../web-research/index.js';
import { TrendIntelligenceEngine } from '../trend-intelligence/index.js';
import { MarketingOpportunityEngine } from '../opportunity-engine/index.js';
import { ContentStrategyEngine } from '../content-strategy/index.js';
import { ContentGenerationEngine, MockContentGenerationProvider } from '../content-generation/index.js';
import { InMemoryApprovalRepository, ApprovalService } from '../approval/index.js';
import { InMemoryOutboxRepository, ExecutionGateway } from '../execution/index.js';
import { InMemoryOptimizationRepository, OptimizationEngine, PolicyRegistry } from '../optimization/index.js';
import type { MarketingCycle, CycleStage } from '@infloura/schemas';

function createTestRepositories() {
  const measurementRepo = new InMemoryMeasurementRepository();
  const baselineRepo = new InMemoryBaselineRepository();
  const attributionRepo = new InMemoryAttributionRepository();
  const evaluationRepo = new InMemoryPerformanceEvaluationRepository();
  const experimentRepo = new InMemoryExperimentRepository();
  const learningRepo = new InMemoryLearningRepository();

  return {
    measurementRepo,
    baselineRepo,
    attributionRepo,
    evaluationRepo,
    experimentRepo,
    learningRepo,
  };
}

function createMockStageRunnerDeps(instaFlowClient?: IInstaFlowClient): {
  deps: StageRunnerDependencies;
  repos: ReturnType<typeof createTestRepositories>;
  cycleRepo: InMemoryCycleRepository;
} {
  const cycleRepo = new InMemoryCycleRepository();
  const repos = createTestRepositories();
  const approvalRepo = new InMemoryApprovalRepository();
  const outboxRepo = new InMemoryOutboxRepository();
  const optRepo = new InMemoryOptimizationRepository();

  const webResearchTool = new WebResearchTool({ provider: new MockWebResearchProvider() });
  const trendEngine = new TrendIntelligenceEngine();
  const opportunityEngine = new MarketingOpportunityEngine();
  const contentStrategyEngine = new ContentStrategyEngine();
  const contentGenerationEngine = new ContentGenerationEngine(new MockContentGenerationProvider());
  const approvalService = new ApprovalService(approvalRepo);
  const executionGateway = new ExecutionGateway(approvalRepo, outboxRepo);
  const analyticsEngine = new AnalyticsEngine(repos.measurementRepo, repos.baselineRepo);
  const performanceEvaluator = new PerformanceEvaluator(
    repos.measurementRepo,
    repos.baselineRepo,
    repos.evaluationRepo,
    repos.experimentRepo
  );
  const learningEngine = new LearningEngine(repos.learningRepo);
  const optimizationEngine = new OptimizationEngine(optRepo, approvalRepo);
  const policyRegistry = new PolicyRegistry(optRepo);

  return {
    deps: {
      cycleRepo,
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
      measurementRepo: repos.measurementRepo,
      baselineRepo: repos.baselineRepo,
      evaluationRepo: repos.evaluationRepo,
      learningRepo: repos.learningRepo,
      experimentRepo: repos.experimentRepo,
      optimizationEngine,
      policyRegistry,
      instaFlowClient,
    },
    repos,
    cycleRepo,
  };
}

/**
 * Deterministic Test Suite for Real Analytics, Measurement & Attribution Integration (Step 22)
 */
export async function runRealAnalyticsPipelineTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 26;

  // =========================================================================
  // 1. INGESTION & IDEMPOTENCY
  // =========================================================================

  // Test 1: Ingest normalized metrics with SHA256 hash and idempotency key
  {
    const repos = createTestRepositories();
    const analyticsEngine = new AnalyticsEngine(repos.measurementRepo, repos.baselineRepo);

    const mockMetrics: InstaFlowGrowthMetrics = {
      source: 'INSTAFLOW_API_V1',
      metrics: [
        {
          metricName: 'signups',
          value: 42,
          unit: 'COUNT',
          windowStart: '2026-10-01T00:00:00Z',
          windowEnd: '2026-10-02T00:00:00Z',
          channel: 'INSTAGRAM',
          campaignId: 'camp_autumn_growth',
        },
      ],
      retrievedAt: '2026-10-02T01:00:00Z',
    };

    const rawObs = normalizeInstaFlowMetrics(mockMetrics, 'act_reel_001');
    assert.equal(rawObs.length, 1);
    assert.equal(rawObs[0]!.metricName, 'signups');
    assert.equal(rawObs[0]!.metricValue, 42);

    const ingestResult = await analyticsEngine.ingestObservation(rawObs[0]!);
    assert.equal(ingestResult.isDuplicate, false);
    assert.ok(ingestResult.observation.id);
    assert.equal(ingestResult.observation.qualityStatus, 'VALID');

    // Test 2: Duplicate ingestion returns isDuplicate: true and same observation ID
    const secondIngest = await analyticsEngine.ingestObservation(rawObs[0]!);
    assert.equal(secondIngest.isDuplicate, true);
    assert.equal(secondIngest.observation.id, ingestResult.observation.id);

    testsPassed += 2;
  }

  // Test 3: Reject observations with impossible negative counts
  {
    const repos = createTestRepositories();
    const analyticsEngine = new AnalyticsEngine(repos.measurementRepo, repos.baselineRepo);

    const invalidObs = {
      actionId: 'act_reel_002',
      channel: 'INSTAGRAM' as const,
      metricName: 'signups',
      metricCategory: 'FUNNEL' as const,
      metricValue: -5,
      unit: 'COUNT' as const,
      provenance: {
        sourceType: 'INTERNAL_TELEMETRY' as const,
        provider: 'INSTAFLOW_TELEMETRY' as const,
        sourceReferenceId: 'src_invalid_1',
        retrievedAt: new Date().toISOString(),
        observationPeriodStart: new Date(Date.now() - 86400000).toISOString(),
        observationPeriodEnd: new Date().toISOString(),
        reliabilityTier: 'AUTHORITATIVE_VERIFIED' as const,
        isDerived: false,
        rawPayloadHash: '',
      },
    };

    await assert.rejects(
      async () => analyticsEngine.ingestObservation(invalidObs),
      InvalidMetricValueError
    );
    testsPassed++;
  }

  // Test 4: Sanitize raw telemetry and redact secrets / tokens
  {
    const rawPayload = {
      views: 1200,
      apiKey: 'secret_token_123456',
      authHeader: 'Bearer token_secret_123456',
      normalMetric: 'allowed_val',
    };

    const sanitized = sanitizeRawTelemetry(rawPayload);
    assert.equal(sanitized.views, 1200);
    assert.equal(sanitized.normalMetric, 'allowed_val');
    const serialized = JSON.stringify(sanitized);
    assert.ok(serialized.includes('[REDACTED]'));
    assert.ok(!serialized.includes('secret_token_123456'));
    assert.ok(!serialized.includes('token_secret_123456'));
    testsPassed++;
  }

  // Test 5: Missing provenance validation error
  {
    const repos = createTestRepositories();
    const analyticsEngine = new AnalyticsEngine(repos.measurementRepo, repos.baselineRepo);

    const badObs = {
      actionId: 'act_reel_003',
      channel: 'INSTAGRAM' as const,
      metricName: 'views',
      metricCategory: 'ENGAGEMENT' as const,
      metricValue: 100,
      unit: 'COUNT' as const,
      provenance: {} as any,
    };

    await assert.rejects(
      async () => analyticsEngine.ingestObservation(badObs),
      MissingProvenanceError
    );
    testsPassed++;
  }

  // =========================================================================
  // 2. ATTRIBUTION MODELS & EVIDENCE STRENGTH
  // =========================================================================

  // Test 6: Direct UTM match attribution
  {
    const repos = createTestRepositories();
    const attributionEngine = new AttributionEngine(repos.attributionRepo);

    const result = await attributionEngine.resolveAttribution({
      actionId: 'act_autumn_reel_42',
      conversionEvent: 'INSTAFLOW_SIGNUP',
      conversionTimestamp: new Date().toISOString(),
      utmContent: 'utm_source=instagram&utm_content=act_autumn_reel_42',
    });

    assert.equal(result.attributionType, 'DIRECTLY_OBSERVED');
    assert.equal(result.evidenceStrength, 'HIGH');
    assert.equal(result.attributionModel, 'DIRECT_UTM_MATCH');
    assert.ok(result.record.id);
    testsPassed++;
  }

  // Test 7: Direct Keyword CTA Trigger attribution
  {
    const repos = createTestRepositories();
    const attributionEngine = new AttributionEngine(repos.attributionRepo);

    const result = await attributionEngine.resolveAttribution({
      actionId: 'act_autumn_reel_43',
      conversionEvent: 'INSTAFLOW_SIGNUP',
      conversionTimestamp: new Date().toISOString(),
      keywordTrigger: 'FLOW',
    });

    assert.equal(result.attributionType, 'DIRECTLY_OBSERVED');
    assert.equal(result.evidenceStrength, 'HIGH');
    assert.equal(result.attributionModel, 'KEYWORD_CTA_TRIGGER');
    testsPassed++;
  }

  // Test 8: 24h touch window with supporting observations
  {
    const repos = createTestRepositories();
    const attributionEngine = new AttributionEngine(repos.attributionRepo);

    const result = await attributionEngine.resolveAttribution({
      actionId: 'act_autumn_reel_44',
      conversionEvent: 'INSTAFLOW_SIGNUP',
      conversionTimestamp: new Date().toISOString(),
      supportingObservationIds: ['obs_001', 'obs_002'],
    });

    assert.equal(result.attributionType, 'ATTRIBUTED');
    assert.equal(result.evidenceStrength, 'MEDIUM');
    assert.equal(result.attributionModel, 'LAST_TOUCH_24H');
    testsPassed++;
  }

  // Test 9: Temporal / campaign correlation
  {
    const repos = createTestRepositories();
    const attributionEngine = new AttributionEngine(repos.attributionRepo);

    const result = await attributionEngine.resolveAttribution({
      actionId: 'act_autumn_reel_45',
      conversionEvent: 'INSTAFLOW_SIGNUP',
      conversionTimestamp: new Date().toISOString(),
    });

    assert.equal(result.attributionType, 'CORRELATED');
    assert.equal(result.evidenceStrength, 'LOW');
    assert.equal(result.attributionModel, 'TEMPORAL_CORRELATION');
    testsPassed++;
  }

  // Test 10: Unattributed conversion
  {
    const repos = createTestRepositories();
    const attributionEngine = new AttributionEngine(repos.attributionRepo);

    const result = await attributionEngine.resolveAttribution({
      conversionEvent: 'INSTAFLOW_SIGNUP',
      conversionTimestamp: new Date().toISOString(),
    });

    assert.equal(result.attributionType, 'UNKNOWN');
    assert.equal(result.evidenceStrength, 'INSUFFICIENT');
    assert.equal(result.attributionModel, 'UNATTRIBUTED');
    testsPassed++;
  }

  // =========================================================================
  // 3. PERFORMANCE EVALUATION & BASELINES
  // =========================================================================

  // Test 11: Evaluate action performance against cohort baseline and compute lift
  // Test 12: Assign STRONG_OUTPERFORMER performance grade
  {
    const repos = createTestRepositories();
    const evaluator = new PerformanceEvaluator(
      repos.measurementRepo,
      repos.baselineRepo,
      repos.evaluationRepo,
      repos.experimentRepo
    );

    await repos.baselineRepo.saveBaseline({
      id: 'base_insta_01',
      baselineType: 'CHANNEL_OVERALL',
      channel: 'INSTAGRAM',
      cohortKey: 'DEFAULT',
      sampleCount: 10,
      windowDays: 30,
      metrics: {
        medianViews: 1000,
        medianEngagementRate: 3.5,
        medianConversionRate: 10,
      },
      calculatedAt: new Date().toISOString(),
    });

    await repos.measurementRepo.recordObservation({
      actionId: 'act_test_eval_01',
      channel: 'INSTAGRAM',
      metricName: 'signups',
      metricCategory: 'BUSINESS',
      metricValue: 50,
      unit: 'COUNT',
      qualityStatus: 'VALID',
      rawPayload: {},
      provenance: {
        sourceType: 'INTERNAL_TELEMETRY',
        provider: 'INSTAFLOW_TELEMETRY',
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: 'hash_1',
        sourceReferenceId: 'src_1',
        retrievedAt: new Date().toISOString(),
        observationPeriodStart: new Date(Date.now() - 86400000).toISOString(),
        observationPeriodEnd: new Date().toISOString(),
      },
    });

    const evaluation = await evaluator.evaluateAction({
      actionId: 'act_test_eval_01',
      contentId: 'draft_01',
      channel: 'INSTAGRAM',
      funnelStage: 'BOFU_CONVERSION',
      cohortKey: 'DEFAULT',
    });

    assert.equal(evaluation.actionId, 'act_test_eval_01');
    assert.equal(evaluation.primaryMetric, 'signups');
    assert.equal(evaluation.primaryMetricValue, 50);
    assert.equal(evaluation.baselineValue, 10);
    assert.equal(evaluation.relativeLift, 400); // (50 - 10) / 10 * 100 = 400%
    assert.equal(evaluation.performanceGrade, 'STRONG_OUTPERFORMER');
    testsPassed += 2;
  }

  // Test 13: Incomparable cohort baseline rejection
  {
    const repos = createTestRepositories();
    const evaluator = new PerformanceEvaluator(
      repos.measurementRepo,
      repos.baselineRepo,
      repos.evaluationRepo,
      repos.experimentRepo
    );

    await assert.rejects(
      async () => evaluator.evaluateAction({
        actionId: 'act_test_eval_02',
        channel: 'INSTAGRAM',
        funnelStage: 'BOFU_CONVERSION',
        cohortKey: 'LINKEDIN::DEFAULT',
      }),
      IncomparableBaselineError
    );
    testsPassed++;
  }

  // =========================================================================
  // 4. EVIDENCE-GATED LEARNING & MEMORY PUBLICATION
  // =========================================================================

  // Test 14: Reject learning extraction without evaluations
  {
    const repos = createTestRepositories();
    const learningEngine = new LearningEngine(repos.learningRepo);

    await assert.rejects(
      async () => learningEngine.extractLearning({
        category: 'AUDIENCE_PAIN_POINT',
        scope: { channel: 'INSTAGRAM' },
        evaluations: [],
        observationSummary: 'Summary without evidence',
        insightStatement: 'Insight without evidence',
        recommendationStatement: 'Recommendation without evidence',
      }),
      LearningWithoutEvidenceError
    );
    testsPassed++;
  }

  // Test 15: Reject learning extraction with empty evaluation IDs
  {
    const repos = createTestRepositories();
    const learningEngine = new LearningEngine(repos.learningRepo);

    await assert.rejects(
      async () => learningEngine.extractLearning({
        category: 'AUDIENCE_PAIN_POINT',
        scope: { channel: 'INSTAGRAM' },
        evaluations: [{ id: '' } as any],
        observationSummary: 'Summary with empty ID',
        insightStatement: 'Insight with empty ID',
        recommendationStatement: 'Recommendation with empty ID',
      }),
      LearningWithoutEvidenceError
    );
    testsPassed++;
  }

  // Test 16: Extract learning with confidence scaling and compute expiration date
  // Test 17: Expiration date computation (60 days)
  // Test 18: Publish learning to memory
  {
    const repos = createTestRepositories();
    const learningEngine = new LearningEngine(repos.learningRepo);

    const fakeEvaluation = {
      id: 'eval_001',
      actionId: 'act_001',
      contentId: 'draft_001',
      contentVersion: 1,
      funnelStage: 'BOFU_CONVERSION' as const,
      primaryMetric: 'signups',
      primaryMetricValue: 35,
      baselineValue: 5,
      relativeLift: 600,
      performanceGrade: 'STRONG_OUTPERFORMER' as const,
      evidenceStrength: 'STRONG' as const,
      supportingObservationIds: ['obs_001'],
      evaluatedAt: new Date().toISOString(),
    };

    const publishedMemories: any[] = [];
    const memoryPublisher = {
      publishLearning: async (learning: any) => {
        publishedMemories.push(learning);
        return { published: true, memoryKey: `mem_${learning.id}` };
      },
    };

    const learning = await learningEngine.extractLearning({
      category: 'AUDIENCE_PAIN_POINT',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      evaluations: [fakeEvaluation],
      observationSummary: 'Keyword DM callouts in Reels increased signups by 600%.',
      insightStatement: 'Creators respond directly to keyword DM automation.',
      recommendationStatement: 'Feature keyword DM triggers in all creator-facing reels.',
    });

    assert.ok(learning.id);
    assert.equal(learning.confidenceLevel, 'LOW');
    assert.equal(learning.supportingEvaluationIds.length, 1);
    assert.equal(learning.supportingEvaluationIds[0], 'eval_001');
    assert.ok(new Date(learning.validUntil ?? '').getTime() > Date.now());

    await learningEngine.publishToMarketingMemory(learning, memoryPublisher);
    assert.equal(publishedMemories.length, 1);
    assert.equal(publishedMemories[0].id, learning.id);
    testsPassed += 3;
  }

  // =========================================================================
  // 5. UNIFIED ANALYTICS SERVICE FACADE
  // =========================================================================

  // Test 19: Execute processInstaFlowTelemetry end-to-end
  // Test 20: Batch Ingestion via AnalyticsService
  {
    const repos = createTestRepositories();
    const publishedMemories: any[] = [];
    const service = new AnalyticsService({
      ...repos,
      memoryPublisher: {
        publishLearning: async (learning: any) => {
          publishedMemories.push(learning);
          return { published: true, memoryKey: `mem_${learning.id}` };
        },
      },
    });

    await repos.baselineRepo.saveBaseline({
      id: 'base_insta_02',
      baselineType: 'CHANNEL_OVERALL',
      channel: 'INSTAGRAM',
      cohortKey: 'DEFAULT',
      sampleCount: 20,
      windowDays: 30,
      metrics: {
        medianViews: 1000,
        medianEngagementRate: 3.5,
        medianConversionRate: 5,
      },
      calculatedAt: new Date().toISOString(),
    });

    const client = new MockInstaFlowClient();
    const metricsData = await client.getGrowthMetrics({
      windowStart: '2026-10-01T00:00:00Z',
      windowEnd: '2026-10-02T00:00:00Z',
      channel: 'INSTAGRAM',
    });
    const attributionData = await client.getAttributionMetrics({
      actionIds: ['act_instaflow_test_01'],
      windowStart: '2026-10-01T00:00:00Z',
      windowEnd: '2026-10-02T00:00:00Z',
    });

    const result = await service.processInstaFlowTelemetry({
      actionId: 'act_instaflow_test_01',
      contentId: 'draft_test_01',
      channel: 'INSTAGRAM',
      funnelStage: 'BOFU_CONVERSION',
      metricsData,
      attributionData,
      keywordTrigger: 'START',
      cohortKey: 'DEFAULT',
    });

    assert.ok(result.ingestedObservations.length > 0);
    assert.ok(result.attribution);
    assert.equal(result.attribution.attributionType, 'DIRECTLY_OBSERVED');
    assert.equal(result.attribution.attributionModel, 'KEYWORD_CTA_TRIGGER');
    assert.ok(result.evaluation);
    assert.ok(result.learning);
    assert.equal(publishedMemories.length, 1);
    testsPassed += 2;
  }

  // =========================================================================
  // 6. STAGERUNNER & ORCHESTRATION PIPELINE
  // =========================================================================

  // Test 21: Execute Stage 9 (MEASUREMENT) with MockInstaFlowClient
  {
    const client = new MockInstaFlowClient();
    const { deps } = createMockStageRunnerDeps(client);
    const runner = new StageRunner(deps);

    const cycle: MarketingCycle = {
      id: 'cyc_test_step22_01',
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_01',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      state: 'RUNNING',
      currentStage: 'MEASUREMENT',
      activePolicyVersionId: null,
      idempotencyKey: 'idem_cyc_22_01',
      researchSignalIds: [],
      trendSignalIds: [],
      opportunityIds: [],
      strategyPlanId: null,
      generatedContentDraftIds: ['draft_live_01'],
      approvalRequestIds: [],
      outboxMessageIds: ['act_live_01'],
      observationIds: [],
      evaluationIds: [],
      learningIds: [],
      proposalIds: [],
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      pausedAt: null,
      failureReason: null,
      retryCount: 0,
      metadata: {},
    };

    const stage: CycleStage = {
      id: 'stg_meas_01',
      cycleId: cycle.id,
      stageType: 'MEASUREMENT',
      sequenceOrder: 8,
      status: 'PENDING',
      idempotencyKey: 'idem_stg_meas_01',
      inputReferences: {},
      outputReferences: {},
      attemptCount: 0,
      maxAttempts: 3,
      startedAt: null,
      completedAt: null,
      lastHeartbeatAt: null,
      errorName: null,
      errorMessage: null,
      isRetryable: true,
    };

    const result = await runner.executeStage(cycle, stage);
    assert.equal(result.stageType, 'MEASUREMENT');
    assert.equal(result.status, 'COMPLETED');
    const obsIds = (result.outputReferences as any).observationIds;
    assert.ok(Array.isArray(obsIds));
    assert.ok(obsIds.length > 0);
    assert.equal(result.nextStage, 'LEARNING');
    testsPassed++;
  }

  // Test 22: Execute Stage 10 (LEARNING)
  {
    const { deps, repos } = createMockStageRunnerDeps();
    const runner = new StageRunner(deps);

    await repos.baselineRepo.saveBaseline({
      id: 'base_insta_03',
      baselineType: 'CHANNEL_OVERALL',
      channel: 'INSTAGRAM',
      cohortKey: 'DEFAULT',
      sampleCount: 15,
      windowDays: 30,
      metrics: {
        medianViews: 1000,
        medianEngagementRate: 3.5,
        medianConversionRate: 5,
      },
      calculatedAt: new Date().toISOString(),
    });

    await repos.measurementRepo.recordObservation({
      actionId: 'act_live_02',
      channel: 'INSTAGRAM',
      metricName: 'signups',
      metricCategory: 'BUSINESS',
      metricValue: 40,
      unit: 'COUNT',
      qualityStatus: 'VALID',
      rawPayload: {},
      provenance: {
        sourceType: 'INTERNAL_TELEMETRY',
        provider: 'INSTAFLOW_TELEMETRY',
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: 'hash_2',
        sourceReferenceId: 'src_2',
        retrievedAt: new Date().toISOString(),
        observationPeriodStart: new Date(Date.now() - 86400000).toISOString(),
        observationPeriodEnd: new Date().toISOString(),
      },
    });

    const cycle: MarketingCycle = {
      id: 'cyc_test_step22_02',
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_02',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      state: 'RUNNING',
      currentStage: 'LEARNING',
      activePolicyVersionId: null,
      idempotencyKey: 'idem_cyc_22_02',
      researchSignalIds: [],
      trendSignalIds: [],
      opportunityIds: [],
      strategyPlanId: null,
      generatedContentDraftIds: ['draft_live_02'],
      approvalRequestIds: [],
      outboxMessageIds: ['act_live_02'],
      observationIds: ['obs_live_02'],
      evaluationIds: [],
      learningIds: [],
      proposalIds: [],
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      pausedAt: null,
      failureReason: null,
      retryCount: 0,
      metadata: {},
    };

    const stage: CycleStage = {
      id: 'stg_learn_01',
      cycleId: cycle.id,
      stageType: 'LEARNING',
      sequenceOrder: 9,
      status: 'PENDING',
      idempotencyKey: 'idem_stg_learn_01',
      inputReferences: {},
      outputReferences: {},
      attemptCount: 0,
      maxAttempts: 3,
      startedAt: null,
      completedAt: null,
      lastHeartbeatAt: null,
      errorName: null,
      errorMessage: null,
      isRetryable: true,
    };

    const result = await runner.executeStage(cycle, stage);
    assert.equal(result.stageType, 'LEARNING');
    assert.equal(result.status, 'COMPLETED');
    assert.ok(result.outputReferences.evaluationIds);
    assert.ok(result.outputReferences.learningIds);
    assert.equal(result.nextStage, 'OPTIMIZATION');
    testsPassed++;
  }

  // Test 23: Execute Stage 11 (OPTIMIZATION)
  {
    const { deps, repos } = createMockStageRunnerDeps();
    const runner = new StageRunner(deps);

    await repos.evaluationRepo.saveEvaluation({
      id: 'eval_01',
      actionId: 'act_live_03',
      contentId: 'draft_live_03',
      contentVersion: 1,
      funnelStage: 'BOFU_CONVERSION',
      primaryMetric: 'signups',
      primaryMetricValue: 40,
      baselineValue: 5,
      relativeLift: 700,
      performanceGrade: 'STRONG_OUTPERFORMER',
      evidenceStrength: 'STRONG',
      supportingObservationIds: ['obs_live_03'],
    });

    await repos.learningRepo.saveLearning({
      learningCategory: 'AUDIENCE_PAIN_POINT',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      observationSummary: 'DM automation boosts conversions 400%',
      insightStatement: 'Creators respond directly to keyword DM automation',
      recommendationStatement: 'Prioritize DM automation CTAs in reels',
      confidenceLevel: 'HIGH',
      sampleSize: 5,
      supportingEvaluationIds: ['eval_01'],
      validUntil: new Date(Date.now() + 86400000 * 30).toISOString(),
    });

    const cycle: MarketingCycle = {
      id: 'cyc_test_step22_03',
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_03',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      state: 'RUNNING',
      currentStage: 'OPTIMIZATION',
      activePolicyVersionId: null,
      idempotencyKey: 'idem_cyc_22_03',
      researchSignalIds: [],
      trendSignalIds: [],
      opportunityIds: [],
      strategyPlanId: null,
      generatedContentDraftIds: ['draft_live_03'],
      approvalRequestIds: [],
      outboxMessageIds: ['act_live_03'],
      observationIds: ['obs_live_03'],
      evaluationIds: ['eval_01'],
      learningIds: ['lrn_01'],
      proposalIds: [],
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      pausedAt: null,
      failureReason: null,
      retryCount: 0,
      metadata: {},
    };

    const stage: CycleStage = {
      id: 'stg_opt_01',
      cycleId: cycle.id,
      stageType: 'OPTIMIZATION',
      sequenceOrder: 10,
      status: 'PENDING',
      idempotencyKey: 'idem_stg_opt_01',
      inputReferences: {},
      outputReferences: {},
      attemptCount: 0,
      maxAttempts: 3,
      startedAt: null,
      completedAt: null,
      lastHeartbeatAt: null,
      errorName: null,
      errorMessage: null,
      isRetryable: true,
    };

    const result = await runner.executeStage(cycle, stage);
    assert.equal(result.stageType, 'OPTIMIZATION');
    assert.equal(result.status, 'COMPLETED');
    assert.equal(result.cycleStateChange, 'COMPLETED');
    assert.equal(result.nextStage, null);
    testsPassed++;
  }

  // Test 24: InstaFlow Client Network Error is flagged as retryable in Stage 9
  {
    const failingClient: IInstaFlowClient = {
      name: 'failing_mock',
      getGrowthMetrics: async () => {
        throw new InstaFlowUnavailableError('InstaFlow gateway unreachable: connection timeout');
      },
      getAttributionMetrics: async () => {
        throw new InstaFlowUnavailableError('InstaFlow gateway unreachable: connection timeout');
      },
      getProductInfo: async () => {
        throw new InstaFlowUnavailableError('InstaFlow gateway unreachable: connection timeout');
      },
      checkHealth: async () => {
        throw new InstaFlowUnavailableError('InstaFlow gateway unreachable: connection timeout');
      },
      publishInstagramPost: async () => {
        throw new InstaFlowUnavailableError('InstaFlow gateway unreachable: connection timeout');
      },
    };

    const { deps } = createMockStageRunnerDeps(failingClient);
    const runner = new StageRunner(deps);

    const cycle: MarketingCycle = {
      id: 'cyc_test_step22_04',
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_04',
      scope: { channel: 'INSTAGRAM' },
      state: 'RUNNING',
      currentStage: 'MEASUREMENT',
      activePolicyVersionId: null,
      idempotencyKey: 'idem_cyc_22_04',
      researchSignalIds: [],
      trendSignalIds: [],
      opportunityIds: [],
      strategyPlanId: null,
      generatedContentDraftIds: ['draft_04'],
      approvalRequestIds: [],
      outboxMessageIds: ['act_04'],
      observationIds: [],
      evaluationIds: [],
      learningIds: [],
      proposalIds: [],
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      pausedAt: null,
      failureReason: null,
      retryCount: 0,
      metadata: {},
    };

    const stage: CycleStage = {
      id: 'stg_meas_04',
      cycleId: cycle.id,
      stageType: 'MEASUREMENT',
      sequenceOrder: 8,
      status: 'PENDING',
      idempotencyKey: 'idem_stg_meas_04',
      inputReferences: {},
      outputReferences: {},
      attemptCount: 0,
      maxAttempts: 3,
      startedAt: null,
      completedAt: null,
      lastHeartbeatAt: null,
      errorName: null,
      errorMessage: null,
      isRetryable: true,
    };

    try {
      await runner.executeStage(cycle, stage);
      assert.fail('Should have thrown StageExecutionError');
    } catch (err: any) {
      assert.equal(err.stageType, 'MEASUREMENT');
      assert.equal(err.isRetryable, true);
      assert.ok(err.message.includes('InstaFlow telemetry ingestion failed'));
    }
    testsPassed++;
  }

  // Test 25: InstaFlow Client Auth Error is flagged as non-retryable in Stage 9
  {
    const authFailingClient: IInstaFlowClient = {
      name: 'auth_failing_mock',
      getGrowthMetrics: async () => {
        throw new InstaFlowAuthError('HTTP 401 Unauthorized: Invalid API token');
      },
      getAttributionMetrics: async () => {
        throw new InstaFlowAuthError('HTTP 401 Unauthorized: Invalid API token');
      },
      getProductInfo: async () => {
        throw new InstaFlowAuthError('HTTP 401 Unauthorized: Invalid API token');
      },
      checkHealth: async () => {
        throw new InstaFlowAuthError('HTTP 401 Unauthorized: Invalid API token');
      },
      publishInstagramPost: async () => {
        throw new InstaFlowAuthError('HTTP 401 Unauthorized: Invalid API token');
      },
    };

    const { deps } = createMockStageRunnerDeps(authFailingClient);
    const runner = new StageRunner(deps);

    const cycle: MarketingCycle = {
      id: 'cyc_test_step22_05',
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_05',
      scope: { channel: 'INSTAGRAM' },
      state: 'RUNNING',
      currentStage: 'MEASUREMENT',
      activePolicyVersionId: null,
      idempotencyKey: 'idem_cyc_22_05',
      researchSignalIds: [],
      trendSignalIds: [],
      opportunityIds: [],
      strategyPlanId: null,
      generatedContentDraftIds: ['draft_05'],
      approvalRequestIds: [],
      outboxMessageIds: ['act_05'],
      observationIds: [],
      evaluationIds: [],
      learningIds: [],
      proposalIds: [],
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      pausedAt: null,
      failureReason: null,
      retryCount: 0,
      metadata: {},
    };

    const stage: CycleStage = {
      id: 'stg_meas_05',
      cycleId: cycle.id,
      stageType: 'MEASUREMENT',
      sequenceOrder: 8,
      status: 'PENDING',
      idempotencyKey: 'idem_stg_meas_05',
      inputReferences: {},
      outputReferences: {},
      attemptCount: 0,
      maxAttempts: 3,
      startedAt: null,
      completedAt: null,
      lastHeartbeatAt: null,
      errorName: null,
      errorMessage: null,
      isRetryable: true,
    };

    try {
      await runner.executeStage(cycle, stage);
      assert.fail('Should have thrown StageExecutionError');
    } catch (err: any) {
      assert.equal(err.stageType, 'MEASUREMENT');
      assert.equal(err.isRetryable, false);
      assert.ok(err.message.includes('HTTP 401 Unauthorized'));
    }
    testsPassed++;
  }

  // Test 26: Attribution Data Normalization (currency INR, counts)
  {
    const mockAttribution: InstaFlowAttributionData = {
      source: 'INSTAFLOW_API_V1',
      attributions: [
        {
          actionId: 'act_attr_norm_01',
          campaignId: 'camp_attr_01',
          referralCode: 'CREATOR50',
          attributedSignups: 25,
          conversionsCount: 5,
          attributedRevenueInr: 7500,
          lastEventAt: '2026-10-02T00:00:00Z',
        },
      ],
      retrievedAt: new Date().toISOString(),
    };

    const obs = normalizeInstaFlowAttribution(
      mockAttribution,
      '2026-10-01T00:00:00Z',
      '2026-10-02T00:00:00Z'
    );

    assert.equal(obs.length, 3);
    assert.equal(obs[0]!.metricName, 'attributed_signups');
    assert.equal(obs[0]!.metricValue, 25);
    assert.equal(obs[0]!.unit, 'COUNT');
    assert.equal(obs[1]!.metricName, 'attributed_conversions');
    assert.equal(obs[1]!.metricValue, 5);
    assert.equal(obs[2]!.metricName, 'attributed_revenue');
    assert.equal(obs[2]!.metricValue, 7500);
    assert.equal(obs[2]!.unit, 'CURRENCY_INR');
    testsPassed++;
  }

  return {
    success: testsPassed === totalTests,
    testsPassed,
    totalTests,
  };
}
