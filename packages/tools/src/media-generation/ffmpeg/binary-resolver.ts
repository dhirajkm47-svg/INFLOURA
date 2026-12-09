import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  IFfmpegBinaryResolver,
  ResolvedFfmpegBinaries,
  FfmpegBinaryResolverOptions,
  FfmpegCapabilitiesReport,
} from '../types.js';
import { VideoRenderError } from '../errors.js';

/**
 * Case-insensitively retrieve an environment variable from a record.
 * Handles mixed-case variations across platforms (e.g. 'PATH', 'Path', 'path', 'PATHEXT', 'Pathext').
 */
function getEnvCaseInsensitive(
  env: Record<string, string | undefined>,
  targetKey: string
): string | undefined {
  const upperTarget = targetKey.toUpperCase();
  for (const [key, val] of Object.entries(env)) {
    if (key.toUpperCase() === upperTarget && val !== undefined) {
      return val;
    }
  }
  return undefined;
}

/**
 * Default filesystem PATH lookup implementation
 */
async function defaultPathLookup(
  binaryName: string,
  env: Record<string, string | undefined>
): Promise<string | null> {
  const rawPath = getEnvCaseInsensitive(env, 'PATH') || '';
  if (!rawPath) return null;

  const dirs = rawPath.split(path.delimiter).map((d) => d.trim()).filter(Boolean);
  const isWindows = process.platform === 'win32';
  const pathextRaw = getEnvCaseInsensitive(env, 'PATHEXT') || '.EXE;.CMD;.BAT';
  const pathext = isWindows
    ? pathextRaw.split(';').map((e) => e.trim().toLowerCase()).filter(Boolean)
    : [''];

  for (const dir of dirs) {
    if (isWindows && !path.extname(binaryName)) {
      for (const ext of pathext) {
        const candidate = path.join(dir, `${binaryName}${ext}`);
        try {
          const stat = await fs.stat(candidate);
          if (stat.isFile()) return candidate;
        } catch {
          // try next extension
        }
      }
    } else {
      const candidate = path.join(dir, binaryName);
      try {
        const stat = await fs.stat(candidate);
        if (stat.isFile()) return candidate;
      } catch {
        // try next directory
      }
    }
  }

  return null;
}

/**
 * FfmpegBinaryResolver
 *
 * Independently resolves paths for `ffmpeg` and `ffprobe` using a strict priority ladder:
 * 1. Explicit constructor options (`ffmpegPath`, `ffprobePath`)
 * 2. Environment variables (`FFMPEG_PATH`, `FFPROBE_PATH`)
 * 3. System `PATH` lookup (`where.exe` / `which`)
 * 4. Project-local `.infloura/bin/` fallback
 *
 * Emits typed, diagnostic VideoRenderError('BINARY_NOT_FOUND') when either binary is missing.
 */
export class FfmpegBinaryResolver implements IFfmpegBinaryResolver {
  private readonly options: FfmpegBinaryResolverOptions;
  private readonly env: Record<string, string | undefined>;
  private readonly projectRoot: string;
  private readonly fileExistsFn: (filePath: string) => Promise<boolean>;
  private readonly pathLookupFn: (binaryName: string) => Promise<string | null>;

  constructor(options?: FfmpegBinaryResolverOptions) {
    this.options = options ?? {};
    this.env = options?.env ?? process.env;
    this.projectRoot = options?.projectRoot ?? process.cwd();
    this.fileExistsFn =
      options?.fileExistsFn ??
      (async (p: string) => {
        try {
          const stat = await fs.stat(p);
          return stat.isFile();
        } catch {
          return false;
        }
      });
    this.pathLookupFn = options?.pathLookupFn ?? ((name: string) => defaultPathLookup(name, this.env));
  }

  /**
   * Resolves both ffmpeg and ffprobe executables according to the priority ladder.
   * Throws VideoRenderError('BINARY_NOT_FOUND') with actionable hints if either is missing.
   */
  public async resolveBinaries(): Promise<ResolvedFfmpegBinaries> {
    // 1. Explicit configuration
    if (this.options.ffmpegPath && this.options.ffprobePath) {
      const ffmpegExists = await this.fileExistsFn(this.options.ffmpegPath);
      const ffprobeExists = await this.fileExistsFn(this.options.ffprobePath);

      if (ffmpegExists && ffprobeExists) {
        return {
          ffmpegPath: path.resolve(this.options.ffmpegPath),
          ffprobePath: path.resolve(this.options.ffprobePath),
          source: 'EXPLICIT',
        };
      }

      const missing: string[] = [];
      if (!ffmpegExists) missing.push(`ffmpeg (${this.options.ffmpegPath})`);
      if (!ffprobeExists) missing.push(`ffprobe (${this.options.ffprobePath})`);

      throw new VideoRenderError(
        `Explicitly configured executable not found: ${missing.join(', ')}`,
        'BINARY_NOT_FOUND',
        'ffmpeg-resolver',
        false,
        'Verify that the explicit ffmpegPath and ffprobePath point to valid executable files.'
      );
    }

    // Resolve candidates independently
    let resolvedFfmpeg: { path: string; source: ResolvedFfmpegBinaries['source'] } | null = null;
    let resolvedFfprobe: { path: string; source: ResolvedFfmpegBinaries['source'] } | null = null;

    // A. Explicit single candidate
    if (this.options.ffmpegPath && (await this.fileExistsFn(this.options.ffmpegPath))) {
      resolvedFfmpeg = { path: path.resolve(this.options.ffmpegPath), source: 'EXPLICIT' };
    }
    if (this.options.ffprobePath && (await this.fileExistsFn(this.options.ffprobePath))) {
      resolvedFfprobe = { path: path.resolve(this.options.ffprobePath), source: 'EXPLICIT' };
    }

    // B. Environment variables (FFMPEG_PATH, FFPROBE_PATH)
    const envFfmpeg = getEnvCaseInsensitive(this.env, 'FFMPEG_PATH');
    const envFfprobe = getEnvCaseInsensitive(this.env, 'FFPROBE_PATH');

    if (!resolvedFfmpeg && envFfmpeg && (await this.fileExistsFn(envFfmpeg))) {
      resolvedFfmpeg = { path: path.resolve(envFfmpeg), source: 'ENV' };
    }
    if (!resolvedFfprobe && envFfprobe && (await this.fileExistsFn(envFfprobe))) {
      resolvedFfprobe = { path: path.resolve(envFfprobe), source: 'ENV' };
    }

    // C. System PATH lookup
    if (!resolvedFfmpeg) {
      const systemPath = await this.pathLookupFn('ffmpeg');
      if (systemPath && (await this.fileExistsFn(systemPath))) {
        resolvedFfmpeg = { path: path.resolve(systemPath), source: 'SYSTEM_PATH' };
      }
    }
    if (!resolvedFfprobe) {
      const systemPath = await this.pathLookupFn('ffprobe');
      if (systemPath && (await this.fileExistsFn(systemPath))) {
        resolvedFfprobe = { path: path.resolve(systemPath), source: 'SYSTEM_PATH' };
      }
    }

    // D. Project-local .infloura/bin/ fallback
    const isWindows = process.platform === 'win32';
    const localBinDir = path.join(this.projectRoot, '.infloura', 'bin');

    if (!resolvedFfmpeg) {
      const localFfmpeg = path.join(localBinDir, isWindows ? 'ffmpeg.exe' : 'ffmpeg');
      if (await this.fileExistsFn(localFfmpeg)) {
        resolvedFfmpeg = { path: path.resolve(localFfmpeg), source: 'PROJECT_LOCAL' };
      }
    }
    if (!resolvedFfprobe) {
      const localFfprobe = path.join(localBinDir, isWindows ? 'ffprobe.exe' : 'ffprobe');
      if (await this.fileExistsFn(localFfprobe)) {
        resolvedFfprobe = { path: path.resolve(localFfprobe), source: 'PROJECT_LOCAL' };
      }
    }

    // Check resolution results
    if (resolvedFfmpeg && resolvedFfprobe) {
      const finalSource: ResolvedFfmpegBinaries['source'] =
        resolvedFfmpeg.source === resolvedFfprobe.source ? resolvedFfmpeg.source : 'ENV';

      return {
        ffmpegPath: resolvedFfmpeg.path,
        ffprobePath: resolvedFfprobe.path,
        source: finalSource,
      };
    }

    // Diagnostic reporting for partial or total failure
    const diagnosticHint =
      'Install FFmpeg on your system (e.g. "winget install Gyan.FFmpeg" on Windows, "brew install ffmpeg" on macOS, or "apt install ffmpeg" on Linux) or configure the FFMPEG_PATH and FFPROBE_PATH environment variables.';

    if (resolvedFfmpeg && !resolvedFfprobe) {
      throw new VideoRenderError(
        `FFprobe executable could not be resolved (FFmpeg found at "${resolvedFfmpeg.path}"). Both executables are required for video compositing and authoritative duration verification.`,
        'BINARY_NOT_FOUND',
        'ffmpeg-resolver',
        false,
        diagnosticHint
      );
    }

    if (!resolvedFfmpeg && resolvedFfprobe) {
      throw new VideoRenderError(
        `FFmpeg executable could not be resolved (FFprobe found at "${resolvedFfprobe.path}"). Both executables are required for video compositing and authoritative duration verification.`,
        'BINARY_NOT_FOUND',
        'ffmpeg-resolver',
        false,
        diagnosticHint
      );
    }

    throw new VideoRenderError(
      'Neither FFmpeg nor FFprobe executables could be resolved from explicit options, environment variables (FFMPEG_PATH, FFPROBE_PATH), system PATH, or project-local (.infloura/bin).',
      'BINARY_NOT_FOUND',
      'ffmpeg-resolver',
      false,
      diagnosticHint
    );
  }

  /**
   * Safely checks binary availability without throwing.
   */
  public async checkAvailability(): Promise<{
    isAvailable: boolean;
    binaries?: ResolvedFfmpegBinaries;
    error?: string;
  }> {
    try {
      const binaries = await this.resolveBinaries();
      return { isAvailable: true, binaries };
    } catch (err: any) {
      return { isAvailable: false, error: err.message };
    }
  }

  /**
   * Executes a bounded read-only version/filter/codec capability probe against local FFmpeg & FFprobe.
   * Never invokes shells, never downloads binaries, and degrades cleanly when binaries are absent.
   */
  public async probeCapabilities(options?: {
    spawnFn?: ((command: string, args: string[], options?: any) => ChildProcess) | undefined;
    timeoutMs?: number | undefined;
  }): Promise<FfmpegCapabilitiesReport> {
    const avail = await this.checkAvailability();
    const diagnosticHint =
      'Install FFmpeg & FFprobe (e.g. "winget install Gyan.FFmpeg" on Windows, "brew install ffmpeg" on macOS, or "apt install ffmpeg" on Linux) or set FFMPEG_PATH / FFPROBE_PATH.';

    if (!avail.isAvailable || !avail.binaries) {
      return {
        isAvailable: false,
        ffmpegAvailable: false,
        ffprobeAvailable: false,
        codecs: { libx264: false, aac: false },
        filters: {
          ass: false,
          subtitles: false,
          xfade: false,
          acrossfade: false,
          ebur128: false,
          silencedetect: false,
          blackdetect: false,
          freezedetect: false,
        },
        diagnosticHint,
        error: avail.error,
      };
    }

    const spawnFn = options?.spawnFn ?? spawn;
    const timeoutMs = Math.min(10_000, Math.max(500, options?.timeoutMs ?? 4_000));

    const runBounded = (cmd: string, args: string[]): Promise<string> =>
      new Promise((resolve, reject) => {
        let out = '';
        let settled = false;
        const child = spawnFn(cmd, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
          reject(new Error(`Capability probe timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        const onChunk = (c: Buffer) => {
          if (out.length < 131_072) {
            out += c.toString('utf-8');
          }
        };
        child.stdout?.on('data', onChunk);
        child.stderr?.on('data', onChunk);
        child.once('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        });
        child.once('exit', (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (code === 0) resolve(out);
          else reject(new Error(`Probe exited with code ${code}`));
        });
      });

    try {
      const [ffmpegVerRaw, ffprobeVerRaw, encodersRaw, filtersRaw] = await Promise.all([
        runBounded(avail.binaries.ffmpegPath, ['-version']),
        runBounded(avail.binaries.ffprobePath, ['-version']),
        runBounded(avail.binaries.ffmpegPath, ['-hide_banner', '-encoders']),
        runBounded(avail.binaries.ffmpegPath, ['-hide_banner', '-filters']),
      ]);

      const firstLine = (s: string) => s.split(/\r?\n/)[0]?.trim() || undefined;
      return {
        isAvailable: true,
        ffmpegAvailable: true,
        ffprobeAvailable: true,
        source: avail.binaries.source,
        ffmpegVersion: firstLine(ffmpegVerRaw),
        ffprobeVersion: firstLine(ffprobeVerRaw),
        codecs: {
          libx264: /\blibx264\b/i.test(encodersRaw),
          aac: /\baac\b/i.test(encodersRaw),
        },
        filters: {
          ass: /\bass\b/i.test(filtersRaw),
          subtitles: /\bsubtitles\b/i.test(filtersRaw),
          xfade: /\bxfade\b/i.test(filtersRaw),
          acrossfade: /\bacrossfade\b/i.test(filtersRaw),
          ebur128: /\bebur128\b/i.test(filtersRaw),
          silencedetect: /\bsilencedetect\b/i.test(filtersRaw),
          blackdetect: /\bblackdetect\b/i.test(filtersRaw),
          freezedetect: /\bfreezedetect\b/i.test(filtersRaw),
        },
      };
    } catch (err: unknown) {
      return {
        isAvailable: false,
        ffmpegAvailable: true,
        ffprobeAvailable: true,
        source: avail.binaries.source,
        codecs: { libx264: false, aac: false },
        filters: {
          ass: false,
          subtitles: false,
          xfade: false,
          acrossfade: false,
          ebur128: false,
          silencedetect: false,
          blackdetect: false,
          freezedetect: false,
        },
        diagnosticHint,
        error: err instanceof Error ? err.message : 'Capability probe failed',
      };
    }
  }
}
