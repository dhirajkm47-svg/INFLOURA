import React, { useMemo } from 'react';
import {
  Activity,
  ArrowRight,
  BarChart2,
  Brain,
  CheckCircle2,
  Clock,
  Cpu,
  Plus,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Target,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  ORDERED_CYCLE_STAGES,
  type ApprovalRequest,
  type CycleStageType,
  type MarketingCycle,
  type MarketingOpportunity,
  type TrendRecord,
} from '@infloura/schemas';
import type { InstaFlowMetricEntry, InstaFlowMetricsResponse } from '../../api/intelligence.js';
import type { ApiHealthState, NavTab } from '../layout/Navbar.js';
import { Badge, getStatusBadgeVariant } from '../common/Badge.js';
import { Button } from '../common/Button.js';
import { HudPanel } from '../hud/HudPanel.js';
import { HudReveal, HudSignalDot } from '../hud/MotionPrimitive.js';
import { StatusStateBanner } from '../hud/StatusStateBanner.js';
import { AiBrainVisualizer } from '../intelligence/AiBrainVisualizer.js';
import { OrbitalCommandStage } from '../orbital/OrbitalCommandStage.js';

export type OverviewSectionStatus = 'loading' | 'ready' | 'empty' | 'unavailable';

export interface CommandOverviewSummary {
  readonly activeCycle: MarketingCycle | null;
  readonly cyclesStatus: OverviewSectionStatus;
  readonly totalCyclesCount: number;
  readonly runningCyclesCount: number;
  readonly activeStage: CycleStageType | null;
  readonly activeStageIndex: number | null;
  readonly approvalsStatus: OverviewSectionStatus;
  readonly totalApprovalsCount: number;
  readonly pendingApprovalsCount: number;
  readonly approvedCount: number;
  readonly rejectedOrRevisionCount: number;
  readonly metricsStatus: OverviewSectionStatus;
  readonly metricsObservations: readonly InstaFlowMetricEntry[];
}

export interface CommandOverviewDeckProps {
  readonly cycles?: readonly MarketingCycle[] | null | undefined;
  readonly cyclesError?: string | null | undefined;
  readonly approvals?: readonly ApprovalRequest[] | null | undefined;
  readonly approvalsError?: string | null | undefined;
  readonly metricsResponse?: InstaFlowMetricsResponse | null | undefined;
  readonly metricsError?: string | null | undefined;
  readonly trends?: readonly TrendRecord[] | null | undefined;
  readonly trendsError?: string | null | undefined;
  readonly opportunities?: readonly MarketingOpportunity[] | null | undefined;
  readonly opportunitiesError?: string | null | undefined;
  readonly apiHealthState?: ApiHealthState | null | undefined;
  readonly isLoading?: boolean | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onOpenNewRunModal?: (() => void) | undefined;
  readonly onSelectTab?: ((tab: NavTab) => void) | undefined;
}

const ACTIVE_PRIORITY_STATES = new Set<string>([
  'RUNNING',
  'WAITING_FOR_APPROVAL',
  'WAITING_FOR_DEPENDENCY',
  'CREATED',
  'FAILED',
]);

const STAGE_SHORT_LABELS: Record<CycleStageType, string> = {
  RESEARCH: 'Research',
  TREND_ANALYSIS: 'Trends',
  OPPORTUNITY_ANALYSIS: 'Opportunity',
  CONTENT_STRATEGY: 'Strategy',
  CONTENT_GENERATION: 'Synthesis',
  VALIDATION: 'Validation',
  HUMAN_APPROVAL: 'Approval',
  EXECUTION: 'Dispatch',
  MEASUREMENT: 'Metrics',
  LEARNING: 'Learning',
  OPTIMIZATION: 'Optimize',
};

function resolveMetricNumericValue(entry: InstaFlowMetricEntry): number | null {
  if (typeof entry.value === 'number' && Number.isFinite(entry.value)) return entry.value;
  if (typeof entry.metricValue === 'number' && Number.isFinite(entry.metricValue)) return entry.metricValue;
  return null;
}

export interface PartitionedTelemetryMetrics {
  readonly countMetrics: readonly InstaFlowMetricEntry[];
  readonly monetaryMetrics: readonly InstaFlowMetricEntry[];
  readonly otherMetrics: readonly InstaFlowMetricEntry[];
}

export function partitionMetricsByUnit(
  metrics: readonly InstaFlowMetricEntry[] | undefined | null
): PartitionedTelemetryMetrics {
  if (!Array.isArray(metrics)) {
    return { countMetrics: [], monetaryMetrics: [], otherMetrics: [] };
  }
  const countMetrics: InstaFlowMetricEntry[] = [];
  const monetaryMetrics: InstaFlowMetricEntry[] = [];
  const otherMetrics: InstaFlowMetricEntry[] = [];

  for (const entry of metrics) {
    const unit = typeof entry.unit === 'string' ? entry.unit.trim().toUpperCase() : '';
    if (unit === 'COUNT') {
      countMetrics.push(entry);
    } else if (
      unit === 'INR' ||
      unit === 'USD' ||
      unit === 'CURRENCY' ||
      unit.startsWith('CURRENCY_')
    ) {
      monetaryMetrics.push(entry);
    } else {
      otherMetrics.push(entry);
    }
  }

  return { countMetrics, monetaryMetrics, otherMetrics };
}

export interface CountBarPoint {
  readonly metricName: string;
  readonly shortLabel: string;
  readonly value: number;
  readonly ratioPct: number;
}

export function buildCountBarSeries(
  countMetrics: readonly InstaFlowMetricEntry[]
): { readonly maxCount: number; readonly bars: readonly CountBarPoint[] } {
  const numericEntries = countMetrics
    .map((m) => ({ entry: m, value: resolveMetricNumericValue(m) }))
    .filter((item): item is { entry: InstaFlowMetricEntry; value: number } => item.value !== null);

  if (numericEntries.length === 0) {
    return { maxCount: 0, bars: [] };
  }

  const maxCount = Math.max(...numericEntries.map((item) => Math.max(0, item.value)), 1);
  const bars: CountBarPoint[] = numericEntries.slice(0, 6).map(({ entry, value }) => {
    const cleanVal = Math.max(0, value);
    return {
      metricName: entry.metricName,
      shortLabel: entry.metricName.replace(/_/g, ' '),
      value: cleanVal,
      ratioPct: Math.round((cleanVal / maxCount) * 100),
    };
  });

  return { maxCount, bars };
}

/**
 * Pure deterministic reducer transforming parent-supplied API state into overview summaries.
 * Zero fabricated counters: error inputs resolve to 'unavailable' rather than false zero success.
 */
export function deriveCommandOverviewSummary(params: {
  cycles?: readonly MarketingCycle[] | null | undefined;
  cyclesError?: string | null | undefined;
  approvals?: readonly ApprovalRequest[] | null | undefined;
  approvalsError?: string | null | undefined;
  metricsResponse?: InstaFlowMetricsResponse | null | undefined;
  metricsError?: string | null | undefined;
  isLoading?: boolean | undefined;
}): CommandOverviewSummary {
  const safeCycles = Array.isArray(params.cycles)
    ? params.cycles.filter((c): c is MarketingCycle => Boolean(c && typeof c.state === 'string'))
    : [];
  const cyclesStatus: OverviewSectionStatus = params.cyclesError
    ? 'unavailable'
    : safeCycles.length > 0
      ? 'ready'
      : params.isLoading && !Array.isArray(params.cycles)
        ? 'loading'
        : 'empty';

  const prioritized =
    safeCycles.find((c) => ACTIVE_PRIORITY_STATES.has(c.state)) ?? safeCycles[0] ?? null;
  const activeStageIndex =
    prioritized && ORDERED_CYCLE_STAGES.includes(prioritized.currentStage)
      ? ORDERED_CYCLE_STAGES.indexOf(prioritized.currentStage)
      : null;

  const safeApprovals = Array.isArray(params.approvals)
    ? params.approvals.filter((a): a is ApprovalRequest => Boolean(a && typeof a.status === 'string'))
    : [];
  const approvalsStatus: OverviewSectionStatus = params.approvalsError
    ? 'unavailable'
    : safeApprovals.length > 0
      ? 'ready'
      : params.isLoading && !Array.isArray(params.approvals)
        ? 'loading'
        : 'empty';

  let pendingApprovalsCount = 0;
  let approvedCount = 0;
  let rejectedOrRevisionCount = 0;
  for (const req of safeApprovals) {
    if (req.status === 'PENDING') pendingApprovalsCount++;
    else if (req.status === 'APPROVED') approvedCount++;
    else if (req.status === 'REJECTED' || req.status === 'REVISION_REQUESTED') {
      rejectedOrRevisionCount++;
    }
  }

  const rawMetrics = Array.isArray(params.metricsResponse?.metrics)
    ? params.metricsResponse.metrics
    : [];
  const metricsStatus: OverviewSectionStatus = params.metricsError
    ? 'unavailable'
    : rawMetrics.length > 0
      ? 'ready'
      : params.isLoading && !params.metricsResponse
        ? 'loading'
        : 'empty';

  return {
    activeCycle: prioritized,
    cyclesStatus,
    totalCyclesCount: safeCycles.length,
    runningCyclesCount: safeCycles.filter((c) => c.state === 'RUNNING' || c.state === 'CREATED').length,
    activeStage: activeStageIndex !== null && prioritized ? prioritized.currentStage : null,
    activeStageIndex,
    approvalsStatus,
    totalApprovalsCount: safeApprovals.length,
    pendingApprovalsCount,
    approvedCount,
    rejectedOrRevisionCount,
    metricsStatus,
    metricsObservations: rawMetrics.slice(0, 4),
  };
}

/**
 * Pure presentational Command Center Overview Deck (prop-driven, zero internal polling or mutations).
 */
export const CommandOverviewDeck: React.FC<CommandOverviewDeckProps> = ({
  cycles = null,
  cyclesError = null,
  approvals = null,
  approvalsError = null,
  metricsResponse = null,
  metricsError = null,
  trends = null,
  trendsError = null,
  opportunities = null,
  opportunitiesError = null,
  apiHealthState = 'checking',
  isLoading = false,
  isReadOnly = false,
  compact = false,
  className = '',
  onOpenNewRunModal,
  onSelectTab,
}) => {
  const summary = useMemo(
    () =>
      deriveCommandOverviewSummary({
        cycles,
        cyclesError,
        approvals,
        approvalsError,
        metricsResponse,
        metricsError,
        isLoading,
      }),
    [cycles, cyclesError, approvals, approvalsError, metricsResponse, metricsError, isLoading]
  );

  const safeCycles = useMemo(
    () => (Array.isArray(cycles) ? cycles.filter((c): c is MarketingCycle => Boolean(c && c.state)) : []),
    [cycles]
  );
  const completedCyclesCount = useMemo(
    () => safeCycles.filter((c) => c.state === 'COMPLETED').length,
    [safeCycles]
  );
  const failedCyclesCount = useMemo(
    () => safeCycles.filter((c) => c.state === 'FAILED').length,
    [safeCycles]
  );
  const terminalCyclesCount = completedCyclesCount + failedCyclesCount;
  const successRateDisplay =
    summary.cyclesStatus === 'unavailable'
      ? '—'
      : summary.cyclesStatus === 'loading'
        ? '...'
        : terminalCyclesCount > 0
          ? `${Math.round((completedCyclesCount / terminalCyclesCount) * 100)}%`
          : '—';

  const partitionedMetrics = useMemo(
    () => partitionMetricsByUnit(metricsResponse?.metrics),
    [metricsResponse]
  );
  const countBarSeries = useMemo(
    () => buildCountBarSeries(partitionedMetrics.countMetrics),
    [partitionedMetrics.countMetrics]
  );
  const primaryCountMetric = partitionedMetrics.countMetrics[0] ?? summary.metricsObservations[0] ?? null;
  const primaryTelemetryValue = primaryCountMetric
    ? resolveMetricNumericValue(primaryCountMetric)
    : null;
  const primaryMonetaryMetric = partitionedMetrics.monetaryMetrics[0] ?? null;
  const primaryMonetaryValue = primaryMonetaryMetric
    ? resolveMetricNumericValue(primaryMonetaryMetric)
    : null;

  const topTrend = trends?.[0] ?? null;
  const topOpportunity = opportunities?.[0] ?? null;
  const signalsError = trendsError ?? opportunitiesError ?? null;
  const safeApprovals = useMemo(
    () => (Array.isArray(approvals) ? approvals : []),
    [approvals]
  );

  const pipelineReadinessPct =
    summary.totalApprovalsCount > 0
      ? Math.round((summary.approvedCount / summary.totalApprovalsCount) * 100)
      : 0;

  const isMockTelemetry =
    typeof metricsResponse?.source === 'string' && /mock/i.test(metricsResponse.source);

  return (
    <section
      aria-label="INFLOURA Command Overview Deck"
      className={`space-y-4 ${className}`}
    >
      {/* Row 1: Top Live Metrics Strip (Strictly Real API State) */}
      <HudReveal>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {/* Card 1: Active Campaigns */}
          <div className="hud-glass-card rounded-2xl border border-cyan-500/35 px-4 py-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-slate-300">
                <Rocket className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>Active Campaigns</span>
              </div>
              <div className="mt-1 flex items-baseline gap-2 font-mono">
                <span className="text-2xl font-bold text-slate-100 tabular-nums">
                  {summary.cyclesStatus === 'unavailable'
                    ? '—'
                    : summary.cyclesStatus === 'loading'
                      ? '...'
                      : summary.runningCyclesCount}
                </span>
                <span className="text-[11px] text-cyan-300 truncate">
                  {summary.cyclesStatus === 'unavailable'
                    ? 'Unavailable'
                    : `${summary.totalCyclesCount} total`}
                </span>
              </div>
            </div>
            <Badge variant={summary.runningCyclesCount > 0 ? 'cyan' : 'slate'} size="sm">
              {isReadOnly ? 'READ-ONLY' : 'MOCK GATE'}
            </Badge>
          </div>

          {/* Card 2: Approvals Pending */}
          <div className="hud-glass-card rounded-2xl border border-emerald-500/30 px-4 py-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-slate-300">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Approvals Pending</span>
              </div>
              <div className="mt-1 flex items-baseline gap-2 font-mono">
                <span className="text-2xl font-bold text-slate-100 tabular-nums">
                  {summary.approvalsStatus === 'unavailable'
                    ? '—'
                    : summary.approvalsStatus === 'loading'
                      ? '...'
                      : summary.pendingApprovalsCount}
                </span>
                <span className="text-[11px] text-emerald-300 truncate">
                  {summary.approvalsStatus === 'unavailable'
                    ? 'Queue Error'
                    : `${summary.approvedCount} approved`}
                </span>
              </div>
            </div>
            <Badge variant={summary.pendingApprovalsCount > 0 ? 'amber' : 'emerald'} size="sm">
              HITL GATE
            </Badge>
          </div>

          {/* Card 3: Success Rate */}
          <div className="hud-glass-card rounded-2xl border border-blue-500/35 px-4 py-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-slate-300">
                <BarChart2 className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                <span>Success Rate</span>
              </div>
              <div className="mt-1 flex items-baseline gap-2 font-mono">
                <span className="text-2xl font-bold text-slate-100 tabular-nums">
                  {successRateDisplay}
                </span>
                <span className="text-[11px] text-blue-300 truncate">
                  {terminalCyclesCount > 0
                    ? `${completedCyclesCount}/${terminalCyclesCount} runs`
                    : 'No completed runs'}
                </span>
              </div>
            </div>
            <Badge variant="blue" size="sm">
              VERIFIED
            </Badge>
          </div>

          {/* Card 4: Observed Telemetry / Reach */}
          <div className="hud-glass-card rounded-2xl border border-violet-500/35 px-4 py-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-slate-300">
                <Users className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                <span>Observed Telemetry</span>
              </div>
              <div className="mt-1 flex items-baseline gap-2 font-mono">
                <span className="text-2xl font-bold text-slate-100 tabular-nums">
                  {summary.metricsStatus === 'unavailable'
                    ? '—'
                    : summary.metricsStatus === 'loading'
                      ? '...'
                      : primaryTelemetryValue !== null
                        ? primaryTelemetryValue.toLocaleString()
                        : '0'}
                </span>
                <span className="text-[11px] text-violet-300 truncate">
                  {primaryCountMetric?.metricName ?? 'Window 24h'}
                </span>
              </div>
            </div>
            <Badge variant="violet" size="sm">
              {isMockTelemetry ? 'MOCK API' : '24H WINDOW'}
            </Badge>
          </div>
        </div>
      </HudReveal>

      {/* Row 2: 3-Column Centerpiece Grid (Growth Overview | Central Holographic Earth | AI Intelligence) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Left Column: Growth Overview */}
        <HudReveal className="lg:col-span-4 flex">
          <HudPanel
            classification="GROWTH OVERVIEW"
            title={
              <span className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-cyan-400" />
                <span>Telemetry Performance</span>
              </span>
            }
            headerAction={
              <Badge variant={isMockTelemetry ? 'violet' : 'cyan'} size="sm">
                {isMockTelemetry ? 'MOCK WINDOW' : '24H UTC'}
              </Badge>
            }
            tone={summary.metricsStatus === 'unavailable' ? 'rose' : 'cyan'}
            className="w-full flex flex-col justify-between"
            bodyClassName="flex-1 flex flex-col justify-between space-y-3"
          >
            {metricsError ? (
              <StatusStateBanner
                variant="error"
                title="Metrics Boundary Unavailable"
                message={metricsError}
              />
            ) : summary.metricsStatus === 'loading' ? (
              <StatusStateBanner
                variant="loading"
                title="Synchronizing Observed Telemetry..."
                message="Fetching InstaFlow metrics observations from /v1/instaflow/metrics."
              />
            ) : summary.metricsStatus === 'empty' ? (
              <StatusStateBanner
                variant="empty"
                title="NO OBSERVATIONS"
                message="No live telemetry observations recorded in current API window."
              />
            ) : (
              <>
                {/* Unit-pure COUNT funnel bar chart (monetary INR strictly excluded from COUNT Y-axis) */}
                <div className="rounded-xl border border-cyan-500/20 bg-slate-950/80 p-3 space-y-2">
                  <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-400">
                    <span>Funnel Counts (Unit: COUNT)</span>
                    <span className="text-cyan-300 tabular-nums">
                      Scale: 0–{countBarSeries.maxCount.toLocaleString()}
                    </span>
                  </div>

                  {countBarSeries.bars.length > 0 ? (
                    <svg
                      viewBox="0 0 300 92"
                      className="w-full h-24 overflow-visible"
                      role="img"
                      aria-label="Growth Overview count funnel chart"
                    >
                      <defs>
                        <linearGradient id="countBarGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.95" />
                          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.45" />
                        </linearGradient>
                      </defs>
                      <line x1="6" y1="74" x2="294" y2="74" stroke="rgba(51,65,85,0.7)" strokeWidth="1" />
                      {countBarSeries.bars.map((bar, idx) => {
                        const slotW = 288 / Math.max(countBarSeries.bars.length, 1);
                        const barW = Math.min(34, Math.max(16, slotW * 0.56));
                        const x = 6 + idx * slotW + (slotW - barW) / 2;
                        const barH = Math.max(4, Math.round((bar.ratioPct / 100) * 56));
                        const y = 74 - barH;
                        return (
                          <g key={bar.metricName}>
                            <rect
                              x={x}
                              y={y}
                              width={barW}
                              height={barH}
                              rx="4"
                              fill="url(#countBarGrad)"
                            />
                            <text
                              x={x + barW / 2}
                              y={Math.max(10, y - 4)}
                              textAnchor="middle"
                              fill="#67e8f9"
                              fontSize="9"
                              fontFamily="monospace"
                            >
                              {bar.value.toLocaleString()}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  ) : (
                    <div className="py-4 text-center text-[11px] font-mono text-slate-400">
                      No COUNT-unit metrics available for scaled comparison.
                    </div>
                  )}
                </div>

                {/* Count Metric Cards (unit: COUNT) */}
                <div className="grid grid-cols-2 gap-2 font-mono">
                  {(partitionedMetrics.countMetrics.length > 0
                    ? partitionedMetrics.countMetrics
                    : summary.metricsObservations
                  )
                    .slice(0, 4)
                    .map((m, i) => {
                      const displayValue = resolveMetricNumericValue(m);
                      return (
                        <div key={`${m.metricName}-${i}`} className="p-2.5 rounded-xl bg-slate-950/90 border border-slate-800/90">
                          <div className="text-[10px] uppercase text-slate-400 truncate">{m.metricName}</div>
                          <div className="text-sm font-bold text-cyan-300 tabular-nums mt-0.5">
                            {displayValue !== null ? displayValue.toLocaleString() : '—'}
                            <span className="text-[10px] text-slate-500 ml-1">{m.unit}</span>
                          </div>
                        </div>
                      );
                    })}
                </div>

                {/* Separated Monetary Revenue Card (INR kept strictly distinct from COUNT chart scale) */}
                {primaryMonetaryMetric && (
                  <div className="rounded-xl border border-violet-500/35 bg-gradient-to-r from-slate-950/90 to-violet-950/40 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 font-mono">
                    <div className="min-w-0 flex-1 basis-[170px]">
                      <div className="text-[10px] uppercase tracking-wider text-violet-300 leading-snug break-words">
                        <span className="font-semibold text-violet-200">{primaryMonetaryMetric.metricName}</span>{' '}
                        <span className="text-violet-300/90">(Monetary • Separate Scale)</span>
                      </div>
                      <div className="text-[10px] text-slate-400">
                        Unit: {primaryMonetaryMetric.unit}
                      </div>
                    </div>
                    <div className="text-base font-bold text-violet-200 tabular-nums shrink-0">
                      {primaryMonetaryMetric.unit.toUpperCase().includes('INR') ? '₹' : ''}
                      {primaryMonetaryValue !== null ? primaryMonetaryValue.toLocaleString() : '—'}{' '}
                      <span className="text-[10px] text-violet-400">
                        {primaryMonetaryMetric.unit.toUpperCase() === 'CURRENCY_INR'
                          ? 'INR'
                          : primaryMonetaryMetric.unit}
                      </span>
                    </div>
                  </div>
                )}
              </>
            )}
          </HudPanel>
        </HudReveal>

        {/* Centerpiece: Large 3D Holographic Earth */}
        <HudReveal delayMs={40} className="lg:col-span-4 flex">
          <HudPanel
            classification="GLOBAL CHANNEL TOPOLOGY • ILLUSTRATIVE"
            tone="cyan"
            className="w-full flex flex-col justify-between"
            bodyClassName="flex-1 flex flex-col"
            noPadding
          >
            <OrbitalCommandStage compact={compact} className="border-0 rounded-none flex-1" />
          </HudPanel>
        </HudReveal>

        {/* Right Column: AI Intelligence (Trends, Opportunities & Orchestration Core) */}
        <HudReveal delayMs={80} className="lg:col-span-4 flex">
          <HudPanel
            classification="AI INTELLIGENCE ENGINE"
            title={
              <span className="flex items-center gap-2">
                <HudSignalDot
                  tone={apiHealthState === 'offline' ? 'rose' : 'cyan'}
                  pulse={summary.runningCyclesCount > 0}
                />
                <span>AI Intelligence</span>
              </span>
            }
            headerAction={
              <button
                type="button"
                onClick={() => onSelectTab?.('intelligence')}
                className="inline-flex items-center gap-1 text-[11px] font-mono text-cyan-300 hover:text-cyan-100 transition-colors"
              >
                <span>View Details</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            }
            tone={summary.pendingApprovalsCount > 0 ? 'amber' : 'cyan'}
            className="w-full flex flex-col justify-between"
            bodyClassName="space-y-3 flex-1 flex flex-col justify-between"
          >
            <div className="space-y-3">
              {/* Persisted Market Trends & Opportunities Card */}
              <div className="rounded-xl border border-violet-500/30 bg-slate-950/80 p-3 space-y-2">
                <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-widest text-violet-300">
                  <span className="flex items-center gap-1.5">
                    <Target className="w-3.5 h-3.5 text-cyan-300" />
                    <span>Market Trends &amp; Opportunities</span>
                  </span>
                  <span className="text-slate-400 tabular-nums">
                    {(trends?.length ?? 0) + (opportunities?.length ?? 0)} signals
                  </span>
                </div>

                {signalsError ? (
                  <p className="text-[11px] font-mono text-rose-300 truncate">{signalsError}</p>
                ) : topTrend || topOpportunity ? (
                  <div className="space-y-1.5 text-xs font-mono">
                    {topTrend && (
                      <div className="rounded-lg border border-cyan-500/20 bg-slate-900/80 px-2.5 py-2">
                        <div className="text-[10px] text-amber-300 uppercase">Trending Signal</div>
                        <div className="font-semibold text-slate-100 truncate">{topTrend.topic}</div>
                      </div>
                    )}
                    {topOpportunity && (
                      <div className="rounded-lg border border-violet-500/20 bg-slate-900/80 px-2.5 py-2">
                        <div className="text-[10px] text-emerald-300 uppercase">Top Opportunity</div>
                        <div className="font-semibold text-slate-100 truncate">{topOpportunity.title}</div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] font-mono text-slate-400">
                    Intelligence standby — launch a marketing cycle to ingest live trends and opportunities.
                  </p>
                )}
              </div>

              <AiBrainVisualizer
                activeCycle={summary.activeCycle}
                pendingApprovalsCount={summary.pendingApprovalsCount}
                apiHealthState={apiHealthState}
                compact
              />
            </div>
          </HudPanel>
        </HudReveal>
      </div>

      {/* Row 3: Bottom 3-Column Operational Bento (Content Pipeline | Approval Center | Execution Monitor) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Bottom Left: Content Pipeline */}
        <HudReveal delayMs={100} className="lg:col-span-4 flex">
          <HudPanel
            classification="CONTENT PIPELINE"
            title={
              <span className="flex items-center gap-2">
                <Brain className="w-4 h-4 text-violet-400" />
                <span>Content Readiness</span>
              </span>
            }
            headerAction={
              <button
                type="button"
                onClick={() => onSelectTab?.('approvals')}
                className="inline-flex items-center gap-1 text-[11px] font-mono text-cyan-300 hover:text-cyan-100 transition-colors"
              >
                <span>View All</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            }
            tone="cyan"
            className="w-full flex flex-col justify-between"
          >
            <div className="flex items-center gap-4">
              {/* Circular SVG Progress Ring computed strictly from persisted approvals */}
              <div className="relative w-20 h-20 shrink-0 flex items-center justify-center">
                <svg viewBox="0 0 80 80" className="w-20 h-20 -rotate-90" aria-hidden="true">
                  <circle cx="40" cy="40" r="32" fill="none" stroke="rgba(51,65,85,0.55)" strokeWidth="7" />
                  <circle
                    cx="40"
                    cy="40"
                    r="32"
                    fill="none"
                    stroke="#10b981"
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={`${Math.round((pipelineReadinessPct / 100) * 201)} 201`}
                  />
                </svg>
                <span className="absolute font-mono text-sm font-bold text-slate-100 tabular-nums">
                  {pipelineReadinessPct}%
                </span>
              </div>

              <div className="min-w-0 flex-1 space-y-2 font-mono text-xs">
                <div className="text-slate-200 font-semibold">
                  {summary.approvedCount} Approved / {summary.totalApprovalsCount} Queued
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  {summary.totalApprovalsCount === 0
                    ? 'Awaiting Stage 5–7 generated drafts.'
                    : `${summary.pendingApprovalsCount} pending HITL verification.`}
                </p>
                <div className="flex items-center gap-1.5 text-[10px] text-amber-300/90">
                  <ShieldAlert className="w-3 h-3 shrink-0" />
                  <span>Execution Safety: MOCK</span>
                </div>
              </div>
            </div>
          </HudPanel>
        </HudReveal>

        {/* Bottom Center: Approval Center */}
        <HudReveal delayMs={120} className="lg:col-span-4 flex">
          <HudPanel
            classification="HITL APPROVAL QUEUE SUMMARY"
            title={
              <span className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-amber-400" />
                <span>Approval Center</span>
              </span>
            }
            headerAction={
              <button
                type="button"
                onClick={() => onSelectTab?.('approvals')}
                className="inline-flex items-center gap-1 text-[11px] font-mono text-cyan-300 hover:text-cyan-100 transition-colors"
              >
                <span>View All</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            }
            tone={
              summary.approvalsStatus === 'unavailable'
                ? 'rose'
                : summary.approvalsStatus === 'loading'
                  ? 'cyan'
                  : summary.pendingApprovalsCount > 0
                    ? 'amber'
                    : 'emerald'
            }
            className="w-full"
          >
            {approvalsError ? (
              <StatusStateBanner
                variant="error"
                title="Approval Queue Unavailable"
                message={approvalsError}
              />
            ) : summary.approvalsStatus === 'loading' ? (
              <StatusStateBanner
                variant="loading"
                title="Synchronizing Approval Queue..."
                message="Fetching HITL approval request status from /v1/approvals."
              />
            ) : summary.approvalsStatus === 'empty' ? (
              <StatusStateBanner
                variant="empty"
                title="No Approval Requests Recorded"
                message="Drafts reaching Stage 7 will queue here for cryptographic payload-hash verification."
              />
            ) : (
              <div className="space-y-2 font-mono">
                {safeApprovals.slice(0, 3).map((req) => {
                  const payload = req.payload as Record<string, unknown> | undefined;
                  const titleText =
                    typeof payload?.hookText === 'string' && payload.hookText
                      ? payload.hookText
                      : typeof payload?.title === 'string' && payload.title
                        ? payload.title
                        : req.actionType;
                  const platformLabel =
                    typeof payload?.platform === 'string' ? payload.platform : 'DRAFT';
                  return (
                    <div
                      key={req.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/85 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="text-slate-100 font-semibold truncate">{titleText}</div>
                        <div className="text-[10px] text-slate-400">{platformLabel}</div>
                      </div>
                      <Badge variant={getStatusBadgeVariant(req.status)} size="sm">
                        {req.status}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </HudPanel>
        </HudReveal>

        {/* Bottom Right: Execution Monitor */}
        <HudReveal delayMs={140} className="lg:col-span-4 flex">
          <HudPanel
            classification="EXECUTION MONITOR"
            title={
              <span className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-cyan-400" />
                <span>Execution Monitor</span>
              </span>
            }
            headerAction={
              summary.activeCycle ? (
                <Badge variant={summary.activeCycle.state === 'FAILED' ? 'rose' : 'cyan'} size="sm">
                  {summary.activeCycle.state}
                </Badge>
              ) : (
                <Badge variant={summary.cyclesStatus === 'loading' ? 'cyan' : 'slate'} size="sm">
                  {summary.cyclesStatus === 'unavailable'
                    ? 'UNAVAILABLE'
                    : summary.cyclesStatus === 'loading'
                      ? 'SYNCHRONIZING'
                      : 'NO ACTIVE CYCLE'}
                </Badge>
              )
            }
            tone={summary.cyclesStatus === 'unavailable' ? 'rose' : 'cyan'}
            className="w-full flex flex-col justify-between"
            bodyClassName="space-y-3 flex-1 flex flex-col justify-between"
          >
            {cyclesError ? (
              <StatusStateBanner
                variant="error"
                title="Cycle Telemetry Unavailable"
                message={cyclesError}
              />
            ) : summary.cyclesStatus === 'loading' ? (
              <StatusStateBanner
                variant="loading"
                title="Synchronizing Pipeline Telemetry..."
                message="Fetching persisted MarketingCycle checkpoints from /v1/cycles."
              />
            ) : safeCycles.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/60 p-3 text-xs font-mono text-slate-400">
                <div className="text-slate-200 font-semibold">System Idle — 0 Active Cycles</div>
                <p className="text-[11px] mt-1">
                  Start an Instagram mock cycle to trace live execution events and stage checkpoints.
                </p>
              </div>
            ) : (
              <div className="space-y-1.5 font-mono text-[11px]">
                {safeCycles.slice(0, 3).map((cyc) => (
                  <div
                    key={cyc.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-slate-950/85 px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <Clock className="w-3 h-3 text-cyan-400 shrink-0" />
                      <span className="truncate text-slate-200">
                        {cyc.scope?.channel || 'ALL'} • {STAGE_SHORT_LABELS[cyc.currentStage] ?? cyc.currentStage}
                      </span>
                    </div>
                    <Badge variant={getStatusBadgeVariant(cyc.state)} size="sm">
                      {cyc.state}
                    </Badge>
                  </div>
                ))}
              </div>
            )}

            {/* Real Action Controls delegating strictly to parent callbacks */}
            <div className="pt-2 border-t border-cyan-500/15 flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={isReadOnly}
                title={isReadOnly ? 'Disabled in Read-Only Demo Mode' : undefined}
                leftIcon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => onOpenNewRunModal?.()}
              >
                Launch Cycle
              </Button>
              <Button
                variant={summary.pendingApprovalsCount > 0 ? 'secondary' : 'outline'}
                size="sm"
                leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                onClick={() => onSelectTab?.('approvals')}
              >
                Review Pending Approvals ({summary.pendingApprovalsCount})
              </Button>
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<Cpu className="w-3.5 h-3.5" />}
                onClick={() => onSelectTab?.('system')}
              >
                Inspect System
              </Button>
            </div>
          </HudPanel>
        </HudReveal>
      </div>

      {/* Pipeline 11-Stage Checkpoint Strip (Preserves detailed checkpoint observability) */}
      <HudReveal delayMs={150}>
        <HudPanel
          classification="PIPELINE STAGE CHECKPOINT STRIP"
          title={
            <span className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              <span>11-Stage Autonomous Sequence</span>
            </span>
          }
          tone={summary.cyclesStatus === 'unavailable' ? 'rose' : 'cyan'}
        >
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-11 gap-2">
            {ORDERED_CYCLE_STAGES.map((stage, idx) => {
              const isCompleted =
                summary.activeCycle?.state === 'COMPLETED' ||
                (summary.activeStageIndex !== null && idx < summary.activeStageIndex);
              const isCurrent =
                summary.activeCycle?.state !== 'COMPLETED' && summary.activeStageIndex === idx;

              return (
                <div
                  key={stage}
                  className={`hud-interactive-tile rounded-lg border px-2 py-2 text-center font-mono ${
                    isCurrent
                      ? 'border-cyan-400/70 bg-cyan-950/50 text-cyan-200'
                      : isCompleted
                        ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-300'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400'
                  }`}
                >
                  <div className="text-[10px] text-slate-500">
                    {String(idx + 1).padStart(2, '0')}
                  </div>
                  <div className="text-[11px] font-semibold truncate">{STAGE_SHORT_LABELS[stage]}</div>
                </div>
              );
            })}
          </div>
        </HudPanel>
      </HudReveal>
    </section>
  );
};
