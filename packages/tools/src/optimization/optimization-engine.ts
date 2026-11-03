import type {
  ContentStrategyRules,
  OpportunityScoringWeights,
  OptimizationProposal,
  PolicyScope,
} from '@infloura/schemas';
import type { IApprovalRepository } from '../approval/repository.interface.js';
import type { IOptimizationRepository } from './repository.interface.js';
import type {
  ActivatePolicyInput,
  ActivatePolicyResult,
  GenerateProposalsInput,
  IOptimizationEngine,
  ResolvedPolicy,
  RollbackPolicyInput,
  RollbackPolicyResult,
} from './types.js';
import { ProposalGenerator } from './proposal-generator.js';
import { PolicyRegistry } from './policy-registry.js';
import { computeCanonicalProposalHash } from './hasher.js';
import {
  InvalidProposalStateError,
  OptimizationApprovalHashMismatchError,
  ProposalNotFoundError,
  UnauthorizedPolicyActivationError,
} from './errors.js';

export class OptimizationEngine implements IOptimizationEngine {
  private readonly proposalGenerator: ProposalGenerator;
  private readonly policyRegistry: PolicyRegistry;

  constructor(
    private readonly optRepo: IOptimizationRepository,
    private readonly approvalRepo: IApprovalRepository
  ) {
    this.proposalGenerator = new ProposalGenerator(optRepo);
    this.policyRegistry = new PolicyRegistry(optRepo);
  }

  /**
   * Generates scoped optimization proposals from validated Step 16 learnings.
   */
  public async generateProposals(input: GenerateProposalsInput): Promise<OptimizationProposal[]> {
    return this.proposalGenerator.generateProposals(input);
  }

  /**
   * Resolves applicable OpportunityScoringWeights for a target scope.
   */
  public async resolveScoringWeights(
    scope: PolicyScope
  ): Promise<ResolvedPolicy<OpportunityScoringWeights>> {
    return this.policyRegistry.resolveScoringWeights(scope);
  }

  /**
   * Resolves applicable ContentStrategyRules for a target scope.
   */
  public async resolveStrategyRules(
    scope: PolicyScope
  ): Promise<ResolvedPolicy<ContentStrategyRules>> {
    return this.policyRegistry.resolveStrategyRules(scope);
  }

  /**
   * Submits an optimization proposal to the Step 14 Human Approval system.
   */
  public async submitProposalForApproval(
    proposalId: string
  ): Promise<{ proposal: OptimizationProposal; approvalRequestId: string }> {
    const proposal = await this.optRepo.getProposalById(proposalId);
    if (!proposal) {
      throw new ProposalNotFoundError(`Optimization proposal "${proposalId}" not found.`);
    }

    if (proposal.status !== 'DRAFT' && proposal.status !== 'PENDING_APPROVAL') {
      throw new InvalidProposalStateError(
        `Cannot submit proposal in status "${proposal.status}" for human approval.`
      );
    }

    const payloadHash = computeCanonicalProposalHash({
      id: proposal.id,
      targetType: proposal.targetType,
      targetScope: proposal.targetScope,
      proposedConfiguration: proposal.proposedConfiguration,
    });

    const approvalReq = await this.approvalRepo.create({
      draftId: proposal.id,
      actionType: 'UPDATE_MARKETING_POLICY',
      payload: {
        proposalId: proposal.id,
        targetType: proposal.targetType,
        targetScope: proposal.targetScope,
        proposedConfiguration: proposal.proposedConfiguration,
        evidenceSummary: proposal.evidenceSummary,
        rationale: proposal.rationale,
      },
      payloadHash,
      status: 'PENDING',
      expiresAt: proposal.expiresAt,
    });

    await this.optRepo.updateProposalStatus(proposal.id, 'PENDING_APPROVAL', {
      approvalRequestId: approvalReq.id,
    });
    proposal.status = 'PENDING_APPROVAL';
    proposal.approvalRequestId = approvalReq.id;

    await this.optRepo.recordAuditEntry({
      proposalId: proposal.id,
      actionType: 'APPROVAL_SUBMITTED',
      actorType: 'SYSTEM',
      actorId: 'optimization_engine',
      details: {
        approvalRequestId: approvalReq.id,
        payloadHash,
      },
    });

    return {
      proposal,
      approvalRequestId: approvalReq.id,
    };
  }

  /**
   * Atomically validates human approval and activates the policy version.
   */
  public async activateApprovedProposal(input: ActivatePolicyInput): Promise<ActivatePolicyResult> {
    // 1. Authoritatively fetch proposal
    const proposal = await this.optRepo.getProposalById(input.proposalId);
    if (!proposal) {
      throw new ProposalNotFoundError(`Proposal "${input.proposalId}" does not exist.`);
    }

    // 2. Authoritatively fetch approval request from Step 14 repository
    const approval = await this.approvalRepo.getById(input.approvalRequestId);
    if (!approval) {
      throw new UnauthorizedPolicyActivationError(
        `Approval request "${input.approvalRequestId}" not found.`
      );
    }

    // 3. Strict Status Verification: Must be APPROVED
    if (approval.status !== 'APPROVED') {
      throw new UnauthorizedPolicyActivationError(
        `Cannot activate policy: approval status is "${approval.status}" (expected "APPROVED").`
      );
    }

    // 4. Human Operator Enforcement: Reject agent self-approval
    if (!approval.approvedBy || approval.approvedBy.startsWith('agent:')) {
      throw new UnauthorizedPolicyActivationError(
        `Agent self-approval is strictly forbidden. Approved by: "${approval.approvedBy || 'NONE'}".`
      );
    }

    // 5. Cryptographic Hash Binding Verification
    const expectedHash = computeCanonicalProposalHash({
      id: proposal.id,
      targetType: proposal.targetType,
      targetScope: proposal.targetScope,
      proposedConfiguration: proposal.proposedConfiguration,
    });

    if (expectedHash !== approval.payloadHash) {
      throw new OptimizationApprovalHashMismatchError(
        `Proposal hash mismatch detected. Recomputed hash "${expectedHash}" != recorded approval hash "${approval.payloadHash}".`
      );
    }

    // 6. Atomic Policy Activation
    const policyVersion = await this.policyRegistry.activateProposal(
      proposal,
      approval.approvedBy
    );

    const auditEntry = await this.optRepo.recordAuditEntry({
      policyId: policyVersion.id,
      proposalId: proposal.id,
      actionType: 'POLICY_ACTIVATED',
      actorType: 'HUMAN_OPERATOR',
      actorId: approval.approvedBy,
      details: {
        versionNumber: policyVersion.versionNumber,
        targetType: policyVersion.targetType,
      },
    });

    return {
      policyVersion,
      proposal: { ...proposal, status: 'ACTIVATED' },
      auditEntryId: auditEntry.id,
    };
  }

  /**
   * Rolls back an active policy to a specified historical version.
   */
  public async rollbackPolicy(input: RollbackPolicyInput): Promise<RollbackPolicyResult> {
    return this.policyRegistry.rollbackPolicy(input);
  }
}
