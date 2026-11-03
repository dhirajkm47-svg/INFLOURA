import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';

/**
 * Controlled Taxonomy of Optimization Targets
 */
export const OptimizationTargetTypeSchema = z.enum([
  'OPPORTUNITY_SCORING',
  'CONTENT_STRATEGY',
  'HOOK_SELECTION',
  'FORMAT_SELECTION',
  'CHANNEL_SELECTION',
  'CTA_SELECTION',
]);

/**
 * Scoped Policy Criteria (Compatible with domain taxonomies)
 */
export const PolicyScopeSchema = z.object({
  channel: z.string().optional(),
  targetAudience: z.string().optional(),
  funnelStage: z.string().optional(),
  contentFormat: z.string().optional(),
  contentPillar: z.string().optional(),
  targetOutcome: z.string().optional(),
  validUntil: IsoDateTimeSchema.optional(),
});

/**
 * Safe Opportunity Scoring Weights Configuration
 * Validates safe individual bounds (0.05 <= w <= 0.60) and exact sum to 1.0
 */
export const OpportunityScoringWeightsSchema = z
  .object({
    relevance: z.number().min(0.05).max(0.6),
    audienceFit: z.number().min(0.05).max(0.6),
    confidence: z.number().min(0.05).max(0.6),
    urgency: z.number().min(0.05).max(0.6),
    feasibility: z.number().min(0.05).max(0.6),
  })
  .superRefine((val, ctx) => {
    const sum =
      val.relevance +
      val.audienceFit +
      val.confidence +
      val.urgency +
      val.feasibility;
    if (Math.abs(sum - 1.0) > 0.001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Opportunity scoring weights must sum to 1.0 (current sum: ${sum.toFixed(4)})`,
      });
    }
  });

/**
 * Scoped Content Strategy Rules Configuration
 */
export const ContentStrategyRulesSchema = z.object({
  preferredHookTypes: z.array(z.string()).default([]),
  preferredFormats: z.array(z.string()).default([]),
  preferredCtas: z.array(z.string()).default([]),
  preferredPositioning: z.array(z.string()).default([]),
  preferredNarratives: z.array(z.string()).default([]),
  priorityMultiplier: z.number().min(0.5).max(2.0).default(1.0),
  rationale: z.string().optional(),
});

/**
 * Generic / Polymorphic Policy Configuration
 */
export const PolicyConfigurationSchema = z.union([
  OpportunityScoringWeightsSchema,
  ContentStrategyRulesSchema,
  z.record(z.unknown()),
]);

/**
 * Optimization Proposal Status State Machine
 */
export const ProposalStatusSchema = z.enum([
  'DRAFT',
  'EXPERIMENT_REQUIRED',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'ACTIVATED',
  'ROLLED_BACK',
  'EXPIRED',
]);

export const ProposalConfidenceSchema = z.enum(['HIGH', 'MEDIUM', 'LOW']);
export const ProposalRiskLevelSchema = z.enum(['HIGH', 'MEDIUM', 'LOW']);

/**
 * Optimization Proposal Schema
 */
export const OptimizationProposalSchema = z.object({
  id: IdSchema,
  targetType: OptimizationTargetTypeSchema,
  targetScope: PolicyScopeSchema,
  currentConfiguration: z.record(z.unknown()),
  proposedConfiguration: z.record(z.unknown()),
  supportingLearningIds: z.array(z.string()).min(1),
  supportingEvaluationIds: z.array(z.string()).min(1),
  evidenceSummary: z.string().min(1),
  rationale: z.string().min(1),
  expectedImpact: z.string().min(1),
  confidence: ProposalConfidenceSchema,
  riskLevel: ProposalRiskLevelSchema,
  status: ProposalStatusSchema.default('DRAFT'),
  approvalRequestId: z.string().optional(),
  rollbackConfiguration: z.record(z.unknown()),
  expiresAt: IsoDateTimeSchema.optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

export const CreateOptimizationProposalInputSchema = z.object({
  targetType: OptimizationTargetTypeSchema,
  targetScope: PolicyScopeSchema,
  currentConfiguration: z.record(z.unknown()),
  proposedConfiguration: z.record(z.unknown()),
  supportingLearningIds: z.array(z.string()).min(1),
  supportingEvaluationIds: z.array(z.string()).min(1),
  evidenceSummary: z.string().min(1),
  rationale: z.string().min(1),
  expectedImpact: z.string().min(1),
  confidence: ProposalConfidenceSchema,
  riskLevel: ProposalRiskLevelSchema,
  rollbackConfiguration: z.record(z.unknown()),
  expiresAt: IsoDateTimeSchema.optional(),
});

/**
 * Optimization Policy Version Schema (Immutable)
 */
export const PolicyStatusSchema = z.enum([
  'ACTIVE',
  'SUPERSEDED',
  'ARCHIVED',
  'ROLLED_BACK',
]);

export const OptimizationPolicyVersionSchema = z.object({
  id: IdSchema,
  versionNumber: z.number().int().positive(),
  targetType: OptimizationTargetTypeSchema,
  scope: PolicyScopeSchema,
  configuration: z.record(z.unknown()),
  configurationHash: z.string().min(1),
  status: PolicyStatusSchema.default('ACTIVE'),
  proposalId: z.string().optional(),
  parentVersionId: z.string().nullable().optional(),
  activatedBy: z.string().min(1),
  activatedAt: IsoDateTimeSchema,
  createdAt: IsoDateTimeSchema,
});

export const CreatePolicyVersionInputSchema = z.object({
  targetType: OptimizationTargetTypeSchema,
  scope: PolicyScopeSchema,
  configuration: z.record(z.unknown()),
  configurationHash: z.string().min(1),
  proposalId: z.string().optional(),
  parentVersionId: z.string().nullable().optional(),
  activatedBy: z.string().min(1),
});

/**
 * Optimization Audit Log Schema
 */
export const OptimizationAuditEntrySchema = z.object({
  id: IdSchema,
  policyId: z.string().optional(),
  proposalId: z.string().optional(),
  actionType: z.enum([
    'PROPOSAL_CREATED',
    'EXPERIMENT_INITIATED',
    'APPROVAL_SUBMITTED',
    'POLICY_ACTIVATED',
    'POLICY_ROLLED_BACK',
    'POLICY_EXPIRED',
  ]),
  actorType: z.enum(['HUMAN_OPERATOR', 'AGENT', 'SYSTEM']),
  actorId: z.string().min(1),
  details: z.record(z.unknown()).default({}),
  timestamp: IsoDateTimeSchema,
});

// Inferred TypeScript Types
export type OptimizationTargetType = z.infer<typeof OptimizationTargetTypeSchema>;
export type PolicyScope = z.infer<typeof PolicyScopeSchema>;
export type OpportunityScoringWeights = z.infer<typeof OpportunityScoringWeightsSchema>;
export type ContentStrategyRules = z.infer<typeof ContentStrategyRulesSchema>;
export type PolicyConfiguration = z.infer<typeof PolicyConfigurationSchema>;
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;
export type ProposalConfidence = z.infer<typeof ProposalConfidenceSchema>;
export type ProposalRiskLevel = z.infer<typeof ProposalRiskLevelSchema>;
export type OptimizationProposal = z.infer<typeof OptimizationProposalSchema>;
export type CreateOptimizationProposalInput = z.infer<typeof CreateOptimizationProposalInputSchema>;
export type PolicyStatus = z.infer<typeof PolicyStatusSchema>;
export type OptimizationPolicyVersion = z.infer<typeof OptimizationPolicyVersionSchema>;
export type CreatePolicyVersionInput = z.infer<typeof CreatePolicyVersionInputSchema>;
export type OptimizationAuditEntry = z.infer<typeof OptimizationAuditEntrySchema>;
