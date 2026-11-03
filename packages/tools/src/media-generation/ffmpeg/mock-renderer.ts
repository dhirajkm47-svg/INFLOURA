import type {
  IVideoRenderer,
  VideoRenderInput,
  VideoRenderResult,
} from '../types.js';
import { VideoRenderError } from '../errors.js';

/**
 * Deterministic Mock Video Renderer for CI and Unit Testing
 *
 * Implements IVideoRenderer without requiring external FFmpeg / FFprobe binaries.
 * Validates inputs, handles cancellation and simulation hooks, and emits typed VideoRenderResult payloads.
 */
export class MockVideoRenderer implements IVideoRenderer {
  public readonly rendererName = 'mock-video-renderer';
  public readonly isAvailable = true;
  public readonly isMock = true;

  public async render(
    input: VideoRenderInput,
    options?: { signal?: AbortSignal }
  ): Promise<VideoRenderResult> {
    if (!input.audioBuffer || input.audioBuffer.length === 0) {
      throw new VideoRenderError(
        'Audio buffer cannot be empty',
        'UNSUPPORTED_CONFIGURATION',
        this.rendererName,
        false
      );
    }

    if (!input.assSubtitles || input.assSubtitles.trim().length === 0) {
      throw new VideoRenderError(
        'ASS subtitle content cannot be empty',
        'UNSUPPORTED_CONFIGURATION',
        this.rendererName,
        false
      );
    }

    const width = input.canvas?.width ?? 1080;
    const height = input.canvas?.height ?? 1920;
    const fps = input.canvas?.fps ?? 30;

    if (width <= 0 || height <= 0 || fps <= 0) {
      throw new VideoRenderError(
        `Invalid canvas configuration: width=${width}, height=${height}, fps=${fps}`,
        'UNSUPPORTED_CONFIGURATION',
        this.rendererName,
        false
      );
    }

    if (options?.signal?.aborted) {
      throw new VideoRenderError(
        'Rendering cancelled by caller signal',
        'CANCELLED',
        this.rendererName,
        true
      );
    }

    // Simulation hooks
    if (input.assSubtitles.includes('[SIMULATE_TIMEOUT]')) {
      throw new VideoRenderError(
        'Mock rendering process timed out after deadline',
        'TIMEOUT',
        this.rendererName,
        true
      );
    }

    if (input.assSubtitles.includes('[SIMULATE_RENDER_FAIL]')) {
      throw new VideoRenderError(
        'Mock rendering process exited with non-zero status code 1',
        'RENDER_FAILED',
        this.rendererName,
        false
      );
    }

    const durationMs = input.durationMs ?? 3000;
    const outputFilePath = input.outputFilePath || '/mock/rendered/mock_reel_asset.mp4';

    return {
      outputFilePath,
      format: 'mp4',
      durationMs,
      fileSizeBytes: 512 * 1024,
      dimensions: { width, height },
      fps,
      codecs: {
        video: 'h264',
        audio: 'aac',
      },
      renderedAt: new Date().toISOString(),
      rendererName: this.rendererName,
      isMock: true,
    };
  }
}
