import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { ApiScope, IAuthenticator, RequestIdentity } from '../types.js';

export interface ApiKeyAuthenticatorOptions {
  adminKey?: string | undefined;
  operatorKey?: string | undefined;
  readOnlyKey?: string | undefined;
}

const OPERATOR_SCOPES: ApiScope[] = [
  'approvals:read',
  'approvals:write',
  'cycles:read',
  'cycles:write',
  'content:read',
  'content:write',
  'trends:read',
  'trends:write',
  'opportunities:read',
  'opportunities:write',
  'analytics:read',
  'optimization:read',
  'optimization:write',
  'instaflow:read',
  'instaflow:sync',
  'health:read',
  'scheduler:read',
  'scheduler:write',
  'worker:read',
  'worker:manage',
  'outbox:write',
  'social:read',
  'social:write',
];

const READONLY_SCOPES: ApiScope[] = [
  'trends:read',
  'opportunities:read',
  'content:read',
  'approvals:read',
  'cycles:read',
  'analytics:read',
  'optimization:read',
  'instaflow:read',
  'health:read',
  'scheduler:read',
  'worker:read',
  'social:read',
];

function constantTimeCompare(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Production Server-Side API Key Authenticator
 * Validates machine-to-machine and operator requests against constant-time compared server secrets.
 */
export class ApiKeyAuthenticator implements IAuthenticator {
  public readonly name = 'api_key_authenticator';

  private readonly adminKey?: string;
  private readonly operatorKey?: string;
  private readonly readOnlyKey?: string;

  constructor(options?: ApiKeyAuthenticatorOptions) {
    const adminKey = options?.adminKey ?? process.env.INFLOURA_API_KEY ?? process.env.INFLOURA_ADMIN_API_KEY;
    if (adminKey) this.adminKey = adminKey;
    const operatorKey = options?.operatorKey ?? process.env.INFLOURA_OPERATOR_KEY;
    if (operatorKey) this.operatorKey = operatorKey;
    const readOnlyKey = options?.readOnlyKey ?? process.env.INFLOURA_READONLY_KEY;
    if (readOnlyKey) this.readOnlyKey = readOnlyKey;
  }

  async authenticate(request: FastifyRequest): Promise<RequestIdentity | null> {
    const rawAuth = request.headers.authorization;
    const rawApiKeyHeader = request.headers['x-api-key'] as string | undefined;

    let token: string | null = null;

    if (rawAuth && rawAuth.startsWith('Bearer ')) {
      token = rawAuth.slice(7).trim();
    } else if (rawApiKeyHeader) {
      token = rawApiKeyHeader.trim();
    }

    if (!token || token.length === 0) {
      return null;
    }

    // 1. Admin Key Match (Wildcard scope '*')
    if (this.adminKey && constantTimeCompare(token, this.adminKey)) {
      return {
        subject: 'admin_operator',
        authMethod: 'api_key_admin',
        scopes: ['*'],
        metadata: {
          role: 'ADMIN',
        },
      };
    }

    // 2. Operator Key Match
    if (this.operatorKey && constantTimeCompare(token, this.operatorKey)) {
      return {
        subject: 'human_operator',
        authMethod: 'api_key_operator',
        scopes: OPERATOR_SCOPES,
        metadata: {
          role: 'OPERATOR',
        },
      };
    }

    // 3. Read-Only Key Match
    if (this.readOnlyKey && constantTimeCompare(token, this.readOnlyKey)) {
      return {
        subject: 'readonly_viewer',
        authMethod: 'api_key_readonly',
        scopes: READONLY_SCOPES,
        metadata: {
          role: 'READONLY',
        },
      };
    }

    return null;
  }
}
