import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Bell,
  ChevronDown,
  Plus,
  Menu,
  X,
  KeyRound,
  LogOut,
  Building2,
} from 'lucide-react';
import { Button } from '../common/Button.js';
import { Badge, type BadgeVariant } from '../common/Badge.js';
import {
  CommandSidebar,
  SIDEBAR_NAV_ITEMS,
  type SidebarNavId,
  type SidebarNavItem,
} from './CommandSidebar.js';

export type NavTab = 'runs' | 'video-studio' | 'approvals' | 'intelligence' | 'optimization' | 'system';
export type ApiHealthState = 'checking' | 'online' | 'offline';
export const DESKTOP_BREAKPOINT_MEDIA_QUERY = '(min-width: 768px)';

export function registerDesktopBreakpointListener(
  matchMediaFn: ((query: string) => MediaQueryList) | undefined,
  onDesktopCrossed: () => void
): () => void {
  if (!matchMediaFn) return () => {};
  const mediaQuery = matchMediaFn(DESKTOP_BREAKPOINT_MEDIA_QUERY);

  const handleChange = (matches: boolean) => {
    if (matches) {
      onDesktopCrossed();
    }
  };

  if (mediaQuery.matches) {
    handleChange(true);
  }

  const onEvent = (event: MediaQueryListEvent) => {
    handleChange(event.matches);
  };

  if (typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', onEvent);
    return () => {
      mediaQuery.removeEventListener('change', onEvent);
    };
  }

  if (typeof mediaQuery.addListener === 'function') {
    mediaQuery.addListener(onEvent);
    return () => {
      mediaQuery.removeListener(onEvent);
    };
  }

  return () => {};
}

export interface NavItemConfig {
  id: NavTab;
  label: string;
}

export const COMMAND_CENTER_TABS: NavItemConfig[] = [
  { id: 'runs', label: 'Agent Runs' },
  { id: 'approvals', label: 'HITL Approvals' },
  { id: 'intelligence', label: 'Market Intelligence' },
  { id: 'optimization', label: 'Optimization & Policies' },
  { id: 'system', label: 'System Health' },
];

export function resolveApiHealthPresentation(state: ApiHealthState): {
  label: string;
  operationalLabel: string;
  variant: BadgeVariant;
  pulse: boolean;
} {
  switch (state) {
    case 'online':
      return {
        label: 'API ONLINE',
        operationalLabel: 'All Systems Operational',
        variant: 'emerald',
        pulse: true,
      };
    case 'offline':
      return {
        label: 'API OFFLINE',
        operationalLabel: 'System Degraded / Offline',
        variant: 'rose',
        pulse: false,
      };
    case 'checking':
    default:
      return {
        label: 'CHECKING',
        operationalLabel: 'Checking Telemetry',
        variant: 'cyan',
        pulse: false,
      };
  }
}

export interface NavbarProps {
  activeTab: NavTab;
  activeSidebarId?: SidebarNavId | undefined;
  onSelectTab: (tab: NavTab) => void;
  onSelectSidebarItem?: ((item: SidebarNavItem) => void) | undefined;
  pendingApprovalsCount?: number | undefined;
  apiHealthState?: ApiHealthState | undefined;
  onOpenNewRunModal: () => void;
  onOpenCopilot?: (() => void) | undefined;
  isReadOnly?: boolean | undefined;
  workspaceId?: string | undefined;
  onChangeWorkspaceId?: ((wsId: string) => void) | undefined;
  operatorSubject?: string | null | undefined;
  operatorRole?: string | null | undefined;
  onOpenAuthModal?: (() => void) | undefined;
  onSignOut?: (() => void) | undefined;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  activeSidebarId,
  onSelectTab,
  onSelectSidebarItem,
  pendingApprovalsCount = 0,
  apiHealthState = 'checking',
  onOpenNewRunModal,
  onOpenCopilot,
  isReadOnly = false,
  workspaceId = 'default',
  onChangeWorkspaceId,
  operatorSubject = null,
  operatorRole = null,
  onOpenAuthModal,
  onSignOut,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [workspaceDraft, setWorkspaceDraft] = useState(workspaceId);
  useEffect(() => {
    setWorkspaceDraft(workspaceId);
  }, [workspaceId]);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);
  const isMobileMenuOpenRef = useRef(false);
  isMobileMenuOpenRef.current = mobileMenuOpen;

  const healthMeta = resolveApiHealthPresentation(apiHealthState);
  const resolvedSidebarId: SidebarNavId =
    activeSidebarId ??
    SIDEBAR_NAV_ITEMS.find((item) => item.targetTab === activeTab)?.id ??
    'command-center';


  const closeDrawer = useCallback(() => {
    setMobileMenuOpen(false);
  }, []);

  const handleSelectSidebar = (item: SidebarNavItem) => {
    if (onSelectSidebarItem) {
      onSelectSidebarItem(item);
    } else {
      onSelectTab(item.targetTab);
    }
    setMobileMenuOpen(false);
  };

  useEffect(() => {
    const matchMediaFn =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia.bind(window)
        : undefined;

    return registerDesktopBreakpointListener(matchMediaFn, () => {
      if (!isMobileMenuOpenRef.current) return;
      // Keep tablet access available; close drawer when crossing to desktop lg+
      if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
        setMobileMenuOpen(false);
      }
    });
  }, []);

  useEffect(() => {
    if (mobileMenuOpen) {
      wasOpenRef.current = true;
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';

      const frame = window.requestAnimationFrame(() => {
        drawerCloseRef.current?.focus();
      });

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeDrawer();
          return;
        }
        if (e.key === 'Tab' && drawerRef.current) {
          const focusables = Array.from(
            drawerRef.current.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          );
          if (focusables.length === 0) return;
          const first = focusables[0]!;
          const last = focusables[focusables.length - 1]!;
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      };

      window.addEventListener('keydown', handleKeyDown);
      return () => {
        window.cancelAnimationFrame(frame);
        document.body.style.overflow = previousOverflow;
        window.removeEventListener('keydown', handleKeyDown);
      };
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      triggerRef.current?.focus();
    }
    return undefined;
  }, [mobileMenuOpen, closeDrawer]);

  return (
    <header className="sticky top-0 z-40">
      <div className="relative bg-gradient-to-b from-[#02050d]/82 via-[#03091a]/52 to-transparent border-b border-cyan-400/20 backdrop-blur-sm">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-300/65 to-transparent"
        />
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6">
          <div className="flex items-center justify-between h-16 gap-3">
            {/* Brand Lockup + Responsive Navigation Toggle */}
            <div className="flex items-center gap-3 min-w-0">
              <button
                ref={triggerRef}
                type="button"
                onClick={() => setMobileMenuOpen((open) => !open)}
                aria-expanded={mobileMenuOpen}
                aria-controls="mobile-command-nav"
                aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
                className="lg:hidden inline-flex items-center justify-center p-2 rounded-lg border border-cyan-400/45 bg-slate-900/90 text-cyan-200 hover:border-cyan-300 hover:text-white transition-colors"
              >
                {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={() => onSelectTab('runs')}
                className="flex items-center gap-3 text-left rounded-lg py-1 pr-2 hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/75 transition-opacity min-w-0"
              >
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-400/20 via-sky-500/25 to-violet-600/25 flex items-center justify-center shadow-[0_0_24px_rgba(34,211,238,0.48)] border border-cyan-300/50 flex-shrink-0">
                  <svg viewBox="0 0 32 32" className="w-7 h-7" aria-hidden="true">
                    <defs>
                      <linearGradient id="inflouraMarkGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stopColor="#67e8f9" />
                        <stop offset="100%" stopColor="#38bdf8" />
                      </linearGradient>
                    </defs>
                    <path d="M16 4 L27 11 L21 15 L16 11.5 L11 15 L5 11 Z" fill="url(#inflouraMarkGrad)" />
                    <path d="M5 17 L16 24 L27 17 L23 24 L16 28 L9 24 Z" fill="#22d3ee" opacity="0.88" />
                    <path d="M10 16 L22 16" stroke="#a5f3fc" strokeWidth="2.4" strokeLinecap="round" />
                  </svg>
                </div>
                <div className="min-w-0 overflow-hidden">
                  <div className="font-bold text-base sm:text-lg tracking-[0.16em] text-white flex items-center gap-2 font-mono drop-shadow-[0_0_12px_rgba(34,211,238,0.45)]">
                    <span className="truncate">INFLOURA COMMAND CENTER</span>
                    <span className="hidden xl:inline-block text-[9px] font-semibold uppercase tracking-widest px-2 py-0.5 bg-cyan-950/75 text-cyan-200 border border-cyan-400/45 rounded-full whitespace-nowrap">
                      PLAN • CREATE • APPROVE • EXECUTE
                    </span>
                  </div>
                  <p className="hidden lg:block text-[11px] text-cyan-100/80 truncate">
                    AI MARKETING INTELLIGENCE &amp; EXECUTION
                  </p>
                </div>
              </button>
            </div>

            {/* Right Status, Notification Bell, Operator Pill & Cycle Trigger */}
            <div className="flex items-center gap-2 sm:gap-2.5 flex-shrink-0 relative">
              <div className="hidden lg:flex items-center">
                <Badge variant={healthMeta.variant} size="sm" pulse={healthMeta.pulse}>
                  <span>{healthMeta.operationalLabel}</span>
                </Badge>
              </div>

              <button
                type="button"
                onClick={() => onSelectTab('approvals')}
                aria-label={`Approval Center notifications (${pendingApprovalsCount} pending)`}
                title={`${pendingApprovalsCount} pending HITL approval request(s)`}
                className="relative p-2 rounded-full border border-cyan-400/35 bg-[#061126]/75 text-slate-200 hover:text-cyan-200 hover:border-cyan-300/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/80"
              >
                <Bell className="w-4 h-4" />
                {pendingApprovalsCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 bg-rose-500 text-white font-mono text-[10px] font-bold rounded-full flex items-center justify-center leading-none tabular-nums shadow-md shadow-rose-500/40">
                    {pendingApprovalsCount}
                  </span>
                )}
              </button>

              <div className="relative hidden sm:block">
                <button
                  type="button"
                  onClick={() => setProfileMenuOpen((open) => !open)}
                  aria-expanded={profileMenuOpen}
                  aria-label="Operator session and workspace"
                  className="inline-flex items-center gap-2 rounded-full border border-cyan-400/35 bg-[#061126]/75 pl-1.5 pr-2.5 py-1 text-[10px] font-mono tracking-wider text-cyan-100 hover:border-cyan-300/65 transition-colors"
                >
                  <span className="w-6 h-6 rounded-full bg-gradient-to-br from-cyan-400/35 to-violet-500/40 border border-cyan-300/60 flex items-center justify-center text-[10px] font-bold text-white">
                    {isReadOnly ? 'RO' : 'OP'}
                  </span>
                  <span>
                    {operatorSubject ? `${operatorSubject} (${workspaceId})` : isReadOnly ? 'READONLY DEMO' : `WS: ${workspaceId}`}
                  </span>
                  <ChevronDown className="w-3 h-3 text-cyan-300" />
                </button>
                {profileMenuOpen && (
                  <div className="absolute right-0 mt-2 w-72 rounded-xl border border-cyan-400/45 bg-[#040c1f]/95 p-3 shadow-2xl shadow-black/80 text-xs font-mono space-y-2.5 z-50 backdrop-blur-md">
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-widest text-cyan-300 font-semibold">
                      <span>Session Posture</span>
                      {operatorRole && <span className="text-emerald-300">{operatorRole}</span>}
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      {isReadOnly
                        ? 'Public read-only telemetry mode active. Sign in with an API key to enable mutations.'
                        : 'Operator session active. CampaignBrief stays DRY_RUN_EXPORT & Instagram MOCK-gated.'}
                    </p>
                    <div className="space-y-1 pt-1 border-t border-slate-800">
                      <label className="flex items-center gap-1.5 text-[10px] text-slate-400 uppercase">
                        <Building2 className="w-3 h-3 text-cyan-400" />
                        <span>Active Workspace (x-workspace-id)</span>
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={workspaceDraft}
                          onChange={(e) => setWorkspaceDraft(e.target.value)}
                          placeholder="default"
                          aria-label="Workspace ID"
                          className="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded-md px-2 py-1 text-[11px] text-slate-100 focus:outline-none focus:border-cyan-400"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const nextWs = workspaceDraft.trim() || 'default';
                            setWorkspaceDraft(nextWs);
                            onChangeWorkspaceId?.(nextWs);
                          }}
                          className="px-2 py-1 rounded-md border border-cyan-500/45 bg-cyan-950/60 text-[10px] text-cyan-200 hover:text-white hover:border-cyan-400"
                        >
                          Apply
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-col gap-1.5 pt-1 border-t border-slate-800">
                      {onOpenAuthModal && (
                        <button
                          type="button"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            onOpenAuthModal();
                          }}
                          className="w-full flex items-center gap-2 text-left px-2.5 py-1.5 rounded-lg border border-cyan-500/35 bg-cyan-950/45 text-cyan-200 hover:text-white hover:border-cyan-400 transition-colors"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          <span>{operatorSubject ? 'Switch / Re-Auth API Key' : 'Operator API Key Sign In'}</span>
                        </button>
                      )}
                      {onSignOut && (
                        <button
                          type="button"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            onSignOut();
                          }}
                          className="w-full flex items-center gap-2 text-left px-2.5 py-1.5 rounded-lg border border-rose-500/30 bg-rose-950/35 text-rose-200 hover:text-white hover:border-rose-400 transition-colors"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          <span>Sign Out Session</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          onSelectTab('system');
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-900/60 text-slate-300 hover:text-white hover:border-cyan-400/50 transition-colors"
                      >
                        Inspect System Health →
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <Button
                variant="primary"
                size="sm"
                disabled={isReadOnly}
                title={isReadOnly ? 'Public read-only mode' : undefined}
                leftIcon={<Plus className="w-3.5 h-3.5" />}
                onClick={onOpenNewRunModal}
              >
                <span className="hidden sm:inline">Start Cycle</span>
                <span className="sm:hidden">Cycle</span>
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Accessible Mobile & Tablet Navigation Drawer (< lg) */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex hud-fade-in">
          <div
            aria-hidden="true"
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
            onClick={closeDrawer}
          />
          <div
            ref={drawerRef}
            id="mobile-command-nav"
            role="dialog"
            aria-modal="true"
            aria-label="INFLOURA COMMAND CENTER Navigation"
            className="relative z-10 w-80 max-w-[85vw] bg-hud-surface border-r border-cyan-500/35 h-full flex flex-col shadow-2xl shadow-black hud-panel-enter"
          >
            <div className="px-4 py-4 border-b border-slate-800 bg-slate-950/85 flex items-center justify-between gap-2">
              <div>
                <div className="font-mono font-bold text-sm tracking-wider text-slate-100">
                  INFLOURA COMMAND CENTER
                </div>
                <div className="font-mono text-[10px] tracking-widest text-cyan-400 mt-0.5">
                  PLAN • CREATE • APPROVE • EXECUTE
                </div>
              </div>
              <button
                ref={drawerCloseRef}
                type="button"
                onClick={closeDrawer}
                aria-label="Close navigation menu"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between">
              <span className="text-[11px] font-mono text-slate-400">System Telemetry</span>
              <Badge variant={healthMeta.variant} size="sm" pulse={healthMeta.pulse}>
                <span>{healthMeta.label}</span>
              </Badge>
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              <CommandSidebar
                activeSidebarId={resolvedSidebarId}
                pendingApprovalsCount={pendingApprovalsCount}
                isReadOnly={isReadOnly}
                onSelectItem={handleSelectSidebar}
                onAskCopilot={() => {
                  closeDrawer();
                  onOpenCopilot?.();
                }}
              />
            </div>

            <div className="p-4 border-t border-slate-800 bg-slate-950/85 space-y-2">
              <div className="hidden sm:flex items-center rounded-full border border-cyan-400/30 bg-cyan-950/40 px-3 py-1 text-[10px] font-mono tracking-widest text-cyan-200">PUBLIC ACCESS</div>
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
