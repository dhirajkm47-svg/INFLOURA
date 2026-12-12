import crypto from 'node:crypto';
import { z } from 'zod';
import type { ContentFormat as DraftFormat, ContentPlatform as DraftPlatform } from '@infloura/schemas';
import {
  ContentGenerationInputSchema,
  ContentGenerationResultSchema,
  MultiFormatGenerationInputSchema,
  MultiFormatGenerationResultSchema,
} from './schemas.js';
import type {
  ContentGenerationInput,
  ContentGenerationResult,
  ContentType,
  GeneratedContent,
  IContentGenerationEngine,
  MultiFormatDraftItem,
  MultiFormatGenerationInput,
  MultiFormatGenerationResult,
  ProtectedContentField,
  SkippedCombination,
  VerifiedProductFact,
} from './types.js';
import type { ContentFormat as StrategyFormat, DistributionChannel as StrategyChannel } from '../content-strategy/types.js';
import {
  IContentGenerationProvider,
} from './provider.interface.js';
import { MockContentGenerationProvider } from './mock-provider.js';
import { INSTAFLOW_VERIFIED_PRODUCT_FACTS } from './product-facts.js';
import { evaluateContentQuality } from './quality-scorer.js';
import { generateContentPayloadHash } from './deduplication.js';

/**
 * Error thrown when requested platform/format combinations are invalid or incompatible.
 */
export class UnsupportedPlatformFormatError extends Error {
  constructor(
    message: string,
    public readonly skippedCombinations: SkippedCombination[] = []
  ) {
    super(message);
    this.name = 'UnsupportedPlatformFormatError';
  }
}

export type PlatformFormatMappingResult =
  | {
      supported: true;
      platform: DraftPlatform;
      format: DraftFormat;
      contentType: ContentType;
      strategyChannel: StrategyChannel;
      strategyFormat: StrategyFormat;
    }
  | {
      supported: false;
      platform: DraftPlatform;
      format: DraftFormat;
      reason: string;
    };

/**
 * Strict compatibility matrix between CampaignBrief ContentPlatform x ContentFormat
 * and structured ContentType schemas. Never silently substitutes an incompatible format.
 */
export function resolveCampaignPlatformFormat(
  platform: DraftPlatform,
  format: DraftFormat
): PlatformFormatMappingResult {
  if (platform === 'INSTAGRAM' && format === 'SHORT_VIDEO_SCRIPT') {
    return {
      supported: true,
      platform,
      format,
      contentType: 'INSTAGRAM_REEL',
      strategyChannel: 'INSTAGRAM',
      strategyFormat: 'SHORT_FORM_VIDEO',
    };
  }
  if (platform === 'INSTAGRAM' && format === 'CAROUSEL_OUTLINE') {
    return {
      supported: true,
      platform,
      format,
      contentType: 'INSTAGRAM_CAROUSEL',
      strategyChannel: 'INSTAGRAM',
      strategyFormat: 'CAROUSEL',
    };
  }
  if (platform === 'LINKEDIN' && format === 'POST') {
    return {
      supported: true,
      platform,
      format,
      contentType: 'LINKEDIN_POST',
      strategyChannel: 'LINKEDIN',
      strategyFormat: 'STATIC_POST',
    };
  }
  if (platform === 'LINKEDIN' && format === 'CAROUSEL_OUTLINE') {
    return {
      supported: true,
      platform,
      format,
      contentType: 'LINKEDIN_CAROUSEL',
      strategyChannel: 'LINKEDIN',
      strategyFormat: 'CAROUSEL',
    };
  }
  if (platform === 'YOUTUBE_SHORTS' && format === 'SHORT_VIDEO_SCRIPT') {
    return {
      supported: true,
      platform,
      format,
      contentType: 'YOUTUBE_SHORT',
      strategyChannel: 'YOUTUBE',
      strategyFormat: 'SHORT_FORM_VIDEO',
    };
  }
  if ((platform === 'BLOG' || platform === 'NEWSLETTER') && format === 'ARTICLE') {
    return {
      supported: true,
      platform,
      format,
      contentType: 'BLOG_POST',
      strategyChannel: 'WEBSITE',
      strategyFormat: 'BLOG',
    };
  }

  return {
    supported: false,
    platform,
    format,
    reason: `Combination "${platform}" + "${format}" is unsupported by existing structured content schemas and will not be silently substituted.`,
  };
}

/**
 * Evaluates all requested platform x format pairs, returning supported mappings and documented skips.
 * Fails closed with UnsupportedPlatformFormatError when zero combinations are supported or when
 * strictCompatibility is enabled and any unsupported combination is requested.
 */
export function validateCampaignPlatformFormats(
  platforms: DraftPlatform[],
  desiredFormats: DraftFormat[],
  options?: { strictCompatibility?: boolean | undefined }
): {
  supported: Array<Extract<PlatformFormatMappingResult, { supported: true }>>;
  skipped: SkippedCombination[];
} {
  const supported: Array<Extract<PlatformFormatMappingResult, { supported: true }>> = [];
  const skipped: SkippedCombination[] = [];
  const seen = new Set<string>();

  for (const platform of platforms) {
    for (const format of desiredFormats) {
      const key = `${platform}::${format}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const resolution = resolveCampaignPlatformFormat(platform, format);
      if (resolution.supported) {
        supported.push(resolution);
      } else {
        skipped.push({
          platform: resolution.platform,
          format: resolution.format,
          reason: resolution.reason,
        });
      }
    }
  }

  if (supported.length === 0) {
    throw new UnsupportedPlatformFormatError(
      `No supported platform/format combinations found for platforms=[${platforms.join(', ')}] and desiredFormats=[${desiredFormats.join(', ')}].`,
      skipped
    );
  }

  if (options?.strictCompatibility && skipped.length > 0) {
    throw new UnsupportedPlatformFormatError(
      `Strict platform/format validation rejected unsupported combinations: ${skipped.map((s) => `${s.platform}+${s.format}`).join(', ')}.`,
      skipped
    );
  }

  return { supported, skipped };
}

/**
 * Maps ContentStrategy channel and format into a concrete ContentType
 */
export function resolveContentType(
  channel: string,
  format: string
): ContentType {
  if (channel === 'INSTAGRAM') {
    if (format === 'SHORT_FORM_VIDEO') return 'INSTAGRAM_REEL';
    if (format === 'CAROUSEL') return 'INSTAGRAM_CAROUSEL';
    if (format === 'STORY') return 'INSTAGRAM_STORY';
  }
  if (channel === 'LINKEDIN') {
    if (format === 'CAROUSEL') return 'LINKEDIN_CAROUSEL';
    return 'LINKEDIN_POST';
  }

  if (channel === 'YOUTUBE') return 'YOUTUBE_SHORT';
  if (format === 'CASE_STUDY') return 'CASE_STUDY';
  return 'BLOG_POST';
}

const ALLOWED_PROTECTED_FIELDS = new Set<string>([
  'title',
  'hookText',
  'primaryBody',
  'caption',
  'callToActionText',
  'keywordTrigger',
  'hashtags',
  'visualSuggestions',
]);

const PROTECTED_FIELD_VALIDATORS: Record<ProtectedContentField, z.ZodTypeAny> = {
  title: z.string().min(1),
  hookText: z.string().min(1),
  primaryBody: z.string().min(1),
  caption: z.string(),
  callToActionText: z.string().min(1),
  keywordTrigger: z.string().optional(),
  hashtags: z.array(z.string()),
  visualSuggestions: z.array(z.string()),
};

/**
 * Content Generation / Copywriting Engine (Step 13)
 *
 * Transforms approved ContentStrategy records into structured,
 * verified GeneratedContent draft assets.
 */
export class ContentGenerationEngine implements IContentGenerationEngine {
  private provider: IContentGenerationProvider;

  constructor(provider?: IContentGenerationProvider) {
    this.provider = provider || new MockContentGenerationProvider();
  }

  public async generate(rawInput: ContentGenerationInput): Promise<ContentGenerationResult> {
    const startTime = Date.now();
    const input = ContentGenerationInputSchema.parse(rawInput);
    const generatedAt = input.generatedAt || new Date().toISOString();
    const strategy = input.strategy;

    // 1. Check Strategy Status
    if (strategy.status !== 'APPROVED_FOR_DRAFTING') {
      throw new Error(
        `Cannot generate content for strategy "${strategy.id}" with status "${strategy.status}". Only APPROVED_FOR_DRAFTING strategies may be drafted.`
      );
    }

    const warnings: string[] = [...strategy.warnings];
    const contentType = resolveContentType(strategy.primaryChannel, strategy.primaryFormat);
    const verifiedFacts: VerifiedProductFact[] =
      input.verifiedProductFacts ||
      (strategy.campaignBriefContext
        ? [
            {
              factId: 'brief_supplied_context',
              featureName: strategy.campaignBriefContext.businessName,
              verifiedCapability: strategy.campaignBriefContext.productSummary,
              complianceRule:
                strategy.campaignBriefContext.keyConstraints.join(' | ') ||
                'Restrict product statements strictly to brief-supplied facts.',
            },
          ]
        : INSTAFLOW_VERIFIED_PRODUCT_FACTS);

    // 2. Primary Generation via Provider
    const draftOutput = await this.provider.generateDraft({
      strategy,
      contentType,
      variant: input.requestedVariant,
      brandVoice: input.brandVoice,
      audiencePersona: input.audiencePersona,
      verifiedProductFacts: verifiedFacts,
      formatConstraints: input.formatConstraints,
      revisionReason: input.revisionReason,
      protectedFields: input.protectedFields,
      existingDraftContent: input.existingDraftContent,
    });

    const fullCopyText = `${draftOutput.title}\n${draftOutput.hookText}\n${draftOutput.primaryBody}\n${draftOutput.caption}\n${draftOutput.callToActionText}`;

    // 3. Post-Generation Quality & Claim Validation
    const qualityReport = evaluateContentQuality(
      fullCopyText,
      strategy,
      contentType,
      input.brandVoice,
      verifiedFacts,
      input.formatConstraints,
      input.audiencePersona
    );

    const payloadHash = generateContentPayloadHash(
      strategy.id,
      draftOutput.hookText,
      draftOutput.primaryBody,
      draftOutput.callToActionText
    );

    const primaryDraft: GeneratedContent = {
      id: `draft_${crypto.randomUUID()}`,
      strategyId: strategy.id,
      opportunityId: strategy.opportunityId,
      trendId: strategy.trendId,
      contentType,
      channel: strategy.primaryChannel,
      format: strategy.primaryFormat,
      variantName: input.requestedVariant,
      version: input.version || 1,
      parentContentId: input.parentContentId,
      revisionReason: input.revisionReason,
      title: draftOutput.title,
      hookText: draftOutput.hookText,
      primaryBody: draftOutput.primaryBody,
      caption: draftOutput.caption,
      callToActionText: draftOutput.callToActionText,
      keywordTrigger: draftOutput.keywordTrigger,
      hashtags: draftOutput.hashtags,
      visualSuggestions: draftOutput.visualSuggestions,
      structuredContent: draftOutput.structuredContent,
      qualityReport,
      status: 'NEEDS_REVIEW',
      supportingEvidence: strategy.supportingEvidence,
      supportingEvidenceUrls: strategy.supportingEvidenceUrls,
      generationMetadata: {
        providerName: draftOutput.generationMetadata.providerName,
        modelName: draftOutput.generationMetadata.modelName,
        durationMs: draftOutput.generationMetadata.durationMs,
        payloadHash,
      },
      createdAt: generatedAt,
      updatedAt: generatedAt,
      warnings,
    };

    // Enforce server-side bitwise preservation of user-protected fields
    if (input.protectedFields && input.protectedFields.length > 0 && rawInput.existingDraftContent) {
      const callerInput = rawInput.existingDraftContent;
      for (const field of input.protectedFields) {
        // Enforce allowlist check (rejects internal metadata or prototype properties)
        if (!ALLOWED_PROTECTED_FIELDS.has(field)) {
          throw new Error(
            `Invalid protected field requested: "${field}". Protected fields must be legitimate user-editable content properties.`
          );
        }

        // Strictly verify own-property existence on caller's input (rejects prototype inheritance like constructor, __proto__)
        if (Object.prototype.hasOwnProperty.call(callerInput, field)) {
          const val = callerInput[field];
          if (val === undefined) {
            continue;
          }

          // Validate protected value against its corresponding schema
          const validator = PROTECTED_FIELD_VALIDATORS[field];
          if (validator) {
            const parsed = validator.safeParse(val);
            if (!parsed.success) {
              throw new Error(
                `Protected field "${field}" contains invalid or malformed content: ${parsed.error.message}`
              );
            }
            (primaryDraft as any)[field] = parsed.data;
          } else {
            (primaryDraft as any)[field] = val;
          }
        }
      }

      // Recompute payload hash and quality report with preserved protected fields
      const preservedFullCopy = `${primaryDraft.title}\n${primaryDraft.hookText}\n${primaryDraft.primaryBody}\n${primaryDraft.caption}\n${primaryDraft.callToActionText}`;
      primaryDraft.qualityReport = evaluateContentQuality(
        preservedFullCopy,
        strategy,
        contentType,
        input.brandVoice,
        verifiedFacts,
        input.formatConstraints
      );
      primaryDraft.generationMetadata.payloadHash = generateContentPayloadHash(
        strategy.id,
        primaryDraft.hookText,
        primaryDraft.primaryBody,
        primaryDraft.callToActionText
      );
    }

    // 4. Generate Alternative Execution Variants (e.g. Storytelling)
    const executionVariants: GeneratedContent[] = [];
    const altVariantType = input.requestedVariant === 'DIRECT' ? 'STORYTELLING' : 'DIRECT';

    try {
      const altOutput = await this.provider.generateDraft({
        strategy,
        contentType,
        variant: altVariantType,
        brandVoice: input.brandVoice,
        audiencePersona: input.audiencePersona,
        verifiedProductFacts: verifiedFacts,
        formatConstraints: input.formatConstraints,
      });

      const altCopyText = `${altOutput.title}\n${altOutput.hookText}\n${altOutput.primaryBody}\n${altOutput.caption}\n${altOutput.callToActionText}`;
      const altQuality = evaluateContentQuality(
        altCopyText,
        strategy,
        contentType,
        input.brandVoice,
        verifiedFacts,
        input.formatConstraints,
        input.audiencePersona
      );

      const altHash = generateContentPayloadHash(
        strategy.id,
        altOutput.hookText,
        altOutput.primaryBody,
        altOutput.callToActionText
      );

      executionVariants.push({
        id: `draft_${crypto.randomUUID()}`,
        strategyId: strategy.id,
        opportunityId: strategy.opportunityId,
        trendId: strategy.trendId,
        contentType,
        channel: strategy.primaryChannel,
        format: strategy.primaryFormat,
        variantName: altVariantType,
        version: 1,
        title: altOutput.title,
        hookText: altOutput.hookText,
        primaryBody: altOutput.primaryBody,
        caption: altOutput.caption,
        callToActionText: altOutput.callToActionText,
        keywordTrigger: altOutput.keywordTrigger,
        hashtags: altOutput.hashtags,
        visualSuggestions: altOutput.visualSuggestions,
        structuredContent: altOutput.structuredContent,
        qualityReport: altQuality,
        status: 'NEEDS_REVIEW',
        supportingEvidence: strategy.supportingEvidence,
        supportingEvidenceUrls: strategy.supportingEvidenceUrls,
        generationMetadata: {
          providerName: altOutput.generationMetadata.providerName,
          modelName: altOutput.generationMetadata.modelName,
          durationMs: altOutput.generationMetadata.durationMs,
          payloadHash: altHash,
        },
        createdAt: generatedAt,
        updatedAt: generatedAt,
        warnings,
      });
    } catch (err: unknown) {
      if (err instanceof Error) {
        if (
          err.name === 'AbortError' ||
          err.message.toLowerCase().includes('aborted') ||
          err.message.toLowerCase().includes('cancelled')
        ) {
          throw err;
        }
      }

      const errorMessage = err instanceof Error ? err.message : String(err);
      const sanitizedReason = errorMessage.substring(0, 150);
      const variantWarning = `Optional alternative variant (${altVariantType}) generation failed: ${sanitizedReason}`;
      warnings.push(variantWarning);
      primaryDraft.warnings = [...warnings];
    }

    const durationMs = Date.now() - startTime;

    const result: ContentGenerationResult = {
      generatedAt,
      content: primaryDraft,
      executionVariants,
      summary: {
        strategyId: strategy.id,
        contentType,
        version: primaryDraft.version,
        status: primaryDraft.status,
        overallQualityScore: primaryDraft.qualityReport.overallScore,
        claimSafetyPassed: primaryDraft.qualityReport.claimSafetyPassed,
        productFactsVerified: primaryDraft.qualityReport.productFactsVerified,
        durationMs,
      },
      warnings,
    };

    return ContentGenerationResultSchema.parse(result);
  }

  /**
   * Generates one structured draft for every supported platform x format combination
   * requested by a CampaignBrief, preserving accurate platform/format metadata and
   * documenting any incompatible combinations without silent substitution.
   */
  public async generateMultiFormatForBrief(
    rawInput: MultiFormatGenerationInput
  ): Promise<MultiFormatGenerationResult> {
    const startTime = Date.now();
    const input = MultiFormatGenerationInputSchema.parse(rawInput);
    const generatedAt = input.generatedAt || new Date().toISOString();
    const { strategy, brief } = input;

    if (strategy.status !== 'APPROVED_FOR_DRAFTING') {
      throw new Error(
        `Cannot generate content for strategy "${strategy.id}" with status "${strategy.status}". Only APPROVED_FOR_DRAFTING strategies may be drafted.`
      );
    }

    const { supported, skipped } = validateCampaignPlatformFormats(
      brief.platforms,
      brief.desiredFormats,
      { strictCompatibility: input.strictCompatibility }
    );

    const verifiedFacts: VerifiedProductFact[] = input.verifiedProductFacts || [
      {
        factId: 'brief_supplied_context',
        featureName: brief.businessName,
        verifiedCapability: brief.productSummary,
        complianceRule:
          brief.keyConstraints.join(' | ') ||
          'Restrict product claims strictly to supplied brief productSummary.',
      },
    ];

    const strategyWithBrief = strategy.campaignBriefContext
      ? strategy
      : { ...strategy, campaignBriefContext: brief };

    const drafts: MultiFormatDraftItem[] = [];
    const warnings: string[] = [...strategy.warnings];
    for (const s of skipped) {
      warnings.push(s.reason);
    }

    for (const mapping of supported) {
      const scopedStrategy = {
        ...strategyWithBrief,
        primaryChannel: mapping.strategyChannel,
        primaryFormat: mapping.strategyFormat,
      };

      const draftOutput = await this.provider.generateDraft({
        strategy: scopedStrategy,
        contentType: mapping.contentType,
        variant: input.requestedVariant,
        brandVoice: input.brandVoice,
        verifiedProductFacts: verifiedFacts,
        formatConstraints: input.formatConstraints,
      });

      const fullCopyText = `${draftOutput.title}\n${draftOutput.hookText}\n${draftOutput.primaryBody}\n${draftOutput.caption}\n${draftOutput.callToActionText}`;
      const qualityReport = evaluateContentQuality(
        fullCopyText,
        scopedStrategy,
        mapping.contentType,
        input.brandVoice,
        verifiedFacts,
        input.formatConstraints
      );

      const payloadHash = generateContentPayloadHash(
        scopedStrategy.id,
        `${mapping.platform}:${mapping.format}:${draftOutput.hookText}`,
        draftOutput.primaryBody,
        draftOutput.callToActionText
      );

      const generatedContent: GeneratedContent = {
        id: `draft_${crypto.randomUUID()}`,
        strategyId: strategy.id,
        opportunityId: strategy.opportunityId,
        trendId: strategy.trendId,
        contentType: mapping.contentType,
        channel: mapping.strategyChannel,
        format: mapping.strategyFormat,
        variantName: input.requestedVariant,
        version: 1,
        title: draftOutput.title,
        hookText: draftOutput.hookText,
        primaryBody: draftOutput.primaryBody,
        caption: draftOutput.caption,
        callToActionText: draftOutput.callToActionText,
        keywordTrigger: draftOutput.keywordTrigger,
        hashtags: draftOutput.hashtags,
        visualSuggestions: draftOutput.visualSuggestions,
        structuredContent: draftOutput.structuredContent,
        qualityReport,
        status: 'NEEDS_REVIEW',
        supportingEvidence: strategy.supportingEvidence,
        supportingEvidenceUrls: strategy.supportingEvidenceUrls,
        generationMetadata: {
          providerName: draftOutput.generationMetadata.providerName,
          modelName: draftOutput.generationMetadata.modelName,
          durationMs: draftOutput.generationMetadata.durationMs,
          payloadHash,
        },
        createdAt: generatedAt,
        updatedAt: generatedAt,
        warnings: [...strategy.warnings],
      };

      drafts.push({
        platform: mapping.platform,
        format: mapping.format,
        content: generatedContent,
      });
    }

    const durationMs = Date.now() - startTime;

    return MultiFormatGenerationResultSchema.parse({
      generatedAt,
      drafts,
      skippedCombinations: skipped,
      summary: {
        strategyId: strategy.id,
        requestedCombinationsCount: supported.length + skipped.length,
        generatedDraftsCount: drafts.length,
        skippedCombinationsCount: skipped.length,
        durationMs,
      },
      warnings,
    });
  }
}
