import { request } from './client.js';
import type {
  ApprovalAuditEntry,
  ApprovalRequest,
  ContentDraft,
  ContentFormat,
  ContentPlatform,
  ContentStatus,
} from '@infloura/schemas';

export interface ListDraftsParams {
  cycleId?: string | undefined;
  strategyId?: string | undefined;
  status?: ContentStatus | undefined;
  platform?: ContentPlatform | undefined;
  format?: ContentFormat | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface PatchContentDraftPayload {
  title?: string | undefined;
  body?: string | undefined;
  content?: string | undefined;
  caption?: string | undefined;
  hook?: string | { hookText: string; hookPattern?: string; targetEmotion?: string } | undefined;
  callToAction?: string | undefined;
  hashtags?: string[] | undefined;
  visualSuggestions?: string[] | undefined;
  structuredContent?: Record<string, unknown> | undefined;
}

export interface PatchContentDraftResult {
  draft: ContentDraft;
  updatedApprovals: ApprovalRequest[];
  createdApproval: ApprovalRequest | null;
  auditEntries: ApprovalAuditEntry[];
}

export const draftsApi = {
  async listDrafts(params: ListDraftsParams = {}): Promise<ContentDraft[]> {
    const query = new URLSearchParams();
    if (params.cycleId) query.set('cycleId', params.cycleId);
    if (params.strategyId) query.set('strategyId', params.strategyId);
    if (params.status) query.set('status', params.status);
    if (params.platform) query.set('platform', params.platform);
    if (params.format) query.set('format', params.format);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.offset !== undefined) query.set('offset', String(params.offset));

    const qs = query.toString();
    return request<ContentDraft[]>(`/content-drafts${qs ? `?${qs}` : ''}`);
  },

  async getDraft(id: string): Promise<ContentDraft> {
    return request<ContentDraft>(`/content-drafts/${id}`);
  },

  async updateDraft(id: string, payload: PatchContentDraftPayload): Promise<PatchContentDraftResult> {
    return request<PatchContentDraftResult>(`/content-drafts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  async renderReel(id: string): Promise<ContentDraft> {
    return request<ContentDraft>(`/content-drafts/${id}/render-reel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
};
