import {
  request,
  ApiClientError,
  clearStoredApiKey,
  getSessionEpoch,
  setStoredApiKey,
} from './client.js';
import type { OperatorIdentity } from '@infloura/schemas';

export interface VerifyOperatorResult {
  identity: OperatorIdentity;
  verified: boolean;
}

export interface DemoAccessStatus {
  demoReadOnlyEnabled: boolean;
}

export const authApi = {
  /**
   * Checks whether backend explicitly enables read-only Frontier26 demo access.
   */
  async getDemoAccessStatus(): Promise<DemoAccessStatus> {
    return request<DemoAccessStatus>('/auth/demo-status');
  },

  /**
   * Probes read-only demo session only when explicitly enabled by the backend.
   * Returns null immediately if demo mode is disabled so production locking stays fail-closed.
   */
  async verifyDemoReadOnlySession(): Promise<OperatorIdentity | null> {
    const status = await this.getDemoAccessStatus();
    if (!status.demoReadOnlyEnabled) {
      return null;
    }

    const identity = await this.getMe();
    if (identity.role !== 'READONLY' || identity.hasOperatorAccess) {
      return null;
    }

    // Confirm read authorization against protected endpoint
    await request<unknown[]>('/approvals?limit=1');
    return identity;
  },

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
    const hasExplicitKey = apiKey !== undefined;
    let attemptEpoch: number | undefined;

    if (hasExplicitKey) {
      setStoredApiKey(apiKey);
      attemptEpoch = getSessionEpoch();
    }

    try {
      // 1. Check identity and role via /auth/me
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
          `Authenticated as '${identity.role}', but operator or admin privileges are required to perform actions on the dashboard.`
        );
      }

      // 2. Validate against existing protected API authorization check
      await request<unknown[]>('/approvals?limit=1');

      return {
        identity,
        verified: true,
      };
    } catch (err: unknown) {
      if (hasExplicitKey && attemptEpoch === getSessionEpoch()) {
        clearStoredApiKey();
      }
      throw err;
    }
  },
};
