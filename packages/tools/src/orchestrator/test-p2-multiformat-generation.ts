import path from 'node:path';
import assert from 'node:assert/strict';
import {
  CampaignBriefSchema,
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
  CorruptedDraftStructuredContentError,
} from '@infloura/database';
import {
  MarketingOrchestrator,
  InMemoryCycleRepository,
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
import {
  InMemoryOptimizationRepository,
  OptimizationEngine,
  PolicyRegistry,
} from '../optimization/index.js';
import {
  WebResearchTool,
  MockWebResearchProvider,
  type IWebResearchProvider,
} from '../web-research/index.js';
import { TrendIntelligenceEngine } from '../trend-intelligence/index.js';
import { MarketingOpportunityEngine } from '../opportunity-engine/index.js';
import { ContentStrategyEngine } from '../content-strategy/index.js';
import {
  ContentGenerationEngine,
  MockContentGenerationProvider,
  UnsupportedPlatformFormatError,
  buildOllamaPrompt,
  validateCampaignPlatformFormats,
} from '../content-generation/index.js';

function createGlowLabMultiFormatBrief(): CampaignBrief {
  return CampaignBriefSchema.parse({
    businessName: 'GlowLab Botanics',
    productSummary: 'Refillable vitamin-C barrier serum formulated for humid urban climates',
    targetAudience: 'Beauty creators and urban skincare shoppers aged 24-38',
    marketingObjective: 'Drive summer launch waitlist signups',
    platforms: ['INSTAGRAM', 'LINKEDIN', 'YOUTUBE_SHORTS', 'BLOG'],
    desiredFormats: ['SHORT_VIDEO_SCRIPT', 'CAROUSEL_OUTLINE', 'POST', 'ARTICLE'],
    brandVoice: 'Clinical clarity paired with warm, grounded guidance',
    keyConstraints: [
      'No medical cure claims',
      'Highlight refillable aluminum packaging accurately',
    ],
  });
}

function createInMemoryHarness(provider: IWebResearchProvider) {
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

  const webResearchTool = new WebResearchTool({ provider });
  const trendEngine = new TrendIntelligenceEngine();
  const opportunityEngine = new MarketingOpportunityEngine();
  const contentStrategyEngine = new ContentStrategyEngine();
  const contentGenerationEngine = new ContentGenerationEngine(new MockContentGenerationProvider());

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
  });

  return { cycleRepo, approvalRepo, outboxRepo, orchestrator, contentStrategyEngine, contentGenerationEngine };
}

/**
 * Focused Verification Suite for Working Prototype P2:
 * Stage 5 Eligibility, Multi-Format Generation, Mock Brief Parameterization, and SQLite Persistence.
 */
export async function runP2MultiFormatGenerationTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 10;

  // Test 1: Campaign Brief Stage 5 eligibility via isolated ASSUMPTION_ASSISTED exception
  // (using single-domain live research -> QUALIFIED opp, NEVER mutated to READY_FOR_STRATEGY)
  {
    const singleDomainProvider: IWebResearchProvider = {
      name: 'searxng-live',
      version: '1.0.0',
      checkAvailability: async () => 'AVAILABLE',
      search: async () => ({
        results: [
          {
            title: 'Creator Skincare Demand for Vitamin-C Barrier Serum',
            url: 'https://skincareweekly.example.com/vitamin-c-humidity',
            snippet: 'Beauty creators and urban skincare shoppers seek refillable vitamin-C serums.',
            publishedDate: new Date(Date.now() - 86400_000).toISOString(),
            score: 0.92,
          },
        ],
        totalResults: 1,
      }),
    };

    const h = createInMemoryHarness(singleDomainProvider);
    const brief = createGlowLabMultiFormatBrief();
    const cycle = await h.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {},
      brief,
      mockSimulations: { autoApproveHumanReview: false },
    });

    assert.equal(cycle.state, 'WAITING_FOR_APPROVAL');
    assert.equal(cycle.currentStage, 'HUMAN_APPROVAL');
    assert.equal(cycle.outboxMessageIds.length, 0, 'No external publishing/outbox allowed during P2 generation');
    const outboxAll = await h.outboxRepo.list();
    assert.equal(outboxAll.length, 0, 'Outbox repository must remain empty');

    const s3 = await h.cycleRepo.getStageByType(cycle.id, 'OPPORTUNITY_ANALYSIS');
    const s5 = await h.cycleRepo.getStageByType(cycle.id, 'CONTENT_GENERATION');
    const opp = (s3?.outputReferences['opportunities'] as any[])[0];
    assert.notEqual(opp.lifecycle, 'READY_FOR_STRATEGY', 'Opportunity lifecycle must NEVER be forged to READY_FOR_STRATEGY');
    assert.equal(s5?.status, 'COMPLETED');
    assert.equal((s5?.outputReferences['generatedContentDraftIds'] as string[]).length, 6);
    testsPassed++;
  }

  // Test 2: Legacy Stage 5 strict eligibility fails closed even if strategyProvenance is forged on a non-brief cycle
  {
    const h = createInMemoryHarness(new MockWebResearchProvider());
    const cycle = await h.orchestrator.startCycle({
      triggerType: 'SCHEDULED_CRON',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      executionMode: 'STEP_BY_STEP',
    });
    await h.orchestrator.resumeCycle({ cycleId: cycle.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
    await h.orchestrator.resumeCycle({ cycleId: cycle.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
    await h.orchestrator.resumeCycle({ cycleId: cycle.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

    const s3 = await h.cycleRepo.getStageByType(cycle.id, 'OPPORTUNITY_ANALYSIS');
    const s4 = await h.cycleRepo.getStageByType(cycle.id, 'CONTENT_STRATEGY');
    const opps = s3!.outputReferences['opportunities'] as any[];
    await h.cycleRepo.maintenanceUpdateStageUnfenced(s3!.id, {
      outputReferences: { opportunities: [{ ...opps[0], lifecycle: 'QUALIFIED' }] },
    });
    const strats = s4!.outputReferences['strategies'] as any[];
    await h.cycleRepo.maintenanceUpdateStageUnfenced(s4!.id, {
      outputReferences: {
        strategies: [
          {
            ...strats[0],
            strategyProvenance: {
              mode: 'ASSUMPTION_ASSISTED',
              isAssumptionAssisted: true,
              researchProvenance: 'MOCK_RESEARCH',
              opportunityLifecycle: 'QUALIFIED',
              assumptionsUsed: [],
            },
          },
        ],
        strategyPlanId: strats[0].id,
      },
    });

    const failed = await h.orchestrator.resumeCycle({ cycleId: cycle.id });
    const s5 = await h.cycleRepo.getStageByType(cycle.id, 'CONTENT_GENERATION');
    assert.equal(failed.state, 'FAILED');
    assert.equal(s5?.status, 'FAILED');
    testsPassed++;
  }

  // Test 3: Sensitive / non-LOW-risk assumption-assisted strategy rejected at Stage 5
  {
    const h = createInMemoryHarness(new MockWebResearchProvider());
    const brief = createGlowLabMultiFormatBrief();
    const cycle = await h.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {},
      brief,
      executionMode: 'STEP_BY_STEP',
    });
    await h.orchestrator.resumeCycle({ cycleId: cycle.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
    await h.orchestrator.resumeCycle({ cycleId: cycle.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
    await h.orchestrator.resumeCycle({ cycleId: cycle.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

    const s3 = await h.cycleRepo.getStageByType(cycle.id, 'OPPORTUNITY_ANALYSIS');
    const opps = s3!.outputReferences['opportunities'] as any[];
    await h.cycleRepo.maintenanceUpdateStageUnfenced(s3!.id, {
      outputReferences: {
        opportunities: [{ ...opps[0], risk: 'MEDIUM', lifecycle: 'QUALIFIED' }],
      },
    });

    const failed = await h.orchestrator.resumeCycle({ cycleId: cycle.id });
    const s5 = await h.cycleRepo.getStageByType(cycle.id, 'CONTENT_GENERATION');
    assert.equal(failed.state, 'FAILED');
    assert.equal(s5?.status, 'FAILED');
    assert.ok(s5?.errorMessage?.includes('non-low risk'));
    testsPassed++;
  }

  // Test 4: Multiple platform/format combinations + documented skips
  {
    const engine = new ContentGenerationEngine(new MockContentGenerationProvider());
    const stratEngine = new ContentStrategyEngine();
    const brief = createGlowLabMultiFormatBrief();
    const stratRes = await stratEngine.generate({
      opportunities: [],
      campaignBriefContext: brief,
      allowAssumptionAssistedStrategy: true,
      researchProvenance: 'BRIEF_ONLY_ASSUMPTION',
    });

    const multiRes = await engine.generateMultiFormatForBrief({
      strategy: stratRes.strategies[0]!,
      brief,
    });

    // 4 platforms x 4 formats = 16 combinations:
    // 6 supported: IG+VIDEO(REEL), IG+CAROUSEL, LI+CAROUSEL, LI+POST, YT+VIDEO(SHORT), BLOG+ARTICLE
    // 10 incompatible -> explicitly documented in skippedCombinations (never silently substituted)
    assert.equal(multiRes.drafts.length, 6);
    assert.equal(multiRes.skippedCombinations.length, 10);
    assert.equal(multiRes.summary.requestedCombinationsCount, 16);

    const pairs = multiRes.drafts.map((d) => `${d.platform}::${d.format}::${d.content.contentType}`);
    assert.ok(pairs.includes('INSTAGRAM::SHORT_VIDEO_SCRIPT::INSTAGRAM_REEL'));
    assert.ok(pairs.includes('INSTAGRAM::CAROUSEL_OUTLINE::INSTAGRAM_CAROUSEL'));
    assert.ok(pairs.includes('LINKEDIN::CAROUSEL_OUTLINE::LINKEDIN_CAROUSEL'));
    assert.ok(pairs.includes('LINKEDIN::POST::LINKEDIN_POST'));
    assert.ok(pairs.includes('YOUTUBE_SHORTS::SHORT_VIDEO_SCRIPT::YOUTUBE_SHORT'));
    assert.ok(pairs.includes('BLOG::ARTICLE::BLOG_POST'));
    testsPassed++;
  }

  // Test 5: Unsupported platform/format combination rejected cleanly
  {
    assert.throws(
      () => validateCampaignPlatformFormats(['YOUTUBE_SHORTS'], ['ARTICLE']),
      (err: any) => err instanceof UnsupportedPlatformFormatError
    );
    assert.throws(
      () => validateCampaignPlatformFormats(['INSTAGRAM', 'LINKEDIN'], ['POST'], { strictCompatibility: true }),
      (err: any) => err instanceof UnsupportedPlatformFormatError && err.skippedCombinations.length === 1
    );

    const h = createInMemoryHarness(new MockWebResearchProvider());
    const incompatibleBrief: CampaignBrief = {
      ...createGlowLabMultiFormatBrief(),
      platforms: ['YOUTUBE_SHORTS'],
      desiredFormats: ['ARTICLE'],
    };
    const failedCycle = await h.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {},
      brief: incompatibleBrief,
    });
    const s5 = await h.cycleRepo.getStageByType(failedCycle.id, 'CONTENT_GENERATION');
    assert.equal(failedCycle.state, 'FAILED');
    assert.equal(s5?.status, 'FAILED');
    assert.ok(s5?.errorMessage?.includes('No supported platform/format combinations'));
    testsPassed++;
  }

  // Test 6: Brief-specific mock generation & prompt builder contain zero hardcoded InstaFlow copy
  {
    const engine = new ContentGenerationEngine(new MockContentGenerationProvider());
    const stratEngine = new ContentStrategyEngine();
    const brief = createGlowLabMultiFormatBrief();
    const stratRes = await stratEngine.generate({
      opportunities: [],
      campaignBriefContext: brief,
      allowAssumptionAssistedStrategy: true,
      researchProvenance: 'BRIEF_ONLY_ASSUMPTION',
    });
    const strategy = stratRes.strategies[0]!;

    const multiRes = await engine.generateMultiFormatForBrief({ strategy, brief });
    for (const item of multiRes.drafts) {
      const serialized = JSON.stringify(item.content).toLowerCase();
      assert.equal(serialized.includes('instaflow'), false, `Draft ${item.platform}/${item.format} leaked InstaFlow`);
      assert.ok(item.content.title.includes('GlowLab Botanics'));
      assert.equal(item.content.qualityReport.claimSafetyPassed, true);
      assert.equal(item.content.qualityReport.productFactsVerified, true);
      assert.ok(item.content.visualSuggestions.some((v) => v.toLowerCase().includes('creative suggestion')));
    }

    const promptOut = buildOllamaPrompt({
      strategy,
      contentType: 'INSTAGRAM_CAROUSEL',
      variant: 'DIRECT',
      brandVoice: { tone: 'EMPOWERING_PRACTICAL', targetReadingGradeLevel: 7, styleGuidelines: { useShortParagraphs: true, avoidFluffAndBuzzwords: true, leadWithProblemOrInsight: true, emphasizeTimeSavingsAndSpeed: true }, forbiddenWords: [] },
      verifiedProductFacts: [{ factId: 'f1', featureName: brief.businessName, verifiedCapability: brief.productSummary, complianceRule: 'None' }],
      formatConstraints: { maxCaptionLength: 2200, maxReelDurationSeconds: 60, minReelBeats: 2, maxReelBeats: 6, minCarouselSlides: 3, maxCarouselSlides: 10, requireKeywordCta: true },
    });
    assert.equal(promptOut.systemPrompt.toLowerCase().includes('instaflow'), false);
    assert.equal(promptOut.userPrompt.toLowerCase().includes('instaflow'), false);
    testsPassed++;
  }

  // Tests 7, 8, 9, 10: Real SQLite end-to-end persistence, structured JSON round-trip, migration evolution, corrupted JSON guard, legacy draft compatibility
  {
    const testDir = path.resolve('./.infloura/test-p2-db');
    const testDbPath = path.join(testDir, `p2-multiformat-${Date.now()}.db`);
    const dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });

    try {
      // Simulate pre-P2 content_drafts table first, then run initializeSchema to verify idempotent additive migration
      dbInstance.exec(`
        CREATE TABLE content_drafts (
          id TEXT PRIMARY KEY,
          opportunity_id TEXT,
          platform TEXT NOT NULL,
          format TEXT NOT NULL,
          status TEXT NOT NULL,
          hook TEXT NOT NULL,
          body TEXT NOT NULL,
          call_to_action TEXT,
          hashtags TEXT NOT NULL,
          visual_suggestions TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      const now = new Date().toISOString();
      dbInstance.sqlite
        .prepare(
          `INSERT INTO content_drafts (id, opportunity_id, platform, format, status, hook, body, hashtags, visual_suggestions, payload_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'drf_legacy_pre_p2',
          null,
          'INSTAGRAM',
          'POST',
          'DRAFT',
          JSON.stringify({ hookText: 'Legacy Hook' }),
          'Legacy body copy',
          JSON.stringify(['#legacy']),
          JSON.stringify(['Legacy visual']),
          'hash_legacy_001',
          now,
          now
        );

      initializeSchema(dbInstance);

      // Seed active Step 70 orchestrator lease required by SqliteCycleRepository.acquireLock
      const expiresIso = new Date(Date.now() + 300_000).toISOString();
      const leaseNowIso = new Date().toISOString();
      dbInstance.sqlite
        .prepare(
          `INSERT INTO worker_process_leases (
            role, owner_instance_id, process_id, hostname,
            lease_epoch, lease_expires_at, created_at, updated_at
          ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)`
        )
        .run(expiresIso, leaseNowIso, leaseNowIso);

      const draftsRepo = new SqliteContentDraftRepository(dbInstance.db);
      // Test 10a: Pre-existing legacy draft retrieves cleanly after migration
      const preExisting = await draftsRepo.getById('drf_legacy_pre_p2');
      assert.ok(preExisting);
      assert.equal(preExisting.platform, 'INSTAGRAM');
      assert.equal(preExisting.format, 'POST');
      assert.equal(preExisting.cycleId, null);
      assert.equal(preExisting.structuredContent, null);

      // Test 10b: Legacy create() without P2 optional fields stays compatible
      const newLegacy = await draftsRepo.create({
        platform: 'INSTAGRAM',
        format: 'POST',
        status: 'DRAFT',
        hook: { hookText: 'Compat Hook' },
        body: 'Compat Body',
        hashtags: ['#compat'],
        visualSuggestions: ['Cue'],
        payloadHash: 'hash_compat_002',
      });
      assert.equal(newLegacy.cycleId, null);
      assert.equal(newLegacy.title, null);

      // Run full durable orchestrator through SQLite through Stages 1 -> 7
      const cycleRepo = new SqliteCycleRepository(dbInstance.db);
      const approvalRepo = new SqliteApprovalRepository(dbInstance.db);
      const approvalService = new ApprovalService(approvalRepo);
      const outboxRepo = new SqliteOutboxRepository(dbInstance);
      const executionGateway = new ExecutionGateway(approvalRepo, outboxRepo);
      const measurementRepo = new SqliteMeasurementRepository(dbInstance.db);
      const baselineRepo = new SqliteBaselineRepository(dbInstance.db);
      const evaluationRepo = new SqlitePerformanceEvaluationRepository(dbInstance.db);
      const learningRepo = new SqliteLearningRepository(dbInstance.db);
      const experimentRepo = new SqliteExperimentRepository(dbInstance.db);
      const optRepo = new SqliteOptimizationRepository(dbInstance.db);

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
        performanceEvaluator: new PerformanceEvaluator(measurementRepo, baselineRepo, evaluationRepo, experimentRepo),
        learningEngine: new LearningEngine(learningRepo),
        measurementRepo,
        baselineRepo,
        evaluationRepo,
        learningRepo,
        experimentRepo,
        optimizationEngine: new OptimizationEngine(optRepo, approvalRepo),
        policyRegistry: new PolicyRegistry(optRepo),
        draftsRepo,
      });

      const brief = createGlowLabMultiFormatBrief();
      const persistedCycle = await orchestrator.startCycle({
        triggerType: 'MANUAL_OPERATOR',
        scope: {},
        brief,
        mockSimulations: { autoApproveHumanReview: false },
      });

      assert.equal(persistedCycle.state, 'WAITING_FOR_APPROVAL');
      assert.ok(persistedCycle.strategyPlanId);
      assert.equal(persistedCycle.approvalRequestIds.length, 6);

      // Tests 7, 8, 9: Query persisted drafts by cycleId & verify accurate platform, format, title, caption, structuredContent JSON round-trip
      const cycleDrafts = await draftsRepo.list({ cycleId: persistedCycle.id });
      assert.equal(cycleDrafts.length, 6);
      assert.ok(cycleDrafts.every((d) => d.cycleId === persistedCycle.id));
      assert.ok(cycleDrafts.every((d) => d.strategyId === persistedCycle.strategyPlanId));
      assert.ok(cycleDrafts.every((d) => typeof d.title === 'string' && d.title.includes('GlowLab Botanics')));
      assert.ok(cycleDrafts.every((d) => typeof d.caption === 'string' && d.caption.length > 0));
      assert.ok(cycleDrafts.every((d) => d.status === 'PENDING_APPROVAL'));

      const reelDraft = cycleDrafts.find(
        (d) => d.platform === 'INSTAGRAM' && d.format === 'SHORT_VIDEO_SCRIPT'
      );
      const liPostDraft = cycleDrafts.find(
        (d) => d.platform === 'LINKEDIN' && d.format === 'POST'
      );
      const blogDraft = cycleDrafts.find(
        (d) => d.platform === 'BLOG' && d.format === 'ARTICLE'
      );
      assert.ok(reelDraft && Array.isArray((reelDraft.structuredContent as any)?.beats));
      assert.ok(liPostDraft && Array.isArray((liPostDraft.structuredContent as any)?.bulletTakeaways));
      assert.ok(blogDraft && Array.isArray((blogDraft.structuredContent as any)?.sections));
      testsPassed += 3; // Covers Tests 7, 8, and 9

      // Corrupt JSON check: malformed structured_content fails closed instead of silently corrupting retrieved objects
      dbInstance.sqlite
        .prepare('UPDATE content_drafts SET structured_content = ? WHERE id = ?')
        .run('{corrupt-json', reelDraft.id);
      await assert.rejects(
        () => draftsRepo.getById(reelDraft.id),
        (err: any) => err instanceof CorruptedDraftStructuredContentError
      );
      testsPassed++;
    } finally {
      dbInstance.close();
    }
  }

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}

if (
  process.argv[1]?.endsWith('test-p2-multiformat-generation.ts') ||
  process.argv[1]?.endsWith('test-p2-multiformat-generation.js')
) {
  runP2MultiFormatGenerationTests()
    .then((result) => {
      console.log('P2 Multi-Format Generation Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('P2 Multi-Format Generation Tests FAILED:', err);
      process.exit(1);
    });
}
