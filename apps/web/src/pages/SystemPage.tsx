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
import { Badge, type BadgeVariant } from '../components/common/Badge.js';
import { Button } from '../components/common/Button.js';
import { HudPanel } from '../components/hud/HudPanel.js';
import { StatusStateBanner } from '../components/hud/StatusStateBanner.js';
import { HudReveal } from '../components/hud/MotionPrimitive.js';

export interface SystemTelemetrySummary {
  processStatusLabel: 'CHECKING' | 'LIVE' | 'OFFLINE';
  processBadgeVariant: BadgeVariant;
  serviceName: string;
  version: string;
  uptimeSeconds: number | null;
  readinessStatus: string;
  readinessBadgeVariant: BadgeVariant;
  databaseStatus: string;
  orchestratorStatus: string;
  instaFlowStatus: string;
  instaFlowBadgeVariant: BadgeVariant;
  instaFlowVersion: string;
  instaFlowLatencyMs: number | null;
  allProbesUnavailable: boolean;
}

export function deriveSystemTelemetrySummary(params: {
  liveness: LivenessResponse | null;
  readiness: ReadinessResponse | null;
  instaFlowHealth: InstaFlowHealthResponse | null;
  isInitialLoading: boolean;
}): SystemTelemetrySummary {
  const { liveness, readiness, instaFlowHealth, isInitialLoading } = params;

  const isCheckingInitial = isInitialLoading && !liveness && !readiness && !instaFlowHealth;

  const processStatusLabel: SystemTelemetrySummary['processStatusLabel'] = isCheckingInitial
    ? 'CHECKING'
    : liveness?.status === 'ok'
    ? 'LIVE'
    : 'OFFLINE';

  const processBadgeVariant: BadgeVariant =
    processStatusLabel === 'CHECKING'
      ? 'cyan'
      : processStatusLabel === 'LIVE'
      ? 'emerald'
      : 'rose';

  const readinessStatus = isCheckingInitial
    ? 'CHECKING'
    : readiness?.status || 'UNAVAILABLE';

  const readinessBadgeVariant: BadgeVariant =
    readinessStatus === 'CHECKING'
      ? 'cyan'
      : readinessStatus === 'READY'
      ? 'emerald'
      : readinessStatus === 'DEGRADED'
      ? 'amber'
      : 'rose';

  const databaseStatus = isCheckingInitial
    ? 'CHECKING'
    : readiness?.checks?.database?.status || 'UNKNOWN';

  const orchestratorStatus = isCheckingInitial
    ? 'CHECKING'
    : readiness?.checks?.orchestrator?.status || 'UNKNOWN';

  const instaFlowStatus = isCheckingInitial
    ? 'CHECKING'
    : instaFlowHealth?.status || 'UNAVAILABLE';

  const instaFlowBadgeVariant: BadgeVariant =
    instaFlowStatus === 'CHECKING'
      ? 'cyan'
      : instaFlowStatus === 'HEALTHY'
      ? 'emerald'
      : instaFlowStatus === 'DEGRADED'
      ? 'amber'
      : 'rose';

  return {
    processStatusLabel,
    processBadgeVariant,
    serviceName: liveness?.service || (isCheckingInitial ? 'CHECKING' : 'UNAVAILABLE'),
    version: liveness?.version || (isCheckingInitial ? 'CHECKING' : 'UNAVAILABLE'),
    uptimeSeconds: typeof liveness?.uptimeSeconds === 'number' ? liveness.uptimeSeconds : null,
    readinessStatus,
    readinessBadgeVariant,
    databaseStatus,
    orchestratorStatus,
    instaFlowStatus,
    instaFlowBadgeVariant,
    instaFlowVersion: instaFlowHealth?.apiVersion || (isCheckingInitial ? 'CHECKING' : 'UNKNOWN'),
    instaFlowLatencyMs:
      typeof instaFlowHealth?.latencyMs === 'number' ? instaFlowHealth.latencyMs : null,
    allProbesUnavailable:
      !isCheckingInitial && liveness === null && readiness === null && instaFlowHealth === null,
  };
}

export const STATIC_ARCHITECTURE_SUBSYSTEMS = [
  {
    subsystem: 'Web Research',
    implementation: 'WebResearchTool',
    providerSelection: 'Tavily / SearXNG / Mock (Configurable)',
  },
  {
    subsystem: 'Trend Intelligence',
    implementation: 'TrendIntelligenceEngine',
    providerSelection: 'Algorithmic Keyword & Velocity Scoring',
  },
  {
    subsystem: 'Opportunity Engine',
    implementation: 'MarketingOpportunityEngine',
    providerSelection: 'Multi-Factor Weighted Fit',
  },
  {
    subsystem: 'Content Strategy',
    implementation: 'ContentStrategyEngine',
    providerSelection: 'Funnel & Hook Pattern Matrix',
  },
  {
    subsystem: 'Content Generation',
    implementation: 'ContentGenerationEngine',
    providerSelection: 'Local Ollama LLM / Mock Provider',
  },
  {
    subsystem: 'Human Approval (HITL)',
    implementation: 'ApprovalService',
    providerSelection: 'Cryptographic Hash Binding & Audit Trail',
  },
  {
    subsystem: 'Execution Gateway',
    implementation: 'ExecutionGateway',
    providerSelection: 'Outbox Pattern with Idempotency',
  },
  {
    subsystem: 'InstaFlow Integration',
    implementation: 'IInstaFlowClient',
    providerSelection: 'Controlled Versioned HTTP Client',
  },
] as const;

export const SystemPage: React.FC = () => {
  const [liveness, setLiveness] = useState<LivenessResponse | null>(null);
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [instaFlowHealth, setInstaFlowHealth] = useState<InstaFlowHealthResponse | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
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
      setIsInitialLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchHealth();
  }, [fetchHealth]);

  const formatUptime = (seconds: number | null) => {
    if (seconds === null) return 'UNAVAILABLE';
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return `${hrs}h ${mins}m ${secs}s`;
  };

  const summary = deriveSystemTelemetrySummary({
    liveness,
    readiness,
    instaFlowHealth,
    isInitialLoading,
  });

  return (
    <div className="space-y-6 font-mono text-xs">
      {/* Top Banner */}
      <HudReveal>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-800/80">
          <div>
            <h1 className="text-xl font-bold text-slate-100 flex items-center gap-2">
              <Cpu className="w-5 h-5 text-cyan-400" />
              <span>INFLOURA System Health &amp; Diagnostics Probes</span>
            </h1>
            <p className="text-slate-400 text-xs mt-1">
              Live verification of process liveness, SQLite database readiness, and upstream provider connectivity.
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
      </HudReveal>

      {error && (
        <StatusStateBanner
          variant="error"
          title="Unable to execute INFLOURA health probes"
          message={error}
          actionLabel="Retry"
          onAction={() => fetchHealth()}
        />
      )}

      {summary.allProbesUnavailable && !error && (
        <StatusStateBanner
          variant="warning"
          title="INFLOURA API telemetry unavailable"
          message="Health and readiness endpoints could not be reached. Displayed statuses reflect unreachable probes."
          actionLabel="Retry Probes"
          onAction={() => fetchHealth()}
        />
      )}

      {/* Probes Grid */}
      <HudReveal delayMs={40}>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* 1. Fast Process Liveness */}
          <HudPanel
            classification="LIVE PROBE"
            tone={summary.processBadgeVariant === 'rose' ? 'rose' : summary.processBadgeVariant === 'emerald' ? 'emerald' : 'cyan'}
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
                <Badge
                  variant={summary.processBadgeVariant}
                  size="sm"
                  pulse={summary.processStatusLabel === 'LIVE'}
                >
                  {summary.processStatusLabel}
                </Badge>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Service:</span>
                <span className="text-slate-200">{summary.serviceName}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Version:</span>
                <span className="text-cyan-400 font-bold">{summary.version}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Uptime:</span>
                <span className="text-slate-200 tabular-nums">
                  {summary.processStatusLabel === 'CHECKING'
                    ? 'CHECKING'
                    : formatUptime(summary.uptimeSeconds)}
                </span>
              </div>
            </div>
          </HudPanel>

          {/* 2. Deep Dependency Readiness */}
          <HudPanel
            classification="LIVE PROBE"
            tone={summary.readinessBadgeVariant === 'rose' ? 'rose' : summary.readinessBadgeVariant === 'amber' ? 'amber' : summary.readinessBadgeVariant === 'emerald' ? 'emerald' : 'cyan'}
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
                <Badge variant={summary.readinessBadgeVariant} size="sm">
                  {summary.readinessStatus}
                </Badge>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">SQLite Database:</span>
                <span
                  className={`font-semibold flex items-center gap-1 ${
                    summary.databaseStatus === 'OK'
                      ? 'text-emerald-400'
                      : summary.databaseStatus === 'CHECKING'
                      ? 'text-cyan-400'
                      : 'text-rose-400'
                  }`}
                >
                  {summary.databaseStatus === 'OK' ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5" />
                  )}
                  {summary.databaseStatus}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Orchestrator:</span>
                <span
                  className={`font-semibold flex items-center gap-1 ${
                    summary.orchestratorStatus === 'OK'
                      ? 'text-emerald-400'
                      : summary.orchestratorStatus === 'CHECKING'
                      ? 'text-cyan-400'
                      : 'text-rose-400'
                  }`}
                >
                  {summary.orchestratorStatus === 'OK' ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5" />
                  )}
                  {summary.orchestratorStatus}
                </span>
              </div>
            </div>
          </HudPanel>

          {/* 3. Upstream InstaFlow API */}
          <HudPanel
            classification="LIVE PROBE"
            tone={summary.instaFlowBadgeVariant === 'rose' ? 'rose' : summary.instaFlowBadgeVariant === 'amber' ? 'amber' : summary.instaFlowBadgeVariant === 'emerald' ? 'emerald' : 'cyan'}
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
                <Badge variant={summary.instaFlowBadgeVariant} size="sm">
                  {summary.instaFlowStatus}
                </Badge>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Contract Version:</span>
                <span className="text-slate-200">{summary.instaFlowVersion}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Roundtrip Latency:</span>
                <span className="text-cyan-400 tabular-nums">
                  {summary.instaFlowLatencyMs !== null ? `${summary.instaFlowLatencyMs}ms` : '—'}
                </span>
              </div>
            </div>
          </HudPanel>
        </div>
      </HudReveal>

      {/* Static Architecture Reference Matrix */}
      <HudReveal delayMs={80}>
        <HudPanel
          classification="Static Architecture Reference (Non-Live)"
          tone="neutral"
          title={
            <div className="flex items-center gap-2 text-slate-100">
              <Layers className="w-4 h-4 text-cyan-400" />
              <span>INFLOURA Architecture &amp; Provider Reference</span>
            </div>
          }
          subtitle="Static Architecture Reference (Non-Live) — documented subsystem inventory, not live runtime telemetry"
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs divide-y divide-slate-800">
              <thead className="text-[10px] uppercase text-slate-400 font-semibold bg-slate-950/90">
                <tr>
                  <th className="px-4 py-2.5">Engine / Subsystem</th>
                  <th className="px-4 py-2.5">Architectural Component</th>
                  <th className="px-4 py-2.5">Configured Provider Options</th>
                  <th className="px-4 py-2.5 text-right">Classification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 text-slate-300">
                {STATIC_ARCHITECTURE_SUBSYSTEMS.map((row) => (
                  <tr key={row.subsystem}>
                    <td className="px-4 py-3 font-semibold text-slate-100">{row.subsystem}</td>
                    <td className="px-4 py-3">{row.implementation}</td>
                    <td className="px-4 py-3 text-slate-400">{row.providerSelection}</td>
                    <td className="px-4 py-3 text-right">
                      <Badge variant="slate" size="sm">
                        REFERENCE
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </HudPanel>
      </HudReveal>
    </div>
  );
};
