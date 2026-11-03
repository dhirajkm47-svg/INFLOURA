import React, { useState, useEffect, useCallback } from 'react';
import {
  Sliders,
  SlidersHorizontal,
  Brain,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import type {
  OptimizationProposal,
  OptimizationPolicyVersion,
  MarketingLearningRecord,
} from '@infloura/schemas';
import { optimizationApi } from '../api/optimization.js';
import { Button } from '../components/common/Button.js';
import { ProposalCard } from '../components/optimization/ProposalCard.js';
import { PolicyRegistryView } from '../components/optimization/PolicyRegistryView.js';
import { LearningsList } from '../components/optimization/LearningsList.js';

export const OptimizationPage: React.FC = () => {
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
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-mono text-slate-100 flex items-center gap-2">
            <Sliders className="w-5 h-5 text-cyan-400" />
            <span>Autonomous Optimization & Governance</span>
          </h2>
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

      {error && (
        <div className="p-3 bg-rose-950/80 border border-rose-800 rounded-lg text-rose-200 text-xs font-mono flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Sub Navigation */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
        <button
          onClick={() => setSubTab('proposals')}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors ${
            subTab === 'proposals'
              ? 'bg-slate-800 text-cyan-400 border border-slate-700'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Sliders className="w-3.5 h-3.5" />
          <span>Policy Proposals ({proposals.length})</span>
        </button>

        <button
          onClick={() => setSubTab('policies')}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors ${
            subTab === 'policies'
              ? 'bg-slate-800 text-cyan-400 border border-slate-700'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>Active Policy Rules ({policies.length})</span>
        </button>

        <button
          onClick={() => setSubTab('learnings')}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors ${
            subTab === 'learnings'
              ? 'bg-slate-800 text-cyan-400 border border-slate-700'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Brain className="w-3.5 h-3.5" />
          <span>Evidence Learnings ({learnings.length})</span>
        </button>
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="text-center py-16 text-slate-400 font-mono text-xs">
          Loading optimization data...
        </div>
      ) : (
        <>
          {subTab === 'proposals' && (
            <div className="space-y-4">
              {proposals.length === 0 ? (
                <div className="text-center py-12 border border-dashed border-slate-800 rounded-xl bg-slate-950/40 text-slate-400 font-mono text-xs">
                  No policy proposals currently pending review.
                </div>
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
    </div>
  );
};
