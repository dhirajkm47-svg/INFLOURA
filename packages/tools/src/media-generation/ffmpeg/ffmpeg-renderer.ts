import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type {
  IVideoRenderer,
  VideoRenderInput,
  VideoRenderResult,
  ResolvedFfmpegBinaries,
  IFfmpegBinaryResolver,
} from '../types.js';
import { VideoRenderError } from '../errors.js';
import { FfmpegBinaryResolver } from './binary-resolver.js';
import { buildReelFiltergraphArguments } from './filtergraph.js';
import { probeMediaFile } from './probe.js';

export interface FfmpegVideoRendererOptions {
  binaryResolver?: IFfmpegBinaryResolver | undefined;
  timeoutMs?: number | undefined;
  allowedDurationToleranceMs?: number | undefined;
  spawnFn?: ((command: string, args: string[], options?: any) => ChildProcess) | undefined;
  isAvailable?: boolean | undefined;
  tempBaseDir?: string | undefined;
  terminationGracePeriodMs?: number | undefined;
}

/**
 * Extracts duration in milliseconds from a PCM WAV header buffer.
 */
function getWavBufferDurationMs(buffer: Buffer): number | null {
  if (buffer.length < 44) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }
  const byteRate = buffer.readUInt32LE(28);
  if (byteRate <= 0) return null;

  let offset = 36;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    if (chunkId === 'data') {
      return Math.round((chunkSize / byteRate) * 1000);
    }
    offset += 8 + chunkSize;
  }
  return null;
}

/**
 * Production-grade local-first video renderer implementing IVideoRenderer.
 * Uses FFmpeg and FFprobe via safe child-process spawning with:
 * - Deterministic vertical 9:16 canvas synthesis & kinetic subtitle burning
 * - Race-safe process lifecycle (timeout, cancellation, child termination before temp cleanup)
 * - Strict post-render FFprobe verification (streams, codecs, resolution, duration)
 * - Authoritative physical file size and SHA-256 hash calculation
 * - Explicit non-mock result discrimination (isMock: false)
 */
export class FfmpegVideoRenderer implements IVideoRenderer {
  public readonly rendererName = 'ffmpeg-video-renderer';
  public readonly isMock = false;

  private readonly binaryResolver: IFfmpegBinaryResolver;
  private readonly timeoutMs: number;
  private readonly allowedDurationToleranceMs: number;
  private readonly spawnFn: (command: string, args: string[], options?: any) => ChildProcess;
  private readonly tempBaseDir?: string | undefined;
  private readonly terminationGracePeriodMs: number;
  private _isAvailable: boolean;

  constructor(options?: FfmpegVideoRendererOptions) {
    this.binaryResolver = options?.binaryResolver ?? new FfmpegBinaryResolver();
    this.timeoutMs = options?.timeoutMs ?? 60_000;
    this.allowedDurationToleranceMs = options?.allowedDurationToleranceMs ?? 500;
    this.spawnFn = options?.spawnFn ?? spawn;
    this.tempBaseDir = options?.tempBaseDir;
    this.terminationGracePeriodMs = options?.terminationGracePeriodMs ?? 3000;
    this._isAvailable = options?.isAvailable ?? true;
  }

  /**
   * Synchronous availability indicator matching the IVideoRenderer contract.
   */
  public get isAvailable(): boolean {
    return this._isAvailable;
  }

  /**
   * Asynchronously probes binary availability via the configured binary resolver.
   */
  public async checkAvailability(): Promise<{
    isAvailable: boolean;
    binaries?: ResolvedFfmpegBinaries;
    error?: string;
  }> {
    const res = await this.binaryResolver.checkAvailability();
    this._isAvailable = res.isAvailable;
    return res;
  }

  /**
   * Renders a verified vertical 9:16 Reel MP4 from audio and kinetic ASS subtitles.
   */
  public async render(
    input: VideoRenderInput,
    options?: { signal?: AbortSignal }
  ): Promise<VideoRenderResult> {
    // 1. Validate inputs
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

    // Determine expected duration
    let durationMs = input.durationMs;
    if (durationMs === undefined) {
      if (input.audioFormat === 'wav') {
        const parsedMs = getWavBufferDurationMs(input.audioBuffer);
        if (parsedMs !== null) {
          durationMs = parsedMs;
        }
      }
    }

    if (durationMs === undefined || isNaN(durationMs) || durationMs <= 0 || durationMs > 60_000) {
      throw new VideoRenderError(
        `Invalid durationMs: ${durationMs}. Reel duration must be a finite positive number <= 60,000 ms (60 seconds).`,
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
        `Invalid canvas dimensions: width=${width}, height=${height}, fps=${fps}`,
        'UNSUPPORTED_CONFIGURATION',
        this.rendererName,
        false
      );
    }

    if (height <= width) {
      throw new VideoRenderError(
        `Vertical 9:16 aspect ratio required: height (${height}) must be greater than width (${width})`,
        'UNSUPPORTED_CONFIGURATION',
        this.rendererName,
        false
      );
    }

    // Pre-flight cancellation check
    if (options?.signal?.aborted) {
      throw new VideoRenderError(
        'Rendering cancelled by caller signal',
        'CANCELLED',
        this.rendererName,
        true
      );
    }

    // 2. Resolve binaries
    const binaries = await this.binaryResolver.resolveBinaries();

    // 3. Create isolated working directory
    const baseDir = this.tempBaseDir || os.tmpdir();
    const workDir = await fs.mkdtemp(path.join(baseDir, 'infloura-render-'));

    const audioExt = input.audioFormat || 'wav';
    const audioPath = path.join(workDir, `audio.${audioExt}`);
    const subtitleRelativeName = 'subtitles.ass';
    const subtitlePath = path.join(workDir, subtitleRelativeName);
    const finalOutputPath = input.outputFilePath
      ? path.resolve(input.outputFilePath)
      : path.join(workDir, 'rendered_reel.mp4');

    let childProcess: ChildProcess | null = null;
    let processClosedPromise: Promise<void> | null = null;
    let isProcessSpawned = false;
    let isProcessClosed = false;

    try {
      // 4. Write intermediate assets to isolated temp directory
      await fs.writeFile(audioPath, input.audioBuffer);
      await fs.writeFile(subtitlePath, input.assSubtitles, 'utf8');

      // 5. Build filtergraph arguments (using relative subtitle name to avoid Windows drive parsing issues)
      const durationSeconds = durationMs / 1000;
      const ffmpegArgs = buildReelFiltergraphArguments({
        audioFilePath: audioPath,
        subtitleFilePath: subtitleRelativeName,
        outputFilePath: finalOutputPath,
        width,
        height,
        fps,
        durationSeconds,
        backgroundColorHex: input.canvas?.backgroundColorHex,
        useRelativeSubtitlePath: true,
      });

      // 6. Spawn FFmpeg with race-safe lifecycle guards
      const maxStderrBytes = 64 * 1024; // 64 KB diagnostic limit
      let stderrAccumulated = '';
      let stderrTruncated = false;
      let settled = false;
      let terminationTriggered = false;
      let killEscalationTimer: NodeJS.Timeout | null = null;

      let resolveProcessClosed: () => void;
      processClosedPromise = new Promise<void>((r) => {
        resolveProcessClosed = r;
      });

      await new Promise<void>((resolve, reject) => {
        try {
          childProcess = this.spawnFn(binaries.ffmpegPath, ffmpegArgs, {
            cwd: workDir,
            shell: false,
          });
        } catch (err: any) {
          settled = true;
          isProcessSpawned = false;
          isProcessClosed = true;
          resolveProcessClosed!();
          return reject(
            new VideoRenderError(
              `Failed to spawn FFmpeg process: ${err.message}`,
              'RENDER_FAILED',
              this.rendererName,
              false,
              undefined,
              err
            )
          );
        }

        const child = childProcess;
        isProcessSpawned = child.pid !== undefined;

        // Bounded stderr accumulation
        child.stderr?.on('data', (chunk: Buffer) => {
          if (stderrTruncated) return;
          const text = chunk.toString();
          if (stderrAccumulated.length + text.length > maxStderrBytes) {
            stderrAccumulated += text.slice(0, maxStderrBytes - stderrAccumulated.length);
            stderrAccumulated += '\n[...stderr truncated at 64KB]';
            stderrTruncated = true;
          } else {
            stderrAccumulated += text;
          }
        });

        // Kill helper with SIGTERM -> SIGKILL escalation
        const terminateChild = () => {
          if (terminationTriggered) return;
          terminationTriggered = true;
          try {
            child.kill('SIGTERM');
            killEscalationTimer = setTimeout(() => {
              try {
                child.kill('SIGKILL');
              } catch {
                // already dead
              }
            }, 500);
            killEscalationTimer.unref?.();
          } catch {
            // ignore
          }
        };

        // Timeout handler
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          terminateChild();
          reject(
            new VideoRenderError(
              `Rendering timed out after ${this.timeoutMs}ms deadline`,
              'TIMEOUT',
              this.rendererName,
              true
            )
          );
        }, this.timeoutMs);

        // AbortSignal handler
        const onAbort = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          terminateChild();
          reject(
            new VideoRenderError(
              'Rendering cancelled by caller AbortSignal',
              'CANCELLED',
              this.rendererName,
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

        child.on('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (options?.signal) options.signal.removeEventListener('abort', onAbort);

          terminateChild();

          // Distinguish spawn failure from errors on a running process:
          // If child.pid is undefined, libuv failed to create the OS process (spawn failure).
          // Closure is immediate because no OS process was ever created.
          // If child.pid is defined, a process was created and may still be running;
          // do NOT resolve processClosedPromise here — closure must be confirmed by 'close'.
          if (child.pid === undefined) {
            isProcessSpawned = false;
            isProcessClosed = true;
            if (killEscalationTimer) {
              clearTimeout(killEscalationTimer);
              killEscalationTimer = null;
            }
            resolveProcessClosed!();
          } else {
            isProcessSpawned = true;
          }

          reject(
            new VideoRenderError(
              `FFmpeg child process error: ${err.message}`,
              'RENDER_FAILED',
              this.rendererName,
              false,
              undefined,
              err
            )
          );
        });

        child.on('close', (code, sig) => {
          isProcessClosed = true;
          if (killEscalationTimer) {
            clearTimeout(killEscalationTimer);
            killEscalationTimer = null;
          }
          resolveProcessClosed!();
          clearTimeout(timer);
          if (options?.signal) options.signal.removeEventListener('abort', onAbort);

          if (settled) return;
          settled = true;

          if (code !== 0) {
            const diag = stderrAccumulated.trim() || `Process exited with code ${code} (${sig || 'no signal'})`;
            return reject(
              new VideoRenderError(
                `FFmpeg rendering failed with exit code ${code}: ${diag}`,
                'RENDER_FAILED',
                this.rendererName,
                false,
                diag
              )
            );
          }

          resolve();
        });
      });

      // 7. Authoritatively probe rendered media with FFprobe
      const probeResult = await probeMediaFile(finalOutputPath, binaries.ffprobePath, {
        expectedDurationMs: durationMs,
        allowedDurationToleranceMs: this.allowedDurationToleranceMs,
        expectedWidth: width,
        expectedHeight: height,
        timeoutMs: 15_000,
        signal: options?.signal,
        spawnFn: this.spawnFn,
      });

      // 8. Calculate physical file size and SHA-256 hash from disk file
      const stat = await fs.stat(finalOutputPath);
      const fileBuffer = await fs.readFile(finalOutputPath);
      const sha256Hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

      // 9. Clean up intermediate audio and subtitle files
      try {
        await fs.unlink(audioPath);
        await fs.unlink(subtitlePath);
      } catch {
        // non-fatal cleanup
      }

      // If output was directed outside workDir, remove the temporary work directory
      const relToWorkDir = path.relative(workDir, finalOutputPath);
      const isOutputInsideWorkDir = !relToWorkDir.startsWith('..') && !path.isAbsolute(relToWorkDir);
      if (!isOutputInsideWorkDir) {
        try {
          await fs.rm(workDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }

      // 10. Return verified real render result
      return {
        outputFilePath: finalOutputPath,
        format: 'mp4',
        durationMs: probeResult.durationMs,
        fileSizeBytes: stat.size,
        dimensions: {
          width: probeResult.videoStream!.width!,
          height: probeResult.videoStream!.height!,
        },
        fps,
        codecs: {
          video: probeResult.videoStream!.codecName,
          audio: probeResult.audioStream!.codecName,
        },
        renderedAt: new Date().toISOString(),
        rendererName: this.rendererName,
        isMock: false,
        sha256Hash,
      };
    } catch (err) {
      // Ensure child process is confirmed closed before attempting directory cleanup
      if (processClosedPromise && isProcessSpawned && !isProcessClosed) {
        let graceTimer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            processClosedPromise,
            new Promise<void>((_, rejectTimeout) => {
              graceTimer = setTimeout(() => {
                rejectTimeout(new Error('GRACE_PERIOD_EXPIRED'));
              }, this.terminationGracePeriodMs);
            }),
          ]);
        } catch {
          // Grace period expired or closed promise threw
        } finally {
          if (graceTimer) clearTimeout(graceTimer);
        }
      }

      // If termination cannot be confirmed within grace period, preserve workspace and output files
      const activeChild = childProcess as ChildProcess | null;
      if (isProcessSpawned && !isProcessClosed && activeChild) {
        // Safe deferred cleanup ownership strategy: attach one-time eventual-close listener
        // with zero background polling or recurring intervals
        activeChild.once?.('close', async () => {
          try {
            await fs.rm(workDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
        });

        throw new VideoRenderError(
          `Process termination was not confirmed within ${this.terminationGracePeriodMs}ms grace period; cleanup was deferred to prevent file lock conflict. Workspace preserved at: ${workDir}`,
          'RENDER_FAILED',
          this.rendererName,
          false,
          'Child process may still be active. Workspace preserved at: ' + workDir,
          err
        );
      }

      // Process is confirmed closed (or was never spawned): safe to clean up temporary workspace
      try {
        await fs.rm(workDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      if (input.outputFilePath) {
        try {
          await fs.unlink(finalOutputPath);
        } catch {
          // ignore
        }
      }

      throw err;
    }
  }
}
