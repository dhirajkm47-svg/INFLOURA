import type { FastifyRequest } from 'fastify';

/**
 * Standard API Scopes
 */
export type ApiScope =
  | 'trends:read'
  | 'trends:write'
  | 'opportunities:read'
  | 'opportunities:write'
  | 'content:read'
  | 'content:write'
  | 'approvals:read'
  | 'approvals:write'
  | 'outbox:write'
  | 'cycles:read'
  | 'cycles:write'
  | 'analytics:read'
  | 'optimization:read'
  | 'optimization:write'
  | 'instaflow:read'
  | 'instaflow:sync'
  | 'health:read'
  | 'scheduler:read'
  | 'scheduler:write'
  | 'worker:read'
  | 'worker:manage'
  | 'social:read'
  | 'social:write'
  | '*';

/**
 * Strongly typed request identity model
 */
export interface RequestIdentity {
  subject: string;
  authMethod: string;
  scopes: ApiScope[];
  metadata?: Record<string, unknown>;
}

/**
 * Authentication abstraction interface
 */
export interface IAuthenticator {
  name: string;
  authenticate(request: FastifyRequest): Promise<RequestIdentity | null>;
}

declare module 'fastify' {
  interface FastifyRequest {
    identity?: RequestIdentity;
    correlationId?: string;
  }
}
