import React from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  Database,
  Layers,
  Sparkles,
  Sliders,
  Plus,
} from 'lucide-react';
import { Badge } from '../common/Badge.js';

export type NavTab = 'runs' | 'approvals' | 'intelligence' | 'optimization' | 'system';

interface NavbarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  pendingApprovalsCount?: number;
  isApiHealthy?: boolean;
  onOpenNewRunModal: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  onSelectTab,
  pendingApprovalsCount = 0,
  isApiHealthy = true,
  onOpenNewRunModal,
}) => {
  const tabs: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: React.ReactNode }> = [
    {
      id: 'runs',
      label: 'Agent Runs',
      icon: <Activity className="w-4 h-4" />,
    },
    {
      id: 'approvals',
      label: 'HITL Approvals',
      icon: <CheckCircle2 className="w-4 h-4" />,
      badge: pendingApprovalsCount > 0 ? (
        <span className="px-1.5 py-0.2 bg-amber-500 text-slate-950 font-mono text-[10px] font-bold rounded-full">
          {pendingApprovalsCount}
        </span>
      ) : undefined,
    },
    {
      id: 'intelligence',
      label: 'Market Intelligence',
      icon: <Sparkles className="w-4 h-4" />,
    },
    {
      id: 'optimization',
      label: 'Optimization & Policies',
      icon: <Sliders className="w-4 h-4" />,
    },
    {
      id: 'system',
      label: 'System Health',
      icon: <Cpu className="w-4 h-4" />,
    },
  ];

  return (
    <header className="sticky top-0 z-40 bg-slate-950/95 border-b border-slate-800 backdrop-blur-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Brand */}
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2.5 cursor-pointer" onClick={() => onSelectTab('runs')}>
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-500 to-blue-600 flex items-center justify-center shadow-md shadow-cyan-500/20">
                <Layers className="w-4 h-4 text-slate-950" />
              </div>
              <div>
                <span className="font-bold text-base tracking-wider text-slate-100 flex items-center gap-1.5 font-mono">
                  INFLOURA
                  <span className="text-[10px] font-normal uppercase tracking-widest px-1.5 py-0.5 bg-cyan-950 text-cyan-400 border border-cyan-800/80 rounded">
                    AI Marketing Console
                  </span>
                </span>
              </div>
            </div>

            {/* Nav Tabs */}
            <nav className="hidden md:flex items-center space-x-1">
              {tabs.map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => onSelectTab(tab.id)}
                    className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-slate-800/90 text-cyan-400 border border-slate-700 shadow-sm'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900/60'
                    }`}
                  >
                    {tab.icon}
                    <span>{tab.label}</span>
                    {tab.badge}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Right Action & Status */}
          <div className="flex items-center gap-3">
            {/* Live API Badge */}
            <div className="hidden sm:flex items-center">
              <Badge variant={isApiHealthy ? 'emerald' : 'rose'} size="sm" pulse={isApiHealthy}>
                <Database className="w-3 h-3 mr-0.5" />
                <span>{isApiHealthy ? 'API ONLINE' : 'API OFFLINE'}</span>
              </Badge>
            </div>

            {/* Launch Cycle Button */}
            <button
              type="button"
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-400 text-slate-950 font-semibold px-3 py-2 text-xs hover:bg-cyan-300 transition-colors"
              onClick={onOpenNewRunModal}
            >
              <Plus className="w-3.5 h-3.5" />
              Start Cycle
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};
