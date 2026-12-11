import React, { useState, useEffect, useCallback } from 'react';
import { Navbar, type NavTab } from './components/layout/Navbar.js';
import { RunsPage } from './pages/RunsPage.js';
import { ApprovalsPage } from './pages/ApprovalsPage.js';
import { IntelligencePage } from './pages/IntelligencePage.js';
import { OptimizationPage } from './pages/OptimizationPage.js';
import { SystemPage } from './pages/SystemPage.js';
import { CycleLauncherModal } from './components/cycles/CycleLauncherModal.js';
import { healthApi } from './api/health.js';
import { approvalsApi } from './api/approvals.js';
import { cyclesApi } from './api/cycles.js';

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>('runs');
  const [isLauncherOpen, setIsLauncherOpen] = useState(false);
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);
  const [isApiHealthy, setIsApiHealthy] = useState(true);

  const checkBackgroundStatus = useCallback(async () => {
    try {
      const live = await healthApi.getLiveness().catch(() => null);
      setIsApiHealthy(live?.status === 'ok');
      const pending = await approvalsApi
        .listApprovals({ status: 'PENDING', limit: 50 })
        .catch(() => []);
      setPendingApprovalsCount(pending.length);
    } catch {
      setIsApiHealthy(false);
    }
  }, []);

  useEffect(() => {
    checkBackgroundStatus();
    const interval = setInterval(checkBackgroundStatus, 5000);
    return () => clearInterval(interval);
  }, [checkBackgroundStatus]);

  const handleLaunchCycle = async (payload: any) => {
    await cyclesApi.createCycle(payload);
    setActiveTab('runs');
  };

  return (
    <div className="min-h-screen bg-background text-slate-100 flex flex-col font-sans">
      <Navbar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        pendingApprovalsCount={pendingApprovalsCount}
        isApiHealthy={isApiHealthy}
        onOpenNewRunModal={() => setIsLauncherOpen(true)}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {activeTab === 'runs' && <RunsPage />}
        {activeTab === 'approvals' && <ApprovalsPage />}
        {activeTab === 'intelligence' && <IntelligencePage />}
        {activeTab === 'optimization' && <OptimizationPage />}
        {activeTab === 'system' && <SystemPage />}
      </main>

      <CycleLauncherModal
        isOpen={isLauncherOpen}
        onClose={() => setIsLauncherOpen(false)}
        onSubmit={handleLaunchCycle}
      />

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
