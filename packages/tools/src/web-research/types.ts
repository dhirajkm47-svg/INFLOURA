import type { z } from 'zod';
import type {
  ResearchIntentSchema,
  FreshnessFilterSchema,
  WebResearchInputSchema,
  WebSearchResultItemSchema,
  WebResearchEvidenceItemSchema,
  WebResearchResultSchema,
} from './schemas.js';

export type ResearchIntent = z.infer<typeof ResearchIntentSchema>;
export type FreshnessFilter = z.infer<typeof FreshnessFilterSchema>;
export type WebResearchInput = z.infer<typeof WebResearchInputSchema>;
export type WebSearchResultItem = z.infer<typeof WebSearchResultItemSchema>;
export type WebResearchEvidenceItem = z.infer<typeof WebResearchEvidenceItemSchema>;
export type WebResearchResult = z.infer<typeof WebResearchResultSchema>;

/**
 * Raw search result item returned from low-level research provider
 */
export interface RawSearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string | undefined;
  score?: number | undefined;
  author?: string | undefined;
}

/**
 * Raw search response payload from research provider
 */
export interface RawSearchResponse {
  results: RawSearchResult[];
  totalResults?: number | undefined;
  warnings?: string[] | undefined;
}

/**
 * Options passed to the underlying research provider
 */
export interface ProviderSearchOptions {
  maxResults: number;
  freshness: FreshnessFilter;
  locale: string;
  abortSignal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}
