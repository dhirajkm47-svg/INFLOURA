/**
 * INFLOURA — Deep Research Domain Schemas (Step 71)
 *
 * Defines Zod validation schemas and TypeScript types for iterative deep web research,
 * extracted article content, evidence provenance, and structured LLM synthesis.
 */

import { z } from 'zod';
import { ResearchIntentSchema, FreshnessFilterSchema } from '../schemas.js';
import {
  DEFAULT_RESEARCH_DEADLINE_MS,
  MAX_RESEARCH_DEADLINE_MS,
} from './config.js';

/**
 * Publisher independence classification according to ADR-008 provenance model.
 * Defaults conservatively to UNKNOWN unless independent corporate and editorial
 * ownership is independently corroborated.
 */
export const PublisherIndependenceSchema = z.enum([
  'INDEPENDENT',
  'COMMONLY_OWNED',
  'AFFILIATED',
  'UNKNOWN',
]);
export type PublisherIndependence = z.infer<typeof PublisherIndependenceSchema>;

/**
 * Syndication status according to ADR-008 provenance model.
 * Defaults to UNKNOWN. NON_SYNDICATED requires primary publication corroboration.
 */
export const SyndicationStatusSchema = z.enum([
  'SYNDICATED',
  'NON_SYNDICATED',
  'UNKNOWN',
]);
export type SyndicationStatus = z.infer<typeof SyndicationStatusSchema>;

/**
 * Semantic claim support relationship.
 * Establishes whether an extracted snippet logically supports or contradicts a claim.
 */
export const SemanticSupportStatusSchema = z.enum([
  'SUPPORTS',
  'CONTRADICTS',
  'NEUTRAL',
  'UNVERIFIED',
]);
export type SemanticSupportStatus = z.infer<typeof SemanticSupportStatusSchema>;

/**
 * Schema for timeoutMs normalizing null and undefined to DEFAULT_RESEARCH_DEADLINE_MS,
 * validating positive integers, and clamping values above MAX_RESEARCH_DEADLINE_MS.
 */
export const DeepResearchTimeoutSchema = z
  .number()
  .int('timeoutMs must be an integer')
  .positive('timeoutMs must be greater than 0')
  .transform((val) => Math.min(val, MAX_RESEARCH_DEADLINE_MS))
  .nullish()
  .transform((val) => val ?? DEFAULT_RESEARCH_DEADLINE_MS);

/**
 * Input parameters for Deep Research execution.
 */
export const DeepResearchInputSchema = z.object({
  query: z
    .string()
    .min(2, 'Query must contain at least 2 characters')
    .max(300, 'Query cannot exceed 300 characters')
    .trim(),
  intent: ResearchIntentSchema.default('GENERAL'),
  maxDepth: z.number().int().min(1).max(2).default(2),
  maxBreadth: z.number().int().min(1).max(3).default(3),
  timeoutMs: DeepResearchTimeoutSchema,
  maxResults: z.number().int().min(1).max(20).default(5),
  allowedDomains: z.array(z.string().min(1)).max(10).optional(),
  excludedDomains: z.array(z.string().min(1)).max(20).optional(),
  freshness: FreshnessFilterSchema.default('ALL'),
  locale: z
    .string()
    .regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Invalid locale format (e.g. en or en-US)')
    .default('en-US'),
  mode: z.literal('DEEP').default('DEEP'),
});
export type DeepResearchInput = z.infer<typeof DeepResearchInputSchema>;

/**
 * Extracted and normalized article data retrieved from a single web destination.
 */
export const ExtractedArticleSchema = z.object({
  url: z.string().url('Source URL must be a valid URL'),
  canonicalUrl: z.string().url('Canonical URL must be a valid URL'),
  title: z.string().min(1, 'Article title must be non-empty'),
  author: z.string().nullable().optional(),
  publishedDate: z.string().nullable().optional(),
  normalizedFullText: z
    .string()
    .max(50_000, 'Normalized full text cannot exceed 50,000 characters'),
  fullContentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/, 'fullContentHash must be a 64-character SHA-256 hex string'),
  retrievalTimestamp: z.string().min(1, 'Retrieval timestamp must be non-empty'),
  httpStatus: z.number().int().min(100).max(599).default(200),
  domain: z.string().min(1, 'Domain must be non-empty'),
  normalizedDomain: z.string().min(1, 'Normalized domain must be non-empty'),
  duplicateContentScore: z.number().min(0).max(1).optional(),
  publisherIndependence: PublisherIndependenceSchema.default('UNKNOWN'),
  syndicationStatus: SyndicationStatusSchema.default('UNKNOWN'),
});
export type ExtractedArticle = z.infer<typeof ExtractedArticleSchema>;

/**
 * Individual factual claim citation and evidence item in deep research synthesis.
 */
export const SynthesisClaimItemSchema = z.object({
  claim: z.string().min(1, 'Claim must be non-empty'),
  evidenceSnippet: z.string().min(1, 'Evidence snippet must be non-empty'),
  sourceUrl: z.string().url('Source URL must be a valid URL'),
  excerptHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/, 'excerptHash must be a 64-character SHA-256 hex string'),
  charOffsetStart: z.number().int().nonnegative().optional(),
  charOffsetEnd: z.number().int().nonnegative().optional(),
  semanticSupportStatus: SemanticSupportStatusSchema.default('UNVERIFIED'),
  confidence: z.number().min(0).max(1).optional(),
});
export type SynthesisClaimItem = z.infer<typeof SynthesisClaimItemSchema>;

/**
 * Structured research synthesis brief produced by isolated LLM inference.
 */
export const DeepResearchSynthesisSchema = z.object({
  topic: z.string().min(1, 'Synthesis topic must be non-empty'),
  executiveSummary: z.string().min(1, 'Executive summary must be non-empty'),
  keyFindings: z.array(SynthesisClaimItemSchema),
  identifiedGaps: z.array(z.string()).default([]),
  followUpQueries: z.array(z.string()).default([]),
  sourcesCount: z.number().int().nonnegative(),
  synthesizedAt: z.string().min(1, 'Synthesized timestamp must be non-empty'),
});
export type DeepResearchSynthesis = z.infer<typeof DeepResearchSynthesisSchema>;

/**
 * Optional provenance extension fields compatible with WebResearchEvidenceItem.
 */
export const EvidenceProvenanceExtensionSchema = z.object({
  excerptHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/, 'excerptHash must be a 64-character SHA-256 hex string')
    .optional(),
  canonicalUrl: z.string().url().optional(),
  charOffsetStart: z.number().int().nonnegative().optional(),
  charOffsetEnd: z.number().int().nonnegative().optional(),
  publisherIndependence: PublisherIndependenceSchema.default('UNKNOWN').optional(),
  syndicationStatus: SyndicationStatusSchema.default('UNKNOWN').optional(),
  semanticSupportStatus: SemanticSupportStatusSchema.default('UNVERIFIED').optional(),
  duplicateContentScore: z.number().min(0).max(1).optional(),
});
export type EvidenceProvenanceExtension = z.infer<typeof EvidenceProvenanceExtensionSchema>;
