import fs from 'node:fs/promises';
import type { MediaAsset, VerifiedMediaMetadata } from '@infloura/schemas';
import type { IMediaAssetRepository } from '@infloura/database';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import type { IFfmpegBinaryResolver } from '../types.js';
import {
  DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS,
  type SourceMediaValidationLimits,
} from './limits.js';
import {
  inspectSourceFileSignature,
  SourceMediaSignatureError,
} from './signature-inspector.js';
import {
  probeSourceMediaAsset,
  SourceMediaProbeError,
  type ProbeSourceMediaAssetOptions,
} from './source-probe.js';

export class SourceMediaPolicyViolationError extends Error {
  constructor(
    message: string,
    public readonly reasonCode: string,
    public readonly retryable = false
  ) {
    super(message);
    this.name = 'SourceMediaPolicyViolationError';
  }
}

class AsyncSemaphore {
  private current = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  public async acquire(): Promise<() => void> {
    if (this.current < this.maxConcurrent) {
      this.current++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.release();
      };
    }

    return new Promise<() => void>((resolve) => {
      this.waiters.push(() => {
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.release();
        });
      });
    });
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
    } else if (this.current > 0) {
      this.current--;
    }
  }
}

export interface MediaValidationRunnerOptions {
  assetRepo: IMediaAssetRepository;
  store: IStreamingMediaObjectStore;
  limits?: SourceMediaValidationLimits | undefined;
  binaryResolver?: IFfmpegBinaryResolver | undefined;
  ffprobePath?: string | undefined;
  maxValidationAttempts?: number | undefined;
  leaseDurationMs?: number | undefined;
  probeFn?: ((filePath: string, opts: ProbeSourceMediaAssetOptions) => Promise<VerifiedMediaMetadata>) | undefined;
}

/**
 * Bounded-concurrency validator transitioning VALIDATION_PENDING assets through VALIDATING
 * into VALIDATED or REJECTED + DELETION_PENDING without touching the disabled M2 render worker.
 */
export class MediaValidationRunner {
  private readonly assetRepo: IMediaAssetRepository;
  private readonly store: IStreamingMediaObjectStore;
  private readonly limits: SourceMediaValidationLimits;
  private readonly binaryResolver?: IFfmpegBinaryResolver | undefined;
  private readonly ffprobePath?: string | undefined;
  private readonly maxValidationAttempts: number;
  private readonly leaseDurationMs: number;
  private readonly probeFn: (
    filePath: string,
    opts: ProbeSourceMediaAssetOptions
  ) => Promise<VerifiedMediaMetadata>;
  private readonly semaphore: AsyncSemaphore;

  constructor(options: MediaValidationRunnerOptions) {
    this.assetRepo = options.assetRepo;
    this.store = options.store;
    this.limits = options.limits ?? DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS;
    this.binaryResolver = options.binaryResolver;
    this.ffprobePath = options.ffprobePath;
    this.maxValidationAttempts = options.maxValidationAttempts ?? 3;
    this.leaseDurationMs = options.leaseDurationMs ?? 30_000;
    this.probeFn = options.probeFn ?? probeSourceMediaAsset;
    this.semaphore = new AsyncSemaphore(Math.max(1, this.limits.maxValidationConcurrency));
  }

  /**
   * Validates an already-committed source file synchronously on disk against its declared mediaKind
   * and returns verified metadata + detected MIME type. Never trusts extension or client MIME.
   */
  public async inspectAndValidateFile(params: {
    filePath: string;
    mediaKind: MediaAsset['mediaKind'];
    sha256Hex: string;
    expectedSizeBytes?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<{ metadata: VerifiedMediaMetadata; detectedMimeType: string }> {
    const release = await this.semaphore.acquire();
    try {
      const stat = await fs.lstat(params.filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new SourceMediaPolicyViolationError(
          'Validation target must be a regular non-symlink file.',
          'INVALID_TARGET_FILE',
          false
        );
      }

      const actualSize = stat.size;
      if (actualSize <= 0) {
        throw new SourceMediaPolicyViolationError('Empty file is not valid media.', 'EMPTY_FILE', false);
      }
      if (params.expectedSizeBytes !== undefined && actualSize !== params.expectedSizeBytes) {
        throw new SourceMediaPolicyViolationError(
          `Physical file size (${actualSize}) does not match recorded size (${params.expectedSizeBytes}).`,
          'SIZE_MISMATCH',
          false
        );
      }

      const signature = await inspectSourceFileSignature(params.filePath, params.mediaKind);

      if (params.mediaKind === 'IMAGE') {
        if (actualSize > this.limits.maxImageBytes) {
          throw new SourceMediaPolicyViolationError(
            `Image exceeds maximum ${this.limits.maxImageBytes} bytes.`,
            'IMAGE_SIZE_EXCEEDED',
            false
          );
        }
        const width = signature.width ?? 0;
        const height = signature.height ?? 0;
        if (
          width <= 0 ||
          height <= 0 ||
          width > this.limits.maxImageWidth ||
          height > this.limits.maxImageHeight ||
          width * height > this.limits.maxImagePixels
        ) {
          throw new SourceMediaPolicyViolationError(
            `Image dimensions ${width}x${height} exceed maximum allowed (${this.limits.maxImageWidth}x${this.limits.maxImageHeight}, ${this.limits.maxImagePixels} px).`,
            'IMAGE_DIMENSIONS_EXCEEDED',
            false
          );
        }

        const metadata: VerifiedMediaMetadata = {
          containerFormat: signature.containerFormat,
          mediaKind: 'IMAGE',
          width,
          height,
          sizeBytes: actualSize,
          sha256Hex: params.sha256Hex,
        };
        return { metadata, detectedMimeType: signature.detectedMimeType };
      }

      const maxKindBytes =
        params.mediaKind === 'VIDEO' ? this.limits.maxVideoBytes : this.limits.maxAudioBytes;
      if (actualSize > maxKindBytes) {
        throw new SourceMediaPolicyViolationError(
          `${params.mediaKind} file size (${actualSize}) exceeds limit (${maxKindBytes}).`,
          `${params.mediaKind}_SIZE_EXCEEDED`,
          false
        );
      }

      const probed = await this.probeFn(params.filePath, {
        mediaKind: params.mediaKind,
        sha256Hex: params.sha256Hex,
        sizeBytes: actualSize,
        limits: this.limits,
        ffprobePath: this.ffprobePath,
        binaryResolver: this.binaryResolver,
        timeoutMs: this.limits.ffprobeTimeoutMs,
        maxOutputBytes: this.limits.ffprobeMaxOutputBytes,
        signal: params.signal,
      });

      this.assertProbedBounds(params.mediaKind, probed);

      return {
        metadata: {
          ...probed,
          containerFormat: signature.containerFormat,
        },
        detectedMimeType: signature.detectedMimeType,
      };
    } catch (err: any) {
      if (err instanceof SourceMediaSignatureError) {
        throw new SourceMediaPolicyViolationError(err.message, err.code, false);
      }
      if (err instanceof SourceMediaProbeError) {
        throw new SourceMediaPolicyViolationError(err.message, err.code, err.retryable);
      }
      if (err instanceof SourceMediaPolicyViolationError) {
        throw err;
      }
      throw new SourceMediaPolicyViolationError(
        `Unexpected validation failure: ${err?.message || String(err)}`,
        'VALIDATION_INTERNAL_ERROR',
        false
      );
    } finally {
      release();
    }
  }

  private assertProbedBounds(mediaKind: 'VIDEO' | 'AUDIO', meta: VerifiedMediaMetadata): void {
    if (mediaKind === 'VIDEO') {
      if (!meta.videoCodec || !this.limits.allowedVideoCodecs.includes(meta.videoCodec.toLowerCase())) {
        throw new SourceMediaPolicyViolationError(
          `Unsupported video codec "${meta.videoCodec || 'none'}".`,
          'UNSUPPORTED_VIDEO_CODEC',
          false
        );
      }
      if (!meta.width || !meta.height) {
        throw new SourceMediaPolicyViolationError(
          'Missing video stream dimensions.',
          'MISSING_VIDEO_DIMENSIONS',
          false
        );
      }
      if (meta.width > this.limits.maxVideoWidth || meta.height > this.limits.maxVideoHeight) {
        throw new SourceMediaPolicyViolationError(
          `Video dimensions ${meta.width}x${meta.height} exceed max ${this.limits.maxVideoWidth}x${this.limits.maxVideoHeight}.`,
          'VIDEO_DIMENSIONS_EXCEEDED',
          false
        );
      }
      if (meta.fps !== undefined && meta.fps > this.limits.maxVideoFps) {
        throw new SourceMediaPolicyViolationError(
          `Video frame rate ${meta.fps} fps exceeds limit ${this.limits.maxVideoFps} fps.`,
          'VIDEO_FPS_EXCEEDED',
          false
        );
      }
      if (meta.durationMs === undefined || meta.durationMs <= 0 || meta.durationMs > this.limits.maxVideoDurationMs) {
        throw new SourceMediaPolicyViolationError(
          `Video duration ${meta.durationMs ?? 'missing'}ms violates limit (${this.limits.maxVideoDurationMs}ms).`,
          'VIDEO_DURATION_OUT_OF_BOUNDS',
          false
        );
      }
      if (meta.audioCodec !== undefined) {
        if (!this.limits.allowedVideoAudioCodecs.includes(meta.audioCodec.toLowerCase())) {
          throw new SourceMediaPolicyViolationError(
            `Unsupported video audio-track codec "${meta.audioCodec}".`,
            'UNSUPPORTED_AUDIO_CODEC',
            false
          );
        }
        this.assertAudioTrackBounds(meta);
      }
      return;
    }

    // AUDIO
    if (meta.videoCodec !== undefined) {
      // Reject unexpected non-album-art video streams masquerading in audio assets unless explicit
      throw new SourceMediaPolicyViolationError(
        `Audio asset contains unexpected video stream codec "${meta.videoCodec}".`,
        'UNEXPECTED_VIDEO_STREAM_IN_AUDIO',
        false
      );
    }
    if (!meta.audioCodec || !this.limits.allowedAudioCodecs.includes(meta.audioCodec.toLowerCase())) {
      throw new SourceMediaPolicyViolationError(
        `Unsupported audio codec "${meta.audioCodec || 'none'}".`,
        'UNSUPPORTED_AUDIO_CODEC',
        false
      );
    }
    if (meta.durationMs === undefined || meta.durationMs <= 0 || meta.durationMs > this.limits.maxAudioDurationMs) {
      throw new SourceMediaPolicyViolationError(
        `Audio duration ${meta.durationMs ?? 'missing'}ms violates limit (${this.limits.maxAudioDurationMs}ms).`,
        'AUDIO_DURATION_OUT_OF_BOUNDS',
        false
      );
    }
    this.assertAudioTrackBounds(meta);
  }

  private assertAudioTrackBounds(meta: VerifiedMediaMetadata): void {
    if (meta.audioChannels !== undefined && meta.audioChannels > this.limits.maxAudioChannels) {
      throw new SourceMediaPolicyViolationError(
        `Audio channel count ${meta.audioChannels} exceeds maximum ${this.limits.maxAudioChannels}.`,
        'AUDIO_CHANNELS_EXCEEDED',
        false
      );
    }
    if (meta.sampleRate !== undefined && meta.sampleRate > this.limits.maxSampleRateHz) {
      throw new SourceMediaPolicyViolationError(
        `Audio sample rate ${meta.sampleRate}Hz exceeds maximum ${this.limits.maxSampleRateHz}Hz.`,
        'AUDIO_SAMPLE_RATE_EXCEEDED',
        false
      );
    }
  }

  /**
   * Claims and validates a VALIDATION_PENDING / lease-expired asset cleanly via repository lease fencing.
   */
  public async validatePendingAsset(
    assetId: string,
    workspaceId: string,
    actorSubject = 'media_validation_runner',
    signal?: AbortSignal
  ): Promise<MediaAsset | null> {
    const claimed = await this.assetRepo.claimForValidation(assetId, workspaceId, actorSubject, {
      leaseDurationMs: this.leaseDurationMs,
      maxValidationAttempts: this.maxValidationAttempts,
    });

    if (!claimed) {
      return null;
    }

    if (!claimed.storageKey || !claimed.sha256Hex) {
      return this.assetRepo.finishValidationFailure({
        assetId,
        workspaceId,
        validationEpoch: claimed.validationEpoch,
        reason: 'MISSING_STORAGE_KEY_OR_HASH',
        retryable: false,
        maxValidationAttempts: this.maxValidationAttempts,
        actorSubject,
      });
    }

    try {
      const maxValidationReadBytes =
        Math.max(
          this.limits.maxVideoBytes,
          this.limits.maxAudioBytes,
          this.limits.maxImageBytes
        ) + 65_536;
      const { metadata, detectedMimeType } = await this.store.withLocalScratchCopy(
        claimed.storageKey,
        {
          workspaceId,
          maxBytes: maxValidationReadBytes,
          signal,
        },
        async (ctx) =>
          this.inspectAndValidateFile({
            filePath: ctx.filePath,
            mediaKind: claimed.mediaKind,
            sha256Hex: claimed.sha256Hex!,
            expectedSizeBytes: claimed.actualSizeBytes ?? claimed.expectedSizeBytes,
            signal,
          })
      );

      return await this.assetRepo.finishValidationSuccess({
        assetId,
        workspaceId,
        validationEpoch: claimed.validationEpoch,
        detectedMimeType,
        metadata,
        actorSubject,
      });
    } catch (err: any) {
      const reason =
        err instanceof SourceMediaPolicyViolationError
          ? err.reasonCode
          : err?.code === 'NOT_FOUND'
          ? 'OBJECT_NOT_FOUND'
          : 'VALIDATION_FAILED';
      const retryable =
        err instanceof SourceMediaPolicyViolationError ? err.retryable : Boolean(err?.retryable);

      return await this.assetRepo.finishValidationFailure({
        assetId,
        workspaceId,
        validationEpoch: claimed.validationEpoch,
        reason,
        retryable,
        maxValidationAttempts: this.maxValidationAttempts,
        actorSubject,
      });
    }
  }
}
