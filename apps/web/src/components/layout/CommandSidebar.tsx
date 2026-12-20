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
  readonly onAskCopilot?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export const CommandSidebar: React.FC<CommandSidebarProps> = ({
  activeSidebarId,
  pendingApprovalsCount = 0,
  isReadOnly = false,
  onSelectItem,
  onAskCopilot,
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

      {/* Bottom Holographic AI Co-Pilot Portrait Card (honest capability boundary — zero fake chat backend) */}
      <div
        role="region"
        aria-label="INFLOURA Co-Pilot Assistant Standby"
        className="relative overflow-hidden rounded-2xl border border-cyan-400/55 bg-gradient-to-b from-slate-900/90 via-[#081329]/95 to-violet-950/65 p-3 shadow-[0_0_28px_-6px_rgba(34,211,238,0.48)] space-y-2.5"
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-cyan-300/80 to-transparent"
        />

        {/* Large Futuristic Holographic Co-Pilot Bust */}
        <div className="relative h-24 w-full rounded-xl border border-cyan-400/35 bg-gradient-to-b from-[#07152e] via-[#0a1c3f] to-[#131130] overflow-hidden flex items-end justify-center shadow-inner shadow-cyan-500/20">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_38%,rgba(34,211,238,0.34),rgba(59,130,246,0.14)_45%,transparent_72%)]"
          />
          <svg viewBox="0 0 180 120" className="w-full h-full relative z-10" aria-hidden="true">
            <defs>
              <linearGradient id="copilotArmor" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.9" />
                <stop offset="55%" stopColor="#3b82f6" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#a855f7" stopOpacity="0.85" />
              </linearGradient>
              <radialGradient id="copilotHalo" cx="50%" cy="42%" r="48%">
                <stop offset="0%" stopColor="#67e8f9" stopOpacity="0.55" />
                <stop offset="70%" stopColor="#3b82f6" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#090d16" stopOpacity="0" />
              </radialGradient>
            </defs>
            <circle cx="90" cy="52" r="48" fill="url(#copilotHalo)" />
            <circle cx="90" cy="54" r="42" fill="none" stroke="rgba(34,211,238,0.45)" strokeWidth="1" strokeDasharray="4 4" />
            <circle cx="90" cy="54" r="34" fill="none" stroke="rgba(168,85,247,0.45)" strokeWidth="1" />
            {/* Futuristic Shoulders & Collar Armor */}
            <path
              d="M36 120 C42 94, 62 84, 90 84 C118 84, 138 94, 144 120 Z"
              fill="rgba(8,24,52,0.9)"
              stroke="url(#copilotArmor)"
              strokeWidth="1.8"
            />
            <path d="M64 89 L90 105 L116 89" fill="none" stroke="#67e8f9" strokeWidth="1.5" strokeOpacity="0.85" />
            <circle cx="90" cy="107" r="3.2" fill="#22d3ee" />
            {/* Neck & Luminous Hair Silhouette */}
            <rect x="82" y="68" width="16" height="18" rx="6" fill="rgba(14,35,68,0.95)" stroke="#38bdf8" strokeWidth="1.2" />
            <path
              d="M58 58 C56 26, 72 16, 90 16 C108 16, 124 26, 122 58 C121 74, 114 82, 108 86 L104 68 C108 58, 108 42, 102 34 C96 27, 84 27, 78 34 C72 42, 72 58, 76 68 L72 86 C66 82, 59 74, 58 58 Z"
              fill="rgba(14,116,144,0.42)"
              stroke="url(#copilotArmor)"
              strokeWidth="1.4"
            />
            {/* Face & Glowing Cyber Visor */}
            <ellipse cx="90" cy="49" rx="16" ry="20" fill="rgba(15,38,72,0.95)" stroke="#67e8f9" strokeWidth="1.4" />
            <path d="M76 47 Q90 43 104 47" fill="none" stroke="#a5f3fc" strokeWidth="1.3" />
            <circle cx="84" cy="48" r="2" fill="#67e8f9" />
            <circle cx="96" cy="48" r="2" fill="#67e8f9" />
            {/* Comms Headset Nodes */}
            <circle cx="71" cy="50" r="4.5" fill="#082f49" stroke="#22d3ee" strokeWidth="1.6" />
            <circle cx="109" cy="50" r="4.5" fill="#082f49" stroke="#a855f7" strokeWidth="1.6" />
            <path d="M71 54 L80 61" stroke="#38bdf8" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </div>

        <div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-mono text-xs font-bold text-slate-100 tracking-wider">
              <Sparkles className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
              <span>INFLOURA CO-PILOT</span>
            </div>
            <span className="px-1.5 py-0.5 rounded border border-cyan-500/40 bg-cyan-950/70 text-[9px] font-mono uppercase tracking-widest text-cyan-300">
              STANDBY
            </span>
          </div>
          <p className="text-[11px] text-cyan-200/90 leading-snug mt-1">
            Your AI Marketing Co-Pilot is ready...
          </p>
        </div>

        <p className="text-[10px] font-mono text-slate-400 leading-relaxed border-t border-cyan-500/20 pt-2">
          {isReadOnly
            ? 'Standby telemetry link (read-only mode). Conversational LLM chat not active.'
            : 'Standby telemetry link • Open persisted Intelligence & signals.'}
        </p>

        <button
          type="button"
          onClick={() => {
            if (onAskCopilot) {
              onAskCopilot();
            } else {
              onSelectItem(SIDEBAR_NAV_ITEMS[1]!);
            }
          }}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-full bg-gradient-to-r from-cyan-500/35 via-blue-600/45 to-violet-600/35 border border-cyan-300/75 text-xs font-mono font-semibold text-white shadow-[0_0_18px_-4px_rgba(34,211,238,0.65)] hover:border-cyan-200 hover:from-cyan-400/45 hover:to-violet-500/45 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/80"
        >
          <span>Ask Co-Pilot</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
