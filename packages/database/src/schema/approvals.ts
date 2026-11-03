import { sqliteTable, text, index } from 'drizzle-orm/sqlite-core';

/**
 * Approval Requests Table
 * Human-in-the-loop review requests with cryptographic payload hash binding
 */
export const approvalRequests = sqliteTable(
  'approval_requests',
  {
    id: text('id').primaryKey(),
    draftId: text('draft_id').notNull(),
    actionType: text('action_type').notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    payloadHash: text('payload_hash').notNull(),
    status: text('status').notNull(),
    reviewerFeedback: text('reviewer_feedback'),
    approvedBy: text('approved_by'),
    approvedAt: text('approved_at'),
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('approval_requests_status_idx').on(table.status),
    index('approval_requests_draft_id_idx').on(table.draftId),
    index('approval_requests_created_at_idx').on(table.createdAt),
  ]
);

/**
 * Approval Audit Entries Table
 * Immutable audit trail tracking every human and system decision
 */
export const approvalAuditEntries = sqliteTable(
  'approval_audit_entries',
  {
    id: text('id').primaryKey(),
    approvalId: text('approval_id')
      .notNull()
      .references(() => approvalRequests.id, { onDelete: 'cascade' }),
    previousStatus: text('previous_status').notNull(),
    newStatus: text('new_status').notNull(),
    actor: text('actor').notNull(),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('approval_audit_approval_id_idx').on(table.approvalId),
    index('approval_audit_created_at_idx').on(table.createdAt),
  ]
);

export type ApprovalRequestRow = typeof approvalRequests.$inferSelect;
export type InsertApprovalRequestRow = typeof approvalRequests.$inferInsert;
export type ApprovalAuditEntryRow = typeof approvalAuditEntries.$inferSelect;
export type InsertApprovalAuditEntryRow = typeof approvalAuditEntries.$inferInsert;
