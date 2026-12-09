import type { RequestIdentity } from './types.js';
import type {
  IWorkspaceAuthorizationService,
  WorkspaceMembership,
  WorkspaceRole,
} from './workspace-authorization.interface.js';

export const ROLE_HIERARCHY: Record<WorkspaceRole, number> = {
  OWNER: 4,
  ADMIN: 3,
  OPERATOR: 2,
  VIEWER: 1,
};

export class ForbiddenWorkspaceAccessError extends Error {
  public readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenWorkspaceAccessError';
  }
}

export class DefaultWorkspaceAuthorizationService implements IWorkspaceAuthorizationService {
  private readonly memberships = new Map<string, WorkspaceMembership[]>();

  constructor(
    initialMemberships?: Record<string, WorkspaceMembership[]>,
    private readonly defaultWorkspaceId: string = 'default'
  ) {
    if (initialMemberships) {
      for (const [subject, list] of Object.entries(initialMemberships)) {
        this.memberships.set(subject, [...list]);
      }
    }
  }

  public registerMembership(subject: string, membership: WorkspaceMembership): void {
    const list = this.memberships.get(subject) || [];
    const existingIndex = list.findIndex((m) => m.workspaceId === membership.workspaceId);
    if (existingIndex >= 0) {
      list[existingIndex] = membership;
    } else {
      list.push(membership);
    }
    this.memberships.set(subject, list);
  }

  public async getPrincipalMemberships(principalSubject: string): Promise<WorkspaceMembership[]> {
    return this.memberships.get(principalSubject) || [];
  }

  public async assertWorkspaceAccess(
    principal: RequestIdentity,
    targetWorkspaceId: string,
    minimumRole: WorkspaceRole
  ): Promise<WorkspaceMembership> {
    const minWeight = ROLE_HIERARCHY[minimumRole] || 1;
    const userMemberships = await this.getPrincipalMemberships(principal.subject);

    let activeMembership = userMemberships.find(
      (m) => m.workspaceId === targetWorkspaceId && m.isActive
    );

    // Fallback for development / admin bootstrap when no explicit membership record is registered
    if (!activeMembership) {
      const isDevOrSystemAdmin =
        principal.scopes.includes('*') ||
        principal.authMethod === 'dev_header' ||
        principal.authMethod === 'dev_bearer_token';

      if (isDevOrSystemAdmin && targetWorkspaceId === this.defaultWorkspaceId) {
        activeMembership = {
          workspaceId: this.defaultWorkspaceId,
          role: 'ADMIN',
          isActive: true,
        };
      }
    }

    if (!activeMembership) {
      throw new ForbiddenWorkspaceAccessError(
        `Principal "${principal.subject}" is not an authorized member of workspace "${targetWorkspaceId}".`
      );
    }

    const principalRoleWeight = ROLE_HIERARCHY[activeMembership.role] || 0;
    if (principalRoleWeight < minWeight) {
      throw new ForbiddenWorkspaceAccessError(
        `Access denied: Workspace role "${activeMembership.role}" does not satisfy the required minimum role "${minimumRole}".`
      );
    }

    return activeMembership;
  }
}
