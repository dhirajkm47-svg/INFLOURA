import type { Readable } from 'node:stream';
import type {
  GetMediaObjectResult,
  HeadMediaObjectResult,
  IMediaObjectStore,
  PutMediaObjectParams,
  PutMediaObjectResult,
} from './object-store.interface.js';

export type {
  GetMediaObjectResult,
  HeadMediaObjectResult,
  IMediaObjectStore,
  PutMediaObjectParams,
  PutMediaObjectResult,
};

export class MediaStorageError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'SECURITY_VIOLATION'
      | 'INVALID_STRUCTURE'
      | 'TRANSIENT_IO'
      | 'ALREADY_EXISTS'
      | 'SIZE_EXCEEDED'
      | 'SIZE_MISMATCH'
      | 'ABORTED'
      | 'RANGE_INVALID'
      | 'NOT_FOUND'
      | 'TIMEOUT'
      | 'INSUFFICIENT_DISK_SPACE',
    public readonly retryable: boolean
  ) {
    super(message);
    this.name = 'MediaStorageError';
  }
}

export class MediaStorageSecurityError extends MediaStorageError {
  constructor(message: string) {
    super(message, 'SECURITY_VIOLATION', false);
    this.name = 'MediaStorageSecurityError';
  }
}

export class MediaStorageStructureError extends MediaStorageError {
  constructor(message: string) {
    super(message, 'INVALID_STRUCTURE', false);
    this.name = 'MediaStorageStructureError';
  }
}

export class MediaStorageTransientError extends MediaStorageError {
  constructor(message: string) {
    super(message, 'TRANSIENT_IO', true);
    this.name = 'MediaStorageTransientError';
  }
}

export class MediaObjectAlreadyExistsError extends MediaStorageError {
  constructor(objectKey: string) {
    super(`Object already exists at key "${objectKey}"; overwrite is forbidden.`, 'ALREADY_EXISTS', false);
    this.name = 'MediaObjectAlreadyExistsError';
  }
}

export class MediaUploadSizeExceededError extends MediaStorageError {
  constructor(maxBytes: number, observedBytes: number) {
    super(
      `Upload stream exceeded maximum allowed limit of ${maxBytes} bytes (observed ${observedBytes} bytes).`,
      'SIZE_EXCEEDED',
      false
    );
    this.name = 'MediaUploadSizeExceededError';
  }
}

export class MediaUploadSizeMismatchError extends MediaStorageError {
  constructor(expectedBytes: number, actualBytes: number) {
    super(
      `Uploaded byte count (${actualBytes}) does not match declared expectedSizeBytes (${expectedBytes}).`,
      'SIZE_MISMATCH',
      false
    );
    this.name = 'MediaUploadSizeMismatchError';
  }
}

export class MediaUploadAbortedError extends MediaStorageError {
  constructor(message = 'Upload stream was aborted before completion.') {
    super(message, 'ABORTED', false);
    this.name = 'MediaUploadAbortedError';
  }
}

export class MediaStorageRangeError extends MediaStorageError {
  constructor(message: string) {
    super(message, 'RANGE_INVALID', false);
    this.name = 'MediaStorageRangeError';
  }
}

export class MediaStorageTimeoutError extends MediaStorageError {
  constructor(timeoutMs: number, message?: string) {
    super(message ?? `Media storage operation timed out after ${timeoutMs}ms.`, 'TIMEOUT', true);
    this.name = 'MediaStorageTimeoutError';
  }
}

export class MediaStorageInsufficientDiskSpaceError extends MediaStorageError {
  constructor(availableBytes: number, requiredBytes: number) {
    super(
      `Insufficient scratch disk space (available=${availableBytes} bytes, required>=${requiredBytes} bytes).`,
      'INSUFFICIENT_DISK_SPACE',
      true
    );
    this.name = 'MediaStorageInsufficientDiskSpaceError';
  }
}

export interface PutStreamToStagingParams {
  stagingKey: string;
  stream: Readable;
  maxBytes: number;
  expectedBytes?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface PutStreamToStagingResult {
  stagingKey: string;
  sizeBytes: number;
  sha256Hex: string;
}

export interface CommitStagedObjectParams {
  stagingKey: string;
  storageKey: string;
  contentType: string;
  expectedSizeBytes?: number | undefined;
}

export interface CommitStagedObjectResult {
  storageKey: string;
  sizeBytes: number;
  etag?: string | undefined;
}

export interface GetMediaObjectStreamParams {
  objectKey: string;
  range?: { start: number; end?: number | undefined } | undefined;
  signal?: AbortSignal | undefined;
}

export interface GetMediaObjectStreamResult {
  stream: Readable;
  sizeBytes: number;
  totalSizeBytes: number;
  rangeApplied: boolean;
  startOffset: number;
  endOffset: number;
  contentType?: string | undefined;
}

export interface ListedMediaObject {
  objectKey: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface LocalScratchCopyOptions {
  /** Trusted owning workspace identifier; object keys outside this workspace are rejected. */
  workspaceId: string;
  /** Mandatory upper bound in bytes enforced during preflight and streaming materialization. */
  maxBytes: number;
  /** Optional known object size in bytes; enforces exact byte verification when set. */
  expectedBytes?: number | undefined;
  /** Optional caller abort signal propagated to downloads and fast-path operations. */
  signal?: AbortSignal | undefined;
  /** Optional operation timeout (ms) bounding scratch download + callback lifecycle. */
  timeoutMs?: number | undefined;
  /** Optional safe file extension (e.g., ".mp4", ".png") for the temporary file name. */
  fileExtension?: string | undefined;
}

export interface LocalScratchCopyContext {
  /** Containment-safe local filesystem path valid strictly during the callback execution. */
  readonly filePath: string;
  /** Canonical storage object key being accessed. */
  readonly objectKey: string;
  /** Verified physical byte size available at `filePath`. */
  readonly sizeBytes: number;
  /** True when zero-copy direct local store access was used cleanly; false when materialized into scratch. */
  readonly isDirectLocalFastPath: boolean;
  /** Cancellation signal linked to caller abort and scratch operation timeout. */
  readonly signal: AbortSignal;
}

export interface IStreamingMediaObjectStore extends IMediaObjectStore {
  putStreamToStaging(params: PutStreamToStagingParams): Promise<PutStreamToStagingResult>;
  commitStagedObject(params: CommitStagedObjectParams): Promise<CommitStagedObjectResult>;
  getStream(params: GetMediaObjectStreamParams): Promise<GetMediaObjectStreamResult | null>;
  readHeaderSlice(objectKey: string, maxBytes?: number): Promise<Buffer | null>;
  withLocalScratchCopy<T>(
    objectKey: string,
    options: LocalScratchCopyOptions,
    callback: (context: LocalScratchCopyContext) => Promise<T>
  ): Promise<T>;
  /**
   * @deprecated Internal local-store helper only; media processing services must use `withLocalScratchCopy`.
   */
  resolveContainmentSafePath?(objectKey: string): Promise<string>;
}

export interface IReconcilableMediaObjectStore extends IStreamingMediaObjectStore {
  listByPrefix(prefix: string): Promise<ListedMediaObject[]>;
}
