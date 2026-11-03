import type { z } from 'zod';
import type {
  TrendCategorySchema,
  TrendLifecycleSchema,
  TrendScoreBreakdownSchema,
  TrendEvidenceReferenceSchema,
  TrendSignalSchema,
  TrendIntelligenceInputSchema,
  TrendIntelligenceResultSchema,
} from './schemas.js';

export type TrendCategory = z.infer<typeof TrendCategorySchema>;
export type TrendLifecycle = z.infer<typeof TrendLifecycleSchema>;
export type TrendScoreBreakdown = z.infer<typeof TrendScoreBreakdownSchema>;
export type TrendEvidenceReference = z.infer<typeof TrendEvidenceReferenceSchema>;
export type TrendSignal = z.infer<typeof TrendSignalSchema>;
export type TrendIntelligenceInput = z.input<typeof TrendIntelligenceInputSchema>;
export type TrendIntelligenceResult = z.infer<typeof TrendIntelligenceResultSchema>;

/**
 * Internal raw signal item extracted from research results before clustering
 */
export interface ExtractedResearchSignal {
  sourceUrl: string;
  domain: string;
  title: string;
  snippet: string;
  publishedAt?: string | null | undefined;
  retrievedAt: string;
  intent: string;
  relevanceScore?: number | undefined;
}

/**
 * Intermediate candidate trend cluster before scoring
 */
export interface CandidateTrendCluster {
  topicKey: string;
  title: string;
  category: TrendCategory;
  keywords: string[];
  signals: ExtractedResearchSignal[];
}
