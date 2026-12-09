import { sqliteTable, text, integer, index, uniqueIndex, primaryKey, foreignKey } from 'drizzle-orm/sqlite-core';
import type { VideoProjectStatus, VideoEditingJobStatus } from '@infloura/schemas';
import { contentDrafts } from './drafts.js';

export type WorkspaceMembershipRole = 'OWNER' | 'ADMIN' | 'OPERATOR' | 'VIEWER';

export const workspaceMemberships = sqliteTable(
  'workspace_memberships',
  {
    workspaceId: text('workspace_id').notNull(),
    principalSubject: text('principal_subject').notNull(),
    role: text('role').$type<WorkspaceMembershipRole>().notNull(),
    isActive: integer('is_active').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.principalSubject] }),
    index('workspace_memberships_subject_idx').on(table.principalSubject, table.isActive),
  ]
);

export type WorkspaceMembershipRow = typeof workspaceMemberships.$inferSelect;
export type InsertWorkspaceMembershipRow = typeof workspaceMemberships.$inferInsert;

export const videoProjects = sqliteTable(
  'video_projects',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    contentDraftId: text('content_draft_id').references(() => contentDrafts.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    status: text('status').$type<VideoProjectStatus>().notNull().default('DRAFT'),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').notNull(),
    metadataJson: text('metadata_json'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('video_projects_id_ws_uniq_idx').on(table.id, table.workspaceId),
    index('video_projects_ws_status_idx').on(table.workspaceId, table.status),
    index('video_projects_draft_idx').on(table.contentDraftId),
  ]
);

export type VideoProjectRow = typeof videoProjects.$inferSelect;
export type InsertVideoProjectRow = typeof videoProjects.$inferInsert;

export const videoEditingJobs = sqliteTable(
  'video_editing_jobs',
  {
    id: text('id').primaryKey(),
    videoProjectId: text('video_project_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    status: text('status').$type<VideoEditingJobStatus>().notNull().default('QUEUED'),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    totalAttempts: integer('total_attempts').notNull().default(0),
    retryGeneration: integer('retry_generation').notNull().default(0),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: text('lease_expires_at'),
    leaseEpoch: integer('lease_epoch').notNull().default(0),
    version: integer('version').notNull().default(1),
    availableAt: text('available_at').notNull(),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    lastErrorCode: text('last_error_code'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('video_jobs_project_idempotency_uniq_idx').on(table.videoProjectId, table.idempotencyKey),
    uniqueIndex('video_jobs_id_ws_uniq_idx').on(table.id, table.workspaceId),
    index('video_jobs_status_available_idx').on(table.status, table.availableAt),
    index('video_jobs_status_lease_idx').on(table.status, table.leaseExpiresAt),
    index('video_jobs_ws_created_idx').on(table.workspaceId, table.createdAt),
    foreignKey({
      columns: [table.videoProjectId, table.workspaceId],
      foreignColumns: [videoProjects.id, videoProjects.workspaceId],
    }).onDelete('cascade'),
  ]
);

export type VideoEditingJobRow = typeof videoEditingJobs.$inferSelect;
export type InsertVideoEditingJobRow = typeof videoEditingJobs.$inferInsert;

export const videoEditingJobEvents = sqliteTable(
  'video_editing_job_events',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    eventType: text('event_type').notNull(),
    actorSubject: text('actor_subject').notNull(),
    retryGeneration: integer('retry_generation').notNull(),
    previousStatus: text('previous_status').$type<VideoEditingJobStatus>().notNull(),
    newStatus: text('new_status').$type<VideoEditingJobStatus>().notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('video_job_events_job_idx').on(table.jobId, table.createdAt),
    foreignKey({
      columns: [table.jobId, table.workspaceId],
      foreignColumns: [videoEditingJobs.id, videoEditingJobs.workspaceId],
    }).onDelete('cascade'),
  ]
);

export type VideoEditingJobEventRow = typeof videoEditingJobEvents.$inferSelect;
export type InsertVideoEditingJobEventRow = typeof videoEditingJobEvents.$inferInsert;
