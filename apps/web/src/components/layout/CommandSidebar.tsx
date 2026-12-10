import React from 'react';
import {
  Home,
  BrainCircuit,
  TrendingUp,
  Clapperboard,
  ShieldCheck,
  Activity,
  BarChart3,
  Settings,
  ArrowRight,
  Sparkles,
} from 'lucide-react';
import type { NavTab } from './Navbar.js';

export type SidebarNavId =
  | 'command-center'
  | 'intelligence'
  | 'strategy'
  | 'content-studio'
  | 'approval-center'
  | 'execution-monitor'
  | 'analytics'
  | 'settings';

export interface SidebarNavItem {
  readonly id: SidebarNavId;
  readonly label: string;
  readonly targetTab: NavTab;
  readonly intelligenceSubTab?: 'trends' | 'opportunities' | 'telemetry' | undefined;
  readonly focusRunsMonitor?: boolean | undefined;
}

export const SIDEBAR_NAV_ITEMS: readonly SidebarNavItem[] = [
  { id: 'command-center', label: 'Command Center', targetTab: 'runs' },
  { id: 'intelligence', label: 'Intelligence', targetTab: 'intelligence', intelligenceSubTab: 'trends' },
  { id: 'strategy', label: 'Strategy', targetTab: 'optimization' },
  { id: 'content-studio', label: 'Content Studio', targetTab: 'video-studio' },
  { id: 'approval-center', label: 'Approval Center', targetTab: 'approvals' },
  { id: 'execution-monitor', label: 'Execution Monitor', targetTab: 'runs', focusRunsMonitor: true },
  { id: 'analytics', label: 'Analytics', targetTab: 'intelligence', intelligenceSubTab: 'telemetry' },
  { id: 'settings', label: 'Settings', targetTab: 'system' },
];

const SIDEBAR_ICONS: Record<SidebarNavId, React.ReactNode> = {
  'command-center': <Home className="w-4 h-4" />,
  intelligence: <BrainCircuit className="w-4 h-4" />,
  strategy: <TrendingUp className="w-4 h-4" />,
  'content-studio': <Clapperboard className="w-4 h-4" />,
  'approval-center': <ShieldCheck className="w-4 h-4" />,
  'execution-monitor': <Activity className="w-4 h-4" />,
  analytics: <BarChart3 className="w-4 h-4" />,
  settings: <Settings className="w-4 h-4" />,
};

export interface CommandSidebarProps {
  readonly activeSidebarId: SidebarNavId;
  readonly pendingApprovalsCount?: number | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly onSelectItem: (item: SidebarNavItem) => void;
  readonly className?: string | undefined;
}

export const CommandSidebar: React.FC<CommandSidebarProps> = ({
  activeSidebarId,
  pendingApprovalsCount = 0,
  isReadOnly = false,
  onSelectItem,
  className = '',
}) => {
  return (
    <div className={`flex flex-col justify-between gap-3 h-full ${className}`}>
      <nav aria-label="INFLOURA sidebar navigation" className="space-y-1">
        {SIDEBAR_NAV_ITEMS.map((item) => {
          const isActive = activeSidebarId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectItem(item)}
              aria-current={isActive ? 'page' : undefined}
              className={`group relative w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-xs font-medium tracking-wide transition-all border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/80 ${
                isActive
                  ? 'hud-sidebar-active text-cyan-100 border-cyan-400/60'
                  : 'bg-slate-950/25 text-slate-400 border-transparent hover:text-slate-100 hover:bg-slate-900/65 hover:border-cyan-500/25'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-gradient-to-b from-cyan-300 via-blue-400 to-violet-400 shadow-[0_0_10px_rgba(34,211,238,0.85)]"
                />
              )}
              <span className="flex items-center gap-3 min-w-0">
                <span
                  aria-hidden="true"
                  className={isActive ? 'text-cyan-300' : 'text-slate-400 group-hover:text-cyan-300 transition-colors'}
                >
                  {SIDEBAR_ICONS[item.id]}
                </span>
                <span className="truncate">{item.label}</span>
              </span>
              {item.id === 'approval-center' && pendingApprovalsCount > 0 && (
                <span className="px-1.5 py-0.5 bg-rose-500 text-white font-mono text-[10px] font-bold rounded-full leading-none tabular-nums shadow-sm shadow-rose-500/40">
                  {pendingApprovalsCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom JARVIS Co-Pilot Standby Card (honest capability boundary — zero fake chat backend) */}
      <div
        role="region"
        aria-label="INFLOURA Co-Pilot Assistant Standby"
        className="rounded-2xl border border-cyan-500/35 bg-gradient-to-b from-slate-900/90 via-hud-surface/95 to-violet-950/45 p-3 shadow-lg shadow-cyan-950/35 space-y-2"
      >
        <div className="flex items-center gap-2.5">
          <div className="relative w-10 h-10 rounded-xl border border-cyan-400/45 bg-slate-950/90 flex items-center justify-center shrink-0 overflow-hidden shadow-inner shadow-cyan-500/25">
            <svg viewBox="0 0 64 64" className="w-8 h-8" aria-hidden="true">
              <defs>
                <radialGradient id="jarvisAura" cx="50%" cy="40%" r="55%">
                  <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.45" />
                  <stop offset="65%" stopColor="#8b5cf6" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="#090d16" stopOpacity="0" />
                </radialGradient>
              </defs>
              <circle cx="32" cy="32" r="28" fill="url(#jarvisAura)" />
              <circle cx="32" cy="24" r="10" fill="none" stroke="#22d3ee" strokeWidth="1.6" />
              <path
                d="M15 52c2.5-9 9.5-14 17-14s14.5 5 17 14"
                fill="none"
                stroke="#38bdf8"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <circle cx="28" cy="23" r="1.4" fill="#67e8f9" />
              <circle cx="36" cy="23" r="1.4" fill="#67e8f9" />
              <circle cx="32" cy="32" r="25" fill="none" stroke="rgba(139,92,246,0.45)" strokeDasharray="3 4" strokeWidth="1" />
            </svg>
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 font-mono text-xs font-bold text-slate-100 tracking-wider">
              <Sparkles className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
              <span>JARVIS</span>
            </div>
            <p className="text-[11px] text-cyan-200/85 leading-snug mt-0.5">
              Your AI Marketing Co-Pilot is ready...
            </p>
          </div>
        </div>

        <p className="text-[10px] font-mono text-slate-400 leading-relaxed border-t border-slate-800/80 pt-2">
          {isReadOnly
            ? 'Standby telemetry link (read-only mode). Conversational LLM chat not active.'
            : 'Standby telemetry link • Inspect persisted trends, drafts, and stage logs.'}
        </p>

        <button
          type="button"
          onClick={() => onSelectItem(SIDEBAR_NAV_ITEMS[1]!)}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-r from-cyan-500/20 via-blue-600/25 to-violet-600/25 border border-cyan-400/50 text-xs font-mono font-semibold text-cyan-100 hover:border-cyan-300 hover:from-cyan-500/30 hover:to-violet-500/35 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/80"
        >
          <span>Inspect Intelligence</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
