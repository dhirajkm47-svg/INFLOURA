import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  Play,
  Pause,
  XCircle,
  RefreshCw,
  Plus,
  Clock,
} from 'lucide-react';
import type { MarketingCycle, CycleStage, CycleStageType } from '@infloura/schemas';
import { cyclesApi } from '../api/cycles.js';
import { Button } from '../components/common/Button.js';
import { Badge, getStatusBadgeVariant } from '../components/common/Badge.js';
import { HudPanel, type HudTone } from '../components/hud/HudPanel.js';
import { StatusStateBanner } from '../components/hud/StatusStateBanner.js';
import { HudReveal } from '../components/hud/MotionPrimitive.js';
import { CycleTable } from '../components/cycles/CycleTable.js';
import { StageStepper } from '../components/cycles/StageStepper.js';
import { CycleLauncherModal } from '../components/cycles/CycleLauncherModal.js';

export interface RunsPageProps {
  launchRefreshNonce?: number | undefined;
  launchedCycleId?: string | undefined;
  isReadOnly?: boolean | undefined;
}

export const RunsPage: React.FC<RunsPageProps> = ({
  launchRefreshNonce,
  launchedCycleId,
  isReadOnly = false,
}) => {
  const [cycles, setCycles] = useState<MarketingCycle[]>([]);
  const [selectedCycleId, setSelectedCycleId] = useState<string | null>(null);
  const [selectedCycle, setSelectedCycle] = useState<MarketingCycle | null>(null);
  const [stages, setStages] = useState<CycleStage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLauncherOpen, setIsLauncherOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch all cycles
  const fetchCycles = useCallback(
    async (quiet = false) => {
      if (!quiet) setIsRefreshing(true);
      try {
        const data = await cyclesApi.listCycles({ limit: 50 });
        setCycles(data);
        if (data.length > 0 && !selectedCycleId) {
          setSelectedCycleId(data[0]!.id);
        }
        setError(null);
      } catch (err: unknown) {
        setError((err as Error)?.message || 'Failed to fetch marketing cycles');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [selectedCycleId]
  );

  // Fetch selected cycle details & stages
  const fetchSelectedCycleDetails = useCallback(async (cycleId: string) => {
    try {
      const [cycleData, stageData] = await Promise.all([
        cyclesApi.getCycle(cycleId),
        cyclesApi.getCycleStages(cycleId),
      ]);
      setSelectedCycle(cycleData);
      setStages(stageData);
    } catch (err: unknown) {
      console.error('Failed to load cycle stages:', err);
    }
  }, []);

  // Initial load
  useEffect(() => {
    fetchCycles();
  }, [fetchCycles]);

  // Refresh immediately when a cycle is launched from top-level shell / overview
  useEffect(() => {
    if (!launchRefreshNonce) return;
    if (launchedCycleId) {
      setSelectedCycleId(launchedCycleId);
      void fetchSelectedCycleDetails(launchedCycleId);
    }
    void fetchCycles(true);
  }, [launchRefreshNonce, launchedCycleId, fetchCycles, fetchSelectedCycleDetails]);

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
      setError('Read-Only Demo Mode: operator API key required to launch marketing cycles.');
      return;
    }
    const newCycle = await cyclesApi.createCycle(payload);
    await fetchCycles();
    setSelectedCycleId(newCycle.id);
  };

  const handlePauseCycle = async (cycleId: string) => {
    if (isReadOnly) {
      setError('Read-Only Demo Mode: operator API key required to pause marketing cycles.');
      return;
    }
    await cyclesApi.pauseCycle(cycleId, 'Operator paused via console');
    await fetchCycles(true);
    if (selectedCycleId === cycleId) await fetchSelectedCycleDetails(cycleId);
  };

  const handleResumeCycle = async (cycleId: string) => {
    if (isReadOnly) {
      setError('Read-Only Demo Mode: operator API key required to resume marketing cycles.');
      return;
    }
    await cyclesApi.resumeCycle(cycleId, 'Operator resumed via console');
    await fetchCycles(true);
    if (selectedCycleId === cycleId) await fetchSelectedCycleDetails(cycleId);
  };

  const handleCancelCycle = async (cycleId: string) => {
    if (isReadOnly) {
      setError('Read-Only Demo Mode: operator API key required to cancel marketing cycles.');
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
                onSelectCycle={(id) => setSelectedCycleId(id)}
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
              <StageStepper
                stages={stages}
                currentStage={activeCycle.currentStage}
                onRetryStage={handleRetryStage}
              />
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
