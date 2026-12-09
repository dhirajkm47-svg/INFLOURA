import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type {
  CommitStagedObjectParams,
  CommitStagedObjectResult,
  GetMediaObjectResult,
  GetMediaObjectStreamParams,
  GetMediaObjectStreamResult,
  HeadMediaObjectResult,
  IReconcilableMediaObjectStore,
  ListedMediaObject,
  LocalScratchCopyContext,
  LocalScratchCopyOptions,
  PutMediaObjectParams,
  PutMediaObjectResult,
  PutStreamToStagingParams,
  PutStreamToStagingResult,
} from './streaming-object-store.interface.js';
import {
  MediaObjectAlreadyExistsError,
  MediaStorageError,
  MediaStorageRangeError,
  MediaStorageSecurityError,
  MediaStorageStructureError,
  MediaStorageTransientError,
  MediaUploadAbortedError,
  MediaUploadSizeExceededError,
  MediaUploadSizeMismatchError,
} from './streaming-object-store.interface.js';
import {
  assertObjectKeyWorkspaceScope,
  runWithAbortAndTimeout,
  validateScratchCopyOptions,
} from './scratch-workspace.js';

export const DEFAULT_SOURCE_MEDIA_STORAGE_DIR = path.resolve('./.infloura/storage/assets');

const SAFE_OBJECT_KEY_SEGMENT_REGEX = /^[a-zA-Z0-9._-]+$/;
const TRANSIENT_FS_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EIO', 'EMFILE', 'EROFS', 'EAGAIN']);

export interface LocalFilesystemMediaObjectStoreOptions {
  rootDir?: string | undefined;
  /**
   * Optional test seam wrapping rename calls during staging -> committed promotion.
   */
  renameFn?: ((oldPath: string, newPath: string) => Promise<void>) | undefined;
  /**
   * Optional test seam wrapping unlink calls inside delete().
   */
  unlinkFn?: ((filePath: string) => Promise<void>) | undefined;
}

function classifyFsError(err: any, operation: string, keyForMessage: string): MediaStorageError {
  const code = err?.code;
  if (code === 'ENOTDIR') {
    return new MediaStorageStructureError(
      `Invalid directory structure encountered during ${operation} for key "${keyForMessage}" (ENOTDIR).`
    );
  }
  if (code === 'ELOOP') {
    return new MediaStorageSecurityError(
      `Symbolic link loop blocked during ${operation} for key "${keyForMessage}".`
    );
  }
  if (TRANSIENT_FS_ERROR_CODES.has(code)) {
    return new MediaStorageTransientError(
      `Transient filesystem error (${code}) during ${operation} for key "${keyForMessage}".`
    );
  }
  return new MediaStorageTransientError(
    `Unexpected filesystem error (${code || 'UNKNOWN'}) during ${operation} for key "${keyForMessage}".`
  );
}

function normalizeAndValidateKey(rawKey: string): string[] {
  if (typeof rawKey !== 'string' || rawKey.length === 0) {
    throw new MediaStorageSecurityError('Object key cannot be empty.');
  }
  if (rawKey.includes('\0') || rawKey.includes('\\')) {
    throw new MediaStorageSecurityError(`Object key "${rawKey}" contains prohibited backslash or NUL bytes.`);
  }
  if (rawKey.startsWith('/') || rawKey.endsWith('/') || rawKey.includes('//')) {
    throw new MediaStorageSecurityError(`Object key "${rawKey}" must be normalized without leading/trailing/empty slashes.`);
  }
  const segments = rawKey.split('/');
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || !SAFE_OBJECT_KEY_SEGMENT_REGEX.test(seg)) {
      throw new MediaStorageSecurityError(`Object key "${rawKey}" contains invalid or traversal segment.`);
    }
  }
  return segments;
}

async function waitForWriteStreamClose(stream: fsSync.WriteStream): Promise<void> {
  if (stream.closed) {
    return;
  }
  await new Promise<void>((resolve) => {
    const done = () => resolve();
    stream.once('close', done);
    if (!stream.destroyed) {
      stream.destroy();
    }
  });
}

export class LocalFilesystemMediaObjectStore implements IReconcilableMediaObjectStore {
  private readonly rootDir: string;
  private readonly renameFn: (oldPath: string, newPath: string) => Promise<void>;
  private readonly unlinkFn: (filePath: string) => Promise<void>;

  constructor(options?: LocalFilesystemMediaObjectStoreOptions) {
    this.rootDir = path.resolve(
      options?.rootDir ??
        process.env['INFLOURA_MEDIA_STORAGE_DIR'] ??
        DEFAULT_SOURCE_MEDIA_STORAGE_DIR
    );
    this.renameFn = options?.renameFn ?? ((src, dst) => fs.rename(src, dst));
    this.unlinkFn = options?.unlinkFn ?? ((p) => fs.unlink(p));
  }

  private async ensureCleanRoot(createIfMissing: boolean): Promise<string> {
    try {
      const stat = await fs.lstat(this.rootDir);
      if (stat.isSymbolicLink()) {
        throw new MediaStorageSecurityError('Storage root directory cannot be a symbolic link.');
      }
      if (!stat.isDirectory()) {
        throw new MediaStorageStructureError('Storage root path exists but is not a directory.');
      }
      return await fs.realpath(this.rootDir);
    } catch (err: any) {
      if (err instanceof MediaStorageError) throw err;
      if (err?.code === 'ENOENT') {
        if (!createIfMissing) {
          throw err;
        }
        // Verify existing ancestor of rootDir isn't a symlink or file before creating rootDir
        await this.assertNoSymlinkInExistingParents(this.rootDir);
        await fs.mkdir(this.rootDir, { recursive: true });
        const real = await fs.realpath(this.rootDir);
        return real;
      }
      throw classifyFsError(err, 'root validation', 'root');
    }
  }

  private async assertNoSymlinkInExistingParents(targetAbs: string): Promise<void> {
    const parsed = path.parse(targetAbs);
    const rel = targetAbs.slice(parsed.root.length);
    const parts = rel.split(path.sep).filter(Boolean);
    let current = parsed.root;
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]!);
      try {
        const st = await fs.lstat(current);
        if (st.isSymbolicLink()) {
          throw new MediaStorageSecurityError('Symlink detected in storage directory ancestry.');
        }
        if (i < parts.length - 1 && !st.isDirectory()) {
          throw new MediaStorageStructureError('Non-directory node detected in storage directory ancestry.');
        }
      } catch (err: any) {
        if (err instanceof MediaStorageError) throw err;
        if (err?.code === 'ENOENT') {
          break;
        }
        throw classifyFsError(err, 'parent ancestry inspection', 'root');
      }
    }
  }

  /**
   * Walks every segment inside rootDir verifying no symbolic links, unexpected non-directories
   * (e.g. ENOTDIR), or containment escapes exist. Returns the absolute path and whether the leaf exists.
   */
  private async inspectObjectPath(
    objectKey: string,
    mode: 'READ_OR_CHECK' | 'WRITE_PREPARE'
  ): Promise<{ fullPath: string; exists: boolean; sizeBytes?: number }> {
    const segments = normalizeAndValidateKey(objectKey);

    let rootReal: string;
    try {
      rootReal = await this.ensureCleanRoot(mode === 'WRITE_PREPARE');
    } catch (err: any) {
      if (err?.code === 'ENOENT' && mode === 'READ_OR_CHECK') {
        const fullFallback = path.resolve(this.rootDir, ...segments);
        return { fullPath: fullFallback, exists: false };
      }
      throw err;
    }

    let currentPath = this.rootDir;
    for (let i = 0; i < segments.length - 1; i++) {
      currentPath = path.join(currentPath, segments[i]!);
      try {
        const st = await fs.lstat(currentPath);
        if (st.isSymbolicLink()) {
          throw new MediaStorageSecurityError(
            `Symbolic link prohibited in path for key "${objectKey}".`
          );
        }
        if (!st.isDirectory()) {
          throw new MediaStorageStructureError(
            `Expected directory component but found file for key "${objectKey}".`
          );
        }
      } catch (err: any) {
        if (err instanceof MediaStorageError) throw err;
        if (err?.code === 'ENOENT') {
          if (mode === 'READ_OR_CHECK') {
            const fullPath = path.resolve(this.rootDir, ...segments);
            if (!fullPath.startsWith(this.rootDir + path.sep)) {
              throw new MediaStorageSecurityError(`Containment failure for key "${objectKey}".`);
            }
            return { fullPath, exists: false };
          }
          break;
        }
        throw classifyFsError(err, 'directory inspection', objectKey);
      }
    }

    const fullPath = path.resolve(this.rootDir, ...segments);
    if (!fullPath.startsWith(this.rootDir + path.sep)) {
      throw new MediaStorageSecurityError(`Path containment escape rejected for key "${objectKey}".`);
    }

    if (mode === 'WRITE_PREPARE') {
      const parentDir = path.dirname(fullPath);
      await fs.mkdir(parentDir, { recursive: true });
      const parentReal = await fs.realpath(parentDir);
      if (parentReal !== rootReal && !parentReal.startsWith(rootReal + path.sep)) {
        throw new MediaStorageSecurityError(`Resolved realpath escaped storage root for key "${objectKey}".`);
      }
    }

    try {
      const leafStat = await fs.lstat(fullPath);
      if (leafStat.isSymbolicLink()) {
        throw new MediaStorageSecurityError(
          `Target object at "${objectKey}" cannot be a symbolic link.`
        );
      }
      if (!leafStat.isFile()) {
        throw new MediaStorageStructureError(
          `Target object at "${objectKey}" is not a regular file.`
        );
      }
      return { fullPath, exists: true, sizeBytes: leafStat.size };
    } catch (err: any) {
      if (err instanceof MediaStorageError) throw err;
      if (err?.code === 'ENOENT') {
        return { fullPath, exists: false };
      }
      throw classifyFsError(err, 'leaf lstat', objectKey);
    }
  }

  /**
   * Local fast-path implementation of `withLocalScratchCopy`.
   * Reuses the containment-validated source path directly without creating redundant copies,
   * while enforcing workspace scope, size limits, timeout, cancellation, and preserving the original file.
   */
  public async withLocalScratchCopy<T>(
    objectKey: string,
    options: LocalScratchCopyOptions,
    callback: (context: LocalScratchCopyContext) => Promise<T>
  ): Promise<T> {
    assertObjectKeyWorkspaceScope(objectKey, options.workspaceId);
    validateScratchCopyOptions(options);

    const inspected = await this.inspectObjectPath(objectKey, 'READ_OR_CHECK');
    if (!inspected.exists || inspected.sizeBytes === undefined) {
      throw new MediaStorageError(`Media object "${objectKey}" not found.`, 'NOT_FOUND', false);
    }
    if (inspected.sizeBytes > options.maxBytes) {
      throw new MediaUploadSizeExceededError(options.maxBytes, inspected.sizeBytes);
    }
    if (options.expectedBytes !== undefined && inspected.sizeBytes !== options.expectedBytes) {
      throw new MediaUploadSizeMismatchError(options.expectedBytes, inspected.sizeBytes);
    }

    return runWithAbortAndTimeout({
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      work: (combinedSignal) =>
        callback({
          filePath: inspected.fullPath,
          objectKey,
          sizeBytes: inspected.sizeBytes!,
          isDirectLocalFastPath: true,
          signal: combinedSignal,
        }),
    });
  }

  public async resolveContainmentSafePath(objectKey: string): Promise<string> {
    const inspected = await this.inspectObjectPath(objectKey, 'READ_OR_CHECK');
    if (!inspected.exists) {
      throw new MediaStorageError(`Media object "${objectKey}" not found.`, 'NOT_FOUND', false);
    }
    return inspected.fullPath;
  }

  public async putStreamToStaging(params: PutStreamToStagingParams): Promise<PutStreamToStagingResult> {
    if (!Number.isInteger(params.maxBytes) || params.maxBytes <= 0) {
      throw new MediaStorageStructureError('maxBytes must be a positive integer.');
    }
    if (params.expectedBytes !== undefined && params.expectedBytes > params.maxBytes) {
      throw new MediaUploadSizeExceededError(params.maxBytes, params.expectedBytes);
    }

    const inspected = await this.inspectObjectPath(params.stagingKey, 'WRITE_PREPARE');
    if (inspected.exists) {
      throw new MediaObjectAlreadyExistsError(params.stagingKey);
    }

    const hash = crypto.createHash('sha256');
    let totalBytes = 0;

    const meter = new Transform({
      transform(chunk: Buffer | Uint8Array | string, _encoding, callback) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.byteLength;
        if (totalBytes > params.maxBytes) {
          callback(new MediaUploadSizeExceededError(params.maxBytes, totalBytes));
          return;
        }
        hash.update(buf);
        callback(null, buf);
      },
    });

    const writeStream = fsSync.createWriteStream(inspected.fullPath, { flags: 'wx' });
    let committedCleanly = false;

    try {
      await pipeline(params.stream, meter, writeStream, {
        signal: params.signal,
      });

      if (params.expectedBytes !== undefined && totalBytes !== params.expectedBytes) {
        throw new MediaUploadSizeMismatchError(params.expectedBytes, totalBytes);
      }

      committedCleanly = true;
      return {
        stagingKey: params.stagingKey,
        sizeBytes: totalBytes,
        sha256Hex: hash.digest('hex'),
      };
    } catch (err: any) {
      await waitForWriteStreamClose(writeStream);
      try {
        await this.unlinkFn(inspected.fullPath);
      } catch (unlinkErr: any) {
        if (unlinkErr?.code !== 'ENOENT') {
          // Best-effort cleanup attempted after handle close; reconciler sweeps remaining staging file
        }
      }
      if (err instanceof MediaStorageError) {
        throw err;
      }
      if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || params.signal?.aborted) {
        throw new MediaUploadAbortedError('Staging stream aborted.');
      }
      if (err?.code === 'EEXIST') {
        throw new MediaObjectAlreadyExistsError(params.stagingKey);
      }
      throw classifyFsError(err, 'putStreamToStaging', params.stagingKey);
    } finally {
      if (!committedCleanly) {
        await waitForWriteStreamClose(writeStream);
      }
    }
  }

  public async commitStagedObject(params: CommitStagedObjectParams): Promise<CommitStagedObjectResult> {
    const stagingInfo = await this.inspectObjectPath(params.stagingKey, 'READ_OR_CHECK');
    if (!stagingInfo.exists) {
      throw new MediaStorageError(
        `Staged object "${params.stagingKey}" does not exist for commit.`,
        'NOT_FOUND',
        false
      );
    }

    if (
      params.expectedSizeBytes !== undefined &&
      stagingInfo.sizeBytes !== params.expectedSizeBytes
    ) {
      throw new MediaUploadSizeMismatchError(params.expectedSizeBytes, stagingInfo.sizeBytes ?? 0);
    }

    const targetInfo = await this.inspectObjectPath(params.storageKey, 'WRITE_PREPARE');
    if (targetInfo.exists) {
      throw new MediaObjectAlreadyExistsError(params.storageKey);
    }

    try {
      await this.renameFn(stagingInfo.fullPath, targetInfo.fullPath);
    } catch (err: any) {
      if (err instanceof MediaStorageError) throw err;
      throw classifyFsError(err, 'commitStagedObject rename', params.storageKey);
    }

    const verifyCommitted = await this.inspectObjectPath(params.storageKey, 'READ_OR_CHECK');
    if (!verifyCommitted.exists) {
      throw new MediaStorageTransientError(
        `Committed object "${params.storageKey}" missing immediately after rename.`
      );
    }

    return {
      storageKey: params.storageKey,
      sizeBytes: verifyCommitted.sizeBytes ?? stagingInfo.sizeBytes ?? 0,
    };
  }

  public async put(params: PutMediaObjectParams): Promise<PutMediaObjectResult> {
    const buf = Buffer.isBuffer(params.body) ? params.body : Buffer.from(params.body);
    const inspected = await this.inspectObjectPath(params.objectKey, 'WRITE_PREPARE');
    if (inspected.exists) {
      throw new MediaObjectAlreadyExistsError(params.objectKey);
    }

    const tmpPath = `${inspected.fullPath}.tmp_${crypto.randomUUID()}`;
    try {
      await fs.writeFile(tmpPath, buf, { flag: 'wx' });
      const checkExisting = await this.inspectObjectPath(params.objectKey, 'READ_OR_CHECK');
      if (checkExisting.exists) {
        throw new MediaObjectAlreadyExistsError(params.objectKey);
      }
      await this.renameFn(tmpPath, inspected.fullPath);
      const etag = crypto.createHash('sha256').update(buf).digest('hex');
      return {
        objectKey: params.objectKey,
        sizeBytes: buf.byteLength,
        etag,
      };
    } catch (err: any) {
      await fs.unlink(tmpPath).catch(() => {});
      if (err instanceof MediaStorageError) throw err;
      throw classifyFsError(err, 'put', params.objectKey);
    }
  }

  public async get(objectKey: string): Promise<GetMediaObjectResult | null> {
    const inspected = await this.inspectObjectPath(objectKey, 'READ_OR_CHECK');
    if (!inspected.exists) {
      return null;
    }
    try {
      const body = await fs.readFile(inspected.fullPath);
      return {
        body,
        sizeBytes: body.byteLength,
      };
    } catch (err: any) {
      if (err?.code === 'ENOENT') return null;
      throw classifyFsError(err, 'get', objectKey);
    }
  }

  public async getStream(params: GetMediaObjectStreamParams): Promise<GetMediaObjectStreamResult | null> {
    const inspected = await this.inspectObjectPath(params.objectKey, 'READ_OR_CHECK');
    if (!inspected.exists) {
      return null;
    }

    const totalSizeBytes = inspected.sizeBytes ?? 0;
    let startOffset = 0;
    let endOffset = totalSizeBytes > 0 ? totalSizeBytes - 1 : 0;
    let rangeApplied = false;

    if (params.range) {
      rangeApplied = true;
      if (totalSizeBytes === 0) {
        throw new MediaStorageRangeError('Cannot read byte range from zero-byte object.');
      }
      startOffset = params.range.start;
      endOffset = params.range.end ?? totalSizeBytes - 1;
      if (
        !Number.isInteger(startOffset) ||
        !Number.isInteger(endOffset) ||
        startOffset < 0 ||
        startOffset >= totalSizeBytes ||
        endOffset < startOffset
      ) {
        throw new MediaStorageRangeError(
          `Byte range ${startOffset}-${endOffset} is invalid for object of ${totalSizeBytes} bytes.`
        );
      }
      if (endOffset >= totalSizeBytes) {
        endOffset = totalSizeBytes - 1;
      }
    }

    const stream = fsSync.createReadStream(
      inspected.fullPath,
      totalSizeBytes === 0 ? undefined : { start: startOffset, end: endOffset }
    );

    if (params.signal) {
      const onAbort = () => {
        if (!stream.destroyed) {
          stream.destroy(new MediaUploadAbortedError('Read stream aborted.'));
        }
      };
      if (params.signal.aborted) {
        onAbort();
      } else {
        params.signal.addEventListener('abort', onAbort, { once: true });
        stream.once('close', () => params.signal?.removeEventListener('abort', onAbort));
      }
    }

    const sizeBytes = totalSizeBytes === 0 ? 0 : endOffset - startOffset + 1;
    return {
      stream,
      sizeBytes,
      totalSizeBytes,
      rangeApplied,
      startOffset,
      endOffset,
    };
  }

  public async readHeaderSlice(objectKey: string, maxBytes = 65_536): Promise<Buffer | null> {
    const inspected = await this.inspectObjectPath(objectKey, 'READ_OR_CHECK');
    if (!inspected.exists) {
      return null;
    }
    const toRead = Math.min(maxBytes, inspected.sizeBytes ?? maxBytes);
    if (toRead === 0) {
      return Buffer.alloc(0);
    }
    let handle: fs.FileHandle | null = null;
    try {
      handle = await fs.open(inspected.fullPath, 'r');
      const buf = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await handle.read(buf, 0, toRead, 0);
      return buf.subarray(0, bytesRead);
    } catch (err: any) {
      if (err?.code === 'ENOENT') return null;
      throw classifyFsError(err, 'readHeaderSlice', objectKey);
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  public async head(objectKey: string): Promise<HeadMediaObjectResult | null> {
    const inspected = await this.inspectObjectPath(objectKey, 'READ_OR_CHECK');
    if (!inspected.exists) {
      return null;
    }
    return {
      objectKey,
      sizeBytes: inspected.sizeBytes ?? 0,
    };
  }

  public async exists(objectKey: string): Promise<boolean> {
    const inspected = await this.inspectObjectPath(objectKey, 'READ_OR_CHECK');
    return inspected.exists;
  }

  public async delete(objectKey: string): Promise<boolean> {
    const inspected = await this.inspectObjectPath(objectKey, 'READ_OR_CHECK');
    if (!inspected.exists) {
      return false;
    }
    try {
      await this.unlinkFn(inspected.fullPath);
      return true;
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        // Re-inspect parent ancestry so ENOENT isn't misclassified on structural changes
        await this.inspectObjectPath(objectKey, 'READ_OR_CHECK');
        return false;
      }
      throw classifyFsError(err, 'delete', objectKey);
    }
  }

  public async listByPrefix(prefix: string): Promise<ListedMediaObject[]> {
    const segments = normalizeAndValidateKey(prefix);
    let rootReal: string;
    try {
      rootReal = await this.ensureCleanRoot(false);
    } catch (err: any) {
      if (err?.code === 'ENOENT') return [];
      throw err;
    }
    void rootReal;

    const startDir = path.resolve(this.rootDir, ...segments);
    if (!startDir.startsWith(this.rootDir + path.sep)) {
      throw new MediaStorageSecurityError(`Prefix containment escaped storage root: "${prefix}".`);
    }

    try {
      const startStat = await fs.lstat(startDir);
      if (startStat.isSymbolicLink()) {
        throw new MediaStorageSecurityError(`Prefix "${prefix}" cannot be a symbolic link.`);
      }
      if (!startStat.isDirectory()) {
        throw new MediaStorageStructureError(`Prefix "${prefix}" is not a directory.`);
      }
    } catch (err: any) {
      if (err instanceof MediaStorageError) throw err;
      if (err?.code === 'ENOENT') return [];
      throw classifyFsError(err, 'listByPrefix', prefix);
    }

    const results: ListedMediaObject[] = [];
    const walk = async (absDir: string, relPrefix: string): Promise<void> => {
      const entries = await fs.readdir(absDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isSymbolicLink()) {
          throw new MediaStorageSecurityError(
            `Symbolic link encountered while listing prefix "${relPrefix}/${entry.name}".`
          );
        }
        const childAbs = path.join(absDir, entry.name);
        const childKey = `${relPrefix}/${entry.name}`;
        if (entry.isDirectory()) {
          await walk(childAbs, childKey);
        } else if (entry.isFile()) {
          const st = await fs.lstat(childAbs);
          results.push({
            objectKey: childKey,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
          });
        }
      }
    };

    await walk(startDir, segments.join('/'));
    return results;
  }
}
