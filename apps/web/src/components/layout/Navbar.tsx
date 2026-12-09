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
  KeyRound,
  ShieldCheck,
  LogOut,
  Film,
} from 'lucide-react';
import { Button } from '../common/Button.js';
import { Badge } from '../common/Badge.js';

export type NavTab = 'runs' | 'video-studio' | 'approvals' | 'intelligence' | 'optimization' | 'system';

interface NavbarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  pendingApprovalsCount?: number;
  isApiHealthy?: boolean;
  onOpenNewRunModal: () => void;
  isAuthenticated?: boolean;
  operatorRole?: string | null;
  operatorSubject?: string | null;
  onOpenAuthModal?: () => void;
  onSignOut?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  onSelectTab,
  pendingApprovalsCount = 0,
  isApiHealthy = true,
  onOpenNewRunModal,
  isAuthenticated = false,
  operatorRole = null,
  operatorSubject = null,
  onOpenAuthModal,
  onSignOut,
}) => {
  const tabs: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: React.ReactNode }> = [
    {
      id: 'runs',
      label: 'Agent Runs',
      icon: <Activity className="w-4 h-4" />,
    },
    {
      id: 'video-studio',
      label: 'Video Studio',
      icon: <Film className="w-4 h-4" />,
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
                    Operator Console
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

            {/* Operator Auth State */}
            {isAuthenticated ? (
              <div
                className="flex items-center gap-1.5 bg-slate-900 border border-slate-700/80 rounded-lg px-2.5 py-1 text-xs font-mono"
                title={operatorSubject ? `Subject: ${operatorSubject}` : undefined}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
                <span className="text-slate-200 font-semibold">{operatorRole || 'OPERATOR'}</span>
                {onSignOut && (
                  <button
                    type="button"
                    onClick={onSignOut}
                    title="Sign Out"
                    className="ml-1 text-slate-500 hover:text-rose-400 p-0.5 rounded transition-colors focus:outline-none"
                  >
                    <LogOut className="w-3 h-3" />
                  </button>
                )}
              </div>
            ) : (
              onOpenAuthModal && (
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<KeyRound className="w-3.5 h-3.5 text-amber-400" />}
                  onClick={onOpenAuthModal}
                >
                  Sign In
                </Button>
              )
            )}

            {/* Launch Cycle Button */}
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Plus className="w-3.5 h-3.5" />}
              onClick={isAuthenticated ? onOpenNewRunModal : (onOpenAuthModal || onOpenNewRunModal)}
            >
              Start Cycle
            </Button>
          </div>
        </div>
      </div>
    </header>
  );
};
