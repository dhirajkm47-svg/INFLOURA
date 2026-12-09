import {
  SqliteWorkspaceMembershipRepository,
  type DatabaseInstance,
  type IWorkspaceMembershipRepository,
  type SqliteDatabase,
} from '@infloura/database';
import type { RequestIdentity } from './types.js';
import type {
  IWorkspaceAuthorizationService,
  WorkspaceMembership,
  WorkspaceRole,
} from './workspace-authorization.interface.js';
import {
  ForbiddenWorkspaceAccessError,
  ROLE_HIERARCHY,
} from './workspace-authorization.service.js';

export interface SqliteWorkspaceAuthorizationServiceOptions {
  nodeEnv?: string | undefined;
}

/**
 * Durable SQLite-backed workspace authorization service.
 * Enforces fail-closed active membership checks with zero wildcard or dev-identity bypasses.
 */
export class SqliteWorkspaceAuthorizationService implements IWorkspaceAuthorizationService {
  private readonly membershipRepo: IWorkspaceMembershipRepository;
  private readonly nodeEnv: string;

  constructor(
    repoOrDb: IWorkspaceMembershipRepository | DatabaseInstance | SqliteDatabase,
    options?: SqliteWorkspaceAuthorizationServiceOptions
  ) {
    if ('getMembership' in repoOrDb && 'getActiveMembershipsForSubject' in repoOrDb) {
      this.membershipRepo = repoOrDb;
    } else {
      this.membershipRepo = new SqliteWorkspaceMembershipRepository(repoOrDb);
    }
    this.nodeEnv = options?.nodeEnv ?? process.env['NODE_ENV'] ?? 'development';
  }

  public async getPrincipalMemberships(principalSubject: string): Promise<WorkspaceMembership[]> {
    try {
      const rows = await this.membershipRepo.getActiveMembershipsForSubject(principalSubject);
      return rows.map((r) => ({
        workspaceId: r.workspaceId,
        role: r.role,
        isActive: r.isActive,
      }));
    } catch {
      return [];
    }
  }

  public async assertWorkspaceAccess(
    principal: RequestIdentity,
    targetWorkspaceId: string,
    minimumRole: WorkspaceRole
  ): Promise<WorkspaceMembership> {
    if (
      this.nodeEnv === 'production' &&
      (principal.authMethod === 'dev_header' || principal.authMethod === 'dev_bearer_token')
    ) {
      throw new ForbiddenWorkspaceAccessError(
        'Development authentication identities are prohibited in production workspace authorization.'
      );
    }

    let record;
    try {
      record = await this.membershipRepo.getMembership(targetWorkspaceId, principal.subject);
    } catch {
      throw new ForbiddenWorkspaceAccessError(
        `Workspace authorization failed closed for workspace "${targetWorkspaceId}".`
      );
    }

    if (!record || !record.isActive) {
      throw new ForbiddenWorkspaceAccessError(
        `Principal "${principal.subject}" is not an active member of workspace "${targetWorkspaceId}".`
      );
    }

    const minWeight = ROLE_HIERARCHY[minimumRole] || 1;
    const principalRoleWeight = ROLE_HIERARCHY[record.role] || 0;
    if (principalRoleWeight < minWeight) {
      throw new ForbiddenWorkspaceAccessError(
        `Access denied: Workspace role "${record.role}" does not satisfy the required minimum role "${minimumRole}".`
      );
    }

    return {
      workspaceId: record.workspaceId,
      role: record.role,
      isActive: record.isActive,
    };
  }
}
