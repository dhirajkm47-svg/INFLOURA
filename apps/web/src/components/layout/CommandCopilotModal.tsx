import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BrainCircuit,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import type { NavTab, ApiHealthState } from './Navbar.js';

export interface InflouraCopilotContext {
  readonly apiHealthState: ApiHealthState;
  readonly isReadOnly: boolean;
  readonly activeCyclesCount?: number | undefined;
  readonly totalCyclesCount?: number | undefined;
  readonly pendingApprovalsCount?: number | undefined;
  readonly topTrendTopic?: string | undefined;
  readonly topOpportunityTitle?: string | undefined;
}

export interface CommandCopilotModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly telemetry: InflouraCopilotContext;
  readonly onSelectTab: (tab: NavTab) => void;
}

type PromptTopicId = 'telemetry' | 'approvals' | 'intelligence' | 'safety';

const QUICK_TOPICS: readonly { id: PromptTopicId; label: string }[] = [
  { id: 'telemetry', label: 'Summarize active telemetry' },
  { id: 'approvals', label: 'Review HITL approval posture' },
  { id: 'intelligence', label: 'Inspect trend opportunities' },
  { id: 'safety', label: 'Verify execution safety gate' },
];

export const CommandCopilotModal: React.FC<CommandCopilotModalProps> = ({
  isOpen,
  onClose,
  telemetry,
  onSelectTab,
}) => {
  const [selectedTopic, setSelectedTopic] = useState<PromptTopicId>('telemetry');

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const renderBrief = () => {
    switch (selectedTopic) {
      case 'approvals':
        return {
          title: 'Human-in-the-Loop Approval Posture',
          summary: `${telemetry.pendingApprovalsCount ?? 0} approval request(s) currently pending review. Every stage-7 content draft requires cryptographic payload-hash verification before completion or dry-run export.`,
          actionLabel: 'Open Approval Center',
          targetTab: 'approvals' as NavTab,
        };
      case 'intelligence':
        return {
          title: 'Persisted Market Trends & Opportunities',
          summary: telemetry.topTrendTopic
            ? `Top observed trend record: "${telemetry.topTrendTopic}".${telemetry.topOpportunityTitle ? ` Active opportunity: "${telemetry.topOpportunityTitle}".` : ''}`
            : 'No persisted trend records are active in the current window. Inspect Market Intelligence to review trends, opportunities, and InstaFlow telemetry.',
          actionLabel: 'Open Market Intelligence',
          targetTab: 'intelligence' as NavTab,
        };
      case 'safety':
        return {
          title: 'Execution Gate & Access Guardrails',
          summary: `Instagram publishing remains strictly MOCK-gated and CampaignBrief uses DRY_RUN_EXPORT. Access mode: ${
            telemetry.isReadOnly ? 'Public Read-Only Demo (mutations blocked with HTTP 403).' : 'Operator Session.'
          }`,
          actionLabel: 'Inspect System Health',
          targetTab: 'system' as NavTab,
        };
      case 'telemetry':
      default:
        return {
          title: 'INFLOURA Command Telemetry Snapshot',
          summary: `API Telemetry: ${telemetry.apiHealthState.toUpperCase()} • Running cycles: ${
            telemetry.activeCyclesCount ?? 0
          } (${telemetry.totalCyclesCount ?? 0} total) • Pending approvals: ${
            telemetry.pendingApprovalsCount ?? 0
          }.`,
          actionLabel: 'Open Execution Monitor',
          targetTab: 'runs' as NavTab,
        };
    }
  };

  const brief = renderBrief();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm hud-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="INFLOURA Telemetry Co-Pilot Assistant"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative w-full max-w-lg rounded-2xl border border-cyan-400/55 bg-[#040c1f]/95 p-5 shadow-[0_0_48px_-8px_rgba(34,211,238,0.45)] space-y-4 hud-panel-enter">
        <span aria-hidden="true" className="pointer-events-none absolute top-0 left-0 w-4 h-4 border-t-2 border-l-2 border-cyan-300 rounded-tl-2xl" />
        <span aria-hidden="true" className="pointer-events-none absolute top-0 right-0 w-4 h-4 border-t-2 border-r-2 border-cyan-300 rounded-tr-2xl" />
        <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 w-4 h-4 border-b-2 border-l-2 border-violet-400 rounded-bl-2xl" />
        <span aria-hidden="true" className="pointer-events-none absolute bottom-0 right-0 w-4 h-4 border-b-2 border-r-2 border-violet-400 rounded-br-2xl" />

        <div className="flex items-start justify-between gap-3 border-b border-cyan-500/20 pb-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-400/25 via-blue-500/30 to-violet-600/35 border border-cyan-300/60 flex items-center justify-center shadow-[0_0_16px_rgba(34,211,238,0.4)]">
              <Sparkles className="w-5 h-5 text-cyan-200" />
            </div>
            <div>
              <div className="flex items-center gap-2 font-mono text-sm font-bold text-white tracking-wider">
                <span>INFLOURA TELEMETRY CO-PILOT</span>
                <span className="px-1.5 py-0.5 rounded border border-cyan-500/40 bg-cyan-950/70 text-[9px] text-cyan-300">
                  STANDBY
                </span>
              </div>
              <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                Grounded exclusively in persisted API state (no synthetic LLM chat)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close INFLOURA Co-Pilot"
            className="p-1.5 rounded-lg border border-slate-700/70 text-slate-400 hover:text-white hover:border-cyan-400/50 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {QUICK_TOPICS.map((t) => {
            const active = selectedTopic === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelectedTopic(t.id)}
                className={`text-left px-3 py-2 rounded-xl border text-xs font-mono transition-all ${
                  active
                    ? 'border-cyan-400/70 bg-cyan-950/55 text-cyan-100 shadow-[0_0_14px_-4px_rgba(34,211,238,0.55)]'
                    : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-cyan-500/40 hover:text-white'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="rounded-xl border border-cyan-400/35 bg-slate-950/80 p-3.5 space-y-2">
          <div className="flex items-center gap-2 text-xs font-mono font-bold text-cyan-200">
            {selectedTopic === 'approvals' ? (
              <ShieldCheck className="w-4 h-4 text-emerald-300" />
            ) : selectedTopic === 'intelligence' ? (
              <TrendingUp className="w-4 h-4 text-amber-300" />
            ) : selectedTopic === 'safety' ? (
              <BrainCircuit className="w-4 h-4 text-violet-300" />
            ) : (
              <Activity className="w-4 h-4 text-cyan-300" />
            )}
            <span>{brief.title}</span>
          </div>
          <p className="text-xs font-mono text-slate-300 leading-relaxed">{brief.summary}</p>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-mono text-slate-300 hover:text-white hover:border-slate-500 transition-colors"
          >
            Dismiss
          </button>
          <button
            type="button"
            onClick={() => {
              onSelectTab(brief.targetTab);
              onClose();
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-cyan-500/30 via-blue-600/40 to-violet-600/35 border border-cyan-300/65 text-xs font-mono font-semibold text-cyan-50 shadow-[0_0_16px_-4px_rgba(34,211,238,0.5)] hover:border-cyan-200 transition-all"
          >
            <span>{brief.actionLabel}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
