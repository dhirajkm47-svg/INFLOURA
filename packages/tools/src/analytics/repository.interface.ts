import type {
  AttributionRecord,
  BaselineBenchmark,
  CreateMarketingExperimentInput,
  CreateMarketingLearningInput,
  CreateMeasurementObservationInput,
  CreatePerformanceEvaluationInput,
  ExperimentStatus,
  MarketingExperiment,
  MarketingLearningRecord,
  MeasurementObservation,
  PerformanceEvaluation,
} from '@infloura/schemas';

export interface MeasurementFilterOptions {
  actionId?: string | undefined;
  channel?: string | undefined;
  metricName?: string | undefined;
  qualityStatus?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface IMeasurementRepository {
  recordObservation(
    input: CreateMeasurementObservationInput & { id?: string; idempotencyKey?: string },
    workerFencing?: any,
    testHooks?: any
  ): Promise<MeasurementObservation>;
  getById(id: string): Promise<MeasurementObservation | null>;
  getByIdempotencyKey(key: string): Promise<MeasurementObservation | null>;
  listByActionId(actionId: string): Promise<MeasurementObservation[]>;
  list(filter?: MeasurementFilterOptions): Promise<MeasurementObservation[]>;
}

export interface IBaselineRepository {
  saveBaseline(baseline: BaselineBenchmark): Promise<BaselineBenchmark>;
  getByCohort(channel: string, cohortKey: string): Promise<BaselineBenchmark | null>;
  list(): Promise<BaselineBenchmark[]>;
}

export interface IExperimentRepository {
  createExperiment(input: CreateMarketingExperimentInput & { id?: string }): Promise<MarketingExperiment>;
  getById(id: string): Promise<MarketingExperiment | null>;
  updateStatus(
    id: string,
    status: ExperimentStatus,
    outcome?: { winnerVariantId?: string | null; outcomeConfidence?: string; summary?: Record<string, unknown> }
  ): Promise<MarketingExperiment | null>;
  list(): Promise<MarketingExperiment[]>;
}

export interface IPerformanceEvaluationRepository {
  saveEvaluation(
    input: CreatePerformanceEvaluationInput & { id?: string },
    workerFencing?: any,
    testHooks?: any
  ): Promise<PerformanceEvaluation>;
  getById(id: string): Promise<PerformanceEvaluation | null>;
  listByActionId(actionId: string): Promise<PerformanceEvaluation[]>;
  listByStrategyId(strategyId: string): Promise<PerformanceEvaluation[]>;
  list(): Promise<PerformanceEvaluation[]>;
}

export interface ILearningRepository {
  saveLearning(input: CreateMarketingLearningInput & { id?: string }): Promise<MarketingLearningRecord>;
  updateLearning?(id: string, updates: Partial<MarketingLearningRecord>): Promise<MarketingLearningRecord | null>;
  getById(id: string): Promise<MarketingLearningRecord | null>;
  listValidLearnings(category?: string): Promise<MarketingLearningRecord[]>;
  list(): Promise<MarketingLearningRecord[]>;
}

export interface IAttributionRepository {
  recordAttribution(record: AttributionRecord): Promise<AttributionRecord>;
  getById(id: string): Promise<AttributionRecord | null>;
  listByActionId(actionId: string): Promise<AttributionRecord[]>;
  list(): Promise<AttributionRecord[]>;
}
