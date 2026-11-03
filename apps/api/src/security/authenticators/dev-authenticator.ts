import type { FastifyRequest } from 'fastify';
import type { ApiScope, IAuthenticator, RequestIdentity } from '../types.js';

export interface DevAuthenticatorOptions {
  nodeEnv: string;
}

/**
 * Development & Test Authenticator
 * Enabled ONLY in non-production environments (development & test).
 * Allows test suites and local development to supply explicit identities and scopes.
 */
export class DevAuthenticator implements IAuthenticator {
  public readonly name = 'dev_authenticator';

  constructor(private readonly options: DevAuthenticatorOptions) {}

  async authenticate(request: FastifyRequest): Promise<RequestIdentity | null> {
    // Strict safeguard: NEVER allow dev authentication in production mode
    if (this.options.nodeEnv === 'production') {
      return null;
    }

    const devSubject = request.headers['x-dev-subject'] as string | undefined;
    const devScopesHeader = request.headers['x-dev-scopes'] as string | undefined;
    const authHeader = request.headers.authorization;

    // Check for explicit dev headers
    if (devSubject) {
      const rawScopes = devScopesHeader ? devScopesHeader.split(',').map((s) => s.trim()) : ['*'];
      const scopes = rawScopes as ApiScope[];

      return {
        subject: devSubject,
        authMethod: 'dev_header',
        scopes,
        metadata: {
          source: 'development_headers',
          environment: this.options.nodeEnv,
        },
      };
    }

    // Check for dev Bearer token (e.g. "Bearer dev:test_user:scope1,scope2")
    if (authHeader && authHeader.startsWith('Bearer dev:')) {
      const parts = authHeader.replace('Bearer dev:', '').split(':');
      const subject = parts[0] || 'dev_user';
      const rawScopes = parts[1] ? parts[1].split(',').map((s) => s.trim()) : ['*'];
      const scopes = rawScopes as ApiScope[];

      return {
        subject,
        authMethod: 'dev_bearer_token',
        scopes,
        metadata: {
          source: 'development_bearer',
          environment: this.options.nodeEnv,
        },
      };
    }

    return null;
  }
}
