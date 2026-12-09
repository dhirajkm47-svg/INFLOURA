import crypto from 'node:crypto';
import { UploadAttemptFencedError } from '@infloura/database';

export type ActiveWriterLifecyclePhase =
  | 'PROVISIONAL'
  | 'STREAMING'
  | 'RENAMING'
  | 'COMPLETING'
  | 'ABORTING'
  | 'SETTLED';

export interface ActiveUploadWriterHandle {
  readonly assetId: string;
  readonly uploadAttemptToken: string;
  readonly writerInstanceId: string;
  readonly abortController: AbortController;
  readonly settledPromise: Promise<void>;
  getActiveWriterVersion(): number | null;
  getStagingKey(): string | null;
  getStorageKey(): string | null;
  getPhase(): ActiveWriterLifecyclePhase;
  bindClaimedSync(params: {
    uploadVersion: number;
    stagingKey: string;
    storageKey: string;
  }): void;
  setPhase(phase: ActiveWriterLifecyclePhase): void;
  trackRename<T>(renamePromise: Promise<T>): Promise<T>;
  removeUnclaimedSync(): void;
  markSettled(): void;
}

export interface AbortWriterResult {
  awaitedLiveWriter: boolean;
  wasAlreadySettled: boolean;
}

/**
 * Coordinates live in-process upload writers with expiry & deletion reconciliation.
 * Guarantees deterministic pre-fence attempt lookup by (assetId, attemptToken, activeWriterVersion)
 * and prevents storage cleanup from deleting active attempt files or releasing quota while a writer
 * or in-flight rename is still running.
 */
export class ActiveUploadWriterRegistry {
  public readonly bootId: string;
  private readonly byAttemptKey = new Map<string, InternalWriterHandle>();
  private readonly byProvisionalKey = new Map<string, InternalWriterHandle>();

  constructor(options?: { bootId?: string | undefined }) {
    this.bootId = options?.bootId || `boot_${crypto.randomUUID()}`;
  }

  private static makeProvisionalKey(assetId: string, token: string): string {
    return `${assetId}:${token}`;
  }

  private static makeAttemptKey(assetId: string, token: string, version: number): string {
    return `${assetId}:${token}:v${version}`;
  }

  public getActiveCount(): number {
    return this.byProvisionalKey.size;
  }

  /**
   * Synchronously registers a provisional handle BEFORE claiming UPLOAD_IN_PROGRESS in SQLite.
   */
  public registerProvisional(assetId: string, uploadAttemptToken: string): ActiveUploadWriterHandle {
    const provKey = ActiveUploadWriterRegistry.makeProvisionalKey(assetId, uploadAttemptToken);
    if (this.byProvisionalKey.has(provKey)) {
      throw new UploadAttemptFencedError(
        `Duplicate provisional writer registration for asset "${assetId}" and token "${uploadAttemptToken}".`
      );
    }
    const handle = new InternalWriterHandle(this, assetId, uploadAttemptToken, this.bootId, provKey);
    this.byProvisionalKey.set(provKey, handle);
    return handle;
  }

  public getActiveHandle(
    assetId: string,
    uploadAttemptToken: string,
    activeWriterVersion: number
  ): ActiveUploadWriterHandle | null {
    const attemptKey = ActiveUploadWriterRegistry.makeAttemptKey(
      assetId,
      uploadAttemptToken,
      activeWriterVersion
    );
    return this.byAttemptKey.get(attemptKey) ?? null;
  }

  /**
   * Aborts a live writer identified by its PRE-FENCE activeWriterVersion and awaits its full
   * settlement (stream closure + any in-flight fs.rename + cleanup exit) before returning.
   */
  public async abortAndWait(
    assetId: string,
    uploadAttemptToken: string,
    activeWriterVersion: number,
    reason = 'Upload attempt fenced by expiry or deletion reconciler.'
  ): Promise<AbortWriterResult> {
    const attemptKey = ActiveUploadWriterRegistry.makeAttemptKey(
      assetId,
      uploadAttemptToken,
      activeWriterVersion
    );
    const handle = this.byAttemptKey.get(attemptKey);
    if (!handle) {
      return { awaitedLiveWriter: false, wasAlreadySettled: true };
    }

    if (!handle.abortController.signal.aborted) {
      handle.abortController.abort(new UploadAttemptFencedError(reason));
    }

    await handle.settledPromise;
    return { awaitedLiveWriter: true, wasAlreadySettled: false };
  }

  public async abortAllForShutdown(reason = 'Process shutting down'): Promise<void> {
    const handles = Array.from(this.byProvisionalKey.values());
    for (const h of handles) {
      if (!h.abortController.signal.aborted) {
        h.abortController.abort(new UploadAttemptFencedError(reason));
      }
    }
    await Promise.allSettled(handles.map((h) => h.settledPromise));
  }

  /** @internal */
  public _bindAttemptKey(
    assetId: string,
    token: string,
    version: number,
    handle: InternalWriterHandle
  ): string {
    const key = ActiveUploadWriterRegistry.makeAttemptKey(assetId, token, version);
    this.byAttemptKey.set(key, handle);
    return key;
  }

  /** @internal */
  public _unregister(provKey: string, attemptKey: string | null): void {
    this.byProvisionalKey.delete(provKey);
    if (attemptKey) {
      this.byAttemptKey.delete(attemptKey);
    }
  }
}

class InternalWriterHandle implements ActiveUploadWriterHandle {
  public readonly abortController = new AbortController();
  public readonly settledPromise: Promise<void>;

  private resolveSettled!: () => void;
  private isSettled = false;
  private phase: ActiveWriterLifecyclePhase = 'PROVISIONAL';
  private activeWriterVersion: number | null = null;
  private stagingKey: string | null = null;
  private storageKey: string | null = null;
  private attemptKey: string | null = null;
  private readonly inFlightRenames = new Set<Promise<unknown>>();

  constructor(
    private readonly registry: ActiveUploadWriterRegistry,
    public readonly assetId: string,
    public readonly uploadAttemptToken: string,
    public readonly writerInstanceId: string,
    private readonly provKey: string
  ) {
    this.settledPromise = new Promise<void>((resolve) => {
      this.resolveSettled = resolve;
    });
  }

  public getActiveWriterVersion(): number | null {
    return this.activeWriterVersion;
  }

  public getStagingKey(): string | null {
    return this.stagingKey;
  }

  public getStorageKey(): string | null {
    return this.storageKey;
  }

  public getPhase(): ActiveWriterLifecyclePhase {
    return this.phase;
  }

  public bindClaimedSync(params: {
    uploadVersion: number;
    stagingKey: string;
    storageKey: string;
  }): void {
    this.activeWriterVersion = params.uploadVersion;
    this.stagingKey = params.stagingKey;
    this.storageKey = params.storageKey;
    this.phase = 'STREAMING';
    this.attemptKey = this.registry._bindAttemptKey(
      this.assetId,
      this.uploadAttemptToken,
      params.uploadVersion,
      this
    );
  }

  public setPhase(phase: ActiveWriterLifecyclePhase): void {
    this.phase = phase;
  }

  public trackRename<T>(renamePromise: Promise<T>): Promise<T> {
    this.phase = 'RENAMING';
    this.inFlightRenames.add(renamePromise);
    return renamePromise.finally(() => {
      this.inFlightRenames.delete(renamePromise);
    });
  }

  public removeUnclaimedSync(): void {
    if (this.isSettled) return;
    this.isSettled = true;
    this.phase = 'SETTLED';
    this.registry._unregister(this.provKey, this.attemptKey);
    this.resolveSettled();
  }

  public markSettled(): void {
    if (this.isSettled) return;
    const finalize = () => {
      if (this.isSettled) return;
      this.isSettled = true;
      this.phase = 'SETTLED';
      this.registry._unregister(this.provKey, this.attemptKey);
      this.resolveSettled();
    };

    if (this.inFlightRenames.size > 0) {
      void Promise.allSettled(Array.from(this.inFlightRenames)).then(finalize);
    } else {
      finalize();
    }
  }
}
