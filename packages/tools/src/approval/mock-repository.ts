import crypto from 'node:crypto';
import type {
  ApprovalActorType,
  ApprovalAuditEntry,
  ApprovalRequest,
  ApprovalStatus,
  CreateApprovalAuditEntryInput,
  CreateApprovalRequestInput,
} from '@infloura/schemas';
import type {
  ApprovalFilterOptions,
  IApprovalRepository,
} from './repository.interface.js';

/**
 * Deterministic In-Memory Approval Repository for local unit testing and standalone evaluation.
 */
export class InMemoryApprovalRepository implements IApprovalRepository {
  private requests: Map<string, ApprovalRequest> = new Map();
  private auditEntries: Map<string, ApprovalAuditEntry[]> = new Map();

  async create(input: CreateApprovalRequestInput & { id?: string }): Promise<ApprovalRequest> {
    const id = input.id || `appr_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const record: ApprovalRequest = {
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

    this.requests.set(id, record);
    return { ...record };
  }

  async getById(id: string): Promise<ApprovalRequest | null> {
    const record = this.requests.get(id);
    return record ? { ...record } : null;
  }

  async getByDraftId(draftId: string): Promise<ApprovalRequest | null> {
    for (const record of this.requests.values()) {
      if (record.draftId === draftId) {
        return { ...record };
      }
    }
    return null;
  }

  async list(options?: ApprovalFilterOptions): Promise<ApprovalRequest[]> {
    let items = Array.from(this.requests.values());

    if (options?.status) {
      items = items.filter((r) => r.status === options.status);
    }
    if (options?.draftId) {
      items = items.filter((r) => r.draftId === options.draftId);
    }

    // Order by createdAt desc, then id asc
    items.sort((a, b) => {
      const cmp = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      if (cmp !== 0) return cmp;
      return a.id.localeCompare(b.id);
    });

    const offset = options?.offset || 0;
    const limit = options?.limit || items.length;

    return items.slice(offset, offset + limit).map((r) => ({ ...r }));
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
    const record = this.requests.get(id);
    if (!record) return null;

    const now = new Date().toISOString();
    record.status = status;
    record.updatedAt = now;

    if (details?.reviewerFeedback !== undefined) {
      record.reviewerFeedback = details.reviewerFeedback;
    }
    if (details?.approvedBy !== undefined) {
      record.approvedBy = details.approvedBy;
    }
    if (details?.approvedAt !== undefined) {
      record.approvedAt = details.approvedAt;
    }

    this.requests.set(id, record);
    return { ...record };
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
    const record = this.requests.get(id);
    if (!record) return null;

    // Atomic compare-and-set check
    if (record.status !== expectedStatus || record.payloadHash !== expectedHash) {
      return null;
    }

    return this.updateStatus(id, newStatus, details);
  }

  async appendAuditEntry(
    input: CreateApprovalAuditEntryInput & { id?: string }
  ): Promise<ApprovalAuditEntry> {
    const id = input.id || `aud_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const entry: ApprovalAuditEntry = {
      id,
      approvalId: input.approvalId,
      previousStatus: input.previousStatus,
      newStatus: input.newStatus,
      actor: input.actor as ApprovalActorType,
      metadata: input.metadata || undefined,
      createdAt: now,
    };

    const entries = this.auditEntries.get(input.approvalId) || [];
    entries.push(entry);
    this.auditEntries.set(input.approvalId, entries);

    return { ...entry };
  }

  async getAuditHistory(approvalId: string): Promise<ApprovalAuditEntry[]> {
    const entries = this.auditEntries.get(approvalId) || [];
    return entries.map((e) => ({ ...e }));
  }

  async executeTransaction<T>(callback: (repo: IApprovalRepository) => Promise<T>): Promise<T> {
    // In-memory snapshot for transaction rollback on failure
    const requestsSnapshot = new Map(
      Array.from(this.requests.entries()).map(([k, v]) => [k, { ...v }])
    );
    const auditSnapshot = new Map(
      Array.from(this.auditEntries.entries()).map(([k, v]) => [k, v.map((e) => ({ ...e }))])
    );

    try {
      return await callback(this);
    } catch (err) {
      // Rollback
      this.requests = requestsSnapshot;
      this.auditEntries = auditSnapshot;
      throw err;
    }
  }
}
