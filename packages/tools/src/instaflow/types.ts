/**
 * INFLOURA — InstaFlow Integration Domain Types & Contracts (Step 21)
 */

export type InstaFlowProviderType = 'mock' | 'http';

export type InstaFlowScope =
  | 'instaflow:product:read'
  | 'instaflow:metrics:read'
  | 'instaflow:attribution:read'
  | 'instaflow:health:read';

export interface MetricsQuery {
  windowStart: string; // ISO 8601
  windowEnd: string;   // ISO 8601
  metrics?: Array<'signups' | 'active_connections' | 'activated_users' | 'paid_conversions' | 'mrr_inr'> | undefined;
  channel?: string | undefined;
  campaignId?: string | undefined;
}

export interface AttributionQuery {
  windowStart: string; // ISO 8601
  windowEnd: string;   // ISO 8601
  actionIds?: string[] | undefined;
  campaignIds?: string[] | undefined;
  referralCodes?: string[] | undefined;
}

export interface InstaFlowProductCapability {
  featureId: string;
  featureName: string;
  status: 'ACTIVE' | 'BETA' | 'DEPRECATED';
  verifiedDescription: string;
  limitations?: string[] | undefined;
}

export interface InstaFlowProductInfo {
  productName: string;
  version: string;
  supportedChannels: string[];
  supportedAutomationTypes: string[];
  capabilities: InstaFlowProductCapability[];
  retrievedAt: string;
}

export interface InstaFlowMetricDataPoint {
  metricName: 'signups' | 'active_connections' | 'activated_users' | 'paid_conversions' | 'mrr_inr';
  value: number;
  unit: 'COUNT' | 'CURRENCY_INR';
  windowStart: string;
  windowEnd: string;
  channel?: string | undefined;
  campaignId?: string | undefined;
}

export interface InstaFlowGrowthMetrics {
  metrics: InstaFlowMetricDataPoint[];
  retrievedAt: string;
  source: 'INSTAFLOW_API_V1';
}

export interface InstaFlowAttributionItem {
  actionId?: string | undefined;
  campaignId?: string | undefined;
  referralCode?: string | undefined;
  conversionsCount: number;
  attributedSignups: number;
  attributedRevenueInr: number;
  lastEventAt: string;
}

export interface InstaFlowAttributionData {
  attributions: InstaFlowAttributionItem[];
  retrievedAt: string;
  source: 'INSTAFLOW_API_V1';
}

export interface InstaFlowHealthStatus {
  status: 'HEALTHY' | 'DEGRADED' | 'MAINTENANCE';
  apiVersion: string;
  timestamp: string;
}

export interface PublishInstagramPostCommand {
  approvalId: string;
  payloadHash: string;
  idempotencyKey: string;
  correlationId: string;
  targetAccountRef?: string | undefined;
  content: {
    title?: string | undefined;
    caption: string;
    mediaUrl: string;
    hashtags?: string[] | undefined;
  };
}

export interface PublishInstagramPostResponse {
  success: boolean;
  externalMediaId: string;
  publishedAt: string;
  channel: 'INSTAGRAM';
  safeMetadata?: Record<string, unknown> | undefined;
}
