import type {
  CreateOptimizationProposalInput,
  CreatePolicyVersionInput,
  OptimizationAuditEntry,
  OptimizationPolicyVersion,
  OptimizationProposal,
  OptimizationTargetType,
  PolicyStatus,
  ProposalStatus,
} from '@infloura/schemas';

export interface ProposalFilterOptions {
  targetType?: OptimizationTargetType | undefined;
  status?: ProposalStatus | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface CreateOptimizationAuditInput {
  policyId?: string | undefined;
  proposalId?: string | undefined;
  actionType:
    | 'PROPOSAL_CREATED'
    | 'EXPERIMENT_INITIATED'
    | 'APPROVAL_SUBMITTED'
    | 'POLICY_ACTIVATED'
    | 'POLICY_ROLLED_BACK'
    | 'POLICY_EXPIRED';
  actorType: 'HUMAN_OPERATOR' | 'AGENT' | 'SYSTEM';
  actorId: string;
  details?: Record<string, unknown> | undefined;
}

export interface IOptimizationRepository {
  createProposal(proposal: CreateOptimizationProposalInput & { id?: string }): Promise<OptimizationProposal>;
  getProposalById(id: string): Promise<OptimizationProposal | null>;
  listProposals(filter?: ProposalFilterOptions): Promise<OptimizationProposal[]>;
  updateProposalStatus(
    id: string,
    status: ProposalStatus,
    details?: { approvalRequestId?: string }
  ): Promise<OptimizationProposal | null>;

  createPolicyVersion(policy: CreatePolicyVersionInput & { id?: string; versionNumber?: number }): Promise<OptimizationPolicyVersion>;
  getPolicyById(id: string): Promise<OptimizationPolicyVersion | null>;
  listPolicyVersions(targetType?: OptimizationTargetType): Promise<OptimizationPolicyVersion[]>;
  getActivePolicies(targetType: OptimizationTargetType): Promise<OptimizationPolicyVersion[]>;
  updatePolicyStatus(id: string, status: PolicyStatus): Promise<OptimizationPolicyVersion | null>;

  recordAuditEntry(entry: CreateOptimizationAuditInput & { id?: string }): Promise<OptimizationAuditEntry>;
  listAuditEntries(proposalId?: string, policyId?: string): Promise<OptimizationAuditEntry[]>;
}
