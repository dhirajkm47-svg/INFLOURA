import crypto from 'node:crypto';
import {
  ContentGenerationInputSchema,
  ContentGenerationResultSchema,
} from './schemas.js';
import type {
  ContentGenerationInput,
  ContentGenerationResult,
  ContentType,
  GeneratedContent,
  IContentGenerationEngine,
} from './types.js';
import {
  IContentGenerationProvider,
} from './provider.interface.js';
import { MockContentGenerationProvider } from './mock-provider.js';
import { INSTAFLOW_VERIFIED_PRODUCT_FACTS } from './product-facts.js';
import { evaluateContentQuality } from './quality-scorer.js';
import { generateContentPayloadHash } from './deduplication.js';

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
    const verifiedFacts = input.verifiedProductFacts || INSTAFLOW_VERIFIED_PRODUCT_FACTS;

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
}
