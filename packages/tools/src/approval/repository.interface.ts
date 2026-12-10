import type {
  ApprovalAuditEntry,
  ApprovalRequest,
  ApprovalStatus,
  CreateApprovalAuditEntryInput,
  CreateApprovalRequestInput,
} from '@infloura/schemas';

export interface ApprovalFilterOptions {
  status?: ApprovalStatus | undefined;
  draftId?: string | undefined;
  workspaceId?: string | null | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface IApprovalRepository {
  create(
    input: CreateApprovalRequestInput & { id?: string },
    workerFencing?: any,
    testHooks?: any
  ): Promise<ApprovalRequest>;
  getById(id: string): Promise<ApprovalRequest | null>;
  getByDraftId(draftId: string): Promise<ApprovalRequest | null>;
  list(options?: ApprovalFilterOptions): Promise<ApprovalRequest[]>;
  updateStatus(
    id: string,
    status: ApprovalStatus,
    details?: {
      reviewerFeedback?: string | null | undefined;
      approvedBy?: string | null | undefined;
      approvedAt?: string | null | undefined;
    }
  ): Promise<ApprovalRequest | null>;
  compareAndSetStatus(
    id: string,
    expectedStatus: ApprovalStatus,
    expectedHash: string,
    newStatus: ApprovalStatus,
    details?: {
      reviewerFeedback?: string | null | undefined;
      approvedBy?: string | null | undefined;
      approvedAt?: string | null | undefined;
    }
  ): Promise<ApprovalRequest | null>;
  appendAuditEntry(input: CreateApprovalAuditEntryInput & { id?: string }): Promise<ApprovalAuditEntry>;
  getAuditHistory(approvalId: string): Promise<ApprovalAuditEntry[]>;
  executeTransaction<T>(callback: (repo: IApprovalRepository) => Promise<T>): Promise<T>;
}
