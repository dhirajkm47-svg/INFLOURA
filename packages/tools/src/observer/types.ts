import type {
  MetricCategory,
  MetricQualityStatus,
  MetricUnit,
  ReliabilityTier,
  MeasurementProvider,
  ProvenanceSourceType,
} from '@infloura/schemas';
import type { CheckpointWindow } from '@infloura/database';

export interface ObservedMetricItem {
  metricName: string;
  metricCategory: MetricCategory;
  metricValue: number | null;
  unit: MetricUnit;
  qualityStatus?: MetricQualityStatus;
  qualityReason?: string;
  sourceType?: ProvenanceSourceType;
  provider?: MeasurementProvider;
  reliabilityTier?: ReliabilityTier;
  rawPayload?: Record<string, unknown>;
}

export interface CollectTelemetryContext {
  actionId: string;
  externalReferenceId?: string;
  channel: string;
  checkpointWindow: CheckpointWindow;
  windowStart: string;
  windowEnd: string;
}

export interface TelemetryObserverWorkerOptions {
  workerId?: string;
  pollIntervalMs?: number;
  leaseDurationMs?: number;
  batchSize?: number;
  autoStart?: boolean;
}
