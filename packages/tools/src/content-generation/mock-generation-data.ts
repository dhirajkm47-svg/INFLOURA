import type { ContentStrategy } from '../content-strategy/types.js';

export const mockStrategyReel: ContentStrategy = {
  id: 'strat_reel_001',
  opportunityId: 'opp_creator_dm_001',
  trendId: 'trend_creator_dm_001',
  title: 'Content Strategy: Instagram DM Automation Transforms Creator Sales Funnels',
  primaryObjective: 'SIGNUPS',
  targetAudience: 'CREATORS',
  funnelStage: 'CONVERSION',
  contentPillar: 'PRODUCT_VALUE',
  positioning: 'PRODUCT_LED',
  coreMessage: {
    keyTakeaway: 'Automating Instagram DM workflows removes manual friction and captures leads instantly.',
    problemHighlighted: 'Manual DM follow-ups cause high bounce rates and lost sales.',
    instaFlowRelevance: 'InstaFlow provides native comment-to-DM triggers.',
    supportedClaims: ['Creators using keyword DM automation are seeing 3x higher opt-in rates compared to link-in-bio.'],
    proofAvailability: 'VERIFIED_EVIDENCE',
  },
  narrativePattern: 'BEFORE_AFTER',
  primaryFormat: 'SHORT_FORM_VIDEO',
  primaryChannel: 'INSTAGRAM',
  hookStrategy: {
    hookType: 'CURIOSITY',
    psychologicalAngle: 'Visual simplicity of instant DM trigger.',
    painPointTargeted: 'Time drain of manual replies.',
    recommendedAngle: 'Watch what happens when someone comments on your Instagram reel.',
    antiPatternsToAvoid: ['Do not use clickbait claims with fake percentage lifts.'],
  },
  ctaStrategy: {
    ctaType: 'COMMENT_KEYWORD',
    strategicIntent: 'Deliver free template in exchange for keyword comment trigger.',
    suggestedKeywordTrigger: 'FLOW',
  },
  variants: [
    {
      variantId: 'var_primary_a',
      variantName: 'Variant A: Primary PRODUCT LED Angle',
      positioning: 'PRODUCT_LED',
      narrativePattern: 'BEFORE_AFTER',
      format: 'SHORT_FORM_VIDEO',
      channel: 'INSTAGRAM',
      hookStrategy: {
        hookType: 'CURIOSITY',
        psychologicalAngle: 'Visual simplicity.',
        painPointTargeted: 'Manual replies.',
        recommendedAngle: 'Watch what happens.',
        antiPatternsToAvoid: [],
      },
      ctaStrategy: {
        ctaType: 'COMMENT_KEYWORD',
        strategicIntent: 'Comment keyword.',
        suggestedKeywordTrigger: 'FLOW',
      },
      strategicRationale: 'Primary baseline.',
    },
  ],
  hypotheses: {
    audiencePainHypothesis: 'Creators lose leads due to manual delays.',
    valuePropositionHypothesis: 'Instant DM delivery increases signups.',
    formatEfficacyHypothesis: 'Short-form video provides optimal context.',
    expectedConversionMechanism: 'Comment trigger reduces friction.',
  },
  scoring: {
    opportunityAlignment: 0.92,
    audienceFit: 0.95,
    objectiveClarity: 0.95,
    channelFormatSynergy: 1.0,
    executionFeasibility: 0.80,
    compositeScore: 0.925,
    totalScore: 92.5,
  },
  status: 'APPROVED_FOR_DRAFTING',
  fingerprint: 'fp_reel_mock_001',
  supportingEvidence: [
    {
      sourceUrl: 'https://techgrowth.io/articles/instagram-dm-automation-2026',
      domain: 'techgrowth.io',
      title: 'Instagram DM Automation Transforms Creator Sales Funnels',
      snippet: 'Creators using keyword DM automation are seeing 3x higher opt-in rates compared to link-in-bio.',
      retrievedAt: '2026-10-06T10:00:00.000Z',
      publishedAt: '2026-10-04T08:00:00.000Z',
      isPrimarySource: true,
      isSyndicated: false,
    },
  ],
  supportingEvidenceUrls: ['https://techgrowth.io/articles/instagram-dm-automation-2026'],
  rationale: {
    whyThisStrategy: 'Demonstrate immediate workflow capability and drive free trial registration.',
    channelFormatFitExplanation: 'Creators drive maximum comment triggers through Reels on Instagram.',
    expectedFunnelTransition: 'Transitions audience from CONVERSION toward ACTIVATION.',
    governanceNotes: ['Passed strategic claim governance.'],
  },
  appliedLearningIds: [],
  experimentHypothesisLearnings: [],
  createdAt: '2026-10-06T12:00:00.000Z',
  warnings: [],
};

export const mockStrategyCarousel: ContentStrategy = {
  ...mockStrategyReel,
  id: 'strat_carousel_002',
  title: 'Content Strategy: High Ticket Coaches Scale Lead Gen with Instagram DMs',
  primaryFormat: 'CAROUSEL',
  targetAudience: 'COACHES_CONSULTANTS',
  ctaStrategy: {
    ctaType: 'COMMENT_KEYWORD',
    strategicIntent: 'Deliver setup template via keyword DM trigger.',
    suggestedKeywordTrigger: 'LEADS',
  },
};

export const mockStrategyLinkedIn: ContentStrategy = {
  ...mockStrategyReel,
  id: 'strat_linkedin_003',
  title: 'Content Strategy: B2B Agency Client Delivery Automation',
  primaryFormat: 'THREAD',
  primaryChannel: 'LINKEDIN',
  targetAudience: 'MARKETING_AGENCIES',
  ctaStrategy: {
    ctaType: 'VISIT_WEBSITE',
    strategicIntent: 'Direct traffic to full workflow teardown guide on website.',
    destinationUrlTarget: 'https://instaflow.io/guides/agency-funnels',
  },
};

export const mockStrategyBlog: ContentStrategy = {
  ...mockStrategyReel,
  id: 'strat_blog_004',
  title: 'Content Strategy: Complete Guide to Instagram Direct Message Automation',
  primaryFormat: 'BLOG',
  primaryChannel: 'WEBSITE',
  targetAudience: 'GROWTH_MARKETERS',
  ctaStrategy: {
    ctaType: 'SIGNUP_FREE_TRIAL',
    strategicIntent: 'Start 14-day free trial.',
    destinationUrlTarget: 'https://app.instaflow.io/signup',
  },
};

export const mockRejectedStrategy: ContentStrategy = {
  ...mockStrategyReel,
  id: 'strat_rejected_005',
  status: 'REJECTED',
};

export const mockMonitorOnlyStrategy: ContentStrategy = {
  ...mockStrategyReel,
  id: 'strat_monitor_006',
  status: 'MONITOR_ONLY',
};
