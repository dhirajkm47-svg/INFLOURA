import type { ITelemetryObserverProvider } from './provider.interface.js';
import type { CollectTelemetryContext, ObservedMetricItem } from './types.js';

export interface MockTelemetryObserverOptions {
  simulatedFailure?: Error | null;
  metricMultiplier?: number;
}

export class MockTelemetryObserverProvider implements ITelemetryObserverProvider {
  public readonly providerId = 'MOCK_TEST_PROVIDER';

  constructor(private readonly options?: MockTelemetryObserverOptions) {}

  async collectMetrics(ctx: CollectTelemetryContext): Promise<ObservedMetricItem[]> {
    if (this.options?.simulatedFailure) {
      throw this.options.simulatedFailure;
    }

    const multiplier = this.options?.metricMultiplier ?? 1;

    let views = 1200;
    let engagementRate = 4.2;
    let signups = 8;

    if (ctx.checkpointWindow === 'IMMEDIATE_DEV') {
      views = 150;
      engagementRate = 3.8;
      signups = 2;
    } else if (ctx.checkpointWindow === '24H') {
      views = 1200;
      engagementRate = 4.2;
      signups = 8;
    } else if (ctx.checkpointWindow === '48H') {
      views = 1800;
      engagementRate = 4.0;
      signups = 14;
    } else if (ctx.checkpointWindow === '7D') {
      views = 3600;
      engagementRate = 3.9;
      signups = 25;
    }

    views = Math.round(views * multiplier);
    signups = Math.round(signups * multiplier);

    const baseProvenance = {
      sourceType: 'MOCK_ADAPTER' as const,
      provider: 'MOCK_TEST_PROVIDER' as const,
      reliabilityTier: 'UNVERIFIED_SELF_REPORTED' as const,
    };

    return [
      {
        metricName: 'views',
        metricCategory: 'AWARENESS',
        metricValue: views,
        unit: 'COUNT',
        qualityStatus: 'VALID',
        ...baseProvenance,
        rawPayload: {
          simulated: true,
          window: ctx.checkpointWindow,
          actionId: ctx.actionId,
          views,
        },
      },
      {
        metricName: 'engagement_rate',
        metricCategory: 'ENGAGEMENT',
        metricValue: engagementRate,
        unit: 'PERCENTAGE',
        qualityStatus: 'VALID',
        ...baseProvenance,
        rawPayload: {
          simulated: true,
          window: ctx.checkpointWindow,
          actionId: ctx.actionId,
          engagementRate,
        },
      },
      {
        metricName: 'signups',
        metricCategory: 'BUSINESS',
        metricValue: signups,
        unit: 'COUNT',
        qualityStatus: 'VALID',
        ...baseProvenance,
        rawPayload: {
          simulated: true,
          window: ctx.checkpointWindow,
          actionId: ctx.actionId,
          signups,
        },
      },
    ];
  }
}
