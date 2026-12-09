import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import type { MediaAssetKind, VerifiedMediaMetadata } from '@infloura/schemas';
import { FfmpegBinaryResolver } from '../ffmpeg/binary-resolver.js';
import type { IFfmpegBinaryResolver } from '../types.js';
import { DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS, type SourceMediaValidationLimits } from './limits.js';

export type SourceProbeErrorCode =
  | 'FFPROBE_UNAVAILABLE'
  | 'FFPROBE_TIMEOUT'
  | 'FFPROBE_OUTPUT_TOO_LARGE'
  | 'FFPROBE_FAILED'
  | 'INVALID_MEDIA_METADATA'
  | 'CANCELLED';

export class SourceMediaProbeError extends Error {
  constructor(
    message: string,
    public readonly code: SourceProbeErrorCode,
    public readonly retryable: boolean,
    public override readonly cause?: unknown
  ) {
    super(message);
    this.name = 'SourceMediaProbeError';
  }
}

export interface ProbeSourceMediaAssetOptions {
  mediaKind: MediaAssetKind;
  sha256Hex: string;
  sizeBytes?: number | undefined;
  limits?: SourceMediaValidationLimits | undefined;
  ffprobePath?: string | undefined;
  binaryResolver?: IFfmpegBinaryResolver | undefined;
  timeoutMs?: number | undefined;
  maxOutputBytes?: number | undefined;
  signal?: AbortSignal | undefined;
  spawnFn?: ((command: string, args: string[], options?: any) => ChildProcess) | undefined;
}

function evalFraction(fractionStr: unknown): number | undefined {
  if (typeof fractionStr !== 'string' || !fractionStr.includes('/')) return undefined;
  const [nStr, dStr] = fractionStr.split('/');
  const n = parseFloat(nStr || '');
  const d = parseFloat(dStr || '');
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0) return undefined;
  return Math.round((n / d) * 100) / 100;
}

function extractRotationDeg(stream: any): number | undefined {
  if (stream?.tags && stream.tags.rotate !== undefined) {
    const parsed = parseInt(String(stream.tags.rotate), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (Array.isArray(stream?.side_data_list)) {
    for (const sd of stream.side_data_list) {
      if (typeof sd?.rotation === 'number' && Number.isFinite(sd.rotation)) {
        return Math.round(sd.rotation);
      }
    }
  }
  return undefined;
}

function safeKillChild(child: ChildProcess): void {
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore already-exited child
  }
  const killTimer = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }, 500);
  if (typeof killTimer.unref === 'function') {
    killTimer.unref();
  }
}

/**
 * Bounded FFprobe execution for source VIDEO / AUDIO assets (completely independent of output probeMediaFile).
 * Fails closed with FFPROBE_UNAVAILABLE if ffprobe binary cannot be resolved.
 */
export async function probeSourceMediaAsset(
  filePath: string,
  options: ProbeSourceMediaAssetOptions
): Promise<VerifiedMediaMetadata> {
  const limits = options.limits ?? DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS;
  const timeoutMs = options.timeoutMs ?? limits.ffprobeTimeoutMs;
  const maxOutputBytes = options.maxOutputBytes ?? limits.ffprobeMaxOutputBytes;
  const spawnFn = options.spawnFn ?? spawn;

  let resolvedFfprobe = options.ffprobePath;
  if (!resolvedFfprobe) {
    try {
      const resolver = options.binaryResolver ?? new FfmpegBinaryResolver();
      const resolved = await resolver.resolveBinaries();
      resolvedFfprobe = resolved.ffprobePath;
    } catch (err) {
      throw new SourceMediaProbeError(
        'FFprobe binary is unavailable; cannot validate audio/video codecs and streams.',
        'FFPROBE_UNAVAILABLE',
        true,
        err
      );
    }
  }

  let actualSizeBytes = options.sizeBytes;
  if (actualSizeBytes === undefined) {
    const st = await fs.stat(filePath);
    actualSizeBytes = st.size;
  }

  const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath];

  const { stdout } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    let child: ChildProcess;
    let settled = false;
    let stdoutBytes = 0;
    const stdoutChunks: Buffer[] = [];
    let stderrStr = '';

    try {
      child = spawnFn(resolvedFfprobe!, args, { shell: false });
    } catch (err: any) {
      return reject(
        new SourceMediaProbeError(
          `Failed to spawn ffprobe: ${err?.message || String(err)}`,
          'FFPROBE_UNAVAILABLE',
          true,
          err
        )
      );
    }

    const cleanupListeners = () => {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      safeKillChild(child);
      reject(
        new SourceMediaProbeError(
          `FFprobe timed out after ${timeoutMs}ms.`,
          'FFPROBE_TIMEOUT',
          true
        )
      );
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      safeKillChild(child);
      reject(new SourceMediaProbeError('FFprobe aborted by caller signal.', 'CANCELLED', true));
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buf.byteLength;
      if (stdoutBytes > maxOutputBytes) {
        settled = true;
        cleanupListeners();
        safeKillChild(child);
        reject(
          new SourceMediaProbeError(
            `FFprobe stdout exceeded cap of ${maxOutputBytes} bytes.`,
            'FFPROBE_OUTPUT_TOO_LARGE',
            false
          )
        );
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (stderrStr.length < 4096) {
        stderrStr += chunk.toString().slice(0, 4096 - stderrStr.length);
      }
    });

    child.on('error', (err: any) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      const code = err?.code === 'ENOENT' ? 'FFPROBE_UNAVAILABLE' : 'FFPROBE_FAILED';
      reject(
        new SourceMediaProbeError(
          `FFprobe process error: ${err?.message || String(err)}`,
          code,
          code === 'FFPROBE_UNAVAILABLE',
          err
        )
      );
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (code !== 0) {
        reject(
          new SourceMediaProbeError(
            `FFprobe exited cleanly with error code ${code}: ${stderrStr.trim() || 'no stderr'}`,
            'INVALID_MEDIA_METADATA',
            false
          )
        );
        return;
      }
      resolve({ stdout: Buffer.concat(stdoutChunks).toString('utf-8'), stderr: stderrStr });
    });
  });

  let parsed: any;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    throw new SourceMediaProbeError(
      'Malformed JSON returned by FFprobe.',
      'INVALID_MEDIA_METADATA',
      false,
      err
    );
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.streams)) {
    throw new SourceMediaProbeError(
      'FFprobe JSON missing valid streams array.',
      'INVALID_MEDIA_METADATA',
      false
    );
  }

  const streams = parsed.streams as any[];
  const videoStream = streams.find((s) => s?.codec_type === 'video');
  const audioStream = streams.find((s) => s?.codec_type === 'audio');

  const formatDurationRaw = parsed.format?.duration;
  let durationMs =
    typeof formatDurationRaw === 'string' && !isNaN(parseFloat(formatDurationRaw))
      ? Math.round(parseFloat(formatDurationRaw) * 1000)
      : undefined;

  if (durationMs === undefined && typeof videoStream?.duration === 'string') {
    const d = parseFloat(videoStream.duration);
    if (!isNaN(d)) durationMs = Math.round(d * 1000);
  }
  if (durationMs === undefined && typeof audioStream?.duration === 'string') {
    const d = parseFloat(audioStream.duration);
    if (!isNaN(d)) durationMs = Math.round(d * 1000);
  }

  const rawBitRate = parsed.format?.bit_rate ? parseInt(String(parsed.format.bit_rate), 10) : undefined;
  const formatName =
    typeof parsed.format?.format_name === 'string' && parsed.format.format_name.trim().length > 0
      ? parsed.format.format_name.split(',')[0]!.trim().toLowerCase()
      : options.mediaKind === 'VIDEO'
      ? 'mp4'
      : 'audio';

  const metadata: VerifiedMediaMetadata = {
    containerFormat: formatName,
    mediaKind: options.mediaKind,
    durationMs: durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : undefined,
    width: typeof videoStream?.width === 'number' ? videoStream.width : undefined,
    height: typeof videoStream?.height === 'number' ? videoStream.height : undefined,
    fps: evalFraction(videoStream?.avg_frame_rate) ?? evalFraction(videoStream?.r_frame_rate),
    bitRate: rawBitRate !== undefined && Number.isFinite(rawBitRate) && rawBitRate >= 0 ? rawBitRate : undefined,
    videoCodec: typeof videoStream?.codec_name === 'string' ? videoStream.codec_name.toLowerCase() : undefined,
    audioCodec: typeof audioStream?.codec_name === 'string' ? audioStream.codec_name.toLowerCase() : undefined,
    audioChannels: typeof audioStream?.channels === 'number' ? audioStream.channels : undefined,
    sampleRate: audioStream?.sample_rate ? parseInt(String(audioStream.sample_rate), 10) : undefined,
    rotationDeg: extractRotationDeg(videoStream),
    sizeBytes: actualSizeBytes,
    sha256Hex: options.sha256Hex,
  };

  return metadata;
}
