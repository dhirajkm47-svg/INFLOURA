import type {
  ContentStrategyRules,
  OpportunityScoringWeights,
  OptimizationPolicyVersion,
  OptimizationProposal,
  OptimizationTargetType,
  PolicyScope,
  MarketingLearningRecord,
  PerformanceEvaluation,
} from '@infloura/schemas';

export interface ResolvedPolicy<T = Record<string, unknown>> {
  policyVersionId: string;
  versionNumber: number;
  targetType: OptimizationTargetType;
  scope: PolicyScope;
  configuration: T;
  isDefaultBaseline: boolean;
  specificityScore: number;
}

export interface GenerateProposalsInput {
  learnings: MarketingLearningRecord[];
  evaluations: PerformanceEvaluation[];
}

export interface ActivatePolicyInput {
  proposalId: string;
  approvalRequestId: string;
}

export interface ActivatePolicyResult {
  policyVersion: OptimizationPolicyVersion;
  proposal: OptimizationProposal;
  auditEntryId: string;
}

export interface RollbackPolicyInput {
  targetType: OptimizationTargetType;
  rollbackToVersionId: string;
  actorId: string;
  reason: string;
}

export interface RollbackPolicyResult {
  restoredPolicyVersion: OptimizationPolicyVersion;
  auditEntryId: string;
}

export interface OptimizationExperimentPlan {
  experimentName: string;
  hypothesis: string;
  targetObjective: string;
  scope: PolicyScope;
  primaryMetric: string;
  minimumSampleSize: number;
  controlConfiguration: Record<string, unknown>;
  variantConfiguration: Record<string, unknown>;
  rollbackConfiguration: Record<string, unknown>;
}

export interface IOptimizationEngine {
  generateProposals(input: GenerateProposalsInput): Promise<OptimizationProposal[]>;
  resolveScoringWeights(scope: PolicyScope): Promise<ResolvedPolicy<OpportunityScoringWeights>>;
  resolveStrategyRules(scope: PolicyScope): Promise<ResolvedPolicy<ContentStrategyRules>>;
  activateApprovedProposal(input: ActivatePolicyInput): Promise<ActivatePolicyResult>;
  rollbackPolicy(input: RollbackPolicyInput): Promise<RollbackPolicyResult>;
}
