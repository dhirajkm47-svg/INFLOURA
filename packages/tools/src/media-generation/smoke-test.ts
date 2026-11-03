import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import type { RenderedMediaAsset } from '@infloura/schemas';
import { FfmpegBinaryResolver } from './ffmpeg/binary-resolver.js';
import { FfmpegVideoRenderer } from './ffmpeg/ffmpeg-renderer.js';
import { probeMediaFile } from './ffmpeg/probe.js';
import { KineticSubtitleGenerator, DEFAULT_SAFE_ZONE } from './subtitles/generator.js';
import { createSilentWavBuffer } from './tts/mock-provider.js';
import { verifyPhysicalMediaAsset } from './verification.js';
import type { IFfmpegBinaryResolver } from './types.js';

/**
 * Generates a structurally valid synthetic MP4 buffer containing mandatory
 * 'ftyp', 'moov' (with mvhd), and 'mdat' atoms according to ISO/IEC 14496-12.
 * Used for deterministic testing of MP4 container parsing and physical verification
 * without requiring real FFmpeg binaries or external dependencies.
 */
export function createSyntheticMp4Buffer(options?: {
  durationSeconds?: number;
  width?: number;
  height?: number;
  dataPayload?: Buffer;
}): Buffer {
  const payload = options?.dataPayload ?? Buffer.from('infloura-synthetic-video-stream-payload');

  // 1. ftyp box (32 bytes)
  const ftyp = Buffer.alloc(32);
  ftyp.writeUInt32BE(32, 0); // box size
  ftyp.write('ftyp', 4, 'ascii'); // box type
  ftyp.write('isom', 8, 'ascii'); // major_brand
  ftyp.writeUInt32BE(0x00000200, 12); // minor_version
  ftyp.write('isom', 16, 'ascii'); // compatible_brand 1
  ftyp.write('iso2', 20, 'ascii'); // compatible_brand 2
  ftyp.write('mp41', 24, 'ascii'); // compatible_brand 3
  ftyp.write('mp42', 28, 'ascii'); // compatible_brand 4

  // 2. moov box with mvhd atom (116 bytes total: 8 header + 108 mvhd)
  const mvhd = Buffer.alloc(108);
  mvhd.writeUInt32BE(108, 0);
  mvhd.write('mvhd', 4, 'ascii');
  mvhd.writeUInt32BE(0, 8); // version 0, flags 0
  mvhd.writeUInt32BE(0, 12); // creation time
  mvhd.writeUInt32BE(0, 16); // modification time
  mvhd.writeUInt32BE(1000, 20); // timescale = 1000
  mvhd.writeUInt32BE(Math.round((options?.durationSeconds ?? 3) * 1000), 24); // duration in timescale units
  mvhd.writeUInt32BE(0x00010000, 28); // rate = 1.0
  mvhd.writeUInt16BE(0x0100, 32); // volume = 1.0
  // Next track ID = 2
  mvhd.writeUInt32BE(2, 104);

  const moov = Buffer.alloc(116);
  moov.writeUInt32BE(116, 0);
  moov.write('moov', 4, 'ascii');
  mvhd.copy(moov, 8);

  // 3. mdat box (8 header + payload length)
  const mdatHeader = Buffer.alloc(8);
  mdatHeader.writeUInt32BE(8 + payload.length, 0);
  mdatHeader.write('mdat', 4, 'ascii');

  return Buffer.concat([ftyp, moov, mdatHeader, payload]);
}

export interface RealRenderSmokeTestOptions {
  timeoutMs?: number;
  outputDir?: string;
  binaryResolver?: IFfmpegBinaryResolver;
}

export interface RealRenderSmokeTestResult {
  status: 'PASSED' | 'SKIPPED' | 'FAILED';
  skippedReason?: string;
  outputPath?: string;
  durationMs?: number;
  dimensions?: { width: number; height: number };
  codecs?: { video: string; audio: string };
  sha256Hash?: string;
  fileSizeBytes?: number;
  verifiedPlayable?: boolean;
  error?: string;
}

/**
 * Opt-in integration test using real FFmpeg and FFprobe binaries.
 *
 * Requirements:
 * - When binaries are available on host: renders a short vertical Reel from synthetic audio
 *   and kinetic subtitles, authoritatively probes video/audio streams and duration with FFprobe,
 *   performs a zero-error stream decodeability check via ffmpeg -f null, and verifies physical asset.
 * - When binaries are unavailable on host: reports an explicit SKIPPED result with the missing
 *   prerequisite. Never treats a skipped test as a pass.
 * - 100% ₹0: uses locally synthesized WAV audio and ASS subtitles; zero paid APIs or credentials.
 */
export async function runRealRenderSmokeTest(
  options?: RealRenderSmokeTestOptions
): Promise<RealRenderSmokeTestResult> {
  const resolver = options?.binaryResolver ?? new FfmpegBinaryResolver();
  const avail = await resolver.checkAvailability();

  if (!avail.isAvailable || !avail.binaries) {
    return {
      status: 'SKIPPED',
      skippedReason: `FFmpeg or FFprobe binary is unavailable on the host system: ${avail.error || 'binaries not found in PATH'}. Real rendering smoke test requires host-installed FFmpeg/FFprobe binaries.`,
      verifiedPlayable: false,
    };
  }

  const { ffmpegPath, ffprobePath } = avail.binaries;
  const tempDir = options?.outputDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-real-smoke-')));
  const outputPath = path.join(tempDir, `real_smoke_${Date.now()}.mp4`);

  try {
    // 1. Synthesize 1.5s silent WAV audio buffer (locally generated, ₹0, no external APIs)
    const audioBuffer = createSilentWavBuffer(1.5, 44100);

    // 2. Build verified kinetic ASS subtitles
    const subtitleGen = new KineticSubtitleGenerator();
    const subResult = subtitleGen.generate({
      scriptBeats: [{ beatNumber: 1, spokenScript: 'Real render smoke test verified' }],
      wordTimings: [
        { word: 'Real', startMs: 0, endMs: 350 },
        { word: 'render', startMs: 350, endMs: 700 },
        { word: 'smoke', startMs: 700, endMs: 1100 },
        { word: 'test', startMs: 1100, endMs: 1500 },
      ],
      timingSource: 'MEASURED',
      canvas: { width: 1080, height: 1920, fps: 30 },
      safeZone: DEFAULT_SAFE_ZONE,
      totalAudioDurationMs: 1500,
    });

    // 3. Render using real FfmpegVideoRenderer
    const renderer = new FfmpegVideoRenderer({
      binaryResolver: resolver,
      timeoutMs: options?.timeoutMs ?? 30_000,
    });

    const renderResult = await renderer.render({
      audioBuffer,
      audioFormat: 'wav',
      assSubtitles: subResult.assContent,
      durationMs: 1500,
      outputFilePath: outputPath,
      canvas: { width: 1080, height: 1920, fps: 30 },
    });

    // 4. Independently verify the MP4 with FFprobe
    const probe = await probeMediaFile(outputPath, ffprobePath, {
      expectedWidth: 1080,
      expectedHeight: 1920,
      expectedDurationMs: 1500,
      allowedDurationToleranceMs: 500,
      expectedVideoCodec: 'h264',
      expectedAudioCodec: 'aac',
    });

    // 5. Decodeability check: run ffmpeg decode to null muxer to confirm zero corrupt frames
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpegPath, ['-v', 'error', '-i', outputPath, '-f', 'null', '-'], {
        windowsHide: true,
      });
      let stderr = '';
      child.stderr?.on('data', (d) => {
        stderr += d.toString();
      });
      child.on('close', (code) => {
        if (code !== 0 || stderr.trim().length > 0) {
          return reject(new Error(`FFmpeg decode validation failed (code ${code}): ${stderr.trim()}`));
        }
        resolve();
      });
      child.on('error', reject);
    });

    // 6. Hardened physical media asset verification
    const fileStat = await fs.stat(outputPath);
    const candidateAsset: RenderedMediaAsset = {
      assetId: `ast_real_smoke_${Date.now()}`,
      draftId: 'draft_smoke_test',
      mediaType: 'VIDEO_REEL',
      storageMode: 'LOCAL_FILE',
      filePath: outputPath,
      localPreviewUrl: `/v1/media/reels/${path.basename(outputPath)}`,
      publicMediaUrl: null,
      durationSeconds: Math.round((probe.durationMs / 1000) * 100) / 100,
      dimensions: { width: 1080, height: 1920 },
      fps: 30,
      codec: { video: 'h264', audio: 'aac' },
      sha256Hash: renderResult.sha256Hash || '0'.repeat(64),
      fileSizeBytes: fileStat.size,
      renderedAt: renderResult.renderedAt,
      rendererEngine: 'ffmpeg',
      isMock: false,
      safeZone: DEFAULT_SAFE_ZONE,
    };

    const verif = await verifyPhysicalMediaAsset(candidateAsset, {
      ffprobePath,
      enableFfprobeProbe: true,
    });

    if (!verif.isValid) {
      throw new Error(`Physical media asset verification failed on real render: ${verif.error}`);
    }

    return {
      status: 'PASSED',
      outputPath,
      durationMs: probe.durationMs,
      dimensions: { width: 1080, height: 1920 },
      codecs: { video: 'h264', audio: 'aac' },
      sha256Hash: renderResult.sha256Hash || '0'.repeat(64),
      fileSizeBytes: fileStat.size,
      verifiedPlayable: true,
    };
  } finally {
    // Clean up temporary smoke test files
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
