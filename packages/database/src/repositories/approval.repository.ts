import crypto from 'node:crypto';
import { eq, desc, asc, and, sql, inArray, isNull } from 'drizzle-orm';
import type {
  ApprovalRequest,
  CreateApprovalRequestInput,
  ApprovalStatus,
  ApprovalActionType,
  ApprovalAuditEntry,
  CreateApprovalAuditEntryInput,
  ApprovalActorType,
} from '@infloura/schemas';
import type Database from 'better-sqlite3';
import type {
  IApprovalRepository,
  ApprovalFilterOptions,
} from '../interfaces/approval.interface.js';
import type { DatabaseInstance, InflouraDatabase } from '../client.js';
import type { WorkerFencingContext, WriterTestHooks } from '../interfaces/cycle.interface.js';
import { assertWorkerFencingValid } from './fencing-assertions.js';
import * as schema from '../schema/index.js';

export class SqliteApprovalRepository implements IApprovalRepository {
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
    input: CreateApprovalRequestInput & { id?: string },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<ApprovalRequest> {
    if (testHooks?.beforeTransactionEntry) {
      await testHooks.beforeTransactionEntry();
    }

    const id = input.id || `appr_${crypto.randomUUID()}`;

    const createTx = this.sqlite.transaction(() => {
      const now = new Date().toISOString();

      if (workerFencing) {
        assertWorkerFencingValid(this.sqlite, workerFencing, now);
      }

      const newRecord: schema.InsertApprovalRequestRow = {
        id,
        draftId: input.draftId,
        actionType: input.actionType,
        payload: input.payload,
        payloadHash: input.payloadHash,
        status: input.status,
        reviewerFeedback: input.reviewerFeedback || null,
        approvedBy: input.approvedBy || null,
        approvedAt: input.approvedAt || null,
        expiresAt: input.expiresAt || null,
        createdAt: now,
        updatedAt: now,
      };

      const stmt = this.sqlite.prepare(`
        INSERT INTO approval_requests (
          id, draft_id, action_type, payload, payload_hash, status,
          reviewer_feedback, approved_by, approved_at, expires_at,
          created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?
        )
      `);

      stmt.run(
        newRecord.id,
        newRecord.draftId,
        newRecord.actionType,
        typeof newRecord.payload === 'string' ? newRecord.payload : JSON.stringify(newRecord.payload),
        newRecord.payloadHash,
        newRecord.status,
        newRecord.reviewerFeedback,
        newRecord.approvedBy,
        newRecord.approvedAt,
        newRecord.expiresAt,
        now,
        now
      );

      return this.mapToDomain(newRecord);
    });

    return createTx.immediate();
  }

  async getById(id: string): Promise<ApprovalRequest | null> {
    const [row] = await this.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async getByDraftId(draftId: string): Promise<ApprovalRequest | null> {
    const [row] = await this.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.draftId, draftId))
      .orderBy(desc(schema.approvalRequests.createdAt));

    return row ? this.mapToDomain(row) : null;
  }

  async getByIds(ids: string[]): Promise<ApprovalRequest[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .select()
      .from(schema.approvalRequests)
      .where(inArray(schema.approvalRequests.id, ids))
      .orderBy(desc(schema.approvalRequests.createdAt));

    return rows.map((r) => this.mapToDomain(r));
  }

  async getByDraftIds(draftIds: string[]): Promise<ApprovalRequest[]> {
    if (draftIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(schema.approvalRequests)
      .where(inArray(schema.approvalRequests.draftId, draftIds))
      .orderBy(desc(schema.approvalRequests.createdAt));

    return rows.map((r) => this.mapToDomain(r));
  }

  async getAuditHistoryByApprovalIds(approvalIds: string[]): Promise<ApprovalAuditEntry[]> {
    if (approvalIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(schema.approvalAuditEntries)
      .where(inArray(schema.approvalAuditEntries.approvalId, approvalIds))
      .orderBy(asc(schema.approvalAuditEntries.createdAt));

    return rows.map((r) => ({
      id: r.id,
      approvalId: r.approvalId,
      previousStatus: r.previousStatus,
      newStatus: r.newStatus,
      actor: r.actor as ApprovalActorType,
      metadata: r.metadata || undefined,
      createdAt: r.createdAt,
    }));
  }

  async refreshPendingPayloadAndHash(
    id: string,
    expectedStatus: ApprovalStatus,
    expectedHash: string,
    payload: Record<string, unknown>,
    newHash: string
  ): Promise<ApprovalRequest | null> {
    const now = new Date().toISOString();
    const result = await this.db
      .update(schema.approvalRequests)
      .set({
        payload,
        payloadHash: newHash,
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.approvalRequests.id, id),
          eq(schema.approvalRequests.status, expectedStatus),
          eq(schema.approvalRequests.payloadHash, expectedHash)
        )
      );

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }

  async list(options?: ApprovalFilterOptions): Promise<ApprovalRequest[]> {
    const conditions = [];

    if (options?.status) {
      conditions.push(eq(schema.approvalRequests.status, options.status));
    }
    if (options?.draftId) {
      conditions.push(eq(schema.approvalRequests.draftId, options.draftId));
    }
    if (options?.workspaceId !== undefined) {
      if (options.workspaceId === null) {
        conditions.push(isNull(schema.contentDrafts.workspaceId));
      } else {
        conditions.push(eq(schema.contentDrafts.workspaceId, options.workspaceId));
      }
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    if (options?.workspaceId !== undefined) {
      let joinQuery = this.db
        .select({ approval: schema.approvalRequests })
        .from(schema.approvalRequests)
        .leftJoin(schema.contentDrafts, eq(schema.approvalRequests.draftId, schema.contentDrafts.id))
        .where(whereClause)
        .orderBy(desc(schema.approvalRequests.createdAt));

      if (options?.limit) {
        joinQuery = joinQuery.limit(options.limit) as any;
      }
      if (options?.offset) {
        joinQuery = joinQuery.offset(options.offset) as any;
      }

      const joinRows = await joinQuery;
      return joinRows.map((r) => this.mapToDomain(r.approval));
    }

    let query = this.db
      .select()
      .from(schema.approvalRequests)
      .where(whereClause)
      .orderBy(desc(schema.approvalRequests.createdAt));

    if (options?.limit) {
      query = query.limit(options.limit) as any;
    }
    if (options?.offset) {
      query = query.offset(options.offset) as any;
    }

    const rows = await query;
    return rows.map((r) => this.mapToDomain(r));
  }

  async updateStatus(
    id: string,
    status: ApprovalStatus,
    details?: {
      reviewerFeedback?: string | null | undefined;
      approvedBy?: string | null | undefined;
      approvedAt?: string | null | undefined;
    }
  ): Promise<ApprovalRequest | null> {
    const now = new Date().toISOString();

    const updatePayload: Partial<schema.InsertApprovalRequestRow> = {
      status,
      updatedAt: now,
    };

    if (details?.reviewerFeedback !== undefined) {
      updatePayload.reviewerFeedback = details.reviewerFeedback;
    }
    if (details?.approvedBy !== undefined) {
      updatePayload.approvedBy = details.approvedBy;
    }
    if (details?.approvedAt !== undefined) {
      updatePayload.approvedAt = details.approvedAt;
    }

    const result = await this.db
      .update(schema.approvalRequests)
      .set(updatePayload)
      .where(eq(schema.approvalRequests.id, id));

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }

  async compareAndSetStatus(
    id: string,
    expectedStatus: ApprovalStatus,
    expectedHash: string,
    newStatus: ApprovalStatus,
    details?: {
      reviewerFeedback?: string | null | undefined;
      approvedBy?: string | null | undefined;
      approvedAt?: string | null | undefined;
    }
  ): Promise<ApprovalRequest | null> {
    const now = new Date().toISOString();

    const updatePayload: Partial<schema.InsertApprovalRequestRow> = {
      status: newStatus,
      updatedAt: now,
    };

    if (details?.reviewerFeedback !== undefined) {
      updatePayload.reviewerFeedback = details.reviewerFeedback;
    }
    if (details?.approvedBy !== undefined) {
      updatePayload.approvedBy = details.approvedBy;
    }
    if (details?.approvedAt !== undefined) {
      updatePayload.approvedAt = details.approvedAt;
    }

    const result = await this.db
      .update(schema.approvalRequests)
      .set(updatePayload)
      .where(
        and(
          eq(schema.approvalRequests.id, id),
          eq(schema.approvalRequests.status, expectedStatus),
          eq(schema.approvalRequests.payloadHash, expectedHash)
        )
      );

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }

  async executeTransaction<T>(callback: (repo: IApprovalRepository) => Promise<T>): Promise<T> {
    const sp = `sp_appr_${crypto.randomUUID().replace(/-/g, '')}`;
    this.db.run(sql.raw(`SAVEPOINT ${sp}`));
    try {
      const result = await callback(this);
      this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));
      return result;
    } catch (err) {
      this.db.run(sql.raw(`ROLLBACK TO SAVEPOINT ${sp}`));
      this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));
      throw err;
    }
  }

  async appendAuditEntry(
    input: CreateApprovalAuditEntryInput & { id?: string }
  ): Promise<ApprovalAuditEntry> {
    const id = input.id || `aud_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const newRecord: schema.InsertApprovalAuditEntryRow = {
      id,
      approvalId: input.approvalId,
      previousStatus: input.previousStatus,
      newStatus: input.newStatus,
      actor: input.actor,
      metadata: input.metadata || null,
      createdAt: now,
    };

    await this.db.insert(schema.approvalAuditEntries).values(newRecord);

    return {
      id: newRecord.id,
      approvalId: newRecord.approvalId,
      previousStatus: newRecord.previousStatus,
      newStatus: newRecord.newStatus,
      actor: newRecord.actor as ApprovalActorType,
      metadata: newRecord.metadata || undefined,
      createdAt: newRecord.createdAt,
    };
  }

  async getAuditHistory(approvalId: string): Promise<ApprovalAuditEntry[]> {
    const rows = await this.db
      .select()
      .from(schema.approvalAuditEntries)
      .where(eq(schema.approvalAuditEntries.approvalId, approvalId))
      .orderBy(asc(schema.approvalAuditEntries.createdAt));

    return rows.map((r) => ({
      id: r.id,
      approvalId: r.approvalId,
      previousStatus: r.previousStatus,
      newStatus: r.newStatus,
      actor: r.actor as ApprovalActorType,
      metadata: r.metadata || undefined,
      createdAt: r.createdAt,
    }));
  }

  private mapToDomain(
    row: schema.ApprovalRequestRow | schema.InsertApprovalRequestRow
  ): ApprovalRequest {
    return {
      id: row.id,
      draftId: row.draftId,
      actionType: row.actionType as ApprovalActionType,
      payload: row.payload,
      payloadHash: row.payloadHash,
      status: row.status as ApprovalStatus,
      reviewerFeedback: row.reviewerFeedback || null,
      approvedBy: row.approvedBy || null,
      approvedAt: row.approvedAt || null,
      expiresAt: row.expiresAt || null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
