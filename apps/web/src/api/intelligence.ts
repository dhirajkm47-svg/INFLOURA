import { request } from './client.js';
import type {
  TrendRecord,
  MarketingOpportunity,
} from '@infloura/schemas';

export interface InstaFlowProductCapability {
  featureId: string;
  featureName: string;
  status: 'ACTIVE' | 'BETA' | 'DEPRECATED';
  verifiedDescription: string;
  limitations?: string[] | undefined;
}

export interface InstaFlowProductFacts {
  productName: string;
  version: string;
  supportedChannels?: string[] | undefined;
  supportedAutomationTypes?: string[] | undefined;
  capabilities: InstaFlowProductCapability[];
  retrievedAt?: string | undefined;
  category?: string | undefined;
  description?: string | undefined;
  supportedTriggers?: string[] | undefined;
  targetAudiences?: string[] | undefined;
  verifiedClaims?: string[] | undefined;
  disallowedClaims?: string[] | undefined;
}

export interface InstaFlowMetricEntry {
  channel?: string | undefined;
  campaignId?: string | undefined;
  metricName: string;
  value?: number | undefined;
  metricValue?: number | undefined;
  unit: string;
  windowStart: string;
  windowEnd: string;
  retrievedAt?: string | undefined;
}

export interface InstaFlowMetricsResponse {
  source: string;
  apiVersion?: string | undefined;
  retrievedAt?: string | undefined;
  metrics: InstaFlowMetricEntry[];
}

export interface InstaFlowAttributionEntry {
  actionId?: string | undefined;
  channel?: string | undefined;
  conversionType: string;
  conversionValue: number;
  occurredAt: string;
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

export interface InstaFlowAttributionResponse {
  source: string;
  apiVersion?: string | undefined;
  retrievedAt?: string | undefined;
  attributions?: InstaFlowAttributionItem[] | undefined;
  events?: InstaFlowAttributionEntry[] | undefined;
}

export const DEFAULT_INSTAFLOW_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface InstaFlowReportingWindow {
  windowStart: string;
  windowEnd: string;
}

/**
 * Builds a validated UTC ISO-8601 trailing reporting window ending at `referenceNowMs`.
 */
export function createDefaultInstaFlowWindow(
  referenceNowMs: number = Date.now(),
  windowMs: number = DEFAULT_INSTAFLOW_WINDOW_MS
): InstaFlowReportingWindow {
  if (!Number.isFinite(referenceNowMs)) {
    throw new RangeError('referenceNowMs must be a finite timestamp in milliseconds');
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError('windowMs must be a positive finite duration in milliseconds');
  }

  const startDate = new Date(referenceNowMs - windowMs);
  const endDate = new Date(referenceNowMs);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw new RangeError('Reporting window timestamps exceed valid Date bounds');
  }

  return {
    windowStart: startDate.toISOString(),
    windowEnd: endDate.toISOString(),
  };
}

function resolveInstaFlowQueryWindow(params: {
  windowStart?: string | undefined;
  windowEnd?: string | undefined;
}): InstaFlowReportingWindow {
  const candidateStart = params.windowStart?.trim();
  const candidateEnd = params.windowEnd?.trim();
  const explicitStart = isValidUtcIsoTimestamp(candidateStart) ? candidateStart : undefined;
  const explicitEnd = isValidUtcIsoTimestamp(candidateEnd) ? candidateEnd : undefined;
  if (explicitStart && explicitEnd) {
    return { windowStart: explicitStart, windowEnd: explicitEnd };
  }

  const defaults = createDefaultInstaFlowWindow();
  return {
    windowStart: explicitStart || defaults.windowStart,
    windowEnd: explicitEnd || defaults.windowEnd,
  };
}

/**
 * The API currently requires non-empty strings, so reject malformed caller
 * boundaries here rather than issuing a request that the backend accepts but
 * an InstaFlow provider may reject. Valid caller values are preserved exactly.
 */
function isValidUtcIsoTimestamp(value: string | undefined): value is string {
  if (!value) return false;

  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return false;

  const [, year, month, day, hour, minute, second, fraction = ''] = match;
  const milliseconds = Number((fraction + '000').slice(0, 3));
  const expected = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    milliseconds
  );
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed !== expected) return false;

  // Date.parse normalizes impossible calendar dates (for example, February 30),
  // so require every UTC component to round-trip exactly.
  const date = new Date(parsed);
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day) &&
    date.getUTCHours() === Number(hour) &&
    date.getUTCMinutes() === Number(minute) &&
    date.getUTCSeconds() === Number(second) &&
    date.getUTCMilliseconds() === milliseconds
  );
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
    const { windowStart, windowEnd } = resolveInstaFlowQueryWindow(params);
    query.set('windowStart', windowStart);
    query.set('windowEnd', windowEnd);
    if (params.channel) query.set('channel', params.channel);
    return request<InstaFlowMetricsResponse>(`/instaflow/metrics?${query.toString()}`);
  },

  async getInstaFlowAttribution(params: { windowStart?: string; windowEnd?: string } = {}): Promise<InstaFlowAttributionResponse> {
    const query = new URLSearchParams();
    const { windowStart, windowEnd } = resolveInstaFlowQueryWindow(params);
    query.set('windowStart', windowStart);
    query.set('windowEnd', windowEnd);
    return request<InstaFlowAttributionResponse>(`/instaflow/attribution?${query.toString()}`);
  },
};
