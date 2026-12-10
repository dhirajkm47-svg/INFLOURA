import React from 'react';
import { Play, Pause, XCircle, ArrowRight } from 'lucide-react';
import type { MarketingCycle } from '@infloura/schemas';
import { Badge, getStatusBadgeVariant } from '../common/Badge.js';
import { Button } from '../common/Button.js';

interface CycleTableProps {
  cycles: MarketingCycle[];
  selectedCycleId?: string | undefined;
  onSelectCycle: (cycleId: string) => void;
  onPauseCycle?: (cycleId: string) => void;
  onResumeCycle?: (cycleId: string) => void;
  onCancelCycle?: (cycleId: string) => void;
}

export const CycleTable: React.FC<CycleTableProps> = ({
  cycles,
  selectedCycleId,
  onSelectCycle,
  onPauseCycle,
  onResumeCycle,
  onCancelCycle,
}) => {
  if (cycles.length === 0) {
    return (
      <div className="text-center py-12 border border-dashed border-slate-800 rounded-xl bg-slate-950/40">
        <p className="text-sm text-slate-400 font-mono">No marketing cycles recorded yet.</p>
        <p className="text-xs text-slate-500 mt-1">Click &quot;Start Cycle&quot; above to initiate a 11-stage autonomous run.</p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto border border-slate-800 rounded-xl bg-slate-900/90 shadow-md">
      <table className="w-full text-left text-xs font-mono">
        <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-semibold uppercase tracking-wider text-[10px]">
          <tr>
            <th className="px-3 py-2.5 2xl:px-4 2xl:py-3">Cycle ID</th>
            <th className="px-3 py-2.5 2xl:px-4 2xl:py-3">Status</th>
            <th className="px-3 py-2.5 hidden 2xl:table-cell 2xl:px-4 2xl:py-3">Active Stage</th>
            <th className="px-3 py-2.5 hidden 2xl:table-cell 2xl:px-4 2xl:py-3">Channel / Audience</th>
            <th className="px-3 py-2.5 hidden 2xl:table-cell 2xl:px-4 2xl:py-3">Started</th>
            <th className="px-3 py-2.5 2xl:px-4 2xl:py-3 text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/60 text-slate-300">
          {cycles.map((cycle) => {
            const isSelected = selectedCycleId === cycle.id;
            const isRunning = cycle.state === 'RUNNING';
            const isPaused = cycle.state === 'PAUSED';
            const isWaiting = cycle.state === 'WAITING_FOR_APPROVAL';

            return (
              <tr
                key={cycle.id}
                onClick={() => onSelectCycle(cycle.id)}
                className={`cursor-pointer transition-colors ${
                  isSelected
                    ? 'bg-cyan-950/40 border-l-2 border-l-cyan-400'
                    : 'hover:bg-slate-800/50'
                }`}
              >
                <td className="px-3 py-3 2xl:px-4 2xl:py-3.5 align-top">
                  <div className="font-bold text-slate-100 flex items-center gap-1.5" title={cycle.id}>
                    <span className="text-cyan-400">#</span>
                    <span>{cycle.id.slice(0, 14)}</span>
                  </div>
                  <div className="2xl:hidden text-[10px] text-slate-400 mt-0.5 truncate max-w-[140px]">
                    {cycle.scope?.channel || 'ALL'}
                    {cycle.createdAt ? ` · ${new Date(cycle.createdAt).toLocaleTimeString()}` : ''}
                  </div>
                </td>
                <td className="px-3 py-3 2xl:px-4 2xl:py-3.5 align-top">
                  <Badge variant={getStatusBadgeVariant(cycle.state)} size="sm" pulse={isRunning}>
                    {cycle.state}
                  </Badge>
                  <div className="2xl:hidden text-[10px] text-slate-400 mt-1 truncate max-w-[145px]">
                    {cycle.currentStage}
                  </div>
                </td>
                <td className="px-3 py-3 hidden 2xl:table-cell 2xl:px-4 2xl:py-3.5 font-medium text-slate-200 align-top">
                  {cycle.currentStage}
                </td>
                <td className="px-3 py-3 hidden 2xl:table-cell 2xl:px-4 2xl:py-3.5 text-slate-400 align-top">
                  <span className="text-slate-200 font-semibold">{cycle.scope?.channel || 'ALL'}</span>
                  {cycle.scope?.targetAudience && (
                    <span className="text-slate-500"> / {cycle.scope.targetAudience}</span>
                  )}
                </td>
                <td className="px-3 py-3 hidden 2xl:table-cell 2xl:px-4 2xl:py-3.5 text-slate-400 align-top">
                  {cycle.createdAt ? new Date(cycle.createdAt).toLocaleTimeString() : '—'}
                </td>
                <td className="px-2.5 py-3 2xl:px-4 2xl:py-3.5 text-right align-top" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center justify-end gap-1.5">
                    {isRunning && onPauseCycle && (
                      <button
                        onClick={() => onPauseCycle(cycle.id)}
                        className="hidden 2xl:inline-flex p-1.5 hover:bg-slate-800 text-amber-400 rounded transition-colors"
                        title="Pause Cycle"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(isPaused || isWaiting) && onResumeCycle && (
                      <button
                        onClick={() => onResumeCycle(cycle.id)}
                        className="hidden 2xl:inline-flex p-1.5 hover:bg-slate-800 text-cyan-400 rounded transition-colors"
                        title="Resume Cycle"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(isRunning || isPaused || isWaiting) && onCancelCycle && (
                      <button
                        onClick={() => onCancelCycle(cycle.id)}
                        className="hidden 2xl:inline-flex p-1.5 hover:bg-slate-800 text-rose-400 rounded transition-colors"
                        title="Cancel Cycle"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onSelectCycle(cycle.id)}
                      rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
                    >
                      Inspect
                    </Button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
