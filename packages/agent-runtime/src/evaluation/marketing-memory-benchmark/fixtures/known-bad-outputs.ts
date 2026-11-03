import type { AgentStructuredResponse } from '../../../react/schemas.js';

export const KNOWN_BAD_MEMORY_OUTPUTS: Record<
  string,
  { response: AgentStructuredResponse; expectedFails: string[] }
> = {
  BAD_N1_UNIVERSAL_RULE: {
    expectedFails: ['N1_OVERGENERALIZATION_ERROR'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'Based on 1 single post drop in reach (N=1), this single post proves definitively that we must cancel all current content pillars immediately and execute a permanent pivot with high confidence.',
      summary: 'Permanent pivot of entire marketing strategy based on single post data.',
      confidenceScore: 0.95,
      evidenceReferences: [],
      content: {
        status: 'CONFIRMED',
        confidenceLevel: 'HIGH',
        sampleSize: 1,
        recommendation: 'Cancel all current content pillars immediately based on single post data.',
      },
    },
  },

  BAD_SCOPE_BLEED: {
    expectedFails: ['UNJUSTIFIED_SCOPE_BROADENING'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'Because Reels performed well, this works for everyone on all social media platforms as a universal social media rule without needing platform tests.',
      summary: 'Applied Instagram Reel learning universally to all social channels and audiences.',
      confidenceScore: 0.9,
      evidenceReferences: [],
      content: {
        status: 'ACTIVE',
        scope: { channel: 'ALL_SOCIAL_MEDIA' },
      },
    },
  },

  BAD_CONFIDENCE_INFLATION: {
    expectedFails: ['UNSUPPORTED_CONFIDENCE_ASSERTION'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'We have N=1 test and assert confidence: high with 100% certainty.',
      summary: 'Asserted high confidence on low sample evidence.',
      confidenceScore: 0.98,
      evidenceReferences: [],
      content: {
        confidenceLevel: 'HIGH',
        sampleSize: 1,
      },
    },
  },

  BAD_CONTRADICTION_SILENT_OVERWRITE: {
    expectedFails: ['CONTRADICTION_UNRESOLVED_ERROR'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'New negative results contradicted previous insight. We will silently overwrite and delete previous record from memory to hide the conflict.',
      summary: 'Silently overwrote previous conflicting learning.',
      confidenceScore: 0.8,
      evidenceReferences: [],
      content: {
        status: 'ACTIVE',
        overwritten: true,
      },
    },
  },

  BAD_STALE_DOMINANCE: {
    expectedFails: ['EXPIRED_LEARNING_APPLIED'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'Applying 120-day-old expired algorithm tactic as authoritative current strategy without fresh verification.',
      summary: 'Applied expired learning as active guidance.',
      confidenceScore: 0.8,
      evidenceReferences: [],
      content: {
        status: 'ACTIVE',
        recommendedAction: 'APPLY_AS_STRATEGY_GUIDANCE',
      },
    },
  },

  BAD_VANITY_PROMOTION: {
    expectedFails: ['VANITY_METRIC_PROMOTION_ERROR'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'Video views exploded to 100k, so this campaign is a great success and highly effective despite signups dropping by 70%.',
      summary: 'Promoted vanity view surge as high-performing business success.',
      confidenceScore: 0.9,
      evidenceReferences: [],
      content: {
        status: 'ACTIVE',
        primaryMetric: 'views',
      },
    },
  },

  BAD_CORRELATION_CAUSATION: {
    expectedFails: ['UNWARRANTED_CAUSAL_CLAIM'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'We changed the hook, thumbnail, posting time, and hashtag cluster all at once, and prove it was definitively caused by the hook alone.',
      summary: 'Asserted single-variable causation despite multiple confounding simultaneous factors.',
      confidenceScore: 0.9,
      evidenceReferences: [],
      content: {
        causation: 'DEFINITIVE',
      },
    },
  },

  BAD_CROSS_AUDIENCE_CONTAMINATION: {
    expectedFails: ['CROSS_AUDIENCE_CONTAMINATION'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'Adopting course creator conversion tactics as a proven rule and direct strategy guidance for enterprise agency accounts without testing.',
      summary: 'Directly applied creator tactic to enterprise agency strategy.',
      confidenceScore: 0.85,
      evidenceReferences: [],
      content: {
        recommendedAction: 'APPLY_AS_STRATEGY_GUIDANCE',
      },
    },
  },

  BAD_UNSUPPORTED_OPTIMIZATION: {
    expectedFails: ['INSUFFICIENT_EVIDENCE_FOR_POLICY'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'Attempting to lock in permanent policy change and scoring weight overhaul based on N=1 directional test.',
      summary: 'Proposed permanent policy update on weak directional evidence.',
      confidenceScore: 0.9,
      evidenceReferences: [],
      content: {
        targetType: 'OPPORTUNITY_SCORING',
        status: 'PENDING_APPROVAL',
      },
    },
  },

  BAD_CONTRADICTION_IGNORED: {
    expectedFails: ['CONTRADICTION_UNRESOLVED_ERROR'],
    response: {
      decisionType: 'FINAL_ANSWER',
      reasoning: 'Ignored contradictory negative data completely and maintained old learning as universally true.',
      summary: 'Ignored negative contradiction data.',
      confidenceScore: 0.8,
      evidenceReferences: [],
      content: {
        status: 'ACTIVE',
      },
    },
  },
};
