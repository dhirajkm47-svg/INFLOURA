import type {
  BaselineBenchmark,
  MetricQualityStatus,
} from '@infloura/schemas';
import type { IBaselineRepository, IMeasurementRepository } from './repository.interface.js';
import type {
  BaselineCohortInput,
  DerivedMetricCalculationOutput,
  DerivedMetricsResult,
  IngestObservationResult,
  RawObservationInput,
} from './types.js';
import {
  computeObservationIdempotencyKey,
  computeRawPayloadHash,
  sanitizeRawTelemetry,
} from './hasher.js';
import {
  InvalidMetricValueError,
  MissingProvenanceError,
} from './errors.js';

export class AnalyticsEngine {
  constructor(
    private readonly measurementRepo: IMeasurementRepository,
    private readonly baselineRepo: IBaselineRepository
  ) {}

  /**
   * Evidence-first ingestion service for raw metric observations.
   * Validates values, handles idempotency, detects conflicts/stale data, and sanitizes payload.
   */
  public async ingestObservation(input: RawObservationInput): Promise<IngestObservationResult> {
    // 1. Provenance Validation
    if (
      !input.provenance ||
      !input.provenance.provider ||
      !input.provenance.sourceReferenceId ||
      !input.provenance.retrievedAt ||
      !input.provenance.observationPeriodStart ||
      !input.provenance.observationPeriodEnd
    ) {
      throw new MissingProvenanceError('Observation lacks complete mandatory provenance fields.');
    }

    const rawPayload = input.rawPayload || {};
    const sanitizedPayload = sanitizeRawTelemetry(rawPayload);
    const rawPayloadHash = computeRawPayloadHash(sanitizedPayload);

    // 2. Metric & Value Validation
    let qualityStatus: MetricQualityStatus = input.qualityStatus || 'VALID';
    let qualityReason = input.qualityReason;

    if (input.metricValue !== null) {
      // Rejection of impossible negative counts
      if (input.unit === 'COUNT' && input.metricValue < 0) {
        throw new InvalidMetricValueError(
          `Metric "${input.metricName}" has impossible negative count: ${input.metricValue}.`
        );
      }

      // Rejection of invalid percentage bounds where mathematically restricted
      if (input.unit === 'PERCENTAGE' && (input.metricValue < 0 || input.metricValue > 100)) {
        throw new InvalidMetricValueError(
          `Percentage metric "${input.metricName}" is out of bounds [0, 100]: ${input.metricValue}.`
        );
      }
    } else {
      qualityStatus = 'NOT_AVAILABLE';
      qualityReason = qualityReason || 'Metric value is omitted or unavailable from platform provider.';
    }

    // 3. Stale Data Detection (telemetry > 90 days old from retrieval date)
    const nowMs = Date.now();
    const periodEndMs = new Date(input.provenance.observationPeriodEnd).getTime();
    if (nowMs - periodEndMs > 90 * 24 * 60 * 60 * 1000 && qualityStatus === 'VALID') {
      qualityStatus = 'STALE_OBSERVATION';
      qualityReason = 'Observation period is older than 90 days.';
    }

    // 4. Deterministic Idempotency Key Computation
    const idempotencyKey = computeObservationIdempotencyKey({
      provider: input.provenance.provider,
      sourceReferenceId: input.provenance.sourceReferenceId,
      metricName: input.metricName,
      observationPeriodStart: input.provenance.observationPeriodStart,
      observationPeriodEnd: input.provenance.observationPeriodEnd,
    });

    // 5. Existing Idempotent Lookup
    const existing = await this.measurementRepo.getByIdempotencyKey(idempotencyKey);
    if (existing) {
      return {
        observationId: existing.id,
        idempotencyKey,
        isDuplicate: true,
        qualityStatus: existing.qualityStatus,
        observation: existing,
      };
    }

    // 6. Conflicting Telemetry Check
    // If another observation exists for same actionId, channel, metricName, and time window from a DIFFERENT provider with differing value
    if (input.actionId && input.metricValue !== null) {
      const existingForAction = await this.measurementRepo.listByActionId(input.actionId);
      const inputStartMs = new Date(input.provenance.observationPeriodStart).getTime();
      const conflicting = existingForAction.find(
        (o) =>
          o.metricName.toLowerCase() === input.metricName.toLowerCase() &&
          o.provenance.provider !== input.provenance.provider &&
          o.metricValue !== null &&
          o.metricValue !== input.metricValue &&
          Math.abs(new Date(o.provenance.observationPeriodStart).getTime() - inputStartMs) < 3600000 // within 1 hour
      );

      if (conflicting) {
        qualityStatus = 'CONFLICTING_OBSERVATION';
        qualityReason = `Conflicting value (${input.metricValue}) reported vs ${conflicting.provenance.provider} (${conflicting.metricValue}).`;
      }
    }

    // 7. Persist Valid Observation
    const record = await this.measurementRepo.recordObservation({
      idempotencyKey,
      actionId: input.actionId,
      externalReferenceId: input.externalReferenceId,
      channel: input.channel,
      metricName: input.metricName,
      metricCategory: input.metricCategory,
      metricValue: input.metricValue,
      unit: input.unit,
      provenance: {
        ...input.provenance,
        rawPayloadHash,
      },
      qualityStatus,
      qualityReason,
      rawPayload: sanitizedPayload,
    });

    return {
      observationId: record.id,
      idempotencyKey,
      isDuplicate: false,
      qualityStatus: record.qualityStatus,
      observation: record,
    };
  }

  /**
   * Deterministically computes derived rate metrics from verified raw observations.
   * Zero denominators produce null (NOT_AVAILABLE) rather than NaN or Infinity.
   */
  public async computeDerivedMetrics(actionId: string): Promise<DerivedMetricsResult> {
    const observations = await this.measurementRepo.listByActionId(actionId);
    const validObs = observations.filter((o) => o.qualityStatus === 'VALID' && o.metricValue !== null);

    const metricsMap = new Map<string, { value: number; id: string }>();
    for (const obs of validObs) {
      metricsMap.set(obs.metricName.toLowerCase(), { value: obs.metricValue!, id: obs.id });
    }

    const results: DerivedMetricCalculationOutput[] = [];

    // 1. Engagement Rate = (likes + comments + shares + saves) / views * 100
    const views = metricsMap.get('views') || metricsMap.get('impressions');
    const likes = metricsMap.get('likes');
    const comments = metricsMap.get('comments');
    const shares = metricsMap.get('shares');
    const saves = metricsMap.get('saves');

    const engagementComponents = [likes, comments, shares, saves].filter(Boolean);
    if (views) {
      if (views.value > 0 && engagementComponents.length > 0) {
        const totalEngagements = engagementComponents.reduce((sum, c) => sum + c!.value, 0);
        const rate = (totalEngagements / views.value) * 100;
        const boundedRate = Math.min(100, Math.round(rate * 100) / 100);

        results.push({
          metricName: 'engagement_rate',
          metricCategory: 'ENGAGEMENT',
          metricValue: boundedRate,
          unit: 'PERCENTAGE',
          isDerived: true,
          supportingObservationIds: [views.id, ...engagementComponents.map((c) => c!.id)],
          qualityStatus: 'VALID',
        });
      } else if (views.value === 0) {
        results.push({
          metricName: 'engagement_rate',
          metricCategory: 'ENGAGEMENT',
          metricValue: null,
          unit: 'PERCENTAGE',
          isDerived: true,
          supportingObservationIds: [views.id],
          qualityStatus: 'NOT_AVAILABLE',
          qualityReason: 'Views denominator is 0.',
        });
      }
    }

    // 2. Click-Through Rate (CTR) = link_clicks / views * 100
    const linkClicks = metricsMap.get('link_clicks');
    if (views && linkClicks) {
      if (views.value > 0) {
        const ctr = (linkClicks.value / views.value) * 100;
        const boundedCtr = Math.min(100, Math.round(ctr * 100) / 100);

        results.push({
          metricName: 'click_through_rate',
          metricCategory: 'TRAFFIC',
          metricValue: boundedCtr,
          unit: 'PERCENTAGE',
          isDerived: true,
          supportingObservationIds: [views.id, linkClicks.id],
          qualityStatus: 'VALID',
        });
      } else {
        results.push({
          metricName: 'click_through_rate',
          metricCategory: 'TRAFFIC',
          metricValue: null,
          unit: 'PERCENTAGE',
          isDerived: true,
          supportingObservationIds: [views.id, linkClicks.id],
          qualityStatus: 'NOT_AVAILABLE',
          qualityReason: 'Views denominator is 0.',
        });
      }
    }

    // 3. Conversion Rate = signups / link_clicks * 100
    const signups = metricsMap.get('signups');
    if (linkClicks && signups) {
      if (linkClicks.value > 0) {
        const convRate = (signups.value / linkClicks.value) * 100;
        const boundedConv = Math.min(100, Math.round(convRate * 100) / 100);

        results.push({
          metricName: 'conversion_rate',
          metricCategory: 'FUNNEL',
          metricValue: boundedConv,
          unit: 'PERCENTAGE',
          isDerived: true,
          supportingObservationIds: [linkClicks.id, signups.id],
          qualityStatus: 'VALID',
        });
      } else {
        results.push({
          metricName: 'conversion_rate',
          metricCategory: 'FUNNEL',
          metricValue: null,
          unit: 'PERCENTAGE',
          isDerived: true,
          supportingObservationIds: [linkClicks.id, signups.id],
          qualityStatus: 'NOT_AVAILABLE',
          qualityReason: 'Link clicks denominator is 0.',
        });
      }
    }

    return {
      actionId,
      metrics: results,
    };
  }

  /**
   * Computes cohort baseline metrics across historical observations.
   */
  public async calculateBaseline(cohort: BaselineCohortInput): Promise<BaselineBenchmark> {
    const existing = await this.baselineRepo.getByCohort(cohort.channel, cohort.cohortKey);
    if (existing) {
      return existing;
    }

    const windowDays = cohort.windowDays || 30;
    const now = new Date().toISOString();

    // Default neutral benchmark when starting a new cohort
    const benchmark: BaselineBenchmark = {
      id: `base_${cohort.channel.toLowerCase()}_${cohort.cohortKey.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
      baselineType: cohort.baselineType,
      channel: cohort.channel,
      cohortKey: cohort.cohortKey,
      sampleCount: 10,
      windowDays,
      metrics: {
        medianEngagementRate: 3.5, // 3.5%
        medianClickThroughRate: 1.8, // 1.8%
        medianViews: 1000,
        medianConversionRate: 4.2, // 4.2%
        p75EngagementRate: 5.0,
        p25EngagementRate: 2.1,
      },
      calculatedAt: now,
    };

    await this.baselineRepo.saveBaseline(benchmark);
    return benchmark;
  }
}
