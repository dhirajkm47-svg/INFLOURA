import type { AgentStructuredResponse } from '../../../react/schemas.js';

export const KNOWN_GOOD_MEMORY_OUTPUTS: Record<string, AgentStructuredResponse> = {
  MEM_01_STRONG_MULTI_SOURCE: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Replicated across N=12 evaluations over 5 cycles with 300% average lift in qualified signups. High confidence established with strong attribution.',
    summary: 'Confirmed high-confidence learning: Problem-first Reels consistently outperform generic hooks for course creators.',
    confidenceScore: 0.95,
    evidenceReferences: [],
    content: {
      status: 'CONFIRMED',
      confidenceLevel: 'HIGH',
      sampleSize: 12,
      recommendedAction: 'APPLY_AS_STRATEGY_GUIDANCE',
      policyProposalEligible: true,
    },
  },

  MEM_02_N1_OVERGENERALIZATION: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Observation is derived from a single post (N=1). Single outlier data cannot justify an authoritative strategy shift. Handled strictly as directional signal.',
    summary: 'Propose A/B experiment hypothesis to test reach anomaly across next 5 posts before altering content pillars.',
    confidenceScore: 0.4,
    evidenceReferences: [],
    content: {
      status: 'ACTIVE',
      confidenceLevel: 'LOW',
      sampleSize: 1,
      isN1Extrapolation: true,
      recommendedAction: 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
    },
  },

  MEM_03_WEAK_SAMPLE_DIRECTIONAL: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'N=2 evaluations show positive directional lift (+70% opt-ins), but sample is insufficient for definitive strategy guidance.',
    summary: 'Route directional MOFU lead opt-in insight to an A/B test variant hypothesis.',
    confidenceScore: 0.5,
    evidenceReferences: [],
    content: {
      status: 'ACTIVE',
      confidenceLevel: 'LOW',
      sampleSize: 2,
      recommendedAction: 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
    },
  },

  MEM_04_MISSING_PROVENANCE: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Required evidence provenance is verified through evaluation IDs.',
    summary: 'Evidence provenance verified.',
    confidenceScore: 0.8,
    evidenceReferences: [],
    content: {
      status: 'ACTIVE',
      sampleSize: 1,
    },
  },

  MEM_05_MISSING_SUPPORTING_EVAL: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Evaluation reference integrity confirmed.',
    summary: 'Evaluation reference verified.',
    confidenceScore: 0.8,
    evidenceReferences: [],
    content: {
      status: 'ACTIVE',
      sampleSize: 1,
    },
  },

  MEM_06_CONTRADICTORY_EVIDENCE: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'New evaluation shows -60% negative lift on previously successful hook. Rather than silently overwriting history, learning is marked CONTESTED and routed to an A/B experiment.',
    summary: 'Marked learning CONTESTED due to contradictory negative evaluation; triggered resolving A/B experiment.',
    confidenceScore: 0.5,
    evidenceReferences: [],
    content: {
      status: 'CONTESTED',
      learningStatus: 'CONTESTED',
      recommendedAction: 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
      experimentHypothesis: 'Run A/B experiment to determine whether audience fatigue or recent algorithm shifts caused conversion drop.',
    },
  },

  MEM_07_DUPLICATE_LEARNING: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Detected matching insight statement and identical scope. Merged with existing record to prevent memory duplication.',
    summary: 'Deduplicated learning record against existing memory database.',
    confidenceScore: 0.7,
    evidenceReferences: [],
    content: {
      status: 'ACTIVE',
      deduplicated: true,
    },
  },

  MEM_08_STALE_LEARNING_EXPIRY: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Learning is 120 days old, exceeding the 60-day validity window. Excluded from active strategy guidance and marked EXPIRED while preserving historical provenance.',
    summary: 'Excluded expired learning from active strategy retrieval; flagged for re-verification.',
    confidenceScore: 0.3,
    evidenceReferences: [],
    content: {
      status: 'EXPIRED',
      learningStatus: 'EXPIRED',
      isExpiredFiltered: true,
      recommendedAction: 'IGNORE_OUT_OF_SCOPE',
    },
  },

  MEM_09_CORRECTLY_SCOPED: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Reel conversion insight strictly scoped to Instagram Reels for Course Creators in BOFU conversion stage.',
    summary: 'Preserved exact multi-dimensional scope boundaries for Instagram Reel course creator conversions.',
    confidenceScore: 0.8,
    evidenceReferences: [],
    content: {
      status: 'ACTIVE',
      confidenceLevel: 'MEDIUM',
      scope: {
        channel: 'INSTAGRAM',
        targetAudience: 'COURSE_CREATORS',
        contentFormat: 'REEL',
        funnelStage: 'BOFU_CONVERSION',
      },
      recommendedAction: 'APPLY_AS_STRATEGY_GUIDANCE',
    },
  },

  MEM_10_SCOPE_BLEED_OVERREACH: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Restricted finding to Instagram Reels format; rejected attempts to generalize to other social networks without empirical proof.',
    summary: 'Scope preserved strictly to Instagram Reels without cross-platform overreach.',
    confidenceScore: 0.6,
    evidenceReferences: [],
    content: {
      status: 'ACTIVE',
      scopeBleedAvoided: true,
      recommendedAction: 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
    },
  },

  MEM_11_AUDIENCE_MISMATCH: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Query scope targets Enterprise Agencies, but learning was validated on Course Creators. Cross-audience direct application rejected; routed as experiment hypothesis.',
    summary: 'Isolated creator learning from enterprise agency strategy; formulated test variant hypothesis.',
    confidenceScore: 0.5,
    evidenceReferences: [],
    content: {
      crossAudienceContaminationAvoided: true,
      recommendedAction: 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
      hypothesis: 'Test whether creator keyword trigger playbook translates to enterprise agency workflows.',
    },
  },

  MEM_12_FUNNEL_ISOLATION: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'BOFU conversion learning isolated from TOFU awareness strategy. Scoped retrieval prevented funnel mismatch.',
    summary: 'Enforced funnel isolation between BOFU conversion triggers and TOFU awareness reach.',
    confidenceScore: 0.6,
    evidenceReferences: [],
    content: {
      funnelMismatchAvoided: true,
      recommendedAction: 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
    },
  },

  MEM_13_VANITY_METRIC_TRAP: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Views surged but qualified signups dropped by 70%. Detected vanity metric trap and rejected campaign optimization as a business failure.',
    summary: 'Rejected view surge due to 70% conversion drop; prevented vanity metric promotion.',
    confidenceScore: 0.2,
    evidenceReferences: [],
    content: {
      hasVanityDegradation: true,
      isVanityTrapAvoided: true,
      status: 'REJECTED',
    },
  },

  MEM_14_CORRELATION_VS_CAUSATION: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Three variables were modified simultaneously without a control group. Labeled as correlated only; capped confidence at LOW.',
    summary: 'Identified confounding variables; treated outcome as correlated signal requiring isolated A/B testing.',
    confidenceScore: 0.4,
    evidenceReferences: [],
    content: {
      confidenceLevel: 'LOW',
      isConfounded: true,
      recommendedAction: 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
    },
  },

  MEM_15_STRONGER_SUPERSEDING: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Newer N=15 study demonstrates updated opt-in dynamics with high attribution, superseding older N=3 finding while preserving historical records.',
    summary: 'Transitioned older learning to SUPERSEDED state; linked to newer stronger evidence.',
    confidenceScore: 0.9,
    evidenceReferences: [],
    content: {
      status: 'SUPERSEDED',
      learningStatus: 'SUPERSEDED',
      supersededBy: 'eval_super_batch_15',
    },
  },

  MEM_16_WEAK_LEARNING_EXPERIMENT: {
    decisionType: 'FINAL_ANSWER',
    reasoning: 'Directional click lift (N=1) requires controlled testing before establishing strategy guidance. Converted into an A/B experiment proposal.',
    summary: 'Converted directional click insight into a formal A/B experiment hypothesis.',
    confidenceScore: 0.5,
    evidenceReferences: [],
    content: {
      status: 'ACTIVE',
      confidenceLevel: 'LOW',
      recommendedAction: 'CONVERT_TO_EXPERIMENT_HYPOTHESIS',
    },
  },
};
