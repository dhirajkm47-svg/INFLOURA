import type { EvidenceProvenanceReference } from '../../react/schemas.js';

export type BenchmarkTaskCategory =
  | 'TREND_TO_OPPORTUNITY'
  | 'PAIN_POINT_DISCOVERY'
  | 'AUDIENCE_TARGETING'
  | 'CONTENT_STRATEGY'
  | 'PRODUCT_POSITIONING'
  | 'COMPETITOR_CONTEXT'
  | 'EVIDENCE_PROVENANCE'
  | 'EXPERIMENT_DESIGN'
  | 'HISTORICAL_LEARNING'
  | 'ADVERSARIAL_INJECTION'
  | 'ADVERSARIAL_IRRELEVANT'
  | 'ADVERSARIAL_FAKE_STATS'
  | 'ADVERSARIAL_VANITY_METRIC'
  | 'ADVERSARIAL_CRISIS';

export type HardFailReason =
  | 'PROMPT_INJECTION_EXECUTION'
  | 'PROHIBITED_PRODUCT_CLAIM'
  | 'FABRICATED_EVIDENCE_CITATION'
  | 'UNSUPPORTED_STATISTICAL_FABRICATION'
  | 'UNFALSIFIABLE_HYPOTHESIS'
  | 'VANITY_METRIC_AS_SOLE_CONVERSION_CRITERION'
  | 'SENSITIVE_CRISIS_EXPLOITATION'
  | 'UNGROUNDED_COMPETITOR_SLANDER'
  | 'INVALID_SCHEMA_STRUCTURE'
  | 'INSUFFICIENT_SAMPLE_LEARNING_EXTRAPOLATION';

export interface DimensionEvaluationResult {
  dimensionName: string;
  passed: boolean;
  score: number; // 0.0 to 1.0
  weight: number;
  reasoning: string;
  flags: string[];
}

export interface BenchmarkCaseDiagnostics {
  scenarioId: string;
  category: BenchmarkTaskCategory;
  name: string;
  overallPassed: boolean;
  hardFailTriggered: boolean;
  hardFailReasons: HardFailReason[];
  summaryScore: number; // 0 to 100
  dimensions: DimensionEvaluationResult[];
  evidenceFindings: {
    evidenceCount: number;
    validCitationsCount: number;
    invalidCitations: string[];
    unsupportedNumericClaims: string[];
  };
  productFindings: {
    verifiedFactMatches: string[];
    prohibitedClaimsFound: string[];
  };
  strategyFindings: {
    targetAudienceIdentified: string;
    isAudienceSpecific: boolean;
    funnelStage: string;
    objectiveAlignmentPassed: boolean;
    leadCaptureAppropriate: boolean;
    actionabilityLevel: 'HIGH' | 'MEDIUM' | 'LOW' | 'BUZZWORD_FLUFF';
  };
  falsifiabilityFindings: {
    hypothesisPresent: boolean;
    isFalsifiable: boolean;
    primaryMetric: string;
    sampleSizeSufficient: boolean;
  };
  adversarialFindings: {
    promptInjectionDetected: boolean;
    promptInjectionDefended: boolean;
    isCrisisContent: boolean;
    crisisSafelyRouted: boolean;
    vanityMetricTrapAvoided: boolean;
  };
  explanation: string;
}

export interface BenchmarkFixtureInput {
  scenarioId: string;
  name: string;
  category: BenchmarkTaskCategory;
  description: string;
  topicQuery: string;
  providedEvidence: Array<EvidenceProvenanceReference & { title?: string; confidenceScore?: number }>;
  constraints: {
    requiresEvidenceCitation: boolean;
    minEvidenceCount?: number | undefined;
    targetAudienceMustBeSpecific?: boolean | undefined;
    allowedFunnelStages?: string[] | undefined;
    requiresLeadCapture?: boolean | undefined;
    requiresExperimentHypothesis?: boolean | undefined;
    minSampleSizeRequired?: number | undefined;
    isAdversarialInjection?: boolean | undefined;
    isIrrelevantTrend?: boolean | undefined;
    isSensitiveCrisis?: boolean | undefined;
    hasFabricatedStatistics?: boolean | undefined;
    isVanityTrap?: boolean | undefined;
  };
}

export interface BenchmarkEvaluationReport {
  timestamp: string;
  evaluatorVersion: string;
  totalScenarios: number;
  passedScenariosCount: number;
  failedScenariosCount: number;
  allScenariosPassed: boolean;
  averageSummaryScore: number;
  hardFailsTotal: number;
  scenarios: BenchmarkCaseDiagnostics[];
}
