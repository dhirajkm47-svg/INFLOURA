import { request } from './client.js';
import type { ContentDraft } from '@infloura/schemas';

export const draftsApi = {
  async getDraft(id: string): Promise<ContentDraft> {
    return request<ContentDraft>(`/content-drafts/${id}`);
  },

  async renderReel(id: string): Promise<ContentDraft> {
    return request<ContentDraft>(`/content-drafts/${id}/render-reel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
};
