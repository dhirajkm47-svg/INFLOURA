import React, { useState, useEffect, useCallback } from 'react';
import {
  CheckCircle2,
  RefreshCw,
  AlertCircle,
  Filter,
} from 'lucide-react';
import type { ApprovalRequest, ReviewFeedbackCategory } from '@infloura/schemas';
import { approvalsApi } from '../api/approvals.js';
import { Button } from '../components/common/Button.js';
import { Badge } from '../components/common/Badge.js';
import { DraftReviewCard } from '../components/approvals/DraftReviewCard.js';
import { ApprovalDecisionModal } from '../components/approvals/ApprovalDecisionModal.js';

export const ApprovalsPage: React.FC = () => {
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'>('ALL');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Modal State
  const [decisionModalOpen, setDecisionModalOpen] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<ApprovalRequest | null>(null);
  const [decisionMode, setDecisionMode] = useState<'approve' | 'reject'>('approve');

  const fetchApprovals = useCallback(async (quiet = false) => {
    if (!quiet) setIsRefreshing(true);
    try {
      const data = await approvalsApi.listApprovals({
        status: statusFilter === 'ALL' ? undefined : statusFilter,
        limit: 50,
      });
      setApprovals(data);
      setError(null);
    } catch (err: unknown) {
      setError((err as Error)?.message || 'Failed to fetch approvals');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    fetchApprovals();
  }, [fetchApprovals]);

  const handleOpenApproveModal = (request: ApprovalRequest) => {
    setSelectedRequest(request);
    setDecisionMode('approve');
    setDecisionModalOpen(true);
  };

  const handleOpenRejectModal = (request: ApprovalRequest) => {
    setSelectedRequest(request);
    setDecisionMode('reject');
    setDecisionModalOpen(true);
  };

  const handleConfirmDecision = async (
    requestId: string,
    mode: 'approve' | 'reject',
    expectedPayloadHash: string,
    feedback?: string,
    feedbackCategory?: ReviewFeedbackCategory
  ) => {
    if (mode === 'approve') {
      await approvalsApi.approve(requestId, {
        expectedPayloadHash,
        feedback,
      });
    } else {
      await approvalsApi.reject(requestId, {
        expectedPayloadHash,
        feedback,
        feedbackCategory,
      });
    }
    await fetchApprovals(true);
  };

  const pendingCount = approvals.filter((a) => a.status === 'PENDING').length;

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-mono text-slate-100 flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-amber-400" />
            <span>Human-in-the-Loop (HITL) Content Approval Queue</span>
            {pendingCount > 0 && (
              <Badge variant="amber">{pendingCount} Pending</Badge>
            )}
          </h2>
          <p className="text-xs text-slate-400 font-mono mt-1">
            Review agent-generated drafts, verify claims against verified product facts, and authorize execution.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {/* Status Filter */}
          <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-700 rounded-lg p-1 text-xs font-mono">
            <Filter className="w-3.5 h-3.5 text-slate-400 ml-1.5" />
            {(['ALL', 'PENDING', 'APPROVED', 'REJECTED'] as const).map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  statusFilter === st
                    ? 'bg-cyan-600 text-slate-950 font-bold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-cyan-400' : ''}`} />}
            onClick={() => fetchApprovals()}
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

      {/* Approvals List */}
      {isLoading ? (
        <div className="text-center py-16 text-slate-400 font-mono text-xs">
          Loading approval requests...
        </div>
      ) : approvals.length === 0 ? (
        <div className="text-center py-16 border border-dashed border-slate-800 rounded-xl bg-slate-950/40 text-slate-400 font-mono text-xs space-y-1">
          <p className="font-semibold text-slate-300">No approval requests found.</p>
          <p className="text-slate-500 text-[11px]">
            {statusFilter === 'PENDING'
              ? 'All generated content drafts have been reviewed.'
              : 'Launch a marketing cycle to generate new content drafts requiring review.'}
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {approvals.map((req) => (
            <DraftReviewCard
              key={req.id}
              request={req}
              onApprove={handleOpenApproveModal}
              onReject={handleOpenRejectModal}
              onRefresh={() => fetchApprovals(true)}
            />
          ))}
        </div>
      )}

      {/* Decision Modal */}
      <ApprovalDecisionModal
        isOpen={decisionModalOpen}
        onClose={() => setDecisionModalOpen(false)}
        request={selectedRequest}
        mode={decisionMode}
        onConfirm={handleConfirmDecision}
      />
    </div>
  );
};
