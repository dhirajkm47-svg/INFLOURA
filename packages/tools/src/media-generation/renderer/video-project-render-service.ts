import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VideoEditingJob, VideoRenderOutput } from '@infloura/schemas';
import { SecretSanitizer } from '@infloura/shared';
import type {
  IMediaAssetRepository,
  IVideoEdlRepository,
  IVideoRenderOutputRepository,
} from '@infloura/database';
import {
  MediaStorageTimeoutError,
  MediaUploadAbortedError,
  type IStreamingMediaObjectStore,
} from '../storage/streaming-object-store.interface.js';
import type { FfprobeMetadata, IFfmpegBinaryResolver } from '../types.js';
import { FfmpegBinaryResolver } from '../ffmpeg/binary-resolver.js';
import { probeMediaFile } from '../ffmpeg/probe.js';
import { inspectMp4ContainerStructure } from '../verification.js';
import { VideoRenderError } from '../errors.js';
import { purgeKeysAndVerifyAbsence } from '../ingestion/media-asset-reconciler.js';
import { VideoEdlCompiler, EdlCompilationError } from '../compiler/edl-compiler.js';

export interface VideoProjectRenderServiceOptions {
  edlRepo: IVideoEdlRepository;
  outputRepo: IVideoRenderOutputRepository;
  assetRepo: IMediaAssetRepository;
  store: IStreamingMediaObjectStore;
  binaryResolver?: IFfmpegBinaryResolver | undefined;
  spawnFn?: ((command: string, args: string[], options?: any) => ChildProcess) | undefined;
  probeFn?: ((filePath: string, options?: any) => Promise<FfprobeMetadata>) | undefined;
  tempBaseDir?: string | undefined;
  timeoutMs?: number | undefined;
  terminationGracePeriodMs?: number | undefined;
  allowedDurationToleranceMs?: number | undefined;
  ffmpegThreads?: number | undefined;
  maxOutputBytes?: number | undefined;
  statfsFn?: ((dirPath: string) => Promise<{ bavail: number; bsize: number }>) | undefined;
  minRequiredFreeBytes?: number | undefined;
}

function sanitizeRenderDiagnostic(raw: string): string {
  const noPaths = raw.replace(/[a-zA-Z]:\\[^\s"']+|\/(?:tmp|var|home|Users|app)[^\s"']*/g, '[PATH_REDACTED]');
  return SecretSanitizer.sanitizeString(noPaths);
}

async function withMaterializedRenderInputs<T>(
  entries: Array<{ storageKey: string; maxBytes: number }>,
  store: IStreamingMediaObjectStore,
  opts: {
    workspaceId: string;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
  },
  index: number,
  accumulated: Map<string, string>,
  callback: (resolvedInputPathsByKey: Map<string, string>, scratchSignal?: AbortSignal) => Promise<T>
): Promise<T> {
  if (index >= entries.length) {
    return callback(accumulated, opts.signal);
  }
  const entry = entries[index]!;
  return store.withLocalScratchCopy(
    entry.storageKey,
    {
      workspaceId: opts.workspaceId,
      maxBytes: entry.maxBytes,
      signal: opts.signal,
      timeoutMs: opts.timeoutMs,
    },
    async (ctx) => {
      accumulated.set(entry.storageKey, ctx.filePath);
      return withMaterializedRenderInputs(
        entries,
        store,
        { ...opts, signal: ctx.signal },
        index + 1,
        accumulated,
        callback
      );
    }
  );
}

function validateRenderExecutionArgs(args: string[]): void {
  const allowedBinaryFlags = new Set([
    '-hide_banner',
    '-y',
    '-nostdin',
    '-threads',
    '-loop',
    '-t',
    '-i',
    '-filter_complex',
    '-map',
    '-c:v',
    '-pix_fmt',
    '-preset',
    '-crf',
    '-r',
    '-c:a',
    '-b:a',
    '-ar',
    '-ac',
    '-movflags',
    '-shortest',
    '-f',
  ]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.includes('\0') || arg.includes('\r') || arg.includes('\n')) {
      throw new VideoRenderError(
        'FFmpeg argument contains prohibited control characters.',
        'UNSUPPORTED_CONFIGURATION',
        'video-project-render-service',
        false
      );
    }
    if (arg.startsWith('-') && !allowedBinaryFlags.has(arg)) {
      throw new VideoRenderError(
        `Disallowed FFmpeg flag "${arg}" rejected by strict allowlist.`,
        'UNSUPPORTED_CONFIGURATION',
        'video-project-render-service',
        false
      );
    }
  }
}

export class VideoProjectRenderService {
  private readonly edlRepo: IVideoEdlRepository;
  private readonly outputRepo: IVideoRenderOutputRepository;
  private readonly store: IStreamingMediaObjectStore;
  private readonly compiler: VideoEdlCompiler;
  private readonly binaryResolver: IFfmpegBinaryResolver;
  private readonly spawnFn: (command: string, args: string[], options?: any) => ChildProcess;
  private readonly probeFn: (
    filePath: string,
    options: { ffprobePath: string; timeoutMs?: number | undefined; spawnFn?: any }
  ) => Promise<FfprobeMetadata>;
  private readonly tempBaseDir: string;
  private readonly timeoutMs: number;
  private readonly terminationGracePeriodMs: number;
  private readonly allowedDurationToleranceMs: number;
  private readonly ffmpegThreads: number;
  private readonly maxOutputBytes: number;
  private readonly statfsFn: (dirPath: string) => Promise<{ bavail: number; bsize: number }>;
  private readonly minRequiredFreeBytes?: number | undefined;

  constructor(options: VideoProjectRenderServiceOptions) {
    this.edlRepo = options.edlRepo;
    this.outputRepo = options.outputRepo;
    this.store = options.store;
    this.compiler = new VideoEdlCompiler({
      assetRepo: options.assetRepo,
      store: options.store,
    });
    this.binaryResolver = options.binaryResolver ?? new FfmpegBinaryResolver();
    this.spawnFn = options.spawnFn ?? spawn;
    this.probeFn =
      options.probeFn ??
      ((filePath, opts) =>
        probeMediaFile(filePath, opts.ffprobePath, {
          timeoutMs: opts?.timeoutMs,
          spawnFn: opts?.spawnFn,
        }));
    this.tempBaseDir = options.tempBaseDir ?? path.join(os.tmpdir(), 'infloura-renders');
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.terminationGracePeriodMs = options.terminationGracePeriodMs ?? 3_000;
    this.allowedDurationToleranceMs = options.allowedDurationToleranceMs ?? 750;
    this.ffmpegThreads = options.ffmpegThreads ?? 1;
    this.maxOutputBytes = options.maxOutputBytes ?? 150 * 1024 * 1024;
    this.statfsFn = options.statfsFn ?? ((dirPath) => fs.statfs(dirPath));
    this.minRequiredFreeBytes = options.minRequiredFreeBytes;
  }

  public async renderJob(
    job: VideoEditingJob,
    options?: {
      signal?: AbortSignal | undefined;
      isLeaseFenced?: (() => boolean) | undefined;
    }
  ): Promise<VideoRenderOutput> {
    if (options?.signal?.aborted || options?.isLeaseFenced?.()) {
      throw new VideoRenderError('Render aborted before start.', 'CANCELLED', 'video-project-render-service', false);
    }

    // Prefetch OS disk-space stats and binary availability concurrently from start of renderJob
    const binAvailPromise = this.binaryResolver.checkAvailability().catch((err: unknown) => ({
      isAvailable: false as const,
      error: err instanceof Error ? err.message : String(err),
    }));
    const statfsPromise = (async (): Promise<number | null> => {
      try {
        let statsFs: { bavail: number; bsize: number };
        try {
          statsFs = await this.statfsFn(this.tempBaseDir);
        } catch {
          statsFs = await this.statfsFn(path.dirname(this.tempBaseDir));
        }
        const free = Number(statsFs.bavail) * Number(statsFs.bsize);
        return Number.isFinite(free) ? free : null;
      } catch {
        return null;
      }
    })();

    // 1. Load current EDL
    const edlRecord = await this.edlRepo.getCurrentRevision(job.videoProjectId, job.workspaceId);
    if (!edlRecord) {
      throw new EdlCompilationError(
        `Project "${job.videoProjectId}" has no saved EDL revision.`,
        'EDL_SCHEMA_INVALID',
        false
      );
    }

    // 2. Compile EDL deterministically
    const plan = await this.compiler.compile({
      edl: edlRecord.edlJson,
      projectId: job.videoProjectId,
      workspaceId: job.workspaceId,
    });

    const attemptNum = Math.max(1, job.totalAttempts);
    const stagingKey = `.tmp/${job.workspaceId}/renders/${job.id}/e${job.leaseEpoch}_a${attemptNum}/output.mp4.part`;
    const storageKey = `workspaces/${job.workspaceId}/renders/${job.videoProjectId}/${job.id}/e${job.leaseEpoch}_a${attemptNum}/output.mp4`;
    const estimatedBytes = Math.min(
      this.maxOutputBytes,
      Math.max(65_536, Math.ceil((plan.expectedDurationMs / 1000) * 350_000))
    );
    const requiredFree = this.minRequiredFreeBytes ?? Math.max(estimatedBytes * 2, 1024 * 1024);

    // Check prefetched disk space before reserving staging quota or spawning FFmpeg
    const freeBytes = await statfsPromise;
    if (freeBytes !== null && freeBytes < requiredFree) {
      throw new VideoRenderError(
        `Insufficient disk space for rendering (available=${freeBytes} bytes, required>=${requiredFree} bytes).`,
        'INSUFFICIENT_DISK_SPACE',
        'video-project-render-service',
        true
      );
    }

    // 3. Reserve staging output quota
    const staged = await this.outputRepo.reserveStagingOutput({
      videoProjectId: job.videoProjectId,
      videoEditingJobId: job.id,
      workspaceId: job.workspaceId,
      edlRevision: edlRecord.revision,
      compilerVersion: plan.compilerVersion,
      compilerPlanHash: plan.compilerPlanHash,
      leaseEpoch: job.leaseEpoch,
      attemptNumber: attemptNum,
      estimatedBytes,
      stagingKey,
      storageKey,
    });

    const tempDir = path.join(
      this.tempBaseDir,
      `render_${job.id}_e${job.leaseEpoch}_a${attemptNum}_${crypto.randomUUID().slice(0, 8)}`
    );

    try {
      // 4. Verify FFmpeg & FFprobe availability and prepare tempDir
      const [avail] = await Promise.all([
        binAvailPromise,
        fs.mkdir(tempDir, { recursive: true }),
      ]);

      if (!avail.isAvailable || !avail.binaries?.ffmpegPath || !avail.binaries?.ffprobePath) {
        throw new VideoRenderError(
          avail.error || 'FFmpeg/FFprobe binaries are unavailable.',
          'BINARY_NOT_FOUND',
          'video-project-render-service',
          true
        );
      }

      let subtitleFilePath: string | undefined;
      if (plan.assSubtitlesContent) {
        subtitleFilePath = path.join(tempDir, 'subtitles.ass');
        await fs.writeFile(subtitleFilePath, plan.assSubtitlesContent, 'utf-8');
      }

      const tempOutputPath = path.join(tempDir, 'output.mp4');
      const uniqueInputBytes = new Map<string, number>();
      for (const inp of plan.inputs) {
        const prev = uniqueInputBytes.get(inp.storageKey) ?? 0;
        uniqueInputBytes.set(inp.storageKey, Math.max(prev, inp.maxBytes));
      }
      if (plan.subtitleAssetStorageKey) {
        const prev = uniqueInputBytes.get(plan.subtitleAssetStorageKey) ?? 0;
        uniqueInputBytes.set(
          plan.subtitleAssetStorageKey,
          Math.max(prev, plan.subtitleAssetMaxBytes ?? 1_048_576)
        );
      }
      const uniqueEntries = Array.from(uniqueInputBytes.entries()).map(([storageKey, maxBytes]) => ({
        storageKey,
        maxBytes,
      }));

      // 5. Materialize inputs cleanly via scratch abstraction & execute FFmpeg with guaranteed LIFO cleanup
      try {
        await withMaterializedRenderInputs(
          uniqueEntries,
          this.store,
          {
            workspaceId: job.workspaceId,
            signal: options?.signal,
            timeoutMs: this.timeoutMs,
          },
          0,
          new Map<string, string>(),
          async (resolvedInputPathsByKey, scratchSignal) => {
            const args = plan.buildExecutionArgs({
              outputFilePath: tempOutputPath,
              subtitleFilePath,
              threads: this.ffmpegThreads,
              resolvedInputPathsByKey,
            });
            validateRenderExecutionArgs(args);

            await this.executeFfmpegProcess(
              avail.binaries!.ffmpegPath,
              args,
              scratchSignal ?? options?.signal
            );
          }
        );
      } catch (matErr: unknown) {
        if (matErr instanceof MediaUploadAbortedError) {
          throw new VideoRenderError(
            matErr.message,
            'CANCELLED',
            'video-project-render-service',
            false,
            undefined,
            matErr
          );
        }
        if (matErr instanceof MediaStorageTimeoutError) {
          throw new VideoRenderError(
            matErr.message,
            'TIMEOUT',
            'video-project-render-service',
            true,
            undefined,
            matErr
          );
        }
        throw matErr;
      }

      if (options?.signal?.aborted || options?.isLeaseFenced?.()) {
        throw new VideoRenderError('Render fenced or cancelled after FFmpeg exit.', 'CANCELLED', 'video-project-render-service', false);
      }

      // 6. Verify output MP4 container, streams, dimensions, codecs & duration
      const stat = await fs.stat(tempOutputPath);
      if (!stat.isFile() || stat.size <= 0) {
        throw new VideoRenderError('Rendered output MP4 is empty or missing.', 'VERIFICATION_FAILED', 'video-project-render-service', true);
      }
      if (stat.size > this.maxOutputBytes) {
        throw new VideoRenderError(`Rendered output (${stat.size} bytes) exceeds maxOutputBytes (${this.maxOutputBytes}).`, 'VERIFICATION_FAILED', 'video-project-render-service', false);
      }

      const fileBuf = await fs.readFile(tempOutputPath);
      const containerCheck = inspectMp4ContainerStructure(fileBuf);
      if (!containerCheck.isValid) {
        throw new VideoRenderError(
          containerCheck.error || 'Rendered MP4 container failed atom verification.',
          'VERIFICATION_FAILED',
          'video-project-render-service',
          true
        );
      }
      const sha256Hex = crypto.createHash('sha256').update(fileBuf).digest('hex');

      const probeMeta = await this.probeFn(tempOutputPath, {
        ffprobePath: avail.binaries.ffprobePath,
        timeoutMs: 15_000,
      });

      const videoStream = probeMeta.streams.find((s) => s.codecType === 'video');
      const audioStream = probeMeta.streams.find((s) => s.codecType === 'audio');
      if (!videoStream || !audioStream) {
        throw new VideoRenderError('Rendered MP4 is missing required video or audio stream.', 'VERIFICATION_FAILED', 'video-project-render-service', true);
      }
      if (
        videoStream.width !== plan.normalizedEdl.canvas.width ||
        videoStream.height !== plan.normalizedEdl.canvas.height
      ) {
        throw new VideoRenderError(
          `Output dimensions ${videoStream.width}x${videoStream.height} do not match EDL ${plan.normalizedEdl.canvas.width}x${plan.normalizedEdl.canvas.height}.`,
          'VERIFICATION_FAILED',
          'video-project-render-service',
          true
        );
      }
      if (Math.abs(probeMeta.durationMs - plan.expectedDurationMs) > this.allowedDurationToleranceMs) {
        throw new VideoRenderError(
          `Output duration ${probeMeta.durationMs}ms deviates from expected ${plan.expectedDurationMs}ms.`,
          'VERIFICATION_FAILED',
          'video-project-render-service',
          true
        );
      }

      // 7. Stream to object store staging & commit atomically
      const readStream = fsSync.createReadStream(tempOutputPath);
      await this.store.putStreamToStaging({
        stagingKey,
        stream: readStream,
        maxBytes: this.maxOutputBytes,
        expectedBytes: stat.size,
        signal: options?.signal,
      });

      if (options?.signal?.aborted || options?.isLeaseFenced?.()) {
        throw new VideoRenderError('Render fenced before object commit.', 'CANCELLED', 'video-project-render-service', false);
      }

      await this.store.commitStagedObject({
        stagingKey,
        storageKey,
        contentType: 'video/mp4',
        expectedSizeBytes: stat.size,
      });

      // 8. Persist committed output & finalize quota accounting
      return await this.outputRepo.commitRenderOutput({
        outputId: staged.id,
        workspaceId: job.workspaceId,
        videoEditingJobId: job.id,
        expectedLeaseEpoch: job.leaseEpoch,
        fileSizeBytes: stat.size,
        sha256Hex,
        durationMs: Math.round(probeMeta.durationMs),
        width: videoStream.width,
        height: videoStream.height,
        fps: videoStream.fps ?? plan.normalizedEdl.canvas.fpsNum / plan.normalizedEdl.canvas.fpsDen,
        videoCodec: videoStream.codecName || 'h264',
        audioCodec: audioStream.codecName || 'aac',
      });
    } catch (err) {
      const purge = await purgeKeysAndVerifyAbsence(this.store, { stagingKey, storageKey });
      try {
        await this.outputRepo.abortStagingOutput({
          outputId: staged.id,
          workspaceId: job.workspaceId,
          physicalAbsenceVerified: purge.physicalAbsenceVerified,
        });
      } catch {
        // Leave in DELETION_PENDING / STAGING if already committed or fenced
      }
      throw err;
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async executeFfmpegProcess(
    ffmpegPath: string,
    args: string[],
    signal?: AbortSignal
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new VideoRenderError('Render aborted prior to spawn.', 'CANCELLED', 'video-project-render-service', false));
        return;
      }

      const child = this.spawnFn(ffmpegPath, args, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 16_384) {
          stderr += chunk.toString('utf-8');
        }
      });

      let settled = false;
      let terminationError: Error | null = null;
      let killTimer: NodeJS.Timeout | null = null;
      let timeoutTimer: NodeJS.Timeout | null = null;

      const terminateChild = (reasonErr: Error) => {
        if (settled || terminationError) return;
        // Record termination reason before signaling child so synchronous or async 'exit' always surfaces it.
        terminationError = reasonErr;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }, this.terminationGracePeriodMs);
      };

      const onAbort = () => {
        terminateChild(
          new VideoRenderError('FFmpeg render cancelled.', 'CANCELLED', 'video-project-render-service', false)
        );
      };

      const cleanup = () => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (killTimer) {
          clearTimeout(killTimer);
          killTimer = null;
        }
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        child.off('error', onChildError);
        child.off('exit', onChildExit);
      };

      const onChildError = (err: Error) => {
        cleanup();
        if (!settled) {
          settled = true;
          reject(
            terminationError ??
              new VideoRenderError(
                `FFmpeg process error: ${err.message}`,
                'RENDER_FAILED',
                'video-project-render-service',
                true
              )
          );
        }
      };

      const onChildExit = (code: number | null, sig: NodeJS.Signals | null) => {
        cleanup();
        if (settled) return;
        settled = true;
        if (terminationError) {
          reject(terminationError);
          return;
        }
        if (code === 0) {
          resolve();
        } else {
          const cleanErr = sanitizeRenderDiagnostic(stderr.slice(-500));
          reject(
            new VideoRenderError(
              `FFmpeg exited with code=${code}, signal=${sig}: ${cleanErr}`,
              'RENDER_FAILED',
              'video-project-render-service',
              true
            )
          );
        }
      };

      child.once('error', onChildError);
      child.once('exit', onChildExit);

      timeoutTimer = setTimeout(() => {
        terminateChild(
          new VideoRenderError(
            `FFmpeg render timed out after ${this.timeoutMs}ms.`,
            'TIMEOUT',
            'video-project-render-service',
            true
          )
        );
      }, this.timeoutMs);

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) {
          onAbort();
        }
      }
    });
  }
}
