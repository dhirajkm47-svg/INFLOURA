import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  Play,
  Pause,
  XCircle,
  RefreshCw,
  Plus,
  AlertCircle,
  Clock,
} from 'lucide-react';
import type { MarketingCycle, CycleStage, CycleStageType } from '@infloura/schemas';
import { cyclesApi } from '../api/cycles.js';
import { Card } from '../components/common/Card.js';
import { Button } from '../components/common/Button.js';
import { Badge, getStatusBadgeVariant } from '../components/common/Badge.js';
import { CycleTable } from '../components/cycles/CycleTable.js';
import { StageStepper } from '../components/cycles/StageStepper.js';
import { CycleLauncherModal } from '../components/cycles/CycleLauncherModal.js';

export const RunsPage: React.FC = () => {
  const [cycles, setCycles] = useState<MarketingCycle[]>([]);
  const [selectedCycleId, setSelectedCycleId] = useState<string | null>(null);
  const [selectedCycle, setSelectedCycle] = useState<MarketingCycle | null>(null);
  const [stages, setStages] = useState<CycleStage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLauncherOpen, setIsLauncherOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch all cycles
  const fetchCycles = useCallback(async (quiet = false) => {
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
  }, [selectedCycleId]);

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
    const newCycle = await cyclesApi.createCycle(payload);
    await fetchCycles();
    setSelectedCycleId(newCycle.id);
  };

  const handlePauseCycle = async (cycleId: string) => {
    await cyclesApi.pauseCycle(cycleId, 'Operator paused via console');
    await fetchCycles(true);
    if (selectedCycleId === cycleId) await fetchSelectedCycleDetails(cycleId);
  };

  const handleResumeCycle = async (cycleId: string) => {
    await cyclesApi.resumeCycle(cycleId, 'Operator resumed via console');
    await fetchCycles(true);
    if (selectedCycleId === cycleId) await fetchSelectedCycleDetails(cycleId);
  };

  const handleCancelCycle = async (cycleId: string) => {
    if (!confirm('Are you sure you want to cancel this marketing cycle?')) return;
    await cyclesApi.cancelCycle(cycleId, 'Operator cancelled via console');
    await fetchCycles(true);
    if (selectedCycleId === cycleId) await fetchSelectedCycleDetails(cycleId);
  };

  const handleRetryStage = async (stageType: CycleStageType) => {
    if (!selectedCycleId) return;
    await cyclesApi.retryStage(selectedCycleId, stageType, 'Operator retry via console');
    await fetchCycles(true);
    await fetchSelectedCycleDetails(selectedCycleId);
  };

  const activeCycle = selectedCycle || cycles.find((c) => c.id === selectedCycleId);
  const isRunning = activeCycle?.state === 'RUNNING';

  return (
    <div className="space-y-6">
      {/* Top Banner / Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-mono text-slate-100 flex items-center gap-2">
            <Activity className="w-5 h-5 text-cyan-400" />
            <span>Autonomous Marketing Cycle Operations</span>
          </h2>
          <p className="text-xs text-slate-400 font-mono mt-1">
            Observe durable 11-stage pipeline checkpoints, execute cycles, and manage execution state.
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
            leftIcon={<Plus className="w-4 h-4" />}
            onClick={() => setIsLauncherOpen(true)}
          >
            Start Cycle
          </Button>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-rose-950/80 border border-rose-800 rounded-lg text-rose-200 text-xs font-mono flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Main Split Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Cycles List */}
        <div className="lg:col-span-5 space-y-4">
          <Card
            title={
              <div className="flex items-center justify-between w-full">
                <span>Cycle History & Execution Outbox</span>
                <span className="text-xs font-normal text-slate-400">({cycles.length} runs)</span>
              </div>
            }
          >
            {isLoading ? (
              <div className="text-center py-8 text-xs font-mono text-slate-400">
                Loading cycles...
              </div>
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
          </Card>
        </div>

        {/* Right Column: 11-Stage Run Inspector */}
        <div className="lg:col-span-7 space-y-4">
          {activeCycle ? (
            <Card
              title={
                <div className="flex items-center justify-between w-full">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-cyan-400">Run Inspector</span>
                    <Badge variant={getStatusBadgeVariant(activeCycle.state)} size="sm" pulse={isRunning}>
                      {activeCycle.state}
                    </Badge>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400">
                    ID: #{activeCycle.id.slice(0, 14)}
                  </span>
                </div>
              }
              subtitle={
                <div className="flex items-center gap-4 text-[11px] text-slate-400 font-mono mt-1">
                  <span>Scope: <strong className="text-slate-200">{activeCycle.scope?.channel}</strong> ({activeCycle.scope?.targetAudience || 'ALL'})</span>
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
                      leftIcon={<Play className="w-3.5 h-3.5" />}
                      onClick={() => handleResumeCycle(activeCycle.id)}
                    >
                      Resume
                    </Button>
                  )}
                  {(isRunning || activeCycle.state === 'PAUSED' || activeCycle.state === 'WAITING_FOR_APPROVAL') && (
                    <Button
                      size="sm"
                      variant="danger"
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
            </Card>
          ) : (
            <Card>
              <div className="text-center py-16 text-slate-500 font-mono text-xs">
                Select a cycle from the left to inspect its 11-stage execution checkpoints.
              </div>
            </Card>
          )}
        </div>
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
