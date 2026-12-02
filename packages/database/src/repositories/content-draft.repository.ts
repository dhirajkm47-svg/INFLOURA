import crypto from 'node:crypto';
import path from 'node:path';
import { eq, desc, and, sql, inArray } from 'drizzle-orm';
import type {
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
    input: CreateContentDraftInput & { id?: string },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<ContentDraft> {
    if (testHooks?.beforeTransactionEntry) {
      await testHooks.beforeTransactionEntry();
    }

    const id = input.id || `drf_${crypto.randomUUID()}`;
    const mediaFilename = input.mediaAsset ? extractMediaFilename(input.mediaAsset) : null;

    const createTx = this.sqlite.transaction(() => {
      const now = new Date().toISOString();

      if (workerFencing) {
        assertWorkerFencingValid(this.sqlite, workerFencing, now);
      }

      const newRecord: schema.InsertContentDraftRow = {
        id,
        opportunityId: input.opportunityId || null,
        platform: input.platform,
        format: input.format,
        status: input.status,
        hook: {
          hookText: input.hook.hookText,
          hookPattern: input.hook.hookPattern,
          targetEmotion: input.hook.targetEmotion,
        },
        body: input.body,
        callToAction: input.callToAction || null,
        hashtags: input.hashtags || [],
        visualSuggestions: input.visualSuggestions || [],
        mediaAsset: input.mediaAsset ? (input.mediaAsset as any) : null,
        mediaFilename,
        payloadHash: input.payloadHash,
        createdAt: now,
        updatedAt: now,
      };

      const stmt = this.sqlite.prepare(`
        INSERT INTO content_drafts (
          id, opportunity_id, platform, format, status, hook, body,
          call_to_action, hashtags, visual_suggestions, media_asset,
          media_filename, payload_hash, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?
        )
      `);

      stmt.run(
        newRecord.id,
        newRecord.opportunityId,
        newRecord.platform,
        newRecord.format,
        newRecord.status,
        JSON.stringify(newRecord.hook),
        newRecord.body,
        newRecord.callToAction,
        JSON.stringify(newRecord.hashtags),
        JSON.stringify(newRecord.visualSuggestions),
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

    if (options?.status) {
      conditions.push(eq(schema.contentDrafts.status, options.status));
    }
    if (options?.platform) {
      conditions.push(eq(schema.contentDrafts.platform, options.platform));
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
        'body' | 'hook' | 'callToAction' | 'hashtags' | 'visualSuggestions' | 'payloadHash' | 'mediaAsset'
      >
    >
  ): Promise<ContentDraft | null> {
    const now = new Date().toISOString();

    const updatePayload: Partial<schema.InsertContentDraftRow> = {
      updatedAt: now,
    };

    if (updates.body !== undefined) updatePayload.body = updates.body;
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
    if (updates.payloadHash !== undefined) updatePayload.payloadHash = updates.payloadHash;
    if (updates.mediaAsset !== undefined) {
      updatePayload.mediaAsset = updates.mediaAsset ? (updates.mediaAsset as any) : null;
      updatePayload.mediaFilename = updates.mediaAsset ? extractMediaFilename(updates.mediaAsset) : null;
    }

    const result = await this.db
      .update(schema.contentDrafts)
      .set(updatePayload)
      .where(eq(schema.contentDrafts.id, id));

    if ((result.changes ?? 0) === 0) {
      return null;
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

  private mapToDomain(row: schema.ContentDraftRow | schema.InsertContentDraftRow): ContentDraft {
    return {
      id: row.id,
      opportunityId: row.opportunityId || null,
      platform: row.platform as ContentPlatform,
      format: row.format as ContentFormat,
      status: row.status as ContentStatus,
      hook: {
        hookText: row.hook.hookText,
        hookPattern: row.hook.hookPattern || undefined,
        targetEmotion: row.hook.targetEmotion || undefined,
      },
      body: row.body,
      callToAction: row.callToAction || undefined,
      hashtags: row.hashtags,
      visualSuggestions: row.visualSuggestions,
      mediaAsset: row.mediaAsset ? (row.mediaAsset as RenderedMediaAsset) : undefined,
      payloadHash: row.payloadHash,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
