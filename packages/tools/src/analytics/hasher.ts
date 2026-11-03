import crypto from 'node:crypto';

export interface ObservationIdempotencyFields {
  provider: string;
  sourceReferenceId: string;
  metricName: string;
  observationPeriodStart: string;
  observationPeriodEnd: string;
}

/**
 * Computes a deterministic SHA-256 idempotency key for raw metric observation deduplication.
 */
export function computeObservationIdempotencyKey(fields: ObservationIdempotencyFields): string {
  const canonical = [
    fields.provider.trim().toUpperCase(),
    fields.sourceReferenceId.trim(),
    fields.metricName.trim().toLowerCase(),
    new Date(fields.observationPeriodStart).toISOString(),
    new Date(fields.observationPeriodEnd).toISOString(),
  ].join('::');

  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Recursively sorts keys for canonical JSON serialization
 */
function canonicalizeValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  if (typeof val === 'object') {
    const sortedObj: Record<string, unknown> = {};
    const keys = Object.keys(val as Record<string, unknown>).sort();
    for (const k of keys) {
      sortedObj[k] = canonicalizeValue((val as Record<string, unknown>)[k]);
    }
    return sortedObj;
  }
  return val;
}

/**
 * Computes SHA-256 hash of canonical raw payload for tamper-evidence and provenance
 */
export function computeRawPayloadHash(payload: Record<string, unknown>): string {
  const canonical = JSON.stringify(canonicalizeValue(payload));
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Redacts sensitive authentication tokens, API keys, and passwords from telemetry logs and payloads
 */
export function sanitizeRawTelemetry(payload: Record<string, unknown>): Record<string, unknown> {
  const serialized = JSON.stringify(payload);
  const sanitizedStr = serialized
    .replace(/bearer\s+[a-zA-Z0-9_\-\.]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/("?(?:api_key|apikey|secret|password|access_token|refresh_token|auth|token)"?\s*[:=]\s*["']?)[a-zA-Z0-9_\-\.]{8,}(["']?)/gi, '$1[REDACTED]$2');

  return JSON.parse(sanitizedStr);
}
