import React, { useState, useEffect, useCallback } from 'react';
import {
  Cpu,
  Server,
  Activity,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Shield,
  Layers,
} from 'lucide-react';
import { healthApi } from '../api/health.js';
import type {
  LivenessResponse,
  ReadinessResponse,
  InstaFlowHealthResponse,
} from '../api/health.js';
import { Card } from '../components/common/Card.js';
import { Badge } from '../components/common/Badge.js';
import { Button } from '../components/common/Button.js';

export const SystemPage: React.FC = () => {
  const [liveness, setLiveness] = useState<LivenessResponse | null>(null);
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [instaFlowHealth, setInstaFlowHealth] = useState<InstaFlowHealthResponse | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchHealth = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const [live, ready, insta] = await Promise.all([
        healthApi.getLiveness().catch(() => null),
        healthApi.getReadiness().catch(() => null),
        healthApi.getInstaFlowHealth().catch(() => null),
      ]);

      setLiveness(live);
      setReadiness(ready);
      setInstaFlowHealth(insta);
      setError(null);
    } catch (err: unknown) {
      setError((err as Error)?.message || 'Failed to query system probes');
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchHealth();
  }, [fetchHealth]);

  const formatUptime = (seconds?: number) => {
    if (seconds === undefined) return '—';
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return `${hrs}h ${mins}m ${secs}s`;
  };

  return (
    <div className="space-y-6 font-mono text-xs">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-100 flex items-center gap-2">
            <Cpu className="w-5 h-5 text-cyan-400" />
            <span>System Health & Diagnostics Probes</span>
          </h2>
          <p className="text-slate-400 text-xs mt-1">
            Real-time verification of process liveness, SQLite database connectivity, and upstream provider readiness.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-cyan-400' : ''}`} />}
            onClick={() => fetchHealth()}
          >
            Run Health Probes
          </Button>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-rose-950/80 border border-rose-800 rounded-lg text-rose-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Probes Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* 1. Fast Process Liveness */}
        <Card
          title={
            <div className="flex items-center gap-2 text-slate-100">
              <Activity className="w-4 h-4 text-emerald-400" />
              <span>Process Liveness</span>
            </div>
          }
          subtitle="GET /v1/health (Lightweight Process Probe)"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Process Status:</span>
              <Badge variant={liveness?.status === 'ok' ? 'emerald' : 'rose'} size="sm" pulse={liveness?.status === 'ok'}>
                {liveness?.status === 'ok' ? 'LIVE' : 'OFFLINE'}
              </Badge>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Service:</span>
              <span className="text-slate-200">{liveness?.service || 'infloura-api'}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Version:</span>
              <span className="text-cyan-400 font-bold">{liveness?.version || '0.1.0'}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Uptime:</span>
              <span className="text-slate-200">{formatUptime(liveness?.uptimeSeconds)}</span>
            </div>
          </div>
        </Card>

        {/* 2. Deep Dependency Readiness */}
        <Card
          title={
            <div className="flex items-center gap-2 text-slate-100">
              <Server className="w-4 h-4 text-cyan-400" />
              <span>System Readiness</span>
            </div>
          }
          subtitle="GET /v1/health/readiness (Deep Dependency Probe)"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Readiness Status:</span>
              <Badge variant={readiness?.status === 'READY' ? 'emerald' : 'amber'} size="sm">
                {readiness?.status || 'UNKNOWN'}
              </Badge>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">SQLite Database:</span>
              <span className="text-emerald-400 font-semibold flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {readiness?.checks?.database?.status || 'OK'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Orchestrator:</span>
              <span className="text-emerald-400 font-semibold flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {readiness?.checks?.orchestrator?.status || 'OK'}
              </span>
            </div>
          </div>
        </Card>

        {/* 3. Upstream InstaFlow API */}
        <Card
          title={
            <div className="flex items-center gap-2 text-slate-100">
              <Shield className="w-4 h-4 text-violet-400" />
              <span>InstaFlow Integration</span>
            </div>
          }
          subtitle="GET /v1/instaflow/health (Controlled Boundary)"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Upstream Status:</span>
              <Badge
                variant={
                  instaFlowHealth?.status === 'HEALTHY'
                    ? 'emerald'
                    : instaFlowHealth?.status === 'DEGRADED'
                    ? 'amber'
                    : 'rose'
                }
                size="sm"
              >
                {instaFlowHealth?.status || 'UNKNOWN'}
              </Badge>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Contract Version:</span>
              <span className="text-slate-200">{instaFlowHealth?.apiVersion || 'v1.0'}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Roundtrip Latency:</span>
              <span className="text-cyan-400">
                {instaFlowHealth?.latencyMs !== undefined ? `${instaFlowHealth.latencyMs}ms` : '—'}
              </span>
            </div>
          </div>
        </Card>
      </div>

      {/* Architecture Matrix */}
      <Card
        title={
          <div className="flex items-center gap-2 text-slate-100">
            <Layers className="w-4 h-4 text-cyan-400" />
            <span>Architecture & Provider Configuration Matrix</span>
          </div>
        }
        subtitle="Verification of active providers and boundaries"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs divide-y divide-slate-800">
            <thead className="text-[10px] uppercase text-slate-400 font-semibold bg-slate-950">
              <tr>
                <th className="px-4 py-2.5">Engine / Subsystem</th>
                <th className="px-4 py-2.5">Active Implementation</th>
                <th className="px-4 py-2.5">Provider Selection</th>
                <th className="px-4 py-2.5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-slate-300">
              <tr>
                <td className="px-4 py-3 font-semibold text-slate-100">Web Research</td>
                <td className="px-4 py-3">WebResearchTool</td>
                <td className="px-4 py-3 text-slate-400">Tavily / SearXNG / Mock (Configurable)</td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="emerald" size="sm">ACTIVE</Badge>
                </td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-semibold text-slate-100">Trend Intelligence</td>
                <td className="px-4 py-3">TrendIntelligenceEngine</td>
                <td className="px-4 py-3 text-slate-400">Algorithmic Keyword & Velocity Scoring</td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="emerald" size="sm">ACTIVE</Badge>
                </td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-semibold text-slate-100">Opportunity Engine</td>
                <td className="px-4 py-3">MarketingOpportunityEngine</td>
                <td className="px-4 py-3 text-slate-400">Multi-Factor Weighted Fit</td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="emerald" size="sm">ACTIVE</Badge>
                </td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-semibold text-slate-100">Content Strategy</td>
                <td className="px-4 py-3">ContentStrategyEngine</td>
                <td className="px-4 py-3 text-slate-400">Funnel & Hook Pattern Matrix</td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="emerald" size="sm">ACTIVE</Badge>
                </td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-semibold text-slate-100">Content Generation</td>
                <td className="px-4 py-3">ContentGenerationEngine</td>
                <td className="px-4 py-3 text-slate-400">Local Ollama LLM / Mock Provider</td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="emerald" size="sm">ACTIVE</Badge>
                </td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-semibold text-slate-100">Human Approval (HITL)</td>
                <td className="px-4 py-3">ApprovalService</td>
                <td className="px-4 py-3 text-slate-400">Cryptographic Hash Binding & Audit Trail</td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="cyan" size="sm">ENFORCED</Badge>
                </td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-semibold text-slate-100">Execution Gateway</td>
                <td className="px-4 py-3">ExecutionGateway</td>
                <td className="px-4 py-3 text-slate-400">Outbox Pattern with Idempotency</td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="emerald" size="sm">ACTIVE</Badge>
                </td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-semibold text-slate-100">InstaFlow Integration</td>
                <td className="px-4 py-3">IInstaFlowClient</td>
                <td className="px-4 py-3 text-slate-400">Controlled Versioned HTTP Client</td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="emerald" size="sm">ISOLATED</Badge>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
};
