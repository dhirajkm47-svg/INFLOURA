import type { FastifyRequest } from 'fastify';
import type { ApiScope, IAuthenticator, RequestIdentity } from '../types.js';

export interface DemoReadOnlyAuthenticatorOptions {
  enabled: boolean;
}

/**
 * Strictly read-only scopes permitted in explicitly enabled Frontier26 demo access mode.
 * Zero mutation scopes (*:write, outbox:write, instaflow:sync, worker:manage, or *) are granted.
 */
export const DEMO_READONLY_SCOPES: ApiScope[] = [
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

export function hasExplicitAuthCredentialHeaders(request: FastifyRequest): boolean {
  return Boolean(
    request.headers.authorization ||
    request.headers['x-api-key'] ||
    request.headers['x-dev-subject'] ||
    request.headers['x-dev-scopes']
  );
}

/**
 * Explicitly Opt-In Read-Only Demo Authenticator.
 * Disabled by default; even when enabled, rejects any request carrying explicit invalid
 * credentials by yielding null so unverified keys fail closed with 401.
 */
export class DemoReadOnlyAuthenticator implements IAuthenticator {
  public readonly name = 'demo_readonly_authenticator';

  constructor(private readonly options: DemoReadOnlyAuthenticatorOptions) {}

  async authenticate(request: FastifyRequest): Promise<RequestIdentity | null> {
    if (!this.options.enabled) {
      return null;
    }

    // Never silently downgrade forged/invalid explicit credentials into demo access.
    if (hasExplicitAuthCredentialHeaders(request)) {
      return null;
    }

    return {
      subject: 'demo_readonly_viewer',
      authMethod: 'demo_readonly',
      scopes: DEMO_READONLY_SCOPES,
      metadata: {
        role: 'READONLY',
        demoMode: true,
      },
    };
  }
}
