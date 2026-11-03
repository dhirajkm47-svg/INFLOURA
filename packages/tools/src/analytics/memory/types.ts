import type {
  EvidenceGrade,
  LearningCategory,
  LearningScope,
  MarketingLearningRecord,
  PerformanceEvaluation,
} from '@infloura/schemas';

export interface MemoryQueryScope {
  channel?: string | undefined;
  targetAudience?: string | undefined;
  funnelStage?: string | undefined;
  contentFormat?: string | undefined;
  contentPillar?: string | undefined;
}

export interface MemoryQueryOptions {
  scope: MemoryQueryScope;
  category?: LearningCategory | undefined;
  includeContested?: boolean | undefined;
  includeExpired?: boolean | undefined;
  limit?: number | undefined;
  minConfidence?: 'LOW' | 'MEDIUM' | 'HIGH' | undefined;
}

export interface ScoredLearningRecord {
  learning: MarketingLearningRecord;
  relevanceScore: number; // 0.0 to 1.0
  scopeMatchGrade: 'EXACT' | 'PARTIAL' | 'GLOBAL_ONLY' | 'MISMATCH';
  recencyDecayFactor: number; // 0.0 to 1.0
  isDirectlyApplicable: boolean;
  recommendedAction: 'APPLY_AS_STRATEGY_GUIDANCE' | 'CONVERT_TO_EXPERIMENT_HYPOTHESIS' | 'IGNORE_OUT_OF_SCOPE';
}

export interface MemoryRetrievalResult {
  queryScope: MemoryQueryScope;
  applicableLearnings: ScoredLearningRecord[];
  experimentHypotheses: ScoredLearningRecord[];
  filteredOutCount: number;
}

export interface ContradictionResolutionResult {
  action: 'NO_CONFLICT' | 'MARKED_CONTESTED' | 'SUPERSEDED' | 'CONFIRMED_REPLICATED';
  existingLearningId?: string | undefined;
  newerLearningId?: string | undefined;
  reason: string;
  recommendedExperimentHypothesis?: string | undefined;
}

export interface DeterministicConfidenceInput {
  evaluations: PerformanceEvaluation[];
  scope: LearningScope;
  category: LearningCategory;
  hasConfoundingFactors?: boolean | undefined;
}

export interface DeterministicConfidenceResult {
  confidenceLevel: 'HIGH' | 'MEDIUM' | 'LOW';
  evidenceGrade: EvidenceGrade;
  sampleSize: number;
  isN1Extrapolation: boolean;
  hasVanityDegradation: boolean;
  scoreRationale: string;
}

export const CATEGORY_VALIDITY_DAYS: Record<LearningCategory, number> = {
  CHANNEL_TIMING: 30, // Algorithm and timing dynamics decay quickly
  FORMAT_RESONANCE: 45, // Format platform trends decay medium
  HOOK_EFFECTIVENESS: 60, // Hook strategies valid ~60 days
  CTA_CONVERSION: 60, // Conversion triggers valid ~60 days
  AUDIENCE_PAIN_POINT: 90, // Core audience pain points valid ~90 days
};
