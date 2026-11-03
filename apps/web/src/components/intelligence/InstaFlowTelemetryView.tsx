import React from 'react';
import { ShieldCheck, Database, BarChart2 } from 'lucide-react';
import type {
  InstaFlowProductFacts,
  InstaFlowMetricsResponse,
  InstaFlowAttributionResponse,
} from '../../api/intelligence.js';
import { Card } from '../common/Card.js';

interface InstaFlowTelemetryViewProps {
  productFacts: InstaFlowProductFacts | null;
  metrics: InstaFlowMetricsResponse | null;
  attribution: InstaFlowAttributionResponse | null;
}

export const InstaFlowTelemetryView: React.FC<InstaFlowTelemetryViewProps> = ({
  productFacts,
  metrics,
  attribution,
}) => {
  return (
    <div className="space-y-6 font-mono text-xs">
      {/* 1. Verified Product Facts Section */}
      {productFacts && (
        <Card
          title={
            <div className="flex items-center gap-2 text-slate-100">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>Verified InstaFlow Product Grounding</span>
            </div>
          }
          subtitle="Strict source-of-truth for product facts, capabilities, and claims"
        >
          <div className="space-y-4">
            <div>
              <p className="text-slate-300 leading-relaxed">{productFacts.description}</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              {/* Capabilities */}
              <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-lg space-y-2">
                <h5 className="font-semibold text-cyan-400 text-xs uppercase tracking-wider">
                  Supported Capabilities
                </h5>
                <ul className="space-y-1 text-slate-300">
                  {productFacts.capabilities.map((cap) => (
                    <li key={cap} className="flex items-center gap-1.5">
                      <span className="text-cyan-500">✓</span> {cap}
                    </li>
                  ))}
                </ul>
              </div>

              {/* Verified Claims */}
              <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-lg space-y-2">
                <h5 className="font-semibold text-emerald-400 text-xs uppercase tracking-wider">
                  Verified Marketing Claims
                </h5>
                <ul className="space-y-1 text-slate-300">
                  {productFacts.verifiedClaims.map((claim) => (
                    <li key={claim} className="flex items-center gap-1.5">
                      <span className="text-emerald-500">✓</span> {claim}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* 2. Real Telemetry Growth Metrics */}
      <Card
        title={
          <div className="flex items-center gap-2 text-slate-100">
            <BarChart2 className="w-4 h-4 text-cyan-400" />
            <span>InstaFlow Telemetry & Growth Metrics</span>
          </div>
        }
        subtitle="Live telemetry ingested via controlled Step 21/22 API boundary"
      >
        {metrics?.metrics && metrics.metrics.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {metrics.metrics.map((m, idx) => (
              <div
                key={idx}
                className="p-3 bg-slate-950 border border-slate-800 rounded-lg space-y-1"
              >
                <div className="text-[10px] uppercase tracking-wider text-slate-400">{m.metricName}</div>
                <div className="text-lg font-bold text-cyan-400">
                  {typeof m.metricValue === 'number' ? m.metricValue.toLocaleString() : m.metricValue}
                  <span className="text-xs font-normal text-slate-500 ml-1">{m.unit}</span>
                </div>
                <div className="text-[10px] text-slate-500 truncate">Channel: {m.channel}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-6 text-slate-500">
            No telemetry metric observations recorded in current window.
          </div>
        )}
      </Card>

      {/* 3. Attribution Events */}
      {attribution?.events && attribution.events.length > 0 && (
        <Card
          title={
            <div className="flex items-center gap-2 text-slate-100">
              <Database className="w-4 h-4 text-violet-400" />
              <span>Multi-Touch Attribution Feed</span>
            </div>
          }
        >
          <div className="divide-y divide-slate-800">
            {attribution.events.map((evt, idx) => (
              <div key={idx} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-slate-200">{evt.conversionType}</span>
                  <span className="text-slate-500 ml-2">Action: #{evt.actionId.slice(0, 10)}</span>
                </div>
                <div className="text-cyan-400 font-bold">
                  Value: {evt.conversionValue}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
};
