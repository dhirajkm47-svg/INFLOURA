import { request, ApiClientError, setStoredApiKey } from './client.js';
import type { OperatorIdentity } from '@infloura/schemas';

export interface VerifyOperatorResult {
  identity: OperatorIdentity;
  verified: boolean;
}

export const authApi = {
  /**
   * Retrieves the authenticated identity, role, and granted scopes.
   */
  async getMe(): Promise<OperatorIdentity> {
    return request<OperatorIdentity>('/auth/me');
  },

  /**
   * Comprehensive validation of operator credentials.
   * 1. Verifies that credentials authenticate and return an Operator identity.
   * 2. Verifies that credentials grant operator permissions.
   * 3. Probes the existing protected API boundary (/approvals?limit=1) to confirm real authorization.
   */
  async verifyOperatorAccess(apiKey?: string): Promise<VerifyOperatorResult> {
    if (apiKey !== undefined) {
      setStoredApiKey(apiKey);
    }

    // 1. Check identity and role via /auth/me
    const identity = await request<OperatorIdentity>('/auth/me');

    if (!identity.hasOperatorAccess && identity.role !== 'ADMIN' && identity.role !== 'OPERATOR' && identity.role !== 'DEV_OPERATOR') {
      throw new ApiClientError(
        403,
        'INSUFFICIENT_ROLE',
        `Authenticated as '${identity.role}', but operator or admin privileges are required to perform actions on the dashboard.`
      );
    }

    // 2. Validate against existing protected API authorization check
    await request<unknown[]>('/approvals?limit=1');

    return {
      identity,
      verified: true,
    };
  },
};
