import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Bell,
  Hexagon,
  Plus,
  KeyRound,
  ShieldCheck,
  LogOut,
  Menu,
  X,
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
  isAuthenticated?: boolean | undefined;
  isReadOnly?: boolean | undefined;
  operatorRole?: string | null | undefined;
  operatorSubject?: string | null | undefined;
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
  isAuthenticated = false,
  isReadOnly = false,
  operatorRole = null,
  operatorSubject = null,
  onOpenAuthModal,
  onSignOut,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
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

  const avatarInitials = isReadOnly
    ? 'RD'
    : operatorRole === 'ADMIN'
      ? 'AD'
      : operatorRole === 'DEV_OPERATOR'
        ? 'DV'
        : isAuthenticated
          ? 'OP'
          : 'GU';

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
      <div className="relative bg-gradient-to-b from-[#07142b]/95 via-[#050d1f]/90 to-[#040917]/88 border-b border-cyan-400/30 backdrop-blur-xl shadow-[0_10px_36px_rgba(6,182,212,0.16)]">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-300/70 to-transparent"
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
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-300 via-sky-500 to-violet-600 flex items-center justify-center shadow-[0_0_24px_rgba(34,211,238,0.55)] border border-cyan-200/40 flex-shrink-0">
                  <Hexagon className="w-5 h-5 text-slate-950 stroke-[2.3]" />
                </div>
                <div className="min-w-0 overflow-hidden">
                  <div className="font-bold text-base sm:text-lg tracking-[0.16em] text-white flex items-center gap-2 font-mono drop-shadow-[0_0_10px_rgba(34,211,238,0.35)]">
                    <span className="truncate">INFLOURA</span>
                    <span className="hidden xl:inline-block text-[10px] font-semibold uppercase tracking-widest px-2 py-0.5 bg-cyan-950/90 text-cyan-200 border border-cyan-400/50 rounded-full whitespace-nowrap shadow-[0_0_12px_rgba(34,211,238,0.25)]">
                      COMMAND CENTER
                    </span>
                  </div>
                  <p className="hidden lg:block text-[11px] text-cyan-200/80 truncate">
                    AI-Powered Marketing Intelligence &amp; Execution
                  </p>
                </div>
              </button>
            </div>

            {/* Right Status, Notification Bell, Operator Account & Cycle Trigger */}
            <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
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
                className="relative p-2 rounded-xl border border-slate-700/80 bg-slate-900/85 text-slate-300 hover:text-cyan-200 hover:border-cyan-500/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/80"
              >
                <Bell className="w-4 h-4" />
                {pendingApprovalsCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 bg-rose-500 text-white font-mono text-[10px] font-bold rounded-full flex items-center justify-center leading-none tabular-nums shadow-md shadow-rose-500/40">
                    {pendingApprovalsCount}
                  </span>
                )}
              </button>

              {isAuthenticated ? (
                <div
                  className="hidden sm:flex items-center gap-2 bg-slate-900/90 border border-cyan-500/30 rounded-xl px-2.5 py-1 text-xs font-mono"
                  title={operatorSubject ? `Subject: ${operatorSubject}` : undefined}
                >
                  <span className="w-6 h-6 rounded-full bg-gradient-to-br from-cyan-500/30 to-violet-500/40 border border-cyan-400/50 text-cyan-100 text-[10px] font-bold flex items-center justify-center">
                    {avatarInitials}
                  </span>
                  <span className="text-slate-200 font-semibold">
                    {isReadOnly ? 'READONLY DEMO' : operatorRole || 'OPERATOR'}
                  </span>
                  {isReadOnly && onOpenAuthModal ? (
                    <button
                      type="button"
                      onClick={onOpenAuthModal}
                      title="Sign in with an Operator API key for write actions"
                      className="ml-1 text-[10px] text-cyan-300 hover:text-cyan-100 underline underline-offset-2 transition-colors rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/80 whitespace-nowrap"
                    >
                      Operator Sign In
                    </button>
                  ) : (
                    onSignOut && (
                      <button
                        type="button"
                        onClick={onSignOut}
                        aria-label="Sign out operator session"
                        title="Sign Out"
                        className="ml-0.5 text-slate-400 hover:text-rose-400 p-0.5 rounded transition-colors"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                      </button>
                    )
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

              <Button
                variant="primary"
                size="sm"
                disabled={isReadOnly}
                title={isReadOnly ? 'Read-Only Demo: operator key required to start cycles' : undefined}
                leftIcon={<Plus className="w-3.5 h-3.5" />}
                onClick={isAuthenticated ? onOpenNewRunModal : onOpenAuthModal || onOpenNewRunModal}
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
              />
            </div>

            <div className="p-4 border-t border-slate-800 bg-slate-950/85 space-y-2">
              {isAuthenticated ? (
                <div className="flex items-center justify-between text-xs font-mono">
                  <div className="flex items-center gap-1.5 text-slate-200">
                    <ShieldCheck className="w-4 h-4 text-cyan-400" />
                    <span>{isReadOnly ? 'READONLY DEMO' : operatorRole || 'OPERATOR'}</span>
                  </div>
                  {isReadOnly && onOpenAuthModal ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        closeDrawer();
                        onOpenAuthModal();
                      }}
                    >
                      Operator Sign In
                    </Button>
                  ) : (
                    onSignOut && (
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={<LogOut className="w-3.5 h-3.5" />}
                        onClick={() => {
                          closeDrawer();
                          onSignOut();
                        }}
                      >
                        Sign Out
                      </Button>
                    )
                  )}
                </div>
              ) : (
                onOpenAuthModal && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full"
                    leftIcon={<KeyRound className="w-3.5 h-3.5 text-amber-400" />}
                    onClick={() => {
                      closeDrawer();
                      onOpenAuthModal();
                    }}
                  >
                    Sign In with Operator Key
                  </Button>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
