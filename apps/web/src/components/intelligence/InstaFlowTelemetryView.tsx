import React from 'react';
import { ShieldCheck, Database, BarChart2 } from 'lucide-react';
import type {
  InstaFlowProductCapability,
  InstaFlowProductFacts,
  InstaFlowMetricsResponse,
  InstaFlowAttributionResponse,
} from '../../api/intelligence.js';
import { Card } from '../common/Card.js';

interface InstaFlowTelemetryViewProps {
  productFacts: InstaFlowProductFacts | null;
  metrics: InstaFlowMetricsResponse | null;
  attribution: InstaFlowAttributionResponse | null;
  instaFlowApiVersion?: string | null | undefined;
}

export interface NormalizedProductCapability {
  readonly key: string;
  readonly shape: 'object' | 'string';
  readonly featureId?: string | undefined;
  readonly featureName: string;
  readonly status?: InstaFlowProductCapability['status'] | undefined;
  readonly verifiedDescription?: string | undefined;
  readonly limitations: readonly string[];
}

export interface NormalizedProductFactsViewModel {
  readonly productName: string;
  readonly version: string;
  readonly description: string | null;
  readonly supportedChannels: readonly string[];
  readonly supportedAutomationTypes: readonly string[];
  readonly retrievedAt: string | null;
  readonly capabilities: readonly NormalizedProductCapability[];
  readonly verifiedClaims: readonly string[];
  readonly hasVerifiedClaimsField: boolean;
}

function normalizeNonEmptyStrings(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Normalizes product capabilities from canonical API capability objects while
 * safely tolerating legacy string capabilities or missing/non-array payloads.
 */
export function normalizeProductCapabilities(rawCapabilities: unknown): NormalizedProductCapability[] {
  if (!Array.isArray(rawCapabilities)) {
    return [];
  }

  const normalized: NormalizedProductCapability[] = [];

  for (let index = 0; index < rawCapabilities.length; index++) {
    const item = rawCapabilities[index];

    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed.length > 0) {
        normalized.push({
          key: `str-${index}-${trimmed}`,
          shape: 'string',
          featureName: trimmed,
          limitations: [],
        });
      }
      continue;
    }

    if (typeof item === 'object' && item !== null) {
      const record = item as Partial<InstaFlowProductCapability>;
      const featureId =
        typeof record.featureId === 'string' && record.featureId.trim().length > 0
          ? record.featureId.trim()
          : undefined;
      const featureName =
        typeof record.featureName === 'string' && record.featureName.trim().length > 0
          ? record.featureName.trim()
          : undefined;
      const verifiedDescription =
        typeof record.verifiedDescription === 'string' && record.verifiedDescription.trim().length > 0
          ? record.verifiedDescription.trim()
          : undefined;
      const status =
        record.status === 'ACTIVE' || record.status === 'BETA' || record.status === 'DEPRECATED'
          ? record.status
          : undefined;

      const resolvedName = featureName ?? verifiedDescription ?? featureId;
      if (!resolvedName) {
        continue;
      }

      normalized.push({
        key: featureId ? `obj-${featureId}-${index}` : `obj-${index}-${resolvedName}`,
        shape: 'object',
        featureId,
        featureName: resolvedName,
        status,
        verifiedDescription: featureName ? verifiedDescription : undefined,
        limitations: normalizeNonEmptyStrings(record.limitations),
      });
    }
  }

  return normalized;
}

/**
 * Derives a safe view-model from the canonical `/v1/instaflow/product` payload
 * without fabricating missing claims, descriptions, or capabilities.
 */
export function normalizeInstaFlowProductFacts(
  productFacts: InstaFlowProductFacts | null | undefined
): NormalizedProductFactsViewModel | null {
  if (!productFacts || typeof productFacts !== 'object') {
    return null;
  }

  const description =
    typeof productFacts.description === 'string' && productFacts.description.trim().length > 0
      ? productFacts.description.trim()
      : null;

  const retrievedAt =
    typeof productFacts.retrievedAt === 'string' && productFacts.retrievedAt.trim().length > 0
      ? productFacts.retrievedAt.trim()
      : null;

  return {
    productName:
      typeof productFacts.productName === 'string' && productFacts.productName.trim().length > 0
        ? productFacts.productName.trim()
        : 'InstaFlow',
    version:
      typeof productFacts.version === 'string' && productFacts.version.trim().length > 0
        ? productFacts.version.trim()
        : 'unknown',
    description,
    supportedChannels: normalizeNonEmptyStrings(productFacts.supportedChannels),
    supportedAutomationTypes: normalizeNonEmptyStrings(productFacts.supportedAutomationTypes),
    retrievedAt,
    capabilities: normalizeProductCapabilities((productFacts as { capabilities?: unknown }).capabilities),
    verifiedClaims: normalizeNonEmptyStrings((productFacts as { verifiedClaims?: unknown }).verifiedClaims),
    hasVerifiedClaimsField: Array.isArray((productFacts as { verifiedClaims?: unknown }).verifiedClaims),
  };
}

export const InstaFlowTelemetryView: React.FC<InstaFlowTelemetryViewProps> = ({
  productFacts,
  metrics,
  attribution,
  instaFlowApiVersion = null,
}) => {
  const normalizedFacts = normalizeInstaFlowProductFacts(productFacts);
  const metricEntries = Array.isArray(metrics?.metrics) ? metrics.metrics : [];
  const canonicalAttributions = Array.isArray(attribution?.attributions)
    ? attribution.attributions
    : [];
  const legacyAttributionEvents = Array.isArray(attribution?.events) ? attribution.events : [];
  const isMockTelemetry =
    (typeof metrics?.source === 'string' && /mock/i.test(metrics.source)) ||
    (typeof attribution?.source === 'string' && /mock/i.test(attribution.source)) ||
    (typeof instaFlowApiVersion === 'string' && /mock/i.test(instaFlowApiVersion)) ||
    canonicalAttributions.some((item) => typeof item.actionId === 'string' && /mock/i.test(item.actionId)) ||
    legacyAttributionEvents.some((evt) => typeof evt.actionId === 'string' && /mock/i.test(evt.actionId));

  return (
    <div className="space-y-6 font-mono text-xs">
      {/* 1. Verified Product Facts Section */}
      <Card
        title={
          <div className="flex items-center gap-2 text-slate-100">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Verified InstaFlow Product Grounding</span>
          </div>
        }
        subtitle="Strict source-of-truth for product facts, capabilities, and claims"
      >
        {normalizedFacts ? (
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-200 font-semibold">
                  {normalizedFacts.productName} v{normalizedFacts.version}
                </span>
                {normalizedFacts.supportedChannels.length > 0 && (
                  <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-300">
                    Channels: {normalizedFacts.supportedChannels.join(', ')}
                  </span>
                )}
                {normalizedFacts.retrievedAt && (
                  <span className="text-slate-500">
                    Retrieved: {normalizedFacts.retrievedAt}
                  </span>
                )}
              </div>

              {normalizedFacts.description ? (
                <p className="text-slate-300 leading-relaxed">{normalizedFacts.description}</p>
              ) : (
                <p className="text-slate-400 leading-relaxed">
                  No narrative description provided in product contract
                  {normalizedFacts.supportedAutomationTypes.length > 0
                    ? ` (${normalizedFacts.supportedAutomationTypes.join(', ')})`
                    : ''}
                  .
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              {/* Capabilities */}
              <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-lg space-y-2">
                <h5 className="font-semibold text-cyan-400 text-xs uppercase tracking-wider">
                  Supported Capabilities
                </h5>
                {normalizedFacts.capabilities.length > 0 ? (
                  <ul className="space-y-2.5 text-slate-300">
                    {normalizedFacts.capabilities.map((cap) => (
                      <li key={cap.key} className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-cyan-500">✓</span>
                          <span className="font-semibold text-slate-100">{cap.featureName}</span>
                          {cap.status && (
                            <span className="px-1.5 py-0.5 text-[10px] rounded bg-cyan-950/60 border border-cyan-500/30 text-cyan-300">
                              {cap.status}
                            </span>
                          )}
                          {cap.featureId && (
                            <span className="text-[10px] text-slate-500">#{cap.featureId}</span>
                          )}
                        </div>
                        {cap.verifiedDescription && (
                          <p className="pl-4 text-[11px] text-slate-400 leading-relaxed">
                            {cap.verifiedDescription}
                          </p>
                        )}
                        {cap.limitations.length > 0 && (
                          <p className="pl-4 text-[10px] text-amber-400/90">
                            Limitations: {cap.limitations.join('; ')}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="py-2 text-slate-500">
                    No supported capabilities reported by the product API.
                  </div>
                )}
              </div>

              {/* Verified Claims */}
              <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-lg space-y-2">
                <h5 className="font-semibold text-emerald-400 text-xs uppercase tracking-wider">
                  Verified Marketing Claims
                </h5>
                {normalizedFacts.verifiedClaims.length > 0 ? (
                  <ul className="space-y-1 text-slate-300">
                    {normalizedFacts.verifiedClaims.map((claim) => (
                      <li key={claim} className="flex items-center gap-1.5">
                        <span className="text-emerald-500">✓</span> {claim}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="py-2 text-slate-500">
                    {normalizedFacts.hasVerifiedClaimsField
                      ? 'No verified marketing claims recorded.'
                      : 'No standalone verified claims returned by /v1/instaflow/product.'}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-center py-6 text-slate-500">
            Product grounding metadata is unavailable from /v1/instaflow/product.
          </div>
        )}
      </Card>

      {/* 2. Real Telemetry Growth Metrics */}
      <Card
        title={
          <div className="flex items-center gap-2 text-slate-100">
            <BarChart2 className="w-4 h-4 text-cyan-400" />
            <span>InstaFlow Telemetry & Growth Metrics</span>
          </div>
        }
        subtitle={
          isMockTelemetry
            ? 'Mock sandbox telemetry via controlled Step 21/22 API boundary (non-live data)'
            : 'Verified telemetry ingested via controlled Step 21/22 API boundary'
        }
      >
        {metricEntries.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {metricEntries.map((m, idx) => {
              const displayValue =
                typeof m.metricValue === 'number'
                  ? m.metricValue
                  : typeof m.value === 'number'
                    ? m.value
                    : null;
              return (
                <div
                  key={`${m.metricName}-${idx}`}
                  className="p-3 bg-slate-950 border border-slate-800 rounded-lg space-y-1"
                >
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">{m.metricName}</div>
                  <div className="text-lg font-bold text-cyan-400">
                    {displayValue !== null ? displayValue.toLocaleString() : '—'}
                    <span className="text-xs font-normal text-slate-500 ml-1">{m.unit}</span>
                  </div>
                  <div className="text-[10px] text-slate-500 truncate">
                    Channel: {m.channel || 'ALL'}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-center py-6 text-slate-500">
            No telemetry metric observations recorded in current window.
          </div>
        )}
      </Card>

      {/* 3. Attribution Events */}
      {canonicalAttributions.length > 0 ? (
        <Card
          title={
            <div className="flex items-center gap-2 text-slate-100">
              <Database className="w-4 h-4 text-violet-400" />
              <span>Multi-Touch Attribution Feed</span>
            </div>
          }
        >
          <div className="divide-y divide-slate-800">
            {canonicalAttributions.map((item, idx) => (
              <div key={`${item.actionId ?? 'attr'}-${idx}`} className="py-2.5 flex items-center justify-between gap-4 text-xs">
                <div>
                  <span className="font-semibold text-slate-200">
                    Conversions: {item.conversionsCount} • Signups: {item.attributedSignups}
                  </span>
                  <span className="text-slate-500 ml-2">
                    Action: #{item.actionId ? item.actionId.slice(0, 10) : 'N/A'}
                  </span>
                </div>
                <div className="text-cyan-400 font-bold">
                  INR {item.attributedRevenueInr.toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        </Card>
      ) : legacyAttributionEvents.length > 0 ? (
        <Card
          title={
            <div className="flex items-center gap-2 text-slate-100">
              <Database className="w-4 h-4 text-violet-400" />
              <span>Multi-Touch Attribution Feed</span>
            </div>
          }
        >
          <div className="divide-y divide-slate-800">
            {legacyAttributionEvents.map((evt, idx) => (
              <div key={idx} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-slate-200">{evt.conversionType}</span>
                  <span className="text-slate-500 ml-2">
                    Action: #{evt.actionId ? evt.actionId.slice(0, 10) : 'N/A'}
                  </span>
                </div>
                <div className="text-cyan-400 font-bold">
                  Value: {evt.conversionValue}
                </div>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
    </div>
  );
};
