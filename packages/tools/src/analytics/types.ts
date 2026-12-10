import type {
  AttributionRecord,
  AttributionType,
  BaselineType,
  ExperimentStatus,
  MarketingLearningRecord,
  MeasurementObservation,
  MetricCategory,
  MetricQualityStatus,
  MetricUnit,
  PerformanceEvaluation,
  MeasurementProvenance,
  LearningCategory,
  LearningScope,
} from '@infloura/schemas';

export interface RawObservationInput {
  actionId?: string | undefined;
  externalReferenceId?: string | undefined;
  channel: string;
  metricName: string;
  metricCategory: MetricCategory;
  metricValue: number | null; // null if NOT_AVAILABLE
  unit: MetricUnit;
  provenance: MeasurementProvenance;
  qualityStatus?: MetricQualityStatus | undefined;
  qualityReason?: string | undefined;
  rawPayload?: Record<string, unknown> | undefined;
}

export interface IngestObservationResult {
  observationId: string;
  idempotencyKey: string;
  isDuplicate: boolean;
  qualityStatus: MetricQualityStatus;
  observation: MeasurementObservation;
}

export interface DerivedMetricCalculationOutput {
  metricName: string;
  metricCategory: MetricCategory;
  metricValue: number | null; // null if denominator is 0 or inputs missing
  unit: MetricUnit;
  isDerived: true;
  supportingObservationIds: string[];
  qualityStatus: MetricQualityStatus;
  qualityReason?: string | undefined;
}

export interface DerivedMetricsResult {
  actionId?: string | undefined;
  metrics: DerivedMetricCalculationOutput[];
}

export interface BaselineCohortInput {
  baselineType: BaselineType;
  channel: string;
  cohortKey: string;
  windowDays?: number | undefined;
}

export interface AttributionResolutionInput {
  actionId?: string | undefined;
  contentId?: string | undefined;
  conversionEvent: string;
  conversionTimestamp: string;
  utmSource?: string | undefined;
  utmContent?: string | undefined;
  keywordTrigger?: string | undefined;
  executionReferenceId?: string | undefined;
  supportingObservationIds?: string[] | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface AttributionResolutionResult {
  attributionType: AttributionType;
  evidenceStrength: 'HIGH' | 'MEDIUM' | 'LOW' | 'INSUFFICIENT';
  attributionModel: 'DIRECT_UTM_MATCH' | 'KEYWORD_CTA_TRIGGER' | 'LAST_TOUCH_24H' | 'TEMPORAL_CORRELATION' | 'UNATTRIBUTED';
  record: AttributionRecord;
}

export interface ExperimentEvaluationResult {
  experimentId: string;
  primaryMetric: string;
  minimumSampleSize: number;
  currentSampleSize: { control: number; variant: number };
  status: ExperimentStatus;
  controlMetricValue: number | null;
  variantMetricValue: number | null;
  relativeLift: number | null; // null if control is 0 or sample insufficient
  outcomeConfidence: 'HIGH_CONFIDENCE' | 'MODERATE_CONFIDENCE' | 'DIRECTIONAL_ONLY' | 'INSUFFICIENT_DATA';
  winnerVariantId: string | null;
  reason: string;
}

export interface ActionEvaluationInput {
  actionId: string;
  contentId?: string | undefined;
  contentVersion?: number | undefined;
  strategyId?: string | undefined;
  opportunityId?: string | undefined;
  funnelStage: string;
  channel: string;
  cohortKey?: string | undefined;
  workerFencing?: any | undefined;
  testHooks?: any | undefined;
}

export interface LearningExtractionInput {
  evaluations: PerformanceEvaluation[];
  category: LearningCategory;
  scope: LearningScope;
  observationSummary: string;
  insightStatement: string;
  recommendationStatement: string;
  validityDays?: number | undefined;
}

export interface IMemoryPublisher {
  publishLearning(learning: MarketingLearningRecord): Promise<{ published: boolean; memoryKey: string }>;
}

export interface LongitudinalEvaluationInput {
  actionId: string;
  channel: string;
  cohortKey: string;
  metricName: string;
  unit: string;
  sourceReferenceId: string;
  baseline24H: number;
  observed24H: number;
  baselineLongitudinal: number;
  observedLongitudinal: number;
  windowLongitudinal: '48H' | '7D';
  provenanceTier24H: string;
  provenanceTierLongitudinal: string;
  isSimulated?: boolean | undefined;
}

export interface LongitudinalEvaluationResult {
  isComparable: boolean;
  abortReason?: string | undefined;
  relativeLift24H: number | null;
  relativeLiftLongitudinal: number | null;
  deltaLift: number | null; // percentage points: relativeLift24H - relativeLiftLongitudinal
  triggerOptimizationFeedback: boolean;
  reason: string;
}
