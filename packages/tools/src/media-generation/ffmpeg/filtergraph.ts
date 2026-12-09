import { VideoRenderError } from '../errors.js';

/**
 * Filtergraph construction options for a vertical 9:16 Reel
 */
export interface FiltergraphOptions {
  audioFilePath: string;
  subtitleFilePath: string;
  outputFilePath: string;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  backgroundColorHex?: string | undefined;
  useRelativeSubtitlePath?: boolean | undefined;
}

/**
 * Escapes arbitrary file paths for libavfilter filter arguments across Windows and POSIX.
 * Handles colons (Windows drive letters), backslashes, single quotes, brackets, and delimiters.
 */
export function escapeFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/ /g, '\\ ')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

/**
 * Builds deterministic FFmpeg command-line arguments for compositing a vertical 9:16 Reel.
 *
 * Architecture:
 * - Input 0 (lavfi): Solid color background stream formatted as width x height @ fps for (durationSeconds + 1)s.
 * - Input 1: Spoken audio track (TTS WAV/MP3).
 * - Filtergraph: Burns in ASS kinetic subtitles on the background stream.
 * - Encoding: H.264 video (libx264, yuv420p, fast preset, CRF 23) + AAC audio (128k).
 * - Synchronization: '-shortest' plus explicit output duration cap '-t' prevent FFmpeg 5.x lookahead buffering from extending the video stream beyond durationSeconds.
 * - Safety: Returns string array for child_process.spawn with shell: false.
 */
export function buildReelFiltergraphArguments(options: FiltergraphOptions): string[] {
  // 1. Validation
  if (options.width <= 0 || options.height <= 0 || options.fps <= 0) {
    throw new VideoRenderError(
      `Invalid canvas configuration: width=${options.width}, height=${options.height}, fps=${options.fps}`,
      'UNSUPPORTED_CONFIGURATION'
    );
  }

  if (options.height <= options.width) {
    throw new VideoRenderError(
      `Vertical 9:16 aspect ratio required: height (${options.height}) must be greater than width (${options.width})`,
      'UNSUPPORTED_CONFIGURATION'
    );
  }

  if (
    options.durationSeconds === undefined ||
    isNaN(options.durationSeconds) ||
    options.durationSeconds <= 0 ||
    options.durationSeconds > 60
  ) {
    throw new VideoRenderError(
      `Invalid durationSeconds: ${options.durationSeconds}. Must be a finite number > 0 and <= 60 seconds (Reels limit).`,
      'UNSUPPORTED_CONFIGURATION'
    );
  }

  if (!options.audioFilePath || !options.subtitleFilePath || !options.outputFilePath) {
    throw new VideoRenderError(
      'audioFilePath, subtitleFilePath, and outputFilePath must be non-empty strings',
      'UNSUPPORTED_CONFIGURATION'
    );
  }

  // 2. Color formatting (0xRRGGBB format for lavfi color filter)
  const rawColor = options.backgroundColorHex || '111827';
  const cleanColor = rawColor.replace(/^#/, '');
  const colorSpec = /^([0-9a-fA-F]{6})$/.test(cleanColor) ? `0x${cleanColor}` : '0x111827';

  // 3. Background keeps +1s headroom while explicit output '-t' + '-shortest' bound muxed duration accurately
  const bgDuration = (options.durationSeconds + 1).toFixed(2);
  const targetDuration = options.durationSeconds.toFixed(3);

  // 4. Subtitle argument formatting (libavfilter escaping for special characters, spaces, and delimiters)
  const subArg = escapeFilterPath(options.subtitleFilePath);

  return [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${colorSpec}:s=${options.width}x${options.height}:r=${options.fps}:d=${bgDuration}`,
    '-i',
    options.audioFilePath,
    '-filter_complex',
    `[0:v]ass=${subArg}[v]`,
    '-map',
    '[v]',
    '-map',
    '1:a',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'fast',
    '-crf',
    '23',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-shortest',
    '-t',
    targetDuration,
    options.outputFilePath,
  ];
}
