import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ApiScope, IAuthenticator } from './types.js';
import { hasAllScopes } from './scopes.js';

/**
 * Ensures a request has a valid correlation / trace ID
 */
export function attachCorrelationId(request: FastifyRequest) {
  const reqId =
    (request.headers['x-request-id'] as string) ||
    (request.headers['x-correlation-id'] as string) ||
    request.id ||
    crypto.randomUUID();

  request.correlationId = reqId;
}

/**
 * Creates a route preHandler guard requiring authentication and specific scopes
 */
export function requireAuth(authenticator: IAuthenticator, requiredScopes?: ApiScope[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    attachCorrelationId(request);
    const timestamp = new Date().toISOString();

    // 1. Authenticate Request
    const identity = await authenticator.authenticate(request);

    if (!identity) {
      request.log.warn(
        {
          correlationId: request.correlationId,
          method: request.method,
          url: request.url,
          securityEvent: 'AUTH_FAILURE',
        },
        'Unauthenticated API request rejected'
      );

      return reply.status(401).send({
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication is required to access this resource',
        },
        timestamp,
      });
    }

    // Attach verified identity to request context
    request.identity = identity;

    // 2. Authorize Required Scopes
    if (requiredScopes && requiredScopes.length > 0) {
      const isAuthorized = hasAllScopes(identity, requiredScopes);

      if (!isAuthorized) {
        request.log.warn(
          {
            correlationId: request.correlationId,
            subject: identity.subject,
            authMethod: identity.authMethod,
            requiredScopes,
            userScopes: identity.scopes,
            securityEvent: 'AUTHZ_DENIED',
          },
          'Access forbidden: insufficient scopes'
        );

        return reply.status(403).send({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'You do not have the required permissions to access this resource',
          },
          timestamp,
        });
      }
    }

    request.log.debug(
      {
        correlationId: request.correlationId,
        subject: identity.subject,
        authMethod: identity.authMethod,
        securityEvent: 'AUTH_SUCCESS',
      },
      'Request authenticated and authorized successfully'
    );
  };
}
