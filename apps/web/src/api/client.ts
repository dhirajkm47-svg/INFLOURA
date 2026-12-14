/**
 * Typed API Client for INFLOURA /v1 REST API
 *
 * ============================================================================
 * SECURITY NOTICE & CREDENTIAL STORAGE DISCLOSURE (Step 52):
 * ============================================================================
 * Interim Dashboard Authentication uses browser memory and `sessionStorage`.
 *
 * TRADE-OFF ANALYSIS:
 * 1. Storage in `sessionStorage` or client JavaScript memory is vulnerable to
 *    Cross-Site Scripting (XSS) attacks compared to server-issued httpOnly
 *    SameSite cookies, because any script executed within the origin context
 *    can read browser storage.
 * 2. To mitigate persistence exposure, credentials are NEVER stored in
 *    `localStorage` or persisted beyond the lifetime of the active tab.
 * 3. In production builds (`import.meta.env.PROD`), development bypass headers
 *    (`x-dev-subject`, `x-dev-scopes`) are strictly omitted from all outgoing
 *    requests and dead-code eliminated.
 * 4. This is an interim dashboard authentication mechanism pending server-issued
 *    httpOnly session cookies or OAuth2 token exchange in future steps.
 * ============================================================================
 */

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  timestamp: string;
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  timestamp: string;
}

export class ApiClientError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const STORAGE_KEY_API_KEY = 'infloura_operator_api_key';
export const STORAGE_KEY_WORKSPACE_ID = 'infloura_active_workspace_id';

let inMemoryApiKey: string | null = null;
let inMemoryWorkspaceId: string | null = null;
let currentSessionEpoch = 1;
const unauthorizedListeners = new Set<(originEpoch?: number) => void>();

/**
 * Retrieves the active workspace ID (`x-workspace-id`), defaulting to 'default'.
 */
export function getStoredWorkspaceId(): string {
  if (inMemoryWorkspaceId !== null) {
    return inMemoryWorkspaceId;
  }
  if (typeof window !== 'undefined' && typeof window.sessionStorage !== 'undefined') {
    try {
      const stored = window.sessionStorage.getItem(STORAGE_KEY_WORKSPACE_ID);
      if (stored !== null) {
        inMemoryWorkspaceId = stored.trim();
        return inMemoryWorkspaceId;
      }
    } catch {
      // Storage access blocked or unavailable
    }
  }
  return 'default';
}

/**
 * Updates the active workspace ID (`x-workspace-id`) for browser-session requests.
 */
export function setStoredWorkspaceId(workspaceId: string | null): void {
  const sanitized = workspaceId ? workspaceId.trim() : '';
  inMemoryWorkspaceId = sanitized;
  if (typeof window !== 'undefined' && typeof window.sessionStorage !== 'undefined') {
    try {
      if (sanitized.length > 0) {
        window.sessionStorage.setItem(STORAGE_KEY_WORKSPACE_ID, sanitized);
      } else {
        window.sessionStorage.removeItem(STORAGE_KEY_WORKSPACE_ID);
      }
    } catch {
      // Storage access blocked or unavailable
    }
  }
}

/**
 * Returns the monotonic session epoch incremented on every credential change or explicit invalidation.
 */
export function getSessionEpoch(): number {
  return currentSessionEpoch;
}

/**
 * Advances and returns the monotonic session epoch so in-flight responses from prior sessions
 * cannot invalidate or corrupt the new session.
 */
export function advanceSessionEpoch(): number {
  currentSessionEpoch += 1;
  return currentSessionEpoch;
}

/**
 * Retrieves the stored API key from memory or sessionStorage (tab-scoped).
 */
export function getStoredApiKey(): string | null {
  if (inMemoryApiKey) {
    return inMemoryApiKey;
  }
  if (typeof window !== 'undefined' && typeof window.sessionStorage !== 'undefined') {
    try {
      const stored = window.sessionStorage.getItem(STORAGE_KEY_API_KEY);
      if (stored && stored.trim().length > 0) {
        inMemoryApiKey = stored.trim();
        return inMemoryApiKey;
      }
    } catch {
      // Storage access blocked or unavailable
    }
  }
  return null;
}

/**
 * Stores the API key in browser memory and sessionStorage (tab-scoped).
 */
export function setStoredApiKey(key: string | null): void {
  const sanitized = key ? key.trim() : null;
  inMemoryApiKey = sanitized;
  advanceSessionEpoch();
  if (typeof window !== 'undefined' && typeof window.sessionStorage !== 'undefined') {
    try {
      if (sanitized) {
        window.sessionStorage.setItem(STORAGE_KEY_API_KEY, sanitized);
      } else {
        window.sessionStorage.removeItem(STORAGE_KEY_API_KEY);
      }
    } catch {
      // Storage access blocked or unavailable
    }
  }
}

/**
 * Clears stored credentials from memory and sessionStorage.
 */
export function clearStoredApiKey(): void {
  setStoredApiKey(null);
}

/**
 * Registers a listener to be notified when any active-session API request receives a 401 Unauthorized response.
 * Returns an unsubscribe callback.
 */
export function onUnauthorized(listener: (originEpoch?: number) => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

/**
 * Notifies all registered listeners of a 401 Unauthorized response.
 * Suppresses stale notifications whose originating session epoch is no longer active.
 */
export function notifyUnauthorized(originEpoch?: number): void {
  if (originEpoch !== undefined && originEpoch !== currentSessionEpoch) {
    return;
  }
  for (const listener of unauthorizedListeners) {
    try {
      listener(originEpoch);
    } catch {
      // Ignore listener error to prevent blocking request error handling
    }
  }
}

/**
 * Constructs request headers including authentication headers.
 * Ensures development headers are NEVER emitted when isDevMode is false.
 */
export function buildAuthHeaders(
  customHeaders?: Record<string, string> | undefined,
  explicitApiKey?: string | null | undefined,
  isDevMode: boolean = Boolean(typeof import.meta !== 'undefined' && import.meta.env?.DEV)
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-correlation-id': `ui_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    ...customHeaders,
  };

  if (headers['x-workspace-id'] === undefined) {
    const activeWorkspace = getStoredWorkspaceId();
    if (activeWorkspace && activeWorkspace.trim().length > 0) {
      headers['x-workspace-id'] = activeWorkspace.trim();
    }
  }

  const apiKey = explicitApiKey !== undefined ? explicitApiKey : getStoredApiKey();

  if (apiKey && apiKey.trim().length > 0) {
    // Both Authorization: Bearer and x-api-key are supported by ApiKeyAuthenticator
    headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    headers['x-api-key'] = apiKey.trim();
  } else if (isDevMode) {
    // In development mode only, supply dev bypass headers if no API key is specified
    headers['x-dev-subject'] = 'operator_local';
    headers['x-dev-scopes'] = '*';
  }

  return headers;
}

const configuredApiBase =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) || '/v1';
const trimmedApiBase = configuredApiBase.replace(/\/$/, '');
export const API_BASE_URL = trimmedApiBase.endsWith('/v1') ? trimmedApiBase : `${trimmedApiBase}/v1`;

async function executeRequest(
  path: string,
  options: RequestInit = {}
): Promise<{ response: Response; body: any }> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const apiRoot = API_BASE_URL.replace(/\/$/, '');
  const requestPath = normalizedPath.startsWith('/v1/') ? normalizedPath.slice(3) : normalizedPath;
  const url = `${apiRoot}${requestPath}`;

  const requestSessionEpoch = currentSessionEpoch;
  const headers = buildAuthHeaders(options.headers as Record<string, string> | undefined);

  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
    });
  } catch (err: unknown) {
    throw new ApiClientError(
      0,
      'NETWORK_ERROR',
      (err as Error)?.message || 'Failed to communicate with INFLOURA API server'
    );
  }

  // Handle 401 Unauthorized distinctly, preserving originating session epoch to ignore stale cross-session 401s
  if (response.status === 401) {
    notifyUnauthorized(requestSessionEpoch);
  }

  let body: any;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      body = await response.json();
    } catch {
      throw new ApiClientError(
        response.status,
        'MALFORMED_RESPONSE',
        `API returned non-JSON response with HTTP status ${response.status}`
      );
    }
  } else {
    const text = await response.text();
    throw new ApiClientError(
      response.status,
      'UNEXPECTED_CONTENT_TYPE',
      text || `API returned non-JSON response with status ${response.status}`
    );
  }

  return { response, body };
}

/**
 * Generic API request helper for standard /v1 REST API endpoints that return
 * an enveloped { success: true, data: T } response.
 */
export async function request<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const { response, body } = await executeRequest(path, options);

  if (!response.ok || body?.success === false) {
    throw new ApiClientError(
      response.status,
      body?.error?.code || (response.status === 401 ? 'UNAUTHORIZED' : response.status === 403 ? 'FORBIDDEN' : 'API_ERROR'),
      body?.error?.message || `Request failed with status ${response.status}`,
      body?.error?.details
    );
  }

  return body.data as T;
}

/**
 * Direct API request helper for un-enveloped endpoints (such as system probes /health
 * and /health/readiness) that return top-level JSON objects without a wrapping { data: T } envelope.
 * Fully backward-compatible if the response happens to be wrapped in an envelope.
 */
export async function requestDirect<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const { response, body } = await executeRequest(path, options);

  // For readiness probes, HTTP 503 is the standard status code indicating NOT_READY with a structured payload
  const isStructuredHealth =
    body &&
    typeof body === 'object' &&
    ('status' in body || ('data' in body && body.data?.status));

  if (!response.ok && !(response.status === 503 && isStructuredHealth)) {
    throw new ApiClientError(
      response.status,
      body?.error?.code || (response.status === 401 ? 'UNAUTHORIZED' : response.status === 403 ? 'FORBIDDEN' : 'API_ERROR'),
      body?.error?.message || `Request failed with status ${response.status}`,
      body?.error?.details
    );
  }

  if (body?.success === false) {
    throw new ApiClientError(
      response.status,
      body?.error?.code || 'API_ERROR',
      body?.error?.message || `Request failed with status ${response.status}`,
      body?.error?.details
    );
  }

  // Backward-compatible unwrap: if wrapped in a { data: T } envelope, extract data; otherwise return body directly
  if (body && typeof body === 'object' && 'data' in body && body.data !== undefined) {
    return body.data as T;
  }

  return body as T;
}
