import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { SecretSanitizer } from '@infloura/shared';
import {
  MediaObjectAlreadyExistsError,
  MediaStorageError,
  MediaStorageRangeError,
  MediaStorageSecurityError,
  MediaStorageStructureError,
  MediaStorageTimeoutError,
  MediaStorageTransientError,
  MediaUploadAbortedError,
  MediaUploadSizeExceededError,
  MediaUploadSizeMismatchError,
  type CommitStagedObjectParams,
  type CommitStagedObjectResult,
  type GetMediaObjectResult,
  type GetMediaObjectStreamParams,
  type GetMediaObjectStreamResult,
  type HeadMediaObjectResult,
  type IReconcilableMediaObjectStore,
  type ListedMediaObject,
  type LocalScratchCopyContext,
  type LocalScratchCopyOptions,
  type PutMediaObjectParams,
  type PutMediaObjectResult,
  type PutStreamToStagingParams,
  type PutStreamToStagingResult,
} from './streaming-object-store.interface.js';
import {
  LocalScratchWorkspace,
  assertObjectKeyWorkspaceScope,
} from './scratch-workspace.js';

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_SYSTEM_NAMESPACE_RE = /^[a-z0-9_-]{1,64}$/;
const BUCKET_NAME_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const ACCOUNT_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const META_KEY_RE = /^[a-z0-9_-]{1,64}$/;
const MAX_LIST_PAGES = 1_000;
const MAX_XML_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_SYSTEM_BACKUP_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_SYSTEM_METADATA_BYTES = 2 * 1024 * 1024;
const DEFAULT_R2_TIMEOUT_MS = 30_000;
export const MAX_R2_SINGLE_PUT_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB R2 single-PutObject cap (multipart deferred until limits > staging caps)
const DEFAULT_RETRY_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 200;
const DEFAULT_RETRY_MAX_DELAY_MS = 5_000;
const DEFAULT_RETRY_TOTAL_BUDGET_MS = 15_000;

export type R2OperationKind =
  | 'HEAD'
  | 'GET'
  | 'GET_STREAM'
  | 'LIST'
  | 'DELETE'
  | 'PUT_BUFFER'
  | 'PUT_STAGED_STREAM'
  | 'PUT_STAGED_SPOOL'
  | 'COPY_COMMIT'
  | 'READINESS_PROBE';

/**
 * Documents operation-level retry classification based on HTTP idempotency and body rewindability.
 * Single-pass live ReadableStream uploads (`PUT_STAGED_STREAM`) are strictly never retried.
 */
export const R2_OPERATION_RETRY_POLICY: Record<
  R2OperationKind,
  { idempotent: boolean; retryableOnTransient: boolean; reason: string }
> = {
  HEAD: { idempotent: true, retryableOnTransient: true, reason: 'Read-only metadata probe' },
  GET: { idempotent: true, retryableOnTransient: true, reason: 'Buffered full-object read' },
  GET_STREAM: { idempotent: true, retryableOnTransient: true, reason: 'Retries pre-body 429/5xx response headers only' },
  LIST: { idempotent: true, retryableOnTransient: true, reason: 'Read-only ListObjectsV2 page query' },
  DELETE: { idempotent: true, retryableOnTransient: true, reason: 'Idempotent key deletion' },
  PUT_BUFFER: { idempotent: true, retryableOnTransient: true, reason: 'Rewindable in-memory Buffer body' },
  PUT_STAGED_STREAM: {
    idempotent: true,
    retryableOnTransient: false,
    reason: 'Non-rewindable caller ReadableStream cannot be safely replayed after consumption',
  },
  PUT_STAGED_SPOOL: {
    idempotent: true,
    retryableOnTransient: true,
    reason: 'Backed by local spool file; stream is reopened cleanly per attempt',
  },
  COPY_COMMIT: {
    idempotent: true,
    retryableOnTransient: true,
    reason: 'Server-side CopyObject guarded conditionally with If-None-Match: *',
  },
  READINESS_PROBE: {
    idempotent: true,
    retryableOnTransient: false,
    reason: 'Single bounded-timeout diagnostic probe to prevent readiness amplification',
  },
};

export class R2ConfigurationError extends MediaStorageStructureError {
  constructor(message: string) {
    super(message);
    this.name = 'R2ConfigurationError';
  }
}

export class R2ClockSkewError extends MediaStorageSecurityError {
  public readonly serverTime?: string | undefined;
  public readonly maxAllowedSkewMs?: number | undefined;

  constructor(
    message: string,
    details?: { serverTime?: string | undefined; maxAllowedSkewMs?: number | undefined }
  ) {
    super(message);
    this.name = 'R2ClockSkewError';
    this.serverTime = details?.serverTime;
    this.maxAllowedSkewMs = details?.maxAllowedSkewMs;
  }
}

export class R2ConditionalUnsupportedError extends MediaStorageStructureError {
  constructor(message: string) {
    super(message);
    this.name = 'R2ConditionalUnsupportedError';
  }
}

export type R2ReadinessState =
  | 'REACHABLE'
  | 'CONFIGURED_UNVERIFIED'
  | 'UNAVAILABLE'
  | 'CLOCK_SKEWED'
  | 'AUTH_ERROR';

export interface R2ReadinessCheckResult {
  state: R2ReadinessState;
  probeExecuted: boolean;
  endpointOrigin: string;
  bucket: string;
  region: string;
  keyPrefix: string;
  latencyMs?: number | undefined;
  detail?: string | undefined;
}

export interface ListedSystemBackupArtifact {
  objectKey: string;
  namespace: string;
  fileName: string;
  kind: 'database' | 'metadata';
  sizeBytes: number;
  mtimeMs: number;
}

export interface RetrievedSystemBackupArtifact {
  backupKey: string;
  destFilePath: string;
  sizeBytes: number;
  sha256Hex: string;
  contentType?: string | undefined;
  etag?: string | undefined;
}

export interface R2MediaObjectStoreOptions {
  /** Cloudflare Account ID (used to derive https://<accountId>.r2.cloudflarestorage.com if endpoint omitted). */
  accountId?: string | undefined;
  /** Optional explicit S3-compatible HTTPS endpoint URL override. */
  endpoint?: string | undefined;
  /** Target R2 bucket name. */
  bucket: string;
  /** R2 API Token Access Key ID (kept private, never logged). */
  accessKeyId: string;
  /** R2 API Token Secret Access Key (kept private, never logged). */
  secretAccessKey: string;
  /** Signing region; Cloudflare R2 expects 'auto' by default. */
  region?: string | undefined;
  /** Optional safe key prefix prepended to physical R2 keys (e.g., "prod/media"). */
  keyPrefix?: string | undefined;
  /** Optional pinned workspace ID enforcing tenant scope across ALL store methods. */
  pinnedWorkspaceId?: string | undefined;
  /** Optional scratch workspace instance for `withLocalScratchCopy` and unknown-size stream spooling. */
  scratchWorkspace?: LocalScratchWorkspace | undefined;
  /** Optional scratch root directory when creating default `LocalScratchWorkspace`. */
  scratchRootDir?: string | undefined;
  /** Request timeout (ms) for S3 HTTP calls (default 30_000). */
  requestTimeoutMs?: number | undefined;
  /** Maximum attempts (initial + retries) for retryable idempotent requests (default 3). */
  retryMaxAttempts?: number | undefined;
  /** Exponential backoff base delay in ms (default 200). */
  retryBaseDelayMs?: number | undefined;
  /** Exponential backoff max delay cap in ms (default 5000). */
  retryMaxDelayMs?: number | undefined;
  /** Total wall-clock retry budget across all attempts in ms (default 15000). */
  retryTotalBudgetMs?: number | undefined;
  /** Test-only flag permitting `http://127.0.0.1` / loopback endpoints in unit tests. */
  allowInsecureHttpForTests?: boolean | undefined;
  /** Test-only `fetch` seam for deterministic offline R2 protocol & streaming verification. */
  fetchFn?: typeof fetch | undefined;
  /** Test-only deterministic clock seam for SigV4 header signing. */
  clockFn?: (() => Date) | undefined;
  /** Test-only sleep seam for deterministic backoff testing. */
  sleepFn?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
  /** Test-only RNG seam in [0, 1) for deterministic jitter testing. */
  randomFn?: (() => number) | undefined;
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3UriPath(rawPath: string): string {
  const parts = rawPath.split('/').filter((p) => p.length > 0);
  if (parts.length === 0) return '/';
  return '/' + parts.map((p) => encodeRfc3986(p)).join('/');
}

function validateAndNormalizePrefix(prefix?: string): string {
  if (!prefix) return '';
  const trimmed = prefix.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';
  if (trimmed.includes('\0') || trimmed.includes('\\') || trimmed.includes('%') || trimmed.includes(':')) {
    throw new R2ConfigurationError('R2 keyPrefix contains prohibited characters.');
  }
  const segs = trimmed.split('/');
  for (const s of segs) {
    if (!s || s === '.' || s === '..' || !SAFE_SEGMENT_RE.test(s)) {
      throw new R2ConfigurationError(`Invalid segment "${s}" in R2 keyPrefix.`);
    }
  }
  return segs.join('/');
}

function validateAndResolveEndpoint(opts: {
  accountId?: string | undefined;
  endpoint?: string | undefined;
  allowInsecureHttpForTests?: boolean | undefined;
}): URL {
  const allowTestHttp = opts.allowInsecureHttpForTests === true;
  if (opts.endpoint && opts.endpoint.trim()) {
    let parsed: URL;
    try {
      parsed = new URL(opts.endpoint.trim());
    } catch {
      throw new R2ConfigurationError('INFLOURA_R2_ENDPOINT is not a valid URL.');
    }
    if (parsed.username || parsed.password) {
      throw new R2ConfigurationError('INFLOURA_R2_ENDPOINT must not embed URL credentials.');
    }
    if (parsed.search || parsed.hash) {
      throw new R2ConfigurationError('INFLOURA_R2_ENDPOINT must not include query strings or fragments.');
    }
    if (parsed.protocol !== 'https:' && !(allowTestHttp && parsed.protocol === 'http:')) {
      throw new R2ConfigurationError('INFLOURA_R2_ENDPOINT must use HTTPS.');
    }
    const hostLower = parsed.hostname.toLowerCase();
    if (
      !allowTestHttp &&
      (hostLower === 'localhost' ||
        hostLower === '127.0.0.1' ||
        hostLower === '::1' ||
        hostLower.startsWith('169.254.') ||
        hostLower.startsWith('10.') ||
        hostLower.startsWith('192.168.'))
    ) {
      throw new R2ConfigurationError('INFLOURA_R2_ENDPOINT cannot point to loopback or private network hosts.');
    }
    return new URL(parsed.origin);
  }

  const acct = opts.accountId?.trim();
  if (!acct || !ACCOUNT_ID_RE.test(acct)) {
    throw new R2ConfigurationError(
      'R2 requires either a valid INFLOURA_R2_ACCOUNT_ID (8-64 alphanumeric chars) or explicit INFLOURA_R2_ENDPOINT.'
    );
  }
  return new URL(`https://${acct}.r2.cloudflarestorage.com`);
}

/**
 * Validates object keys strictly against traversal, Windows backslashes/drives, encoded traversal,
 * and enforces workspace-scoped root structure (`workspaces/{ws}/...` or `.tmp/{ws}/...`).
 */
export function validateR2ObjectKey(rawKey: string, pinnedWorkspaceId?: string): string[] {
  if (typeof rawKey !== 'string' || rawKey.length === 0) {
    throw new MediaStorageSecurityError('Object key cannot be empty.');
  }
  if (
    rawKey.includes('\0') ||
    rawKey.includes('\\') ||
    rawKey.includes('%') ||
    rawKey.includes(':') ||
    rawKey.startsWith('/') ||
    rawKey.endsWith('/') ||
    rawKey.includes('//')
  ) {
    throw new MediaStorageSecurityError(`Malformed or unsafe R2 object key "${rawKey}" rejected.`);
  }

  const segments = rawKey.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !SAFE_SEGMENT_RE.test(seg)) {
      throw new MediaStorageSecurityError(`Invalid segment "${seg}" in R2 object key "${rawKey}".`);
    }
  }

  if (pinnedWorkspaceId) {
    return assertObjectKeyWorkspaceScope(rawKey, pinnedWorkspaceId);
  }

  if (segments.length < 3 || (segments[0] !== 'workspaces' && segments[0] !== '.tmp')) {
    throw new MediaStorageSecurityError(
      `R2 object key "${rawKey}" must be scoped under "workspaces/{workspaceId}/..." or ".tmp/{workspaceId}/...".`
    );
  }
  return segments;
}

/**
 * Validates prefix syntax for `listByPrefix`, permitting reconciler top-level prefixes (`.tmp`, `workspaces`)
 * when unpinned, or workspace-locked prefixes when pinned to a single workspace.
 */
export function validateR2ListPrefix(rawPrefix: string, pinnedWorkspaceId?: string): string[] {
  if (typeof rawPrefix !== 'string' || rawPrefix.length === 0) {
    throw new MediaStorageSecurityError('List prefix cannot be empty.');
  }
  const normalized = rawPrefix.replace(/\/+$/, '');
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.includes('\\') ||
    normalized.includes('%') ||
    normalized.includes(':') ||
    normalized.startsWith('/') ||
    normalized.includes('//')
  ) {
    throw new MediaStorageSecurityError(`Malformed list prefix "${rawPrefix}" rejected.`);
  }

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !SAFE_SEGMENT_RE.test(seg)) {
      throw new MediaStorageSecurityError(`Invalid segment "${seg}" in list prefix "${rawPrefix}".`);
    }
  }

  if (segments[0] !== 'workspaces' && segments[0] !== '.tmp') {
    throw new MediaStorageSecurityError(
      `R2 list prefix "${rawPrefix}" must begin with "workspaces" or ".tmp".`
    );
  }
  if (pinnedWorkspaceId && (segments.length < 2 || segments[1] !== pinnedWorkspaceId)) {
    throw new MediaStorageSecurityError(
      `Workspace "${pinnedWorkspaceId}" is not authorized to list prefix "${rawPrefix}".`
    );
  }
  return segments;
}

/**
 * Operator-only validation for system backup object keys (`_system/db-backups/{namespace}/{fileName}`).
 * Strictly blocked for tenant-pinned stores so tenant access controls cannot cross into system backups.
 */
export function validateSystemBackupKey(
  rawKey: string,
  pinnedWorkspaceId?: string
): { objectKey: string; namespace: string; fileName: string; kind: 'database' | 'metadata' } {
  if (pinnedWorkspaceId) {
    throw new MediaStorageSecurityError(
      `Tenant-pinned R2 store ("${pinnedWorkspaceId}") is forbidden from accessing system backup namespaces.`
    );
  }
  if (typeof rawKey !== 'string') {
    throw new MediaStorageSecurityError('System backup key must be a non-empty string.');
  }
  const cleanKey = rawKey.trim();
  if (
    !cleanKey ||
    cleanKey !== rawKey ||
    cleanKey.includes('\0') ||
    cleanKey.includes('\\') ||
    cleanKey.includes('%') ||
    cleanKey.includes(':') ||
    cleanKey.includes('..') ||
    cleanKey.startsWith('/') ||
    cleanKey.endsWith('/') ||
    cleanKey.includes('//')
  ) {
    throw new MediaStorageSecurityError(`Malformed or unsafe system backup key "${rawKey}" rejected.`);
  }

  const m = /^_system\/db-backups\/([a-z0-9_-]{1,64})\/([a-zA-Z0-9._-]+)$/.exec(cleanKey);
  if (!m) {
    throw new MediaStorageSecurityError(
      `System backup key "${rawKey}" must match "_system/db-backups/{namespace}/{filename}".`
    );
  }
  const namespace = m[1]!;
  const fileName = m[2]!;
  if (fileName === '.' || fileName === '..') {
    throw new MediaStorageSecurityError(`Invalid filename "${fileName}" in system backup key.`);
  }
  if (!fileName.endsWith('.sqlite') && !fileName.endsWith('.sqlite.meta.json')) {
    throw new MediaStorageSecurityError(
      `Unexpected system backup artifact extension in "${fileName}". Expected ".sqlite" or ".sqlite.meta.json".`
    );
  }

  return {
    objectKey: cleanKey,
    namespace,
    fileName,
    kind: fileName.endsWith('.sqlite.meta.json') ? 'metadata' : 'database',
  };
}

/**
 * Operator-only validation for system backup discovery prefixes under `_system/db-backups/`.
 * Strictly rejects traversal, encoded slashes, tenant prefixes, or unrelated `_system/*` paths.
 */
export function validateSystemBackupPrefix(
  options?: { namespace?: string | undefined; prefix?: string | undefined },
  pinnedWorkspaceId?: string
): { logicalPrefix: string; namespace?: string | undefined } {
  if (pinnedWorkspaceId) {
    throw new MediaStorageSecurityError(
      `Tenant-pinned R2 store ("${pinnedWorkspaceId}") is forbidden from listing system backup namespaces.`
    );
  }

  const rawNs = options?.namespace;
  const rawPrefix = options?.prefix;

  let resolvedNs: string | undefined;
  if (rawNs !== undefined) {
    const cleanNs = rawNs.trim();
    if (!cleanNs || cleanNs !== rawNs || !SAFE_SYSTEM_NAMESPACE_RE.test(cleanNs)) {
      throw new MediaStorageSecurityError(
        `Invalid system backup namespace "${rawNs}". Expected /^[a-z0-9_-]{1,64}$/.`
      );
    }
    resolvedNs = cleanNs;
  }

  if (rawPrefix !== undefined) {
    if (typeof rawPrefix !== 'string') {
      throw new MediaStorageSecurityError('System backup prefix must be a non-empty string.');
    }
    const normalized = rawPrefix.trim().replace(/\/+$/, '');
    if (
      !normalized ||
      normalized.includes('\0') ||
      normalized.includes('\\') ||
      normalized.includes('%') ||
      normalized.includes(':') ||
      normalized.includes('..') ||
      normalized.startsWith('/') ||
      normalized.includes('//')
    ) {
      throw new MediaStorageSecurityError(`Malformed system backup prefix "${rawPrefix}" rejected.`);
    }
    const segs = normalized.split('/');
    if (segs.length < 2 || segs.length > 3 || segs[0] !== '_system' || segs[1] !== 'db-backups') {
      throw new MediaStorageSecurityError(
        `System backup prefix "${rawPrefix}" must be strictly inside "_system/db-backups/" or "_system/db-backups/{namespace}/".`
      );
    }
    if (segs.length === 3) {
      const segNs = segs[2]!;
      if (!SAFE_SYSTEM_NAMESPACE_RE.test(segNs)) {
        throw new MediaStorageSecurityError(`Invalid namespace segment "${segNs}" in system backup prefix.`);
      }
      if (resolvedNs && resolvedNs !== segNs) {
        throw new MediaStorageSecurityError(
          `Conflicting system backup namespace "${resolvedNs}" and prefix namespace "${segNs}".`
        );
      }
      resolvedNs = segNs;
    }
  }

  return {
    logicalPrefix: resolvedNs ? `_system/db-backups/${resolvedNs}/` : '_system/db-backups/',
    ...(resolvedNs ? { namespace: resolvedNs } : {}),
  };
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractXmlTag(block: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return m && m[1] !== undefined ? decodeXmlEntities(m[1].trim()) : null;
}

function parseListObjectsV2Xml(xml: string): {
  isTruncated: boolean;
  nextContinuationToken: string | null;
  entries: Array<{ key: string; sizeBytes: number; mtimeMs: number }>;
} {
  const errCode = extractXmlTag(xml, 'Code');
  if (errCode && /<Error>/i.test(xml)) {
    const errMsg = extractXmlTag(xml, 'Message') ?? errCode;
    throw new MediaStorageTransientError(`R2 ListObjectsV2 error (${errCode}): ${errMsg}`);
  }

  const isTruncated = extractXmlTag(xml, 'IsTruncated')?.toLowerCase() === 'true';
  const nextContinuationToken = extractXmlTag(xml, 'NextContinuationToken');
  const entries: Array<{ key: string; sizeBytes: number; mtimeMs: number }> = [];

  const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/gi;
  let match: RegExpExecArray | null;
  while ((match = contentsRe.exec(xml)) !== null) {
    const inner = match[1]!;
    const key = extractXmlTag(inner, 'Key');
    if (!key) continue;
    const sizeStr = extractXmlTag(inner, 'Size') ?? '0';
    const lastModStr = extractXmlTag(inner, 'LastModified');
    const sizeBytes = Number(sizeStr);
    const parsedTime = lastModStr ? Date.parse(lastModStr) : Date.now();
    entries.push({
      key,
      sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0,
      mtimeMs: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
    });
  }

  return { isTruncated, nextContinuationToken, entries };
}

function signAwsV4Hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: Buffer | Uint8Array | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function parseContentRangeHeader(
  rawHeader: string | null,
  fallbackLength: number
): { start: number; end: number; total: number } | null {
  if (!rawHeader) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(rawHeader.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = m[3] === '*' ? end + 1 : Number(m[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(total)) {
    return null;
  }
  return { start, end, total: Math.max(total, fallbackLength) };
}

/**
 * Provider-specific Cloudflare R2 S3-compatible object store implementing `IReconcilableMediaObjectStore`.
 * Uses native Node crypto AWS Signature V4 (`AWS4-HMAC-SHA256`), Web-to-Node streaming with backpressure,
 * strict workspace key scoping, and `LocalScratchWorkspace` for temporary local processing paths.
 */
export class R2MediaObjectStore implements IReconcilableMediaObjectStore {
  public readonly provider = 'r2' as const;
  public readonly endpointUrl: string;
  public readonly bucket: string;
  public readonly region: string;
  public readonly keyPrefix: string;
  public readonly pinnedWorkspaceId?: string | undefined;
  public readonly scratchWorkspace: LocalScratchWorkspace;

  private readonly endpoint: URL;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly requestTimeoutMs: number;
  private readonly retryMaxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly retryTotalBudgetMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly clockFn: () => Date;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly randomFn: () => number;

  constructor(options: R2MediaObjectStoreOptions) {
    const bucket = options.bucket?.trim();
    if (!bucket || !BUCKET_NAME_RE.test(bucket) || bucket.includes('..')) {
      throw new R2ConfigurationError(
        'INFLOURA_R2_BUCKET must be a valid DNS-compliant bucket name (3-63 lowercase chars, digits, dots, hyphens).'
      );
    }

    const accessKeyId = options.accessKeyId?.trim();
    const secretAccessKey = options.secretAccessKey?.trim();
    if (!accessKeyId || !secretAccessKey) {
      throw new R2ConfigurationError(
        'INFLOURA_R2_ACCESS_KEY_ID and INFLOURA_R2_SECRET_ACCESS_KEY must both be explicitly configured for R2.'
      );
    }

    this.endpoint = validateAndResolveEndpoint({
      accountId: options.accountId,
      endpoint: options.endpoint,
      allowInsecureHttpForTests: options.allowInsecureHttpForTests,
    });
    this.endpointUrl = this.endpoint.origin;
    this.bucket = bucket;
    this.accessKeyId = accessKeyId;
    this.secretAccessKey = secretAccessKey;
    this.region = options.region?.trim() || 'auto';
    this.keyPrefix = validateAndNormalizePrefix(options.keyPrefix);
    this.pinnedWorkspaceId = options.pinnedWorkspaceId?.trim() || undefined;
    this.requestTimeoutMs = Math.max(500, Math.min(300_000, options.requestTimeoutMs ?? DEFAULT_R2_TIMEOUT_MS));
    this.retryMaxAttempts = Math.max(1, Math.min(6, Math.floor(options.retryMaxAttempts ?? DEFAULT_RETRY_MAX_ATTEMPTS)));
    this.retryBaseDelayMs = Math.max(0, Math.min(10_000, Math.floor(options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)));
    this.retryMaxDelayMs = Math.max(this.retryBaseDelayMs, Math.min(30_000, Math.floor(options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS)));
    this.retryTotalBudgetMs = Math.max(100, Math.min(60_000, Math.floor(options.retryTotalBudgetMs ?? DEFAULT_RETRY_TOTAL_BUDGET_MS)));
    this.fetchFn = options.fetchFn ?? fetch;
    this.clockFn = options.clockFn ?? (() => new Date());
    this.randomFn = options.randomFn ?? (() => Math.random());
    this.sleepFn =
      options.sleepFn ??
      ((ms: number, signal?: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(new MediaUploadAbortedError('R2 retry sleep aborted by caller signal.'));
            return;
          }
          const t = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(t);
            reject(new MediaUploadAbortedError('R2 retry sleep aborted by caller signal.'));
          };
          signal?.addEventListener('abort', onAbort, { once: true });
        }));

    this.scratchWorkspace =
      options.scratchWorkspace ??
      new LocalScratchWorkspace({
        scratchRootDir: options.scratchRootDir ?? path.join(os.tmpdir(), 'infloura-r2-scratch'),
      });
  }

  /**
   * Returns a workspace-pinned view sharing the same transport & scratch manager, guaranteeing
   * all object operations remain isolated to `workspaceId`.
   */
  public forWorkspace(workspaceId: string): R2MediaObjectStore {
    const cleanWs = workspaceId?.trim();
    if (!cleanWs || cleanWs === '.' || cleanWs === '..' || !SAFE_SEGMENT_RE.test(cleanWs)) {
      throw new MediaStorageSecurityError(`Invalid workspaceId "${workspaceId}".`);
    }
    return new R2MediaObjectStore({
      endpoint: this.endpointUrl,
      bucket: this.bucket,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      region: this.region,
      keyPrefix: this.keyPrefix || undefined,
      pinnedWorkspaceId: cleanWs,
      scratchWorkspace: this.scratchWorkspace,
      requestTimeoutMs: this.requestTimeoutMs,
      retryMaxAttempts: this.retryMaxAttempts,
      retryBaseDelayMs: this.retryBaseDelayMs,
      retryMaxDelayMs: this.retryMaxDelayMs,
      retryTotalBudgetMs: this.retryTotalBudgetMs,
      allowInsecureHttpForTests: this.endpoint.protocol === 'http:',
      fetchFn: this.fetchFn,
      clockFn: this.clockFn,
      sleepFn: this.sleepFn,
      randomFn: this.randomFn,
    });
  }

  private toPhysicalKey(logicalKey: string): string {
    return this.keyPrefix ? `${this.keyPrefix}/${logicalKey}` : logicalKey;
  }

  private fromPhysicalKey(physicalKey: string): string | null {
    if (!this.keyPrefix) return physicalKey;
    const prefixSlash = `${this.keyPrefix}/`;
    if (!physicalKey.startsWith(prefixSlash)) return null;
    return physicalKey.slice(prefixSlash.length);
  }

  private sanitizeProviderText(raw: string): string {
    return SecretSanitizer.sanitizeString(raw)
      .replaceAll(this.accessKeyId, '[R2_ACCESS_KEY_REDACTED]')
      .replaceAll(this.secretAccessKey, '[R2_SECRET_REDACTED]')
      .replace(/Credential=[^,\s]+/gi, 'Credential=[REDACTED]')
      .replace(/Signature=[a-f0-9]+/gi, 'Signature=[REDACTED]');
  }

  private buildSignedHeaders(params: {
    method: string;
    canonicalUri: string;
    queryParams?: Record<string, string> | undefined;
    payloadSha256: string;
    extraSignedHeaders?: Record<string, string> | undefined;
  }): { url: string; headers: Record<string, string> } {
    const now = this.clockFn();
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
      throw new R2ClockSkewError('R2 SigV4 signing clock returned an invalid Date.');
    }
    const iso = now.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
    const amzDate = iso.replace(/[-:]/g, '').slice(0, 15) + 'Z';
    const dateStamp = amzDate.slice(0, 8);

    const qpEntries = Object.entries(params.queryParams ?? {}).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    const canonicalQuery = qpEntries
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');

    const signableHeaders: Record<string, string> = {
      host: this.endpoint.host,
      'x-amz-content-sha256': params.payloadSha256,
      'x-amz-date': amzDate,
    };
    if (params.extraSignedHeaders) {
      for (const [k, v] of Object.entries(params.extraSignedHeaders)) {
        signableHeaders[k.toLowerCase()] = String(v).trim();
      }
    }

    const sortedHeaderNames = Object.keys(signableHeaders).sort();
    const canonicalHeaders =
      sortedHeaderNames.map((k) => `${k}:${signableHeaders[k]!}\n`).join('');
    const signedHeaders = sortedHeaderNames.join(';');

    const canonicalRequest = [
      params.method.toUpperCase(),
      params.canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      params.payloadSha256,
    ].join('\n');

    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = signAwsV4Hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = signAwsV4Hmac(kDate, this.region);
    const kService = signAwsV4Hmac(kRegion, 's3');
    const kSigning = signAwsV4Hmac(kService, 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    const authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const url = `${this.endpointUrl}${params.canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;

    return {
      url,
      headers: {
        ...signableHeaders,
        authorization,
      },
    };
  }

  private parseRetryAfterMs(headerVal: string | null): number | null {
    if (!headerVal) return null;
    const trimmed = headerVal.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const sec = Number(trimmed);
      return Number.isFinite(sec) && sec >= 0 ? Math.min(this.retryMaxDelayMs, Math.round(sec * 1000)) : null;
    }
    const targetMs = Date.parse(trimmed);
    if (Number.isFinite(targetMs)) {
      const nowMs = this.clockFn().getTime();
      return Math.max(0, Math.min(this.retryMaxDelayMs, targetMs - nowMs));
    }
    return null;
  }

  private computeRetryDelayMs(attemptIndex: number, retryAfterHeader: string | null): number {
    const retryAfter = this.parseRetryAfterMs(retryAfterHeader);
    if (retryAfter !== null) {
      return retryAfter;
    }
    const exp = Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * Math.pow(2, attemptIndex));
    const jitterFactor = 0.5 + 0.5 * Math.min(1, Math.max(0, this.randomFn()));
    return Math.min(this.retryMaxDelayMs, Math.round(exp * jitterFactor));
  }

  private async executeSignedRequest(params: {
    method: string;
    objectKey?: string | undefined;
    queryParams?: Record<string, string> | undefined;
    payloadSha256: string;
    body?: Uint8Array | Buffer | ReadableStream<Uint8Array> | undefined;
    bodyFactory?: (() => Uint8Array | Buffer | ReadableStream<Uint8Array>) | undefined;
    contentLength?: number | undefined;
    extraSignedHeaders?: Record<string, string> | undefined;
    extraHeaders?: Record<string, string> | undefined;
    signal?: AbortSignal | undefined;
    allow404?: boolean | undefined;
    allow416?: boolean | undefined;
    operation?: R2OperationKind | undefined;
    retryable?: boolean | undefined;
    timeoutMsOverride?: number | undefined;
    retryMaxAttemptsOverride?: number | undefined;
  }): Promise<Response> {
    const canonicalUri = params.objectKey
      ? encodeS3UriPath(`${this.bucket}/${this.toPhysicalKey(params.objectKey)}`)
      : encodeS3UriPath(this.bucket);

    const policyAllowRetry = params.operation
      ? R2_OPERATION_RETRY_POLICY[params.operation].retryableOnTransient
      : true;
    const canRetry =
      params.retryable !== undefined
        ? params.retryable && policyAllowRetry
        : policyAllowRetry;

    const maxAttempts = canRetry
      ? Math.max(1, Math.floor(params.retryMaxAttemptsOverride ?? this.retryMaxAttempts))
      : 1;
    const effectiveTimeoutMs = Math.max(
      200,
      Math.min(300_000, params.timeoutMsOverride ?? this.requestTimeoutMs)
    );
    const budgetStartMs = Date.now();
    let lastError: Error | undefined;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (params.signal?.aborted) {
        throw new MediaUploadAbortedError('R2 request aborted prior to execution.');
      }

      const { url, headers } = this.buildSignedHeaders({
        method: params.method,
        canonicalUri,
        queryParams: params.queryParams,
        payloadSha256: params.payloadSha256,
        extraSignedHeaders: params.extraSignedHeaders,
      });

      if (params.extraHeaders) {
        for (const [k, v] of Object.entries(params.extraHeaders)) {
          headers[k.toLowerCase()] = v;
        }
      }
      if (params.contentLength !== undefined) {
        headers['content-length'] = String(params.contentLength);
      }

      const attemptBody = params.bodyFactory ? params.bodyFactory() : params.body;
      const ac = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort(new MediaStorageTimeoutError(effectiveTimeoutMs));
      }, effectiveTimeoutMs);

      const onCallerAbort = () => {
        ac.abort(new MediaUploadAbortedError('R2 request aborted by caller signal.'));
      };
      params.signal?.addEventListener('abort', onCallerAbort, { once: true });

      let retryDelayMs: number | null = null;
      try {
        const init: RequestInit & { duplex?: 'half' } = {
          method: params.method,
          headers,
          redirect: 'manual',
          signal: ac.signal,
        };
        if (attemptBody !== undefined) {
          init.body = attemptBody as any;
          if (typeof (attemptBody as any)?.getReader === 'function') {
            init.duplex = 'half';
          }
        }

        const resp = await this.fetchFn(url, init);
        if (resp.status === 404 && params.allow404) {
          return resp;
        }
        if (resp.status === 416 && params.allow416) {
          return resp;
        }
        if (resp.status >= 300 && resp.status < 400) {
          await resp.body?.cancel().catch(() => undefined);
          throw new MediaStorageSecurityError(
            `Unexpected HTTP ${resp.status} redirect rejected from R2 endpoint.`
          );
        }
        if (!resp.ok) {
          const retryAfterHeader = resp.headers.get('retry-after');
          const errText = await resp.text().catch(() => '');
          const codeMatch = extractXmlTag(errText, 'Code');
          const msgMatch = extractXmlTag(errText, 'Message');
          const safeDetail = this.sanitizeProviderText(msgMatch ?? errText.slice(0, 240));

          // 1. Conditional precondition failure (atomic overwrite defense) -> NEVER retry
          if (
            resp.status === 412 ||
            codeMatch === 'PreconditionFailed' ||
            codeMatch === 'ConditionalRequestConflict'
          ) {
            throw new MediaObjectAlreadyExistsError(params.objectKey ?? this.bucket);
          }

          // 2. Endpoint does not support requested conditional semantics -> Fail closed blocker
          if (
            resp.status === 501 ||
            codeMatch === 'NotImplemented' ||
            ((resp.status === 400 || codeMatch === 'InvalidRequest' || codeMatch === 'InvalidArgument') &&
              /if-none-match|conditional/i.test(`${codeMatch ?? ''} ${safeDetail}`))
          ) {
            throw new R2ConditionalUnsupportedError(
              `R2 endpoint rejected conditional request header (${codeMatch ?? resp.status}): ${safeDetail}`
            );
          }

          // 3. Not Found -> NEVER retry
          if (resp.status === 404 || codeMatch === 'NoSuchKey') {
            throw new MediaStorageError(`R2 object not found (${safeDetail || '404'}).`, 'NOT_FOUND', false);
          }

          // 4. SigV4 Clock Skew -> Actionable secret-free security error, NEVER retry
          if (
            codeMatch === 'RequestTimeTooSkewed' ||
            (resp.status === 403 && /request\s*time|skew/i.test(`${codeMatch ?? ''} ${safeDetail}`))
          ) {
            const serverTime = extractXmlTag(errText, 'ServerTime') ?? undefined;
            const rawMaxSkew = extractXmlTag(errText, 'MaxAllowedSkewMilliseconds');
            const maxAllowedSkewMs = rawMaxSkew && Number.isFinite(Number(rawMaxSkew)) ? Number(rawMaxSkew) : undefined;
            throw new R2ClockSkewError(
              `R2 SigV4 request rejected due to host clock skew (${codeMatch ?? 'RequestTimeTooSkewed'}). Check host NTP clock synchronization.${
                serverTime ? ` ServerTime=${this.sanitizeProviderText(serverTime)}.` : ''
              }${safeDetail ? ` ${safeDetail}` : ''}`,
              { serverTime, maxAllowedSkewMs }
            );
          }

          // 5. Auth / Access Denied -> NEVER retry
          if (
            resp.status === 401 ||
            resp.status === 403 ||
            codeMatch === 'AccessDenied' ||
            codeMatch === 'SignatureDoesNotMatch'
          ) {
            throw new MediaStorageSecurityError(
              `R2 authentication/authorization failed (HTTP ${resp.status}, ${codeMatch ?? 'AUTH_ERROR'}): ${safeDetail}`
            );
          }

          // 6. Other client 4xx (except 429 Too Many Requests and 408 Request Timeout) -> NEVER retry
          const isTransientStatus =
            resp.status === 429 ||
            resp.status === 408 ||
            (resp.status >= 500 && resp.status <= 599);
          const transientErr = new MediaStorageTransientError(
            `R2 ${params.method} failed with HTTP ${resp.status}${codeMatch ? ` (${codeMatch})` : ''}: ${safeDetail}`
          );

          if (!isTransientStatus) {
            throw new MediaStorageStructureError(
              `R2 ${params.method} rejected (HTTP ${resp.status}${codeMatch ? ` ${codeMatch}` : ''}): ${safeDetail}`
            );
          }

          if (attempt + 1 >= maxAttempts) {
            throw transientErr;
          }
          lastError = transientErr;
          retryDelayMs = this.computeRetryDelayMs(attempt, retryAfterHeader);
        } else {
          return resp;
        }
      } catch (err: unknown) {
        if (err instanceof MediaStorageTransientError || err instanceof MediaStorageTimeoutError) {
          if (attempt + 1 >= maxAttempts) {
            throw err;
          }
          lastError = err;
          retryDelayMs = retryDelayMs ?? this.computeRetryDelayMs(attempt, null);
        } else if (err instanceof MediaStorageError) {
          throw err;
        } else if (timedOut) {
          const timeoutErr = new MediaStorageTimeoutError(effectiveTimeoutMs);
          if (attempt + 1 >= maxAttempts) {
            throw timeoutErr;
          }
          lastError = timeoutErr;
          retryDelayMs = this.computeRetryDelayMs(attempt, null);
        } else if (params.signal?.aborted) {
          throw new MediaUploadAbortedError('R2 request aborted by caller signal.');
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          const transportErr = new MediaStorageTransientError(
            `R2 network transport error: ${this.sanitizeProviderText(msg)}`
          );
          if (attempt + 1 >= maxAttempts) {
            throw transportErr;
          }
          lastError = transportErr;
          retryDelayMs = this.computeRetryDelayMs(attempt, null);
        }
      } finally {
        clearTimeout(timer);
        if (params.signal) {
          params.signal.removeEventListener('abort', onCallerAbort);
        }
      }

      // Check total retry budget before sleeping
      const remainingBudget = this.retryTotalBudgetMs - (Date.now() - budgetStartMs);
      if (remainingBudget <= 0 || retryDelayMs === null) {
        throw lastError ?? new MediaStorageTransientError('R2 retry budget exhausted.');
      }
      const boundedDelay = Math.min(retryDelayMs, remainingBudget);
      if (boundedDelay > 0) {
        await this.sleepFn(boundedDelay, params.signal);
      }
    }

    throw lastError ?? new MediaStorageTransientError('R2 request retries exhausted.');
  }

  public async put(params: PutMediaObjectParams & { ifNoneMatch?: boolean | undefined }): Promise<PutMediaObjectResult> {
    validateR2ObjectKey(params.objectKey, this.pinnedWorkspaceId);
    const bodyBuf = Buffer.isBuffer(params.body) ? params.body : Buffer.from(params.body);
    if (bodyBuf.byteLength > MAX_R2_SINGLE_PUT_BYTES) {
      throw new MediaUploadSizeExceededError(MAX_R2_SINGLE_PUT_BYTES, bodyBuf.byteLength);
    }
    const digestHex = sha256Hex(bodyBuf);

    const extraSignedHeaders: Record<string, string> = {};
    if (params.ifNoneMatch) {
      extraSignedHeaders['if-none-match'] = '*';
    }
    if (params.metadata) {
      for (const [k, v] of Object.entries(params.metadata)) {
        const lower = k.toLowerCase();
        if (!META_KEY_RE.test(lower)) {
          throw new MediaStorageStructureError(`Invalid R2 metadata key "${k}".`);
        }
        extraSignedHeaders[`x-amz-meta-${lower}`] = String(v).replace(/[\r\n\0]/g, ' ').slice(0, 512);
      }
    }

    const resp = await this.executeSignedRequest({
      method: 'PUT',
      objectKey: params.objectKey,
      payloadSha256: digestHex,
      body: bodyBuf,
      contentLength: bodyBuf.byteLength,
      extraSignedHeaders,
      extraHeaders: {
        'content-type': params.contentType || 'application/octet-stream',
      },
      operation: 'PUT_BUFFER',
      retryable: true,
    });
    await resp.body?.cancel().catch(() => undefined);

    return {
      objectKey: params.objectKey,
      sizeBytes: bodyBuf.byteLength,
      etag: resp.headers.get('etag')?.replace(/"/g, '') || undefined,
    };
  }

  public async get(objectKey: string): Promise<GetMediaObjectResult | null> {
    validateR2ObjectKey(objectKey, this.pinnedWorkspaceId);
    const resp = await this.executeSignedRequest({
      method: 'GET',
      objectKey,
      payloadSha256: sha256Hex(''),
      allow404: true,
    });
    if (resp.status === 404) {
      await resp.body?.cancel().catch(() => undefined);
      return null;
    }
    const arrBuf = await resp.arrayBuffer();
    const buf = Buffer.from(arrBuf);
    return {
      body: buf,
      contentType: resp.headers.get('content-type') || undefined,
      sizeBytes: buf.byteLength,
    };
  }

  public async head(objectKey: string): Promise<HeadMediaObjectResult | null> {
    validateR2ObjectKey(objectKey, this.pinnedWorkspaceId);
    const resp = await this.executeSignedRequest({
      method: 'HEAD',
      objectKey,
      payloadSha256: sha256Hex(''),
      allow404: true,
    });
    await resp.body?.cancel().catch(() => undefined);
    if (resp.status === 404) {
      return null;
    }
    const lenRaw = resp.headers.get('content-length');
    const sizeBytes = lenRaw ? Number(lenRaw) : 0;
    return {
      objectKey,
      sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0,
      contentType: resp.headers.get('content-type') || undefined,
      etag: resp.headers.get('etag')?.replace(/"/g, '') || undefined,
    };
  }

  public async delete(objectKey: string): Promise<boolean> {
    validateR2ObjectKey(objectKey, this.pinnedWorkspaceId);
    const existed = await this.head(objectKey);
    if (!existed) {
      return false;
    }
    const resp = await this.executeSignedRequest({
      method: 'DELETE',
      objectKey,
      payloadSha256: sha256Hex(''),
      allow404: true,
    });
    await resp.body?.cancel().catch(() => undefined);
    return resp.status !== 404;
  }

  public async exists(objectKey: string): Promise<boolean> {
    return (await this.head(objectKey)) !== null;
  }

  public async putStreamToStaging(params: PutStreamToStagingParams): Promise<PutStreamToStagingResult> {
    validateR2ObjectKey(params.stagingKey, this.pinnedWorkspaceId);
    if (!Number.isInteger(params.maxBytes) || params.maxBytes <= 0) {
      throw new MediaStorageStructureError('maxBytes must be a positive integer.');
    }
    if (params.maxBytes > MAX_R2_SINGLE_PUT_BYTES) {
      throw new MediaUploadSizeExceededError(MAX_R2_SINGLE_PUT_BYTES, params.maxBytes);
    }
    if (params.expectedBytes !== undefined) {
      if (!Number.isFinite(params.expectedBytes) || params.expectedBytes < 0) {
        throw new MediaStorageStructureError('expectedBytes cannot be negative.');
      }
      if (params.expectedBytes > params.maxBytes) {
        throw new MediaUploadSizeExceededError(params.maxBytes, params.expectedBytes);
      }
    }

    // Preserve overwrite-prevention semantics matching LocalFilesystemMediaObjectStore
    const alreadyExists = await this.head(params.stagingKey);
    if (alreadyExists) {
      throw new MediaObjectAlreadyExistsError(params.stagingKey);
    }

    if (params.expectedBytes === undefined) {
      // S3/R2 PutObject requires known Content-Length; spool boundedly to scratch disk without buffering RAM
      return this.spoolUnknownLengthStreamAndUpload(params);
    }

    const hash = crypto.createHash('sha256');
    let totalBytes = 0;
    const maxBytes = params.maxBytes;

    const meter = new Transform({
      transform(chunk: Buffer | Uint8Array | string, _enc, cb) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.byteLength;
        if (totalBytes > maxBytes) {
          cb(new MediaUploadSizeExceededError(maxBytes, totalBytes));
          return;
        }
        hash.update(buf);
        cb(null, buf);
      },
    });

    const source = params.stream;
    source.on('error', (srcErr) => {
      if (!meter.destroyed) meter.destroy(srcErr);
    });
    source.pipe(meter);

    try {
      const webBody = Readable.toWeb(meter) as unknown as ReadableStream<Uint8Array>;
      // Single-pass live stream upload is strictly non-retriable (`PUT_STAGED_STREAM`)
      // and guarded conditionally with `if-none-match: *`.
      const resp = await this.executeSignedRequest({
        method: 'PUT',
        objectKey: params.stagingKey,
        payloadSha256: 'UNSIGNED-PAYLOAD',
        body: webBody,
        contentLength: params.expectedBytes,
        extraSignedHeaders: {
          'if-none-match': '*',
        },
        extraHeaders: {
          'content-type': 'application/octet-stream',
        },
        signal: params.signal,
        operation: 'PUT_STAGED_STREAM',
        retryable: false,
      });
      await resp.body?.cancel().catch(() => undefined);

      if (totalBytes !== params.expectedBytes) {
        await this.delete(params.stagingKey).catch(() => undefined);
        throw new MediaUploadSizeMismatchError(params.expectedBytes, totalBytes);
      }

      return {
        stagingKey: params.stagingKey,
        sizeBytes: totalBytes,
        sha256Hex: hash.digest('hex'),
      };
    } catch (err: unknown) {
      source.unpipe(meter);
      if (!meter.destroyed) meter.destroy();
      if (!(err instanceof MediaObjectAlreadyExistsError)) {
        await this.delete(params.stagingKey).catch(() => undefined);
      }
      if (err instanceof MediaStorageError) throw err;
      if (params.signal?.aborted) {
        throw new MediaUploadAbortedError('Staging stream aborted.');
      }
      throw new MediaStorageTransientError(
        `R2 staging upload failed: ${this.sanitizeProviderText(err instanceof Error ? err.message : String(err))}`
      );
    }
  }

  private async spoolUnknownLengthStreamAndUpload(
    params: PutStreamToStagingParams
  ): Promise<PutStreamToStagingResult> {
    await fs.mkdir(this.scratchWorkspace.scratchRootDir, { recursive: true, mode: 0o700 });
    const spoolDir = await fs.mkdtemp(path.join(this.scratchWorkspace.scratchRootDir, 'spool_'));
    const spoolFile = path.join(spoolDir, 'upload.part');
    const hash = crypto.createHash('sha256');
    let totalBytes = 0;

    try {
      const meter = new Transform({
        transform(chunk: Buffer | Uint8Array | string, _enc, cb) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.byteLength;
          if (totalBytes > params.maxBytes) {
            cb(new MediaUploadSizeExceededError(params.maxBytes, totalBytes));
            return;
          }
          hash.update(buf);
          cb(null, buf);
        },
      });
      const ws = fsSync.createWriteStream(spoolFile, { flags: 'wx', mode: 0o600 });
      const { pipeline } = await import('node:stream/promises');
      await pipeline(params.stream, meter, ws, { signal: params.signal });

      const digestHex = hash.digest('hex');
      const resp = await this.executeSignedRequest({
        method: 'PUT',
        objectKey: params.stagingKey,
        payloadSha256: digestHex,
        bodyFactory: () =>
          Readable.toWeb(fsSync.createReadStream(spoolFile)) as unknown as ReadableStream<Uint8Array>,
        contentLength: totalBytes,
        extraSignedHeaders: {
          'if-none-match': '*',
        },
        extraHeaders: { 'content-type': 'application/octet-stream' },
        signal: params.signal,
        operation: 'PUT_STAGED_SPOOL',
        retryable: true,
      });
      await resp.body?.cancel().catch(() => undefined);

      return {
        stagingKey: params.stagingKey,
        sizeBytes: totalBytes,
        sha256Hex: digestHex,
      };
    } finally {
      await fs.rm(spoolDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  public async commitStagedObject(params: CommitStagedObjectParams): Promise<CommitStagedObjectResult> {
    const stagingSegs = validateR2ObjectKey(params.stagingKey, this.pinnedWorkspaceId);
    const storageSegs = validateR2ObjectKey(params.storageKey, this.pinnedWorkspaceId);
    if (stagingSegs[1] !== storageSegs[1]) {
      throw new MediaStorageSecurityError(
        `Cross-workspace staging promotion denied ("${params.stagingKey}" -> "${params.storageKey}").`
      );
    }

    const stagingHead = await this.head(params.stagingKey);
    if (!stagingHead) {
      throw new MediaStorageError(
        `Staged object "${params.stagingKey}" does not exist for commit.`,
        'NOT_FOUND',
        false
      );
    }
    if (params.expectedSizeBytes !== undefined && stagingHead.sizeBytes !== params.expectedSizeBytes) {
      throw new MediaUploadSizeMismatchError(params.expectedSizeBytes, stagingHead.sizeBytes);
    }

    const existingDest = await this.head(params.storageKey);
    if (existingDest) {
      throw new MediaObjectAlreadyExistsError(params.storageKey);
    }

    // Conditional CopyObject enforces server-side atomic creation via `if-none-match: *`.
    // Unsupported conditional semantics (HTTP 501 / InvalidHeader) fail closed as R2ConditionalUnsupportedError.
    const copySource = encodeS3UriPath(`${this.bucket}/${this.toPhysicalKey(params.stagingKey)}`);
    const copyResp = await this.executeSignedRequest({
      method: 'PUT',
      objectKey: params.storageKey,
      payloadSha256: sha256Hex(''),
      extraSignedHeaders: {
        'x-amz-copy-source': copySource,
        'x-amz-metadata-directive': 'REPLACE',
        'if-none-match': '*',
      },
      extraHeaders: {
        'content-type': params.contentType || 'application/octet-stream',
      },
      operation: 'COPY_COMMIT',
      retryable: true,
    });
    const copyBody = await copyResp.text().catch(() => '');
    const copyErrCode = extractXmlTag(copyBody, 'Code');
    if (copyErrCode && /<Error>/i.test(copyBody)) {
      const msg = extractXmlTag(copyBody, 'Message') ?? copyErrCode;
      if (copyErrCode === 'PreconditionFailed' || copyErrCode === 'ConditionalRequestConflict') {
        throw new MediaObjectAlreadyExistsError(params.storageKey);
      }
      throw new MediaStorageTransientError(`R2 CopyObject failed (${copyErrCode}): ${this.sanitizeProviderText(msg)}`);
    }

    const verifiedDest = await this.head(params.storageKey);
    if (!verifiedDest) {
      throw new MediaStorageTransientError(
        `Committed R2 object "${params.storageKey}" missing immediately after copy.`
      );
    }

    // Best-effort delete of promoted staging key (reconciler cleans if delete fails transiently)
    await this.delete(params.stagingKey).catch(() => undefined);

    return {
      storageKey: params.storageKey,
      sizeBytes: verifiedDest.sizeBytes,
      etag: verifiedDest.etag,
    };
  }

  public async getStream(params: GetMediaObjectStreamParams): Promise<GetMediaObjectStreamResult | null> {
    validateR2ObjectKey(params.objectKey, this.pinnedWorkspaceId);
    if (params.range) {
      if (!Number.isInteger(params.range.start) || params.range.start < 0) {
        throw new MediaStorageRangeError('Byte range start must be a non-negative integer.');
      }
      if (
        params.range.end !== undefined &&
        (!Number.isInteger(params.range.end) || params.range.end < params.range.start)
      ) {
        throw new MediaStorageRangeError('Byte range end must be >= start.');
      }
    }

    const rangeHeader = params.range
      ? `bytes=${params.range.start}-${params.range.end !== undefined ? params.range.end : ''}`
      : undefined;

    const resp = await this.executeSignedRequest({
      method: 'GET',
      objectKey: params.objectKey,
      payloadSha256: sha256Hex(''),
      extraHeaders: rangeHeader ? { range: rangeHeader } : undefined,
      signal: params.signal,
      allow404: true,
      allow416: Boolean(rangeHeader),
    });

    if (resp.status === 404) {
      await resp.body?.cancel().catch(() => undefined);
      return null;
    }
    if (resp.status === 416) {
      await resp.body?.cancel().catch(() => undefined);
      throw new MediaStorageRangeError(
        `Requested byte range "${rangeHeader}" is unsatisfiable for "${params.objectKey}".`
      );
    }
    if (!resp.body) {
      throw new MediaStorageTransientError(`R2 returned empty body stream for "${params.objectKey}".`);
    }

    const contentLengthRaw = resp.headers.get('content-length');
    const parsedLength = contentLengthRaw ? Number(contentLengthRaw) : 0;
    const rangeParsed = parseContentRangeHeader(resp.headers.get('content-range'), parsedLength);
    const rangeApplied = resp.status === 206 && Boolean(params.range);

    const nodeStream = Readable.fromWeb(resp.body as any);
    if (params.signal) {
      const onAbort = () => {
        nodeStream.destroy(new MediaUploadAbortedError('Download stream aborted by caller.'));
      };
      params.signal.addEventListener('abort', onAbort, { once: true });
      nodeStream.once('close', () => params.signal?.removeEventListener('abort', onAbort));
    }

    const sizeBytes = Number.isFinite(parsedLength) && parsedLength >= 0 ? parsedLength : 0;
    const totalSizeBytes = rangeParsed ? rangeParsed.total : sizeBytes;
    const startOffset = rangeParsed ? rangeParsed.start : (params.range?.start ?? 0);
    const endOffset = rangeParsed
      ? rangeParsed.end
      : Math.max(startOffset, totalSizeBytes - 1);

    return {
      stream: nodeStream,
      sizeBytes,
      totalSizeBytes,
      rangeApplied,
      startOffset,
      endOffset,
      contentType: resp.headers.get('content-type') || undefined,
    };
  }

  public async readHeaderSlice(objectKey: string, maxBytes = 4096): Promise<Buffer | null> {
    validateR2ObjectKey(objectKey, this.pinnedWorkspaceId);
    const bounded = Math.max(1, Math.min(1_048_576, Math.floor(maxBytes)));
    try {
      const streamRes = await this.getStream({
        objectKey,
        range: { start: 0, end: bounded - 1 },
      });
      if (!streamRes) return null;
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const c of streamRes.stream) {
        const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
        const remaining = bounded - total;
        if (remaining <= 0) break;
        const slice = b.byteLength > remaining ? b.subarray(0, remaining) : b;
        chunks.push(slice);
        total += slice.byteLength;
        if (total >= bounded) {
          streamRes.stream.destroy();
          break;
        }
      }
      return Buffer.concat(chunks);
    } catch (err) {
      if (err instanceof MediaStorageRangeError) {
        return Buffer.alloc(0);
      }
      throw err;
    }
  }

  public async withLocalScratchCopy<T>(
    objectKey: string,
    options: LocalScratchCopyOptions,
    callback: (context: LocalScratchCopyContext) => Promise<T>
  ): Promise<T> {
    validateR2ObjectKey(objectKey, this.pinnedWorkspaceId);
    return this.scratchWorkspace.withStreamedScratchFile({
      objectKey,
      options,
      openStream: async (signal) => {
        const res = await this.getStream({ objectKey, signal });
        if (!res) {
          throw new MediaStorageError(`R2 object "${objectKey}" not found.`, 'NOT_FOUND', false);
        }
        return {
          stream: res.stream,
          knownSizeBytes: res.totalSizeBytes > 0 ? res.totalSizeBytes : undefined,
        };
      },
      callback,
    });
  }

  public async listByPrefix(prefix: string): Promise<ListedMediaObject[]> {
    const cleanSegments = validateR2ListPrefix(prefix, this.pinnedWorkspaceId);
    const logicalPrefix = cleanSegments.join('/') + '/';
    const physicalPrefix = this.toPhysicalKey(logicalPrefix);

    const results: ListedMediaObject[] = [];
    let continuationToken: string | undefined;
    const seenTokens = new Set<string>();

    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const queryParams: Record<string, string> = {
        'list-type': '2',
        'max-keys': '1000',
        prefix: physicalPrefix,
      };
      if (continuationToken) {
        queryParams['continuation-token'] = continuationToken;
      }

      const resp = await this.executeSignedRequest({
        method: 'GET',
        queryParams,
        payloadSha256: sha256Hex(''),
        operation: 'LIST',
        retryable: true,
      });
      const xmlText = await resp.text();
      if (Buffer.byteLength(xmlText, 'utf8') > MAX_XML_RESPONSE_BYTES) {
        throw new MediaStorageTransientError('R2 ListObjectsV2 XML response exceeded 2MB cap.');
      }

      const parsed = parseListObjectsV2Xml(xmlText);
      for (const entry of parsed.entries) {
        const logicalKey = this.fromPhysicalKey(entry.key);
        if (!logicalKey) continue;
        results.push({
          objectKey: logicalKey,
          sizeBytes: entry.sizeBytes,
          mtimeMs: entry.mtimeMs,
        });
      }

      if (!parsed.isTruncated || !parsed.nextContinuationToken) {
        break;
      }
      if (seenTokens.has(parsed.nextContinuationToken)) {
        throw new MediaStorageTransientError('R2 ListObjectsV2 pagination returned repeating continuation token.');
      }
      seenTokens.add(parsed.nextContinuationToken);
      continuationToken = parsed.nextContinuationToken;
    }

    return results;
  }

  /**
   * Optional bounded read-only R2 readiness probe (`GET /{bucket}?list-type=2&max-keys=1`).
   * Never executes network requests unless `options.probeNetwork === true`, and never exposes credentials.
   */
  public async checkReadiness(options?: {
    probeNetwork?: boolean | undefined;
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<R2ReadinessCheckResult> {
    if (options?.probeNetwork !== true) {
      return {
        state: 'CONFIGURED_UNVERIFIED',
        probeExecuted: false,
        endpointOrigin: this.endpointUrl,
        bucket: this.bucket,
        region: this.region,
        keyPrefix: this.keyPrefix,
        detail: 'R2 credentials configured locally; network readiness probe not enabled.',
      };
    }

    const startMs = Date.now();
    const probePrefix = this.keyPrefix ? `${this.keyPrefix}/__readiness_probe__` : '__readiness_probe__';
    try {
      const resp = await this.executeSignedRequest({
        method: 'GET',
        queryParams: {
          'list-type': '2',
          'max-keys': '1',
          prefix: probePrefix,
        },
        payloadSha256: sha256Hex(''),
        operation: 'READINESS_PROBE',
        retryable: false,
        timeoutMsOverride: Math.max(200, Math.min(10_000, options?.timeoutMs ?? 3_000)),
        signal: options?.signal,
      });
      await resp.body?.cancel().catch(() => undefined);
      return {
        state: 'REACHABLE',
        probeExecuted: true,
        endpointOrigin: this.endpointUrl,
        bucket: this.bucket,
        region: this.region,
        keyPrefix: this.keyPrefix,
        latencyMs: Math.max(0, Date.now() - startMs),
      };
    } catch (err: unknown) {
      const latencyMs = Math.max(0, Date.now() - startMs);
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeDetail = this.sanitizeProviderText(rawMsg);
      if (err instanceof R2ClockSkewError) {
        return {
          state: 'CLOCK_SKEWED',
          probeExecuted: true,
          endpointOrigin: this.endpointUrl,
          bucket: this.bucket,
          region: this.region,
          keyPrefix: this.keyPrefix,
          latencyMs,
          detail: safeDetail,
        };
      }
      if (err instanceof MediaStorageSecurityError) {
        return {
          state: 'AUTH_ERROR',
          probeExecuted: true,
          endpointOrigin: this.endpointUrl,
          bucket: this.bucket,
          region: this.region,
          keyPrefix: this.keyPrefix,
          latencyMs,
          detail: safeDetail,
        };
      }
      return {
        state: 'UNAVAILABLE',
        probeExecuted: true,
        endpointOrigin: this.endpointUrl,
        bucket: this.bucket,
        region: this.region,
        keyPrefix: this.keyPrefix,
        latencyMs,
        detail: safeDetail,
      };
    }
  }

  /**
   * Uploads a completed, verified system SQLite backup artifact under `_system/db-backups/{namespace}/{fileName}`
   * without overwriting existing objects (`If-None-Match: *`) and verifies uploaded size/metadata via HEAD.
   * Strictly blocked on workspace-pinned stores so tenant media authorization never crosses into system backups.
   */
  public async putSystemBackupArtifact(params: {
    backupKey: string;
    filePath: string;
    expectedSizeBytes: number;
    expectedSha256Hex: string;
    contentType?: string | undefined;
    metadata?: Record<string, string> | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<{ backupKey: string; sizeBytes: number; etag?: string | undefined; verified: boolean }> {
    if (this.pinnedWorkspaceId) {
      throw new MediaStorageSecurityError(
        `Tenant-pinned R2 store ("${this.pinnedWorkspaceId}") is forbidden from accessing system backup namespaces.`
      );
    }

    const cleanKey = params.backupKey?.trim();
    if (
      !cleanKey ||
      cleanKey.includes('\0') ||
      cleanKey.includes('\\') ||
      cleanKey.includes('%') ||
      cleanKey.includes('..') ||
      !/^_system\/db-backups\/[a-z0-9_-]{1,64}\/[a-zA-Z0-9._-]+$/.test(cleanKey)
    ) {
      throw new MediaStorageSecurityError(
        `System backup key "${params.backupKey}" must match "_system/db-backups/{namespace}/{filename}".`
      );
    }

    const st = await fs.stat(params.filePath);
    if (!st.isFile() || st.size !== params.expectedSizeBytes) {
      throw new MediaUploadSizeMismatchError(params.expectedSizeBytes, st.size);
    }
    if (st.size > MAX_R2_SINGLE_PUT_BYTES) {
      throw new MediaUploadSizeExceededError(MAX_R2_SINGLE_PUT_BYTES, st.size);
    }

    const extraSignedHeaders: Record<string, string> = {
      'if-none-match': '*',
      'x-amz-meta-sha256': params.expectedSha256Hex,
      'x-amz-meta-size-bytes': String(params.expectedSizeBytes),
    };
    if (params.metadata) {
      for (const [k, v] of Object.entries(params.metadata)) {
        const lower = k.toLowerCase();
        if (!META_KEY_RE.test(lower)) {
          throw new MediaStorageStructureError(`Invalid R2 backup metadata key "${k}".`);
        }
        extraSignedHeaders[`x-amz-meta-${lower}`] = String(v).replace(/[\r\n\0]/g, ' ').slice(0, 256);
      }
    }

    const putResp = await this.executeSignedRequest({
      method: 'PUT',
      objectKey: cleanKey,
      payloadSha256: params.expectedSha256Hex,
      bodyFactory: () =>
        Readable.toWeb(fsSync.createReadStream(params.filePath)) as unknown as ReadableStream<Uint8Array>,
      contentLength: params.expectedSizeBytes,
      extraSignedHeaders,
      extraHeaders: {
        'content-type': params.contentType || 'application/octet-stream',
      },
      signal: params.signal,
      operation: 'PUT_STAGED_SPOOL',
      retryable: true,
    });
    const etag = putResp.headers.get('etag')?.replace(/"/g, '') || undefined;
    await putResp.body?.cancel().catch(() => undefined);

    // Post-upload HEAD verification of stored object size before confirming durability
    const headResp = await this.executeSignedRequest({
      method: 'HEAD',
      objectKey: cleanKey,
      payloadSha256: sha256Hex(''),
      allow404: true,
      signal: params.signal,
      operation: 'HEAD',
      retryable: true,
    });
    await headResp.body?.cancel().catch(() => undefined);
    if (headResp.status === 404) {
      throw new MediaStorageTransientError(
        `Uploaded system backup "${cleanKey}" missing during post-upload HEAD verification.`
      );
    }
    const remoteSize = Number(headResp.headers.get('content-length') ?? -1);
    if (!Number.isFinite(remoteSize) || remoteSize !== params.expectedSizeBytes) {
      throw new MediaUploadSizeMismatchError(params.expectedSizeBytes, remoteSize);
    }

    return {
      backupKey: cleanKey,
      sizeBytes: remoteSize,
      etag: headResp.headers.get('etag')?.replace(/"/g, '') || etag,
      verified: true,
    };
  }

  /**
   * Lists eligible operator system backup objects under `_system/db-backups/`.
   * Enforces strict `_system/db-backups/` boundaries, blocks tenant-pinned stores,
   * and reuses R2 ListObjectsV2 pagination, XML size cap, retries, and secret sanitization.
   */
  public async listSystemBackupArtifacts(options?: {
    namespace?: string | undefined;
    prefix?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<ListedSystemBackupArtifact[]> {
    const { logicalPrefix } = validateSystemBackupPrefix(
      { namespace: options?.namespace, prefix: options?.prefix },
      this.pinnedWorkspaceId
    );
    const physicalPrefix = this.toPhysicalKey(logicalPrefix);

    const results: ListedSystemBackupArtifact[] = [];
    let continuationToken: string | undefined;
    const seenTokens = new Set<string>();
    let truncatedAtCap = false;

    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const queryParams: Record<string, string> = {
        'list-type': '2',
        'max-keys': '1000',
        prefix: physicalPrefix,
      };
      if (continuationToken) {
        queryParams['continuation-token'] = continuationToken;
      }

      const resp = await this.executeSignedRequest({
        method: 'GET',
        queryParams,
        payloadSha256: sha256Hex(''),
        signal: options?.signal,
        operation: 'LIST',
        retryable: true,
      });
      const xmlText = await resp.text();
      if (Buffer.byteLength(xmlText, 'utf8') > MAX_XML_RESPONSE_BYTES) {
        throw new MediaStorageTransientError('R2 ListObjectsV2 XML response exceeded 2MB cap.');
      }

      const parsed = parseListObjectsV2Xml(xmlText);
      for (const entry of parsed.entries) {
        const logicalKey = this.fromPhysicalKey(entry.key);
        if (!logicalKey || !logicalKey.startsWith('_system/db-backups/')) continue;
        // Skip directory placeholder entries ending cleanly with '/'
        if (logicalKey.endsWith('/')) continue;
        try {
          const validated = validateSystemBackupKey(logicalKey);
          results.push({
            objectKey: validated.objectKey,
            namespace: validated.namespace,
            fileName: validated.fileName,
            kind: validated.kind,
            sizeBytes: entry.sizeBytes,
            mtimeMs: entry.mtimeMs,
          });
        } catch {
          // Ignore non-backup objects or unexpected extensions during listing without exposing unvalidated paths
        }
      }

      if (!parsed.isTruncated || !parsed.nextContinuationToken) {
        truncatedAtCap = false;
        break;
      }
      if (page === MAX_LIST_PAGES - 1) {
        truncatedAtCap = true;
        break;
      }
      if (seenTokens.has(parsed.nextContinuationToken)) {
        throw new MediaStorageTransientError('R2 ListObjectsV2 pagination returned repeating continuation token.');
      }
      seenTokens.add(parsed.nextContinuationToken);
      continuationToken = parsed.nextContinuationToken;
    }

    if (truncatedAtCap) {
      throw new MediaStorageTransientError(
        `R2 system backup discovery exceeded MAX_LIST_PAGES (${MAX_LIST_PAGES}); narrow the query with an explicit namespace.`
      );
    }

    results.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return results;
  }

  /**
   * Streams an operator system backup artifact (`_system/db-backups/{ns}/{fileName}`) directly to `destFilePath`
   * using existing SigV4 signing, retry/backoff, bounded byte checks, non-overwriting file creation (`flags: 'wx'`),
   * and secret-sanitized error handling. Returns `null` if the object is not found (HTTP 404).
   */
  public async getSystemBackupArtifact(params: {
    backupKey: string;
    destFilePath: string;
    maxBytes?: number | undefined;
    expectedSizeBytes?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<RetrievedSystemBackupArtifact | null> {
    const validatedKey = validateSystemBackupKey(params.backupKey, this.pinnedWorkspaceId);
    const resolvedDest = path.resolve(params.destFilePath);
    if (!params.destFilePath || !params.destFilePath.trim()) {
      throw new MediaStorageSecurityError('Destination file path for system backup retrieval cannot be empty.');
    }

    const defaultCap =
      validatedKey.kind === 'metadata'
        ? DEFAULT_MAX_SYSTEM_METADATA_BYTES
        : DEFAULT_MAX_SYSTEM_BACKUP_BYTES;
    const maxBytes = params.maxBytes ?? defaultCap;
    if (!Number.isInteger(maxBytes) || maxBytes <= 0 || maxBytes > MAX_R2_SINGLE_PUT_BYTES) {
      throw new MediaStorageStructureError(
        `System backup retrieval maxBytes must be a positive integer <= ${MAX_R2_SINGLE_PUT_BYTES}.`
      );
    }
    if (params.expectedSizeBytes !== undefined) {
      if (!Number.isFinite(params.expectedSizeBytes) || params.expectedSizeBytes < 0) {
        throw new MediaStorageStructureError('expectedSizeBytes cannot be negative.');
      }
      if (params.expectedSizeBytes > maxBytes) {
        throw new MediaUploadSizeExceededError(maxBytes, params.expectedSizeBytes);
      }
    }

    if (fsSync.existsSync(resolvedDest)) {
      throw new MediaObjectAlreadyExistsError(resolvedDest);
    }

    const resp = await this.executeSignedRequest({
      method: 'GET',
      objectKey: validatedKey.objectKey,
      payloadSha256: sha256Hex(''),
      allow404: true,
      signal: params.signal,
      operation: 'GET_STREAM',
      retryable: true,
    });

    if (resp.status === 404) {
      await resp.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!resp.body) {
      throw new MediaStorageTransientError(
        `R2 returned empty body stream for system backup "${validatedKey.objectKey}".`
      );
    }

    const contentType = resp.headers.get('content-type') || undefined;
    const etag = resp.headers.get('etag')?.replace(/"/g, '') || undefined;
    const contentLengthRaw = resp.headers.get('content-length');
    let declaredLength: number | undefined;
    if (contentLengthRaw !== null) {
      const parsedLen = Number(contentLengthRaw);
      if (!Number.isFinite(parsedLen) || parsedLen < 0) {
        await resp.body.cancel().catch(() => undefined);
        throw new MediaStorageTransientError(
          `R2 returned invalid Content-Length "${contentLengthRaw}" for "${validatedKey.objectKey}".`
        );
      }
      if (parsedLen > maxBytes) {
        await resp.body.cancel().catch(() => undefined);
        throw new MediaUploadSizeExceededError(maxBytes, parsedLen);
      }
      if (params.expectedSizeBytes !== undefined && parsedLen !== params.expectedSizeBytes) {
        await resp.body.cancel().catch(() => undefined);
        throw new MediaUploadSizeMismatchError(params.expectedSizeBytes, parsedLen);
      }
      declaredLength = parsedLen;
    }

    const destDir = path.dirname(resolvedDest);
    await fs.mkdir(destDir, { recursive: true });
    const tmpPath = path.join(
      destDir,
      `.${path.basename(resolvedDest)}.download-${crypto.randomBytes(4).toString('hex')}.tmp`
    );

    const hash = crypto.createHash('sha256');
    let totalBytes = 0;

    try {
      const nodeStream = Readable.fromWeb(resp.body as any);
      const meter = new Transform({
        transform(chunk: Buffer | Uint8Array | string, _enc, cb) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.byteLength;
          if (totalBytes > maxBytes) {
            cb(new MediaUploadSizeExceededError(maxBytes, totalBytes));
            return;
          }
          hash.update(buf);
          cb(null, buf);
        },
      });
      const ws = fsSync.createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 });
      await pipeline(nodeStream, meter, ws, { signal: params.signal });

      if (declaredLength !== undefined && totalBytes !== declaredLength) {
        throw new MediaUploadSizeMismatchError(declaredLength, totalBytes);
      }
      if (params.expectedSizeBytes !== undefined && totalBytes !== params.expectedSizeBytes) {
        throw new MediaUploadSizeMismatchError(params.expectedSizeBytes, totalBytes);
      }

      try {
        await fs.link(tmpPath, resolvedDest);
      } catch (linkErr: any) {
        if (linkErr?.code === 'EEXIST') {
          throw new MediaObjectAlreadyExistsError(resolvedDest);
        }
        throw linkErr;
      }
      await fs.unlink(tmpPath).catch(() => undefined);

      return {
        backupKey: validatedKey.objectKey,
        destFilePath: resolvedDest,
        sizeBytes: totalBytes,
        sha256Hex: hash.digest('hex'),
        contentType,
        etag,
      };
    } catch (err: unknown) {
      await fs.unlink(tmpPath).catch(() => undefined);
      if (err instanceof MediaStorageError) {
        throw err;
      }
      if (params.signal?.aborted) {
        throw new MediaUploadAbortedError('System backup download aborted by caller signal.');
      }
      throw new MediaStorageTransientError(
        `Failed downloading system backup "${validatedKey.objectKey}": ${this.sanitizeProviderText(
          err instanceof Error ? err.message : String(err)
        )}`
      );
    }
  }
}
