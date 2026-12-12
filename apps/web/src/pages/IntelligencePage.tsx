import React, { useState, useEffect, useCallback } from 'react';
import {
  Sparkles,
  Target,
  BarChart2,
  RefreshCw,
} from 'lucide-react';
import type { TrendRecord, MarketingOpportunity } from '@infloura/schemas';
import {
  createDefaultInstaFlowWindow,
  intelligenceApi,
  type InstaFlowProductFacts,
  type InstaFlowMetricsResponse,
  type InstaFlowAttributionResponse,
} from '../api/intelligence.js';
import { healthApi } from '../api/health.js';
import { Button } from '../components/common/Button.js';
import { HudPanel } from '../components/hud/HudPanel.js';
import { StatusStateBanner } from '../components/hud/StatusStateBanner.js';
import { HudReveal } from '../components/hud/MotionPrimitive.js';
import { TrendTable } from '../components/intelligence/TrendTable.js';
import { OpportunityTable } from '../components/intelligence/OpportunityTable.js';
import { InstaFlowTelemetryView } from '../components/intelligence/InstaFlowTelemetryView.js';

export interface IntelligencePageProps {
  readonly requestedSubTab?: 'trends' | 'opportunities' | 'telemetry' | undefined;
  readonly subTabNonce?: number | undefined;
}

export const IntelligencePage: React.FC<IntelligencePageProps> = ({
  requestedSubTab,
  subTabNonce,
}) => {
  const [subTab, setSubTab] = useState<'trends' | 'opportunities' | 'telemetry'>(
    requestedSubTab ?? 'trends'
  );

  useEffect(() => {
    if (requestedSubTab) {
      setSubTab(requestedSubTab);
    }
  }, [requestedSubTab, subTabNonce]);
  const [trends, setTrends] = useState<TrendRecord[]>([]);
  const [opportunities, setOpportunities] = useState<MarketingOpportunity[]>([]);
  const [productFacts, setProductFacts] = useState<InstaFlowProductFacts | null>(null);
  const [metrics, setMetrics] = useState<InstaFlowMetricsResponse | null>(null);
  const [attribution, setAttribution] = useState<InstaFlowAttributionResponse | null>(null);
  const [instaFlowApiVersion, setInstaFlowApiVersion] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const reportingWindow = createDefaultInstaFlowWindow();
      const [trendData, oppData, productData, metricData, attrData, instaFlowHealth] = await Promise.all([
        intelligenceApi.listTrends().catch(() => []),
        intelligenceApi.listOpportunities().catch(() => []),
        intelligenceApi.getInstaFlowProduct().catch(() => null),
        intelligenceApi.getInstaFlowMetrics(reportingWindow).catch(() => null),
        intelligenceApi.getInstaFlowAttribution(reportingWindow).catch(() => null),
        healthApi.getInstaFlowHealth().catch(() => null),
      ]);

      setTrends(trendData);
      setOpportunities(oppData);
      setProductFacts(productData);
      setMetrics(metricData);
      setAttribution(attrData);
      setInstaFlowApiVersion(instaFlowHealth?.apiVersion ?? null);
      setError(null);
    } catch (err: unknown) {
      setError((err as Error)?.message || 'Failed to fetch intelligence data');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <HudReveal>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-800/80">
          <div>
            <h1 className="text-xl font-bold font-mono text-slate-100 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-cyan-400" />
              <span>INFLOURA Market Intelligence &amp; Telemetry</span>
            </h1>
            <p className="text-xs text-slate-400 font-mono mt-1">
              Discovered search signals, trend velocity, scored opportunities, and controlled InstaFlow product facts.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-cyan-400' : ''}`} />}
              onClick={() => fetchData()}
            >
              Refresh
            </Button>
          </div>
        </div>
      </HudReveal>

      {error && (
        <StatusStateBanner
          variant="error"
          title="Unable to fetch INFLOURA market intelligence"
          message={error}
          actionLabel="Retry"
          onAction={() => fetchData()}
        />
      )}

      {/* Sub Navigation */}
      <div
        role="group"
        aria-label="Market intelligence views"
        className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3"
      >
        <button
          type="button"
          onClick={() => setSubTab('trends')}
          aria-pressed={subTab === 'trends'}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors border ${
            subTab === 'trends'
              ? 'bg-cyan-950/60 text-cyan-300 border-cyan-500/50'
              : 'border-transparent text-slate-400 hover:text-slate-100 hover:bg-slate-900/60'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Discovered Trends ({trends.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('opportunities')}
          aria-pressed={subTab === 'opportunities'}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors border ${
            subTab === 'opportunities'
              ? 'bg-cyan-950/60 text-cyan-300 border-cyan-500/50'
              : 'border-transparent text-slate-400 hover:text-slate-100 hover:bg-slate-900/60'
          }`}
        >
          <Target className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Scored Opportunities ({opportunities.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('telemetry')}
          aria-pressed={subTab === 'telemetry'}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors border ${
            subTab === 'telemetry'
              ? 'bg-cyan-950/60 text-cyan-300 border-cyan-500/50'
              : 'border-transparent text-slate-400 hover:text-slate-100 hover:bg-slate-900/60'
          }`}
        >
          <BarChart2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>InstaFlow Product &amp; Telemetry</span>
        </button>
      </div>

      {/* Content */}
      <HudReveal delayMs={50}>
        {isLoading ? (
          <HudPanel tone="cyan" classification="INTELLIGENCE STREAM">
            <StatusStateBanner
              variant="loading"
              title="Loading INFLOURA market intelligence..."
              message="Collecting trend velocity, scored opportunities, and InstaFlow product facts."
            />
          </HudPanel>
        ) : (
          <>
            {subTab === 'trends' && <TrendTable trends={trends} />}
            {subTab === 'opportunities' && <OpportunityTable opportunities={opportunities} />}
            {subTab === 'telemetry' && (
              <InstaFlowTelemetryView
                productFacts={productFacts}
                metrics={metrics}
                attribution={attribution}
                instaFlowApiVersion={instaFlowApiVersion}
              />
            )}
          </>
        )}
      </HudReveal>
    </div>
  );
};
