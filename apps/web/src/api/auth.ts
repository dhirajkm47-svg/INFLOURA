import { ApiClientError, request, setStoredApiKey } from './client.js';
import type { OperatorIdentity } from '@infloura/schemas';

export interface DemoAccessStatus {
  demoReadOnlyEnabled: boolean;
}

export interface VerifyOperatorResult {
  identity: OperatorIdentity;
  verified: boolean;
}

export const authApi = {
  async getDemoAccessStatus(): Promise<DemoAccessStatus> {
    return request<DemoAccessStatus>('/auth/demo-status');
  },

  async getMe(): Promise<OperatorIdentity> {
    return request<OperatorIdentity>('/auth/me');
  },

  async verifyOperatorAccess(apiKey?: string): Promise<VerifyOperatorResult> {
    if (apiKey !== undefined) {
      setStoredApiKey(apiKey);
    }

    const identity = await request<OperatorIdentity>('/auth/me');

    if (
      !identity.hasOperatorAccess &&
      identity.role !== 'ADMIN' &&
      identity.role !== 'OPERATOR' &&
      identity.role !== 'DEV_OPERATOR'
    ) {
      throw new ApiClientError(
        403,
        'INSUFFICIENT_ROLE',
        `Authenticated as '${identity.role}', but operator or admin privileges are required.`
      );
    }

    await request<unknown[]>('/approvals?limit=1');

    return {
      identity,
      verified: true,
    };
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
