import type { MetricCategory, MetricUnit } from '@infloura/schemas';
import type { RawObservationInput } from '../analytics/types.js';
import type { InstaFlowAttributionData, InstaFlowGrowthMetrics } from './types.js';

/**
 * Normalizes validated InstaFlow growth metrics into INFLOURA's RawObservationInput[] format.
 * Maps InstaFlow domain metrics into standard MetricCategory and MetricUnit types.
 */
export function normalizeInstaFlowMetrics(
  metricsData: InstaFlowGrowthMetrics,
  actionIdFallback: string = 'act_instaflow_platform_aggregate'
): RawObservationInput[] {
  return metricsData.metrics.map((m) => {
    let category: MetricCategory = 'FUNNEL';
    let unit: MetricUnit = 'COUNT';

    switch (m.metricName) {
      case 'active_connections':
        category = 'ENGAGEMENT';
        unit = 'COUNT';
        break;
      case 'activated_users':
        category = 'FUNNEL';
        unit = 'COUNT';
        break;
      case 'paid_conversions':
        category = 'BUSINESS';
        unit = 'COUNT';
        break;
      case 'mrr_inr':
        category = 'BUSINESS';
        unit = 'CURRENCY_INR';
        break;
      case 'signups':
      default:
        category = 'FUNNEL';
        unit = 'COUNT';
        break;
    }

    return {
      actionId: m.campaignId || actionIdFallback,
      externalReferenceId: m.campaignId ? `instaflow_${m.campaignId}` : undefined,
      channel: m.channel || 'INSTAGRAM',
      metricName: m.metricName,
      metricCategory: category,
      metricValue: m.value,
      unit,
      provenance: {
        sourceType: 'INTERNAL_TELEMETRY',
        provider: 'INSTAFLOW_TELEMETRY',
        sourceReferenceId: `instaflow_${m.metricName}_${m.windowStart}_${m.windowEnd}`,
        retrievedAt: metricsData.retrievedAt,
        observationPeriodStart: m.windowStart,
        observationPeriodEnd: m.windowEnd,
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: '',
      },
      rawPayload: m as unknown as Record<string, unknown>,
    };
  });
}

/**
 * Normalizes validated InstaFlow attribution data into INFLOURA's RawObservationInput[] format.
 */
export function normalizeInstaFlowAttribution(
  attributionData: InstaFlowAttributionData,
  windowStart: string,
  windowEnd: string
): RawObservationInput[] {
  const observations: RawObservationInput[] = [];

  for (const item of attributionData.attributions) {
    const actionId = item.actionId || 'act_instaflow_attributed_default';
    const sourceRef = `attr_${actionId}_${item.referralCode || 'none'}`;

    // 1. Attributed Signups
    observations.push({
      actionId,
      externalReferenceId: item.campaignId,
      channel: 'INSTAGRAM',
      metricName: 'attributed_signups',
      metricCategory: 'FUNNEL',
      metricValue: item.attributedSignups,
      unit: 'COUNT',
      provenance: {
        sourceType: 'INTERNAL_TELEMETRY',
        provider: 'INSTAFLOW_TELEMETRY',
        sourceReferenceId: `${sourceRef}_signups`,
        retrievedAt: attributionData.retrievedAt,
        observationPeriodStart: windowStart,
        observationPeriodEnd: windowEnd,
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: '',
      },
      rawPayload: item as unknown as Record<string, unknown>,
    });

    // 2. Attributed Paid Conversions
    observations.push({
      actionId,
      externalReferenceId: item.campaignId,
      channel: 'INSTAGRAM',
      metricName: 'attributed_conversions',
      metricCategory: 'BUSINESS',
      metricValue: item.conversionsCount,
      unit: 'COUNT',
      provenance: {
        sourceType: 'INTERNAL_TELEMETRY',
        provider: 'INSTAFLOW_TELEMETRY',
        sourceReferenceId: `${sourceRef}_conversions`,
        retrievedAt: attributionData.retrievedAt,
        observationPeriodStart: windowStart,
        observationPeriodEnd: windowEnd,
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: '',
      },
      rawPayload: item as unknown as Record<string, unknown>,
    });

    // 3. Attributed Revenue
    observations.push({
      actionId,
      externalReferenceId: item.campaignId,
      channel: 'INSTAGRAM',
      metricName: 'attributed_revenue',
      metricCategory: 'BUSINESS',
      metricValue: item.attributedRevenueInr,
      unit: 'CURRENCY_INR',
      provenance: {
        sourceType: 'INTERNAL_TELEMETRY',
        provider: 'INSTAFLOW_TELEMETRY',
        sourceReferenceId: `${sourceRef}_revenue`,
        retrievedAt: attributionData.retrievedAt,
        observationPeriodStart: windowStart,
        observationPeriodEnd: windowEnd,
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: '',
      },
      rawPayload: item as unknown as Record<string, unknown>,
    });
  }

  return observations;
}
