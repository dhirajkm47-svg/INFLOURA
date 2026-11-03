import { z } from 'zod';

/**
 * Health Response Validation Schema
 */
export const InstaFlowHealthResponseSchema = z.object({
  status: z.enum(['HEALTHY', 'DEGRADED', 'MAINTENANCE']),
  apiVersion: z.string().min(1),
  timestamp: z.string().datetime(),
});

/**
 * Product Capability Schema
 */
export const InstaFlowProductCapabilitySchema = z.object({
  featureId: z.string().min(1),
  featureName: z.string().min(1),
  status: z.enum(['ACTIVE', 'BETA', 'DEPRECATED']),
  verifiedDescription: z.string().min(1),
  limitations: z.array(z.string()).optional(),
});

/**
 * Product Info Response Schema
 */
export const InstaFlowProductInfoSchema = z.object({
  productName: z.string().min(1),
  version: z.string().min(1),
  supportedChannels: z.array(z.string().min(1)).min(1),
  supportedAutomationTypes: z.array(z.string().min(1)).min(1),
  capabilities: z.array(InstaFlowProductCapabilitySchema),
  retrievedAt: z.string().datetime(),
});

/**
 * Single Metric Data Point Schema
 */
export const InstaFlowMetricDataPointSchema = z.object({
  metricName: z.enum(['signups', 'active_connections', 'activated_users', 'paid_conversions', 'mrr_inr']),
  value: z.number().nonnegative(),
  unit: z.enum(['COUNT', 'CURRENCY_INR']),
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
  channel: z.string().optional(),
  campaignId: z.string().optional(),
});

/**
 * Growth Metrics Response Schema
 */
export const InstaFlowGrowthMetricsResponseSchema = z.object({
  metrics: z.array(InstaFlowMetricDataPointSchema),
  retrievedAt: z.string().datetime(),
  source: z.literal('INSTAFLOW_API_V1'),
});

/**
 * Single Attribution Item Schema
 */
export const InstaFlowAttributionItemSchema = z.object({
  actionId: z.string().optional(),
  campaignId: z.string().optional(),
  referralCode: z.string().optional(),
  conversionsCount: z.number().int().nonnegative(),
  attributedSignups: z.number().int().nonnegative(),
  attributedRevenueInr: z.number().nonnegative(),
  lastEventAt: z.string().datetime(),
});

/**
 * Attribution Data Response Schema
 */
export const InstaFlowAttributionResponseSchema = z.object({
  attributions: z.array(InstaFlowAttributionItemSchema),
  retrievedAt: z.string().datetime(),
  source: z.literal('INSTAFLOW_API_V1'),
});

/**
 * Single-Image Instagram Post Publish Command Schema
 */
export const PublishInstagramPostCommandSchema = z.object({
  approvalId: z.string().min(1),
  payloadHash: z.string().length(64),
  idempotencyKey: z.string().min(1),
  correlationId: z.string().min(1),
  targetAccountRef: z.string().optional(),
  content: z.object({
    title: z.string().optional(),
    caption: z.string().min(1).max(2200),
    mediaUrl: z.string().url(),
    hashtags: z.array(z.string()).optional(),
  }),
});

/**
 * Single-Image Instagram Post Publish Response Schema
 */
export const PublishInstagramPostResponseSchema = z.object({
  success: z.boolean(),
  externalMediaId: z.string().min(1),
  publishedAt: z.string(),
  channel: z.literal('INSTAGRAM'),
  safeMetadata: z.record(z.unknown()).optional(),
});
