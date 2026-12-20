import { request } from './client.js';
import type {
  ApprovalRequest,
  ApprovalAuditEntry,
  ReviewFeedbackCategory,
} from '@infloura/schemas';

export interface ListApprovalsParams {
  status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'REVISION_REQUESTED' | 'EXPIRED' | 'CANCELLED' | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface ApprovePayload {
  expectedPayloadHash: string;
  feedback?: string | undefined;
}

export interface RejectPayload {
  expectedPayloadHash: string;
  feedback?: string | undefined;
  feedbackCategory?: ReviewFeedbackCategory | undefined;
}

export interface RequestRevisionPayload {
  expectedPayloadHash: string;
  feedback: string;
  feedbackCategory?: ReviewFeedbackCategory | undefined;
}

export const approvalsApi = {
  async listApprovals(params: ListApprovalsParams = {}): Promise<ApprovalRequest[]> {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.offset !== undefined) query.set('offset', String(params.offset));

    const qs = query.toString();
    return request<ApprovalRequest[]>(`/approvals${qs ? `?${qs}` : ''}`);
  },

  async getApproval(id: string): Promise<ApprovalRequest> {
    return request<ApprovalRequest>(`/approvals/${id}`);
  },

  async getApprovalAudit(id: string): Promise<ApprovalAuditEntry[]> {
    return request<ApprovalAuditEntry[]>(`/approvals/${id}/audit`);
  },

  async approve(id: string, payload: ApprovePayload): Promise<ApprovalRequest> {
    return request<ApprovalRequest>(`/approvals/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async reject(id: string, payload: RejectPayload): Promise<ApprovalRequest> {
    return request<ApprovalRequest>(`/approvals/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async requestRevision(id: string, payload: RequestRevisionPayload): Promise<ApprovalRequest> {
    return request<ApprovalRequest>(`/approvals/${id}/request-revision`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
