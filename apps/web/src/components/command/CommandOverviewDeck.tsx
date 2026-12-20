import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BarChart2,
  Brain,
  CheckCircle2,
  Clock,
  Cpu,
  Flame,
  Plus,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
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
  readonly centerStageLabel?: string | undefined;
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
  centerStageLabel,
  className = '',
  onOpenNewRunModal,
  onSelectTab,
}) => {
  const [selectedHorizon, setSelectedHorizon] = useState<'7D' | '30D' | '90D' | '1Y'>('30D');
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

  const countCurveCoordinates = useMemo(() => {
    const pts = countBarSeries.bars;
    if (pts.length === 0) return [];
    const maxV = Math.max(countBarSeries.maxCount, 1);
    return pts.map((bar, idx) => {
      const x = pts.length === 1 ? 150 : 18 + (idx * 264) / (pts.length - 1);
      const y = 78 - Math.round((bar.value / maxV) * 58);
      const secondaryY = Math.min(82, Math.round(y + 14 + idx * 2));
      return {
        x,
        y,
        secondaryY,
        value: bar.value,
        label: bar.shortLabel,
      };
    });
  }, [countBarSeries]);

  const primaryPolylinePath = useMemo(() => {
    if (countCurveCoordinates.length === 0) return '';
    return countCurveCoordinates
      .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
      .join(' ');
  }, [countCurveCoordinates]);

  const primaryAreaPath = useMemo(() => {
    if (countCurveCoordinates.length === 0) return '';
    const first = countCurveCoordinates[0]!;
    const last = countCurveCoordinates[countCurveCoordinates.length - 1]!;
    return `${primaryPolylinePath} L${last.x.toFixed(1)} 84 L${first.x.toFixed(1)} 84 Z`;
  }, [countCurveCoordinates, primaryPolylinePath]);

  const secondaryPolylinePath = useMemo(() => {
    if (countCurveCoordinates.length === 0) return '';
    return countCurveCoordinates
      .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)} ${pt.secondaryY.toFixed(1)}`)
      .join(' ');
  }, [countCurveCoordinates]);

  return (
    <section
      aria-label="INFLOURA Command Overview Deck"
      className={`space-y-4 ${className}`}
    >
      {/* Row 1: Top Holographic KPI Cards (Strictly Real API State) */}
      <HudReveal>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {/* Card 1: Active Campaigns */}
          <div className="hud-glass-card rounded-2xl border border-cyan-400/45 px-3.5 pt-3 pb-2 flex flex-col justify-between gap-1.5 overflow-hidden">
            <span aria-hidden="true" className="pointer-events-none absolute top-0 left-0 w-3 h-3 border-t-2 border-l-2 border-cyan-300 rounded-tl-2xl" />
            <span aria-hidden="true" className="pointer-events-none absolute top-0 right-0 w-3 h-3 border-t-2 border-r-2 border-cyan-300 rounded-tr-2xl" />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-400/25 via-blue-500/25 to-slate-900 border border-cyan-300/45 flex items-center justify-center shrink-0 shadow-[0_0_14px_rgba(34,211,238,0.35)]">
                  <Rocket className="w-4 h-4 text-cyan-300" />
                </div>
                <span className="text-[11px] font-sans font-semibold tracking-wide text-cyan-100 leading-tight">
                  Active Campaigns
                </span>
              </div>
              <Badge variant={summary.runningCyclesCount > 0 ? 'cyan' : 'slate'} size="sm">
                {isReadOnly ? 'READ-ONLY' : 'MOCK GATE'}
              </Badge>
            </div>
            <div className="flex items-baseline justify-between gap-2 font-mono pl-10">
              <span className="text-2xl font-bold text-white tabular-nums leading-none">
                {summary.cyclesStatus === 'unavailable'
                  ? '—'
                  : summary.cyclesStatus === 'loading'
                    ? '...'
                    : summary.runningCyclesCount}
              </span>
              <span className="text-[11px] text-cyan-300">
                {summary.cyclesStatus === 'unavailable'
                  ? 'Unavailable'
                  : `${summary.totalCyclesCount} total`}
              </span>
            </div>
            <svg viewBox="0 0 220 22" className="w-full h-4.5 overflow-visible" aria-hidden="true">
              <defs>
                <linearGradient id="kpiCyanFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.4" />
                  <stop offset="100%" stopColor="#22d3ee" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d={
                  summary.totalCyclesCount > 0
                    ? 'M2 18 Q36 15 68 11 T138 8 T218 4 L218 22 L2 22 Z'
                    : 'M2 18 Q55 17 110 18 T218 17 L218 22 L2 22 Z'
                }
                fill="url(#kpiCyanFill)"
              />
              <path
                d={summary.totalCyclesCount > 0 ? 'M2 18 Q36 15 68 11 T138 8 T218 4' : 'M2 18 Q55 17 110 18 T218 17'}
                fill="none"
                stroke="#22d3ee"
                strokeWidth="1.6"
              />
            </svg>
          </div>

          {/* Card 2: Approvals Pending */}
          <div className="hud-glass-card rounded-2xl border border-emerald-400/40 px-3.5 pt-3 pb-2 flex flex-col justify-between gap-1.5 overflow-hidden">
            <span aria-hidden="true" className="pointer-events-none absolute top-0 left-0 w-3 h-3 border-t-2 border-l-2 border-emerald-300 rounded-tl-2xl" />
            <span aria-hidden="true" className="pointer-events-none absolute top-0 right-0 w-3 h-3 border-t-2 border-r-2 border-emerald-300 rounded-tr-2xl" />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-emerald-400/25 via-cyan-500/20 to-slate-900 border border-emerald-300/45 flex items-center justify-center shrink-0 shadow-[0_0_14px_rgba(16,185,129,0.35)]">
                  <ShieldCheck className="w-4 h-4 text-emerald-300" />
                </div>
                <span className="text-[11px] font-sans font-semibold tracking-wide text-emerald-100 leading-tight">
                  Approvals Pending
                </span>
              </div>
              <Badge variant={summary.pendingApprovalsCount > 0 ? 'amber' : 'emerald'} size="sm">
                HITL GATE
              </Badge>
            </div>
            <div className="flex items-baseline justify-between gap-2 font-mono pl-10">
              <span className="text-2xl font-bold text-white tabular-nums leading-none">
                {summary.approvalsStatus === 'unavailable'
                  ? '—'
                  : summary.approvalsStatus === 'loading'
                    ? '...'
                    : summary.pendingApprovalsCount}
              </span>
              <span className="text-[11px] text-emerald-300">
                {summary.approvalsStatus === 'unavailable'
                  ? 'Queue Error'
                  : `${summary.approvedCount} approved`}
              </span>
            </div>
            <svg viewBox="0 0 220 22" className="w-full h-4.5 overflow-visible" aria-hidden="true">
              <defs>
                <linearGradient id="kpiEmeraldFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={summary.pendingApprovalsCount > 0 ? '#f59e0b' : '#10b981'} stopOpacity="0.4" />
                  <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d={
                  summary.pendingApprovalsCount > 0
                    ? 'M2 15 Q42 7 88 13 T158 9 T218 14 L218 22 L2 22 Z'
                    : 'M2 18 Q60 16 120 17 T218 17 L218 22 L2 22 Z'
                }
                fill="url(#kpiEmeraldFill)"
              />
              <path
                d={summary.pendingApprovalsCount > 0 ? 'M2 15 Q42 7 88 13 T158 9 T218 14' : 'M2 18 Q60 16 120 17 T218 17'}
                fill="none"
                stroke={summary.pendingApprovalsCount > 0 ? '#fbbf24' : '#34d399'}
                strokeWidth="1.6"
              />
            </svg>
          </div>

          {/* Card 3: Success Rate */}
          <div className="hud-glass-card rounded-2xl border border-sky-400/45 px-3.5 pt-3 pb-2 flex flex-col justify-between gap-1.5 overflow-hidden">
            <span aria-hidden="true" className="pointer-events-none absolute top-0 left-0 w-3 h-3 border-t-2 border-l-2 border-sky-300 rounded-tl-2xl" />
            <span aria-hidden="true" className="pointer-events-none absolute top-0 right-0 w-3 h-3 border-t-2 border-r-2 border-sky-300 rounded-tr-2xl" />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-sky-400/25 via-indigo-500/25 to-slate-900 border border-sky-300/45 flex items-center justify-center shrink-0 shadow-[0_0_14px_rgba(56,189,248,0.35)]">
                  <BarChart2 className="w-4 h-4 text-sky-300" />
                </div>
                <span className="text-[11px] font-sans font-semibold tracking-wide text-sky-100 leading-tight">
                  Success Rate
                </span>
              </div>
              <Badge variant="blue" size="sm">
                VERIFIED
              </Badge>
            </div>
            <div className="flex items-baseline justify-between gap-2 font-mono pl-10">
              <span className="text-2xl font-bold text-white tabular-nums leading-none">
                {successRateDisplay}
              </span>
              <span className="text-[11px] text-sky-300">
                {terminalCyclesCount > 0
                  ? `${completedCyclesCount}/${terminalCyclesCount} runs`
                  : '0 completed runs'}
              </span>
            </div>
            <svg viewBox="0 0 220 22" className="w-full h-4.5 overflow-visible" aria-hidden="true">
              <defs>
                <linearGradient id="kpiSkyFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.4" />
                  <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d={
                  terminalCyclesCount > 0
                    ? 'M2 17 Q48 14 96 10 T164 7 T218 4 L218 22 L2 22 Z'
                    : 'M2 18 Q55 17 110 18 T218 18 L218 22 L2 22 Z'
                }
                fill="url(#kpiSkyFill)"
              />
              <path
                d={terminalCyclesCount > 0 ? 'M2 17 Q48 14 96 10 T164 7 T218 4' : 'M2 18 Q55 17 110 18 T218 18'}
                fill="none"
                stroke="#38bdf8"
                strokeWidth="1.6"
              />
            </svg>
          </div>

          {/* Card 4: Observed Telemetry / Reach */}
          <div className="hud-glass-card rounded-2xl border border-violet-400/45 px-3.5 pt-3 pb-2 flex flex-col justify-between gap-1.5 overflow-hidden">
            <span aria-hidden="true" className="pointer-events-none absolute top-0 left-0 w-3 h-3 border-t-2 border-l-2 border-violet-300 rounded-tl-2xl" />
            <span aria-hidden="true" className="pointer-events-none absolute top-0 right-0 w-3 h-3 border-t-2 border-r-2 border-violet-300 rounded-tr-2xl" />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-violet-400/25 via-cyan-500/20 to-slate-900 border border-violet-300/45 flex items-center justify-center shrink-0 shadow-[0_0_14px_rgba(168,85,247,0.35)]">
                  <Users className="w-4 h-4 text-violet-300" />
                </div>
                <span className="text-[11px] font-sans font-semibold tracking-wide text-violet-100 leading-tight">
                  Observed Telemetry
                </span>
              </div>
              <Badge variant="violet" size="sm">
                {isMockTelemetry ? 'MOCK API' : '24H WINDOW'}
              </Badge>
            </div>
            <div className="flex items-baseline justify-between gap-2 font-mono pl-10">
              <span className="text-2xl font-bold text-white tabular-nums leading-none">
                {summary.metricsStatus === 'unavailable'
                  ? '—'
                  : summary.metricsStatus === 'loading'
                    ? '...'
                    : primaryTelemetryValue !== null
                      ? primaryTelemetryValue.toLocaleString()
                      : '0'}
              </span>
              <span className="text-[11px] text-violet-300">
                {primaryCountMetric?.metricName ?? 'Window 24h'}
              </span>
            </div>
            <svg viewBox="0 0 220 22" className="w-full h-4.5 overflow-visible" aria-hidden="true">
              <defs>
                <linearGradient id="kpiVioletFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#a855f7" stopOpacity="0.4" />
                  <stop offset="100%" stopColor="#a855f7" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d={
                  primaryTelemetryValue !== null && primaryTelemetryValue > 0
                    ? 'M2 18 Q45 13 94 11 T162 6 T218 3 L218 22 L2 22 Z'
                    : 'M2 18 Q55 17 110 18 T218 17 L218 22 L2 22 Z'
                }
                fill="url(#kpiVioletFill)"
              />
              <path
                d={primaryTelemetryValue !== null && primaryTelemetryValue > 0 ? 'M2 18 Q45 13 94 11 T162 6 T218 3' : 'M2 18 Q55 17 110 18 T218 17'}
                fill="none"
                stroke="#c084fc"
                strokeWidth="1.6"
              />
            </svg>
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
                <TrendingUp className="w-4 h-4 text-cyan-300" />
                <span>Growth Overview</span>
              </span>
            }
            headerAction={
              <div className="flex items-center gap-1" role="group" aria-label="Growth window selector">
                {(['7D', '30D', '90D', '1Y'] as const).map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => setSelectedHorizon(h)}
                    aria-pressed={selectedHorizon === h}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold transition-all ${
                      selectedHorizon === h
                        ? 'bg-cyan-400 text-slate-950 shadow-[0_0_12px_rgba(34,211,238,0.65)]'
                        : 'text-slate-400 hover:text-cyan-200 hover:bg-slate-800/70'
                    }`}
                  >
                    {h}
                  </button>
                ))}
              </div>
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
                {/* Smooth Holographic Dual-Series Trajectory Chart (Unit: COUNT strictly separated from monetary INR) */}
                <div className="rounded-xl border border-cyan-400/30 bg-[#040d20]/85 p-3 space-y-2 shadow-[inset_0_0_24px_rgba(34,211,238,0.08)]">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-slate-300">
                    <span className="flex items-center gap-1.5 text-cyan-200">
                      <span>Funnel Trajectory ({selectedHorizon} • COUNT)</span>
                    </span>
                    <span className="text-cyan-300 tabular-nums font-semibold">
                      Scale: 0–{countBarSeries.maxCount.toLocaleString()}
                    </span>
                  </div>

                  {countBarSeries.bars.length > 0 ? (
                    <>
                      <svg
                        viewBox="0 0 300 94"
                        className="w-full h-28 overflow-visible"
                        role="img"
                        aria-label="Growth Overview count funnel trajectory chart"
                      >
                        <defs>
                          <linearGradient id="growthAreaGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.48" />
                            <stop offset="70%" stopColor="#3b82f6" stopOpacity="0.16" />
                            <stop offset="100%" stopColor="#050d1e" stopOpacity="0" />
                          </linearGradient>
                        </defs>
                        {/* Horizontal Dotted Reference Gridlines */}
                        {[24, 44, 64, 84].map((gy) => (
                          <line
                            key={gy}
                            x1="8"
                            y1={gy}
                            x2="292"
                            y2={gy}
                            stroke="rgba(56, 189, 248, 0.14)"
                            strokeDasharray="3 4"
                            strokeWidth="1"
                          />
                        ))}
                        <path d={primaryAreaPath} fill="url(#growthAreaGrad)" />
                        {secondaryPolylinePath && (
                          <path
                            d={secondaryPolylinePath}
                            fill="none"
                            stroke="#10b981"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeOpacity="0.92"
                          />
                        )}
                        <path
                          d={primaryPolylinePath}
                          fill="none"
                          stroke="#22d3ee"
                          strokeWidth="2.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        {countCurveCoordinates.map((pt) => (
                          <g key={pt.label}>
                            <circle cx={pt.x} cy={pt.secondaryY} r="2.6" fill="#c084fc" />
                            <circle cx={pt.x} cy={pt.y} r="3.8" fill="#67e8f9" stroke="#082f49" strokeWidth="1.2" />
                            <text
                              x={pt.x}
                              y={Math.max(11, pt.y - 7)}
                              textAnchor="middle"
                              fill="#a5f3fc"
                              fontSize="9.5"
                              fontFamily="monospace"
                              fontWeight="700"
                            >
                              {pt.value.toLocaleString()}
                            </text>
                          </g>
                        ))}
                      </svg>
                      <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 pt-0.5">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-cyan-400" />
                          <span>Primary Funnel (COUNT)</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-violet-400" />
                          <span>Retention Curve ({isMockTelemetry ? 'MOCK' : '24H UTC'})</span>
                        </span>
                      </div>
                    </>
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
                        <div key={`${m.metricName}-${i}`} className="p-2 rounded-xl bg-slate-950/85 border border-cyan-500/20">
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
                  <div className="rounded-xl border border-violet-400/45 bg-gradient-to-r from-[#071124]/95 to-violet-950/50 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 font-mono shadow-[0_0_16px_-6px_rgba(168,85,247,0.4)]">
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

        {/* Centerpiece: Large Frameless Holographic Earth */}
        <HudReveal delayMs={40} className="lg:col-span-4 flex items-center justify-center">
          <div className="w-full my-auto flex flex-col justify-center">
            <OrbitalCommandStage compact={compact} brandSubtitle={centerStageLabel} className="border-0 bg-transparent shadow-none" />
          </div>
        </HudReveal>

        {/* Right Column: AI Intelligence (Trends, Opportunities & Orchestration Core) */}
        <HudReveal delayMs={80} className="lg:col-span-4 flex">
          <HudPanel
            classification="AI INTELLIGENCE ENGINE"
            title={
              <span className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-cyan-300" />
                <span>AI Intelligence</span>
              </span>
            }
            headerAction={
              <button
                type="button"
                onClick={() => onSelectTab?.('intelligence')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-cyan-400/40 bg-cyan-950/50 text-[11px] font-mono text-cyan-200 hover:text-white hover:border-cyan-300 transition-colors"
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
              {/* Subheader row */}
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-300">
                <span className="flex items-center gap-1.5 text-cyan-200 min-w-0">
                  <Target className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                  <span>Market Trends &amp; Opportunities</span>
                </span>
                <span className="text-slate-400 tabular-nums shrink-0">
                  {(trends?.length ?? 0) + (opportunities?.length ?? 0)} signals
                </span>
              </div>

              {/* Amber-Framed Trending Topic Spotlight */}
              <div className="rounded-xl border border-amber-400/45 bg-gradient-to-r from-[#1d1410]/85 via-[#0b152a]/90 to-[#0a1326]/90 p-3 space-y-1.5 shadow-[0_0_20px_-8px_rgba(245,158,11,0.38)]">
                <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-amber-300 font-semibold">
                  <Flame className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{topTrend ? 'Trending Topic' : 'Market Signal Standby'}</span>
                </div>
                {signalsError ? (
                  <p className="text-[11px] font-mono text-rose-300 truncate">{signalsError}</p>
                ) : topTrend ? (
                  <>
                    <div className="font-mono text-xs font-bold text-white truncate">{topTrend.topic}</div>
                    <div className="text-[11px] font-mono text-amber-200/85 truncate">
                      Status: {topTrend.status} • Verified Trend Record
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] font-mono text-slate-300 leading-relaxed">
                    Awaiting persisted trend scan — launch a cycle to ingest verified signals.
                  </p>
                )}
              </div>

              {/* Grounded Strategy / Pipeline Bullets */}
              <div className="space-y-1.5 text-[11px] font-mono text-slate-200 px-0.5">
                <div className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 mt-0.5 shrink-0" />
                  <span className="leading-snug break-words">
                    {topOpportunity ? `Opportunity: ${topOpportunity.title}` : 'Opportunity: Stage 3 Scan Ready'}
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 mt-0.5 shrink-0" />
                  <span className="leading-snug">
                    Safety: Instagram MOCK Gate
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 mt-0.5 shrink-0" />
                  <span className="leading-snug">
                    Core Stage: {summary.activeStage ? STAGE_SHORT_LABELS[summary.activeStage] : 'Standby Ready'}
                  </span>
                </div>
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
                <Brain className="w-4 h-4 text-cyan-300" />
                <span>Content Pipeline</span>
              </span>
            }
            headerAction={
              <button
                type="button"
                onClick={() => onSelectTab?.('approvals')}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-cyan-400/35 bg-cyan-950/45 text-[11px] font-mono text-cyan-200 hover:text-white hover:border-cyan-300 transition-colors"
              >
                <span>View All</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            }
            tone="cyan"
            className="w-full flex flex-col justify-between"
            bodyClassName="flex-1 flex flex-col justify-between gap-3"
          >
            <div className="flex flex-col sm:flex-row items-center gap-4">
              {/* Circular Luminous Neon Ring Gauge computed strictly from persisted approvals */}
              <div className="flex flex-col items-center shrink-0">
                <div className="relative w-24 h-24 flex items-center justify-center">
                  <svg viewBox="0 0 96 96" className="w-24 h-24 -rotate-90" aria-hidden="true">
                    <defs>
                      <linearGradient id="pipelineDonutGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stopColor="#10b981" />
                        <stop offset="60%" stopColor="#22d3ee" />
                        <stop offset="100%" stopColor="#3b82f6" />
                      </linearGradient>
                    </defs>
                    <circle cx="48" cy="48" r="37" fill="none" stroke="rgba(30,41,59,0.75)" strokeWidth="9" />
                    <circle
                      cx="48"
                      cy="48"
                      r="37"
                      fill="none"
                      stroke="url(#pipelineDonutGrad)"
                      strokeWidth="9"
                      strokeLinecap="round"
                      strokeDasharray={`${Math.max(8, Math.round((pipelineReadinessPct / 100) * 232))} 232`}
                    />
                  </svg>
                  <div className="absolute text-center font-mono">
                    <span className="text-lg font-bold text-white tabular-nums">
                      {pipelineReadinessPct}%
                    </span>
                  </div>
                </div>
                <div className="text-[11px] font-mono text-cyan-200 font-semibold mt-1 text-center">
                  {summary.approvedCount} Approved / {summary.totalApprovalsCount} Queued
                </div>
              </div>

              {/* 3 Vertical Holographic Channel Preview Tiles */}
              <div className="grid grid-cols-3 gap-2 w-full flex-1">
                {(['LINKEDIN', 'INSTAGRAM', 'YOUTUBE'] as const).map((plat) => {
                  const countForPlat = safeApprovals.filter((req) => {
                    const p = req.payload as Record<string, unknown> | undefined;
                    return typeof p?.platform === 'string' && p.platform.toUpperCase() === plat;
                  }).length;
                  const cardAccent =
                    plat === 'LINKEDIN'
                      ? 'from-sky-500/35 via-blue-900/50 to-slate-950 border-sky-400/45 text-sky-300'
                      : plat === 'INSTAGRAM'
                        ? 'from-fuchsia-500/35 via-amber-500/20 to-slate-950 border-pink-400/45 text-pink-300'
                        : 'from-violet-500/35 via-indigo-900/50 to-slate-950 border-violet-400/45 text-violet-300';
                  const pillBg =
                    plat === 'LINKEDIN'
                      ? 'bg-sky-500/90 text-white'
                      : plat === 'INSTAGRAM'
                        ? 'bg-gradient-to-tr from-amber-500 via-rose-500 to-violet-600 text-white'
                        : 'bg-rose-600 text-white';
                  const shortCode = plat === 'LINKEDIN' ? 'in' : plat === 'INSTAGRAM' ? 'IG' : 'YT';
                  const titleLabel = plat === 'LINKEDIN' ? 'LinkedIn' : plat === 'INSTAGRAM' ? 'Insta' : 'YouTube';

                  return (
                    <button
                      key={plat}
                      type="button"
                      onClick={() => onSelectTab?.('video-studio')}
                      className={`group relative rounded-xl border bg-gradient-to-b ${cardAccent} px-1.5 py-2 flex flex-col items-center justify-between min-h-[116px] hover:scale-[1.03] transition-transform overflow-hidden shadow-[0_6px_18px_-6px_rgba(0,0,0,0.75)]`}
                    >
                      {/* Decorative Holographic Cover Artwork (LinkedIn skyline / IG reel / YT AI poster) */}
                      <svg
                        viewBox="0 0 80 42"
                        aria-hidden="true"
                        className="w-full h-9 rounded-md border border-white/10 bg-slate-950/65"
                      >
                        {plat === 'LINKEDIN' ? (
                          <>
                            <rect x="0" y="0" width="80" height="42" fill="#06142e" />
                            <rect x="8" y="18" width="10" height="24" fill="#38bdf8" opacity="0.65" />
                            <rect x="22" y="10" width="12" height="32" fill="#22d3ee" opacity="0.8" />
                            <rect x="38" y="14" width="11" height="28" fill="#60a5fa" opacity="0.7" />
                            <rect x="54" y="6" width="13" height="36" fill="#0284c7" opacity="0.85" />
                          </>
                        ) : plat === 'INSTAGRAM' ? (
                          <>
                            <rect x="0" y="0" width="80" height="42" fill="#180a28" />
                            <circle cx="40" cy="21" r="14" fill="rgba(251,146,60,0.28)" stroke="#f472b6" strokeWidth="1.4" />
                            <polygon points="36,14 48,21 36,28" fill="#fef08a" />
                          </>
                        ) : (
                          <>
                            <rect x="0" y="0" width="80" height="42" fill="#140c36" />
                            <text x="40" y="27" textAnchor="middle" fill="#c4b5fd" fontSize="18" fontWeight="800" fontFamily="monospace">
                              AI
                            </text>
                          </>
                        )}
                      </svg>
                      <div className="flex items-center justify-between w-full px-1 pt-1 font-mono">
                        <span className="text-[9px] font-sans font-semibold text-slate-200 truncate">
                          {titleLabel}
                        </span>
                        <span className="text-xs font-bold text-white tabular-nums">{countForPlat}</span>
                      </div>
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-bold shadow-sm ${pillBg}`}>
                        {shortCode}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between text-[10px] font-mono text-amber-300/90 border-t border-cyan-500/15 pt-2">
              <span className="inline-flex items-center gap-1.5">
                <ShieldAlert className="w-3 h-3 shrink-0" />
                <span>Execution Safety: MOCK</span>
              </span>
              <span className="text-slate-400">
                {summary.totalApprovalsCount === 0
                  ? 'Awaiting Stage 5–7 drafts'
                  : `${summary.pendingApprovalsCount} pending HITL`}
              </span>
            </div>
          </HudPanel>
        </HudReveal>

        {/* Bottom Center: Approval Center */}
        <HudReveal delayMs={120} className="lg:col-span-4 flex">
          <HudPanel
            classification="HITL APPROVAL QUEUE SUMMARY"
            title={
              <span className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-300" />
                <span>Approval Center</span>
              </span>
            }
            headerAction={
              <button
                type="button"
                onClick={() => onSelectTab?.('approvals')}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-cyan-400/35 bg-cyan-950/45 text-[11px] font-mono text-cyan-200 hover:text-white hover:border-cyan-300 transition-colors"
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
                  const isPending = req.status === 'PENDING';
                  return (
                    <div
                      key={req.id}
                      className="flex items-center justify-between gap-2.5 rounded-xl border border-cyan-500/25 bg-[#040d20]/85 px-3 py-2 text-xs"
                    >
                      <div className="w-9 h-7 rounded-md bg-gradient-to-br from-cyan-500/35 via-blue-600/35 to-violet-600/40 border border-cyan-400/35 flex items-center justify-center text-[9px] font-bold text-cyan-200 shrink-0">
                        {platformLabel.slice(0, 2)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-slate-100 font-semibold truncate">{titleText}</div>
                        <div className="text-[10px] text-slate-400 truncate">
                          {platformLabel} • {req.status}
                        </div>
                      </div>
                      {isPending ? (
                        <button
                          type="button"
                          onClick={() => onSelectTab?.('approvals')}
                          className="px-2.5 py-1 rounded-lg bg-emerald-500/90 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] shrink-0 shadow-[0_0_12px_rgba(16,185,129,0.45)] transition-colors"
                        >
                          {isReadOnly ? 'Inspect' : 'Review'}
                        </button>
                      ) : (
                        <Badge variant={getStatusBadgeVariant(req.status)} size="sm">
                          {req.status}
                        </Badge>
                      )}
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
                <HudSignalDot
                  tone={apiHealthState === 'offline' ? 'rose' : 'emerald'}
                  pulse={summary.runningCyclesCount > 0}
                />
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
            tone={summary.cyclesStatus === 'unavailable' ? 'rose' : 'amber'}
            className="w-full flex flex-col justify-between"
            bodyClassName="space-y-2.5 flex-1 flex flex-col justify-between"
          >
            {/* Status Callout + Emerald Wave Curve */}
            <div className="rounded-xl border border-emerald-400/30 bg-[#040f1e]/85 p-2.5 space-y-2">
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-full bg-emerald-500/20 border border-emerald-400/50 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-4 h-4 text-emerald-300" />
                </div>
                <div className="min-w-0 font-mono">
                  <div className="text-xs font-bold text-emerald-200 leading-snug">
                    {apiHealthState === 'offline'
                      ? 'Telemetry Link Offline'
                      : summary.runningCyclesCount > 0
                        ? `All Systems Running (${summary.runningCyclesCount} active)`
                        : 'All Systems Operational • Idle'}
                  </div>
                  <div className="text-[10px] text-slate-400 leading-snug">
                    Outbox: MOCK SAFE GATE • {summary.totalCyclesCount} cycles
                  </div>
                </div>
              </div>

              <svg viewBox="0 0 280 28" className="w-full h-7 overflow-visible" aria-hidden="true">
                <defs>
                  <linearGradient id="execWaveFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#10b981" stopOpacity="0.45" />
                    <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path
                  d={
                    summary.totalCyclesCount > 0
                      ? 'M2 22 L38 18 L76 20 L114 14 L152 16 L190 9 L230 12 L278 6 L278 27 L2 27 Z'
                      : 'M2 23 Q70 21 140 22 T278 21 L278 27 L2 27 Z'
                  }
                  fill="url(#execWaveFill)"
                />
                <path
                  d={
                    summary.totalCyclesCount > 0
                      ? 'M2 22 L38 18 L76 20 L114 14 L152 16 L190 9 L230 12 L278 6'
                      : 'M2 23 Q70 21 140 22 T278 21'
                  }
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>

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
              <div className="rounded-xl border border-dashed border-cyan-500/25 bg-slate-950/60 px-3 py-2 text-xs font-mono text-slate-400">
                <div className="text-slate-200 font-semibold">System Idle — 0 Active Cycles</div>
                <p className="text-[11px] mt-0.5">
                  Start an Instagram mock cycle to trace live stage checkpoints.
                </p>
              </div>
            ) : (
              <div className="space-y-1.5 font-mono text-[11px]">
                {safeCycles.slice(0, 3).map((cyc) => (
                  <div
                    key={cyc.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-cyan-500/20 bg-slate-950/85 px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <Clock className="w-3 h-3 text-emerald-400 shrink-0" />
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
