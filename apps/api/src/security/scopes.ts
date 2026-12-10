import type { ApiScope, RequestIdentity } from './types.js';

export const ALL_SCOPES: ApiScope[] = [
  'trends:read',
  'trends:write',
  'opportunities:read',
  'opportunities:write',
  'content:read',
  'content:write',
  'approvals:read',
  'approvals:write',
  'outbox:write',
  'cycles:read',
  'cycles:write',
  'analytics:read',
  'optimization:read',
  'optimization:write',
  'instaflow:read',
  'instaflow:sync',
  'health:read',
  'social:read',
  'social:write',
];

/**
 * Checks if the request identity has the required scope (or wildcard '*')
 */
export function hasScope(identity: RequestIdentity, requiredScope: ApiScope): boolean {
  if (identity.scopes.includes('*')) {
    return true;
  }
  return identity.scopes.includes(requiredScope);
}

/**
 * Checks if the request identity satisfies all required scopes
 */
export function hasAllScopes(identity: RequestIdentity, requiredScopes: ApiScope[]): boolean {
  if (identity.scopes.includes('*')) {
    return true;
  }
  return requiredScopes.every((scope) => identity.scopes.includes(scope));
}

/**
 * Checks if the request identity satisfies at least one of the provided scopes
 */
export function hasAnyScope(identity: RequestIdentity, candidateScopes: ApiScope[]): boolean {
  if (identity.scopes.includes('*')) {
    return true;
  }
  return candidateScopes.some((scope) => identity.scopes.includes(scope));
}
