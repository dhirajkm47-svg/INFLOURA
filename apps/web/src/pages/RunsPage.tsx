import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  Play,
  Pause,
  XCircle,
  RefreshCw,
  Plus,
  Clock,
  ShieldCheck,
  Search,
  Target,
  FileText,
  AlertTriangle,
  ArrowRight,
} from 'lucide-react';
import type { MarketingCycle, CycleStage, CycleStageType } from '@infloura/schemas';
import { cyclesApi, type CycleStatusBundle } from '../api/cycles.js';
import { Button } from '../components/common/Button.js';
import { Badge, getStatusBadgeVariant } from '../components/common/Badge.js';
import { HudPanel, type HudTone } from '../components/hud/HudPanel.js';
import { StatusStateBanner } from '../components/hud/StatusStateBanner.js';
import { HudReveal } from '../components/hud/MotionPrimitive.js';
import { CycleTable } from '../components/cycles/CycleTable.js';
import { StageStepper } from '../components/cycles/StageStepper.js';
import { CycleLauncherModal } from '../components/cycles/CycleLauncherModal.js';

const STORAGE_KEY_SELECTED_CYCLE = 'infloura_selected_cycle_id';

function readStoredSelectedCycleId(): string | null {
  if (typeof window === 'undefined' || typeof window.sessionStorage === 'undefined') {
    return null;
  }
  try {
    return window.sessionStorage.getItem(STORAGE_KEY_SELECTED_CYCLE);
  } catch {
    return null;
  }
}

function writeStoredSelectedCycleId(cycleId: string | null): void {
  if (typeof window === 'undefined' || typeof window.sessionStorage === 'undefined') {
    return;
  }
  try {
    if (cycleId) {
      window.sessionStorage.setItem(STORAGE_KEY_SELECTED_CYCLE, cycleId);
    } else {
      window.sessionStorage.removeItem(STORAGE_KEY_SELECTED_CYCLE);
    }
  } catch {
    // ignore storage failures
  }
}

export interface RunsPageProps {
  launchRefreshNonce?: number | undefined;
  launchedCycleId?: string | undefined;
  isReadOnly?: boolean | undefined;
  onOpenApprovals?: (() => void) | undefined;
}

export const RunsPage: React.FC<RunsPageProps> = ({
  launchRefreshNonce,
  launchedCycleId,
  isReadOnly = false,
  onOpenApprovals,
}) => {
  const [cycles, setCycles] = useState<MarketingCycle[]>([]);
  const [selectedCycleId, setSelectedCycleId] = useState<string | null>(() =>
    launchedCycleId ?? readStoredSelectedCycleId()
  );
  const [selectedCycle, setSelectedCycle] = useState<MarketingCycle | null>(null);
  const [stages, setStages] = useState<CycleStage[]>([]);
  const [statusBundle, setStatusBundle] = useState<CycleStatusBundle | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLauncherOpen, setIsLauncherOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectCycle = useCallback((cycleId: string | null) => {
    setSelectedCycleId(cycleId);
    writeStoredSelectedCycleId(cycleId);
  }, []);

  // Fetch all cycles
  const fetchCycles = useCallback(
    async (quiet = false) => {
      if (!quiet) setIsRefreshing(true);
      try {
        const data = await cyclesApi.listCycles({ limit: 50 });
        setCycles(data);
        if (data.length === 0) {
          setSelectedCycle(null);
          setStages([]);
          setStatusBundle(null);
          selectCycle(null);
        } else if (!selectedCycleId || !data.some((c) => c.id === selectedCycleId)) {
          selectCycle(data[0]!.id);
        }
        setError(null);
      } catch (err: unknown) {
        setError((err as Error)?.message || 'Failed to fetch marketing cycles');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [selectedCycleId, selectCycle]
  );

  // Fetch complete cycle status bundle (cycle, stages, brief, provenance, strategy, drafts, approvals, dryRunResult)
  const fetchSelectedCycleDetails = useCallback(async (cycleId: string) => {
    try {
      const bundle = await cyclesApi.getCycleStatus(cycleId);
      setStatusBundle(bundle);
      setSelectedCycle(bundle.cycle);
      setStages(bundle.stages);
      setBundleError(null);
    } catch (err: unknown) {
      setBundleError((err as Error)?.message || 'Failed to load cycle status bundle.');
    }
  }, []);

  // Initial load
  useEffect(() => {
    fetchCycles();
  }, [fetchCycles]);

  // Refresh immediately when a cycle is launched from top-level shell / overview or workspace switches
  useEffect(() => {
    if (!launchRefreshNonce) return;
    if (launchedCycleId) {
      setSelectedCycleId(launchedCycleId);
      writeStoredSelectedCycleId(launchedCycleId);
      void fetchSelectedCycleDetails(launchedCycleId);
    } else if (selectedCycleId) {
      void fetchSelectedCycleDetails(selectedCycleId);
    }
    void fetchCycles(true);
  }, [launchRefreshNonce, launchedCycleId, selectedCycleId, fetchCycles, fetchSelectedCycleDetails]);

  // When selectedCycleId changes, load details
  useEffect(() => {
    if (selectedCycleId) {
      fetchSelectedCycleDetails(selectedCycleId);
    }
  }, [selectedCycleId, fetchSelectedCycleDetails]);

  // Active run short-polling (2500ms) only when cycle is RUNNING or CREATED
  useEffect(() => {
    const isAnyActive = cycles.some((c) => c.state === 'RUNNING' || c.state === 'CREATED');
    if (!isAnyActive) return;

    const interval = setInterval(() => {
      fetchCycles(true);
      if (selectedCycleId) {
        fetchSelectedCycleDetails(selectedCycleId);
      }
    }, 2500);

    return () => clearInterval(interval);
  }, [cycles, selectedCycleId, fetchCycles, fetchSelectedCycleDetails]);

  // Handlers
  const handleLaunchCycle = async (payload: any) => {
    if (isReadOnly) {
      setError('Public read-only demo: launching marketing cycles is disabled.');
      return;
    }
    const newCycle = await cyclesApi.createCycle(payload);
    await fetchCycles(true);
    selectCycle(newCycle.id);
    await fetchSelectedCycleDetails(newCycle.id);
    return newCycle;
  };

  const handlePauseCycle = async (cycleId: string) => {
    if (isReadOnly) {
      setError('Public read-only demo: pausing marketing cycles is disabled.');
      return;
    }
    await cyclesApi.pauseCycle(cycleId, 'Operator paused via console');
    await fetchCycles(true);
    if (selectedCycleId === cycleId) await fetchSelectedCycleDetails(cycleId);
  };

  const handleResumeCycle = async (cycleId: string) => {
    if (isReadOnly) {
      setError('Public read-only demo: resuming marketing cycles is disabled.');
      return;
    }
    await cyclesApi.resumeCycle(cycleId, 'Operator resumed via console');
    await fetchCycles(true);
    if (selectedCycleId === cycleId) await fetchSelectedCycleDetails(cycleId);
  };

  const handleCancelCycle = async (cycleId: string) => {
    if (isReadOnly) {
      setError('Public read-only demo: cancelling marketing cycles is disabled.');
      return;
    }
    if (!confirm('Are you sure you want to cancel this marketing cycle?')) return;
    await cyclesApi.cancelCycle(cycleId, 'Operator cancelled via console');
    await fetchCycles(true);
    if (selectedCycleId === cycleId) await fetchSelectedCycleDetails(cycleId);
  };

  const handleRetryStage = async (stageType: CycleStageType) => {
    if (isReadOnly || !selectedCycleId) return;
    await cyclesApi.retryStage(selectedCycleId, stageType, 'Operator retry via console');
    await fetchCycles(true);
    await fetchSelectedCycleDetails(selectedCycleId);
  };

  const activeCycle = selectedCycle || cycles.find((c) => c.id === selectedCycleId);
  const isRunning = activeCycle?.state === 'RUNNING';

  const inspectorTone: HudTone =
    activeCycle?.state === 'FAILED'
      ? 'rose'
      : activeCycle?.state === 'PAUSED' || activeCycle?.state === 'WAITING_FOR_APPROVAL'
      ? 'amber'
      : activeCycle?.state === 'COMPLETED'
      ? 'emerald'
      : 'cyan';

  return (
    <div className="space-y-6">
      {/* Top Command Banner */}
      <HudReveal>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-800/80">
          <div>
            <h1 className="text-xl font-bold font-mono text-slate-100 flex items-center gap-2">
              <Activity className="w-5 h-5 text-cyan-400" />
              <span>INFLOURA Autonomous Cycle Operations</span>
            </h1>
            <p className="text-xs text-slate-400 font-mono mt-1">
              Observe durable 11-stage pipeline checkpoints, execute cycles, and manage orchestration state.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-cyan-400' : ''}`} />}
              onClick={() => {
                fetchCycles();
                if (selectedCycleId) fetchSelectedCycleDetails(selectedCycleId);
              }}
            >
              Refresh
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={isReadOnly}
              title={isReadOnly ? 'Disabled in Read-Only Demo Mode' : undefined}
              leftIcon={<Plus className="w-4 h-4" />}
              onClick={() => setIsLauncherOpen(true)}
            >
              Start Cycle
            </Button>
          </div>
        </div>
      </HudReveal>

      {error && (
        <StatusStateBanner
          variant="error"
          title="Unable to load INFLOURA marketing cycles"
          message={error}
          actionLabel="Retry"
          onAction={() => fetchCycles()}
        />
      )}

      {/* Main Split Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Cycles List */}
        <HudReveal delayMs={40} className="lg:col-span-5 space-y-4">
          <HudPanel
            classification="CYCLE REGISTRY"
            tone="cyan"
            title={
              <div className="flex items-center justify-between w-full gap-2">
                <span>Cycle History &amp; Execution Outbox</span>
                <span className="text-xs font-normal text-slate-400 tabular-nums">
                  ({cycles.length} runs)
                </span>
              </div>
            }
          >
            {isLoading ? (
              <StatusStateBanner
                variant="loading"
                title="Synchronizing INFLOURA cycle telemetry..."
                message="Fetching persisted cycle runs from /v1/cycles."
              />
            ) : (
              <CycleTable
                cycles={cycles}
                selectedCycleId={selectedCycleId || undefined}
                onSelectCycle={(id) => selectCycle(id)}
                onPauseCycle={handlePauseCycle}
                onResumeCycle={handleResumeCycle}
                onCancelCycle={handleCancelCycle}
              />
            )}
          </HudPanel>
        </HudReveal>

        {/* Right Column: 11-Stage Run Inspector */}
        <HudReveal delayMs={80} className="lg:col-span-7 space-y-4">
          {activeCycle ? (
            <HudPanel
              classification="11-STAGE PIPELINE INSPECTOR"
              tone={inspectorTone}
              title={
                <div className="flex items-center justify-between w-full gap-3 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-cyan-300">Run Inspector</span>
                    <Badge variant={getStatusBadgeVariant(activeCycle.state)} size="sm" pulse={isRunning}>
                      {activeCycle.state}
                    </Badge>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                    ID: #{activeCycle.id.slice(0, 14)}
                  </span>
                </div>
              }
              subtitle={
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400 font-mono mt-1">
                  <span>
                    Scope: <strong className="text-slate-200">{activeCycle.scope?.channel}</strong> (
                    {activeCycle.scope?.targetAudience || 'ALL'})
                  </span>
                  <span>Trigger: {activeCycle.triggerType}</span>
                  {isRunning && (
                    <span className="text-cyan-400 flex items-center gap-1 font-semibold">
                      <Clock className="w-3 h-3 animate-spin" /> Live Polling
                    </span>
                  )}
                </div>
              }
              headerAction={
                <div className="flex items-center gap-1.5">
                  {isRunning && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isReadOnly}
                      leftIcon={<Pause className="w-3.5 h-3.5 text-amber-400" />}
                      onClick={() => handlePauseCycle(activeCycle.id)}
                    >
                      Pause
                    </Button>
                  )}
                  {(activeCycle.state === 'PAUSED' || activeCycle.state === 'WAITING_FOR_APPROVAL') && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={isReadOnly}
                      leftIcon={<Play className="w-3.5 h-3.5" />}
                      onClick={() => handleResumeCycle(activeCycle.id)}
                    >
                      Resume
                    </Button>
                  )}
                  {(isRunning ||
                    activeCycle.state === 'PAUSED' ||
                    activeCycle.state === 'WAITING_FOR_APPROVAL') && (
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={isReadOnly}
                      leftIcon={<XCircle className="w-3.5 h-3.5" />}
                      onClick={() => handleCancelCycle(activeCycle.id)}
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              }
            >
              <div className="space-y-4">
                {bundleError && (
                  <div className="p-2.5 bg-rose-950/70 border border-rose-800 rounded-lg text-xs font-mono text-rose-200">
                    Status bundle warning: {bundleError}
                  </div>
                )}

                {activeCycle.state === 'FAILED' && (
                  <div className="p-3 bg-rose-950/60 border border-rose-800 rounded-lg text-xs font-mono text-rose-200 flex items-start gap-2" data-testid="cycle-failed-banner">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-rose-300">
                        Cycle Failed at Stage: {activeCycle.currentStage}
                      </div>
                      <div className="mt-0.5 text-rose-200/90">
                        {stages.find((s) => s.status === 'FAILED')?.errorMessage ||
                          String(
                            statusBundle?.events?.find((e) => e.eventType.includes('FAILED'))
                              ?.payload?.['error'] ??
                              statusBundle?.events?.find((e) => e.eventType.includes('FAILED'))
                                ?.payload?.['message'] ??
                              'Stage execution failed. Inspect failed stage below to retry.'
                          )}
                      </div>
                    </div>
                  </div>
                )}

                {activeCycle.state === 'WAITING_FOR_APPROVAL' && (
                  <div className="p-3 bg-amber-950/40 border border-amber-700/60 rounded-lg text-xs font-mono text-amber-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2" data-testid="cycle-waiting-approval-banner">
                    <div>
                      <span className="font-semibold text-amber-300">Waiting for Human Approval:</span>{' '}
                      <span>{statusBundle?.waitingReason || 'Drafts require operator approval before execution.'}</span>
                    </div>
                    {onOpenApprovals && (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={onOpenApprovals}
                        rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
                        data-testid="open-approvals-from-cycle-btn"
                      >
                        Review &amp; Approve Drafts
                      </Button>
                    )}
                  </div>
                )}

                {statusBundle?.campaignBrief && (
                  <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2 text-xs font-mono" data-testid="cycle-brief-summary">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-cyan-300 font-semibold flex items-center gap-1.5">
                        <FileText className="w-3.5 h-3.5" />
                        Campaign Brief: {statusBundle.campaignBrief.businessName}
                      </span>
                      <Badge variant="emerald" size="sm">
                        {statusBundle.executionMode ?? 'DRY_RUN_EXPORT'}
                      </Badge>
                    </div>
                    <p className="text-slate-300">{statusBundle.campaignBrief.productSummary}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-slate-400">
                      <div>Audience: <span className="text-slate-200">{statusBundle.campaignBrief.targetAudience}</span></div>
                      <div>Objective: <span className="text-slate-200">{statusBundle.campaignBrief.marketingObjective}</span></div>
                      <div>Voice: <span className="text-slate-200">{statusBundle.campaignBrief.brandVoice}</span></div>
                      <div>Platforms: <span className="text-slate-200">{statusBundle.campaignBrief.platforms.join(', ')}</span></div>
                    </div>
                  </div>
                )}

                {statusBundle?.intelligence && (() => {
                  const intel = statusBundle.intelligence as Record<string, any>;
                  const provenance = String(intel.provenance ?? 'BRIEF_ONLY_ASSUMPTION');
                  const corr = (intel.corroboration ?? {}) as Record<string, any>;
                  const verifiedFindings = Array.isArray(intel.researchFindings) ? intel.researchFindings : [];
                  const mockFixtures = Array.isArray(intel.mockFixtures) ? intel.mockFixtures : [];
                  const assumptions = Array.isArray(intel.generatedAssumptions) ? intel.generatedAssumptions : [];
                  return (
                    <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2 text-xs font-mono" data-testid="cycle-intelligence-panel">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-cyan-300 font-semibold flex items-center gap-1.5">
                          <Search className="w-3.5 h-3.5" />
                          Intelligence &amp; Research Provenance
                        </span>
                        <Badge
                          variant={provenance === 'LIVE_RESEARCH' ? 'emerald' : 'amber'}
                          size="sm"
                        >
                          <span data-testid="intelligence-provenance-badge">{provenance}</span>
                        </Badge>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Provider: <span className="text-slate-200">{String(intel.providerName ?? 'N/A')}</span> · Query:{' '}
                        <span className="text-slate-200">{String(intel.researchQuery ?? 'N/A')}</span>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Corroboration:{' '}
                        <span className={corr.passed ? 'text-emerald-300' : 'text-amber-300'}>
                          {corr.passed ? 'PASSED' : 'UNCORROBORATED / ASSUMPTION-ASSISTED'}
                        </span>{' '}
                        ({Number(corr.independentDomainCount ?? 0)} domains) · Verified Findings:{' '}
                        <span className="text-slate-200">{verifiedFindings.length}</span> · Mock Fixtures:{' '}
                        <span className="text-amber-300">{mockFixtures.length}</span> · Assumptions:{' '}
                        <span className="text-slate-200">{assumptions.length}</span>
                      </div>
                      {provenance !== 'LIVE_RESEARCH' && (
                        <div className="text-[11px] text-amber-300/90 bg-amber-950/30 border border-amber-800/50 rounded px-2.5 py-1.5">
                          Non-live provenance ({provenance}): mock fixtures and brief-derived assumptions are separated and never presented as verified live web research.
                        </div>
                      )}
                    </div>
                  );
                })()}

                {(statusBundle?.strategy || stages.some((s) => s.stageType === 'OPPORTUNITY_ANALYSIS' && s.outputReferences)) && (() => {
                  const strat = statusBundle?.strategy as Record<string, any> | null;
                  const oppStage = stages.find((s) => s.stageType === 'OPPORTUNITY_ANALYSIS');
                  const oppCount = Array.isArray((oppStage?.outputReferences as any)?.opportunities)
                    ? (oppStage?.outputReferences as any).opportunities.length
                    : ((oppStage?.outputReferences as any)?.opportunityCount ?? null);
                  const prov = (strat?.strategyProvenance ?? {}) as Record<string, any>;
                  return (
                    <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2 text-xs font-mono" data-testid="cycle-strategy-panel">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-cyan-300 font-semibold flex items-center gap-1.5">
                          <Target className="w-3.5 h-3.5" />
                          Opportunity &amp; Campaign Strategy
                        </span>
                        {prov.isAssumptionAssisted && (
                          <Badge variant="amber" size="sm">ASSUMPTION-ASSISTED</Badge>
                        )}
                      </div>
                      {oppCount !== null && (
                        <div className="text-[11px] text-slate-400">
                          Evaluated Opportunities: <span className="text-slate-200">{String(oppCount)}</span>
                        </div>
                      )}
                      {strat ? (
                        <div className="space-y-1 text-[11px] text-slate-300">
                          <div>
                            Title / Angle:{' '}
                            <span className="text-slate-100 font-semibold">
                              {String(strat.title ?? strat.coreTheme ?? strat.contentAngle ?? strat.id ?? 'Generated Strategy')}
                            </span>
                          </div>
                          {strat.recommendedFormat && (
                            <div>Recommended Format: <span className="text-cyan-300">{String(strat.recommendedFormat)}</span></div>
                          )}
                          {strat.messagingAngle && (
                            <div className="text-slate-400">{String(strat.messagingAngle)}</div>
                          )}
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-500">Strategy artifact pending or not yet persisted.</div>
                      )}
                    </div>
                  );
                })()}

                {statusBundle && statusBundle.drafts.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2 text-xs font-mono" data-testid="cycle-drafts-summary">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-cyan-300 font-semibold">
                        Generated Drafts ({statusBundle.drafts.length}) &amp; Approvals ({statusBundle.approvals.length})
                      </span>
                      {onOpenApprovals && (
                        <button
                          type="button"
                          onClick={onOpenApprovals}
                          className="text-[11px] text-cyan-400 hover:text-cyan-300 underline"
                        >
                          Open Approval Studio
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {statusBundle.drafts.map((d) => {
                        const linked = statusBundle.approvals.find((a) => a.draftId === d.id);
                        return (
                          <div key={d.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-slate-900 border border-slate-800 text-[11px]">
                            <div className="truncate">
                              <span className="text-cyan-300">{d.platform}</span> × <span className="text-slate-200">{d.format}</span>
                              {d.title && <span className="text-slate-400"> — {d.title}</span>}
                            </div>
                            <Badge variant={getStatusBadgeVariant(linked?.status ?? d.status)} size="sm">
                              {linked?.status ?? d.status}
                            </Badge>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {statusBundle?.dryRunResult && (
                  <div className="p-3.5 rounded-xl bg-emerald-950/35 border border-emerald-700/60 space-y-2 text-xs font-mono" data-testid="cycle-dry-run-artifact">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-emerald-300 font-bold flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-emerald-400" />
                        DRY_RUN_EXPORT Completion Artifact
                      </span>
                      <Badge variant="emerald" size="sm">
                        {statusBundle.dryRunResult.mode}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                      <div>
                        <span className="text-slate-400">Published Count:</span>{' '}
                        <strong className="text-emerald-300" data-testid="dry-run-published-count">
                          {statusBundle.dryRunResult.publishedCount}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">Outbox Enqueued:</span>{' '}
                        <strong className="text-emerald-300" data-testid="dry-run-outbox-count">
                          {statusBundle.dryRunResult.outboxEnqueuedCount}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">External Publishing Disabled:</span>{' '}
                        <strong className="text-emerald-300">
                          {String(statusBundle.dryRunResult.externalPublishingDisabled)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">Outbox Dispatched:</span>{' '}
                        <strong className="text-emerald-300">
                          {String(statusBundle.dryRunResult.outboxDispatched)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">Cycle Completed:</span>{' '}
                        <strong className="text-emerald-300">
                          {Boolean(statusBundle.dryRunResult.completedAt) ? 'true' : 'false'} ({new Date(statusBundle.dryRunResult.completedAt).toLocaleTimeString()})
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">Approved / Exported:</span>{' '}
                        <strong className="text-slate-100">
                          {statusBundle.dryRunResult.approvedDraftCount} / {statusBundle.dryRunResult.exportedDrafts.length}
                        </strong>
                      </div>
                    </div>
                  </div>
                )}

                <StageStepper
                  stages={stages}
                  currentStage={activeCycle.currentStage}
                  onRetryStage={handleRetryStage}
                />
              </div>
            </HudPanel>
          ) : (
            <HudPanel tone="neutral" classification="11-STAGE PIPELINE INSPECTOR">
              <StatusStateBanner
                variant="empty"
                title="No Marketing Cycle Selected"
                message="Select a cycle from Cycle History on the left to inspect its 11-stage execution checkpoints."
              />
            </HudPanel>
          )}
        </HudReveal>
      </div>

      {/* Launcher Modal */}
      <CycleLauncherModal
        isOpen={isLauncherOpen}
        onClose={() => setIsLauncherOpen(false)}
        onSubmit={handleLaunchCycle}
      />
    </div>
  );
};
