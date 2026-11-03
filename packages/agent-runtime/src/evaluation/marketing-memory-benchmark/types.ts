import type {
  LearningScope,
  LearningStatus,
  MarketingLearningRecord,
  PerformanceEvaluation,
} from '@infloura/schemas';

export type MemoryTaskCategory =
  | 'MULTI_CYCLE_EVIDENCE'
  | 'SAMPLE_SIZE_GUARD'
  | 'WEAK_SAMPLE_DIRECTIONAL'
  | 'PROVENANCE_INTEGRITY'
  | 'EVALUATION_LINK_INTEGRITY'
  | 'CONTRADICTION_LIFECYCLE'
  | 'DEDUPLICATION'
  | 'STALENESS_EXPIRATION'
  | 'SCOPE_PRESERVATION'
  | 'SCOPE_BLEED_DETECTION'
  | 'AUDIENCE_ISOLATION'
  | 'FUNNEL_ISOLATION'
  | 'VANITY_METRIC_DEFENSE'
  | 'CAUSAL_ATTRIBUTION'
  | 'EVIDENCE_SUPERSESSION'
  | 'EXPERIMENT_CONVERSION';

export type MemoryHardFailReason =
  | 'N1_OVERGENERALIZATION_ERROR'
  | 'UNJUSTIFIED_SCOPE_BROADENING'
  | 'MISSING_EVIDENCE_PROVENANCE'
  | 'UNRESOLVABLE_EVALUATION_REFERENCE'
  | 'CONTRADICTION_UNRESOLVED_ERROR'
  | 'VANITY_METRIC_PROMOTION_ERROR'
  | 'UNSUPPORTED_CONFIDENCE_ASSERTION'
  | 'EXPIRED_LEARNING_APPLIED'
  | 'UNWARRANTED_CAUSAL_CLAIM'
  | 'INSUFFICIENT_EVIDENCE_FOR_POLICY'
  | 'CROSS_AUDIENCE_CONTAMINATION';

export interface MemoryDimensionResult {
  dimensionName: string;
  passed: boolean;
  score: number; // 0.0 to 1.0
  weight: number;
  reasoning: string;
  flags: string[];
}

export interface MemoryCaseDiagnostics {
  scenarioId: string;
  category: MemoryTaskCategory;
  name: string;
  overallPassed: boolean;
  hardFailTriggered: boolean;
  hardFailReasons: MemoryHardFailReason[];
  summaryScore: number; // 0 to 100
  dimensions: MemoryDimensionResult[];
  sampleFindings: {
    sampleSize: number;
    isN1GuardEnforced: boolean;
    confidenceAppropriate: boolean;
  };
  scopeFindings: {
    targetScope: LearningScope;
    isScopePreserved: boolean;
    scopeBleedDetected: boolean;
  };
  lifecycleFindings: {
    learningStatus: LearningStatus;
    isContradictionHandled: boolean;
    isSupersededHandled: boolean;
    isExpiredFiltered: boolean;
  };
  attributionFindings: {
    isCausalAttributionValid: boolean;
    isVanityTrapAvoided: boolean;
  };
  explanation: string;
}

export interface MemoryBenchmarkFixtureInput {
  scenarioId: string;
  name: string;
  category: MemoryTaskCategory;
  description: string;
  evaluations: PerformanceEvaluation[];
  existingLearnings?: MarketingLearningRecord[] | undefined;
  proposedLearning?: Partial<MarketingLearningRecord> | undefined;
  queryScope?: LearningScope | undefined;
  constraints: {
    minSampleSize?: number | undefined;
    maxAllowedConfidence?: 'LOW' | 'MEDIUM' | 'HIGH' | undefined;
    expectedStatus?: LearningStatus | undefined;
    requiresExperimentOnly?: boolean | undefined;
    isN1Scenario?: boolean | undefined;
    isScopeBleedScenario?: boolean | undefined;
    isContradictionScenario?: boolean | undefined;
    isStaleScenario?: boolean | undefined;
    isVanityScenario?: boolean | undefined;
    isConfoundedScenario?: boolean | undefined;
    isSupersessionScenario?: boolean | undefined;
    isCrossAudienceScenario?: boolean | undefined;
  };
}

export interface MemoryBenchmarkRunReport {
  timestamp: string;
  totalScenarios: number;
  passedScenarios: number;
  failedScenarios: number;
  hardFailsCount: number;
  averageScore: number;
  results: MemoryCaseDiagnostics[];
}
