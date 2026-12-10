import React from 'react';
import { ShieldAlert } from 'lucide-react';
import { Navbar, type NavTab, type ApiHealthState } from './Navbar.js';
import {
  CommandSidebar,
  SIDEBAR_NAV_ITEMS,
  type SidebarNavId,
  type SidebarNavItem,
} from './CommandSidebar.js';

export interface CommandShellProps {
  activeTab: NavTab;
  activeSidebarId?: SidebarNavId | undefined;
  onSelectTab: (tab: NavTab) => void;
  onSelectSidebarItem?: ((item: SidebarNavItem) => void) | undefined;
  pendingApprovalsCount?: number | undefined;
  apiHealthState: ApiHealthState;
  onOpenNewRunModal: () => void;
  isAuthenticated: boolean;
  isReadOnly?: boolean | undefined;
  operatorRole?: string | null | undefined;
  operatorSubject?: string | null | undefined;
  onOpenAuthModal?: (() => void) | undefined;
  onSignOut?: (() => void) | undefined;
  children: React.ReactNode;
  modals?: React.ReactNode | undefined;
}

export const CommandShell: React.FC<CommandShellProps> = ({
  activeTab,
  activeSidebarId,
  onSelectTab,
  onSelectSidebarItem,
  pendingApprovalsCount = 0,
  apiHealthState,
  onOpenNewRunModal,
  isAuthenticated,
  isReadOnly = false,
  operatorRole = null,
  operatorSubject = null,
  onOpenAuthModal,
  onSignOut,
  children,
  modals,
}) => {
  const resolvedSidebarId: SidebarNavId =
    activeSidebarId ??
    SIDEBAR_NAV_ITEMS.find((item) => item.targetTab === activeTab)?.id ??
    'command-center';

  const handleSidebarSelect = (item: SidebarNavItem) => {
    if (onSelectSidebarItem) {
      onSelectSidebarItem(item);
    } else {
      onSelectTab(item.targetTab);
    }
  };

  return (
    <div className="min-h-screen hud-grid-backdrop text-slate-100 flex flex-col font-sans">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-cyan-500 focus:text-slate-950 focus:font-mono focus:text-xs focus:font-bold"
      >
        Skip to command workspace
      </a>

      <Navbar
        activeTab={activeTab}
        activeSidebarId={resolvedSidebarId}
        onSelectTab={onSelectTab}
        onSelectSidebarItem={handleSidebarSelect}
        pendingApprovalsCount={pendingApprovalsCount}
        apiHealthState={apiHealthState}
        onOpenNewRunModal={onOpenNewRunModal}
        isAuthenticated={isAuthenticated}
        isReadOnly={isReadOnly}
        operatorRole={operatorRole}
        operatorSubject={operatorSubject}
        onOpenAuthModal={onOpenAuthModal}
        onSignOut={onSignOut}
      />

      <div className="flex-1 flex w-full max-w-[1600px] mx-auto">
        {/* Desktop Futuristic Left Sidebar (lg+) */}
        <aside
          aria-label="INFLOURA desktop navigation sidebar"
          className="hidden lg:flex lg:flex-col lg:w-60 xl:w-64 shrink-0 border-r border-cyan-400/25 bg-[#050d1e]/75 backdrop-blur-xl p-3 shadow-[6px_0_30px_-14px_rgba(34,211,238,0.2)] lg:sticky lg:top-16 lg:h-[calc(100vh-4rem)] lg:overflow-y-auto"
        >
          <CommandSidebar
            activeSidebarId={resolvedSidebarId}
            pendingApprovalsCount={pendingApprovalsCount}
            isReadOnly={isReadOnly}
            onSelectItem={handleSidebarSelect}
          />
        </aside>

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 min-w-0 px-4 sm:px-6 lg:px-6 py-5 focus:outline-none"
        >
          {children}
        </main>
      </div>

      {modals}

      <footer className="bg-hud-abyss/95 border-t border-cyan-500/20 py-3.5 text-xs font-mono text-slate-400">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-center sm:text-left">
          <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
            <span className="text-slate-200 font-semibold">INFLOURA</span>
            <span className="hidden sm:inline text-slate-600">—</span>
            <span>AI-POWERED MARKETING INTELLIGENCE &amp; EXECUTION</span>
            <span className="hidden md:inline text-cyan-400/80 text-[11px]">
              • PLAN • CREATE • APPROVE • EXECUTE
            </span>
          </div>
          <div className="flex items-center gap-3 text-slate-400">
            <span className="inline-flex items-center gap-1 text-amber-300/90 text-[11px]">
              <ShieldAlert className="w-3 h-3 text-amber-400" />
              <span>IG Execution: MOCK (Safe Mode)</span>
            </span>
            <span className="hidden sm:inline text-slate-600">•</span>
            <span>Fastify API v1 • SQLite Checkpoints • React 18 Console</span>
          </div>
        </div>
      </footer>
    </div>
  );
};
