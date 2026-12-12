import { request } from './client.js';

export interface MediaTicketResponse {
  ticket: string;
  streamUrl: string;
  expiresAt: string;
  expiresInSeconds: number;
}

export const mediaApi = {
  /**
   * Exchanges active session credentials for an ephemeral, cryptographically signed
   * media streaming ticket bound strictly to the requested video filename.
   */
  async getStreamingTicket(filename: string): Promise<MediaTicketResponse> {
    return request<MediaTicketResponse>(`/media/reels/${encodeURIComponent(filename)}/ticket`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
};
