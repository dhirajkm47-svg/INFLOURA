import React from 'react';
import { Sliders, CheckCircle, XCircle, ShieldAlert, ArrowRight } from 'lucide-react';
import type { OptimizationProposal } from '@infloura/schemas';
import { Badge, getStatusBadgeVariant } from '../common/Badge.js';
import { Button } from '../common/Button.js';
import { CodeBlock } from '../common/CodeBlock.js';

interface ProposalCardProps {
  proposal: OptimizationProposal;
  onApprove: (proposalId: string) => void;
  onReject: (proposalId: string) => void;
  isActionLoading?: boolean;
}

export const ProposalCard: React.FC<ProposalCardProps> = ({
  proposal,
  onApprove,
  onReject,
  isActionLoading = false,
}) => {
  const isDraftOrPending = proposal.status === 'DRAFT' || proposal.status === 'PENDING_APPROVAL';

  return (
    <div className="border border-slate-800 rounded-xl bg-slate-900/90 overflow-hidden shadow-md font-mono text-xs">
      {/* Header */}
      <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-lg bg-violet-950 text-violet-300 border border-violet-800 flex-shrink-0">
            <Sliders className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-sm text-slate-100">
                Policy Proposal #{proposal.id.slice(0, 12)}
              </span>
              <Badge variant={getStatusBadgeVariant(proposal.status)} size="sm">
                {proposal.status}
              </Badge>
            </div>
            <p className="text-slate-400 text-[11px] mt-0.5 break-words">
              Target: <span className="text-cyan-400">{proposal.targetType}</span> | Scope:{' '}
              <span className="text-slate-300">{proposal.targetScope?.channel || 'ALL'}</span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="violet" size="sm">
            Confidence: {proposal.confidence}
          </Badge>
          <Badge variant="amber" size="sm">
            Risk: {proposal.riskLevel}
          </Badge>
        </div>
      </div>

      {/* Body */}
      <div className="p-5 space-y-4">
        {/* Rationale & Evidence */}
        <div className="space-y-2">
          <div>
            <span className="text-slate-500 font-semibold uppercase text-[10px]">Rationale:</span>
            <p className="text-slate-200 mt-0.5">{proposal.rationale}</p>
          </div>
          <div>
            <span className="text-slate-500 font-semibold uppercase text-[10px]">Evidence Summary:</span>
            <p className="text-slate-300 mt-0.5">{proposal.evidenceSummary}</p>
          </div>
          {proposal.expectedImpact && (
            <div>
              <span className="text-slate-500 font-semibold uppercase text-[10px]">Expected Impact:</span>
              <p className="text-emerald-400 font-semibold mt-0.5">{proposal.expectedImpact}</p>
            </div>
          )}
        </div>

        {/* Configurations Diff / Preview */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div>
            <span className="block text-[11px] font-semibold text-slate-400 mb-1.5">
              Current Configuration
            </span>
            <CodeBlock data={proposal.currentConfiguration} defaultExpanded={true} />
          </div>
          <div>
            <span className="block text-[11px] font-semibold text-cyan-400 mb-1.5 flex items-center gap-1">
              <span>Proposed Configuration</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </span>
            <CodeBlock data={proposal.proposedConfiguration} defaultExpanded={true} />
          </div>
        </div>

        {/* Human Governance Guardrail Notice */}
        <div className="flex items-center gap-2 p-3 bg-amber-950/30 border border-amber-900/60 rounded-lg text-amber-300 text-[11px]">
          <ShieldAlert className="w-4 h-4 flex-shrink-0" />
          <span>
            Autonomous policy activation strictly requires human operator authorization. Agent self-approval is forbidden.
          </span>
        </div>
      </div>

      {/* Action Footer */}
      {isDraftOrPending && (
        <div className="px-5 py-3.5 bg-slate-950 border-t border-slate-800 flex justify-end gap-2">
          <Button
            variant="danger"
            size="sm"
            leftIcon={<XCircle className="w-3.5 h-3.5" />}
            onClick={() => onReject(proposal.id)}
            disabled={isActionLoading}
          >
            Reject Proposal
          </Button>
          <Button
            variant="primary"
            size="sm"
            leftIcon={<CheckCircle className="w-3.5 h-3.5" />}
            onClick={() => onApprove(proposal.id)}
            isLoading={isActionLoading}
          >
            Authorize & Activate Policy
          </Button>
        </div>
      )}
    </div>
  );
};
