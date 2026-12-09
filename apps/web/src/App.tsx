import React, { useState, useEffect, useCallback } from 'react';
import { Lock, KeyRound } from 'lucide-react';
import type { OperatorIdentity } from '@infloura/schemas';
import { Navbar, type NavTab } from './components/layout/Navbar.js';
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
import { authApi } from './api/auth.js';
import { getStoredApiKey, clearStoredApiKey, onUnauthorized } from './api/client.js';

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>('runs');
  const [isLauncherOpen, setIsLauncherOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);
  const [isApiHealthy, setIsApiHealthy] = useState(true);

  // Operator Auth State
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    if (import.meta.env.DEV) return true;
    return Boolean(getStoredApiKey());
  });
  const [operatorIdentity, setOperatorIdentity] = useState<OperatorIdentity | null>(null);

  // Validate session on load
  const verifyCurrentSession = useCallback(async () => {
    try {
      const { identity } = await authApi.verifyOperatorAccess();
      setOperatorIdentity(identity);
      setIsAuthenticated(true);
    } catch {
      // In production mode, if verification fails, require login
      if (!import.meta.env.DEV) {
        setIsAuthenticated(false);
        setOperatorIdentity(null);
        setIsAuthModalOpen(true);
      }
    }
  }, []);

  useEffect(() => {
    verifyCurrentSession();

    // Listen for 401 Unauthorized across all API calls to prompt login
    const unsubscribe = onUnauthorized(() => {
      if (!import.meta.env.DEV) {
        setIsAuthenticated(false);
        setOperatorIdentity(null);
        setIsAuthModalOpen(true);
      }
    });

    return unsubscribe;
  }, [verifyCurrentSession]);

  // Background check for health & pending approvals
  const checkBackgroundStatus = useCallback(async () => {
    try {
      const live = await healthApi.getLiveness().catch(() => null);
      setIsApiHealthy(live?.status === 'ok');

      // Only query protected approvals when authenticated or in dev
      if (isAuthenticated || import.meta.env.DEV) {
        const pending = await approvalsApi
          .listApprovals({ status: 'PENDING', limit: 50 })
          .catch(() => []);
        setPendingApprovalsCount(pending.length);
      }
    } catch {
      setIsApiHealthy(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    checkBackgroundStatus();
    const interval = setInterval(checkBackgroundStatus, 5000);
    return () => clearInterval(interval);
  }, [checkBackgroundStatus]);

  const handleLaunchCycle = async (payload: any) => {
    if (!isAuthenticated && !import.meta.env.DEV) {
      setIsAuthModalOpen(true);
      return;
    }
    await cyclesApi.createCycle(payload);
    setActiveTab('runs');
  };

  const handleSignOut = () => {
    clearStoredApiKey();
    setIsAuthenticated(false);
    setOperatorIdentity(null);
    setPendingApprovalsCount(0);
    setIsAuthModalOpen(true);
  };

  const handleAuthSuccess = (identity: OperatorIdentity) => {
    setOperatorIdentity(identity);
    setIsAuthenticated(true);
    checkBackgroundStatus();
  };

  const isProductionGated = !import.meta.env.DEV && !isAuthenticated;

  return (
    <div className="min-h-screen bg-background text-slate-100 flex flex-col font-sans">
      {/* Top Navigation */}
      <Navbar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        pendingApprovalsCount={pendingApprovalsCount}
        isApiHealthy={isApiHealthy}
        onOpenNewRunModal={() => {
          if (isProductionGated) {
            setIsAuthModalOpen(true);
          } else {
            setIsLauncherOpen(true);
          }
        }}
        isAuthenticated={isAuthenticated}
        operatorRole={operatorIdentity?.role ?? null}
        operatorSubject={operatorIdentity?.subject ?? null}
        onOpenAuthModal={() => setIsAuthModalOpen(true)}
        onSignOut={handleSignOut}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {isProductionGated ? (
          <div className="flex flex-col items-center justify-center min-h-[50vh] text-center p-8 border border-slate-800 bg-slate-900/40 rounded-xl space-y-4">
            <div className="w-12 h-12 rounded-full bg-amber-950/60 border border-amber-700/60 flex items-center justify-center text-amber-400">
              <Lock className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-100 font-mono">
              Operator Authentication Required
            </h2>
            <p className="text-sm text-slate-400 max-w-md">
              The INFLOURA Console is locked in production mode. Please authenticate using an authorized operator or admin API key to view marketing cycles, review drafts, and execute approvals.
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
        ) : (
          <>
            {activeTab === 'runs' && <RunsPage />}
            {activeTab === 'video-studio' && <VideoStudioPage />}
            {activeTab === 'approvals' && <ApprovalsPage />}
            {activeTab === 'intelligence' && <IntelligencePage />}
            {activeTab === 'optimization' && <OptimizationPage />}
            {activeTab === 'system' && <SystemPage />}
          </>
        )}
      </main>

      {/* Global Cycle Launcher Modal */}
      <CycleLauncherModal
        isOpen={isLauncherOpen}
        onClose={() => setIsLauncherOpen(false)}
        onSubmit={handleLaunchCycle}
      />

      {/* Operator Authentication Modal */}
      <OperatorAuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
        onSuccess={handleAuthSuccess}
        canDismiss={!isProductionGated}
      />

      {/* Footer */}
      <footer className="bg-slate-950 border-t border-slate-900 py-4 text-center text-xs font-mono text-slate-500">
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>INFLOURA — Autonomous Marketing Operating System for InstaFlow</span>
          <span>Fastify API v1 • SQLite Checkpoints • React 18 Console</span>
        </div>
      </footer>
    </div>
  );
};

export default App;
