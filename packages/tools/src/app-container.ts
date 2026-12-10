import type { DatabaseInstance } from '@infloura/database';
import {
  SqliteCycleRepository,
  SqliteOutboxRepository,
  SqliteRawSignalRepository,
  SqliteTrendRepository,
  SqliteOpportunityRepository,
  SqliteContentDraftRepository,
  SqliteScheduleRepository,
  SqliteWorkerHeartbeatRepository,
  SqliteApprovalRepository,
  SqliteLearningRepository,
  SqliteMeasurementRepository,
  SqlitePerformanceEvaluationRepository,
  SqliteBaselineRepository,
  SqliteExperimentRepository,
  SqliteOptimizationRepository,
  SqliteAttributionRepository,
  SqliteTelemetryObservationRepository,
  SqliteBrandMemoryRepository,
  SqliteKnowledgeVaultRepository,
} from '@infloura/database';
import type {
  ICycleRepository,
  IApprovalRepository,
  IOutboxRepository,
  IRawSignalRepository,
  ITrendRepository,
  IOpportunityRepository,
  IContentDraftRepository,
  IScheduleRepository,
  IWorkerHeartbeatRepository,
  ITelemetryObservationRepository,
  IBrandMemoryRepository,
  IKnowledgeVaultRepository,
} from '@infloura/database';
import { KnowledgeVaultService } from './knowledge-vault/service.js';

import {
  InMemoryMeasurementRepository,
  InMemoryBaselineRepository,
  InMemoryPerformanceEvaluationRepository,
  InMemoryLearningRepository,
  InMemoryExperimentRepository,
  InMemoryAttributionRepository,
} from './analytics/mock-analytics-repository.js';
import type {
  IMeasurementRepository,
  IBaselineRepository,
  IPerformanceEvaluationRepository,
  ILearningRepository,
  IExperimentRepository,
  IAttributionRepository,
} from './analytics/repository.interface.js';
import { AnalyticsEngine } from './analytics/analytics-engine.js';
import { AttributionEngine } from './analytics/attribution-engine.js';
import { PerformanceEvaluator } from './analytics/performance-evaluator.js';
import { LearningEngine } from './analytics/learning-engine.js';
import { AnalyticsService } from './analytics/analytics-service.js';
import type { IMemoryPublisher } from './analytics/types.js';

import { InMemoryOptimizationRepository } from './optimization/mock-optimization-repository.js';
import type { IOptimizationRepository } from './optimization/repository.interface.js';
import { OptimizationEngine } from './optimization/optimization-engine.js';
import { PolicyRegistry } from './optimization/policy-registry.js';

import { WebResearchTool } from './web-research/tool.js';
import { createWebResearchProvider } from './web-research/provider-factory.js';
import { loadWebResearchConfig } from './web-research/config.js';
import { MockWebResearchProvider } from './web-research/mock-provider.js';
import type { IWebResearchProvider } from './web-research/provider.interface.js';
import { TrendIntelligenceEngine } from './trend-intelligence/engine.js';
import { MarketingOpportunityEngine } from './opportunity-engine/engine.js';
import { ContentStrategyEngine } from './content-strategy/engine.js';
import { ContentGenerationEngine } from './content-generation/engine.js';
import { createContentGenerationProvider } from './content-generation/provider-factory.js';
import type { IContentGenerationProvider } from './content-generation/provider.interface.js';
import { InMemoryApprovalRepository } from './approval/mock-repository.js';
import { ApprovalService } from './approval/service.js';
import { ExecutionGateway } from './execution/gateway.js';
import { MarketingOrchestrator } from './orchestrator/marketing-orchestrator.js';
import { IntervalScheduler } from './scheduler/scheduler.js';
import { MarketingCycleWorker } from './worker/marketing-worker.js';
import { WorkerHeartbeatService } from './worker/heartbeat-service.js';
import { DatabaseProcessLeaseManager } from './execution/process-lease.js';

import type { IInstaFlowClient } from './instaflow/provider.interface.js';
import { createInstaFlowClient } from './instaflow/provider-factory.js';
import { loadInstaFlowConfig } from './instaflow/config.js';

export interface ApplicationContextOptions {
  dbInstance?: DatabaseInstance | undefined;
  processLeaseManager?: DatabaseProcessLeaseManager | undefined;
  cycleRepo?: ICycleRepository | undefined;
  approvalRepo?: IApprovalRepository | undefined;
  outboxRepo?: IOutboxRepository | undefined;
  signalsRepo?: IRawSignalRepository | undefined;
  trendsRepo?: ITrendRepository | undefined;
  opportunitiesRepo?: IOpportunityRepository | undefined;
  draftsRepo?: IContentDraftRepository | undefined;
  scheduleRepo?: IScheduleRepository | undefined;
  heartbeatRepo?: IWorkerHeartbeatRepository | undefined;
  measurementRepo?: IMeasurementRepository | undefined;
  baselineRepo?: IBaselineRepository | undefined;
  evaluationRepo?: IPerformanceEvaluationRepository | undefined;
  learningRepo?: ILearningRepository | undefined;
  experimentRepo?: IExperimentRepository | undefined;
  attributionRepo?: IAttributionRepository | undefined;
  policyRepo?: IOptimizationRepository | undefined;
  observationRepo?: ITelemetryObservationRepository | undefined;
  webResearchProvider?: IWebResearchProvider | undefined;
  webResearchTool?: WebResearchTool | undefined;
  contentGenerationProvider?: IContentGenerationProvider | undefined;
  contentGenerationEngine?: ContentGenerationEngine | undefined;
  approvalService?: ApprovalService | undefined;
  executionGateway?: ExecutionGateway | undefined;
  analyticsService?: AnalyticsService | undefined;
  analyticsEngine?: AnalyticsEngine | undefined;
  performanceEvaluator?: PerformanceEvaluator | undefined;
  learningEngine?: LearningEngine | undefined;
  attributionEngine?: AttributionEngine | undefined;
  optimizationEngine?: OptimizationEngine | undefined;
  policyRegistry?: PolicyRegistry | undefined;
  orchestrator?: MarketingOrchestrator | undefined;
  scheduler?: IntervalScheduler | undefined;
  cycleWorker?: MarketingCycleWorker | undefined;
  heartbeatService?: WorkerHeartbeatService | undefined;
  instaFlowClient?: IInstaFlowClient | undefined;
  memoryPublisher?: IMemoryPublisher | undefined;
  brandMemoryRepo?: IBrandMemoryRepository | undefined;
  knowledgeVaultRepo?: IKnowledgeVaultRepository | undefined;
  knowledgeVaultService?: KnowledgeVaultService | undefined;
  allowImmediateDevWindow?: boolean | undefined;
}

export interface ApplicationRepositories {
  cycles: ICycleRepository;
  approvals: IApprovalRepository;
  outbox: IOutboxRepository;
  signals: IRawSignalRepository;
  trends: ITrendRepository;
  opportunities: IOpportunityRepository;
  drafts: IContentDraftRepository;
  schedules: IScheduleRepository;
  heartbeats: IWorkerHeartbeatRepository;
  measurements: IMeasurementRepository;
  baselines: IBaselineRepository;
  evaluations: IPerformanceEvaluationRepository;
  learnings: ILearningRepository;
  experiments: IExperimentRepository;
  attributions: IAttributionRepository;
  policies: IOptimizationRepository;
  observations: ITelemetryObservationRepository;
  brandMemory?: IBrandMemoryRepository | undefined;
  knowledgeVault?: IKnowledgeVaultRepository | undefined;
}

export interface ApplicationContext {
  orchestrator: MarketingOrchestrator;
  scheduler: IntervalScheduler;
  cycleWorker: MarketingCycleWorker;
  heartbeatService: WorkerHeartbeatService;
  analyticsService: AnalyticsService;
  analyticsEngine: AnalyticsEngine;
  attributionEngine: AttributionEngine;
  performanceEvaluator: PerformanceEvaluator;
  learningEngine: LearningEngine;
  optimizationEngine: OptimizationEngine;
  policyRegistry: PolicyRegistry;
  approvalService: ApprovalService;
  executionGateway: ExecutionGateway;
  webResearchTool: WebResearchTool;
  contentGenerationEngine: ContentGenerationEngine;
  trendEngine: TrendIntelligenceEngine;
  opportunityEngine: MarketingOpportunityEngine;
  contentStrategyEngine: ContentStrategyEngine;
  instaFlowClient: IInstaFlowClient;
  knowledgeVaultService?: KnowledgeVaultService | undefined;
  repositories: ApplicationRepositories;
  db?: DatabaseInstance | undefined;
}

/**
 * Universal Application Composition Root
 * Instantiates the complete suite of domain and application services.
 * Both Fastify API (apps/api) and Background Workers (Step 24) share this exact boundary.
 */
export function createApplicationContext(options?: ApplicationContextOptions): ApplicationContext {
  const db = options?.dbInstance;

  // 1. Resolve Repositories
  const cycleRepo = options?.cycleRepo ?? (db ? new SqliteCycleRepository(db.db) : ({} as ICycleRepository));
  const approvalRepo = options?.approvalRepo ?? (db ? new SqliteApprovalRepository(db.db) : new InMemoryApprovalRepository());
  const outboxRepo = options?.outboxRepo ?? (db ? new SqliteOutboxRepository(db) : ({} as IOutboxRepository));
  const signalsRepo = options?.signalsRepo ?? (db ? new SqliteRawSignalRepository(db.db) : ({} as IRawSignalRepository));
  const trendsRepo = options?.trendsRepo ?? (db ? new SqliteTrendRepository(db.db) : ({} as ITrendRepository));
  const opportunitiesRepo = options?.opportunitiesRepo ?? (db ? new SqliteOpportunityRepository(db.db) : ({} as IOpportunityRepository));
  const draftsRepo = options?.draftsRepo ?? (db ? new SqliteContentDraftRepository(db.db) : ({} as IContentDraftRepository));
  const scheduleRepo = options?.scheduleRepo ?? (db ? new SqliteScheduleRepository(db.db) : ({} as IScheduleRepository));
  const heartbeatRepo = options?.heartbeatRepo ?? (db ? new SqliteWorkerHeartbeatRepository(db.db) : ({} as IWorkerHeartbeatRepository));

  const measurementRepo = options?.measurementRepo ?? (db ? new SqliteMeasurementRepository(db.db) : new InMemoryMeasurementRepository());
  const baselineRepo = options?.baselineRepo ?? (db ? new SqliteBaselineRepository(db.db) : new InMemoryBaselineRepository());
  const evaluationRepo = options?.evaluationRepo ?? (db ? new SqlitePerformanceEvaluationRepository(db.db) : new InMemoryPerformanceEvaluationRepository());
  const learningRepo = options?.learningRepo ?? (db ? new SqliteLearningRepository(db.db) : new InMemoryLearningRepository());
  const experimentRepo = options?.experimentRepo ?? (db ? new SqliteExperimentRepository(db.db) : new InMemoryExperimentRepository());
  const attributionRepo = options?.attributionRepo ?? (db ? new SqliteAttributionRepository(db.db) : new InMemoryAttributionRepository());
  const policyRepo = options?.policyRepo ?? (db ? new SqliteOptimizationRepository(db.db) : new InMemoryOptimizationRepository());
  const observationRepo = options?.observationRepo ?? (db ? new SqliteTelemetryObservationRepository(db) : ({} as ITelemetryObservationRepository));
  const brandMemoryRepo = options?.brandMemoryRepo ?? (db ? new SqliteBrandMemoryRepository(db) : undefined);
  const knowledgeVaultRepo =
    options?.knowledgeVaultRepo ??
    (db?.sqlite ? new SqliteKnowledgeVaultRepository(db.sqlite) : undefined);
  const knowledgeVaultService =
    options?.knowledgeVaultService ??
    (knowledgeVaultRepo ? new KnowledgeVaultService(knowledgeVaultRepo) : undefined);

  const repositories: ApplicationRepositories = {
    cycles: cycleRepo,
    approvals: approvalRepo,
    outbox: outboxRepo,
    signals: signalsRepo,
    trends: trendsRepo,
    opportunities: opportunitiesRepo,
    drafts: draftsRepo,
    schedules: scheduleRepo,
    heartbeats: heartbeatRepo,
    measurements: measurementRepo,
    baselines: baselineRepo,
    evaluations: evaluationRepo,
    learnings: learningRepo,
    experiments: experimentRepo,
    attributions: attributionRepo,
    policies: policyRepo,
    observations: observationRepo,
    brandMemory: brandMemoryRepo,
    knowledgeVault: knowledgeVaultRepo,
  };

  // 2. Resolve Domain Engines & Tools
  let webResearchTool: WebResearchTool;
  let activeProvider: IWebResearchProvider;

  if (options?.webResearchTool) {
    webResearchTool = options.webResearchTool;
    activeProvider = webResearchTool.getProvider();
  } else if (options?.webResearchProvider) {
    activeProvider = options.webResearchProvider;
    webResearchTool = new WebResearchTool({ provider: activeProvider });
  } else {
    activeProvider = createWebResearchProvider();
    webResearchTool = new WebResearchTool({ provider: activeProvider });
  }

  const webResearchConfig = loadWebResearchConfig();
  const isProduction = process.env.NODE_ENV === 'production' || webResearchConfig.nodeEnv === 'production';

  if (isProduction && !webResearchConfig.allowMockResearch) {
    const isMock = (p: IWebResearchProvider | undefined): boolean =>
      p instanceof MockWebResearchProvider ||
      p?.name === 'mock-web-provider' ||
      (p as any)?.isMock === true;

    if (isMock(activeProvider) || (options?.webResearchProvider && isMock(options.webResearchProvider))) {
      throw new Error(
        'ApplicationContext configuration error: Mock web research provider is forbidden in production (NODE_ENV=production). ' +
        'Configure a real search provider or explicitly opt in by setting INFLOURA_ALLOW_MOCK_RESEARCH=true.'
      );
    }
  }
  const trendEngine = new TrendIntelligenceEngine();
  const opportunityEngine = new MarketingOpportunityEngine();
  const contentStrategyEngine = new ContentStrategyEngine();
  const contentGenerationProvider = options?.contentGenerationProvider ?? createContentGenerationProvider();
  const contentGenerationEngine = options?.contentGenerationEngine ?? new ContentGenerationEngine(contentGenerationProvider);
  const approvalService = options?.approvalService ?? new ApprovalService(approvalRepo);
  const executionGateway = options?.executionGateway ?? new ExecutionGateway(approvalRepo, outboxRepo);

  const instaFlowConfig = loadInstaFlowConfig();
  const instaFlowClient = options?.instaFlowClient ?? createInstaFlowClient(instaFlowConfig);

  const analyticsEngine = options?.analyticsEngine ?? new AnalyticsEngine(measurementRepo, baselineRepo);
  const attributionEngine = options?.attributionEngine ?? new AttributionEngine(attributionRepo);
  const performanceEvaluator = options?.performanceEvaluator ?? new PerformanceEvaluator(
    measurementRepo,
    baselineRepo,
    evaluationRepo,
    experimentRepo
  );
  const learningEngine = options?.learningEngine ?? new LearningEngine(learningRepo);

  const analyticsService = options?.analyticsService ?? new AnalyticsService({
    measurementRepo,
    baselineRepo,
    attributionRepo,
    evaluationRepo,
    experimentRepo,
    learningRepo,
    memoryPublisher: options?.memoryPublisher,
  });

  const optimizationEngine = options?.optimizationEngine ?? new OptimizationEngine(policyRepo, approvalRepo);
  const policyRegistry = options?.policyRegistry ?? new PolicyRegistry(policyRepo);

  const effectiveAllowImmediateDevWindow =
    Boolean(options?.allowImmediateDevWindow) && process.env['NODE_ENV'] !== 'production';

  const hasSignalPersistence = typeof (signalsRepo as IRawSignalRepository)?.create === 'function';
  const hasTrendPersistence = typeof (trendsRepo as ITrendRepository)?.create === 'function';
  const hasOpportunityPersistence = typeof (opportunitiesRepo as IOpportunityRepository)?.create === 'function';

  // 3. Resolve Marketing Orchestrator
  const orchestrator = options?.orchestrator ?? new MarketingOrchestrator(cycleRepo, {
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
    instaFlowClient,
    draftsRepo,
    signalsRepo: hasSignalPersistence ? signalsRepo : undefined,
    trendsRepo: hasTrendPersistence ? trendsRepo : undefined,
    opportunitiesRepo: hasOpportunityPersistence ? opportunitiesRepo : undefined,
    telemetryObservationRepo: observationRepo,
    outboxRepo,
    brandMemoryRepo,
    allowImmediateDevWindow: effectiveAllowImmediateDevWindow,
  });

  // 4. Resolve Scheduler & Workers
  if (options?.processLeaseManager) {
    orchestrator.setProcessLeaseManager(options.processLeaseManager);
  }

  const scheduler = options?.scheduler ?? new IntervalScheduler(scheduleRepo, orchestrator);
  const heartbeatService = options?.heartbeatService ?? new WorkerHeartbeatService(heartbeatRepo);
  const cycleWorker =
    options?.cycleWorker ??
    new MarketingCycleWorker(cycleRepo, orchestrator, heartbeatService, {
      processLeaseManager: options?.processLeaseManager,
    });

  if (options?.processLeaseManager) {
    cycleWorker.setProcessLeaseManager(options.processLeaseManager);
  }

  heartbeatService.registerComponent('cycleWorker', {
    name: 'cycleWorker',
    isHealthy: () => !cycleWorker.isStalled(),
    getLastActivityAt: () => cycleWorker.getLastTickAt(),
  });
  heartbeatService.registerComponent('scheduler', {
    name: 'scheduler',
    isHealthy: () => !scheduler.isStalled(),
    getLastActivityAt: () => scheduler.getLastTickAt(),
  });

  return {
    orchestrator,
    scheduler,
    cycleWorker,
    heartbeatService,
    analyticsService,
    analyticsEngine,
    attributionEngine,
    performanceEvaluator,
    learningEngine,
    optimizationEngine,
    policyRegistry,
    approvalService,
    executionGateway,
    webResearchTool,
    contentGenerationEngine,
    trendEngine,
    opportunityEngine,
    contentStrategyEngine,
    instaFlowClient,
    knowledgeVaultService,
    repositories,
    ...(db ? { db } : {}),
  };
}
