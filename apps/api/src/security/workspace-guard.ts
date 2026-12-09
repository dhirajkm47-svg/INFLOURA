import type { FastifyReply, FastifyRequest } from 'fastify';
import type {
  IWorkspaceAuthorizationService,
  WorkspaceRole,
} from './workspace-authorization.interface.js';
import { ForbiddenWorkspaceAccessError } from './workspace-authorization.service.js';

export const requireWorkspaceMembership = (
  authService: IWorkspaceAuthorizationService,
  minimumRole: WorkspaceRole = 'VIEWER'
) => {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!request.identity) {
      reply.status(401).send({
        success: false,
        error: 'Unauthorized: Authentication identity required prior to workspace validation.',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const headerWs = request.headers['x-workspace-id'];
    const paramWs = (request.params as Record<string, unknown> | undefined)?.['workspaceId'];
    const targetWorkspaceId =
      (typeof headerWs === 'string' && headerWs.trim().length > 0
        ? headerWs.trim()
        : typeof paramWs === 'string' && paramWs.trim().length > 0
        ? paramWs.trim()
        : 'default');

    try {
      const membership = await authService.assertWorkspaceAccess(
        request.identity,
        targetWorkspaceId,
        minimumRole
      );

      request.workspaceContext = {
        workspaceId: membership.workspaceId,
        principalSubject: request.identity.subject,
        role: membership.role,
      };
    } catch (err: unknown) {
      if (err instanceof ForbiddenWorkspaceAccessError) {
        reply.status(403).send({
          success: false,
          error: err.message,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      reply.status(403).send({
        success: false,
        error: 'Forbidden: Insufficient workspace access permissions.',
        timestamp: new Date().toISOString(),
      });
    }
  };
};
