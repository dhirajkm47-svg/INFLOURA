import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  CheckCircle2,
  RefreshCw,
  Filter,
  FileText,
} from 'lucide-react';
import type { ApprovalRequest, ContentDraft, ReviewFeedbackCategory } from '@infloura/schemas';
import { approvalsApi } from '../api/approvals.js';
import { draftsApi, type PatchContentDraftResult } from '../api/drafts.js';
import { Button } from '../components/common/Button.js';
import { Badge, getStatusBadgeVariant } from '../components/common/Badge.js';
import { HudPanel } from '../components/hud/HudPanel.js';
import { StatusStateBanner } from '../components/hud/StatusStateBanner.js';
import { HudReveal } from '../components/hud/MotionPrimitive.js';
import { DraftReviewCard } from '../components/approvals/DraftReviewCard.js';
import {
  ApprovalDecisionModal,
  type ApprovalDecisionMode,
} from '../components/approvals/ApprovalDecisionModal.js';

export interface ApprovalsPageProps {
  isReadOnly?: boolean | undefined;
  onDecisionComplete?: (() => void) | undefined;
}

export const ApprovalsPage: React.FC<ApprovalsPageProps> = ({
  isReadOnly = false,
  onDecisionComplete,
}) => {
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [drafts, setDrafts] = useState<ContentDraft[]>([]);
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | 'PENDING' | 'REVISION_REQUESTED' | 'APPROVED' | 'REJECTED'
  >('ALL');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Modal State
  const [decisionModalOpen, setDecisionModalOpen] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<ApprovalRequest | null>(null);
  const [decisionMode, setDecisionMode] = useState<ApprovalDecisionMode>('approve');

  const fetchApprovals = useCallback(
    async (quiet = false) => {
      if (!quiet) setIsRefreshing(true);
      try {
        const [approvalData, draftData] = await Promise.all([
          approvalsApi.listApprovals({
            status: statusFilter === 'ALL' ? undefined : statusFilter,
            limit: 50,
          }),
          draftsApi.listDrafts({ limit: 100 }).catch(() => [] as ContentDraft[]),
        ]);
        setApprovals(approvalData);
        setDrafts(draftData);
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

  const draftsById = useMemo(() => {
    const map = new Map<string, ContentDraft>();
    for (const d of drafts) {
      map.set(d.id, d);
    }
    return map;
  }, [drafts]);

  useEffect(() => {
    fetchApprovals();
  }, [fetchApprovals]);

  const handleOpenApproveModal = (request: ApprovalRequest) => {
    if (isReadOnly) {
      setError('Public read-only demo: approval decisions are disabled.');
      return;
    }
    setSelectedRequest(request);
    setDecisionMode('approve');
    setDecisionModalOpen(true);
  };

  const handleOpenRejectModal = (request: ApprovalRequest) => {
    if (isReadOnly) {
      setError('Public read-only demo: rejection decisions are disabled.');
      return;
    }
    setSelectedRequest(request);
    setDecisionMode('reject');
    setDecisionModalOpen(true);
  };

  const handleOpenRevisionModal = (request: ApprovalRequest) => {
    if (isReadOnly) {
      setError('Public read-only demo: revision requests are disabled.');
      return;
    }
    setSelectedRequest(request);
    setDecisionMode('request-revision');
    setDecisionModalOpen(true);
  };

  const handleDraftUpdated = useCallback(
    (result: PatchContentDraftResult) => {
      setDrafts((prev) => {
        const next = prev.map((d) => (d.id === result.draft.id ? result.draft : d));
        return next.some((d) => d.id === result.draft.id) ? next : [result.draft, ...next];
      });
      setApprovals((prev) => {
        let next = prev;
        if (result.updatedApprovals.length > 0) {
          const updatedMap = new Map(result.updatedApprovals.map((a) => [a.id, a]));
          next = next.map((a) => updatedMap.get(a.id) ?? a);
        }
        if (result.createdApproval) {
          const exists = next.some((a) => a.id === result.createdApproval!.id);
          next = exists
            ? next.map((a) => (a.id === result.createdApproval!.id ? result.createdApproval! : a))
            : [result.createdApproval!, ...next];
        }
        return next;
      });
      onDecisionComplete?.();
    },
    [onDecisionComplete]
  );

  const handleConfirmDecision = async (
    requestId: string,
    mode: ApprovalDecisionMode,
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
    } else if (mode === 'request-revision') {
      await approvalsApi.requestRevision(requestId, {
        expectedPayloadHash,
        feedback: feedback ?? '',
        feedbackCategory,
      });
    } else {
      await approvalsApi.reject(requestId, {
        expectedPayloadHash,
        feedback,
        feedbackCategory,
      });
    }
    await fetchApprovals(true);
    onDecisionComplete?.();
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
              {(['ALL', 'PENDING', 'REVISION_REQUESTED', 'APPROVED', 'REJECTED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  aria-pressed={statusFilter === st}
                  data-testid={`approval-filter-${st}`}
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

      {/* Persisted Content Drafts Summary (GET /v1/content-drafts) */}
      {!isLoading && drafts.length > 0 && (
        <HudReveal delayMs={30}>
          <HudPanel
            tone="cyan"
            classification="CONTENT DRAFT REGISTRY"
            title={
              <div className="flex items-center gap-2 text-xs font-mono">
                <FileText className="w-4 h-4 text-cyan-400" />
                <span>Persisted Content Drafts ({drafts.length})</span>
              </div>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs font-mono" data-testid="persisted-drafts-registry">
              {drafts.slice(0, 12).map((d) => (
                <div
                  key={d.id}
                  className="p-2.5 rounded-lg bg-slate-950/75 border border-slate-800 space-y-1"
                  data-testid={`persisted-draft-item-${d.id}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-cyan-300 font-semibold truncate">
                      {d.platform} × {d.format}
                    </span>
                    <Badge variant={getStatusBadgeVariant(d.status)} size="sm">
                      {d.status}
                    </Badge>
                  </div>
                  <div className="text-slate-200 truncate">{d.title || d.hook.hookText}</div>
                  <div className="text-[10px] text-slate-500 truncate">
                    Draft #{d.id.slice(0, 10)} · Hash {d.payloadHash.slice(0, 12)}
                  </div>
                </div>
              ))}
            </div>
          </HudPanel>
        </HudReveal>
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
                draft={draftsById.get(req.draftId)}
                isReadOnly={isReadOnly}
                onApprove={handleOpenApproveModal}
                onReject={handleOpenRejectModal}
                onRequestRevision={handleOpenRevisionModal}
                onDraftUpdated={handleDraftUpdated}
                onRefresh={() => {
                  void fetchApprovals(true);
                  onDecisionComplete?.();
                }}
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
