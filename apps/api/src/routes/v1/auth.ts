import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  OperatorIdentitySchema,
  createApiResponseSchema,
  type OperatorRole,
} from '@infloura/schemas';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

export interface AuthRoutesOptions {
  demoReadOnlyEnabled?: boolean | undefined;
}

const DemoStatusResponseSchema = z.object({
  demoReadOnlyEnabled: z.boolean(),
});

export const authRoutes = (
  authenticator: IAuthenticator,
  options?: AuthRoutesOptions
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // GET /v1/auth/demo-status - Public indicator of whether explicit read-only demo access is enabled
    app.get(
      '/auth/demo-status',
      {
        schema: {
          description: 'Report whether explicitly configured read-only demo access is active',
          tags: ['Security'],
          response: {
            200: createApiResponseSchema(DemoStatusResponseSchema),
          },
        },
      },
      async () => {
        return {
          success: true,
          data: {
            demoReadOnlyEnabled: Boolean(options?.demoReadOnlyEnabled),
          },
          timestamp: new Date().toISOString(),
        };
      }
    );

    // GET /v1/auth/me - Authenticated Identity & Permissions Probe
    app.get(
      '/auth/me',
      {
        preValidation: requireAuth(authenticator),
        schema: {
          description: 'Return authenticated operator identity, role, and granted scopes',
          tags: ['Security'],
          response: {
            200: createApiResponseSchema(OperatorIdentitySchema),
            401: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request) => {
        const identity = request.identity!;

        let role: OperatorRole = 'UNKNOWN';
        const metaRole = identity.metadata?.['role'] as string | undefined;

        if (metaRole === 'ADMIN' || metaRole === 'OPERATOR' || metaRole === 'READONLY') {
          role = metaRole;
        } else if (identity.authMethod === 'dev_header' || identity.authMethod === 'dev_bearer_token') {
          role = 'DEV_OPERATOR';
        } else if (identity.scopes.includes('*')) {
          role = 'ADMIN';
        } else if (identity.scopes.includes('approvals:write')) {
          role = 'OPERATOR';
        } else if (identity.scopes.includes('approvals:read')) {
          role = 'READONLY';
        }

        const hasOperatorAccess =
          identity.scopes.includes('*') ||
          (identity.scopes.includes('approvals:write') && identity.scopes.includes('cycles:write'));

        return {
          success: true,
          data: {
            subject: identity.subject,
            role,
            scopes: identity.scopes,
            hasOperatorAccess,
          },
          timestamp: new Date().toISOString(),
        };
      }
    );
  };
};
