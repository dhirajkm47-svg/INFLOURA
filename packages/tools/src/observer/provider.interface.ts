import type { CollectTelemetryContext, ObservedMetricItem } from './types.js';

export interface ITelemetryObserverProvider {
  readonly providerId: string;
  collectMetrics(ctx: CollectTelemetryContext): Promise<ObservedMetricItem[]>;
}
