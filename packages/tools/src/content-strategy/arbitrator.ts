import {
  type CandidateDisqualificationReason,
  type CandidateEvaluationRecord,
  type StrategySelectionRationale,
  type TieBreakRule,
  TargetAudienceEnum,
  AudiencePersonaSchema,
  toCanonicalSelectionRationale,
} from '@infloura/schemas';

export interface StrategyArbitrationInput {
  rawStrategies: any[];
  rawOpportunities: any[];
  activeBrandId: string;
  requirePersona: boolean;
  personaMap?: Map<string, any> | undefined;
  brandMemoryRepoConfigured?: boolean | undefined;
  audienceKey?: string | null | undefined;
  evaluatedAt: string;
}

export interface StrategyArbitrationResult {
  selectedStrategy: any | null;
  rationale: StrategySelectionRationale;
}

const ID_REGEX = /^[\w\-.:]+$/;

function compareStringsBinary(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareNullableStringsBinary(a: string | null, b: string | null): number {
  if (a !== null && b !== null) return compareStringsBinary(a, b);
  if (a !== null) return -1; // non-null before null
  if (b !== null) return 1;
  return 0;
}

function compareNullableScores(a: number | null, b: number | null): number {
  if (a !== null && b !== null) {
    if (a !== b) return b - a; // Higher score first (descending)
    return 0;
  }
  if (a !== null) return -1; // Valid numeric score before null
  if (b !== null) return 1;
  return 0;
}

function compareBooleans(a: boolean, b: boolean): number {
  if (a === b) return 0;
  return a ? -1 : 1; // true before false
}

export function compareCandidateRecords(
  a: CandidateEvaluationRecord,
  b: CandidateEvaluationRecord
): number {
  // 1. isEligible: true ranks before false
  const eligibleDiff = compareBooleans(a.isEligible, b.isEligible);
  if (eligibleDiff !== 0) return eligibleDiff;

  if (a.isEligible && b.isEligible) {
    // Both are eligible:
    // 2. Score descending
    const scoreDiff = compareNullableScores(a.score, b.score);
    if (scoreDiff !== 0) return scoreDiff;

    // 3. Strategy ID ascending (binary UTF-16)
    const idDiff = compareNullableStringsBinary(a.strategyId, b.strategyId);
    if (idDiff !== 0) return idDiff;

    // 4. hasPersona (true before false)
    const personaDiff = compareBooleans(a.hasPersona, b.hasPersona);
    if (personaDiff !== 0) return personaDiff;

    // 5. Opportunity ID ascending (binary UTF-16)
    const oppDiff = compareNullableStringsBinary(a.opportunityId, b.opportunityId);
    if (oppDiff !== 0) return oppDiff;

    // 6. Target Audience ascending (binary UTF-16)
    const audDiff = compareNullableStringsBinary(a.targetAudience, b.targetAudience);
    if (audDiff !== 0) return audDiff;

    // 7. Disqualification reason (both null for eligible candidates)
    const reasonDiff = compareNullableStringsBinary(a.disqualificationReason, b.disqualificationReason);
    if (reasonDiff !== 0) return reasonDiff;

    return 0;
  }

  // Both are ineligible (isEligible === false):
  // 2. Disqualification reason ascending (non-null before null)
  const reasonDiff = compareNullableStringsBinary(a.disqualificationReason, b.disqualificationReason);
  if (reasonDiff !== 0) return reasonDiff;

  // 3. Strategy ID ascending (non-null before null)
  const idDiff = compareNullableStringsBinary(a.strategyId, b.strategyId);
  if (idDiff !== 0) return idDiff;

  // 4. Score descending (valid numeric score before null)
  const scoreDiff = compareNullableScores(a.score, b.score);
  if (scoreDiff !== 0) return scoreDiff;

  // 5. Opportunity ID ascending (non-null before null)
  const oppDiff = compareNullableStringsBinary(a.opportunityId, b.opportunityId);
  if (oppDiff !== 0) return oppDiff;

  // 6. Target Audience ascending (non-null before null)
  const audDiff = compareNullableStringsBinary(a.targetAudience, b.targetAudience);
  if (audDiff !== 0) return audDiff;

  // 7. hasPersona (true before false)
  const personaDiff = compareBooleans(a.hasPersona, b.hasPersona);
  if (personaDiff !== 0) return personaDiff;

  return 0;
}

export class StrategyArbitrator {
  /**
   * Pure synchronous strategy arbitration function.
   * Evaluates candidate strategies, enforces hard eligibility and persona constraints,
   * performs deterministic ranking and tie-breaking, and returns canonical rationale.
   */
  public static arbitrate(input: StrategyArbitrationInput): StrategyArbitrationResult {
    const rawStrategies = input.rawStrategies ?? [];
    if (rawStrategies.length > 500) {
      throw new Error(`Strategy candidate count (${rawStrategies.length}) exceeds maximum allowed limit of 500.`);
    }

    const rawOpportunities = input.rawOpportunities ?? [];

    // Duplicate strategy ID frequency map
    const stratCounts = new Map<string, number>();
    for (const s of rawStrategies) {
      if (s && typeof s.id === 'string' && s.id.length >= 1 && s.id.length <= 128 && ID_REGEX.test(s.id)) {
        stratCounts.set(s.id, (stratCounts.get(s.id) || 0) + 1);
      }
    }
    const duplicateStratIds = new Set<string>();
    for (const [id, count] of stratCounts.entries()) {
      if (count > 1) {
        duplicateStratIds.add(id);
      }
    }

    // Opportunity map and duplicate frequency check
    const oppCounts = new Map<string, number>();
    const oppMap = new Map<string, any>();
    for (const o of rawOpportunities) {
      if (o && typeof o.id === 'string') {
        oppCounts.set(o.id, (oppCounts.get(o.id) || 0) + 1);
        if (!oppMap.has(o.id)) {
          oppMap.set(o.id, o);
        }
      }
    }
    const duplicateOppIds = new Set<string>();
    for (const [id, count] of oppCounts.entries()) {
      if (count > 1) {
        duplicateOppIds.add(id);
      }
    }

    const trimmedAudienceKey =
      input.audienceKey && typeof input.audienceKey === 'string' && input.audienceKey.trim().length > 0
        ? input.audienceKey.trim()
        : null;

    interface EvaluatedPair {
      record: CandidateEvaluationRecord;
      strategy: any;
    }
    const evaluatedPairs: EvaluatedPair[] = [];

    for (const s of rawStrategies) {
      let isMalformed = false;
      let recordStrategyId: string | null = null;
      let recordOpportunityId: string | null = null;
      let recordTargetAudience: any = null;
      let recordScore: number | null = null;
      let hasPersona = false;
      let disqualificationReason: CandidateDisqualificationReason | null = null;

      // 1. Structural integrity check
      if (!s || typeof s !== 'object') {
        isMalformed = true;
      } else {
        // Strategy ID check
        if (typeof s.id === 'string' && s.id.length >= 1 && s.id.length <= 128 && ID_REGEX.test(s.id)) {
          recordStrategyId = s.id;
        } else {
          isMalformed = true;
        }

        // Opportunity ID check
        if (typeof s.opportunityId === 'string' && s.opportunityId.length >= 1 && s.opportunityId.length <= 128 && ID_REGEX.test(s.opportunityId)) {
          recordOpportunityId = s.opportunityId;
        } else {
          isMalformed = true;
        }

        // Target audience check
        const audienceParse = TargetAudienceEnum.safeParse(s.targetAudience);
        if (audienceParse.success) {
          recordTargetAudience = audienceParse.data;
        } else {
          isMalformed = true;
        }
      }

      // 2. Score validation & immediate 1-decimal normalization
      const rawScore = s?.scoring?.totalScore;
      if (typeof rawScore === 'number' && Number.isFinite(rawScore) && rawScore >= 0 && rawScore <= 100) {
        recordScore = Math.round(rawScore * 10) / 10;
      } else {
        recordScore = null;
      }

      // Determine primary disqualification reason
      if (isMalformed) {
        disqualificationReason = 'MALFORMED_STRATEGY_DATA';
      } else if (recordScore === null) {
        disqualificationReason = 'INVALID_STRATEGY_SCORE';
      } else if (recordStrategyId !== null && duplicateStratIds.has(recordStrategyId)) {
        disqualificationReason = 'DUPLICATE_STRATEGY_ID';
      } else if (s.status !== 'APPROVED_FOR_DRAFTING') {
        disqualificationReason = 'STATUS_NOT_APPROVED';
      } else if (recordOpportunityId === null || !oppMap.has(recordOpportunityId)) {
        disqualificationReason = 'OPPORTUNITY_NOT_FOUND';
      } else if (duplicateOppIds.has(recordOpportunityId)) {
        disqualificationReason = 'AMBIGUOUS_OPPORTUNITY_PROVENANCE';
      } else {
        const opp = oppMap.get(recordOpportunityId);
        if (opp.lifecycle !== 'READY_FOR_STRATEGY') {
          disqualificationReason = 'OPPORTUNITY_LIFECYCLE_NOT_READY';
        } else {
          const isSensitive =
            opp.lifecycle === 'MONITORING' ||
            opp.risk === 'HIGH' ||
            (Array.isArray(opp.warnings) &&
              opp.warnings.some((w: any) => typeof w === 'string' && (w.toLowerCase().includes('sensitive') || w.toLowerCase().includes('crisis'))));

          if (isSensitive) {
            disqualificationReason = 'SENSITIVE_TOPIC_RESTRICTION';
          } else if (opp.risk !== 'LOW') {
            disqualificationReason = 'OPPORTUNITY_NON_LOW_RISK';
          } else {
            const hasUncorroborated =
              (Array.isArray(opp.warnings) &&
                opp.warnings.some((w: any) => typeof w === 'string' && (w.toLowerCase().includes('uncorroborated') || w.toLowerCase().includes('single-source')))) ||
              (Array.isArray(s.warnings) &&
                s.warnings.some((w: any) => typeof w === 'string' && (w.toLowerCase().includes('uncorroborated') || w.toLowerCase().includes('single-source'))));

            if (hasUncorroborated) {
              disqualificationReason = 'UNCORROBORATED_EVIDENCE_WARNING';
            } else if (trimmedAudienceKey !== null && recordTargetAudience !== trimmedAudienceKey) {
              disqualificationReason = 'AUDIENCE_KEY_MISMATCH';
            }
          }
        }
      }

      // 3. Persona eligibility under Unit 2 contracts
      if (input.requirePersona) {
        if (input.brandMemoryRepoConfigured === false) {
          hasPersona = false;
          if (disqualificationReason === null) {
            disqualificationReason = 'BRAND_MEMORY_REPO_UNCONFIGURED';
          }
        } else {
          const persona = recordTargetAudience ? input.personaMap?.get(recordTargetAudience) : null;
          if (!persona) {
            hasPersona = false;
            if (disqualificationReason === null) {
              disqualificationReason = 'REQUIRED_PERSONA_UNAVAILABLE';
            }
          } else if (persona.brandId !== input.activeBrandId) {
            hasPersona = false;
            if (disqualificationReason === null) {
              disqualificationReason = 'PERSONA_BRAND_MISMATCH';
            }
          } else if (!AudiencePersonaSchema.safeParse(persona).success) {
            hasPersona = false;
            if (disqualificationReason === null) {
              disqualificationReason = 'PERSONA_DATA_CORRUPTED';
            }
          } else {
            hasPersona = true;
          }
        }
      } else {
        hasPersona = false;
      }

      const isEligible = disqualificationReason === null;

      const record: CandidateEvaluationRecord = {
        strategyId: recordStrategyId,
        opportunityId: recordOpportunityId,
        targetAudience: recordTargetAudience,
        score: recordScore,
        isEligible,
        hasPersona,
        disqualificationReason,
      };

      evaluatedPairs.push({ record, strategy: s });
    }

    // Sort using pure 7-field deterministic comparator
    evaluatedPairs.sort((a, b) => compareCandidateRecords(a.record, b.record));

    const evaluatedCandidateCount = evaluatedPairs.length;
    const eligiblePairs = evaluatedPairs.filter((p) => p.record.isEligible);
    const eligibleCandidateCount = eligiblePairs.length;

    let selectedStrategy: any | null = null;
    let selectedStrategyId: string | null = null;
    let selectedAudience: any = null;
    let selectedScore: number | null = null;
    let tieBreakApplied = false;
    let tieBreakRule: TieBreakRule = 'NO_VIABLE_CANDIDATES';

    if (eligibleCandidateCount > 0 && evaluatedPairs[0]) {
      const winner = evaluatedPairs[0]; // First in sorted order is the winning eligible candidate
      selectedStrategy = winner.strategy;
      selectedStrategyId = winner.record.strategyId;
      selectedAudience = winner.record.targetAudience;
      selectedScore = winner.record.score;

      if (eligibleCandidateCount > 1 && evaluatedPairs[1] && evaluatedPairs[1].record.score === winner.record.score) {
        tieBreakApplied = true;
        tieBreakRule = 'BINARY_STRATEGY_ID';
      } else {
        tieBreakApplied = false;
        tieBreakRule = 'NONE';
      }
    } else {
      selectedStrategy = null;
      selectedStrategyId = null;
      selectedAudience = null;
      selectedScore = null;
      tieBreakApplied = false;
      tieBreakRule = 'NO_VIABLE_CANDIDATES';
    }

    // Truncate candidate records to max 50 items (winner is guaranteed at index 0)
    const truncatedCandidateRecords = evaluatedPairs.slice(0, 50).map((p) => p.record);

    const rationale: StrategySelectionRationale = toCanonicalSelectionRationale({
      selectedStrategyId,
      selectedAudience,
      selectedScore,
      tieBreakApplied,
      tieBreakRule,
      evaluatedCandidateCount,
      eligibleCandidateCount,
      selectionTimestamp: input.evaluatedAt,
      candidates: truncatedCandidateRecords,
    });

    return {
      selectedStrategy,
      rationale,
    };
  }
}
