import type {
  MarketingLearningRecord,
  PerformanceEvaluation,
  PolicyScope,
} from '@infloura/schemas';
import type {
  IBaselineRepository,
  IExperimentRepository,
  ILearningRepository,
  IMeasurementRepository,
  IPerformanceEvaluationRepository,
  IAttributionRepository,
} from './repository.interface.js';
import type {
  ActionEvaluationInput,
  AttributionResolutionInput,
  AttributionResolutionResult,
  IMemoryPublisher,
  IngestObservationResult,
  LearningExtractionInput,
  LongitudinalEvaluationInput,
  LongitudinalEvaluationResult,
  RawObservationInput,
} from './types.js';
import { AnalyticsEngine } from './analytics-engine.js';
import { AttributionEngine } from './attribution-engine.js';
import { PerformanceEvaluator } from './performance-evaluator.js';
import { LearningEngine } from './learning-engine.js';
import type { InstaFlowAttributionData, InstaFlowGrowthMetrics } from '../instaflow/types.js';
import { normalizeInstaFlowAttribution, normalizeInstaFlowMetrics } from '../instaflow/normalizer.js';

export interface AnalyticsServiceDependencies {
  measurementRepo: IMeasurementRepository;
  baselineRepo: IBaselineRepository;
  attributionRepo: IAttributionRepository;
  evaluationRepo: IPerformanceEvaluationRepository;
  experimentRepo: IExperimentRepository;
  learningRepo: ILearningRepository;
  memoryPublisher?: IMemoryPublisher | undefined;
}

export interface ProcessInstaFlowTelemetryInput {
  actionId: string;
  contentId?: string | undefined;
  channel: string;
  funnelStage: string;
  metricsData?: InstaFlowGrowthMetrics | undefined;
  attributionData?: InstaFlowAttributionData | undefined;
  keywordTrigger?: string | undefined;
  utmContent?: string | undefined;
  cohortKey?: string | undefined;
  scope?: PolicyScope | undefined;
  windowStart?: string | undefined;
  windowEnd?: string | undefined;
}

export interface ProcessTelemetryResult {
  ingestedObservations: IngestObservationResult[];
  attribution?: AttributionResolutionResult | undefined;
  evaluation?: PerformanceEvaluation | undefined;
  learning?: MarketingLearningRecord | undefined;
}

/**
 * Unified Analytics Service orchestrating ingestion, attribution, evaluation,
 * and evidence-backed learning extraction from InstaFlow telemetry.
 */
export class AnalyticsService {
  private readonly analyticsEngine: AnalyticsEngine;
  private readonly attributionEngine: AttributionEngine;
  private readonly performanceEvaluator: PerformanceEvaluator;
  private readonly learningEngine: LearningEngine;
  private readonly memoryPublisher?: IMemoryPublisher | undefined;

  constructor(deps: AnalyticsServiceDependencies) {
    this.analyticsEngine = new AnalyticsEngine(deps.measurementRepo, deps.baselineRepo);
    this.attributionEngine = new AttributionEngine(deps.attributionRepo);
    this.performanceEvaluator = new PerformanceEvaluator(
      deps.measurementRepo,
      deps.baselineRepo,
      deps.evaluationRepo,
      deps.experimentRepo
    );
    this.learningEngine = new LearningEngine(deps.learningRepo);
    this.memoryPublisher = deps.memoryPublisher;
  }

  public getAnalyticsEngine(): AnalyticsEngine {
    return this.analyticsEngine;
  }

  public getAttributionEngine(): AttributionEngine {
    return this.attributionEngine;
  }

  public getPerformanceEvaluator(): PerformanceEvaluator {
    return this.performanceEvaluator;
  }

  public getLearningEngine(): LearningEngine {
    return this.learningEngine;
  }

  /**
   * Ingests a batch of raw observations with idempotency and metric validation.
   */
  public async ingestBatch(observations: RawObservationInput[]): Promise<IngestObservationResult[]> {
    const results: IngestObservationResult[] = [];
    for (const obs of observations) {
      const res = await this.analyticsEngine.ingestObservation(obs);
      results.push(res);
    }
    return results;
  }

  /**
   * Resolves attribution for an action / conversion event.
   */
  public async resolveAttribution(input: AttributionResolutionInput): Promise<AttributionResolutionResult> {
    return this.attributionEngine.resolveAttribution(input);
  }

  /**
   * Evaluates action performance against comparable baseline benchmarks.
   */
  public async evaluateAction(input: ActionEvaluationInput): Promise<PerformanceEvaluation> {
    return this.performanceEvaluator.evaluateAction(input);
  }

  /**
   * Evaluates post-cycle longitudinal performance decay against window-matched baselines.
   */
  public evaluateLongitudinalDrop(input: LongitudinalEvaluationInput): LongitudinalEvaluationResult {
    return this.performanceEvaluator.evaluateLongitudinalDrop(input);
  }

  /**
   * Extracts evidence-gated marketing learnings and optionally publishes to memory.
   */
  public async extractLearning(input: LearningExtractionInput): Promise<MarketingLearningRecord> {
    const learning = await this.learningEngine.extractLearning(input);
    if (this.memoryPublisher) {
      await this.learningEngine.publishToMarketingMemory(learning, this.memoryPublisher);
    }
    return learning;
  }

  /**
   * Processes end-to-end InstaFlow telemetry:
   * 1. Normalizes and ingests growth metrics and attribution telemetry
   * 2. Resolves conversion attribution (direct UTM/keyword or touch window)
   * 3. Evaluates performance against cohort baseline
   * 4. Extracts evidence-gated learning if evaluations meet confidence thresholds
   */
  public async processInstaFlowTelemetry(
    input: ProcessInstaFlowTelemetryInput
  ): Promise<ProcessTelemetryResult> {
    const windowStart = input.windowStart || new Date(Date.now() - 86400000).toISOString();
    const windowEnd = input.windowEnd || new Date().toISOString();
    const rawObservations: RawObservationInput[] = [];

    // 1. Normalize Growth Metrics if provided
    if (input.metricsData) {
      const normalizedMetrics = normalizeInstaFlowMetrics(input.metricsData, input.actionId);
      rawObservations.push(...normalizedMetrics);
    }

    // 2. Normalize Attribution Data if provided
    if (input.attributionData) {
      const normalizedAttr = normalizeInstaFlowAttribution(
        input.attributionData,
        windowStart,
        windowEnd
      );
      rawObservations.push(...normalizedAttr);
    }

    // 3. Ingest Observations
    const ingestedObservations = await this.ingestBatch(rawObservations);
    const validObservationIds = ingestedObservations
      .filter((o) => o.observation.qualityStatus === 'VALID')
      .map((o) => o.observation.id);

    // 4. Resolve Attribution
    let attributionResult: AttributionResolutionResult | undefined;
    if (input.keywordTrigger || input.utmContent || input.attributionData) {
      attributionResult = await this.resolveAttribution({
        actionId: input.actionId,
        contentId: input.contentId,
        conversionEvent: 'INSTAFLOW_SIGNUP',
        conversionTimestamp: windowEnd,
        utmContent: input.utmContent,
        keywordTrigger: input.keywordTrigger,
        supportingObservationIds: validObservationIds,
      });
    }

    // 5. Performance Evaluation
    let evaluation: PerformanceEvaluation | undefined;
    if (ingestedObservations.length > 0) {
      evaluation = await this.evaluateAction({
        actionId: input.actionId,
        contentId: input.contentId || 'draft_instaflow_content',
        channel: input.channel || 'INSTAGRAM',
        funnelStage: input.funnelStage || 'BOFU_CONVERSION',
        cohortKey: input.cohortKey,
      });
    }

    // 6. Evidence-Gated Learning Extraction
    let learning: MarketingLearningRecord | undefined;
    if (evaluation && (evaluation.performanceGrade === 'STRONG_OUTPERFORMER' || evaluation.performanceGrade === 'MODERATE_OUTPERFORMER')) {
      learning = await this.extractLearning({
        category: 'AUDIENCE_PAIN_POINT',
        scope: input.scope || {
          channel: input.channel || 'INSTAGRAM',
          targetAudience: 'CREATORS',
          contentFormat: 'SHORT_FORM_VIDEO',
        },
        evaluations: [evaluation],
        observationSummary: `Action ${input.actionId} achieved ${evaluation.relativeLift}% relative lift in ${evaluation.primaryMetric} (grade: ${evaluation.performanceGrade}).`,
        insightStatement: `Targeted messaging on ${input.channel} with keyword trigger "${input.keywordTrigger || 'CTA'}" outperformed cohort benchmark.`,
        recommendationStatement: `Scale validated messaging structure across similar ${input.channel} campaigns.`,
      });
    }

    return {
      ingestedObservations,
      attribution: attributionResult,
      evaluation,
      learning,
    };
  }
}
