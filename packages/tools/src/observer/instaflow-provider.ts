import type { IInstaFlowClient } from '../instaflow/provider.interface.js';
import type { ITelemetryObserverProvider } from './provider.interface.js';
import type { CollectTelemetryContext, ObservedMetricItem } from './types.js';

export class InstaFlowTelemetryObserverAdapter implements ITelemetryObserverProvider {
  public readonly providerId = 'INSTAFLOW_TELEMETRY';

  constructor(private readonly client: IInstaFlowClient) {}

  async collectMetrics(ctx: CollectTelemetryContext): Promise<ObservedMetricItem[]> {
    const [metricsData, attributionData] = await Promise.all([
      this.client.getGrowthMetrics({
        windowStart: ctx.windowStart,
        windowEnd: ctx.windowEnd,
        channel: ctx.channel,
      }),
      this.client.getAttributionMetrics({
        actionIds: [ctx.actionId],
        windowStart: ctx.windowStart,
        windowEnd: ctx.windowEnd,
      }),
    ]);

    const items: ObservedMetricItem[] = [];

    // Honest evidentiary tier: HTTP aggregate counters are ESTIMATED_PLATFORM, never AUTHORITATIVE_VERIFIED
    const baseProvenance = {
      sourceType: 'INTERNAL_TELEMETRY' as const,
      provider: 'INSTAFLOW_TELEMETRY' as const,
      reliabilityTier: 'ESTIMATED_PLATFORM' as const,
    };

    if (metricsData?.metrics) {
      for (const m of metricsData.metrics) {
        items.push({
          metricName: m.metricName,
          metricCategory: 'BUSINESS',
          metricValue: m.value,
          unit: m.unit === 'CURRENCY_INR' ? 'CURRENCY_INR' : 'COUNT',
          qualityStatus: 'VALID',
          ...baseProvenance,
          rawPayload: {
            ...m,
            source: metricsData.source,
            retrievedAt: metricsData.retrievedAt,
          },
        });
      }
    }

    if (attributionData?.attributions) {
      for (const attr of attributionData.attributions) {
        items.push({
          metricName: 'attributed_signups',
          metricCategory: 'BUSINESS',
          metricValue: attr.attributedSignups,
          unit: 'COUNT',
          qualityStatus: 'VALID',
          ...baseProvenance,
          rawPayload: {
            ...attr,
            source: attributionData.source,
            retrievedAt: attributionData.retrievedAt,
          },
        });
      }
    }

    return items;
  }
}
