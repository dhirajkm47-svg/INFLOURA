import fs from 'node:fs/promises';
import path from 'node:path';
import type { IContentDraftRepository } from '@infloura/database';
import type { ReconcileManagedAssetsOptions, ReconcileManagedAssetsResult } from './types.js';
import type { DraftMediaMutex } from './draft-media-mutex.js';

export const DEFAULT_ASSET_STORE_DIR = path.resolve('./.infloura/assets/reels');
/**
 * 5-minute conservative orphan safeguard threshold.
 * IMPORTANT: This threshold is strictly a conservative orphan-age safeguard for cleaning
 * abandoned files from prior crashed runs within a single-process environment.
 * It is NOT a cross-process lock, mutual exclusion primitive, or cross-process safety guarantee.
 */
export const DEFAULT_SAFETY_AGE_MS = 300_000;

/**
 * Scans the managed asset store directory, identifies unreferenced/superseded MP4 files,
 * and safely unlinks them subject to multi-tier safety guards:
 *
 * Tier 1: Files referenced by any active draft in SQLite are NEVER deleted regardless of age.
 * Tier 2: Candidate files matching active in-flight renders (activeDraftIds) are strictly preserved.
 * Tier 3: Unreferenced files are only removed if older than safetyAgeMs (conservative safeguard).
 * Cooperative Cancellation: Checks options?.signal?.aborted before inspecting each file and before unlinking.
 * Windows Fault Absorption: Filesystem errors (e.g. EBUSY on active streaming handles) are caught and ignored non-fatally.
 */
export async function reconcileManagedMediaAssets(
  draftsRepo: IContentDraftRepository,
  options?: ReconcileManagedAssetsOptions
): Promise<ReconcileManagedAssetsResult> {
  const assetStoreDir = options?.assetStoreDir ?? DEFAULT_ASSET_STORE_DIR;
  const safetyAgeMs = options?.safetyAgeMs ?? DEFAULT_SAFETY_AGE_MS;

  const readdirFn = options?.readdirFn ?? (async (d: string) => fs.readdir(d));
  const statFn = options?.statFn ?? (async (p: string) => {
    const s = await fs.stat(p);
    return { mtimeMs: s.mtimeMs };
  });
  const unlinkFn = options?.unlinkFn ?? (async (p: string) => fs.unlink(p));

  let fileNames: string[];
  try {
    fileNames = await readdirFn(assetStoreDir);
  } catch (err: any) {
    if (err.code === 'ENOENT') {
      return {
        scannedFiles: 0,
        activeReferencedFiles: 0,
        orphansRemoved: 0,
        orphansPreservedDueToAge: 0,
        orphansPreservedDueToActiveDraft: 0,
        removedPaths: [],
      };
    }
    throw err;
  }

  // Filter for managed reel files
  const managedFiles = fileNames.filter((name) => /^ast_reel_.*\.mp4$/i.test(name));

  // Query all active drafts to extract referenced file paths (Tier 1)
  const activeDrafts = await draftsRepo.list();
  const referencedPaths = new Set<string>();
  for (const draft of activeDrafts) {
    if (draft.mediaAsset?.filePath) {
      referencedPaths.add(path.resolve(draft.mediaAsset.filePath));
    }
  }

  // Resolve active in-flight draft IDs (Tier 2)
  const activeDraftSet =
    typeof options?.activeDraftIds === 'function'
      ? options.activeDraftIds()
      : (options?.activeDraftIds ?? new Set<string>());

  let activeReferencedFiles = 0;
  let orphansRemoved = 0;
  let orphansPreservedDueToAge = 0;
  let orphansPreservedDueToActiveDraft = 0;
  let orphansPreservedDueToUnidentifiableDraft = 0;
  const removedPaths: string[] = [];
  const now = Date.now();

  for (const name of managedFiles) {
    // Cooperative cancellation check before inspecting file
    if (options?.signal?.aborted) {
      break;
    }

    const fullPath = path.resolve(path.join(assetStoreDir, name));

    // Tier 1: Preserved indefinitely if referenced by any draft in SQLite
    if (referencedPaths.has(fullPath)) {
      activeReferencedFiles++;
      continue;
    }

    // Tier 2: Preserved if filename belongs to an active in-flight render in the current process
    let isActiveCandidate = false;
    for (const activeDraftId of activeDraftSet) {
      if (
        name.startsWith(`ast_reel_${activeDraftId}_`) ||
        name === `ast_reel_${activeDraftId}.mp4`
      ) {
        isActiveCandidate = true;
        break;
      }
    }
    if (isActiveCandidate) {
      orphansPreservedDueToActiveDraft++;
      continue;
    }

    // Tier 3: Unreferenced and not in-flight: check age threshold & synchronization
    try {
      const { mtimeMs } = await statFn(fullPath);
      const ageMs = now - mtimeMs;

      if (ageMs < safetyAgeMs) {
        orphansPreservedDueToAge++;
      } else {
        // Filename grammar & candidate draft extraction
        const match = name.match(/^ast_reel_(.+?)(?:_(\d{10,14})_([a-f0-9]{8}))?\.mp4$/i);
        const candidateDraftId = match ? match[1] : null;

        // Fail-closed guard: if unidentifiable, hashed, or malformed, never unlink!
        if (!candidateDraftId || candidateDraftId.startsWith('h_') || candidateDraftId.length > 190) {
          orphansPreservedDueToUnidentifiableDraft++;
          continue;
        }

        // Cooperative cancellation check before acquiring lock or unlinking
        if (options?.signal?.aborted) {
          break;
        }

        let releaseMutex: (() => void) | null = null;
        if (options?.draftMediaMutex) {
          try {
            releaseMutex = await options.draftMediaMutex.acquire(candidateDraftId, 10_000);
          } catch {
            // Lock acquisition failed or timed out: preserve candidate for next cycle
            continue;
          }
        }

        try {
          // Point-in-time SQLite reference re-check under the shared mutex
          const isStillReferenced = await draftsRepo.isMediaFilenameReferenced(name);
          if (isStillReferenced) {
            activeReferencedFiles++;
            continue;
          }

          if (options?.signal?.aborted) {
            break;
          }

          await unlinkFn(fullPath);
          orphansRemoved++;
          removedPaths.push(fullPath);
        } finally {
          releaseMutex?.();
        }
      }
    } catch {
      // Ignore stat/unlink failure for individual transient files (e.g. Windows file locking EBUSY/EPERM)
    }
  }

  return {
    scannedFiles: managedFiles.length,
    activeReferencedFiles,
    orphansRemoved,
    orphansPreservedDueToAge,
    orphansPreservedDueToActiveDraft,
    orphansPreservedDueToUnidentifiableDraft,
    removedPaths,
  };
}

export interface MediaMaintenanceServiceOptions {
  draftsRepo: IContentDraftRepository;
  assetStoreDir?: string | undefined;
  intervalMs?: number | undefined;
  safetyAgeMs?: number | undefined;
  activeDraftIds?: Set<string> | (() => Set<string>) | undefined;
  draftMediaMutex?: DraftMediaMutex | undefined;
  sweepOnStartup?: boolean | undefined;
  statFn?: ((filePath: string) => Promise<{ mtimeMs: number }>) | undefined;
  readdirFn?: ((dirPath: string) => Promise<string[]>) | undefined;
  unlinkFn?: ((filePath: string) => Promise<void>) | undefined;
  logger?: {
    info?: ((obj: any, msg: string) => void) | undefined;
    warn?: ((obj: any, msg: string) => void) | undefined;
    error?: ((obj: any, msg: string) => void) | undefined;
  } | undefined;
}

/**
 * Background maintenance service for periodic orphan-media reconciliation.
 *
 * Operational Boundary & Constraints:
 * - V1 explicitly supports only one Node.js process per managed-media directory and SQLite database boundary.
 * - Calling stop() halts the timer immediately and triggers cooperative cancellation via AbortSignal.
 * - An in-flight libuv/OS filesystem I/O call cannot be cancelled mid-operation by Node.js and runs to completion,
 *   but no further files are inspected or unlinked once aborted.
 * - A timed-out stop() will NEVER reschedule future maintenance runs or resurrect the service.
 */
export class MediaMaintenanceService {
  private readonly draftsRepo: IContentDraftRepository;
  private readonly options: MediaMaintenanceServiceOptions;
  private readonly intervalMs: number;
  private readonly safetyAgeMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private isShuttingDown = false;
  private isReconciling = false;
  private activeReconciliationPromise: Promise<ReconcileManagedAssetsResult | null> | null = null;
  private abortController: AbortController | null = null;
  private shutdownPromise: Promise<void> | null = null;

  constructor(options: MediaMaintenanceServiceOptions) {
    this.draftsRepo = options.draftsRepo;
    this.options = options;
    const interval = options.intervalMs ?? 86_400_000;
    this.intervalMs = typeof interval === 'number' && interval >= 1000 ? Math.floor(interval) : 86_400_000;
    const safetyAge = options.safetyAgeMs ?? DEFAULT_SAFETY_AGE_MS;
    this.safetyAgeMs = typeof safetyAge === 'number' && safetyAge >= 1000 ? Math.floor(safetyAge) : DEFAULT_SAFETY_AGE_MS;
  }

  public isStarted(): boolean {
    return this.running;
  }

  public getIntervalMs(): number {
    return this.intervalMs;
  }

  public getSafetyAgeMs(): number {
    return this.safetyAgeMs;
  }

  public start(): void {
    if (this.running || this.isShuttingDown) {
      return;
    }
    this.running = true;
    this.timer = setInterval(() => {
      if (!this.running || this.isShuttingDown) {
        return;
      }
      void this.runOnce().catch((err) => {
        this.options.logger?.warn?.({ err }, 'Background media maintenance run encountered an error');
      });
    }, this.intervalMs);

    if (this.options.sweepOnStartup !== false) {
      void this.runOnce().catch((err) => {
        this.options.logger?.warn?.({ err }, 'Initial startup media maintenance sweep encountered an error');
      });
    }
  }

  public async runOnce(): Promise<ReconcileManagedAssetsResult | null> {
    if (this.isShuttingDown || this.isReconciling) {
      return null;
    }

    this.isReconciling = true;
    const controller = new AbortController();
    this.abortController = controller;

    let currentPromise!: Promise<ReconcileManagedAssetsResult | null>;
    currentPromise = (async () => {
      try {
        const result = await reconcileManagedMediaAssets(this.draftsRepo, {
          assetStoreDir: this.options.assetStoreDir,
          safetyAgeMs: this.safetyAgeMs,
          activeDraftIds: this.options.activeDraftIds,
          draftMediaMutex: this.options.draftMediaMutex,
          signal: controller.signal,
          statFn: this.options.statFn,
          readdirFn: this.options.readdirFn,
          unlinkFn: this.options.unlinkFn,
        });
        return result;
      } catch (err: any) {
        this.options.logger?.warn?.({ err }, 'Reconciliation cycle failed');
        return null;
      } finally {
        this.isReconciling = false;
        if (this.abortController === controller) {
          this.abortController = null;
        }
        if (this.activeReconciliationPromise === currentPromise) {
          this.activeReconciliationPromise = null;
        }
      }
    })();

    this.activeReconciliationPromise = currentPromise;
    return currentPromise;
  }

  public async stop(timeoutMs: number = 5000): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }
    if (!this.running && !this.isReconciling) {
      return;
    }

    // Synchronously stop timers and prevent any future scheduled runs
    this.running = false;
    this.isShuttingDown = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    // Trigger cooperative cancellation of active run
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // Safe absorb
      }
    }

    const performShutdown = async () => {
      try {
        if (this.activeReconciliationPromise) {
          const timeoutPromise = new Promise((resolve) =>
            setTimeout(resolve, Math.max(10, timeoutMs))
          );
          await Promise.race([this.activeReconciliationPromise, timeoutPromise]);
        }
      } finally {
        this.isShuttingDown = false;
        this.shutdownPromise = null;
        // Invariant: this.running remains false and this.timer remains null forever
      }
    };

    this.shutdownPromise = performShutdown();
    return this.shutdownPromise;
  }
}
