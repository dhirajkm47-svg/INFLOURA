import crypto from 'node:crypto';
import path from 'node:path';
import { eq, desc, and, sql, inArray, isNull } from 'drizzle-orm';
import type {
  ApprovalActorType,
  ApprovalAuditEntry,
  ApprovalActionType,
  ApprovalRequest,
  ContentDraft,
  CreateContentDraftInput,
  ContentStatus,
  ContentPlatform,
  ContentFormat,
  RenderedMediaAsset,
} from '@infloura/schemas';
import type {
  IContentDraftRepository,
  ContentDraftFilterOptions,
  AttachMediaAssetOptions,
  AtomicDraftEditInput,
  AtomicDraftEditResult,
} from '../interfaces/content-draft.interface.js';
import type Database from 'better-sqlite3';
import type { DatabaseInstance, InflouraDatabase } from '../client.js';
import type { WorkerFencingContext, WriterTestHooks } from '../interfaces/cycle.interface.js';
import { assertWorkerFencingValid } from './fencing-assertions.js';
import * as schema from '../schema/index.js';

export function extractMediaFilename(asset: RenderedMediaAsset | unknown): string | null {
  if (!asset || typeof asset !== 'object') return null;
  const a = asset as Partial<RenderedMediaAsset>;

  if (typeof a.filePath === 'string' && a.filePath.trim().length > 0) {
    try {
      const bn = path.basename(a.filePath.trim());
      if (bn && bn !== '.' && bn !== '/' && bn !== '\\') {
        return bn;
      }
    } catch {}
  }

  if (typeof a.localPreviewUrl === 'string' && a.localPreviewUrl.trim().length > 0) {
    try {
      const parsed = new URL(a.localPreviewUrl.trim(), 'http://localhost');
      const bn = path.basename(parsed.pathname);
      if (bn && bn !== '.' && bn !== '/' && bn !== '\\') {
        return bn;
      }
    } catch {
      const bn = path.basename(a.localPreviewUrl.trim());
      if (bn && bn !== '.' && bn !== '/' && bn !== '\\') {
        return bn;
      }
    }
  }

  return null;
}

export class ImmutableDraftError extends Error {
  constructor(public readonly draftId: string, public readonly status: string) {
    super(
      `Cannot update content for draft "${draftId}" in "${status}" state. Approved, executing, and published drafts are immutable.`
    );
    this.name = 'ImmutableDraftError';
  }
}

export class CorruptedDraftStructuredContentError extends Error {
  constructor(public readonly draftId: string, reason: string) {
    super(`Draft "${draftId}" contains malformed structured_content data: ${reason}`);
    this.name = 'CorruptedDraftStructuredContentError';
  }
}

export class DraftEditConflictError extends Error {
  constructor(public readonly draftId: string, message: string) {
    super(message);
    this.name = 'DraftEditConflictError';
  }
}

function serializeStructuredContent(value: unknown, draftId: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new CorruptedDraftStructuredContentError(
      draftId,
      'structuredContent must be a plain JSON object.'
    );
  }
  return JSON.stringify(value);
}

function parseStructuredContentSafely(
  raw: string | Record<string, unknown> | null | undefined,
  draftId: string
): Record<string, unknown> | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw === 'object') {
    if (Array.isArray(raw)) {
      throw new CorruptedDraftStructuredContentError(
        draftId,
        'structuredContent JSON must be an object, not an array.'
      );
    }
    return raw;
  }
  if (typeof raw !== 'string') {
    throw new CorruptedDraftStructuredContentError(
      draftId,
      `unexpected column type "${typeof raw}".`
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err: any) {
    throw new CorruptedDraftStructuredContentError(
      draftId,
      `invalid JSON syntax (${err?.message || String(err)}).`
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CorruptedDraftStructuredContentError(
      draftId,
      'parsed JSON value must be a non-null object.'
    );
  }
  return parsed as Record<string, unknown>;
}

export class SqliteContentDraftRepository implements IContentDraftRepository {
  private readonly db: InflouraDatabase;
  private readonly sqlite: Database.Database;

  constructor(dbOrInstance: InflouraDatabase | DatabaseInstance) {
    if ('sqlite' in dbOrInstance && 'db' in dbOrInstance) {
      this.db = dbOrInstance.db;
      this.sqlite = dbOrInstance.sqlite;
    } else {
      this.db = dbOrInstance as InflouraDatabase;
      this.sqlite = (dbOrInstance as any).session?.client ?? (dbOrInstance as any).$client;
    }
  }

  async create(
    input: CreateContentDraftInput & { id?: string; workspaceId?: string | null | undefined },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<ContentDraft> {
    if (testHooks?.beforeTransactionEntry) {
      await testHooks.beforeTransactionEntry();
    }

    const id = input.id || `drf_${crypto.randomUUID()}`;
    const mediaFilename = input.mediaAsset ? extractMediaFilename(input.mediaAsset) : null;
    const serializedStructured = serializeStructuredContent(input.structuredContent, id);

    const createTx = this.sqlite.transaction(() => {
      const now = new Date().toISOString();

      if (workerFencing) {
        assertWorkerFencingValid(this.sqlite, workerFencing, now);
      }

      const newRecord: schema.InsertContentDraftRow = {
        id,
        workspaceId: input.workspaceId ?? null,
        cycleId: input.cycleId ?? null,
        strategyId: input.strategyId ?? null,
        opportunityId: input.opportunityId || null,
        platform: input.platform,
        format: input.format,
        status: input.status,
        title: input.title ?? null,
        hook: {
          hookText: input.hook.hookText,
          hookPattern: input.hook.hookPattern,
          targetEmotion: input.hook.targetEmotion,
        },
        body: input.body,
        caption: input.caption ?? null,
        callToAction: input.callToAction || null,
        hashtags: input.hashtags || [],
        visualSuggestions: input.visualSuggestions || [],
        structuredContent: serializedStructured,
        mediaAsset: input.mediaAsset ? (input.mediaAsset as any) : null,
        mediaFilename,
        payloadHash: input.payloadHash,
        createdAt: now,
        updatedAt: now,
      };

      const stmt = this.sqlite.prepare(`
        INSERT INTO content_drafts (
          id, workspace_id, cycle_id, strategy_id, opportunity_id, platform, format, status,
          title, hook, body, caption, call_to_action, hashtags, visual_suggestions,
          structured_content, media_asset, media_filename, payload_hash, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?
        )
      `);

      stmt.run(
        newRecord.id,
        newRecord.workspaceId,
        newRecord.cycleId,
        newRecord.strategyId,
        newRecord.opportunityId,
        newRecord.platform,
        newRecord.format,
        newRecord.status,
        newRecord.title,
        JSON.stringify(newRecord.hook),
        newRecord.body,
        newRecord.caption,
        newRecord.callToAction,
        JSON.stringify(newRecord.hashtags),
        JSON.stringify(newRecord.visualSuggestions),
        newRecord.structuredContent ? JSON.stringify(newRecord.structuredContent) : null,
        newRecord.mediaAsset ? JSON.stringify(newRecord.mediaAsset) : null,
        newRecord.mediaFilename,
        newRecord.payloadHash,
        now,
        now
      );

      return this.mapToDomain(newRecord);
    });

    return createTx.immediate();
  }

  async getById(id: string): Promise<ContentDraft | null> {
    const [row] = await this.db
      .select()
      .from(schema.contentDrafts)
      .where(eq(schema.contentDrafts.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async list(options?: ContentDraftFilterOptions): Promise<ContentDraft[]> {
    const conditions = [];

    if (options?.workspaceId !== undefined) {
      if (options.workspaceId === null) {
        conditions.push(isNull(schema.contentDrafts.workspaceId));
      } else {
        conditions.push(eq(schema.contentDrafts.workspaceId, options.workspaceId));
      }
    }
    if (options?.cycleId) {
      conditions.push(eq(schema.contentDrafts.cycleId, options.cycleId));
    }
    if (options?.strategyId) {
      conditions.push(eq(schema.contentDrafts.strategyId, options.strategyId));
    }
    if (options?.status) {
      conditions.push(eq(schema.contentDrafts.status, options.status));
    }
    if (options?.platform) {
      conditions.push(eq(schema.contentDrafts.platform, options.platform));
    }
    if (options?.format) {
      conditions.push(eq(schema.contentDrafts.format, options.format));
    }
    if (options?.opportunityId) {
      conditions.push(eq(schema.contentDrafts.opportunityId, options.opportunityId));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    let query = this.db
      .select()
      .from(schema.contentDrafts)
      .where(whereClause)
      .orderBy(desc(schema.contentDrafts.createdAt));

    if (options?.limit) {
      query = query.limit(options.limit) as any;
    }
    if (options?.offset) {
      query = query.offset(options.offset) as any;
    }

    const rows = await query;
    return rows.map((r) => this.mapToDomain(r));
  }

  async updateStatus(id: string, status: ContentStatus): Promise<ContentDraft | null> {
    const now = new Date().toISOString();

    const result = await this.db
      .update(schema.contentDrafts)
      .set({ status, updatedAt: now })
      .where(eq(schema.contentDrafts.id, id));

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }

  async updateContent(
    id: string,
    updates: Partial<
      Pick<
        ContentDraft,
        'title' | 'body' | 'caption' | 'hook' | 'callToAction' | 'hashtags' | 'visualSuggestions' | 'structuredContent' | 'payloadHash' | 'mediaAsset'
      >
    >
  ): Promise<ContentDraft | null> {
    const permittedStatuses: ContentStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'];
    const now = new Date().toISOString();

    const updatePayload: Partial<schema.InsertContentDraftRow> = {
      updatedAt: now,
    };

    if (updates.title !== undefined) updatePayload.title = updates.title ?? null;
    if (updates.body !== undefined) updatePayload.body = updates.body;
    if (updates.caption !== undefined) updatePayload.caption = updates.caption ?? null;
    if (updates.hook !== undefined) {
      updatePayload.hook = {
        hookText: updates.hook.hookText,
        hookPattern: updates.hook.hookPattern,
        targetEmotion: updates.hook.targetEmotion,
      };
    }
    if (updates.callToAction !== undefined) updatePayload.callToAction = updates.callToAction || null;
    if (updates.hashtags !== undefined) updatePayload.hashtags = updates.hashtags;
    if (updates.visualSuggestions !== undefined) updatePayload.visualSuggestions = updates.visualSuggestions;
    if (updates.structuredContent !== undefined) {
      updatePayload.structuredContent = serializeStructuredContent(updates.structuredContent, id);
    }
    if (updates.payloadHash !== undefined) updatePayload.payloadHash = updates.payloadHash;
    if (updates.mediaAsset !== undefined) {
      updatePayload.mediaAsset = updates.mediaAsset ? (updates.mediaAsset as any) : null;
      updatePayload.mediaFilename = updates.mediaAsset ? extractMediaFilename(updates.mediaAsset) : null;
    }

    // Atomic SQL update enforcing permitted statuses directly in WHERE clause
    const result = await this.db
      .update(schema.contentDrafts)
      .set(updatePayload)
      .where(
        and(
          eq(schema.contentDrafts.id, id),
          inArray(schema.contentDrafts.status, permittedStatuses as any)
        )
      );

    if ((result.changes ?? 0) === 0) {
      // Differentiate between nonexistent draft and non-permitted/immutable draft
      const existing = await this.getById(id);
      if (!existing) {
        return null;
      }
      if (!permittedStatuses.includes(existing.status)) {
        throw new ImmutableDraftError(id, existing.status);
      }
      return existing;
    }

    return this.getById(id);
  }

  async attachMediaAssetAndInvalidateApprovals(
    draftId: string,
    mediaAsset: RenderedMediaAsset,
    newPayloadHash: string,
    options?: AttachMediaAssetOptions
  ): Promise<ContentDraft> {
    const now = new Date().toISOString();

    const [existing] = await this.db
      .select()
      .from(schema.contentDrafts)
      .where(eq(schema.contentDrafts.id, draftId));

    if (!existing) {
      throw new Error(`Content draft with id "${draftId}" not found`);
    }

    const permittedStatuses: ContentStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'];
    if (!permittedStatuses.includes(existing.status as ContentStatus)) {
      throw new Error(
        `Draft was modified concurrently or entered non-permitted status (${existing.status}) during rendering; commit rejected.`
      );
    }

    if (options?.expectedOriginalHash && existing.payloadHash !== options.expectedOriginalHash) {
      throw new Error(
        `Draft was modified concurrently during rendering; commit rejected (expected hash ${options.expectedOriginalHash}, found ${existing.payloadHash})`
      );
    }

    const sp = `sp_attach_media_${crypto.randomUUID().replace(/-/g, '_')}`;
    this.db.run(sql.raw(`SAVEPOINT ${sp}`));

    try {
      const whereClause = options?.expectedOriginalHash
        ? and(
            eq(schema.contentDrafts.id, draftId),
            eq(schema.contentDrafts.payloadHash, options.expectedOriginalHash),
            inArray(schema.contentDrafts.status, permittedStatuses as any)
          )
        : and(
            eq(schema.contentDrafts.id, draftId),
            inArray(schema.contentDrafts.status, permittedStatuses as any)
          );

      const mediaFilename = extractMediaFilename(mediaAsset);

      const updateRes = await this.db
        .update(schema.contentDrafts)
        .set({
          mediaAsset: mediaAsset as any,
          mediaFilename,
          payloadHash: newPayloadHash,
          status: 'PENDING_APPROVAL',
          updatedAt: now,
        })
        .where(whereClause);

      if ((updateRes.changes ?? 0) === 0) {
        throw new Error(
          'Draft was modified concurrently or entered non-permitted status during rendering; commit rejected.'
        );
      }

      // Expire any PENDING or APPROVED approval requests for this draft
      const conflictingApprovals = await this.db
        .select()
        .from(schema.approvalRequests)
        .where(
          and(
            eq(schema.approvalRequests.draftId, draftId),
            inArray(schema.approvalRequests.status, ['PENDING', 'APPROVED'])
          )
        );

      for (const appr of conflictingApprovals) {
        await this.db
          .update(schema.approvalRequests)
          .set({
            status: 'EXPIRED',
            updatedAt: now,
          })
          .where(eq(schema.approvalRequests.id, appr.id));

        await this.db.insert(schema.approvalAuditEntries).values({
          id: `aud_${crypto.randomUUID()}`,
          approvalId: appr.id,
          previousStatus: appr.status,
          newStatus: 'EXPIRED',
          actor: 'SYSTEM',
          metadata: {
            reason: options?.reason || 'Superseded by media asset re-render',
            newPayloadHash,
          },
          createdAt: now,
        });
      }

      this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));
    } catch (err) {
      this.db.run(sql.raw(`ROLLBACK TO SAVEPOINT ${sp}`));
      this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));
      throw err;
    }

    const updated = await this.getById(draftId);
    return updated!;
  }

  async isMediaFilenameReferenced(filename: string): Promise<boolean> {
    if (!filename || typeof filename !== 'string') {
      return false;
    }
    const cleanFilename = path.basename(filename.trim());
    if (!cleanFilename || cleanFilename === '.' || cleanFilename === '/' || cleanFilename === '\\') {
      return false;
    }

    // Parameterized exact match on indexed media_filename column (strictly O(log N) covering index)
    // Avoids recurring full-table scans on misses while guaranteeing unreferenced files return false immediately
    const [row] = await this.db
      .select({ id: schema.contentDrafts.id })
      .from(schema.contentDrafts)
      .where(eq(schema.contentDrafts.mediaFilename, cleanFilename))
      .limit(1);

    return Boolean(row);
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db
      .delete(schema.contentDrafts)
      .where(eq(schema.contentDrafts.id, id));
    return (result.changes ?? 0) > 0;
  }

  /**
   * Atomically updates editable draft content, recomputes/persists the canonical payloadHash,
   * updates all pending approval payloads/hashes (or opens a new PENDING approval if previously rejected),
   * and appends immutable approval_audit_entries inside one SQLite SAVEPOINT transaction.
   */
  async editDraftAndSyncApprovalsAtomically(
    input: AtomicDraftEditInput
  ): Promise<AtomicDraftEditResult | null> {
    const permittedStatuses: ContentStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'];
    const now = new Date().toISOString();
    const sp = `sp_edit_draft_${crypto.randomUUID().replace(/-/g, '_')}`;

    this.db.run(sql.raw(`SAVEPOINT ${sp}`));
    try {
      const [row] = await this.db
        .select()
        .from(schema.contentDrafts)
        .where(eq(schema.contentDrafts.id, input.draftId));

      if (!row) {
        this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));
        return null;
      }

      if (!permittedStatuses.includes(row.status as ContentStatus)) {
        throw new ImmutableDraftError(input.draftId, row.status);
      }

      const linkedApprovals = await this.db
        .select()
        .from(schema.approvalRequests)
        .where(eq(schema.approvalRequests.draftId, input.draftId))
        .orderBy(desc(schema.approvalRequests.createdAt));

      if (linkedApprovals.some((a) => a.status === 'APPROVED')) {
        throw new ImmutableDraftError(input.draftId, 'APPROVED');
      }

      const currentDomain = this.mapToDomain(row);
      const nextStatus: ContentStatus =
        row.status === 'REJECTED' ? 'PENDING_APPROVAL' : (row.status as ContentStatus);

      const mergedDraft: ContentDraft = {
        ...currentDomain,
        status: nextStatus,
        title: input.updates.title !== undefined ? input.updates.title : currentDomain.title,
        body: input.updates.body !== undefined ? input.updates.body : currentDomain.body,
        caption: input.updates.caption !== undefined ? input.updates.caption : currentDomain.caption,
        hook: input.updates.hook !== undefined ? input.updates.hook : currentDomain.hook,
        callToAction:
          input.updates.callToAction !== undefined ? input.updates.callToAction : currentDomain.callToAction,
        hashtags: input.updates.hashtags !== undefined ? input.updates.hashtags : currentDomain.hashtags,
        visualSuggestions:
          input.updates.visualSuggestions !== undefined
            ? input.updates.visualSuggestions
            : currentDomain.visualSuggestions,
        structuredContent:
          input.updates.structuredContent !== undefined
            ? input.updates.structuredContent
            : currentDomain.structuredContent,
        updatedAt: now,
      };

      const latestApproval = linkedApprovals[0];
      const { newHash, buildApprovalPayload } = input.computeHash(
        mergedDraft,
        latestApproval?.payload as Record<string, unknown> | undefined
      );
      mergedDraft.payloadHash = newHash;

      const serializedStructured = serializeStructuredContent(mergedDraft.structuredContent, input.draftId);

      // CAS update on content_drafts inside SAVEPOINT
      const draftUpdateRes = await this.db
        .update(schema.contentDrafts)
        .set({
          status: nextStatus,
          title: mergedDraft.title ?? null,
          hook: {
            hookText: mergedDraft.hook.hookText,
            hookPattern: mergedDraft.hook.hookPattern,
            targetEmotion: mergedDraft.hook.targetEmotion,
          },
          body: mergedDraft.body,
          caption: mergedDraft.caption ?? null,
          callToAction: mergedDraft.callToAction || null,
          hashtags: mergedDraft.hashtags,
          visualSuggestions: mergedDraft.visualSuggestions,
          structuredContent: serializedStructured,
          payloadHash: newHash,
          updatedAt: now,
        })
        .where(
          and(
            eq(schema.contentDrafts.id, input.draftId),
            eq(schema.contentDrafts.payloadHash, row.payloadHash),
            inArray(schema.contentDrafts.status, permittedStatuses as any)
          )
        );

      if ((draftUpdateRes.changes ?? 0) === 0) {
        throw new DraftEditConflictError(
          input.draftId,
          `Concurrent modification conflict while editing draft "${input.draftId}".`
        );
      }

      const updatedApprovals: ApprovalRequest[] = [];
      let createdApproval: ApprovalRequest | null = null;
      const auditEntries: ApprovalAuditEntry[] = [];

      const pendingApprovals = linkedApprovals.filter((a) => a.status === 'PENDING');

      if (pendingApprovals.length > 0) {
        for (const pending of pendingApprovals) {
          const refreshedPayload = buildApprovalPayload(pending.payload || {});
          const apprRes = await this.db
            .update(schema.approvalRequests)
            .set({
              payload: refreshedPayload,
              payloadHash: newHash,
              updatedAt: now,
            })
            .where(
              and(
                eq(schema.approvalRequests.id, pending.id),
                eq(schema.approvalRequests.status, 'PENDING'),
                eq(schema.approvalRequests.payloadHash, pending.payloadHash)
              )
            );

          if ((apprRes.changes ?? 0) === 0) {
            throw new DraftEditConflictError(
              input.draftId,
              `Concurrent approval decision prevented edit sync for approval "${pending.id}".`
            );
          }

          updatedApprovals.push({
            id: pending.id,
            draftId: pending.draftId,
            actionType: pending.actionType as ApprovalActionType,
            payload: refreshedPayload,
            payloadHash: newHash,
            status: 'PENDING',
            reviewerFeedback: pending.reviewerFeedback || null,
            approvedBy: pending.approvedBy || null,
            approvedAt: pending.approvedAt || null,
            expiresAt: pending.expiresAt || null,
            createdAt: pending.createdAt,
            updatedAt: now,
          });

          const auditId = `aud_${crypto.randomUUID()}`;
          const auditMeta = {
            action: 'DRAFT_EDITED',
            editorSubject: input.editorSubject,
            editedFields: input.editedFields,
            previousPayloadHash: pending.payloadHash,
            newPayloadHash: newHash,
            editedAt: now,
          };
          await this.db.insert(schema.approvalAuditEntries).values({
            id: auditId,
            approvalId: pending.id,
            previousStatus: 'PENDING',
            newStatus: 'PENDING',
            actor: 'HUMAN_OPERATOR',
            metadata: auditMeta,
            createdAt: now,
          });
          auditEntries.push({
            id: auditId,
            approvalId: pending.id,
            previousStatus: 'PENDING',
            newStatus: 'PENDING',
            actor: 'HUMAN_OPERATOR' as ApprovalActorType,
            metadata: auditMeta,
            createdAt: now,
          });
        }
      } else if (
        latestApproval &&
        (latestApproval.status === 'REJECTED' || latestApproval.status === 'REVISION_REQUESTED')
      ) {
        // Supersede previous decision with an immutable audit entry and open a fresh PENDING request
        const supAuditId = `aud_${crypto.randomUUID()}`;
        const supMeta = {
          action: 'SUPERSEDED_BY_DRAFT_EDIT',
          editorSubject: input.editorSubject,
          editedFields: input.editedFields,
          previousPayloadHash: latestApproval.payloadHash,
          newPayloadHash: newHash,
          editedAt: now,
        };
        await this.db.insert(schema.approvalAuditEntries).values({
          id: supAuditId,
          approvalId: latestApproval.id,
          previousStatus: latestApproval.status,
          newStatus: latestApproval.status,
          actor: 'HUMAN_OPERATOR',
          metadata: supMeta,
          createdAt: now,
        });
        auditEntries.push({
          id: supAuditId,
          approvalId: latestApproval.id,
          previousStatus: latestApproval.status,
          newStatus: latestApproval.status,
          actor: 'HUMAN_OPERATOR' as ApprovalActorType,
          metadata: supMeta,
          createdAt: now,
        });

        const newApprId = `appr_${crypto.randomUUID()}`;
        const freshPayload = buildApprovalPayload(latestApproval.payload || {});
        const newApprRow: schema.InsertApprovalRequestRow = {
          id: newApprId,
          draftId: input.draftId,
          actionType: latestApproval.actionType,
          payload: freshPayload,
          payloadHash: newHash,
          status: 'PENDING',
          reviewerFeedback: null,
          approvedBy: null,
          approvedAt: null,
          expiresAt: latestApproval.expiresAt || null,
          createdAt: now,
          updatedAt: now,
        };
        await this.db.insert(schema.approvalRequests).values(newApprRow);
        createdApproval = {
          id: newApprId,
          draftId: input.draftId,
          actionType: latestApproval.actionType as ApprovalActionType,
          payload: freshPayload,
          payloadHash: newHash,
          status: 'PENDING',
          reviewerFeedback: null,
          approvedBy: null,
          approvedAt: null,
          expiresAt: latestApproval.expiresAt || null,
          createdAt: now,
          updatedAt: now,
        };

        const createAuditId = `aud_${crypto.randomUUID()}`;
        const createAuditMeta = {
          action: 'CREATED_AFTER_EDIT',
          previousApprovalId: latestApproval.id,
          editorSubject: input.editorSubject,
          editedFields: input.editedFields,
          newPayloadHash: newHash,
          createdAt: now,
        };
        await this.db.insert(schema.approvalAuditEntries).values({
          id: createAuditId,
          approvalId: newApprId,
          previousStatus: 'NONE',
          newStatus: 'PENDING',
          actor: 'HUMAN_OPERATOR',
          metadata: createAuditMeta,
          createdAt: now,
        });
        auditEntries.push({
          id: createAuditId,
          approvalId: newApprId,
          previousStatus: 'NONE',
          newStatus: 'PENDING',
          actor: 'HUMAN_OPERATOR' as ApprovalActorType,
          metadata: createAuditMeta,
          createdAt: now,
        });

        // Update linked cycle's approvalRequestIds atomically if associated with a cycle
        if (mergedDraft.cycleId) {
          const [cycleRow] = await this.db
            .select()
            .from(schema.marketingCycles)
            .where(eq(schema.marketingCycles.id, mergedDraft.cycleId));
          if (cycleRow) {
            const currentIds = Array.isArray(cycleRow.approvalRequestIds)
              ? cycleRow.approvalRequestIds
              : [];
            const nextIds = currentIds.map((id) => (id === latestApproval.id ? newApprId : id));
            if (!nextIds.includes(newApprId)) {
              nextIds.push(newApprId);
            }
            const nextCycleState =
              cycleRow.state === 'PAUSED' ? 'WAITING_FOR_APPROVAL' : cycleRow.state;
            await this.db
              .update(schema.marketingCycles)
              .set({
                approvalRequestIds: nextIds,
                state: nextCycleState,
              })
              .where(eq(schema.marketingCycles.id, mergedDraft.cycleId));
          }
        }
      }

      if (input.beforeCommitHook) {
        await input.beforeCommitHook();
      }

      this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));
      const refreshedDraft = await this.getById(input.draftId);
      return {
        draft: refreshedDraft!,
        updatedApprovals,
        createdApproval,
        auditEntries,
      };
    } catch (err) {
      this.db.run(sql.raw(`ROLLBACK TO SAVEPOINT ${sp}`));
      this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));
      throw err;
    }
  }

  private mapToDomain(row: schema.ContentDraftRow | schema.InsertContentDraftRow): ContentDraft {
    const structuredContent = parseStructuredContentSafely(row.structuredContent, row.id);
    return {
      id: row.id,
      workspaceId: row.workspaceId ?? null,
      cycleId: row.cycleId ?? null,
      strategyId: row.strategyId ?? null,
      opportunityId: row.opportunityId || null,
      platform: row.platform as ContentPlatform,
      format: row.format as ContentFormat,
      status: row.status as ContentStatus,
      title: row.title ?? null,
      hook: {
        hookText: row.hook.hookText,
        hookPattern: row.hook.hookPattern || undefined,
        targetEmotion: row.hook.targetEmotion || undefined,
      },
      body: row.body,
      caption: row.caption ?? null,
      callToAction: row.callToAction || undefined,
      hashtags: row.hashtags,
      visualSuggestions: row.visualSuggestions,
      structuredContent,
      mediaAsset: row.mediaAsset ? (row.mediaAsset as RenderedMediaAsset) : undefined,
      payloadHash: row.payloadHash,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
