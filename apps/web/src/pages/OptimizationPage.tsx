import React, { useState, useEffect, useCallback } from 'react';
import {
  Sliders,
  SlidersHorizontal,
  Brain,
  RefreshCw,
} from 'lucide-react';
import type {
  OptimizationProposal,
  OptimizationPolicyVersion,
  MarketingLearningRecord,
} from '@infloura/schemas';
import { optimizationApi } from '../api/optimization.js';
import { Button } from '../components/common/Button.js';
import { HudPanel } from '../components/hud/HudPanel.js';
import { StatusStateBanner } from '../components/hud/StatusStateBanner.js';
import { HudReveal } from '../components/hud/MotionPrimitive.js';
import { ProposalCard } from '../components/optimization/ProposalCard.js';
import { PolicyRegistryView } from '../components/optimization/PolicyRegistryView.js';
import { LearningsList } from '../components/optimization/LearningsList.js';

export interface OptimizationPageProps {
  isReadOnly?: boolean | undefined;
}

export const OptimizationPage: React.FC<OptimizationPageProps> = ({ isReadOnly = false }) => {
  const [subTab, setSubTab] = useState<'proposals' | 'policies' | 'learnings'>('proposals');
  const [proposals, setProposals] = useState<OptimizationProposal[]>([]);
  const [policies, setPolicies] = useState<OptimizationPolicyVersion[]>([]);
  const [learnings, setLearnings] = useState<MarketingLearningRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const [proposalData, policyData, learningData] = await Promise.all([
        optimizationApi.listProposals().catch(() => []),
        optimizationApi.listPolicies().catch(() => []),
        optimizationApi.listLearnings().catch(() => []),
      ]);

      setProposals(proposalData);
      setPolicies(policyData);
      setLearnings(learningData);
      setError(null);
    } catch (err: unknown) {
      setError((err as Error)?.message || 'Failed to fetch optimization data');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleApproveProposal = async (proposalId: string) => {
    if (isReadOnly) {
      setError('Read-Only Demo Mode: operator authentication required to authorize policy proposals.');
      return;
    }
    setActionLoadingId(proposalId);
    try {
      await optimizationApi.approveProposal(proposalId, 'Authorized by operator via console');
      await fetchData();
    } catch (err: unknown) {
      alert(`Approval failed: ${(err as Error)?.message}`);
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleRejectProposal = async (proposalId: string) => {
    if (isReadOnly) {
      setError('Read-Only Demo Mode: operator authentication required to reject policy proposals.');
      return;
    }
    const feedback = prompt('Please provide feedback/reason for rejecting this policy proposal:');
    if (!feedback) return;

    setActionLoadingId(proposalId);
    try {
      await optimizationApi.rejectProposal(proposalId, feedback);
      await fetchData();
    } catch (err: unknown) {
      alert(`Rejection failed: ${(err as Error)?.message}`);
    } finally {
      setActionLoadingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <HudReveal>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-800/80">
          <div>
            <h1 className="text-xl font-bold font-mono text-slate-100 flex items-center gap-2">
              <Sliders className="w-5 h-5 text-cyan-400" />
              <span>INFLOURA Autonomous Optimization &amp; Governance</span>
            </h1>
            <p className="text-xs text-slate-400 font-mono mt-1">
              Review scoring policy proposals, authorize weight adjustments, and inspect verified marketing learnings.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-cyan-400' : ''}`} />}
              onClick={() => fetchData()}
            >
              Refresh
            </Button>
          </div>
        </div>
      </HudReveal>

      {isReadOnly && (
        <StatusStateBanner
          variant="info"
          title="Read-Only Demo Access Active"
          message="Policy inspection is enabled in read-only mode. Policy proposal approvals and rejections are disabled and enforced on the API."
        />
      )}

      {error && (
        <StatusStateBanner
          variant="error"
          title="Unable to fetch INFLOURA optimization data"
          message={error}
          actionLabel="Retry"
          onAction={() => fetchData()}
        />
      )}

      {/* Sub Navigation */}
      <div
        role="group"
        aria-label="Optimization and policy views"
        className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3"
      >
        <button
          type="button"
          onClick={() => setSubTab('proposals')}
          aria-pressed={subTab === 'proposals'}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors border ${
            subTab === 'proposals'
              ? 'bg-cyan-950/60 text-cyan-300 border-cyan-500/50'
              : 'border-transparent text-slate-400 hover:text-slate-100 hover:bg-slate-900/60'
          }`}
        >
          <Sliders className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Policy Proposals ({proposals.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('policies')}
          aria-pressed={subTab === 'policies'}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors border ${
            subTab === 'policies'
              ? 'bg-cyan-950/60 text-cyan-300 border-cyan-500/50'
              : 'border-transparent text-slate-400 hover:text-slate-100 hover:bg-slate-900/60'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Active Policy Rules ({policies.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('learnings')}
          aria-pressed={subTab === 'learnings'}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors border ${
            subTab === 'learnings'
              ? 'bg-cyan-950/60 text-cyan-300 border-cyan-500/50'
              : 'border-transparent text-slate-400 hover:text-slate-100 hover:bg-slate-900/60'
          }`}
        >
          <Brain className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Evidence Learnings ({learnings.length})</span>
        </button>
      </div>

      {/* Content */}
      <HudReveal delayMs={50}>
        {isLoading ? (
          <HudPanel tone="cyan" classification="OPTIMIZATION GOVERNANCE">
            <StatusStateBanner
              variant="loading"
              title="Loading INFLOURA optimization & policy telemetry..."
              message="Fetching policy proposals, active rules, and verified learnings."
            />
          </HudPanel>
        ) : (
          <>
            {subTab === 'proposals' && (
              <div className="space-y-4">
                {proposals.length === 0 ? (
                  <HudPanel tone="neutral" classification="POLICY PROPOSALS">
                    <StatusStateBanner
                      variant="empty"
                      title="No policy proposals currently pending review"
                      message="INFLOURA optimization cycles will populate scoring proposals here for human authorization."
                    />
                  </HudPanel>
                ) : (
                  proposals.map((prop) => (
                    <ProposalCard
                      key={prop.id}
                      proposal={prop}
                      onApprove={handleApproveProposal}
                      onReject={handleRejectProposal}
                      isActionLoading={actionLoadingId === prop.id}
                    />
                  ))
                )}
              </div>
            )}

            {subTab === 'policies' && <PolicyRegistryView policies={policies} />}

            {subTab === 'learnings' && <LearningsList learnings={learnings} />}
          </>
        )}
      </HudReveal>
    </div>
  );
};
