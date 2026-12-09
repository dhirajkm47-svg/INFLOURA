import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MediaAsset } from '@infloura/schemas';
import type { IFfmpegBinaryResolver } from '../types.js';
import { FfmpegBinaryResolver } from '../ffmpeg/binary-resolver.js';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import { inspectImageHeaderBuffer } from '../validation/signature-inspector.js';
import type { IVideoFrameSampler, MultimodalFrameBuffer } from './multimodal-scene-analyzer.js';

export class FrameExtractionUnavailableError extends Error {
  constructor(
    message: string,
    public readonly code: 'FFMPEG_UNAVAILABLE' | 'FRAME_EXTRACTION_FAILED' | 'FRAME_SIZE_EXCEEDED'
  ) {
    super(message);
    this.name = 'FrameExtractionUnavailableError';
  }
}

export function computeDeterministicSampleTimestamps(params: {
  durationMs: number;
  maxFrames: number;
  sceneBoundariesMs?: number[] | undefined;
}): number[] {
  const count = Math.max(1, Math.min(8, Math.floor(params.maxFrames)));
  const safeMaxMs = Math.max(0, Math.floor(params.durationMs) - 50);
  if (safeMaxMs === 0) return [0];

  const chosen = new Set<number>();
  if (params.sceneBoundariesMs && params.sceneBoundariesMs.length > 0) {
    const sortedBounds = [...params.sceneBoundariesMs]
      .filter((t) => Number.isFinite(t) && t >= 0 && t <= safeMaxMs)
      .sort((a, b) => a - b);
    for (let i = 0; i < sortedBounds.length && chosen.size < count; i++) {
      const start = sortedBounds[i]!;
      const end = i + 1 < sortedBounds.length ? sortedBounds[i + 1]! : safeMaxMs;
      const midpoint = Math.min(safeMaxMs, Math.max(0, Math.floor((start + end) / 2)));
      chosen.add(midpoint);
    }
  }

  if (chosen.size < count) {
    for (let i = 0; i < count; i++) {
      const ts =
        count === 1
          ? Math.floor(safeMaxMs / 2)
          : Math.min(safeMaxMs, Math.floor(((i + 0.5) / count) * safeMaxMs));
      chosen.add(ts);
      if (chosen.size >= count) break;
    }
  }

  return Array.from(chosen).sort((a, b) => a - b).slice(0, count);
}

export interface FfmpegFrameExtractorOptions {
  binaryResolver?: IFfmpegBinaryResolver | undefined;
  spawnFn?: ((command: string, args: string[], options?: any) => ChildProcess) | undefined;
  tempBaseDir?: string | undefined;
  maxDimensionPx?: number | undefined;
  timeoutMsPerFrame?: number | undefined;
  sceneBoundariesMs?: number[] | undefined;
}

/**
 * M7.2 Real bounded local FFmpeg frame extractor implementing IVideoFrameSampler.
 * Invokes ffmpeg without shells, verifies PNG/JPEG headers, cleans temp directories unconditionally,
 * and fails cleanly with FFMPEG_UNAVAILABLE when FFmpeg binaries are not installed.
 */
export class FfmpegFrameExtractor implements IVideoFrameSampler {
  private readonly binaryResolver: IFfmpegBinaryResolver;
  private readonly spawnFn: (command: string, args: string[], options?: any) => ChildProcess;
  private readonly tempBaseDir: string;
  private readonly maxDimensionPx: number;
  private readonly timeoutMsPerFrame: number;
  private readonly sceneBoundariesMs?: number[] | undefined;

  constructor(options?: FfmpegFrameExtractorOptions) {
    this.binaryResolver = options?.binaryResolver ?? new FfmpegBinaryResolver();
    this.spawnFn = options?.spawnFn ?? spawn;
    this.tempBaseDir = options?.tempBaseDir ?? path.join(os.tmpdir(), 'infloura-frames');
    this.maxDimensionPx = Math.min(1280, Math.max(160, options?.maxDimensionPx ?? 720));
    this.timeoutMsPerFrame = Math.min(15_000, Math.max(500, options?.timeoutMsPerFrame ?? 5_000));
    this.sceneBoundariesMs = options?.sceneBoundariesMs;
  }

  public async sampleFrames(params: {
    asset: MediaAsset;
    maxFrames: number;
    maxImageBytes: number;
    store: IStreamingMediaObjectStore;
  }): Promise<MultimodalFrameBuffer[]> {
    const avail = await this.binaryResolver.checkAvailability();
    if (!avail.isAvailable || !avail.binaries?.ffmpegPath) {
      throw new FrameExtractionUnavailableError(
        'FFmpeg binary unavailable for real frame extraction.',
        'FFMPEG_UNAVAILABLE'
      );
    }
    if (!params.asset.storageKey) {
      throw new FrameExtractionUnavailableError('Asset has no local storage key.', 'FRAME_EXTRACTION_FAILED');
    }

    const durationMs = params.asset.metadataJson?.durationMs ?? 5_000;
    const timestamps = computeDeterministicSampleTimestamps({
      durationMs,
      maxFrames: params.maxFrames,
      sceneBoundariesMs: this.sceneBoundariesMs,
    });

    const maxSourceBytes = Math.max(
      params.asset.actualSizeBytes ?? params.asset.expectedSizeBytes ?? 0,
      512 * 1024 * 1024
    );

    return params.store.withLocalScratchCopy(
      params.asset.storageKey,
      {
        workspaceId: params.asset.workspaceId,
        maxBytes: maxSourceBytes,
        timeoutMs: this.timeoutMsPerFrame * timestamps.length + 5_000,
      },
      async (scratchCtx) => {
        const workDir = path.join(this.tempBaseDir, `frames_${crypto.randomUUID().slice(0, 12)}`);
        await fs.mkdir(workDir, { recursive: true });

        try {
          const results: MultimodalFrameBuffer[] = [];
          for (let i = 0; i < timestamps.length; i++) {
            const tsMs = timestamps[i]!;
            const ssSec = (tsMs / 1000).toFixed(3);
            const outFile = path.join(workDir, `frame_${i}.png`);
            const args = [
              '-y',
              '-nostdin',
              '-ss',
              ssSec,
              '-i',
              scratchCtx.filePath,
              '-frames:v',
              '1',
              '-vf',
              `scale=min(${this.maxDimensionPx}\\,iw):-2`,
              '-f',
              'image2',
              outFile,
            ];

            await new Promise<void>((resolve, reject) => {
              let settled = false;
              const child = this.spawnFn(avail.binaries!.ffmpegPath, args, {
                shell: false,
                stdio: ['ignore', 'ignore', 'pipe'],
              });
              let stderr = '';
              child.stderr?.on('data', (c: Buffer) => {
                if (stderr.length < 4096) stderr += c.toString('utf-8');
              });
              const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                try {
                  child.kill('SIGTERM');
                } catch {
                  // ignore
                }
                reject(
                  new FrameExtractionUnavailableError(
                    `Frame extraction timed out after ${this.timeoutMsPerFrame}ms`,
                    'FRAME_EXTRACTION_FAILED'
                  )
                );
              }, this.timeoutMsPerFrame);
              child.once('error', (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(
                  new FrameExtractionUnavailableError(
                    `Failed spawning FFmpeg for frame extraction: ${err.message}`,
                    'FRAME_EXTRACTION_FAILED'
                  )
                );
              });
              child.once('exit', (code) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (code === 0) resolve();
                else {
                  reject(
                    new FrameExtractionUnavailableError(
                      `Frame extraction exited with code ${code}: ${stderr.slice(-200)}`,
                      'FRAME_EXTRACTION_FAILED'
                    )
                  );
                }
              });
            });

            const buf = await fs.readFile(outFile);
            if (buf.length > params.maxImageBytes) {
              throw new FrameExtractionUnavailableError(
                `Extracted frame ${i} (${buf.length} bytes) exceeds cap (${params.maxImageBytes} bytes).`,
                'FRAME_SIZE_EXCEEDED'
              );
            }
            // Validate actual image header signature
            const sig = inspectImageHeaderBuffer(buf);
            results.push({
              timestampMs: tsMs,
              frameIndex: i,
              mimeType: sig.detectedMimeType,
              buffer: buf,
              extractionMethod: 'LOCAL_FRAME_SAMPLE',
            });
          }

          return results;
        } finally {
          await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    );
  }
}
