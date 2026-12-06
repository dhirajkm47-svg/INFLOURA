import { z } from 'zod';
import {
  ContentTypeSchema,
  ContentStatusSchema,
  VideoBeatSchema,
  InstagramReelStructureSchema,
  CarouselSlideSchema,
  CarouselStructureSchema,
  LinkedInPostStructureSchema,
  BlogPostStructureSchema,
  ContentQualityReportSchema,
  VerifiedProductFactSchema,
  BrandVoiceConfigSchema,
  FormatConstraintConfigSchema,
  StructuredContentSchema,
  GeneratedContentSchema,
  ContentGenerationInputSchema,
  ContentGenerationResultSchema,
} from './schemas.js';

export type ContentType = z.infer<typeof ContentTypeSchema>;
export type ContentStatus = z.infer<typeof ContentStatusSchema>;
export type VideoBeat = z.infer<typeof VideoBeatSchema>;
export type InstagramReelStructure = z.infer<typeof InstagramReelStructureSchema>;
export type CarouselSlide = z.infer<typeof CarouselSlideSchema>;
export type CarouselStructure = z.infer<typeof CarouselStructureSchema>;
export type LinkedInPostStructure = z.infer<typeof LinkedInPostStructureSchema>;
export type BlogPostStructure = z.infer<typeof BlogPostStructureSchema>;
export type StructuredContent = z.infer<typeof StructuredContentSchema>;
export type ContentQualityReport = z.infer<typeof ContentQualityReportSchema>;
export type VerifiedProductFact = z.infer<typeof VerifiedProductFactSchema>;
export type BrandVoiceConfig = z.infer<typeof BrandVoiceConfigSchema>;
export type FormatConstraintConfig = z.infer<typeof FormatConstraintConfigSchema>;
export type GeneratedContent = z.infer<typeof GeneratedContentSchema>;
export type ContentGenerationInput = z.input<typeof ContentGenerationInputSchema>;
export type ContentGenerationResult = z.infer<typeof ContentGenerationResultSchema>;
export type { AudiencePersona, BrandProfile, BrandVoiceTone } from '@infloura/schemas';

export interface IContentGenerationEngine {
  generate(input: ContentGenerationInput): Promise<ContentGenerationResult>;
}
