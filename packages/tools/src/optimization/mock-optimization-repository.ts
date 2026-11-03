import crypto from 'node:crypto';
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
import type {
  CreateOptimizationAuditInput,
  IOptimizationRepository,
  ProposalFilterOptions,
} from './repository.interface.js';

export class InMemoryOptimizationRepository implements IOptimizationRepository {
  private proposals: Map<string, OptimizationProposal> = new Map();
  private policyVersions: Map<string, OptimizationPolicyVersion> = new Map();
  private auditEntries: Map<string, OptimizationAuditEntry> = new Map();
  private versionCounters: Map<string, number> = new Map(); // targetType -> latest version

  async createProposal(
    input: CreateOptimizationProposalInput & { id?: string }
  ): Promise<OptimizationProposal> {
    const id = input.id || `prop_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const record: OptimizationProposal = {
      id,
      targetType: input.targetType,
      targetScope: input.targetScope,
      currentConfiguration: input.currentConfiguration,
      proposedConfiguration: input.proposedConfiguration,
      supportingLearningIds: input.supportingLearningIds,
      supportingEvaluationIds: input.supportingEvaluationIds,
      evidenceSummary: input.evidenceSummary,
      rationale: input.rationale,
      expectedImpact: input.expectedImpact,
      confidence: input.confidence,
      riskLevel: input.riskLevel,
      status: 'DRAFT',
      rollbackConfiguration: input.rollbackConfiguration,
      expiresAt: input.expiresAt,
      createdAt: now,
      updatedAt: now,
    };

    this.proposals.set(id, record);
    return { ...record };
  }

  async getProposalById(id: string): Promise<OptimizationProposal | null> {
    const record = this.proposals.get(id);
    return record ? { ...record } : null;
  }

  async listProposals(filter?: ProposalFilterOptions): Promise<OptimizationProposal[]> {
    let items = Array.from(this.proposals.values());
    if (filter?.targetType) items = items.filter((p) => p.targetType === filter.targetType);
    if (filter?.status) items = items.filter((p) => p.status === filter.status);

    items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const offset = filter?.offset || 0;
    const limit = filter?.limit || items.length;
    return items.slice(offset, offset + limit).map((p) => ({ ...p }));
  }

  async updateProposalStatus(
    id: string,
    status: ProposalStatus,
    details?: { approvalRequestId?: string }
  ): Promise<OptimizationProposal | null> {
    const record = this.proposals.get(id);
    if (!record) return null;

    const now = new Date().toISOString();
    record.status = status;
    if (details?.approvalRequestId) record.approvalRequestId = details.approvalRequestId;
    record.updatedAt = now;

    this.proposals.set(id, record);
    return { ...record };
  }

  async createPolicyVersion(
    input: CreatePolicyVersionInput & { id?: string; versionNumber?: number }
  ): Promise<OptimizationPolicyVersion> {
    const id = input.id || `pol_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const currentMax = this.versionCounters.get(input.targetType) || 0;
    const versionNumber = input.versionNumber ?? (currentMax + 1);
    this.versionCounters.set(input.targetType, Math.max(currentMax, versionNumber));

    const record: OptimizationPolicyVersion = {
      id,
      versionNumber,
      targetType: input.targetType,
      scope: input.scope,
      configuration: input.configuration,
      configurationHash: input.configurationHash,
      status: 'ACTIVE',
      proposalId: input.proposalId,
      parentVersionId: input.parentVersionId,
      activatedBy: input.activatedBy,
      activatedAt: now,
      createdAt: now,
    };

    this.policyVersions.set(id, record);
    return { ...record };
  }

  async getPolicyById(id: string): Promise<OptimizationPolicyVersion | null> {
    const record = this.policyVersions.get(id);
    return record ? { ...record } : null;
  }

  async listPolicyVersions(targetType?: OptimizationTargetType): Promise<OptimizationPolicyVersion[]> {
    let items = Array.from(this.policyVersions.values());
    if (targetType) items = items.filter((p) => p.targetType === targetType);
    items.sort((a, b) => b.versionNumber - a.versionNumber);
    return items.map((p) => ({ ...p }));
  }

  async getActivePolicies(targetType: OptimizationTargetType): Promise<OptimizationPolicyVersion[]> {
    const nowMs = Date.now();
    return Array.from(this.policyVersions.values())
      .filter((p) => {
        if (p.targetType !== targetType || p.status !== 'ACTIVE') return false;
        if (p.scope.validUntil && new Date(p.scope.validUntil).getTime() < nowMs) return false;
        return true;
      })
      .map((p) => ({ ...p }));
  }

  async updatePolicyStatus(id: string, status: PolicyStatus): Promise<OptimizationPolicyVersion | null> {
    const record = this.policyVersions.get(id);
    if (!record) return null;

    record.status = status;
    this.policyVersions.set(id, record);
    return { ...record };
  }

  async recordAuditEntry(
    entry: CreateOptimizationAuditInput & { id?: string }
  ): Promise<OptimizationAuditEntry> {
    const id = entry.id || `audit_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const record: OptimizationAuditEntry = {
      id,
      policyId: entry.policyId,
      proposalId: entry.proposalId,
      actionType: entry.actionType,
      actorType: entry.actorType,
      actorId: entry.actorId,
      details: entry.details || {},
      timestamp: now,
    };

    this.auditEntries.set(id, record);
    return { ...record };
  }

  async listAuditEntries(proposalId?: string, policyId?: string): Promise<OptimizationAuditEntry[]> {
    let items = Array.from(this.auditEntries.values());
    if (proposalId) items = items.filter((a) => a.proposalId === proposalId);
    if (policyId) items = items.filter((a) => a.policyId === policyId);
    items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return items.map((a) => ({ ...a }));
  }
}
