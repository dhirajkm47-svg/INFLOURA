import crypto from 'node:crypto';

export class DraftMediaMutexTimeoutError extends Error {
  constructor(draftId: string, timeoutMs: number) {
    super(`DraftMediaMutex acquisition timed out for draft "${draftId}" after ${timeoutMs}ms.`);
    this.name = 'DraftMediaMutexTimeoutError';
  }
}

export class DraftMediaMutexDestroyedError extends Error {
  constructor(message = 'DraftMediaMutex has been destroyed or is shutting down.') {
    super(message);
    this.name = 'DraftMediaMutexDestroyedError';
  }
}

interface MutexWaiter {
  leaseToken: string;
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout | null;
}

interface MutexEntry {
  leaseToken: string;
  owner: string; // draftId
  waiters: MutexWaiter[];
}

export interface DraftMediaMutexDrainOptions {
  gracePeriodMs?: number | undefined;
}

/**
 * Lightweight in-memory per-draft asynchronous mutex.
 * Provides mutual exclusion between media publishers and background sweepers
 * within a single Node.js process (Topology A).
 */
export class DraftMediaMutex {
  private readonly locks = new Map<string, MutexEntry>();
  private activeOwnerCount = 0;
  private isDraining = false;
  private isDestroyed = false;
  private drainResolvers: Array<() => void> = [];

  public getActiveOwnerCount(): number {
    return this.activeOwnerCount;
  }

  public getLockedDraftCount(): number {
    return this.locks.size;
  }

  public isLocked(draftId: string): boolean {
    return this.locks.has(draftId);
  }

  public isDestroyedState(): boolean {
    return this.isDestroyed;
  }

  public isDrainingState(): boolean {
    return this.isDraining;
  }

  /**
   * Acquires the mutex for the specified draftId.
   * If already locked, queues the caller until released or timeout expires.
   */
  public acquire(draftId: string, timeoutMs = 30_000): Promise<() => void> {
    if (this.isDestroyed) {
      return Promise.reject(new DraftMediaMutexDestroyedError('Cannot acquire mutex: instance is destroyed.'));
    }
    if (this.isDraining) {
      return Promise.reject(new DraftMediaMutexDestroyedError('Cannot acquire mutex: instance is draining for shutdown.'));
    }

    const existingEntry = this.locks.get(draftId);

    if (!existingEntry) {
      // Uncontended acquisition
      const leaseToken = crypto.randomUUID();
      this.locks.set(draftId, {
        leaseToken,
        owner: draftId,
        waiters: [],
      });
      this.activeOwnerCount++;
      return Promise.resolve(this.createRelease(draftId, leaseToken));
    }

    // Contended acquisition: enqueue waiter with bounded timeout
    return new Promise<() => void>((resolve, reject) => {
      const leaseToken = crypto.randomUUID();
      let waiter: MutexWaiter;

      const timer =
        timeoutMs > 0 && timeoutMs < Infinity
          ? setTimeout(() => {
              const currentEntry = this.locks.get(draftId);
              if (currentEntry) {
                const idx = currentEntry.waiters.indexOf(waiter);
                if (idx !== -1) {
                  currentEntry.waiters.splice(idx, 1);
                }
              }
              reject(new DraftMediaMutexTimeoutError(draftId, timeoutMs));
            }, timeoutMs)
          : null;

      waiter = {
        leaseToken,
        resolve,
        reject,
        timer,
      };

      existingEntry.waiters.push(waiter);
    });
  }

  /**
   * Factory for lease release callbacks with token validation and late-release safety.
   */
  private createRelease(draftId: string, leaseToken: string): () => void {
    let hasReleased = false;

    return () => {
      if (hasReleased) {
        return; // Idempotent execution
      }
      hasReleased = true;

      if (this.isDestroyed) {
        // Safe late release post-destroy: decrement active counter without touching locks
        if (this.activeOwnerCount > 0) {
          this.activeOwnerCount--;
        }
        return;
      }

      const entry = this.locks.get(draftId);
      // Token check: stale release callback from an expired or mismatched lease is ignored
      if (!entry || entry.leaseToken !== leaseToken) {
        return;
      }

      this.activeOwnerCount--;

      if (entry.waiters.length > 0) {
        const nextWaiter = entry.waiters.shift()!;
        if (nextWaiter.timer) {
          clearTimeout(nextWaiter.timer);
        }
        entry.leaseToken = nextWaiter.leaseToken;
        this.activeOwnerCount++;
        nextWaiter.resolve(this.createRelease(draftId, nextWaiter.leaseToken));
      } else {
        this.locks.delete(draftId);
        if (this.isDraining && this.activeOwnerCount === 0) {
          const resolvers = this.drainResolvers;
          this.drainResolvers = [];
          for (const resolve of resolvers) {
            resolve();
          }
        }
      }
    };
  }

  /**
   * Cooperatively drains active operations within the given grace period.
   * Stops accepting new acquire calls.
   */
  public async drain(options?: DraftMediaMutexDrainOptions): Promise<boolean> {
    this.isDraining = true;

    if (this.activeOwnerCount === 0) {
      return true;
    }

    const gracePeriodMs = options?.gracePeriodMs ?? 10_000;

    return new Promise<boolean>((resolve) => {
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(this.activeOwnerCount === 0);
        }
      }, gracePeriodMs);

      this.drainResolvers.push(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      });
    });
  }

  /**
   * Destroys the mutex, rejecting all pending waiters and clearing state.
   * Strictly idempotent.
   */
  public destroy(): void {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    this.isDraining = true;

    for (const entry of this.locks.values()) {
      for (const waiter of entry.waiters) {
        if (waiter.timer) {
          clearTimeout(waiter.timer);
        }
        waiter.reject(new DraftMediaMutexDestroyedError('DraftMediaMutex was destroyed while awaiting lock.'));
      }
      entry.waiters.length = 0;
    }

    this.locks.clear();

    const resolvers = this.drainResolvers;
    this.drainResolvers = [];
    for (const resolve of resolvers) {
      resolve();
    }
  }
}

export const defaultProcessDraftMediaMutex = new DraftMediaMutex();
