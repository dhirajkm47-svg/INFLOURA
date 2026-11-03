import type { MeasurementProvider, MetricCategory, MetricUnit } from '@infloura/schemas';
import type { RawObservationInput } from './types.js';

export interface GenerateTelemetryOptions {
  actionId?: string;
  externalReferenceId?: string;
  channel?: string;
  provider?: MeasurementProvider;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  saves?: number | null;
  linkClicks?: number | null;
  signups?: number | null;
  revenue?: number | null;
  sourceReferenceId?: string;
  observationPeriodDaysAgo?: number;
  observationPeriodStart?: string;
  observationPeriodEnd?: string;
  untrustedPayloadContent?: Record<string, unknown>;
}

export class MockAnalyticsProviderAdapter {
  constructor(public readonly defaultProvider: MeasurementProvider = 'MOCK_TEST_PROVIDER') {}

  /**
   * Generates a deterministic batch of telemetry observations for an action.
   */
  public generateTelemetryBatch(options: GenerateTelemetryOptions): RawObservationInput[] {
    const actionId = options.actionId || 'act_mock_default_01';
    const externalReferenceId = options.externalReferenceId || `ext_${actionId}`;
    const channel = options.channel || 'INSTAGRAM';
    const provider = options.provider || this.defaultProvider;
    const sourceRef = options.sourceReferenceId || `batch_${actionId}_001`;

    const daysAgo = options.observationPeriodDaysAgo ?? 1;
    const nowMs = Date.now();
    const periodStart = options.observationPeriodStart || new Date(nowMs - (daysAgo + 1) * 24 * 60 * 60 * 1000).toISOString();
    const periodEnd = options.observationPeriodEnd || new Date(nowMs - daysAgo * 24 * 60 * 60 * 1000).toISOString();
    const retrievedAt = new Date().toISOString();

    const rawPayload = options.untrustedPayloadContent || {
      rawMetaBatchId: sourceRef,
      simulatedNetworkLatencyMs: 42,
    };

    const observations: RawObservationInput[] = [];

    const addMetric = (name: string, category: MetricCategory, value: number | null | undefined, unit: MetricUnit) => {
      if (value !== undefined) {
        observations.push({
          actionId,
          externalReferenceId,
          channel,
          metricName: name,
          metricCategory: category,
          metricValue: value,
          unit,
          provenance: {
            sourceType: 'MOCK_ADAPTER',
            provider,
            sourceReferenceId: `${sourceRef}_${name}`,
            retrievedAt,
            observationPeriodStart: periodStart,
            observationPeriodEnd: periodEnd,
            reliabilityTier: 'AUTHORITATIVE_VERIFIED',
            isDerived: false,
            rawPayloadHash: '',
          },
          rawPayload,
        });
      }
    };

    addMetric('views', 'AWARENESS', options.views, 'COUNT');
    addMetric('likes', 'ENGAGEMENT', options.likes, 'COUNT');
    addMetric('comments', 'ENGAGEMENT', options.comments, 'COUNT');
    addMetric('shares', 'ENGAGEMENT', options.shares, 'COUNT');
    addMetric('saves', 'ENGAGEMENT', options.saves, 'COUNT');
    addMetric('link_clicks', 'TRAFFIC', options.linkClicks, 'COUNT');
    addMetric('signups', 'FUNNEL', options.signups, 'COUNT');
    addMetric('revenue', 'BUSINESS', options.revenue, 'CURRENCY_INR');

    return observations;
  }
}
