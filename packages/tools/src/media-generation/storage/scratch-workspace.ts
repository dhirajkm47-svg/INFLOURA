import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  MediaStorageInsufficientDiskSpaceError,
  MediaStorageSecurityError,
  MediaStorageStructureError,
  MediaStorageTimeoutError,
  MediaStorageTransientError,
  MediaUploadAbortedError,
  MediaUploadSizeExceededError,
  MediaUploadSizeMismatchError,
  type LocalScratchCopyContext,
  type LocalScratchCopyOptions,
} from './streaming-object-store.interface.js';

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_WORKSPACE_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const SAFE_EXT_RE = /^\.[a-zA-Z0-9]{1,10}$/;

/**
 * Validates key syntax and strictly enforces workspace prefix containment:
 * only `workspaces/{workspaceId}/...` or `.tmp/{workspaceId}/...` are permitted.
 */
export function assertObjectKeyWorkspaceScope(objectKey: string, workspaceId: string): string[] {
  if (!workspaceId || !SAFE_WORKSPACE_ID_RE.test(workspaceId) || workspaceId === '.' || workspaceId === '..') {
    throw new MediaStorageSecurityError(`Invalid workspaceId "${workspaceId}" for scratch access.`);
  }
  if (
    !objectKey ||
    objectKey.includes('\0') ||
    objectKey.includes('\\') ||
    objectKey.includes('%') ||
    objectKey.includes(':') ||
    objectKey.startsWith('/') ||
    objectKey.endsWith('/')
  ) {
    throw new MediaStorageSecurityError(`Malformed object key "${objectKey}" rejected.`);
  }

  const segments = objectKey.split('/');
  if (segments.length < 3) {
    throw new MediaStorageSecurityError(
      `Object key "${objectKey}" does not contain a valid workspace-scoped namespace.`
    );
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !SAFE_SEGMENT_RE.test(seg)) {
      throw new MediaStorageSecurityError(`Disallowed segment "${seg}" in object key "${objectKey}".`);
    }
  }

  const rootNs = segments[0];
  const keyWorkspaceId = segments[1];
  if ((rootNs !== 'workspaces' && rootNs !== '.tmp') || keyWorkspaceId !== workspaceId) {
    throw new MediaStorageSecurityError(
      `Workspace "${workspaceId}" is not authorized to access object key "${objectKey}".`
    );
  }

  return segments;
}

export function sanitizeScratchFileExtension(ext?: string): string {
  if (!ext) return '.bin';
  const normalized = ext.startsWith('.') ? ext : `.${ext}`;
  return SAFE_EXT_RE.test(normalized) ? normalized : '.bin';
}

export function validateScratchCopyOptions(options: LocalScratchCopyOptions): void {
  if (!Number.isInteger(options.maxBytes) || options.maxBytes <= 0) {
    throw new MediaStorageStructureError('LocalScratchCopyOptions.maxBytes must be a positive integer.');
  }
  if (options.expectedBytes !== undefined) {
    if (!Number.isFinite(options.expectedBytes) || options.expectedBytes < 0) {
      throw new MediaStorageStructureError('LocalScratchCopyOptions.expectedBytes cannot be negative.');
    }
    if (options.expectedBytes > options.maxBytes) {
      throw new MediaUploadSizeExceededError(options.maxBytes, options.expectedBytes);
    }
  }
  if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
    throw new MediaStorageStructureError('LocalScratchCopyOptions.timeoutMs must be positive when provided.');
  }
}

/**
 * Coordinates caller AbortSignal and bounded timeout cleanly without leaking timers or listeners.
 */
export async function runWithAbortAndTimeout<T>(params: {
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  work: (combinedSignal: AbortSignal) => Promise<T>;
}): Promise<T> {
  if (params.signal?.aborted) {
    throw new MediaUploadAbortedError('Media scratch operation aborted by caller prior to start.');
  }

  const combined = new AbortController();
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  let onExternalAbort: (() => void) | undefined;

  let abortReject!: (err: Error) => void;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    abortReject = reject;
  });
  abortPromise.catch(() => undefined);

  if (params.signal) {
    onExternalAbort = () => {
      const err = new MediaUploadAbortedError('Media scratch operation aborted by caller signal.');
      combined.abort(err);
      abortReject(err);
    };
    params.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  if (params.timeoutMs !== undefined) {
    const ms = Math.max(1, Math.floor(params.timeoutMs));
    timer = setTimeout(() => {
      timedOut = true;
      const err = new MediaStorageTimeoutError(ms);
      combined.abort(err);
      abortReject(err);
    }, ms);
  }

  try {
    return await Promise.race([params.work(combined.signal), abortPromise]);
  } catch (err) {
    if (timedOut) {
      throw new MediaStorageTimeoutError(Math.max(1, Math.floor(params.timeoutMs!)));
    }
    if (params.signal?.aborted) {
      throw new MediaUploadAbortedError('Media scratch operation aborted by caller signal.');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (params.signal && onExternalAbort) {
      params.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function waitForWriteStreamClose(stream: fsSync.WriteStream): Promise<void> {
  if (stream.closed || stream.destroyed) return;
  await new Promise<void>((resolve) => {
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      resolve();
    };
    stream.once('close', finish);
    stream.once('error', finish);
    try {
      stream.destroy();
    } catch {
      finish();
    }
  });
}

class ScratchSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  public async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new MediaUploadAbortedError('Scratch operation aborted while waiting for concurrency slot.');
    }

    if (this.active < this.maxConcurrency) {
      this.active++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.release();
      };
    }

    await new Promise<void>((resolve, reject) => {
      const waiter = () => {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
        resolve();
      };
      const onAbort = () => {
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new MediaUploadAbortedError('Scratch operation aborted while waiting in concurrency queue.'));
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.waiters.push(waiter);
    });

    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }

  public get activeCount(): number {
    return this.active;
  }
}

export interface LocalScratchWorkspaceOptions {
  /** Base scratch directory. Defaults to OS temp `/infloura-media-scratch`. */
  scratchRootDir?: string | undefined;
  /** Maximum concurrent remote-to-local scratch downloads (default: 4). */
  maxConcurrentOps?: number | undefined;
  /** Minimum free disk margin required above estimated/known bytes (default: 1 MiB). */
  minFreeMarginBytes?: number | undefined;
  /** Bounded grace (ms) to wait for cooperative callback exit on abort/timeout before deferring cleanup. */
  callbackAbortGraceMs?: number | undefined;
  /** Optional `statfs` test seam returning available blocks and block size. */
  statfsFn?: ((dirPath: string) => Promise<{ bavail: number; bsize: number }>) | undefined;
  /** Clock test seam for stale scratch directory orphan recovery. */
  clock?: (() => string) | undefined;
}

/**
 * Bounded, security-hardened local scratch workspace for remote object-storage providers.
 * Enforces workspace prefix containment, unpredictable 0o700 directories, exclusive wx writes,
 * streaming size limits, disk-space reservations, bounded concurrency, and non-destructive cleanup.
 */
export class LocalScratchWorkspace {
  public readonly scratchRootDir: string;
  private readonly semaphore: ScratchSemaphore;
  private readonly minFreeMarginBytes: number;
  private readonly callbackAbortGraceMs: number;
  private readonly statfsFn: (dirPath: string) => Promise<{ bavail: number; bsize: number }>;
  private readonly clock: () => string;

  private readonly activeOpDirs = new Set<string>();
  private reservedScratchBytes = 0;
  private deferredCleanupsPending = 0;

  constructor(options: LocalScratchWorkspaceOptions = {}) {
    this.scratchRootDir = path.resolve(
      options.scratchRootDir ?? path.join(os.tmpdir(), 'infloura-media-scratch')
    );
    this.semaphore = new ScratchSemaphore(Math.max(1, options.maxConcurrentOps ?? 4));
    this.minFreeMarginBytes = Math.max(0, options.minFreeMarginBytes ?? 1_048_576);
    this.callbackAbortGraceMs = Math.max(10, Math.min(5_000, options.callbackAbortGraceMs ?? 200));
    this.statfsFn = options.statfsFn ?? ((dirPath) => fs.statfs(dirPath));
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  public getActiveStats(): {
    activeDirs: number;
    concurrentSlots: number;
    reservedBytes: number;
    deferredCleanupsPending: number;
  } {
    return {
      activeDirs: this.activeOpDirs.size,
      concurrentSlots: this.semaphore.activeCount,
      reservedBytes: this.reservedScratchBytes,
      deferredCleanupsPending: this.deferredCleanupsPending,
    };
  }

  /**
   * Inspects local scratch directory writability and OS free space minus in-process reservations.
   * Note: concurrency slots and `reservedBytes` govern the current Node process only (single-node Option A boundary).
   */
  public async inspectCapacity(): Promise<{
    accessible: boolean;
    scratchRootDir: string;
    freeBytes: number | null;
    reservedBytes: number;
    availableBytes: number | null;
    activeOperations: number;
    deferredCleanupsPending: number;
    error?: string | undefined;
  }> {
    try {
      await fs.mkdir(this.scratchRootDir, { recursive: true, mode: 0o700 });
      await fs.access(this.scratchRootDir, fsSync.constants.R_OK | fsSync.constants.W_OK);
      const statsFs = await this.statfsFn(this.scratchRootDir);
      const freeBytes = Number(statsFs.bavail) * Number(statsFs.bsize);
      const safeFree = Number.isFinite(freeBytes) ? freeBytes : null;
      return {
        accessible: true,
        scratchRootDir: this.scratchRootDir,
        freeBytes: safeFree,
        reservedBytes: this.reservedScratchBytes,
        availableBytes: safeFree !== null ? Math.max(0, safeFree - this.reservedScratchBytes) : null,
        activeOperations: this.activeOpDirs.size,
        deferredCleanupsPending: this.deferredCleanupsPending,
      };
    } catch (err: unknown) {
      return {
        accessible: false,
        scratchRootDir: this.scratchRootDir,
        freeBytes: null,
        reservedBytes: this.reservedScratchBytes,
        availableBytes: null,
        activeOperations: this.activeOpDirs.size,
        deferredCleanupsPending: this.deferredCleanupsPending,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async withStreamedScratchFile<T>(params: {
    objectKey: string;
    options: LocalScratchCopyOptions;
    openStream: (signal: AbortSignal) => Promise<{
      stream: Readable;
      knownSizeBytes?: number | undefined;
    }>;
    callback: (context: LocalScratchCopyContext) => Promise<T>;
  }): Promise<T> {
    assertObjectKeyWorkspaceScope(params.objectKey, params.options.workspaceId);
    validateScratchCopyOptions(params.options);

    if (params.options.signal?.aborted) {
      throw new MediaUploadAbortedError('Media scratch operation aborted by caller prior to start.');
    }

    const combined = new AbortController();
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let onExternalAbort: (() => void) | undefined;
    let abortReject!: (err: Error) => void;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      abortReject = reject;
    });
    // Prevent unhandled rejection if caller finishes before timer/abort fires
    abortPromise.catch(() => undefined);

    if (params.options.signal) {
      onExternalAbort = () => {
        const err = new MediaUploadAbortedError('Media scratch operation aborted by caller signal.');
        combined.abort(err);
        abortReject(err);
      };
      params.options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    if (params.options.timeoutMs !== undefined) {
      const ms = Math.max(1, Math.floor(params.options.timeoutMs));
      timer = setTimeout(() => {
        timedOut = true;
        const err = new MediaStorageTimeoutError(ms);
        combined.abort(err);
        abortReject(err);
      }, ms);
    }

    let releaseSlot: (() => void) | undefined;
    let reservedThisOp = 0;
    let opDir: string | null = null;
    let primaryErr: unknown;
    let hasPrimaryErr = false;
    let callbackSettled = true;
    let callbackPromise: Promise<unknown> | null = null;

    try {
      releaseSlot = await this.semaphore.acquire(combined.signal);

      await fs.mkdir(this.scratchRootDir, { recursive: true, mode: 0o700 });
      const rootReal = await fs.realpath(this.scratchRootDir);

      const rootLstat = await fs.lstat(this.scratchRootDir);
      if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
        throw new MediaStorageSecurityError('Scratch root directory cannot be a symbolic link.');
      }

      const opened = await Promise.race([params.openStream(combined.signal), abortPromise]);
      let earlyStreamError: Error | null = null;
      const onEarlyError = (streamErr: unknown) => {
        earlyStreamError = streamErr instanceof Error ? streamErr : new Error(String(streamErr));
      };
      opened.stream.on('error', onEarlyError);

      const destroySourceStreamSafely = () => {
        opened.stream.off('error', onEarlyError);
        opened.stream.on('error', () => undefined);
        if (!opened.stream.destroyed) {
          opened.stream.destroy();
        }
      };

      const knownSize = opened.knownSizeBytes ?? params.options.expectedBytes;
      if (knownSize !== undefined && knownSize > params.options.maxBytes) {
        destroySourceStreamSafely();
        throw new MediaUploadSizeExceededError(params.options.maxBytes, knownSize);
      }

      // Reserve bytes conservatively before writing to mitigate concurrent disk exhaustion
      const estimateToReserve =
        knownSize !== undefined
          ? Math.max(knownSize, 0)
          : Math.min(params.options.maxBytes, 16 * 1024 * 1024);
      const requiredFree = Math.max(estimateToReserve, this.minFreeMarginBytes);

      let statsFs: { bavail: number; bsize: number };
      try {
        statsFs = await this.statfsFn(rootReal);
      } catch (statErr) {
        destroySourceStreamSafely();
        throw statErr;
      }
      const osFreeBytes = Number(statsFs.bavail) * Number(statsFs.bsize);
      const effectiveAvailable = Math.max(0, osFreeBytes - this.reservedScratchBytes);
      if (!Number.isFinite(osFreeBytes) || effectiveAvailable < requiredFree) {
        destroySourceStreamSafely();
        throw new MediaStorageInsufficientDiskSpaceError(effectiveAvailable, requiredFree);
      }

      this.reservedScratchBytes += estimateToReserve;
      reservedThisOp = estimateToReserve;

      // Unpredictable per-operation scratch directory with strict permissions
      const dirToken = `scratch_${crypto.randomBytes(16).toString('hex')}`;
      opDir = path.join(rootReal, dirToken);
      this.activeOpDirs.add(opDir);

      await fs.mkdir(opDir, { recursive: false, mode: 0o700 });
      const opDirReal = await fs.realpath(opDir);
      if (!opDirReal.startsWith(rootReal + path.sep)) {
        destroySourceStreamSafely();
        throw new MediaStorageSecurityError('Scratch directory realpath escaped scratch root.');
      }
      await fs.writeFile(path.join(opDirReal, '.owner.pid'), String(process.pid), {
        flag: 'wx',
        mode: 0o600,
      });

      const ext = sanitizeScratchFileExtension(
        params.options.fileExtension ?? path.posix.extname(params.objectKey)
      );
      const scratchFilePath = path.join(
        opDirReal,
        `obj_${crypto.randomBytes(8).toString('hex')}${ext}`
      );

      let writtenBytes = 0;
      const maxBytes = params.options.maxBytes;
      const meter = new Transform({
        transform(chunk: Buffer | Uint8Array | string, _enc, cb) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          writtenBytes += buf.byteLength;
          if (writtenBytes > maxBytes) {
            cb(new MediaUploadSizeExceededError(maxBytes, writtenBytes));
            return;
          }
          cb(null, buf);
        },
      });

      const writeStream = fsSync.createWriteStream(scratchFilePath, { flags: 'wx', mode: 0o600 });
      if (earlyStreamError) {
        destroySourceStreamSafely();
        await waitForWriteStreamClose(writeStream);
        throw earlyStreamError;
      }
      opened.stream.off('error', onEarlyError);

      try {
        await pipeline(opened.stream, meter, writeStream, { signal: combined.signal });
      } catch (pipeErr) {
        await waitForWriteStreamClose(writeStream);
        throw pipeErr;
      }

      if (params.options.expectedBytes !== undefined && writtenBytes !== params.options.expectedBytes) {
        throw new MediaUploadSizeMismatchError(params.options.expectedBytes, writtenBytes);
      }

      const leafStat = await fs.lstat(scratchFilePath);
      if (leafStat.isSymbolicLink() || !leafStat.isFile()) {
        throw new MediaStorageSecurityError('Materialized scratch target is not a regular non-symlink file.');
      }

      callbackSettled = false;
      const invokedCallback = params.callback({
        filePath: scratchFilePath,
        objectKey: params.objectKey,
        sizeBytes: leafStat.size,
        isDirectLocalFastPath: false,
        signal: combined.signal,
      });
      callbackPromise = invokedCallback.then(
        () => {
          callbackSettled = true;
        },
        () => {
          callbackSettled = true;
        }
      );

      return await Promise.race([invokedCallback, abortPromise]);
    } catch (err) {
      hasPrimaryErr = true;
      if (timedOut) {
        primaryErr = new MediaStorageTimeoutError(Math.max(1, Math.floor(params.options.timeoutMs!)));
        throw primaryErr;
      }
      if (params.options.signal?.aborted) {
        primaryErr = new MediaUploadAbortedError('Media scratch operation aborted by caller signal.');
        throw primaryErr;
      }
      primaryErr = err;
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (params.options.signal && onExternalAbort) {
        params.options.signal.removeEventListener('abort', onExternalAbort);
      }

      const releaseResourcesNow = async (dirToClean: string | null, reserved: number): Promise<unknown> => {
        if (reserved > 0) {
          this.reservedScratchBytes = Math.max(0, this.reservedScratchBytes - reserved);
        }
        let rmErr: unknown = null;
        if (dirToClean) {
          try {
            await fs.rm(dirToClean, {
              recursive: true,
              force: true,
              maxRetries: 3,
              retryDelay: 40,
            });
          } catch (e) {
            rmErr = e;
          } finally {
            this.activeOpDirs.delete(dirToClean);
          }
        }
        releaseSlot?.();
        return rmErr;
      };

      // Never delete scratch files while callback execution is still running.
      // Give cooperative callbacks a bounded grace window to observe ctx.signal and close handles.
      if (callbackPromise && !callbackSettled) {
        let graceTimer: NodeJS.Timeout | undefined;
        await Promise.race([
          callbackPromise.catch(() => undefined),
          new Promise<void>((resolve) => {
            graceTimer = setTimeout(resolve, this.callbackAbortGraceMs);
          }),
        ]);
        if (graceTimer) clearTimeout(graceTimer);
      }

      if (!callbackPromise || callbackSettled) {
        const cleanupErr = await releaseResourcesNow(opDir, reservedThisOp);
        if (cleanupErr && !hasPrimaryErr) {
          throw new MediaStorageTransientError(
            `Failed to remove scratch directory "${opDir}": ${
              cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
            }`
          );
        }
      } else {
        // Callback ignored cancellation and is still running: defer deletion & hold activeOpDirs guard
        // until callbackPromise actually finishes so we never delete files under a live consumer.
        this.deferredCleanupsPending++;
        const opDirRef = opDir;
        const reservedRef = reservedThisOp;
        void callbackPromise.finally(async () => {
          try {
            await releaseResourcesNow(opDirRef, reservedRef);
          } finally {
            this.deferredCleanupsPending = Math.max(0, this.deferredCleanupsPending - 1);
          }
        });
      }
      void primaryErr;
    }
  }

  /**
   * Crash recovery for orphaned `scratch_*` directories older than `maxAgeMs`.
   * Actively executing scratch directories in `activeOpDirs` are never touched.
   */
  public async reconcileStaleScratchDirs(options?: {
    maxAgeMs?: number | undefined;
    nowMs?: number | undefined;
  }): Promise<{ scanned: number; deleted: number; errors: Array<{ path: string; message: string }> }> {
    const thresholdMs = Math.max(60_000, options?.maxAgeMs ?? 300_000);
    const nowMs = options?.nowMs ?? Date.parse(this.clock());
    let scanned = 0;
    let deleted = 0;
    const errors: Array<{ path: string; message: string }> = [];

    let rootReal: string;
    try {
      rootReal = await fs.realpath(this.scratchRootDir);
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return { scanned: 0, deleted: 0, errors: [] };
      }
      return {
        scanned: 0,
        deleted: 0,
        errors: [{ path: this.scratchRootDir, message: err?.message ?? String(err) }],
      };
    }

    const entries = await fs.readdir(rootReal, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.name.startsWith('scratch_')) continue;
      scanned++;
      const dirAbs = path.join(rootReal, entry.name);
      if (this.activeOpDirs.has(dirAbs)) continue;

      try {
        const st = await fs.lstat(dirAbs);
        if (st.isSymbolicLink() || !st.isDirectory()) continue;

        // Cross-process guard: never delete active scratch directories whose owning OS PID is still alive
        const ownerPidPath = path.join(dirAbs, '.owner.pid');
        try {
          const rawPid = await fs.readFile(ownerPidPath, 'utf8');
          const ownerPid = Number(rawPid.trim());
          if (Number.isInteger(ownerPid) && ownerPid > 0 && ownerPid !== process.pid) {
            let pidAlive = false;
            try {
              process.kill(ownerPid, 0);
              pidAlive = true;
            } catch (sigErr: any) {
              pidAlive = sigErr?.code === 'EPERM';
            }
            if (pidAlive) {
              continue;
            }
          }
        } catch {
          // Owner PID file absent -> fall back cleanly to maxAgeMs safety threshold
        }

        if (nowMs - st.mtimeMs < thresholdMs) continue;

        await fs.rm(dirAbs, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 });
        deleted++;
      } catch (err: any) {
        errors.push({ path: dirAbs, message: err?.message ?? String(err) });
      }
    }

    return { scanned, deleted, errors };
  }
}
