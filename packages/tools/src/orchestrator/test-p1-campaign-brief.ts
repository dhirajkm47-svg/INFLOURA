import assert from 'node:assert/strict';
import {
  CampaignBriefSchema,
  type CampaignBrief,
  type IntelligenceReport,
} from '@infloura/schemas';
import {
  InMemoryCycleRepository,
  MarketingOrchestrator,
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
} from '../content-generation/index.js';
import type { ContentStrategy } from '../content-strategy/types.js';
import type { MarketingOpportunity } from '../opportunity-engine/types.js';

function collectStringValues(value: unknown, ignoredKeys: Set<string>, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStringValues(item, ignoredKeys, out);
    }
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (ignoredKeys.has(k)) continue;
      collectStringValues(v, ignoredKeys, out);
    }
  }
  return out;
}

function createGlowLabBrief(): CampaignBrief {
  return {
    businessName: 'GlowLab Botanics',
    productSummary: 'Refillable vitamin-C barrier serum formulated for humid urban climates',
    targetAudience: 'Urban skincare shoppers aged 24-38 seeking minimalist daily routines',
    marketingObjective: 'Drive summer launch waitlist signups',
    platforms: ['INSTAGRAM', 'LINKEDIN'],
    desiredFormats: ['CAROUSEL_OUTLINE', 'SHORT_VIDEO_SCRIPT', 'POST'],
    brandVoice: 'Clinical clarity paired with warm, approachable skincare guidance',
    keyConstraints: [
      'No medical cure claims',
      'Highlight refillable aluminum packaging accurately',
    ],
  };
}

function createHarness(provider: IWebResearchProvider) {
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

  return { cycleRepo, orchestrator, opportunityEngine, contentStrategyEngine };
}

/**
 * Focused Verification Suite for Working Prototype P1:
 * Campaign Brief Contract + Generic Intelligence and Strategy
 */
export async function runP1CampaignBriefTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 10;

  // 1. Valid Campaign Brief acceptance
  {
    const brief = createGlowLabBrief();
    const parsed = CampaignBriefSchema.parse(brief);
    assert.equal(parsed.businessName, 'GlowLab Botanics');
    assert.deepEqual(parsed.platforms, ['INSTAGRAM', 'LINKEDIN']);
    assert.equal(parsed.keyConstraints.length, 2);
    testsPassed++;
  }

  // 2. Invalid or incomplete brief rejection
  {
    const base = createGlowLabBrief();
    const invalidCases: Array<unknown> = [
      { ...base, businessName: '   ' },
      { ...base, productSummary: undefined },
      { ...base, platforms: [] },
      { ...base, platforms: ['TIKTOK_UNSUPPORTED'] },
      { ...base, desiredFormats: [] },
      { ...base, desiredFormats: ['PODCAST_SCRIPT'] },
      { ...base, brandVoice: '' },
      { ...base, unknownField: 'not_allowed' },
    ];
    for (const candidate of invalidCases) {
      const res = CampaignBriefSchema.safeParse(candidate);
      assert.equal(res.success, false, `Expected invalid brief to be rejected: ${JSON.stringify(candidate)}`);
    }
    testsPassed++;
  }

  // 3. Brief persistence and retrieval through existing cycle mechanism
  {
    const h = createHarness(new MockWebResearchProvider());
    const brief = createGlowLabBrief();
    const cycle = await h.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {},
      brief,
      executionMode: 'STEP_BY_STEP',
    });

    const retrieved = await h.cycleRepo.getCycleById(cycle.id);
    assert.ok(retrieved, 'Cycle must be retrievable');
    assert.deepEqual(retrieved.metadata['campaignBrief'], brief);
    testsPassed++;
  }

  // 4. Research query derivation from non-InstaFlow brief
  {
    let capturedQuery = '';
    const spyMock = new MockWebResearchProvider();
    const origSearch = spyMock.search.bind(spyMock);
    spyMock.search = async (query, opts) => {
      capturedQuery = query;
      return origSearch(query, opts);
    };

    const h = createHarness(spyMock);
    const brief = createGlowLabBrief();
    const cycle = await h.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {},
      brief,
      executionMode: 'STEP_BY_STEP',
    });

    assert.ok(capturedQuery.includes('GlowLab Botanics'), `Expected derived query to include businessName, got: "${capturedQuery}"`);
    assert.ok(capturedQuery.includes('vitamin-C barrier serum'));
    assert.ok(!capturedQuery.toLowerCase().includes('social media automation'));
    assert.ok(!capturedQuery.toLowerCase().includes('instaflow'));

    const stage1 = await h.cycleRepo.getStageByType(cycle.id, 'RESEARCH');
    assert.equal(stage1?.status, 'COMPLETED');
    testsPassed++;
  }

  // 5 & 6a. Mock research provenance & strict separation of findings vs assumptions
  {
    const h = createHarness(new MockWebResearchProvider());
    const cycle = await h.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {},
      brief: createGlowLabBrief(),
      executionMode: 'STEP_BY_STEP',
    });
    const stage1 = await h.cycleRepo.getStageByType(cycle.id, 'RESEARCH');
    const intel = stage1?.outputReferences['intelligence'] as IntelligenceReport;

    assert.equal(intel.provenance, 'MOCK_RESEARCH');
    assert.equal(intel.researchFindings.length, 0, 'Mock fixtures must NEVER populate verified researchFindings');
    assert.ok(intel.mockFixtures.length > 0, 'Mock fixtures should still be preserved transparently');
    assert.equal(intel.corroboration.passed, false, 'Mock fixtures cannot claim live external corroboration passed');
    assert.ok(intel.mockFixtures.every((f) => f.isVerifiedExternal === false && f.provenance === 'MOCK_RESEARCH'));
    assert.ok(intel.generatedAssumptions.some((a) => a.category === 'EVIDENCE_GAP'));
    testsPassed++;
  }

  // 6b & 10a. Live research provenance (2 independent GlowLab domains) + zero InstaFlow context leakage
  {
    const now = Date.now();
    const liveProvider: IWebResearchProvider = {
      name: 'tavily-live',
      version: '2.0.0',
      checkAvailability: async () => 'AVAILABLE',
      search: async (query) => ({
        results: [
          {
            title: 'Creator Skincare Report: Refillable Vitamin-C Barrier Serum Demand in Humid Climates',
            url: 'https://dermtrends.org/vitamin-c-humidity-skincare-2026',
            snippet: 'Beauty creators and urban skincare shoppers favor refillable vitamin-C barrier serums in humid climates with summer launch waitlists.',
            publishedDate: new Date(now - 1 * 86400_000).toISOString(),
            score: 0.96,
          },
          {
            title: 'How Beauty Creators Drive Vitamin-C Barrier Serum Waitlists with Refillable Skincare',
            url: 'https://cleanbeautyjournal.com/refillable-serum-adoption',
            snippet: 'Creator education and humid climate barrier serum comparisons drive high summer launch waitlist signups for minimalist shoppers.',
            publishedDate: new Date(now - 2 * 86400_000).toISOString(),
            score: 0.94,
          },
        ],
        totalResults: 2,
        warnings: [`Executed live query: ${query}`],
      }),
    };

    const h = createHarness(liveProvider);
    const brief = createGlowLabBrief();
    const cycle = await h.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {},
      brief,
      executionMode: 'STEP_BY_STEP',
    });
    await h.orchestrator.resumeCycle({ cycleId: cycle.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
    await h.orchestrator.resumeCycle({ cycleId: cycle.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
    await h.orchestrator.resumeCycle({ cycleId: cycle.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

    const stage1 = await h.cycleRepo.getStageByType(cycle.id, 'RESEARCH');
    const stage3 = await h.cycleRepo.getStageByType(cycle.id, 'OPPORTUNITY_ANALYSIS');
    const stage4 = await h.cycleRepo.getStageByType(cycle.id, 'CONTENT_STRATEGY');

    const intel = stage1?.outputReferences['intelligence'] as IntelligenceReport;
    assert.equal(intel.provenance, 'LIVE_RESEARCH');
    assert.equal(intel.corroboration.passed, true);
    assert.equal(intel.corroboration.independentDomainCount, 2);
    assert.equal(intel.researchFindings.length, 2);
    assert.equal(intel.mockFixtures.length, 0);
    assert.ok(intel.researchFindings.every((f) => f.isVerifiedExternal === true && f.corroborated === true));

    const opps = stage3?.outputReferences['opportunities'] as MarketingOpportunity[];
    const strategies = stage4?.outputReferences['strategies'] as ContentStrategy[];
    assert.ok(opps.length >= 1);
    assert.ok(strategies.length >= 1);

    const strategy = strategies[0]!;
    assert.ok(strategy.coreMessage.keyTakeaway.includes('GlowLab Botanics'));
    assert.equal(strategy.strategyProvenance?.mode, 'CORROBORATED_RESEARCH');
    assert.equal(strategy.strategyProvenance?.isAssumptionAssisted, false);

    // Zero hardcoded InstaFlow strings in values of intelligence, opportunities, or strategy
    const ignoredSchemaKeys = new Set(['instaFlowRelevance']);
    const allStrings = [
      ...collectStringValues(intel, ignoredSchemaKeys),
      ...collectStringValues(opps, ignoredSchemaKeys),
      ...collectStringValues(strategy, ignoredSchemaKeys),
    ];
    for (const s of allStrings) {
      assert.equal(
        s.toLowerCase().includes('instaflow'),
        false,
        `Unexpected hardcoded "InstaFlow" leak in non-InstaFlow pipeline output: "${s}"`
      );
    }
    testsPassed += 2; // Tests 6 (provenance separation across mock/live) and 10 (no InstaFlow leakage)
  }

  // 7. Brief-only provenance + single-source assumption-assisted strategy (preserving QUALIFIED lifecycle)
  {
    // 7a. Unavailable provider -> BRIEF_ONLY_ASSUMPTION, zero invented URLs, brief-synthesized strategy
    const unavailableProvider: IWebResearchProvider = {
      name: 'tavily-live',
      version: '2.0.0',
      checkAvailability: async () => 'UNAVAILABLE',
      search: async () => {
        throw new Error('Upstream search quota unavailable');
      },
    };

    const hBrief = createHarness(unavailableProvider);
    const brief = createGlowLabBrief();
    const cycleBriefOnly = await hBrief.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {},
      brief,
      executionMode: 'STEP_BY_STEP',
    });
    await hBrief.orchestrator.resumeCycle({ cycleId: cycleBriefOnly.id, executionMode: 'STEP_BY_STEP' }); // Stage 2
    await hBrief.orchestrator.resumeCycle({ cycleId: cycleBriefOnly.id, executionMode: 'STEP_BY_STEP' }); // Stage 3
    await hBrief.orchestrator.resumeCycle({ cycleId: cycleBriefOnly.id, executionMode: 'STEP_BY_STEP' }); // Stage 4

    const s1 = await hBrief.cycleRepo.getStageByType(cycleBriefOnly.id, 'RESEARCH');
    const s4 = await hBrief.cycleRepo.getStageByType(cycleBriefOnly.id, 'CONTENT_STRATEGY');
    const intelBrief = s1?.outputReferences['intelligence'] as IntelligenceReport;
    const stratsBrief = s4?.outputReferences['strategies'] as ContentStrategy[];

    assert.equal(intelBrief.provenance, 'BRIEF_ONLY_ASSUMPTION');
    assert.equal(intelBrief.researchFindings.length, 0);
    assert.equal(intelBrief.mockFixtures.length, 0);
    assert.equal(intelBrief.corroboration.passed, false);
    assert.equal(intelBrief.corroboration.independentDomainCount, 0);

    assert.equal(stratsBrief.length, 1);
    const briefStrat = stratsBrief[0]!;
    assert.equal(briefStrat.supportingEvidenceUrls.length, 0, 'Must NOT invent URLs in brief-only mode');
    assert.equal(briefStrat.strategyProvenance?.mode, 'ASSUMPTION_ASSISTED');
    assert.equal(briefStrat.strategyProvenance?.isAssumptionAssisted, true);
    assert.equal(briefStrat.strategyProvenance?.researchProvenance, 'BRIEF_ONLY_ASSUMPTION');
    assert.equal(briefStrat.strategyProvenance?.opportunityLifecycle, 'BRIEF_SYNTHESIZED');
    assert.ok(briefStrat.rationale.governanceNotes.some((n) => n.includes('No medical cure claims')));

    const ignoredKeys = new Set(['instaFlowRelevance']);
    for (const val of collectStringValues(briefStrat, ignoredKeys)) {
      assert.equal(val.toLowerCase().includes('instaflow'), false, `Unexpected InstaFlow leak: "${val}"`);
    }

    // 7b. Single-source live provider -> uncorroborated opp stays QUALIFIED (never READY_FOR_STRATEGY),
    // while Stage 4 produces ASSUMPTION_ASSISTED strategy referencing QUALIFIED lifecycle
    const singleDomainProvider: IWebResearchProvider = {
      name: 'searxng-live',
      version: '1.0.0',
      checkAvailability: async () => 'AVAILABLE',
      search: async () => ({
        results: [
          {
            title: 'Vitamin C Serum Trends for Humid Skincare Routines',
            url: 'https://skincareweekly.example.com/vitamin-c-humidity',
            snippet: 'Urban skincare shoppers seek breathable vitamin-C serums in humid climates.',
            publishedDate: new Date(Date.now() - 86400_000).toISOString(),
            score: 0.9,
          },
        ],
        totalResults: 1,
      }),
    };
    const hSingle = createHarness(singleDomainProvider);
    const cycleSingle = await hSingle.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {},
      brief,
      executionMode: 'STEP_BY_STEP',
    });
    await hSingle.orchestrator.resumeCycle({ cycleId: cycleSingle.id, executionMode: 'STEP_BY_STEP' });
    await hSingle.orchestrator.resumeCycle({ cycleId: cycleSingle.id, executionMode: 'STEP_BY_STEP' });
    await hSingle.orchestrator.resumeCycle({ cycleId: cycleSingle.id, executionMode: 'STEP_BY_STEP' });

    const singleS1 = await hSingle.cycleRepo.getStageByType(cycleSingle.id, 'RESEARCH');
    const singleS3 = await hSingle.cycleRepo.getStageByType(cycleSingle.id, 'OPPORTUNITY_ANALYSIS');
    const singleS4 = await hSingle.cycleRepo.getStageByType(cycleSingle.id, 'CONTENT_STRATEGY');
    const singleIntel = singleS1?.outputReferences['intelligence'] as IntelligenceReport;
    const singleOpps = singleS3?.outputReferences['opportunities'] as MarketingOpportunity[];
    const singleStrats = singleS4?.outputReferences['strategies'] as ContentStrategy[];

    assert.equal(singleIntel.provenance, 'LIVE_RESEARCH');
    assert.equal(singleIntel.corroboration.passed, false);
    assert.equal(singleIntel.corroboration.independentDomainCount, 1);
    assert.equal(singleOpps.length, 1);
    assert.notEqual(singleOpps[0]!.lifecycle, 'READY_FOR_STRATEGY', 'Uncorroborated opp must NOT be promoted to READY_FOR_STRATEGY');
    assert.equal(singleStrats[0]!.strategyProvenance?.mode, 'ASSUMPTION_ASSISTED');
    assert.equal(singleStrats[0]!.strategyProvenance?.isAssumptionAssisted, true);

    testsPassed++;
  }

  // 8. Strict default corroboration behavior remains unchanged
  {
    const engine = new ContentStrategyEngine();
    const oppEngine = new MarketingOpportunityEngine();
    const singleTrend = {
      id: 'trd_strict_check',
      title: 'Single Source Instagram Growth Note',
      summary: 'Single source note',
      category: 'INSTAGRAM' as const,
      lifecycle: 'EMERGING' as const,
      keywords: ['instagram', 'growth', 'dm', 'automation'],
      score: {
        evidenceStrength: 0.7,
        sourceDiversity: 0.0,
        recencyScore: 0.9,
        instaFlowRelevance: 0.9,
        confidenceScore: 0.65,
      },
      evidence: [
        {
          sourceUrl: 'https://single-domain.example.com/note',
          domain: 'single-domain.example.com',
          title: 'Single Source Instagram Growth Note',
          snippet: 'DM automation workflow note',
          retrievedAt: new Date().toISOString(),
          isPrimarySource: true,
          isSyndicated: false,
        },
      ],
      sourceCount: 1,
      uniqueDomainCount: 1,
      explanation: 'Single domain test',
      observedAt: new Date().toISOString(),
      warnings: [],
    };
    const evaluated = await oppEngine.evaluate({ trendSignals: [singleTrend] });
    const opp = evaluated.opportunities[0]!;
    assert.equal(opp.lifecycle, 'QUALIFIED', 'OpportunityEngine must strictly cap uncorroborated trends at QUALIFIED');

    const strictStratRes = await engine.generate({ opportunities: [opp] });
    assert.equal(strictStratRes.strategies[0]!.status, 'MONITOR_ONLY');
    assert.equal(strictStratRes.summary.activeStrategiesCount, 0);
    testsPassed++;
  }

  // 9. Legacy cycles without CampaignBrief remain compatible
  {
    let legacyQuery = '';
    const legacyMock = new MockWebResearchProvider();
    const orig = legacyMock.search.bind(legacyMock);
    legacyMock.search = async (q, opts) => {
      legacyQuery = q;
      return orig(q, opts);
    };

    const h = createHarness(legacyMock);
    const legacyCycle = await h.orchestrator.startCycle({
      triggerType: 'SCHEDULED_CRON',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      mockSimulations: { autoApproveHumanReview: true },
    });

    assert.equal(legacyCycle.state, 'COMPLETED');
    assert.equal(legacyQuery, 'INSTAGRAM');
    assert.equal(legacyCycle.metadata['campaignBrief'], undefined);

    const legacyStage4 = await h.cycleRepo.getStageByType(legacyCycle.id, 'CONTENT_STRATEGY');
    const legacyStrat = (legacyStage4?.outputReferences['strategies'] as ContentStrategy[])[0]!;
    assert.ok(legacyStrat.coreMessage.keyTakeaway.includes('Instagram DM workflows'));
    testsPassed++;
  }

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}

if (
  process.argv[1]?.endsWith('test-p1-campaign-brief.ts') ||
  process.argv[1]?.endsWith('test-p1-campaign-brief.js')
) {
  runP1CampaignBriefTests()
    .then((result) => {
      console.log('P1 Campaign Brief Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('P1 Campaign Brief Tests FAILED:', err);
      process.exit(1);
    });
}
