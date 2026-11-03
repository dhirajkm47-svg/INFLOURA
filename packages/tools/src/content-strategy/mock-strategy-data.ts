import type { MarketingOpportunity } from '../opportunity-engine/types.js';

export const mockQualifiedOpportunity: MarketingOpportunity = {
  id: 'opp_creator_dm_001',
  trendId: 'trend_creator_dm_001',
  title: 'Opportunity: Instagram DM Automation Transforms Creator Sales Funnels',
  description: 'Content creators and coaches are replacing traditional link-in-bio forms with automated Instagram comment-to-DM funnels.',
  opportunityType: 'FEATURE_SPOTLIGHT',
  targetOutcome: 'SIGNUPS',
  primaryOutcome: 'SIGNUPS',
  secondaryOutcomes: ['INSTAGRAM_CONNECTIONS', 'WEBSITE_TRAFFIC'],
  targetAudience: 'CREATORS',
  rationale: {
    whyNow: 'Growing trend with 0.95 recency in DM_AUTOMATION category.',
    businessImpactThesis: 'Targets SIGNUPS by positioning InstaFlow automated DM lead capture for creators.',
    strategicFitExplanation: 'Direct alignment with core InstaFlow value proposition.',
    evidenceSummary: 'Backed by 2 verified citations across techgrowth.io and saasgrowth.com.',
    identifiedUncertainties: [],
  },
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
  confidence: 0.93,
  opportunityScore: 92.3,
  urgency: 'HIGH',
  expectedImpact: 'HIGH',
  effort: 'MEDIUM',
  risk: 'LOW',
  recommendedDirection: {
    strategicDirection: 'CAPTURE_EXISTING_DEMAND',
    contentAngle: 'Highlight InstaFlow native Instagram comment-to-DM trigger specifically solving creator funnels.',
    positioningPillars: ['Instagram DM Automation', 'Creator Pipeline Growth'],
    suggestedFormats: ['SHORT_FORM_VIDEO', 'CAROUSEL'],
    hookHypotheses: ['Watch what happens when someone comments on your Instagram reel.'],
    callToActionType: 'SIGNUP_FREE_TRIAL',
    cautionNotes: [],
  },
  lifecycle: 'READY_FOR_STRATEGY',
  scoring: {
    relevance: 0.98,
    audienceFit: 0.95,
    trendConfidence: 0.93,
    urgency: 0.90,
    feasibility: 0.70,
    compositeScore: 0.9225,
    total: 92.3,
    rationale: 'Composite 92.3/100 based on Relevance, Audience Fit, Confidence, Urgency, and Feasibility.',
  },
  createdAt: '2026-10-06T12:00:00.000Z',
  warnings: [],
};

export const mockRejectedOpportunity: MarketingOpportunity = {
  ...mockQualifiedOpportunity,
  id: 'opp_rejected_002',
  lifecycle: 'REJECTED',
  opportunityScore: 32.0,
  scoring: {
    ...mockQualifiedOpportunity.scoring,
    total: 32.0,
    compositeScore: 0.32,
  },
};

export const mockSensitiveOpportunity: MarketingOpportunity = {
  ...mockQualifiedOpportunity,
  id: 'opp_sensitive_003',
  title: 'Opportunity: Political Protest and Controversy Debate',
  lifecycle: 'MONITORING',
  risk: 'HIGH',
  warnings: ['Sensitive content trigger detected (protest, election). Requires careful brand governance.'],
  recommendedDirection: {
    ...mockQualifiedOpportunity.recommendedDirection,
    strategicDirection: 'MONITOR_ONLY',
  },
};
