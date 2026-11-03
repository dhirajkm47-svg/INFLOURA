import { spawn, type ChildProcess } from 'node:child_process';
import type { FfprobeMetadata, FfprobeStreamMetadata } from '../types.js';
import { VideoRenderError } from '../errors.js';

export interface ProbeMediaFileOptions {
  expectedDurationMs?: number | undefined;
  allowedDurationToleranceMs?: number | undefined;
  expectedWidth?: number | undefined;
  expectedHeight?: number | undefined;
  expectedVideoCodec?: string | undefined;
  expectedAudioCodec?: string | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  spawnFn?: ((command: string, args: string[], options?: any) => ChildProcess) | undefined;
}

/**
 * Authoritatively probes a media file using FFprobe and validates container, streams, resolution, and duration.
 */
export async function probeMediaFile(
  filePath: string,
  ffprobePath: string,
  options?: ProbeMediaFileOptions
): Promise<FfprobeMetadata> {
  const spawnFn = options?.spawnFn ?? spawn;
  const timeoutMs = options?.timeoutMs ?? 10000;
  const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath];

  let stdout = '';
  let stderr = '';
  let settled = false;

  const ffprobePromise = new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnFn(ffprobePath, args, { shell: false });
    } catch (err: any) {
      settled = true;
      return reject(
        new VideoRenderError(
          `Failed to spawn FFprobe at "${ffprobePath}": ${err.message}`,
          'RENDER_FAILED',
          'ffprobe-probe',
          false,
          'Ensure ffprobe is executable and the path is valid.',
          err
        )
      );
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(
        new VideoRenderError(
          `FFprobe process timed out after ${timeoutMs}ms`,
          'TIMEOUT',
          'ffprobe-probe',
          true
        )
      );
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGTERM');
      reject(
        new VideoRenderError(
          'FFprobe process cancelled by caller signal',
          'CANCELLED',
          'ffprobe-probe',
          true
        )
      );
    };

    if (options?.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (options?.signal) options.signal.removeEventListener('abort', onAbort);
      reject(
        new VideoRenderError(
          `FFprobe process encountered error: ${err.message}`,
          'RENDER_FAILED',
          'ffprobe-probe',
          false,
          undefined,
          err
        )
      );
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (options?.signal) options.signal.removeEventListener('abort', onAbort);

      if (code !== 0) {
        return reject(
          new VideoRenderError(
            `FFprobe exited with non-zero exit code ${code}: ${stderr.trim() || 'No stderr emitted'}`,
            'INVALID_METADATA',
            'ffprobe-probe',
            false
          )
        );
      }

      resolve({ stdout, stderr });
    });
  });

  const { stdout: rawJson } = await ffprobePromise;

  // Parse JSON output
  let parsed: any;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err: any) {
    throw new VideoRenderError(
      `Malformed FFprobe JSON output: ${err.message}`,
      'INVALID_METADATA',
      'ffprobe-probe',
      false,
      'FFprobe returned invalid or unparseable JSON.'
    );
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.streams)) {
    throw new VideoRenderError(
      'Invalid FFprobe output structure: missing or non-array "streams" property',
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  // Extract streams
  const streams: FfprobeStreamMetadata[] = parsed.streams.map((s: any) => ({
    codecType: s.codec_type,
    codecName: s.codec_name || 'unknown',
    width: typeof s.width === 'number' ? s.width : undefined,
    height: typeof s.height === 'number' ? s.height : undefined,
    fps: s.r_frame_rate ? evalFraction(s.r_frame_rate) : undefined,
    sampleRate: s.sample_rate ? parseInt(s.sample_rate, 10) : undefined,
    channels: typeof s.channels === 'number' ? s.channels : undefined,
    durationMs: s.duration ? Math.round(parseFloat(s.duration) * 1000) : undefined,
  }));

  const videoStream = streams.find((s) => s.codecType === 'video');
  const audioStream = streams.find((s) => s.codecType === 'audio');

  if (!videoStream) {
    throw new VideoRenderError(
      'Missing video stream: output media contains no video stream',
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  if (!audioStream) {
    throw new VideoRenderError(
      'Missing audio stream: output media contains no audio stream',
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  // Codec validation (DEF-54.2.2: ensure probed codecs match expected output codecs)
  const expectedVideoCodec = (options?.expectedVideoCodec ?? 'h264').toLowerCase();
  if (!videoStream.codecName || videoStream.codecName.toLowerCase() !== expectedVideoCodec) {
    throw new VideoRenderError(
      `Unsupported or unexpected video codec: expected "${expectedVideoCodec}", got "${videoStream.codecName || 'unknown'}"`,
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  const expectedAudioCodec = (options?.expectedAudioCodec ?? 'aac').toLowerCase();
  if (!audioStream.codecName || audioStream.codecName.toLowerCase() !== expectedAudioCodec) {
    throw new VideoRenderError(
      `Unsupported or unexpected audio codec: expected "${expectedAudioCodec}", got "${audioStream.codecName || 'unknown'}"`,
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  // Dimension validation
  if (!videoStream.width || !videoStream.height) {
    throw new VideoRenderError(
      'Missing video dimensions in probed stream metadata',
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  if (videoStream.height <= videoStream.width) {
    throw new VideoRenderError(
      `Invalid video aspect ratio: height (${videoStream.height}) must be greater than width (${videoStream.width}) for vertical Reels`,
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  if (options?.expectedWidth && videoStream.width !== options.expectedWidth) {
    throw new VideoRenderError(
      `Video width mismatch: probed width is ${videoStream.width}, expected ${options.expectedWidth}`,
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  if (options?.expectedHeight && videoStream.height !== options.expectedHeight) {
    throw new VideoRenderError(
      `Video height mismatch: probed height is ${videoStream.height}, expected ${options.expectedHeight}`,
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  // Duration validation (DEF-54.2.2: treat "N/A" format duration as unavailable with safe stream fallback)
  const formatDurationRaw = parsed.format?.duration;
  const isFormatDurationValid =
    typeof formatDurationRaw === 'string' &&
    formatDurationRaw.trim() !== '' &&
    formatDurationRaw.trim().toUpperCase() !== 'N/A' &&
    !isNaN(parseFloat(formatDurationRaw));

  let durationMs: number;
  if (isFormatDurationValid) {
    durationMs = Math.round(parseFloat(formatDurationRaw) * 1000);
  } else if (typeof videoStream.durationMs === 'number' && videoStream.durationMs > 0) {
    durationMs = videoStream.durationMs;
  } else if (typeof audioStream.durationMs === 'number' && audioStream.durationMs > 0) {
    durationMs = audioStream.durationMs;
  } else {
    throw new VideoRenderError(
      'Missing or unavailable container duration in probed metadata (format duration is unavailable or N/A and stream duration is missing)',
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  if (isNaN(durationMs) || durationMs <= 0) {
    throw new VideoRenderError(
      `Invalid probed duration: ${durationMs}`,
      'INVALID_METADATA',
      'ffprobe-probe',
      false
    );
  }

  if (options?.expectedDurationMs !== undefined) {
    const tolerance = options.allowedDurationToleranceMs ?? 500;
    const diff = Math.abs(durationMs - options.expectedDurationMs);
    if (diff > tolerance) {
      throw new VideoRenderError(
        `Duration out of tolerance: probed duration ${durationMs}ms differs from expected ${options.expectedDurationMs}ms by ${diff}ms (allowed tolerance ±${tolerance}ms)`,
        'INVALID_METADATA',
        'ffprobe-probe',
        false
      );
    }
  }

  const sizeBytes = parsed.format?.size ? parseInt(parsed.format.size, 10) : 0;

  return {
    formatName: parsed.format?.format_name || 'mp4',
    durationMs,
    sizeBytes,
    streams,
    videoStream,
    audioStream,
  };
}

function evalFraction(fractionStr: string): number | undefined {
  if (!fractionStr || !fractionStr.includes('/')) return undefined;
  const [numStr, denStr] = fractionStr.split('/');
  const num = parseFloat(numStr || '');
  const den = parseFloat(denStr || '');
  if (!isNaN(num) && !isNaN(den) && den > 0) {
    return Math.round((num / den) * 100) / 100;
  }
  return undefined;
}
