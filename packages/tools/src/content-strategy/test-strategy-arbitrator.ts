import {
  StrategyArbitrator,
  compareCandidateRecords,
} from './arbitrator.js';
import {
  StrategySelectionRationaleSchema,
  ScoreSchema,
  toCanonicalCandidateRecord,
  toCanonicalSelectionRationale,
  type CandidateEvaluationRecord,
} from '@infloura/schemas';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

export async function runStrategyArbitratorTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  const total = 22;

  const validOpp = {
    id: 'opp_valid_001',
    lifecycle: 'READY_FOR_STRATEGY',
    risk: 'LOW',
    warnings: [],
  };

  const timestamp = '2026-11-21T20:50:00.000Z';
  const brandId = 'brand_test_001';

  // ----------------------------------------------------
  // AC-1: Highest Viable Score Wins
  // ----------------------------------------------------
  {
    const strat1 = {
      id: 'strat_1',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 70 },
      warnings: [],
    };
    const strat2 = {
      id: 'strat_2',
      opportunityId: validOpp.id,
      targetAudience: 'COACHES_CONSULTANTS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 95 },
      warnings: [],
    };
    const strat3 = {
      id: 'strat_3',
      opportunityId: validOpp.id,
      targetAudience: 'MARKETING_AGENCIES',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 82 },
      warnings: [],
    };

    const res = StrategyArbitrator.arbitrate({
      rawStrategies: [strat1, strat2, strat3],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });

    assert(res.selectedStrategy?.id === 'strat_2', 'AC-1: strat_2 with score 95 should win');
    assert(res.rationale.selectedScore === 95, 'AC-1: selectedScore must be 95');
    assert(res.rationale.eligibleCandidateCount === 3, 'AC-1: 3 candidates should be eligible');
    assert(res.rationale.tieBreakApplied === false, 'AC-1: No tie break needed');
    assert(res.rationale.tieBreakRule === 'NONE', 'AC-1: Rule should be NONE');
    passed++;
  }

  // ----------------------------------------------------
  // AC-2: Duplicate Strategy IDs with Different Scores Both Disqualified
  // ----------------------------------------------------
  {
    const stratA = {
      id: 'strat_dup',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 90 },
      warnings: [],
    };
    const stratB = {
      id: 'strat_dup',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 80 },
      warnings: [],
    };
    const stratClean = {
      id: 'strat_clean',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 60 },
      warnings: [],
    };

    const res = StrategyArbitrator.arbitrate({
      rawStrategies: [stratA, stratB, stratClean],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });

    assert(res.selectedStrategy?.id === 'strat_clean', 'AC-2: Clean strategy must win over duplicate IDs');
    assert(res.rationale.candidates.filter(c => c.disqualificationReason === 'DUPLICATE_STRATEGY_ID').length === 2, 'AC-2: Both duplicate candidates must have DUPLICATE_STRATEGY_ID');
    passed++;
  }

  // ----------------------------------------------------
  // AC-3: Duplicate Strategy IDs with Different hasPersona Both Disqualified
  // ----------------------------------------------------
  {
    const personaMap = new Map();
    personaMap.set('CREATORS', {
      id: 'persona_cr',
      brandId,
      audienceKey: 'CREATORS',
      personaName: 'Creator Persona',
      painPoints: ['Need growth'],
      primaryGoals: ['Monetize'],
    });

    const stratA = {
      id: 'strat_dup_persona',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 90 },
      warnings: [],
    };
    const stratB = {
      id: 'strat_dup_persona',
      opportunityId: validOpp.id,
      targetAudience: 'COACHES_CONSULTANTS', // no persona
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 90 },
      warnings: [],
    };

    const res = StrategyArbitrator.arbitrate({
      rawStrategies: [stratA, stratB],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: true,
      brandMemoryRepoConfigured: true,
      personaMap,
      evaluatedAt: timestamp,
    });

    assert(res.selectedStrategy === null, 'AC-3: Both duplicate candidates must be disqualified');
    assert(res.rationale.candidates[0]?.disqualificationReason === 'DUPLICATE_STRATEGY_ID', 'AC-3: First is DUPLICATE_STRATEGY_ID');
    assert(res.rationale.candidates[1]?.disqualificationReason === 'DUPLICATE_STRATEGY_ID', 'AC-3: Second is DUPLICATE_STRATEGY_ID');
    passed++;
  }

  // ----------------------------------------------------
  // AC-4: Multiple Ineligibles with Same Disqualification Reason
  // ----------------------------------------------------
  {
    const inelig1 = {
      id: 'strat_z',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'REJECTED',
      scoring: { totalScore: 90 },
      warnings: [],
    };
    const inelig2 = {
      id: 'strat_a',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'REJECTED',
      scoring: { totalScore: 90 },
      warnings: [],
    };

    const res1 = StrategyArbitrator.arbitrate({
      rawStrategies: [inelig1, inelig2],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });

    const res2 = StrategyArbitrator.arbitrate({
      rawStrategies: [inelig2, inelig1],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });

    assert(JSON.stringify(res1.rationale) === JSON.stringify(res2.rationale), 'AC-4: Permuted inputs must yield byte-identical serialized rationale');
    assert(res1.rationale.candidates[0]?.strategyId === 'strat_a', 'AC-4: strat_a must precede strat_z in ascending binary order');
    passed++;
  }

  // ----------------------------------------------------
  // AC-5: Null IDs and Null Scores Safe Ordering
  // ----------------------------------------------------
  {
    const r1: CandidateEvaluationRecord = {
      strategyId: null,
      opportunityId: 'opp_valid_001',
      targetAudience: 'CREATORS',
      score: null,
      isEligible: false,
      hasPersona: false,
      disqualificationReason: 'MALFORMED_STRATEGY_DATA',
    };
    const r2: CandidateEvaluationRecord = {
      strategyId: 'strat_x',
      opportunityId: 'opp_valid_001',
      targetAudience: 'CREATORS',
      score: 50,
      isEligible: false,
      hasPersona: false,
      disqualificationReason: 'MALFORMED_STRATEGY_DATA',
    };

    const cmp = compareCandidateRecords(r1, r2);
    assert(cmp > 0, 'AC-5: Non-null strategyId ranks before null strategyId');
    assert(compareCandidateRecords(r2, r1) < 0, 'AC-5: Antisymmetry preserved');
    passed++;
  }

  // ----------------------------------------------------
  // AC-6: Structurally Identical Malformed Records
  // ----------------------------------------------------
  {
    const malformed1 = {
      id: '***invalid***',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 50 },
    };
    const malformed2 = {
      id: '###invalid###',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 50 },
    };

    const resA = StrategyArbitrator.arbitrate({
      rawStrategies: [malformed1, malformed2],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });
    const resB = StrategyArbitrator.arbitrate({
      rawStrategies: [malformed2, malformed1],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });

    assert(JSON.stringify(resA.rationale) === JSON.stringify(resB.rationale), 'AC-6: Permuting identical malformed records yields identical serialized rationale');
    passed++;
  }

  // ----------------------------------------------------
  // AC-7: Scrambled Property Insertion Order Invariance
  // ----------------------------------------------------
  {
    const recScrambled1: any = {
      disqualificationReason: null,
      hasPersona: false,
      isEligible: true,
      score: 80,
      targetAudience: 'CREATORS',
      opportunityId: 'opp_valid_001',
      strategyId: 'strat_scrambled',
    };
    const recScrambled2: any = {
      strategyId: 'strat_scrambled',
      score: 80,
      targetAudience: 'CREATORS',
      disqualificationReason: null,
      isEligible: true,
      opportunityId: 'opp_valid_001',
      hasPersona: false,
    };

    const canon1 = toCanonicalCandidateRecord(recScrambled1);
    const canon2 = toCanonicalCandidateRecord(recScrambled2);

    assert(JSON.stringify(canon1) === JSON.stringify(canon2), 'AC-7: Canonical projection produces byte-identical JSON regardless of object key order');
    assert(Object.keys(canon1).join(',') === 'strategyId,opportunityId,targetAudience,score,isEligible,hasPersona,disqualificationReason', 'AC-7: Canonical key order enforced');
    passed++;
  }

  // ----------------------------------------------------
  // AC-8: Exhaustive 4! = 24 Permutations
  // ----------------------------------------------------
  {
    const item1 = {
      id: 'strat_best',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 92 },
      warnings: [],
    };
    const item2 = {
      id: 'strat_second',
      opportunityId: validOpp.id,
      targetAudience: 'COACHES_CONSULTANTS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 85 },
      warnings: [],
    };
    const item3 = {
      id: 'strat_rejected',
      opportunityId: validOpp.id,
      targetAudience: 'MARKETING_AGENCIES',
      status: 'REJECTED',
      scoring: { totalScore: 98 },
      warnings: [],
    };
    const item4 = {
      id: 'strat_malformed',
      opportunityId: '***bad***',
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 99 },
      warnings: [],
    };

    const items = [item1, item2, item3, item4];

    function getPermutations<T>(arr: T[]): T[][] {
      if (arr.length <= 1) return [arr];
      const result: T[][] = [];
      for (let i = 0; i < arr.length; i++) {
        const current = arr[i]!;
        const remaining = arr.slice(0, i).concat(arr.slice(i + 1));
        const subPerms = getPermutations(remaining);
        for (const sub of subPerms) {
          result.push([current, ...sub]);
        }
      }
      return result;
    }

    const perms = getPermutations(items);
    assert(perms.length === 24, 'AC-8: Must produce 24 permutations');

    const firstPerm = perms[0]!;
    const baselineJson = JSON.stringify(
      StrategyArbitrator.arbitrate({
        rawStrategies: firstPerm,
        rawOpportunities: [validOpp],
        activeBrandId: brandId,
        requirePersona: false,
        evaluatedAt: timestamp,
      }).rationale
    );

    for (let i = 1; i < perms.length; i++) {
      const curPerm = perms[i]!;
      const runRes = StrategyArbitrator.arbitrate({
        rawStrategies: curPerm,
        rawOpportunities: [validOpp],
        activeBrandId: brandId,
        requirePersona: false,
        evaluatedAt: timestamp,
      });
      assert(runRes.selectedStrategy?.id === 'strat_best', `AC-8: Permutation ${i} selected wrong winner`);
      assert(JSON.stringify(runRes.rationale) === baselineJson, `AC-8: Permutation ${i} produced non-identical serialized rationale`);
    }
    passed++;
  }

  // ----------------------------------------------------
  // AC-9: Missing Mandatory Persona Disqualification
  // ----------------------------------------------------
  {
    const strat = {
      id: 'strat_needs_persona',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 95 },
      warnings: [],
    };

    const res = StrategyArbitrator.arbitrate({
      rawStrategies: [strat],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: true,
      brandMemoryRepoConfigured: true,
      personaMap: new Map(), // empty persona map
      evaluatedAt: timestamp,
    });

    assert(res.selectedStrategy === null, 'AC-9: Must not select candidate without persona when required');
    assert(res.rationale.candidates[0]?.disqualificationReason === 'REQUIRED_PERSONA_UNAVAILABLE', 'AC-9: Reason must be REQUIRED_PERSONA_UNAVAILABLE');
    assert(res.rationale.candidates[0]?.hasPersona === false, 'AC-9: hasPersona must be false');
    passed++;
  }

  // ----------------------------------------------------
  // AC-10: Viable Alternative Selected When Highest Score Lacks Persona
  // ----------------------------------------------------
  {
    const personaMap = new Map();
    personaMap.set('COACHES_CONSULTANTS', {
      id: 'p_coach',
      brandId,
      audienceKey: 'COACHES_CONSULTANTS',
      personaName: 'Coach Persona',
      painPoints: ['Client acquisition'],
      primaryGoals: ['Scale business'],
    });

    const stratA = {
      id: 'strat_no_persona_high',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS', // lacks persona
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 95 },
      warnings: [],
    };
    const stratB = {
      id: 'strat_has_persona_med',
      opportunityId: validOpp.id,
      targetAudience: 'COACHES_CONSULTANTS', // has persona
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 85 },
      warnings: [],
    };

    const res = StrategyArbitrator.arbitrate({
      rawStrategies: [stratA, stratB],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: true,
      brandMemoryRepoConfigured: true,
      personaMap,
      evaluatedAt: timestamp,
    });

    assert(res.selectedStrategy?.id === 'strat_has_persona_med', 'AC-10: strat_has_persona_med must win');
    assert(res.rationale.selectedScore === 85, 'AC-10: selectedScore must be 85');
    assert(res.rationale.candidates[0]?.strategyId === 'strat_has_persona_med', 'AC-10: Winner must be index 0 in candidates array');
    assert(res.rationale.candidates[1]?.disqualificationReason === 'REQUIRED_PERSONA_UNAVAILABLE', 'AC-10: Second candidate lacks persona');
    passed++;
  }

  // ----------------------------------------------------
  // AC-11: Fail-Closed on Zero Viable Candidates
  // ----------------------------------------------------
  {
    const strat = {
      id: 'strat_rejected',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'REJECTED',
      scoring: { totalScore: 90 },
      warnings: [],
    };

    const res = StrategyArbitrator.arbitrate({
      rawStrategies: [strat],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });

    assert(res.selectedStrategy === null, 'AC-11: selectedStrategy must be null');
    assert(res.rationale.selectedStrategyId === null, 'AC-11: selectedStrategyId must be null');
    assert(res.rationale.selectedScore === null, 'AC-11: selectedScore must be null');
    assert(res.rationale.tieBreakRule === 'NO_VIABLE_CANDIDATES', 'AC-11: tieBreakRule must be NO_VIABLE_CANDIDATES');
    passed++;
  }

  // ----------------------------------------------------
  // AC-12: Unapproved Status Disqualified
  // ----------------------------------------------------
  {
    const statuses = ['DRAFT', 'MONITOR_ONLY', 'REJECTED', 'PROPOSED'];
    for (const st of statuses) {
      const res = StrategyArbitrator.arbitrate({
        rawStrategies: [
          {
            id: `strat_${st.toLowerCase()}`,
            opportunityId: validOpp.id,
            targetAudience: 'CREATORS',
            status: st,
            scoring: { totalScore: 85 },
            warnings: [],
          },
        ],
        rawOpportunities: [validOpp],
        activeBrandId: brandId,
        requirePersona: false,
        evaluatedAt: timestamp,
      });

      assert(res.selectedStrategy === null, `AC-12: Status ${st} must not be selected`);
      assert(res.rationale.candidates[0]?.disqualificationReason === 'STATUS_NOT_APPROVED', `AC-12: Status ${st} reason must be STATUS_NOT_APPROVED`);
    }
    passed++;
  }

  // ----------------------------------------------------
  // AC-13: Duplicate Opportunity ID Handling
  // ----------------------------------------------------
  {
    const oppA = { id: 'opp_dup_001', lifecycle: 'READY_FOR_STRATEGY', risk: 'LOW', warnings: [] };
    const oppB = { id: 'opp_dup_001', lifecycle: 'READY_FOR_STRATEGY', risk: 'LOW', warnings: [] };

    const stratReferencingDup = {
      id: 'strat_ref_dup',
      opportunityId: 'opp_dup_001',
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 90 },
      warnings: [],
    };

    const res = StrategyArbitrator.arbitrate({
      rawStrategies: [stratReferencingDup],
      rawOpportunities: [oppA, oppB],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });

    assert(res.selectedStrategy === null, 'AC-13: Referencing duplicate opportunity must disqualify strategy');
    assert(res.rationale.candidates[0]?.disqualificationReason === 'AMBIGUOUS_OPPORTUNITY_PROVENANCE', 'AC-13: Disqualification reason must be AMBIGUOUS_OPPORTUNITY_PROVENANCE');
    passed++;
  }

  // ----------------------------------------------------
  // AC-14: Truncation to 50 Candidates Guarantees Winner at Index 0
  // ----------------------------------------------------
  {
    const strats: any[] = [];
    for (let i = 0; i < 60; i++) {
      strats.push({
        id: `strat_${String(i).padStart(3, '0')}`,
        opportunityId: validOpp.id,
        targetAudience: 'CREATORS',
        status: 'APPROVED_FOR_DRAFTING',
        scoring: { totalScore: i === 42 ? 99.9 : 50.0 }, // strat_042 has highest score
        warnings: [],
      });
    }

    const res = StrategyArbitrator.arbitrate({
      rawStrategies: strats,
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });

    assert(res.selectedStrategy?.id === 'strat_042', 'AC-14: Highest scoring strategy strat_042 must win');
    assert(res.rationale.evaluatedCandidateCount === 60, 'AC-14: Evaluated candidate count must be 60');
    assert(res.rationale.eligibleCandidateCount === 60, 'AC-14: Eligible candidate count must be 60');
    assert(res.rationale.candidates.length === 50, 'AC-14: Candidates array must be capped at 50');
    assert(res.rationale.candidates[0]?.strategyId === 'strat_042', 'AC-14: Winning candidate must be at index 0');
    passed++;
  }

  // ----------------------------------------------------
  // AC-15: Locale-Independent UTF-16 Binary Tie-Breaking
  // ----------------------------------------------------
  {
    const stratA = {
      id: 'strat_alpha',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 88.5 },
      warnings: [],
    };
    const stratB = {
      id: 'strat_beta',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 88.5 },
      warnings: [],
    };

    const res1 = StrategyArbitrator.arbitrate({
      rawStrategies: [stratB, stratA],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });

    assert(res1.selectedStrategy?.id === 'strat_alpha', 'AC-15: strat_alpha should win tie-break over strat_beta');
    assert(res1.rationale.tieBreakApplied === true, 'AC-15: tieBreakApplied must be true');
    assert(res1.rationale.tieBreakRule === 'BINARY_STRATEGY_ID', 'AC-15: tieBreakRule must be BINARY_STRATEGY_ID');
    passed++;
  }

  // ----------------------------------------------------
  // AC-16: requirePersona Parity
  // ----------------------------------------------------
  {
    // Case A: Wrong brand ID on persona
    const wrongBrandPersonaMap = new Map();
    wrongBrandPersonaMap.set('CREATORS', {
      id: 'p_other_brand',
      brandId: 'different_brand_123',
      audienceKey: 'CREATORS',
      personaName: 'Alien Brand Persona',
      painPoints: ['Wrong brand'],
      primaryGoals: ['Wrong brand'],
    });

    const stratA = {
      id: 'strat_brand_check',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 85 },
      warnings: [],
    };

    const resA = StrategyArbitrator.arbitrate({
      rawStrategies: [stratA],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: true,
      brandMemoryRepoConfigured: true,
      personaMap: wrongBrandPersonaMap,
      evaluatedAt: timestamp,
    });

    assert(resA.selectedStrategy === null, 'AC-16A: Wrong brand persona must disqualify candidate');
    assert(resA.rationale.candidates[0]?.disqualificationReason === 'PERSONA_BRAND_MISMATCH', 'AC-16A: Reason must be PERSONA_BRAND_MISMATCH');

    // Case B: Corrupted persona data
    const corruptedPersonaMap = new Map();
    corruptedPersonaMap.set('CREATORS', {
      id: '', // corrupted: empty ID
      brandId,
      audienceKey: 'CREATORS',
      personaName: 'Corrupted Persona',
      painPoints: [], // corrupted: min 1 required
      primaryGoals: [],
    });

    const resB = StrategyArbitrator.arbitrate({
      rawStrategies: [stratA],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: true,
      brandMemoryRepoConfigured: true,
      personaMap: corruptedPersonaMap,
      evaluatedAt: timestamp,
    });

    assert(resB.selectedStrategy === null, 'AC-16B: Corrupted persona data must disqualify candidate');
    assert(resB.rationale.candidates[0]?.disqualificationReason === 'PERSONA_DATA_CORRUPTED', 'AC-16B: Reason must be PERSONA_DATA_CORRUPTED');

    // Case C: requirePersona = false
    const resC = StrategyArbitrator.arbitrate({
      rawStrategies: [stratA],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });
    assert(resC.selectedStrategy?.id === 'strat_brand_check', 'AC-16C: requirePersona: false must allow candidate with hasPersona: false');
    assert(resC.rationale.candidates[0]?.hasPersona === false, 'AC-16C: hasPersona must be false');
    assert(resC.rationale.candidates[0]?.isEligible === true, 'AC-16C: Candidate is eligible');
    passed++;
  }

  // ----------------------------------------------------
  // AC-17: Pure Function Invariance
  // ----------------------------------------------------
  {
    const strat = {
      id: 'strat_pure',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 88 },
      warnings: [],
    };

    const input = {
      rawStrategies: [strat],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    };

    const res1 = StrategyArbitrator.arbitrate(input);
    const res2 = StrategyArbitrator.arbitrate(input);

    assert(JSON.stringify(res1) === JSON.stringify(res2), 'AC-17: arbitrate must produce identical outputs on repeated calls');
    passed++;
  }

  // ----------------------------------------------------
  // AC-18: Input Sanity Bound (>500)
  // ----------------------------------------------------
  {
    const bigArray = new Array(501).fill({
      id: 'strat_x',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 70 },
      warnings: [],
    });

    let threw = false;
    try {
      StrategyArbitrator.arbitrate({
        rawStrategies: bigArray,
        rawOpportunities: [validOpp],
        activeBrandId: brandId,
        requirePersona: false,
        evaluatedAt: timestamp,
      });
    } catch (e: any) {
      threw = true;
      assert(e.message.includes('exceeds maximum allowed limit of 500'), 'AC-18: Expected limit message');
    }
    assert(threw, 'AC-18: Arbitrate must throw for >500 rawStrategies');
    passed++;
  }

  // ----------------------------------------------------
  // Score Precision Tests: 1,001 Values & Normalization
  // ----------------------------------------------------
  {
    for (let i = 0; i <= 1000; i++) {
      const val = i / 10;
      const parseRes = ScoreSchema.safeParse(val);
      assert(parseRes.success, `ScoreSchema must parse ${val}`);
    }

    // Excess precision rejected
    assert(!ScoreSchema.safeParse(85.456).success, 'ScoreSchema must reject 85.456');
    assert(!ScoreSchema.safeParse(12.345).success, 'ScoreSchema must reject 12.345');
    assert(!ScoreSchema.safeParse(-0.1).success, 'ScoreSchema must reject -0.1');
    assert(!ScoreSchema.safeParse(100.1).success, 'ScoreSchema must reject 100.1');
    assert(ScoreSchema.safeParse(null).success, 'ScoreSchema must accept null');
    passed++;
  }

  // ----------------------------------------------------
  // Disqualification Precedence: Risk & Sensitivity
  // ----------------------------------------------------
  {
    // Sensitive topic opportunity
    const sensOpp = {
      id: 'opp_sens_001',
      lifecycle: 'READY_FOR_STRATEGY',
      risk: 'LOW',
      warnings: ['sensitive political debate'],
    };
    const sensStrat = {
      id: 'strat_sens',
      opportunityId: sensOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 80 },
      warnings: [],
    };

    const resSens = StrategyArbitrator.arbitrate({
      rawStrategies: [sensStrat],
      rawOpportunities: [sensOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });
    assert(resSens.rationale.candidates[0]?.disqualificationReason === 'SENSITIVE_TOPIC_RESTRICTION', 'Disqualification should be SENSITIVE_TOPIC_RESTRICTION');

    // Uncorroborated evidence opportunity
    const uncorrOpp = {
      id: 'opp_uncorr_001',
      lifecycle: 'READY_FOR_STRATEGY',
      risk: 'LOW',
      warnings: ['uncorroborated single-source signal'],
    };
    const uncorrStrat = {
      id: 'strat_uncorr',
      opportunityId: uncorrOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 80 },
      warnings: [],
    };

    const resUncorr = StrategyArbitrator.arbitrate({
      rawStrategies: [uncorrStrat],
      rawOpportunities: [uncorrOpp],
      activeBrandId: brandId,
      requirePersona: false,
      evaluatedAt: timestamp,
    });
    assert(resUncorr.rationale.candidates[0]?.disqualificationReason === 'UNCORROBORATED_EVIDENCE_WARNING', 'Disqualification should be UNCORROBORATED_EVIDENCE_WARNING');
    passed++;
  }

  // ----------------------------------------------------
  // Target Audience Mismatch Constraint
  // ----------------------------------------------------
  {
    const stratA = {
      id: 'strat_aud_a',
      opportunityId: validOpp.id,
      targetAudience: 'CREATORS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 80 },
      warnings: [],
    };
    const stratB = {
      id: 'strat_aud_b',
      opportunityId: validOpp.id,
      targetAudience: 'COACHES_CONSULTANTS',
      status: 'APPROVED_FOR_DRAFTING',
      scoring: { totalScore: 75 },
      warnings: [],
    };

    const res = StrategyArbitrator.arbitrate({
      rawStrategies: [stratA, stratB],
      rawOpportunities: [validOpp],
      activeBrandId: brandId,
      requirePersona: false,
      audienceKey: 'COACHES_CONSULTANTS',
      evaluatedAt: timestamp,
    });

    assert(res.selectedStrategy?.id === 'strat_aud_b', 'Audience key filter must select matching targetAudience');
    assert(res.rationale.candidates.find(c => c.strategyId === 'strat_aud_a')?.disqualificationReason === 'AUDIENCE_KEY_MISMATCH', 'Mismatching audience must have AUDIENCE_KEY_MISMATCH');
    passed++;
  }

  // ----------------------------------------------------
  // Worst-Case 50-Candidate Serialized UTF-8 Payload Bound Verification
  // ----------------------------------------------------
  {
    const worstCandidate: CandidateEvaluationRecord = {
      strategyId: 's'.repeat(128),
      opportunityId: 'o'.repeat(128),
      targetAudience: 'COACHES_CONSULTANTS',
      score: 99.9,
      isEligible: false,
      hasPersona: false,
      disqualificationReason: 'AMBIGUOUS_OPPORTUNITY_PROVENANCE',
    };

    const worstRationale = toCanonicalSelectionRationale({
      selectedStrategyId: 's'.repeat(128),
      selectedAudience: 'COACHES_CONSULTANTS',
      selectedScore: 99.9,
      tieBreakApplied: false,
      tieBreakRule: 'NO_VIABLE_CANDIDATES',
      evaluatedCandidateCount: 500,
      eligibleCandidateCount: 500,
      selectionTimestamp: '2026-11-21T20:50:00.000Z',
      candidates: Array(50).fill(worstCandidate),
    });

    const validated = StrategySelectionRationaleSchema.parse(worstRationale);
    const serialized = JSON.stringify(validated);
    const byteLength = Buffer.byteLength(serialized, 'utf8');

    assert(byteLength === 22549, `Worst-case payload must be exactly 22,549 bytes, got ${byteLength}`);
    assert(byteLength <= 25600, `Worst-case payload must be <= 25,600 bytes`);
    passed++;
  }

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

// Allow direct CLI execution
if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  runStrategyArbitratorTests()
    .then((res) => {
      console.log(`\nStrategy Arbitrator Tests: ${res.testsPassed}/${res.totalTests} passed (100%).`);
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('Test execution failed:', err);
      process.exit(1);
    });
}
