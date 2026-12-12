import { request } from './client.js';
import type { OperatorIdentity } from '@infloura/schemas';

export interface DemoAccessStatus {
  demoReadOnlyEnabled: boolean;
}

export const authApi = {
  async getDemoAccessStatus(): Promise<DemoAccessStatus> {
    return request<DemoAccessStatus>('/auth/demo-status');
  },

  async getMe(): Promise<OperatorIdentity> {
    return request<OperatorIdentity>('/auth/me');
  },

  async verifyDemoReadOnlySession(): Promise<OperatorIdentity | null> {
    const status = await this.getDemoAccessStatus();
    if (!status.demoReadOnlyEnabled) return null;
    const identity = await this.getMe();
    if (identity.role !== 'READONLY' || identity.hasOperatorAccess) return null;
    await request<unknown[]>('/approvals?limit=1');
    return identity;
  },
};
