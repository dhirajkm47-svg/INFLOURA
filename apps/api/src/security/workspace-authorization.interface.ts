import type { RequestIdentity } from './types.js';

export type WorkspaceRole = 'OWNER' | 'ADMIN' | 'OPERATOR' | 'VIEWER';

export interface WorkspaceMembership {
  workspaceId: string;
  role: WorkspaceRole;
  isActive: boolean;
}

export interface VerifiedWorkspaceContext {
  workspaceId: string;
  principalSubject: string;
  role: WorkspaceRole;
}

export interface IWorkspaceAuthorizationService {
  /**
   * Authoritatively returns all active memberships for a principal
   */
  getPrincipalMemberships(principalSubject: string): Promise<WorkspaceMembership[]>;

  /**
   * Asserts that the authenticated principal possesses the required role
   * in the target workspace. Throws ForbiddenWorkspaceAccessError on failure.
   */
  assertWorkspaceAccess(
    principal: RequestIdentity,
    targetWorkspaceId: string,
    minimumRole: WorkspaceRole
  ): Promise<WorkspaceMembership>;
}

declare module 'fastify' {
  interface FastifyRequest {
    workspaceContext?: VerifiedWorkspaceContext;
  }
}
