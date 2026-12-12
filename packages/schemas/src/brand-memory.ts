import { z } from 'zod';

/**
 * Valid brand voice tones for Infloura content generation and ReAct reasoning.
 */
export const BrandVoiceToneEnum = z.enum([
  'EMPOWERING_PRACTICAL',
  'AUTHORITATIVE_EDUCATIONAL',
  'CONVERSATIONAL_DIRECT',
  'INSPIRATIONAL_BOLD',
]);
export type BrandVoiceTone = z.infer<typeof BrandVoiceToneEnum>;

/**
 * Brand Voice Configuration Schema.
 * Owned by @infloura/schemas to maintain acyclic dependency direction:
 * schemas -> database -> tools -> agent-runtime.
 */
export const BrandVoiceConfigSchema = z.object({
  tone: BrandVoiceToneEnum.default('EMPOWERING_PRACTICAL'),
  targetReadingGradeLevel: z.number().int().min(4).max(14).default(7),
  styleGuidelines: z.object({
    useShortParagraphs: z.boolean().default(true),
    avoidFluffAndBuzzwords: z.boolean().default(true),
    leadWithProblemOrInsight: z.boolean().default(true),
    emphasizeTimeSavingsAndSpeed: z.boolean().default(true),
  }).default({}),
  forbiddenWords: z.array(z.string().min(1)).default([]),
});
export type BrandVoiceConfig = z.infer<typeof BrandVoiceConfigSchema>;

/**
 * Brand Profile Schema representing persistent brand identity and memory.
 */
export const BrandProfileSchema = z.object({
  id: z.string().trim().min(1, 'Brand id cannot be empty'),
  brandName: z.string().trim().min(1, 'Brand name cannot be empty'),
  primaryValueProp: z.string().trim().min(1, 'Primary value proposition cannot be empty'),
  tone: BrandVoiceToneEnum.default('EMPOWERING_PRACTICAL'),
  targetReadingGradeLevel: z.number().int().min(4).max(14).default(7),
  styleGuidelines: z.object({
    useShortParagraphs: z.boolean().default(true),
    avoidFluffAndBuzzwords: z.boolean().default(true),
    leadWithProblemOrInsight: z.boolean().default(true),
    emphasizeTimeSavingsAndSpeed: z.boolean().default(true),
  }).default({}),
  forbiddenWords: z.array(z.string().trim().min(1)).default([]),
  isDefault: z.boolean().default(false),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
});
export type BrandProfile = z.infer<typeof BrandProfileSchema>;

/**
 * Supported target audience keys matching Infloura opportunity and content strategy definitions.
 */
export const TargetAudienceEnum = z.enum([
  'CREATORS',
  'COACHES_CONSULTANTS',
  'MARKETING_AGENCIES',
  'SMALL_BUSINESSES',
  'SERVICE_PROVIDERS',
  'GROWTH_MARKETERS',
]);
export type TargetAudience = z.infer<typeof TargetAudienceEnum>;

/**
 * Audience Persona Schema representing structured target audience memory.
 */
export const AudiencePersonaSchema = z.object({
  id: z.string().trim().min(1, 'Persona id cannot be empty'),
  brandId: z.string().trim().min(1, 'Brand id cannot be empty'),
  audienceKey: TargetAudienceEnum,
  personaName: z.string().trim().min(1, 'Persona name cannot be empty'),
  painPoints: z.array(z.string().trim().min(1)).min(1, 'At least one pain point is required'),
  primaryGoals: z.array(z.string().trim().min(1)).min(1, 'At least one primary goal is required'),
  tonePreference: BrandVoiceToneEnum.default('EMPOWERING_PRACTICAL'),
  commonObjections: z.array(z.string().trim().min(1)).default([]),
  exclusions: z.array(z.string().trim().min(1)).default([]),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
});
export type AudiencePersona = z.infer<typeof AudiencePersonaSchema>;

/**
 * Single authoritative mapping function: pure in-memory projection from BrandProfile to BrandVoiceConfig.
 * Every resolution path derives BrandVoiceConfig through this function.
 */
export function mapBrandProfileToBrandVoice(profile: BrandProfile): BrandVoiceConfig {
  return {
    tone: profile.tone,
    targetReadingGradeLevel: profile.targetReadingGradeLevel,
    styleGuidelines: {
      useShortParagraphs: profile.styleGuidelines.useShortParagraphs,
      avoidFluffAndBuzzwords: profile.styleGuidelines.avoidFluffAndBuzzwords,
      leadWithProblemOrInsight: profile.styleGuidelines.leadWithProblemOrInsight,
      emphasizeTimeSavingsAndSpeed: profile.styleGuidelines.emphasizeTimeSavingsAndSpeed,
    },
    forbiddenWords: [...profile.forbiddenWords],
  };
}

/**
 * Static baseline brand profile for InstaFlow (Mode A legacy fallback compatibility).
 */
export const STATIC_INSTAFLOW_BRAND_PROFILE: BrandProfile = {
  id: 'brand_instaflow_default',
  brandName: 'InstaFlow',
  primaryValueProp: 'Instagram DM Automation & Creator Lead Funnels',
  tone: 'EMPOWERING_PRACTICAL',
  targetReadingGradeLevel: 7,
  styleGuidelines: {
    useShortParagraphs: true,
    avoidFluffAndBuzzwords: true,
    leadWithProblemOrInsight: true,
    emphasizeTimeSavingsAndSpeed: true,
  },
  forbiddenWords: [
    'revolutionary',
    'game-changing',
    '10x your sales overnight',
    'guaranteed riches',
    'secret hack',
    'magic bullet',
    'guaranteed',
    '100% success',
    'synergy',
    'disruptive paradigm',
  ],
  isDefault: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

/**
 * Default seeded audience personas for InstaFlow.
 */
export const DEFAULT_INSTAFLOW_PERSONAS: AudiencePersona[] = [
  {
    id: 'persona_instaflow_creators',
    brandId: 'brand_instaflow_default',
    audienceKey: 'CREATORS',
    personaName: 'Content Creators & Influencers',
    painPoints: [
      'Manual DM replies taking 3+ hours daily',
      'Losing high-intent follower leads in flooded inboxes',
      'Low link-in-bio click-through rates',
    ],
    primaryGoals: [
      'Automate lead magnet distribution via comments',
      'Convert viral reels directly into email subscribers',
      'Save time on repetitive follower messaging',
    ],
    tonePreference: 'CONVERSATIONAL_DIRECT',
    commonObjections: [
      'Worried about account suspension for automated DMs',
      'Concerned automated replies will sound robotic',
    ],
    exclusions: [
      'guaranteed riches',
      '10x your sales overnight',
      'passive income while you sleep',
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'persona_instaflow_coaches',
    brandId: 'brand_instaflow_default',
    audienceKey: 'COACHES_CONSULTANTS',
    personaName: 'High-Ticket Coaches & Consultants',
    painPoints: [
      'Tired of chasing unqualified discovery call applicants',
      'Inconsistent pipeline for high-ticket coaching programs',
      'Time lost qualifying prospects in DMs',
    ],
    primaryGoals: [
      'Qualify high-ticket prospects automatically in DMs',
      'Book calendar slots directly from reel comments',
      'Build predictable client acquisition funnels',
    ],
    tonePreference: 'AUTHORITATIVE_EDUCATIONAL',
    commonObjections: [
      'High-ticket buyers require personal touch',
      'Concerned about platform API compliance',
    ],
    exclusions: ['cheap course', 'magic bullet', 'easy money'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'persona_instaflow_agencies',
    brandId: 'brand_instaflow_default',
    audienceKey: 'MARKETING_AGENCIES',
    personaName: 'Boutique & Performance Marketing Agencies',
    painPoints: [
      'Struggling to prove ROI on organic social retainers',
      'Manual reporting and lead tracking across client accounts',
      'Client churn due to vanity metrics',
    ],
    primaryGoals: [
      'Deliver measurable comment-to-lead attribution for clients',
      'Scale client inbound DM campaigns without adding headcount',
      'Offer DM automation as a premium service tier',
    ],
    tonePreference: 'AUTHORITATIVE_EDUCATIONAL',
    commonObjections: [
      'Multi-client account management overhead',
      'Client brand voice control and approval safety',
    ],
    exclusions: ['cheap hack', 'secret trick', 'synergy'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'persona_instaflow_smallbiz',
    brandId: 'brand_instaflow_default',
    audienceKey: 'SMALL_BUSINESSES',
    personaName: 'Independent & Local Small Business Owners',
    painPoints: [
      'No dedicated social media or marketing staff',
      'Missing customer inquiries during off-hours',
      'Difficulty converting local engagement into foot traffic or orders',
    ],
    primaryGoals: [
      '24/7 instant response to product inquiries and price requests',
      'Drive store visits and local orders from Instagram',
      'Simple set-and-forget lead capture without complex software',
    ],
    tonePreference: 'EMPOWERING_PRACTICAL',
    commonObjections: [
      'Software is too complicated to set up',
      'Cannot afford expensive enterprise marketing tools',
    ],
    exclusions: ['enterprise suite', 'complex workflows', 'developer-first'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'persona_instaflow_services',
    brandId: 'brand_instaflow_default',
    audienceKey: 'SERVICE_PROVIDERS',
    personaName: 'Freelancers & Professional Service Providers',
    painPoints: [
      'Feast or famine client pipeline',
      'Back-and-forth messaging just to share pricing and availability',
      'Prospects ghosting before booking consultation',
    ],
    primaryGoals: [
      'Instant portfolio and pricing delivery via keyword trigger',
      'Streamline booking inquiry qualification',
      'Establish professional authority and responsiveness',
    ],
    tonePreference: 'EMPOWERING_PRACTICAL',
    commonObjections: [
      'Services are custom and cannot be templated',
      'Privacy of client communications',
    ],
    exclusions: ['get rich quick', 'instant scale', 'outsourced agency'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'persona_instaflow_growth',
    brandId: 'brand_instaflow_default',
    audienceKey: 'GROWTH_MARKETERS',
    personaName: 'Data-Driven Growth Marketers & Tech Founders',
    painPoints: [
      'High customer acquisition cost (CAC) on paid social ads',
      'Dark social traffic unable to be attributed accurately',
      'Low conversion rates on standard landing pages',
    ],
    primaryGoals: [
      'Build zero-CAC organic conversion loops on Instagram',
      'Full-funnel conversion attribution from reel to CRM',
      'A/B test DM conversation flows and keyword triggers',
    ],
    tonePreference: 'CONVERSATIONAL_DIRECT',
    commonObjections: [
      'Lack of webhook and API integration depth',
      'Attribution accuracy across Meta platforms',
    ],
    exclusions: ['game-changing', 'disruptive paradigm', '100% success'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];
