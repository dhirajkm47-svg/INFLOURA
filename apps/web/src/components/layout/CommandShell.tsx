import React, { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { Navbar, type NavTab, type ApiHealthState } from './Navbar.js';
import { GalacticBackdrop } from './GalacticBackdrop.js';
import { CommandCopilotModal, type InflouraCopilotContext } from './CommandCopilotModal.js';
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
  copilotContext?: Partial<InflouraCopilotContext> | undefined;
  isReadOnly?: boolean | undefined;
  workspaceId?: string | undefined;
  onChangeWorkspaceId?: ((wsId: string) => void) | undefined;
  operatorSubject?: string | null | undefined;
  operatorRole?: string | null | undefined;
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
  copilotContext,
  isReadOnly = false,
  workspaceId = 'default',
  onChangeWorkspaceId,
  operatorSubject = null,
  operatorRole = null,
  onOpenAuthModal,
  onSignOut,
  children,
  modals,
}) => {
  const [copilotOpen, setCopilotOpen] = useState(false);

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
    <div className="relative min-h-screen hud-grid-backdrop text-slate-100 flex flex-col font-sans overflow-x-hidden">
      <GalacticBackdrop />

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
        onOpenCopilot={() => setCopilotOpen(true)}
        isReadOnly={isReadOnly}
        workspaceId={workspaceId}
        onChangeWorkspaceId={onChangeWorkspaceId}
        operatorSubject={operatorSubject}
        operatorRole={operatorRole}
        onOpenAuthModal={onOpenAuthModal}
        onSignOut={onSignOut}
      />

      <div className="relative z-10 flex-1 flex w-full max-w-[1600px] mx-auto">
        {/* Desktop Futuristic Left Floating HUD Sidebar Rail (lg+) */}
        <aside
          aria-label="INFLOURA desktop navigation sidebar"
          className="hidden lg:flex lg:flex-col lg:w-60 xl:w-64 shrink-0 lg:py-4 lg:pl-4 lg:pr-1 lg:sticky lg:top-16 lg:h-[calc(100vh-4rem)] lg:overflow-y-auto"
        >
          <div className="relative flex-1 flex flex-col rounded-2xl border border-cyan-400/40 bg-[#040c1f]/65 backdrop-blur-md p-3 shadow-[0_16px_40px_-14px_rgba(0,0,0,0.85),0_0_26px_-10px_rgba(34,211,238,0.28)]">
            <span aria-hidden="true" className="pointer-events-none absolute top-0 left-0 w-3.5 h-3.5 border-t-2 border-l-2 border-cyan-300 rounded-tl-2xl" />
            <span aria-hidden="true" className="pointer-events-none absolute top-0 right-0 w-3.5 h-3.5 border-t-2 border-r-2 border-cyan-300 rounded-tr-2xl" />
            <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 w-3.5 h-3.5 border-b-2 border-l-2 border-cyan-400/80 rounded-bl-2xl" />
            <span aria-hidden="true" className="pointer-events-none absolute bottom-0 right-0 w-3.5 h-3.5 border-b-2 border-r-2 border-violet-400/80 rounded-br-2xl" />
            <CommandSidebar
              activeSidebarId={resolvedSidebarId}
              pendingApprovalsCount={pendingApprovalsCount}
              isReadOnly={isReadOnly}
              onSelectItem={handleSidebarSelect}
              onAskCopilot={() => setCopilotOpen(true)}
            />
          </div>
        </aside>

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 min-w-0 px-4 sm:px-6 lg:px-5 py-4 focus:outline-none"
        >
          {children}
        </main>
      </div>

      {modals}
      <CommandCopilotModal
        isOpen={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        telemetry={{
          apiHealthState,
          isReadOnly,
          pendingApprovalsCount,
          ...copilotContext,
        }}
        onSelectTab={onSelectTab}
      />

      <footer className="relative z-10 bg-[#02050d]/80 border-t border-cyan-500/20 py-3 text-xs font-mono text-slate-400 backdrop-blur-sm">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-center sm:text-left">
          <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
            <span className="text-slate-200 font-semibold">INFLOURA COMMAND CENTER</span>
            <span className="hidden sm:inline text-slate-600">—</span>
            <span>AI MARKETING INTELLIGENCE &amp; EXECUTION</span>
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
