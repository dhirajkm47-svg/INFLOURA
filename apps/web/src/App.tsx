import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Lock, KeyRound } from 'lucide-react';
import type {
  ApprovalRequest,
  MarketingCycle,
  MarketingOpportunity,
  OperatorIdentity,
  TrendRecord,
} from '@infloura/schemas';
import { CommandShell } from './components/layout/CommandShell.js';
import type { NavTab, ApiHealthState } from './components/layout/Navbar.js';
import type { SidebarNavId, SidebarNavItem } from './components/layout/CommandSidebar.js';
import { CommandOverviewDeck } from './components/command/CommandOverviewDeck.js';
import { HudPanel } from './components/hud/HudPanel.js';
import { HudReveal } from './components/hud/MotionPrimitive.js';
import { RunsPage } from './pages/RunsPage.js';
import { ApprovalsPage } from './pages/ApprovalsPage.js';
import { IntelligencePage } from './pages/IntelligencePage.js';
import { OptimizationPage } from './pages/OptimizationPage.js';
import { SystemPage } from './pages/SystemPage.js';
import { VideoStudioPage } from './pages/VideoStudioPage.js';
import { CycleLauncherModal } from './components/cycles/CycleLauncherModal.js';
import { OperatorAuthModal } from './components/auth/OperatorAuthModal.js';
import { Button } from './components/common/Button.js';
import { healthApi } from './api/health.js';
import { approvalsApi } from './api/approvals.js';
import { cyclesApi } from './api/cycles.js';
import { intelligenceApi, type InstaFlowMetricsResponse } from './api/intelligence.js';
import { authApi } from './api/auth.js';
import {
  clearStoredApiKey,
  getSessionEpoch,
  getStoredApiKey,
  onUnauthorized,
} from './api/client.js';

export interface OverviewSettledSnapshot {
  readonly cycles: MarketingCycle[] | null;
  readonly cyclesError: string | null;
  readonly approvals: ApprovalRequest[] | null;
  readonly approvalsError: string | null;
  readonly metricsResponse: InstaFlowMetricsResponse | null;
  readonly metricsError: string | null;
}

export const EMPTY_OVERVIEW_SNAPSHOT: OverviewSettledSnapshot = {
  cycles: null,
  cyclesError: null,
  approvals: null,
  approvalsError: null,
  metricsResponse: null,
  metricsError: null,
};

export interface OverviewSignalsSnapshot {
  readonly trends: TrendRecord[] | null;
  readonly trendsError: string | null;
  readonly opportunities: MarketingOpportunity[] | null;
  readonly opportunitiesError: string | null;
}

export const EMPTY_OVERVIEW_SIGNALS: OverviewSignalsSnapshot = {
  trends: null,
  trendsError: null,
  opportunities: null,
  opportunitiesError: null,
};

export interface InvalidatedSessionOverviewState {
  readonly nextRequestSeq: number;
  readonly isRunsOverviewActive: false;
  readonly isAuthenticated: false;
  readonly operatorIdentity: null;
  readonly pendingApprovalsCount: 0;
  readonly overviewSnapshot: OverviewSettledSnapshot;
  readonly isOverviewLoading: true;
  readonly isAuthModalOpen: true;
}

export function createInvalidatedSessionOverviewState(
  currentSeq: number
): InvalidatedSessionOverviewState {
  return {
    nextRequestSeq: currentSeq + 1,
    isRunsOverviewActive: false,
    isAuthenticated: false,
    operatorIdentity: null,
    pendingApprovalsCount: 0,
    overviewSnapshot: { ...EMPTY_OVERVIEW_SNAPSHOT },
    isOverviewLoading: true,
    isAuthModalOpen: true,
  };
}

export function canApplyOverviewResponse(params: {
  readonly requestId: number;
  readonly currentSeq: number;
  readonly requestEpoch?: number | undefined;
  readonly currentEpoch?: number | undefined;
  readonly isRunsOverviewActive: boolean;
  readonly isProductionGated: boolean;
}): boolean {
  const epochMatches =
    params.requestEpoch === undefined ||
    params.currentEpoch === undefined ||
    params.requestEpoch === params.currentEpoch;
  return (
    epochMatches &&
    !params.isProductionGated &&
    params.isRunsOverviewActive &&
    params.requestId === params.currentSeq
  );
}

export function shouldAcceptSessionUnauthorizedEvent(
  originEpoch: number | undefined,
  currentEpoch: number,
  isDevMode: boolean
): boolean {
  if (isDevMode) {
    return false;
  }
  return originEpoch === undefined || originEpoch === currentEpoch;
}

export function canApplyVerificationOutcome(params: {
  readonly requestSeq: number;
  readonly currentSeq: number;
  readonly requestEpoch: number;
  readonly currentEpoch: number;
}): boolean {
  return (
    params.requestSeq === params.currentSeq &&
    params.requestEpoch === params.currentEpoch
  );
}

export function canApplyBackgroundHealthUpdate(params: {
  readonly requestSeq: number;
  readonly currentSeq: number;
}): boolean {
  return params.requestSeq === params.currentSeq;
}

export function canApplyBackgroundPendingCount(params: {
  readonly requestSeq: number;
  readonly currentSeq: number;
  readonly requestEpoch: number;
  readonly currentEpoch: number;
  readonly isAuthenticatedNow: boolean;
  readonly isDevMode: boolean;
}): boolean {
  return (
    params.requestSeq === params.currentSeq &&
    params.requestEpoch === params.currentEpoch &&
    (params.isAuthenticatedNow || params.isDevMode)
  );
}

export function canTriggerHealthRecovery(params: {
  readonly requestSeq: number;
  readonly currentSeq: number;
  readonly requestEpoch: number;
  readonly currentEpoch: number;
  readonly wasOffline: boolean;
  readonly nextHealth: ApiHealthState;
  readonly isRunsOverviewActive: boolean;
  readonly isAuthenticatedNow: boolean;
  readonly isDevMode: boolean;
}): boolean {
  return (
    params.wasOffline &&
    params.nextHealth === 'online' &&
    params.requestSeq === params.currentSeq &&
    params.requestEpoch === params.currentEpoch &&
    params.isRunsOverviewActive &&
    (params.isAuthenticatedNow || params.isDevMode)
  );
}

export function resolveInitialAuthState(isDevMode: boolean): boolean {
  return Boolean(isDevMode);
}

export function shouldMountCommandOverview(
  isProductionGated: boolean,
  activeTab: NavTab
): boolean {
  return !isProductionGated && activeTab === 'runs';
}

function formatEndpointError(reason: unknown, fallback: string): string {
  if (reason instanceof Error && reason.message.trim().length > 0) {
    return reason.message.trim();
  }
  return fallback;
}

export function mapSettledOverviewResults(results: {
  readonly cyclesResult: PromiseSettledResult<MarketingCycle[]>;
  readonly approvalsResult: PromiseSettledResult<ApprovalRequest[]>;
  readonly metricsResult: PromiseSettledResult<InstaFlowMetricsResponse>;
}): OverviewSettledSnapshot {
  return {
    cycles: results.cyclesResult.status === 'fulfilled' ? results.cyclesResult.value : null,
    cyclesError:
      results.cyclesResult.status === 'rejected'
        ? formatEndpointError(results.cyclesResult.reason, 'Failed to fetch marketing cycles.')
        : null,
    approvals: results.approvalsResult.status === 'fulfilled' ? results.approvalsResult.value : null,
    approvalsError:
      results.approvalsResult.status === 'rejected'
        ? formatEndpointError(results.approvalsResult.reason, 'Failed to fetch approval queue.')
        : null,
    metricsResponse:
      results.metricsResult.status === 'fulfilled' ? results.metricsResult.value : null,
    metricsError:
      results.metricsResult.status === 'rejected'
        ? formatEndpointError(results.metricsResult.reason, 'Failed to fetch InstaFlow metrics.')
        : null,
  };
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>('runs');
  const [activeSidebarId, setActiveSidebarId] = useState<SidebarNavId>('command-center');
  const [intelligenceSubTabRequest, setIntelligenceSubTabRequest] = useState<{
    subTab: 'trends' | 'opportunities' | 'telemetry';
    nonce: number;
  }>({ subTab: 'trends', nonce: 0 });
  const runsDetailSectionRef = useRef<HTMLDivElement | null>(null);
  const [isLauncherOpen, setIsLauncherOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);
  const [apiHealthState, setApiHealthState] = useState<ApiHealthState>('checking');
  const [overviewSnapshot, setOverviewSnapshot] = useState<OverviewSettledSnapshot>(
    EMPTY_OVERVIEW_SNAPSHOT
  );
  const [overviewSignals, setOverviewSignals] = useState<OverviewSignalsSnapshot>(
    EMPTY_OVERVIEW_SIGNALS
  );
  const [isOverviewLoading, setIsOverviewLoading] = useState<boolean>(true);
  const [runsLaunchSignal, setRunsLaunchSignal] = useState<{ nonce: number; cycleId?: string } | undefined>(
    undefined
  );

  const isMountedRef = useRef<boolean>(true);
  const overviewRequestSeqRef = useRef<number>(0);
  const verifySeqRef = useRef<number>(0);
  const backgroundStatusSeqRef = useRef<number>(0);
  const isRunsOverviewActiveRef = useRef<boolean>(false);
  const prevApiHealthRef = useRef<ApiHealthState>('checking');

  // Operator Auth State (fail-closed in production until server verification succeeds)
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() =>
    resolveInitialAuthState(import.meta.env.DEV)
  );
  const isAuthenticatedRef = useRef<boolean>(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const [operatorIdentity, setOperatorIdentity] = useState<OperatorIdentity | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      overviewRequestSeqRef.current++;
      verifySeqRef.current++;
      backgroundStatusSeqRef.current++;
    };
  }, []);

  const resetSessionState = useCallback(() => {
    // clearStoredApiKey() clears memory + sessionStorage and advances sessionEpoch once synchronously
    clearStoredApiKey();
    const reset = createInvalidatedSessionOverviewState(overviewRequestSeqRef.current);
    overviewRequestSeqRef.current = reset.nextRequestSeq;
    verifySeqRef.current++;
    backgroundStatusSeqRef.current++;
    isAuthenticatedRef.current = false;
    isRunsOverviewActiveRef.current = reset.isRunsOverviewActive;
    if (!isMountedRef.current) return;
    setIsAuthenticated(reset.isAuthenticated);
    setOperatorIdentity(reset.operatorIdentity);
    setPendingApprovalsCount(reset.pendingApprovalsCount);
    setOverviewSnapshot(reset.overviewSnapshot);
    setOverviewSignals(EMPTY_OVERVIEW_SIGNALS);
    setIsOverviewLoading(reset.isOverviewLoading);
    setIsAuthModalOpen(reset.isAuthModalOpen);
  }, []);

  // Bounded overview fetch: executes only on authenticated Runs mount/return, cycle launch, or API recovery
  const fetchOverviewData = useCallback(async () => {
    const canStartFetch = isAuthenticatedRef.current || import.meta.env.DEV;
    if (!canStartFetch || !isRunsOverviewActiveRef.current) {
      return;
    }

    const requestEpoch = getSessionEpoch();
    const requestId = ++overviewRequestSeqRef.current;

    const [cyclesResult, approvalsResult, metricsResult, trendsResult, opportunitiesResult] =
      await Promise.allSettled([
        cyclesApi.listCycles({ limit: 50 }),
        approvalsApi.listApprovals({ limit: 50 }),
        intelligenceApi.getInstaFlowMetrics(),
        intelligenceApi.listTrends({ limit: 5 }),
        intelligenceApi.listOpportunities({ limit: 5 }),
      ]);

    const productionGatedNow = !import.meta.env.DEV && !isAuthenticatedRef.current;
    if (
      !isMountedRef.current ||
      !canApplyOverviewResponse({
        requestId,
        currentSeq: overviewRequestSeqRef.current,
        requestEpoch,
        currentEpoch: getSessionEpoch(),
        isRunsOverviewActive: isRunsOverviewActiveRef.current,
        isProductionGated: productionGatedNow,
      })
    ) {
      return;
    }

    const mapped = mapSettledOverviewResults({
      cyclesResult,
      approvalsResult,
      metricsResult,
    });
    setOverviewSnapshot(mapped);
    setOverviewSignals({
      trends: trendsResult.status === 'fulfilled' ? trendsResult.value : null,
      trendsError:
        trendsResult.status === 'rejected'
          ? formatEndpointError(trendsResult.reason, 'Failed to fetch trend signals.')
          : null,
      opportunities: opportunitiesResult.status === 'fulfilled' ? opportunitiesResult.value : null,
      opportunitiesError:
        opportunitiesResult.status === 'rejected'
          ? formatEndpointError(opportunitiesResult.reason, 'Failed to fetch market opportunities.')
          : null,
    });
    if (mapped.approvals) {
      setPendingApprovalsCount(mapped.approvals.filter((a) => a.status === 'PENDING').length);
    }
    setIsOverviewLoading(false);
  }, []);

  // Background check for health & pending approvals badge (does NOT poll cycles or intelligence metrics every 5s)
  const checkBackgroundStatus = useCallback(async () => {
    const bgSeq = ++backgroundStatusSeqRef.current;
    const bgEpoch = getSessionEpoch();

    try {
      const live = await healthApi.getLiveness().catch(() => null);
      if (
        !isMountedRef.current ||
        !canApplyBackgroundHealthUpdate({
          requestSeq: bgSeq,
          currentSeq: backgroundStatusSeqRef.current,
        })
      ) {
        return;
      }

      const nextHealth: ApiHealthState = live?.status === 'ok' ? 'online' : 'offline';
      const wasOffline = prevApiHealthRef.current === 'offline';
      prevApiHealthRef.current = nextHealth;
      setApiHealthState(nextHealth);

      // Trigger recovery only for an active, matching session on offline->online transition
      if (
        canTriggerHealthRecovery({
          requestSeq: bgSeq,
          currentSeq: backgroundStatusSeqRef.current,
          requestEpoch: bgEpoch,
          currentEpoch: getSessionEpoch(),
          wasOffline,
          nextHealth,
          isRunsOverviewActive: isRunsOverviewActiveRef.current,
          isAuthenticatedNow: isAuthenticatedRef.current,
          isDevMode: import.meta.env.DEV,
        })
      ) {
        void fetchOverviewData();
      }

      // Only query protected approvals badge when authenticated or in dev, and guard commit against session invalidation
      if ((isAuthenticatedRef.current || import.meta.env.DEV) && bgEpoch === getSessionEpoch()) {
        const pending = await approvalsApi
          .listApprovals({ status: 'PENDING', limit: 50 })
          .catch(() => null);
        if (
          pending &&
          isMountedRef.current &&
          canApplyBackgroundPendingCount({
            requestSeq: bgSeq,
            currentSeq: backgroundStatusSeqRef.current,
            requestEpoch: bgEpoch,
            currentEpoch: getSessionEpoch(),
            isAuthenticatedNow: isAuthenticatedRef.current,
            isDevMode: import.meta.env.DEV,
          })
        ) {
          setPendingApprovalsCount(pending.length);
        }
      }
    } catch {
      if (
        isMountedRef.current &&
        canApplyBackgroundHealthUpdate({
          requestSeq: bgSeq,
          currentSeq: backgroundStatusSeqRef.current,
        })
      ) {
        prevApiHealthRef.current = 'offline';
        setApiHealthState('offline');
      }
    }
  }, [fetchOverviewData]);

  const applyAuthenticatedSession = useCallback(
    (identity: OperatorIdentity) => {
      verifySeqRef.current++;
      const wasAuthenticated = isAuthenticatedRef.current;
      isAuthenticatedRef.current = true;
      setOperatorIdentity(identity);
      setIsAuthenticated(true);
      if (!wasAuthenticated) {
        setIsOverviewLoading(true);
        backgroundStatusSeqRef.current++;
        void checkBackgroundStatus();
      }
    },
    [checkBackgroundStatus]
  );

  // Validate session on load (before any protected overview or background approval queries are allowed)
  const verifyCurrentSession = useCallback(async () => {
    const verifyEpoch = getSessionEpoch();
    const verifySeq = ++verifySeqRef.current;

    if (!import.meta.env.DEV && !getStoredApiKey()) {
      try {
        const demoIdentity = await authApi.verifyDemoReadOnlySession();
        if (
          demoIdentity &&
          isMountedRef.current &&
          canApplyVerificationOutcome({
            requestSeq: verifySeq,
            currentSeq: verifySeqRef.current,
            requestEpoch: verifyEpoch,
            currentEpoch: getSessionEpoch(),
          })
        ) {
          applyAuthenticatedSession(demoIdentity);
          return;
        }
      } catch {
        // Fall through to fail-closed reset when demo mode is disabled or probe fails
      }

      if (
        isMountedRef.current &&
        canApplyVerificationOutcome({
          requestSeq: verifySeq,
          currentSeq: verifySeqRef.current,
          requestEpoch: verifyEpoch,
          currentEpoch: getSessionEpoch(),
        })
      ) {
        resetSessionState();
      }
      return;
    }

    try {
      const { identity } = await authApi.verifyOperatorAccess();
      if (
        !isMountedRef.current ||
        !canApplyVerificationOutcome({
          requestSeq: verifySeq,
          currentSeq: verifySeqRef.current,
          requestEpoch: verifyEpoch,
          currentEpoch: getSessionEpoch(),
        })
      ) {
        return;
      }
      applyAuthenticatedSession(identity);
    } catch {
      // In production mode, invalidate only the originating session and require login
      if (
        !import.meta.env.DEV &&
        isMountedRef.current &&
        canApplyVerificationOutcome({
          requestSeq: verifySeq,
          currentSeq: verifySeqRef.current,
          requestEpoch: verifyEpoch,
          currentEpoch: getSessionEpoch(),
        })
      ) {
        resetSessionState();
      }
    }
  }, [applyAuthenticatedSession, resetSessionState]);

  useEffect(() => {
    verifyCurrentSession();

    // Listen for 401 Unauthorized across API calls, ignoring events from superseded sessions
    const unsubscribe = onUnauthorized((originEpoch) => {
      if (
        isMountedRef.current &&
        shouldAcceptSessionUnauthorizedEvent(originEpoch, getSessionEpoch(), import.meta.env.DEV)
      ) {
        resetSessionState();
      }
    });

    return unsubscribe;
  }, [verifyCurrentSession, resetSessionState]);

  useEffect(() => {
    checkBackgroundStatus();
    const interval = setInterval(checkBackgroundStatus, 5000);
    return () => clearInterval(interval);
  }, [checkBackgroundStatus]);

  const isProductionGated = !import.meta.env.DEV && !isAuthenticated;
  const isReadOnlyDemo =
    !import.meta.env.DEV &&
    isAuthenticated &&
    operatorIdentity?.role === 'READONLY' &&
    !operatorIdentity?.hasOperatorAccess;
  const shouldRenderRunsOverview = shouldMountCommandOverview(isProductionGated, activeTab);

  useEffect(() => {
    isRunsOverviewActiveRef.current = shouldRenderRunsOverview;
    if (!shouldRenderRunsOverview) {
      // Invalidate any in-flight overview requests immediately when leaving Runs or gated
      overviewRequestSeqRef.current++;
      return undefined;
    }

    void fetchOverviewData();
    return () => {
      isRunsOverviewActiveRef.current = false;
      overviewRequestSeqRef.current++;
    };
  }, [shouldRenderRunsOverview, fetchOverviewData]);

  const handleLaunchCycle = async (payload: any) => {
    if (isReadOnlyDemo || (!isAuthenticatedRef.current && !import.meta.env.DEV)) {
      setIsAuthModalOpen(true);
      return;
    }
    const createdCycle = await cyclesApi.createCycle(payload);
    setRunsLaunchSignal((prev) => ({
      nonce: (prev?.nonce ?? 0) + 1,
      cycleId: createdCycle.id,
    }));
    if (activeTab === 'runs') {
      await fetchOverviewData();
    } else {
      setActiveTab('runs');
    }
  };

  const handleSignOut = () => {
    resetSessionState();
  };

  const handleAuthSuccess = (identity: OperatorIdentity) => {
    applyAuthenticatedSession(identity);
  };

  const handleSelectTabDirect = useCallback((tab: NavTab) => {
    setActiveTab(tab);
    switch (tab) {
      case 'runs':
        setActiveSidebarId('command-center');
        break;
      case 'video-studio':
        setActiveSidebarId('content-studio');
        break;
      case 'approvals':
        setActiveSidebarId('approval-center');
        break;
      case 'intelligence':
        setActiveSidebarId('intelligence');
        setIntelligenceSubTabRequest((prev) => ({ subTab: 'trends', nonce: prev.nonce + 1 }));
        break;
      case 'optimization':
        setActiveSidebarId('strategy');
        break;
      case 'system':
        setActiveSidebarId('settings');
        break;
    }
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const handleSelectSidebarItem = useCallback((item: SidebarNavItem) => {
    setActiveSidebarId(item.id);
    setActiveTab(item.targetTab);
    if (item.intelligenceSubTab) {
      setIntelligenceSubTabRequest((prev) => ({
        subTab: item.intelligenceSubTab!,
        nonce: prev.nonce + 1,
      }));
    }
    if (typeof window !== 'undefined') {
      if (item.focusRunsMonitor) {
        window.requestAnimationFrame(() => {
          runsDetailSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      } else if (typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    }
  }, []);

  return (
    <CommandShell
      activeTab={activeTab}
      activeSidebarId={activeSidebarId}
      onSelectTab={handleSelectTabDirect}
      onSelectSidebarItem={handleSelectSidebarItem}
      pendingApprovalsCount={pendingApprovalsCount}
      apiHealthState={apiHealthState}
      onOpenNewRunModal={() => {
        if (isProductionGated || isReadOnlyDemo) {
          setIsAuthModalOpen(true);
        } else {
          setIsLauncherOpen(true);
        }
      }}
      isAuthenticated={isAuthenticated}
      isReadOnly={isReadOnlyDemo}
      operatorRole={operatorIdentity?.role ?? null}
      operatorSubject={operatorIdentity?.subject ?? null}
      onOpenAuthModal={() => setIsAuthModalOpen(true)}
      onSignOut={handleSignOut}
      modals={
        <>
          <CycleLauncherModal
            isOpen={isLauncherOpen}
            onClose={() => setIsLauncherOpen(false)}
            onSubmit={handleLaunchCycle}
          />
          <OperatorAuthModal
            isOpen={isAuthModalOpen}
            onClose={() => setIsAuthModalOpen(false)}
            onSuccess={handleAuthSuccess}
            canDismiss={!isProductionGated}
          />
        </>
      }
    >
      {isProductionGated ? (
        <HudReveal>
          <HudPanel
            tone="amber"
            classification="SECURITY GATE • INFLOURA COMMAND CENTER"
            className="max-w-xl mx-auto my-8"
          >
            <div className="flex flex-col items-center justify-center text-center py-6 px-4 space-y-4">
              <div className="w-12 h-12 rounded-full bg-amber-950/70 border border-amber-600/60 flex items-center justify-center text-amber-400">
                <Lock className="w-6 h-6" />
              </div>
              <h1 className="text-lg sm:text-xl font-bold text-slate-100 font-mono">
                INFLOURA Operator Authentication Required
              </h1>
              <p className="text-sm text-slate-300 max-w-md leading-relaxed">
                The INFLOURA COMMAND CENTER is locked in production mode. Authenticate with an authorized operator or admin API key to inspect marketing cycles, review content drafts, and authorize approvals.
              </p>
              <div className="pt-2">
                <Button
                  variant="primary"
                  size="md"
                  leftIcon={<KeyRound className="w-4 h-4" />}
                  onClick={() => setIsAuthModalOpen(true)}
                >
                  Sign In with Operator Key
                </Button>
              </div>
            </div>
          </HudPanel>
        </HudReveal>
      ) : (
        <>
          {activeTab === 'runs' && (
            <div className="space-y-6">
              {shouldRenderRunsOverview && (
                <CommandOverviewDeck
                  cycles={overviewSnapshot.cycles}
                  cyclesError={overviewSnapshot.cyclesError}
                  approvals={overviewSnapshot.approvals}
                  approvalsError={overviewSnapshot.approvalsError}
                  metricsResponse={overviewSnapshot.metricsResponse}
                  metricsError={overviewSnapshot.metricsError}
                  trends={overviewSignals.trends}
                  trendsError={overviewSignals.trendsError}
                  opportunities={overviewSignals.opportunities}
                  opportunitiesError={overviewSignals.opportunitiesError}
                  apiHealthState={apiHealthState}
                  isLoading={isOverviewLoading}
                  isReadOnly={isReadOnlyDemo}
                  onOpenNewRunModal={() => {
                    if (isProductionGated || isReadOnlyDemo) {
                      setIsAuthModalOpen(true);
                    } else {
                      setIsLauncherOpen(true);
                    }
                  }}
                  onSelectTab={handleSelectTabDirect}
                />
              )}
              <div ref={runsDetailSectionRef} className="scroll-mt-20">
                <RunsPage
                  launchRefreshNonce={runsLaunchSignal?.nonce}
                  launchedCycleId={runsLaunchSignal?.cycleId}
                  isReadOnly={isReadOnlyDemo}
                />
              </div>
            </div>
          )}
          {activeTab === 'video-studio' && <VideoStudioPage isReadOnly={isReadOnlyDemo} />}
          {activeTab === 'approvals' && <ApprovalsPage isReadOnly={isReadOnlyDemo} />}
          {activeTab === 'intelligence' && (
            <IntelligencePage
              requestedSubTab={intelligenceSubTabRequest.subTab}
              subTabNonce={intelligenceSubTabRequest.nonce}
            />
          )}
          {activeTab === 'optimization' && <OptimizationPage isReadOnly={isReadOnlyDemo} />}
          {activeTab === 'system' && <SystemPage />}
        </>
      )}
    </CommandShell>
  );
};

export default App;
