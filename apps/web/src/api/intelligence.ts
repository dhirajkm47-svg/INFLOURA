import { request } from './client.js';
import type {
  TrendRecord,
  MarketingOpportunity,
} from '@infloura/schemas';

export interface InstaFlowProductFacts {
  productName: string;
  version: string;
  category: string;
  description: string;
  capabilities: string[];
  supportedTriggers: string[];
  targetAudiences: string[];
  verifiedClaims: string[];
  disallowedClaims: string[];
}

export interface InstaFlowMetricEntry {
  channel: string;
  metricName: string;
  metricValue: number;
  unit: string;
  windowStart: string;
  windowEnd: string;
  retrievedAt: string;
}

export interface InstaFlowMetricsResponse {
  source: string;
  apiVersion: string;
  metrics: InstaFlowMetricEntry[];
}

export interface InstaFlowAttributionEntry {
  actionId: string;
  channel: string;
  conversionType: string;
  conversionValue: number;
  occurredAt: string;
}

export interface InstaFlowAttributionResponse {
  source: string;
  apiVersion: string;
  events: InstaFlowAttributionEntry[];
}

export const intelligenceApi = {
  async listTrends(params: { limit?: number; offset?: number } = {}): Promise<TrendRecord[]> {
    const query = new URLSearchParams();
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<TrendRecord[]>(`/trends${qs ? `?${qs}` : ''}`);
  },

  async listOpportunities(params: { limit?: number; offset?: number } = {}): Promise<MarketingOpportunity[]> {
    const query = new URLSearchParams();
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<MarketingOpportunity[]>(`/opportunities${qs ? `?${qs}` : ''}`);
  },

  async getInstaFlowProduct(): Promise<InstaFlowProductFacts> {
    return request<InstaFlowProductFacts>('/instaflow/product');
  },

  async getInstaFlowMetrics(params: { channel?: string; windowStart?: string; windowEnd?: string } = {}): Promise<InstaFlowMetricsResponse> {
    const query = new URLSearchParams();
    if (params.channel) query.set('channel', params.channel);
    if (params.windowStart) query.set('windowStart', params.windowStart);
    if (params.windowEnd) query.set('windowEnd', params.windowEnd);
    const qs = query.toString();
    return request<InstaFlowMetricsResponse>(`/instaflow/metrics${qs ? `?${qs}` : ''}`);
  },

  async getInstaFlowAttribution(params: { windowStart?: string; windowEnd?: string } = {}): Promise<InstaFlowAttributionResponse> {
    const query = new URLSearchParams();
    if (params.windowStart) query.set('windowStart', params.windowStart);
    if (params.windowEnd) query.set('windowEnd', params.windowEnd);
    const qs = query.toString();
    return request<InstaFlowAttributionResponse>(`/instaflow/attribution${qs ? `?${qs}` : ''}`);
  },
};
