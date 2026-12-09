import { sqliteTable, text, integer, index, uniqueIndex, primaryKey, foreignKey } from 'drizzle-orm/sqlite-core';
import type {
  MediaAssetKind,
  MediaAssetStatus,
  MediaAssetStorageState,
  ProjectAssetRole,
} from '@infloura/schemas';
import { videoProjects } from './video-editing.js';

export const workspaceStorageQuotas = sqliteTable('workspace_storage_quotas', {
  workspaceId: text('workspace_id').primaryKey(),
  maxTotalBytes: integer('max_total_bytes').notNull(),
  usedBytes: integer('used_bytes').notNull().default(0),
  reservedBytes: integer('reserved_bytes').notNull().default(0),
  maxConcurrentUploads: integer('max_concurrent_uploads').notNull().default(2),
  activeUploads: integer('active_uploads').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export type WorkspaceStorageQuotaRow = typeof workspaceStorageQuotas.$inferSelect;
export type InsertWorkspaceStorageQuotaRow = typeof workspaceStorageQuotas.$inferInsert;

export const mediaAssets = sqliteTable(
  'media_assets',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaceStorageQuotas.workspaceId, { onDelete: 'restrict' }),
    status: text('status').$type<MediaAssetStatus>().notNull().default('UPLOAD_INITIATED'),
    storageState: text('storage_state').$type<MediaAssetStorageState>().notNull().default('NONE'),
    mediaKind: text('media_kind').$type<MediaAssetKind>().notNull(),
    originalFilename: text('original_filename').notNull(),
    declaredMimeType: text('declared_mime_type').notNull(),
    detectedMimeType: text('detected_mime_type'),
    stagingKey: text('staging_key'),
    storageKey: text('storage_key'),
    sha256Hex: text('sha256_hex'),
    expectedSizeBytes: integer('expected_size_bytes').notNull(),
    actualSizeBytes: integer('actual_size_bytes'),
    quotaReservedBytes: integer('quota_reserved_bytes').notNull().default(0),
    quotaUsedBytes: integer('quota_used_bytes').notNull().default(0),
    uploadSlotHeld: integer('upload_slot_held').notNull().default(0),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    writerInstanceId: text('writer_instance_id'),
    uploadAttemptToken: text('upload_attempt_token'),
    uploadVersion: integer('upload_version').notNull().default(1),
    activeWriterVersion: integer('active_writer_version'),
    uploadExpiresAt: text('upload_expires_at').notNull(),
    validationEpoch: integer('validation_epoch').notNull().default(0),
    validationAttempts: integer('validation_attempts').notNull().default(0),
    validationLeaseExpiresAt: text('validation_lease_expires_at'),
    metadataJson: text('metadata_json'),
    rejectionReason: text('rejection_reason'),
    objectDeletedAt: text('object_deleted_at'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('media_assets_ws_idempotency_uniq_idx').on(table.workspaceId, table.idempotencyKey),
    uniqueIndex('media_assets_id_ws_uniq_idx').on(table.id, table.workspaceId),
    index('media_assets_ws_status_idx').on(table.workspaceId, table.status),
    index('media_assets_expiry_idx').on(table.status, table.uploadExpiresAt),
    index('media_assets_storage_purge_idx').on(table.storageState, table.status),
    index('media_assets_validation_lease_idx').on(table.status, table.validationLeaseExpiresAt),
  ]
);

export type MediaAssetRow = typeof mediaAssets.$inferSelect;
export type InsertMediaAssetRow = typeof mediaAssets.$inferInsert;

export const videoProjectAssets = sqliteTable(
  'video_project_assets',
  {
    videoProjectId: text('video_project_id').notNull(),
    assetId: text('asset_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    role: text('role').$type<ProjectAssetRole>().notNull().default('SOURCE'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.videoProjectId, table.assetId] }),
    index('video_project_assets_ws_proj_idx').on(table.workspaceId, table.videoProjectId, table.sortOrder),
    index('video_project_assets_ws_asset_idx').on(table.workspaceId, table.assetId),
    foreignKey({
      columns: [table.videoProjectId, table.workspaceId],
      foreignColumns: [videoProjects.id, videoProjects.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.assetId, table.workspaceId],
      foreignColumns: [mediaAssets.id, mediaAssets.workspaceId],
    }).onDelete('restrict'),
  ]
);

export type VideoProjectAssetRow = typeof videoProjectAssets.$inferSelect;
export type InsertVideoProjectAssetRow = typeof videoProjectAssets.$inferInsert;

export const mediaAssetEvents = sqliteTable(
  'media_asset_events',
  {
    id: text('id').primaryKey(),
    assetId: text('asset_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    eventType: text('event_type').notNull(),
    actorSubject: text('actor_subject').notNull(),
    uploadVersion: integer('upload_version').notNull(),
    previousStatus: text('previous_status').$type<MediaAssetStatus>(),
    newStatus: text('new_status').$type<MediaAssetStatus>().notNull(),
    previousStorageState: text('previous_storage_state').$type<MediaAssetStorageState>(),
    newStorageState: text('new_storage_state').$type<MediaAssetStorageState>().notNull(),
    detailsJson: text('details_json'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('media_asset_events_ws_asset_idx').on(table.workspaceId, table.assetId, table.createdAt),
    foreignKey({
      columns: [table.assetId, table.workspaceId],
      foreignColumns: [mediaAssets.id, mediaAssets.workspaceId],
    }).onDelete('restrict'),
  ]
);

export type MediaAssetEventRow = typeof mediaAssetEvents.$inferSelect;
export type InsertMediaAssetEventRow = typeof mediaAssetEvents.$inferInsert;
