import { z } from 'zod';
import {
  ContentFormatSchema,
  ContentStrategySchema,
  DistributionChannelSchema,
} from '../content-strategy/schemas.js';
import {
  CampaignBriefSchema,
  ContentFormatSchema as DraftFormatSchema,
  ContentPlatformSchema as DraftPlatformSchema,
  RenderedMediaAssetSchema,
} from '@infloura/schemas';
import { TrendEvidenceReferenceSchema } from '../trend-intelligence/schemas.js';

/**
 * Controlled Content-Type Taxonomy
 */
export const ContentTypeSchema = z.enum([
  'INSTAGRAM_REEL',
  'INSTAGRAM_CAROUSEL',
  'INSTAGRAM_STORY',
  'LINKEDIN_POST',
  'LINKEDIN_CAROUSEL',
  'YOUTUBE_SHORT',
  'BLOG_POST',
  'CASE_STUDY',
]);

/**
 * Lifecycle and Approval Status of Generated Content
 */
export const ContentStatusSchema = z.enum([
  'GENERATED',
  'VALIDATING',
  'NEEDS_REVIEW',
  'APPROVED',
  'READY_FOR_EXECUTION',
  'REJECTED',
  'FAILED',
  'EXPIRED',
]);

/**
 * Scoped Positive Integer Schema
 * Converts unambiguous positive integer digit strings (e.g. "1", " 2 ") to numbers
 * while rejecting booleans, floats, zeroes, negatives, empty strings, null, and non-numeric text.
 */
export const PositiveIntegerSchema = z.preprocess((val) => {
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      return parseInt(trimmed, 10);
    }
  }
  return val;
}, z.number().int().positive());

/**
 * Structured Beat for Video Scripts (Reels / Shorts)
 */
export const VideoBeatSchema = z.object({
  beatNumber: PositiveIntegerSchema,
  timestampSeconds: z.string(),
  spokenScript: z.string().min(1),
  visualDirection: z.string().min(1),
  onScreenText: z.string().optional(),
});

/**
 * Instagram Reel Specific Structure
 */
export const InstagramReelStructureSchema = z.object({
  hook: z.object({
    spokenHook: z.string().min(1),
    visualHook: z.string().min(1),
    onScreenTitle: z.string().min(1),
  }),
  beats: z.array(VideoBeatSchema).min(2).max(6),
  callToAction: z.object({
    spokenCta: z.string().min(1),
    keywordTrigger: z.string().optional(),
    visualEnding: z.string().min(1),
  }),
  caption: z.string().min(1),
  suggestedAudioType: z.enum(['TRENDING_VOICEOVER', 'TALKING_HEAD', 'UPBEAT_TECH']).default('TALKING_HEAD'),
  mediaAsset: RenderedMediaAssetSchema.optional(),
});

/**
 * Individual Carousel Slide Structure
 */
export const CarouselSlideSchema = z.object({
  slideNumber: PositiveIntegerSchema,
  headline: z.string().min(1),
  bodyPoints: z.array(z.string()).min(1).max(4),
  visualLayoutNote: z.string().min(1),
  slideType: z.enum(['HOOK', 'CONTEXT', 'TACTIC', 'COMPARISON', 'CTA']),
});

/**
 * Instagram / LinkedIn Carousel Structure
 */
export const CarouselStructureSchema = z.object({
  slides: z.array(CarouselSlideSchema).min(3).max(10),
  caption: z.string().min(1),
  callToActionSlide: z.object({
    headline: z.string().min(1),
    actionInstruction: z.string().min(1),
    keywordTrigger: z.string().optional(),
  }),
});

/**
 * LinkedIn Text Post Structure
 */
export const LinkedInPostStructureSchema = z.object({
  hookLines: z.array(z.string()).min(1).max(3),
  coreInsight: z.string().min(1),
  bulletTakeaways: z.array(z.string()).min(2).max(6),
  closingQuestion: z.string().min(1),
  callToAction: z.string().min(1),
});

/**
 * Long-Form Blog / Case Study Structure
 */
export const BlogPostStructureSchema = z.object({
  h1Title: z.string().min(1),
  metaDescription: z.string().min(1),
  introduction: z.string().min(1),
  sections: z.array(
    z.object({
      h2Heading: z.string().min(1),
      bodyParagraphs: z.array(z.string()).min(1),
      calloutTip: z.string().optional(),
    })
  ).min(2),
  conclusion: z.string().min(1),
  finalCta: z.string().min(1),
});

/**
 * Content Quality Report Structure
 */
export const ContentQualityReportSchema = z.object({
  strategyAlignmentScore: z.number().min(0).max(1),
  brandVoiceScore: z.number().min(0).max(1),
  claimSafetyPassed: z.boolean(),
  productFactsVerified: z.boolean(),
  formatCompliancePassed: z.boolean(),
  overallScore: z.number().min(0).max(100),
  feedbackNotes: z.array(z.string()).default([]),
});

/**
 * Verified Product Fact Schema
 */
export const VerifiedProductFactSchema = z.object({
  factId: z.string(),
  featureName: z.string(),
  verifiedCapability: z.string(),
  verifiedLimitation: z.string().optional(),
  complianceRule: z.string(),
});

/**
 * Brand Voice Configuration Schema
 */
export const BrandVoiceConfigSchema = z.object({
  tone: z.enum(['EMPOWERING_PRACTICAL', 'AUTHORITATIVE_EDUCATIONAL', 'CONVERSATIONAL_DIRECT']).default('EMPOWERING_PRACTICAL'),
  targetReadingGradeLevel: z.number().min(4).max(14).default(7),
  styleGuidelines: z.object({
    useShortParagraphs: z.boolean().default(true),
    avoidFluffAndBuzzwords: z.boolean().default(true),
    leadWithProblemOrInsight: z.boolean().default(true),
    emphasizeTimeSavingsAndSpeed: z.boolean().default(true),
  }).default({}),
  forbiddenWords: z.array(z.string()).default([
    'revolutionary',
    'game-changing',
    '10x your sales overnight',
    'guaranteed riches',
    'secret hack',
    'magic bullet',
    'guaranteed',
    '100% success',
  ]),
});

/**
 * Format Constraints Schema
 */
export const FormatConstraintConfigSchema = z.object({
  maxCaptionLength: z.number().int().positive().default(2200),
  maxReelDurationSeconds: z.number().int().positive().default(60),
  minReelBeats: z.number().int().positive().default(2),
  maxReelBeats: z.number().int().positive().default(6),
  minCarouselSlides: z.number().int().positive().default(3),
  maxCarouselSlides: z.number().int().positive().default(10),
  requireKeywordCta: z.boolean().default(true),
});

/**
 * Discriminated / Format-Compatible Union for Structured Content
 */
export const StructuredContentSchema = z.union([
  InstagramReelStructureSchema,
  CarouselStructureSchema,
  LinkedInPostStructureSchema,
  BlogPostStructureSchema,
]);

/**
 * Complete GeneratedContent Domain Schema
 */
export const GeneratedContentSchema = z.object({
  id: z.string(),
  strategyId: z.string(),
  opportunityId: z.string(),
  trendId: z.string(),
  contentType: ContentTypeSchema,
  channel: DistributionChannelSchema,
  format: ContentFormatSchema,
  variantName: z.string().default('DIRECT'),
  version: z.number().int().positive().default(1),
  parentContentId: z.string().optional(),
  revisionReason: z.string().optional(),
  title: z.string().min(1),
  hookText: z.string().min(1),
  primaryBody: z.string().min(1),
  caption: z.string(),
  callToActionText: z.string().min(1),
  keywordTrigger: z.string().optional(),
  hashtags: z.array(z.string()).default([]),
  visualSuggestions: z.array(z.string()).default([]),
  structuredContent: StructuredContentSchema,
  qualityReport: ContentQualityReportSchema,
  status: ContentStatusSchema.default('NEEDS_REVIEW'),
  supportingEvidence: z.array(TrendEvidenceReferenceSchema).default([]),
  supportingEvidenceUrls: z.array(z.string().url()).default([]),
  generationMetadata: z.object({
    providerName: z.string(),
    modelName: z.string(),
    durationMs: z.number().nonnegative(),
    temperature: z.number().optional(),
    payloadHash: z.string(),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
  warnings: z.array(z.string()).default([]),
});

/**
 * Strict allowlist of legitimate user-editable content fields that may be protected
 */
export const ProtectedContentFieldSchema = z.enum([
  'title',
  'hookText',
  'primaryBody',
  'caption',
  'callToActionText',
  'keywordTrigger',
  'hashtags',
  'visualSuggestions',
]);

/**
 * Input Schema for Content Generation Engine
 */
export const ContentGenerationInputSchema = z.object({
  strategy: ContentStrategySchema,
  brandVoice: BrandVoiceConfigSchema.default({}),
  verifiedProductFacts: z.array(VerifiedProductFactSchema).optional(),
  formatConstraints: FormatConstraintConfigSchema.default({}),
  requestedVariant: z.enum(['DIRECT', 'EDUCATIONAL', 'STORYTELLING']).default('DIRECT'),
  parentContentId: z.string().optional(),
  revisionReason: z.string().optional(),
  version: z.number().int().positive().default(1),
  generatedAt: z.string().optional(),
  protectedFields: z.array(ProtectedContentFieldSchema).default([]),
  existingDraftContent: z.record(z.unknown()).optional(),
});

/**
 * Multi-Format Campaign Brief Generation Schemas (P2)
 */
export const MultiFormatDraftItemSchema = z.object({
  platform: DraftPlatformSchema,
  format: DraftFormatSchema,
  content: GeneratedContentSchema,
});

export const SkippedCombinationSchema = z.object({
  platform: DraftPlatformSchema,
  format: DraftFormatSchema,
  reason: z.string().min(1),
});

export const MultiFormatGenerationInputSchema = z.object({
  strategy: ContentStrategySchema,
  brief: CampaignBriefSchema,
  brandVoice: BrandVoiceConfigSchema.default({}),
  verifiedProductFacts: z.array(VerifiedProductFactSchema).optional(),
  formatConstraints: FormatConstraintConfigSchema.default({}),
  requestedVariant: z.enum(['DIRECT', 'EDUCATIONAL', 'STORYTELLING']).default('DIRECT'),
  strictCompatibility: z.boolean().default(false),
  generatedAt: z.string().optional(),
});

export const MultiFormatGenerationResultSchema = z.object({
  generatedAt: z.string(),
  drafts: z.array(MultiFormatDraftItemSchema),
  skippedCombinations: z.array(SkippedCombinationSchema),
  summary: z.object({
    strategyId: z.string(),
    requestedCombinationsCount: z.number().int().nonnegative(),
    generatedDraftsCount: z.number().int().nonnegative(),
    skippedCombinationsCount: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  }),
  warnings: z.array(z.string()),
});

/**
 * Result Schema for Content Generation Engine
 */
export const ContentGenerationResultSchema = z.object({
  generatedAt: z.string(),
  content: GeneratedContentSchema,
  executionVariants: z.array(GeneratedContentSchema).default([]),
  summary: z.object({
    strategyId: z.string(),
    contentType: ContentTypeSchema,
    version: z.number().int().positive(),
    status: ContentStatusSchema,
    overallQualityScore: z.number().min(0).max(100),
    claimSafetyPassed: z.boolean(),
    productFactsVerified: z.boolean(),
    durationMs: z.number().nonnegative(),
  }),
  warnings: z.array(z.string()),
});
