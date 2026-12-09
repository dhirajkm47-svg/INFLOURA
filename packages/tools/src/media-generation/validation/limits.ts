import type { MediaAssetKind } from '@infloura/schemas';

/**
 * Provisional, finite resource and media format limits for M4 ingestion & validation.
 * Explicitly configurable so Render Free staging keeps conservative ephemeral memory/disk limits
 * while local development can permit larger bounded files.
 */
export interface SourceMediaValidationLimits {
  maxImageBytes: number;
  maxImageWidth: number;
  maxImageHeight: number;
  maxImagePixels: number;

  maxVideoBytes: number;
  maxVideoDurationMs: number;
  maxVideoWidth: number;
  maxVideoHeight: number;
  maxVideoFps: number;
  allowedVideoCodecs: readonly string[];
  allowedVideoAudioCodecs: readonly string[];

  maxAudioBytes: number;
  maxAudioDurationMs: number;
  allowedAudioCodecs: readonly string[];

  maxAudioChannels: number;
  maxSampleRateHz: number;
  ffprobeTimeoutMs: number;
  ffprobeMaxOutputBytes: number;
  maxValidationConcurrency: number;
}

export const RENDER_FREE_STAGING_VALIDATION_LIMITS: SourceMediaValidationLimits = {
  maxImageBytes: 10 * 1024 * 1024, // 10 MiB provisional
  maxImageWidth: 4096,
  maxImageHeight: 4096,
  maxImagePixels: 16_777_216,

  maxVideoBytes: 25 * 1024 * 1024, // 25 MiB provisional for Render Free ephemeral disk
  maxVideoDurationMs: 120_000, // 120s provisional
  maxVideoWidth: 1920,
  maxVideoHeight: 1920,
  maxVideoFps: 60,
  allowedVideoCodecs: ['h264', 'hevc'],
  allowedVideoAudioCodecs: ['aac'],

  maxAudioBytes: 15 * 1024 * 1024, // 15 MiB provisional
  maxAudioDurationMs: 180_000, // 180s provisional
  allowedAudioCodecs: ['pcm_s16le', 'pcm_s24le', 'aac', 'mp3'],

  maxAudioChannels: 2,
  maxSampleRateHz: 48_000,
  ffprobeTimeoutMs: 10_000,
  ffprobeMaxOutputBytes: 1024 * 1024, // 1 MiB JSON cap
  maxValidationConcurrency: 1,
};

export const DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS: SourceMediaValidationLimits = {
  ...RENDER_FREE_STAGING_VALIDATION_LIMITS,
};

export function getMaxUploadBytesForKind(
  kind: MediaAssetKind,
  limits: SourceMediaValidationLimits = DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS
): number {
  switch (kind) {
    case 'IMAGE':
      return limits.maxImageBytes;
    case 'VIDEO':
      return limits.maxVideoBytes;
    case 'AUDIO':
      return limits.maxAudioBytes;
  }
}
