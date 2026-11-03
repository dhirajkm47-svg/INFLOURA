import React, { useState, useEffect, useCallback } from 'react';
import {
  Sparkles,
  Target,
  BarChart2,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import type { TrendRecord, MarketingOpportunity } from '@infloura/schemas';
import { intelligenceApi } from '../api/intelligence.js';
import type {
  InstaFlowProductFacts,
  InstaFlowMetricsResponse,
  InstaFlowAttributionResponse,
} from '../api/intelligence.js';
import { Button } from '../components/common/Button.js';
import { TrendTable } from '../components/intelligence/TrendTable.js';
import { OpportunityTable } from '../components/intelligence/OpportunityTable.js';
import { InstaFlowTelemetryView } from '../components/intelligence/InstaFlowTelemetryView.js';

export const IntelligencePage: React.FC = () => {
  const [subTab, setSubTab] = useState<'trends' | 'opportunities' | 'telemetry'>('trends');
  const [trends, setTrends] = useState<TrendRecord[]>([]);
  const [opportunities, setOpportunities] = useState<MarketingOpportunity[]>([]);
  const [productFacts, setProductFacts] = useState<InstaFlowProductFacts | null>(null);
  const [metrics, setMetrics] = useState<InstaFlowMetricsResponse | null>(null);
  const [attribution, setAttribution] = useState<InstaFlowAttributionResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const [trendData, oppData, productData, metricData, attrData] = await Promise.all([
        intelligenceApi.listTrends().catch(() => []),
        intelligenceApi.listOpportunities().catch(() => []),
        intelligenceApi.getInstaFlowProduct().catch(() => null),
        intelligenceApi.getInstaFlowMetrics().catch(() => null),
        intelligenceApi.getInstaFlowAttribution().catch(() => null),
      ]);

      setTrends(trendData);
      setOpportunities(oppData);
      setProductFacts(productData);
      setMetrics(metricData);
      setAttribution(attrData);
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
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-mono text-slate-100 flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-cyan-400" />
            <span>Market Intelligence & Telemetry</span>
          </h2>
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

      {error && (
        <div className="p-3 bg-rose-950/80 border border-rose-800 rounded-lg text-rose-200 text-xs font-mono flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Sub Navigation */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
        <button
          onClick={() => setSubTab('trends')}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors ${
            subTab === 'trends'
              ? 'bg-slate-800 text-cyan-400 border border-slate-700'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>Discovered Trends ({trends.length})</span>
        </button>

        <button
          onClick={() => setSubTab('opportunities')}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors ${
            subTab === 'opportunities'
              ? 'bg-slate-800 text-cyan-400 border border-slate-700'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Target className="w-3.5 h-3.5" />
          <span>Scored Opportunities ({opportunities.length})</span>
        </button>

        <button
          onClick={() => setSubTab('telemetry')}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors ${
            subTab === 'telemetry'
              ? 'bg-slate-800 text-cyan-400 border border-slate-700'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <BarChart2 className="w-3.5 h-3.5" />
          <span>InstaFlow Product & Telemetry</span>
        </button>
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="text-center py-16 text-slate-400 font-mono text-xs">
          Loading market intelligence...
        </div>
      ) : (
        <>
          {subTab === 'trends' && <TrendTable trends={trends} />}
          {subTab === 'opportunities' && <OpportunityTable opportunities={opportunities} />}
          {subTab === 'telemetry' && (
            <InstaFlowTelemetryView
              productFacts={productFacts}
              metrics={metrics}
              attribution={attribution}
            />
          )}
        </>
      )}
    </div>
  );
};
