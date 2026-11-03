import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type {
  OptimizationTargetType,
  PolicyScope,
  ProposalConfidence,
  ProposalRiskLevel,
  ProposalStatus,
  PolicyStatus,
} from '@infloura/schemas';

/**
 * Optimization Proposals Table
 */
export const optimizationProposals = sqliteTable(
  'optimization_proposals',
  {
    id: text('id').primaryKey(),
    targetType: text('target_type').$type<OptimizationTargetType>().notNull(),
    targetScope: text('target_scope', { mode: 'json' }).$type<PolicyScope>().notNull(),
    currentConfiguration: text('current_configuration', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    proposedConfiguration: text('proposed_configuration', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    supportingLearningIds: text('supporting_learning_ids', { mode: 'json' }).$type<string[]>().notNull(),
    supportingEvaluationIds: text('supporting_evaluation_ids', { mode: 'json' }).$type<string[]>().notNull(),
    evidenceSummary: text('evidence_summary').notNull(),
    rationale: text('rationale').notNull(),
    expectedImpact: text('expected_impact').notNull(),
    confidence: text('confidence').$type<ProposalConfidence>().notNull(),
    riskLevel: text('risk_level').$type<ProposalRiskLevel>().notNull(),
    status: text('status').$type<ProposalStatus>().notNull().default('DRAFT'),
    approvalRequestId: text('approval_request_id'),
    rollbackConfiguration: text('rollback_configuration', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('opt_prop_target_type_idx').on(table.targetType),
    index('opt_prop_status_idx').on(table.status),
    index('opt_prop_created_at_idx').on(table.createdAt),
  ]
);

/**
 * Optimization Policy Versions Table (Immutable historical snapshots)
 */
export const optimizationPolicyVersions = sqliteTable(
  'optimization_policy_versions',
  {
    id: text('id').primaryKey(),
    versionNumber: integer('version_number').notNull(),
    targetType: text('target_type').$type<OptimizationTargetType>().notNull(),
    scope: text('scope', { mode: 'json' }).$type<PolicyScope>().notNull(),
    configuration: text('configuration', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    configurationHash: text('configuration_hash').notNull(),
    status: text('status').$type<PolicyStatus>().notNull().default('ACTIVE'),
    proposalId: text('proposal_id'),
    parentVersionId: text('parent_version_id'),
    activatedBy: text('activated_by').notNull(),
    activatedAt: text('activated_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('opt_policy_target_type_idx').on(table.targetType),
    index('opt_policy_status_idx').on(table.status),
    index('opt_policy_version_idx').on(table.versionNumber),
    uniqueIndex('opt_policy_target_version_uniq_idx').on(table.targetType, table.versionNumber),
  ]
);

/**
 * Optimization Audit Logs Table
 */
export const optimizationAuditLogs = sqliteTable(
  'optimization_audit_logs',
  {
    id: text('id').primaryKey(),
    policyId: text('policy_id'),
    proposalId: text('proposal_id'),
    actionType: text('action_type').notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    details: text('details', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    timestamp: text('timestamp').notNull(),
  },
  (table) => [
    index('opt_audit_policy_id_idx').on(table.policyId),
    index('opt_audit_proposal_id_idx').on(table.proposalId),
    index('opt_audit_timestamp_idx').on(table.timestamp),
  ]
);

export type OptimizationProposalRow = typeof optimizationProposals.$inferSelect;
export type InsertOptimizationProposalRow = typeof optimizationProposals.$inferInsert;

export type OptimizationPolicyVersionRow = typeof optimizationPolicyVersions.$inferSelect;
export type InsertOptimizationPolicyVersionRow = typeof optimizationPolicyVersions.$inferInsert;

export type OptimizationAuditLogRow = typeof optimizationAuditLogs.$inferSelect;
export type InsertOptimizationAuditLogRow = typeof optimizationAuditLogs.$inferInsert;
