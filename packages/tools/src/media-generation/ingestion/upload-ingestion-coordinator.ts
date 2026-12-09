import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import type { MediaAsset, VerifiedMediaMetadata } from '@infloura/schemas';
import {
  MediaAssetNotFoundError,
  MediaAssetStateConflictError,
  UploadAttemptFencedError,
  type IMediaAssetRepository,
} from '@infloura/database';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import {
  DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS,
  getMaxUploadBytesForKind,
  type SourceMediaValidationLimits,
} from '../validation/limits.js';
import {
  inspectSourceFileSignature,
  SourceMediaSignatureError,
} from '../validation/signature-inspector.js';
import type { ActiveUploadWriterRegistry } from './active-upload-writer-registry.js';
import { purgeKeysAndVerifyAbsence } from './media-asset-reconciler.js';

export interface UploadPutTestHooks {
  beforeRenameHook?: (() => Promise<void>) | undefined;
  afterRenameHook?: (() => Promise<void>) | undefined;
}

export interface ExecuteUploadPutParams {
  assetId: string;
  workspaceId: string;
  stream: Readable;
  actorSubject: string;
  signal?: AbortSignal | undefined;
  testHooks?: UploadPutTestHooks | undefined;
}

export interface UploadIngestionCoordinatorOptions {
  assetRepo: IMediaAssetRepository;
  store: IStreamingMediaObjectStore;
  writerRegistry: ActiveUploadWriterRegistry;
  limits?: SourceMediaValidationLimits | undefined;
}

/**
 * Coordinates safe PUT upload execution:
 * 1. Synchronous provisional writer registration before UPLOAD_IN_PROGRESS becomes visible in SQLite.
 * 2. Streaming write to staging with byte caps & SHA-256 hashing.
 * 3. Pre-commit pure-JS signature/container inspection in O(1) RAM before promote rename.
 * 4. Non-yielding ownership verification + tracked in-flight rename.
 * 5. Full 6-phase abort cleanup & fail-closed quota preservation.
 */
export class UploadIngestionCoordinator {
  private readonly assetRepo: IMediaAssetRepository;
  private readonly store: IStreamingMediaObjectStore;
  private readonly writerRegistry: ActiveUploadWriterRegistry;
  private readonly limits: SourceMediaValidationLimits;

  constructor(options: UploadIngestionCoordinatorOptions) {
    this.assetRepo = options.assetRepo;
    this.store = options.store;
    this.writerRegistry = options.writerRegistry;
    this.limits = options.limits ?? DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS;
  }

  public async executeUploadPut(params: ExecuteUploadPutParams): Promise<MediaAsset> {
    const existing = await this.assetRepo.getByIdInWorkspace(params.assetId, params.workspaceId);
    if (!existing) {
      throw new MediaAssetNotFoundError(params.assetId, params.workspaceId);
    }

    const maxBytes = getMaxUploadBytesForKind(existing.mediaKind, this.limits);
    if (existing.expectedSizeBytes > maxBytes) {
      throw new MediaAssetStateConflictError(
        `Declared size ${existing.expectedSizeBytes} exceeds ${existing.mediaKind} limit ${maxBytes}.`
      );
    }

    const attemptToken = crypto.randomUUID();
    const handle = this.writerRegistry.registerProvisional(params.assetId, attemptToken);

    let claimedVersion = 0;
    let stagingKey = '';
    let storageKey = '';
    let claimedInDb = false;

    const onExternalAbort = () => {
      if (!handle.abortController.signal.aborted) {
        handle.abortController.abort(new Error('Upload aborted by caller signal.'));
      }
    };

    try {
      const claimed = await this.assetRepo.claimUploadPut(
        {
          assetId: params.assetId,
          workspaceId: params.workspaceId,
          writerInstanceId: this.writerRegistry.bootId,
          uploadAttemptToken: attemptToken,
          actorSubject: params.actorSubject,
        },
        {
          onClaimedInTx: (c) => {
            handle.bindClaimedSync({
              uploadVersion: c.uploadVersion,
              stagingKey: c.stagingKey,
              storageKey: c.storageKey,
            });
          },
        }
      );

      claimedInDb = true;
      claimedVersion = claimed.uploadVersion;
      stagingKey = claimed.stagingKey;
      storageKey = claimed.storageKey;

      if (params.signal) {
        if (params.signal.aborted) {
          onExternalAbort();
        } else {
          params.signal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }

      // Phase 2: Stream bytes into staging with backpressure & size/hash metering
      const staged = await this.store.putStreamToStaging({
        stagingKey,
        stream: params.stream,
        maxBytes,
        expectedBytes: claimed.asset.expectedSizeBytes,
        signal: handle.abortController.signal,
      });

      // Phase 3: Pure-JS header/container check on staging object via bounded scratch abstraction
      const sig = await this.store.withLocalScratchCopy(
        stagingKey,
        {
          workspaceId: params.workspaceId,
          maxBytes,
          expectedBytes: staged.sizeBytes,
          signal: handle.abortController.signal,
        },
        async (ctx) => inspectSourceFileSignature(ctx.filePath, claimed.asset.mediaKind)
      );

      if (claimed.asset.mediaKind === 'IMAGE') {
        const w = sig.width ?? 0;
        const h = sig.height ?? 0;
        if (
          w <= 0 ||
          h <= 0 ||
          w > this.limits.maxImageWidth ||
          h > this.limits.maxImageHeight ||
          w * h > this.limits.maxImagePixels
        ) {
          throw new SourceMediaSignatureError(
            `Image dimensions ${w}x${h} exceed limit (${this.limits.maxImageWidth}x${this.limits.maxImageHeight}).`,
            'DIMENSION_LIMIT_EXCEEDED'
          );
        }
      }

      if (params.testHooks?.beforeRenameHook) {
        await params.testHooks.beforeRenameHook();
      }

      if (handle.abortController.signal.aborted) {
        throw new UploadAttemptFencedError(
          `Upload attempt aborted/fenced before rename for asset "${params.assetId}".`
        );
      }

      // Phase 4: Zero-yield synchronous ownership check -> tracked in-flight rename
      this.assetRepo.assertUploadAttemptActiveSync({
        assetId: params.assetId,
        workspaceId: params.workspaceId,
        uploadAttemptToken: attemptToken,
        expectedUploadVersion: claimedVersion,
      });

      const renamePromise = this.store.commitStagedObject({
        stagingKey,
        storageKey,
        contentType: sig.detectedMimeType,
        expectedSizeBytes: staged.sizeBytes,
      });
      await handle.trackRename(renamePromise);

      if (params.testHooks?.afterRenameHook) {
        await params.testHooks.afterRenameHook();
      }

      if (handle.abortController.signal.aborted) {
        throw new UploadAttemptFencedError(
          `Upload attempt fenced after rename before completion for asset "${params.assetId}".`
        );
      }

      // Phase 5/6: Atomic DB completion
      handle.setPhase('COMPLETING');
      const completed = await this.assetRepo.completeUploadPut({
        assetId: params.assetId,
        workspaceId: params.workspaceId,
        uploadAttemptToken: attemptToken,
        expectedUploadVersion: claimedVersion,
        actualSizeBytes: staged.sizeBytes,
        sha256Hex: staged.sha256Hex,
        detectedMimeType: sig.detectedMimeType,
        actorSubject: params.actorSubject,
      });

      if (claimed.asset.mediaKind === 'IMAGE') {
        const imageMeta: VerifiedMediaMetadata = {
          containerFormat: sig.containerFormat,
          mediaKind: 'IMAGE',
          width: sig.width,
          height: sig.height,
          sizeBytes: staged.sizeBytes,
          sha256Hex: staged.sha256Hex,
        };
        return await this.assetRepo.markCompletedImageValidated({
          assetId: completed.id,
          workspaceId: completed.workspaceId,
          detectedMimeType: sig.detectedMimeType,
          metadata: imageMeta,
          actorSubject: params.actorSubject,
        });
      }

      return await this.assetRepo.transitionCompletedToValidationPending(
        completed.id,
        completed.workspaceId,
        params.actorSubject
      );
    } catch (err: any) {
      if (!claimedInDb) {
        handle.removeUnclaimedSync();
        throw err;
      }

      handle.setPhase('ABORTING');

      // Ensure staging & committed files for THIS attempt are removed & verified absent before quota release
      const purgeRes = await purgeKeysAndVerifyAbsence(this.store, {
        stagingKey,
        storageKey,
      });

      // Only release reservation if still unfenced in UPLOAD_IN_PROGRESS and physical absence verified!
      // If already fenced by Expiry Reconciler (EXPIRED+DELETION_PENDING), let Reconciler release once after await!
      if (purgeRes.physicalAbsenceVerified) {
        try {
          const reason =
            err instanceof SourceMediaSignatureError
              ? err.code
              : err?.code === 'SIZE_EXCEEDED' || err?.code === 'SIZE_MISMATCH'
              ? err.code
              : 'UPLOAD_ABORTED';

          await this.assetRepo.abortUploadPut({
            assetId: params.assetId,
            workspaceId: params.workspaceId,
            uploadAttemptToken: attemptToken,
            expectedUploadVersion: claimedVersion,
            reason,
            actorSubject: params.actorSubject,
            physicalAbsenceVerified: true,
          });
        } catch (abortErr: any) {
          // If already fenced (UploadAttemptFencedError), leave cleanly for Reconciler purge
          if (!(abortErr instanceof UploadAttemptFencedError)) {
            throw abortErr;
          }
        }
      }

      throw err;
    } finally {
      if (params.signal) {
        params.signal.removeEventListener('abort', onExternalAbort);
      }
      if (claimedInDb) {
        handle.markSettled();
      }
    }
  }
}
