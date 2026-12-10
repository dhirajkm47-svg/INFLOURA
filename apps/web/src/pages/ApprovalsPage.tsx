import React, { useState, useEffect, useCallback } from 'react';
import {
  CheckCircle2,
  RefreshCw,
  Filter,
} from 'lucide-react';
import type { ApprovalRequest, ReviewFeedbackCategory } from '@infloura/schemas';
import { approvalsApi } from '../api/approvals.js';
import { Button } from '../components/common/Button.js';
import { Badge } from '../components/common/Badge.js';
import { HudPanel } from '../components/hud/HudPanel.js';
import { StatusStateBanner } from '../components/hud/StatusStateBanner.js';
import { HudReveal } from '../components/hud/MotionPrimitive.js';
import { DraftReviewCard } from '../components/approvals/DraftReviewCard.js';
import { ApprovalDecisionModal } from '../components/approvals/ApprovalDecisionModal.js';

export interface ApprovalsPageProps {
  isReadOnly?: boolean | undefined;
}

export const ApprovalsPage: React.FC<ApprovalsPageProps> = ({ isReadOnly = false }) => {
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'>('ALL');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Modal State
  const [decisionModalOpen, setDecisionModalOpen] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<ApprovalRequest | null>(null);
  const [decisionMode, setDecisionMode] = useState<'approve' | 'reject'>('approve');

  const fetchApprovals = useCallback(
    async (quiet = false) => {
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
    },
    [statusFilter]
  );

  useEffect(() => {
    fetchApprovals();
  }, [fetchApprovals]);

  const handleOpenApproveModal = (request: ApprovalRequest) => {
    if (isReadOnly) {
      setError('Read-Only Demo Mode: operator authentication required for HITL approvals.');
      return;
    }
    setSelectedRequest(request);
    setDecisionMode('approve');
    setDecisionModalOpen(true);
  };

  const handleOpenRejectModal = (request: ApprovalRequest) => {
    if (isReadOnly) {
      setError('Read-Only Demo Mode: operator authentication required for HITL rejections.');
      return;
    }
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
    if (isReadOnly) {
      throw new Error('Read-Only Demo Mode: HITL mutations are disabled.');
    }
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
      <HudReveal>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-800/80">
          <div>
            <h1 className="text-xl font-bold font-mono text-slate-100 flex items-center gap-2 flex-wrap">
              <CheckCircle2 className="w-5 h-5 text-amber-400" />
              <span>INFLOURA Human-in-the-Loop (HITL) Approval Queue</span>
              {pendingCount > 0 && <Badge variant="amber">{pendingCount} Pending</Badge>}
            </h1>
            <p className="text-xs text-slate-400 font-mono mt-1">
              Review agent-generated drafts, verify claims against verified product facts, and authorize execution.
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Status Filter */}
            <div
              role="group"
              aria-label="Filter approval requests by status"
              className="flex items-center gap-1 bg-hud-surface/90 border border-slate-700/90 rounded-lg p-1 text-xs font-mono"
            >
              <Filter className="w-3.5 h-3.5 text-slate-400 ml-1.5" aria-hidden="true" />
              {(['ALL', 'PENDING', 'APPROVED', 'REJECTED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  aria-pressed={statusFilter === st}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    statusFilter === st
                      ? 'bg-cyan-500 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-slate-100'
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
      </HudReveal>

      {isReadOnly && (
        <StatusStateBanner
          variant="info"
          title="Read-Only Demo Access Active"
          message="Approval inspection is open in read-only mode. Approve, reject, and publish mutations are disabled and enforced as 403 Forbidden by the backend."
        />
      )}

      {error && (
        <StatusStateBanner
          variant="error"
          title="Unable to query INFLOURA approval queue"
          message={error}
          actionLabel="Retry"
          onAction={() => fetchApprovals()}
        />
      )}

      {/* Approvals List */}
      <HudReveal delayMs={50}>
        {isLoading ? (
          <HudPanel tone="cyan" classification="HITL GOVERNANCE QUEUE">
            <StatusStateBanner
              variant="loading"
              title="Querying INFLOURA approval requests..."
              message="Verifying pending and historical draft review payloads."
            />
          </HudPanel>
        ) : approvals.length === 0 ? (
          <HudPanel tone="neutral" classification="HITL GOVERNANCE QUEUE">
            <StatusStateBanner
              variant="empty"
              title="No approval requests found"
              message={
                statusFilter === 'PENDING'
                  ? 'All generated content drafts in the INFLOURA queue have been reviewed.'
                  : 'Launch an INFLOURA marketing cycle to generate new content drafts requiring review.'
              }
            />
          </HudPanel>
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
      </HudReveal>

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
