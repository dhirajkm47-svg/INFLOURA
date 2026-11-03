import crypto from 'node:crypto';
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
import type {
  IAttributionRepository,
  IBaselineRepository,
  IExperimentRepository,
  ILearningRepository,
  IMeasurementRepository,
  IPerformanceEvaluationRepository,
  MeasurementFilterOptions,
} from './repository.interface.js';
import { computeObservationIdempotencyKey } from './hasher.js';

export class InMemoryMeasurementRepository implements IMeasurementRepository {
  private observations: Map<string, MeasurementObservation> = new Map();
  private idempotencyIndex: Map<string, string> = new Map(); // idempotencyKey -> observationId

  async recordObservation(
    input: CreateMeasurementObservationInput & { id?: string; idempotencyKey?: string }
  ): Promise<MeasurementObservation> {
    const idempotencyKey =
      input.idempotencyKey ||
      computeObservationIdempotencyKey({
        provider: input.provenance.provider,
        sourceReferenceId: input.provenance.sourceReferenceId,
        metricName: input.metricName,
        observationPeriodStart: input.provenance.observationPeriodStart,
        observationPeriodEnd: input.provenance.observationPeriodEnd,
      });

    // Atomic idempotency check
    const existingId = this.idempotencyIndex.get(idempotencyKey);
    if (existingId) {
      const existing = this.observations.get(existingId);
      if (existing) {
        return { ...existing };
      }
    }

    const id = input.id || `obs_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const record: MeasurementObservation = {
      id,
      idempotencyKey,
      actionId: input.actionId,
      externalReferenceId: input.externalReferenceId,
      channel: input.channel,
      metricName: input.metricName,
      metricCategory: input.metricCategory,
      metricValue: input.metricValue,
      unit: input.unit,
      provenance: input.provenance,
      qualityStatus: input.qualityStatus || 'VALID',
      qualityReason: input.qualityReason,
      rawPayload: input.rawPayload || {},
      recordedAt: now,
    };

    this.observations.set(id, record);
    this.idempotencyIndex.set(idempotencyKey, id);

    return { ...record };
  }

  async getById(id: string): Promise<MeasurementObservation | null> {
    const record = this.observations.get(id);
    return record ? { ...record } : null;
  }

  async getByIdempotencyKey(key: string): Promise<MeasurementObservation | null> {
    const id = this.idempotencyIndex.get(key);
    if (!id) return null;
    return this.getById(id);
  }

  async listByActionId(actionId: string): Promise<MeasurementObservation[]> {
    return Array.from(this.observations.values())
      .filter((o) => o.actionId === actionId)
      .map((o) => ({ ...o }));
  }

  async list(filter?: MeasurementFilterOptions): Promise<MeasurementObservation[]> {
    let items = Array.from(this.observations.values());
    if (filter?.actionId) items = items.filter((o) => o.actionId === filter.actionId);
    if (filter?.channel) items = items.filter((o) => o.channel === filter.channel);
    if (filter?.metricName) items = items.filter((o) => o.metricName === filter.metricName);
    if (filter?.qualityStatus) items = items.filter((o) => o.qualityStatus === filter.qualityStatus);

    items.sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime());

    const offset = filter?.offset || 0;
    const limit = filter?.limit || items.length;
    return items.slice(offset, offset + limit).map((o) => ({ ...o }));
  }
}

export class InMemoryBaselineRepository implements IBaselineRepository {
  private baselines: Map<string, BaselineBenchmark> = new Map(); // key = `${channel}::${cohortKey}`

  async saveBaseline(baseline: BaselineBenchmark): Promise<BaselineBenchmark> {
    const key = `${baseline.channel}::${baseline.cohortKey}`;
    this.baselines.set(key, { ...baseline });
    return { ...baseline };
  }

  async getByCohort(channel: string, cohortKey: string): Promise<BaselineBenchmark | null> {
    const key = `${channel}::${cohortKey}`;
    const record = this.baselines.get(key);
    return record ? { ...record } : null;
  }

  async list(): Promise<BaselineBenchmark[]> {
    return Array.from(this.baselines.values()).map((b) => ({ ...b }));
  }
}

export class InMemoryExperimentRepository implements IExperimentRepository {
  private experiments: Map<string, MarketingExperiment> = new Map();

  async createExperiment(input: CreateMarketingExperimentInput & { id?: string }): Promise<MarketingExperiment> {
    const id = input.id || `exp_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const record: MarketingExperiment = {
      id,
      name: input.name,
      hypothesis: input.hypothesis,
      primaryMetric: input.primaryMetric,
      secondaryMetrics: input.secondaryMetrics,
      funnelStage: input.funnelStage,
      channel: input.channel,
      minimumSampleSize: input.minimumSampleSize,
      variants: input.variants,
      status: 'DRAFT',
      winnerVariantId: null,
      outcomeConfidence: 'INSUFFICIENT_DATA',
      summary: {},
      createdAt: now,
      updatedAt: now,
    };

    this.experiments.set(id, record);
    return { ...record };
  }

  async getById(id: string): Promise<MarketingExperiment | null> {
    const record = this.experiments.get(id);
    return record ? { ...record } : null;
  }

  async updateStatus(
    id: string,
    status: ExperimentStatus,
    outcome?: { winnerVariantId?: string | null; outcomeConfidence?: string; summary?: Record<string, unknown> }
  ): Promise<MarketingExperiment | null> {
    const record = this.experiments.get(id);
    if (!record) return null;

    const now = new Date().toISOString();
    record.status = status;
    if (outcome?.winnerVariantId !== undefined) record.winnerVariantId = outcome.winnerVariantId;
    if (outcome?.outcomeConfidence) record.outcomeConfidence = outcome.outcomeConfidence as any;
    if (outcome?.summary) record.summary = outcome.summary;
    record.updatedAt = now;

    this.experiments.set(id, record);
    return { ...record };
  }

  async list(): Promise<MarketingExperiment[]> {
    return Array.from(this.experiments.values()).map((e) => ({ ...e }));
  }
}

export class InMemoryPerformanceEvaluationRepository implements IPerformanceEvaluationRepository {
  private evaluations: Map<string, PerformanceEvaluation> = new Map();

  async saveEvaluation(input: CreatePerformanceEvaluationInput & { id?: string }): Promise<PerformanceEvaluation> {
    const id = input.id || `eval_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const record: PerformanceEvaluation = {
      id,
      actionId: input.actionId,
      contentId: input.contentId,
      contentVersion: input.contentVersion,
      strategyId: input.strategyId,
      opportunityId: input.opportunityId,
      funnelStage: input.funnelStage,
      primaryMetric: input.primaryMetric,
      primaryMetricValue: input.primaryMetricValue,
      baselineValue: input.baselineValue,
      relativeLift: input.relativeLift,
      performanceGrade: input.performanceGrade,
      evidenceStrength: input.evidenceStrength,
      supportingObservationIds: input.supportingObservationIds,
      evaluatedAt: now,
    };

    this.evaluations.set(id, record);
    return { ...record };
  }

  async getById(id: string): Promise<PerformanceEvaluation | null> {
    const record = this.evaluations.get(id);
    return record ? { ...record } : null;
  }

  async listByActionId(actionId: string): Promise<PerformanceEvaluation[]> {
    return Array.from(this.evaluations.values())
      .filter((e) => e.actionId === actionId)
      .map((e) => ({ ...e }));
  }

  async listByStrategyId(strategyId: string): Promise<PerformanceEvaluation[]> {
    return Array.from(this.evaluations.values())
      .filter((e) => e.strategyId === strategyId)
      .map((e) => ({ ...e }));
  }

  async list(): Promise<PerformanceEvaluation[]> {
    return Array.from(this.evaluations.values()).map((e) => ({ ...e }));
  }
}

export class InMemoryLearningRepository implements ILearningRepository {
  private learnings: Map<string, MarketingLearningRecord> = new Map();

  async saveLearning(input: CreateMarketingLearningInput & { id?: string }): Promise<MarketingLearningRecord> {
    const id = input.id || `lrn_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const record: MarketingLearningRecord = {
      id,
      learningCategory: input.learningCategory,
      scope: input.scope,
      observationSummary: input.observationSummary,
      insightStatement: input.insightStatement,
      recommendationStatement: input.recommendationStatement,
      confidenceLevel: input.confidenceLevel,
      sampleSize: input.sampleSize,
      supportingEvaluationIds: input.supportingEvaluationIds,
      learningStatus: input.learningStatus || 'ACTIVE',
      evidenceGrade: input.evidenceGrade,
      supersededByLearningId: input.supersededByLearningId,
      contradictedByLearningId: input.contradictedByLearningId,
      validUntil: input.validUntil,
      createdAt: now,
    };

    this.learnings.set(id, record);
    return { ...record };
  }

  async updateLearning(id: string, updates: Partial<MarketingLearningRecord>): Promise<MarketingLearningRecord | null> {
    const existing = this.learnings.get(id);
    if (!existing) return null;
    const updated: MarketingLearningRecord = {
      ...existing,
      ...updates,
      id: existing.id,
      createdAt: existing.createdAt,
    };
    this.learnings.set(id, updated);
    return { ...updated };
  }

  async getById(id: string): Promise<MarketingLearningRecord | null> {
    const record = this.learnings.get(id);
    return record ? { ...record } : null;
  }

  async listValidLearnings(category?: string): Promise<MarketingLearningRecord[]> {
    const nowMs = Date.now();
    let items = Array.from(this.learnings.values()).filter((l) => {
      if (l.validUntil && new Date(l.validUntil).getTime() < nowMs) return false;
      if (l.learningStatus === 'EXPIRED' || l.learningStatus === 'SUPERSEDED' || l.learningStatus === 'ARCHIVED') return false;
      if (category && l.learningCategory !== category) return false;
      return true;
    });

    return items.map((l) => ({ ...l }));
  }

  async list(): Promise<MarketingLearningRecord[]> {
    return Array.from(this.learnings.values()).map((l) => ({ ...l }));
  }
}

export class InMemoryAttributionRepository implements IAttributionRepository {
  private attributions: Map<string, AttributionRecord> = new Map();

  async recordAttribution(record: AttributionRecord): Promise<AttributionRecord> {
    this.attributions.set(record.id, { ...record });
    return { ...record };
  }

  async getById(id: string): Promise<AttributionRecord | null> {
    const record = this.attributions.get(id);
    return record ? { ...record } : null;
  }

  async listByActionId(actionId: string): Promise<AttributionRecord[]> {
    return Array.from(this.attributions.values())
      .filter((a) => a.actionId === actionId)
      .map((a) => ({ ...a }));
  }

  async list(): Promise<AttributionRecord[]> {
    return Array.from(this.attributions.values()).map((a) => ({ ...a }));
  }
}
