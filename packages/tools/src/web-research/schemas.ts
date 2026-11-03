import { z } from 'zod';

export const ResearchIntentSchema = z.enum([
  'MARKETING_TREND',
  'COMPETITOR_ANALYSIS',
  'AUDIENCE_INSIGHT',
  'FACT_CHECK',
  'GENERAL',
]);

export const FreshnessFilterSchema = z.enum([
  'DAY',
  'WEEK',
  'MONTH',
  'YEAR',
  'ALL',
]);

/**
 * Zod Schema for WebResearchTool Input
 */
export const WebResearchInputSchema = z.object({
  query: z
    .string()
    .min(2, 'Query must contain at least 2 characters')
    .max(300, 'Query cannot exceed 300 characters')
    .trim(),
  intent: ResearchIntentSchema.default('GENERAL'),
  maxResults: z.coerce.number().int().min(1).max(20).default(5),
  allowedDomains: z.array(z.string().min(1)).max(10).optional(),
  excludedDomains: z.array(z.string().min(1)).max(20).optional(),
  freshness: FreshnessFilterSchema.default('ALL'),
  locale: z
    .string()
    .regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Invalid locale format (e.g. en or en-US)')
    .default('en-US'),
});

/**
 * Zod Schema for an individual search result item
 */
export const WebSearchResultItemSchema = z.object({
  title: z.string(),
  url: z.string().url(),
  snippet: z.string(),
  domain: z.string(),
  publishedAt: z.string().nullable().optional(),
  relevanceScore: z.number().min(0).max(1).optional(),
});

/**
 * Zod Schema for structured research evidence citation
 */
export const WebResearchEvidenceItemSchema = z.object({
  sourceUrl: z.string().url(),
  domain: z.string(),
  title: z.string(),
  evidenceSnippet: z.string(),
  retrievedAt: z.string(),
  publishedAt: z.string().nullable().optional(),
});

/**
 * Zod Schema for the final structured WebResearchResult
 */
export const WebResearchResultSchema = z.object({
  query: z.string(),
  intent: ResearchIntentSchema,
  executedAt: z.string(),
  provider: z.object({
    name: z.string(),
    version: z.string(),
  }),
  results: z.array(WebSearchResultItemSchema),
  evidence: z.array(WebResearchEvidenceItemSchema),
  warnings: z.array(z.string()),
  metadata: z.object({
    totalResultsFound: z.number().int().nonnegative(),
    resultsReturned: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
    appliedFilters: z.object({
      freshness: FreshnessFilterSchema,
      allowedDomainsCount: z.number().int().nonnegative(),
      excludedDomainsCount: z.number().int().nonnegative(),
      locale: z.string(),
    }),
  }),
});
