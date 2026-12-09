export type TtsErrorCode =
  | 'PROVIDER_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'INVALID_INPUT'
  | 'NETWORK_ERROR'
  | 'SYNTHESIS_FAILED';

export class TtsSynthesisError extends Error {
  constructor(
    message: string,
    public readonly code: TtsErrorCode,
    public readonly providerName: string,
    public readonly isRetryable: boolean = false,
    public override readonly cause?: unknown
  ) {
    super(`[${providerName}] TTS Synthesis Failed (${code}): ${message}`);
    this.name = 'TtsSynthesisError';
  }
}

export class SubtitleTimingValidationError extends Error {
  constructor(
    message: string,
    public readonly cueIndex?: number,
    public readonly code?: string
  ) {
    super(`Subtitle Timing Validation Failed: ${message}${cueIndex !== undefined ? ` at cue #${cueIndex}` : ''}`);
    this.name = 'SubtitleTimingValidationError';
  }
}

export type VideoRenderErrorCode =
  | 'BINARY_NOT_FOUND'
  | 'UNSUPPORTED_CONFIGURATION'
  | 'RENDER_FAILED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'INVALID_METADATA'
  | 'ASSET_EXISTS'
  | 'INVALID_INPUT'
  | 'INVALID_AUDIO'
  | 'DURATION_EXCEEDED'
  | 'INVALID_CANVAS'
  | 'VERIFICATION_FAILED'
  | 'CONCURRENCY_CONFLICT'
  | 'INSUFFICIENT_DISK_SPACE';

export class VideoRenderError extends Error {
  constructor(
    message: string,
    public readonly code: VideoRenderErrorCode,
    public readonly rendererName: string = 'ffmpeg-renderer',
    public readonly isRetryable: boolean = false,
    public readonly diagnosticHint?: string,
    public override readonly cause?: unknown
  ) {
    const hintSuffix = diagnosticHint ? ` (Hint: ${diagnosticHint})` : '';
    super(`[${rendererName}] Video Render Failed (${code}): ${message}${hintSuffix}`);
    this.name = 'VideoRenderError';
  }
}

export class DraftConcurrencyConflictError extends VideoRenderError {
  constructor(message = 'Draft was modified concurrently during rendering; commit rejected.') {
    super(message, 'CONCURRENCY_CONFLICT', 'ReelMediaOrchestrator', false);
    this.name = 'DraftConcurrencyConflictError';
  }
}

export class MediaAssetAlreadyExistsError extends VideoRenderError {
  constructor(draftId: string, message?: string) {
    super(
      message || `Draft "${draftId}" already possesses a valid, verified media asset on disk. Use overwriteExisting: true to replace.`,
      'ASSET_EXISTS',
      'ReelMediaOrchestrator',
      false
    );
    this.name = 'MediaAssetAlreadyExistsError';
  }
}

export class TtsSynthesisValidationError extends VideoRenderError {
  constructor(message: string, code: 'INVALID_AUDIO' | 'DURATION_EXCEEDED' | 'INVALID_INPUT' = 'INVALID_AUDIO') {
    super(message, code, 'ReelMediaOrchestrator', false);
    this.name = 'TtsSynthesisValidationError';
  }
}
