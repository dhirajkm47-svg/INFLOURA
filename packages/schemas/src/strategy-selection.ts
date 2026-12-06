import { z } from 'zod';
import { TargetAudienceEnum } from './brand-memory.js';

/**
 * Controlled enumeration of candidate disqualification reasons for strategy arbitration.
 */
export const CandidateDisqualificationReasonEnum = z.enum([
  'STATUS_NOT_APPROVED',
  'MALFORMED_STRATEGY_DATA',
  'DUPLICATE_STRATEGY_ID',
  'OPPORTUNITY_NOT_FOUND',
  'AMBIGUOUS_OPPORTUNITY_PROVENANCE',
  'OPPORTUNITY_LIFECYCLE_NOT_READY',
  'OPPORTUNITY_NON_LOW_RISK',
  'SENSITIVE_TOPIC_RESTRICTION',
  'UNCORROBORATED_EVIDENCE_WARNING',
  'AUDIENCE_KEY_MISMATCH',
  'BRAND_MEMORY_REPO_UNCONFIGURED',
  'REQUIRED_PERSONA_UNAVAILABLE',
  'PERSONA_DATA_CORRUPTED',
  'PERSONA_BRAND_MISMATCH',
  'INVALID_STRATEGY_SCORE',
]);
export type CandidateDisqualificationReason = z.infer<typeof CandidateDisqualificationReasonEnum>;

/**
 * Score contract: finite number in [0, 100] with at most 1 decimal place, or null.
 * Strictly verified against zod@3.25.76 floatSafeRemainder implementation.
 */
export const ScoreSchema = z.number().min(0).max(100).multipleOf(0.1).nullable();
export type Score = z.infer<typeof ScoreSchema>;

/**
 * Tie-break rule applied during strategy arbitration.
 */
export const TieBreakRuleEnum = z.enum([
  'NONE',
  'BINARY_STRATEGY_ID',
  'NO_VIABLE_CANDIDATES',
]);
export type TieBreakRule = z.infer<typeof TieBreakRuleEnum>;

/**
 * Candidate Evaluation Record Schema.
 * Represents an individual strategy candidate evaluated during arbitration.
 */
export const CandidateEvaluationRecordSchema = z.object({
  strategyId: z.string().min(1).max(128).regex(/^[\w\-.:]+$/).nullable(),
  opportunityId: z.string().min(1).max(128).regex(/^[\w\-.:]+$/).nullable(),
  targetAudience: TargetAudienceEnum.nullable(),
  score: ScoreSchema,
  isEligible: z.boolean(),
  hasPersona: z.boolean(),
  disqualificationReason: CandidateDisqualificationReasonEnum.nullable().default(null),
});
export type CandidateEvaluationRecord = z.infer<typeof CandidateEvaluationRecordSchema>;

/**
 * Strategy Selection Rationale Schema.
 * Complete audit record of strategy arbitration persisted to cycle checkpoints.
 */
export const StrategySelectionRationaleSchema = z.object({
  selectedStrategyId: z.string().min(1).max(128).regex(/^[\w\-.:]+$/).nullable(),
  selectedAudience: TargetAudienceEnum.nullable(),
  selectedScore: ScoreSchema,
  tieBreakApplied: z.boolean(),
  tieBreakRule: TieBreakRuleEnum,
  evaluatedCandidateCount: z.number().int().nonnegative(),
  eligibleCandidateCount: z.number().int().nonnegative(),
  selectionTimestamp: z.string().datetime({ precision: 3, offset: false }),
  candidates: z.array(CandidateEvaluationRecordSchema).max(50),
});
export type StrategySelectionRationale = z.infer<typeof StrategySelectionRationaleSchema>;

/**
 * Canonical projection for candidate evaluation records.
 * Enforces explicit field insertion order and rounds score to 1 decimal place.
 */
export function toCanonicalCandidateRecord(record: CandidateEvaluationRecord): CandidateEvaluationRecord {
  return {
    strategyId: record.strategyId,
    opportunityId: record.opportunityId,
    targetAudience: record.targetAudience,
    score: record.score !== null ? Math.round(record.score * 10) / 10 : null,
    isEligible: record.isEligible,
    hasPersona: record.hasPersona,
    disqualificationReason: record.disqualificationReason ?? null,
  };
}

/**
 * Canonical projection for strategy selection rationale.
 * Enforces explicit top-level field insertion order, rounds selectedScore,
 * and projects all candidate records into canonical format.
 */
export function toCanonicalSelectionRationale(rationale: StrategySelectionRationale): StrategySelectionRationale {
  return {
    selectedStrategyId: rationale.selectedStrategyId,
    selectedAudience: rationale.selectedAudience,
    selectedScore: rationale.selectedScore !== null ? Math.round(rationale.selectedScore * 10) / 10 : null,
    tieBreakApplied: rationale.tieBreakApplied,
    tieBreakRule: rationale.tieBreakRule,
    evaluatedCandidateCount: rationale.evaluatedCandidateCount,
    eligibleCandidateCount: rationale.eligibleCandidateCount,
    selectionTimestamp: rationale.selectionTimestamp,
    candidates: (rationale.candidates || []).map(toCanonicalCandidateRecord),
  };
}
