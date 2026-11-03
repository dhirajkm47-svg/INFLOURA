import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import type { RenderedMediaAsset } from '@infloura/schemas';
import { isRealRenderedMediaAsset } from '@infloura/schemas';
import { probeMediaFile, type ProbeMediaFileOptions } from './ffmpeg/probe.js';
import type { FfprobeMetadata } from './types.js';

export interface Mp4ContainerInspection {
  isValid: boolean;
  error?: string;
  hasFtyp: boolean;
  hasMoov: boolean;
  hasMdat: boolean;
  majorBrand?: string;
  boxes: string[];
}

/**
 * Inspects the binary atom/box structure of an MP4 container according to ISO/IEC 14496-12.
 * Validates that:
 * 1. File begins with an 'ftyp' box declaring major/compatible brands.
 * 2. Box lengths are consistent with file size (detects truncated boxes or trailing EOF).
 * 3. Mandatory 'moov' atom is present (detects unfinalized video where recording aborted).
 * 4. Mandatory 'mdat' atom is present (detects missing media payload).
 */
export function inspectMp4ContainerStructure(buffer: Buffer): Mp4ContainerInspection {
  if (buffer.length < 16) {
    return {
      isValid: false,
      error: `File is too small to be a valid MP4 container (${buffer.length} bytes; minimum is 16 bytes)`,
      hasFtyp: false,
      hasMoov: false,
      hasMdat: false,
      boxes: [],
    };
  }

  // 1. Initial box must be 'ftyp'
  const firstBoxType = buffer.toString('ascii', 4, 8);
  if (firstBoxType !== 'ftyp') {
    return {
      isValid: false,
      error: `Malformed MP4 container: missing initial 'ftyp' box (found '${firstBoxType}' at offset 4)`,
      hasFtyp: false,
      hasMoov: false,
      hasMdat: false,
      boxes: [firstBoxType],
    };
  }

  const majorBrand = buffer.toString('ascii', 8, 12);
  const boxes: string[] = [];
  let offset = 0;
  let hasFtyp = false;
  let hasMoov = false;
  let hasMdat = false;

  while (offset + 8 <= buffer.length) {
    let boxSize = buffer.readUInt32BE(offset);
    const boxType = buffer.toString('ascii', offset + 4, offset + 8);
    boxes.push(boxType);

    if (boxType === 'ftyp') hasFtyp = true;
    if (boxType === 'moov') hasMoov = true;
    if (boxType === 'mdat') hasMdat = true;

    if (boxSize === 0) {
      // Box extends to end of file
      offset = buffer.length;
      break;
    }

    if (boxSize === 1) {
      // 64-bit large box size
      if (offset + 16 > buffer.length) {
        return {
          isValid: false,
          error: `Truncated MP4 container: 64-bit large box '${boxType}' at offset ${offset} exceeds file length`,
          hasFtyp,
          hasMoov,
          hasMdat,
          majorBrand,
          boxes,
        };
      }
      const high = buffer.readUInt32BE(offset + 8);
      const low = buffer.readUInt32BE(offset + 12);
      boxSize = high * 2 ** 32 + low;
    }

    if (boxSize < 8) {
      return {
        isValid: false,
        error: `Malformed MP4 container: invalid box size ${boxSize} for '${boxType}' at offset ${offset}`,
        hasFtyp,
        hasMoov,
        hasMdat,
        majorBrand,
        boxes,
      };
    }

    if (offset + boxSize > buffer.length) {
      return {
        isValid: false,
        error: `Truncated MP4 container: box '${boxType}' declares ${boxSize} bytes but file only has ${buffer.length - offset} bytes remaining from offset ${offset}`,
        hasFtyp,
        hasMoov,
        hasMdat,
        majorBrand,
        boxes,
      };
    }

    offset += boxSize;
  }

  if (!hasFtyp) {
    return {
      isValid: false,
      error: "Malformed MP4 container: missing mandatory 'ftyp' box",
      hasFtyp,
      hasMoov,
      hasMdat,
      majorBrand,
      boxes,
    };
  }

  if (!hasMoov) {
    return {
      isValid: false,
      error: "Malformed MP4 container: missing mandatory 'moov' metadata atom (truncated or unfinalized video)",
      hasFtyp,
      hasMoov,
      hasMdat,
      majorBrand,
      boxes,
    };
  }

  if (!hasMdat) {
    return {
      isValid: false,
      error: "Malformed MP4 container: missing mandatory 'mdat' media data atom",
      hasFtyp,
      hasMoov,
      hasMdat,
      majorBrand,
      boxes,
    };
  }

  return {
    isValid: true,
    hasFtyp,
    hasMoov,
    hasMdat,
    majorBrand,
    boxes,
  };
}

export interface VerifyPhysicalMediaAssetDeps {
  statFn?: (filePath: string) => Promise<{ size: number; isFile: () => boolean }>;
  readFileFn?: (filePath: string) => Promise<Buffer>;
  probeFn?: (filePath: string, options?: ProbeMediaFileOptions) => Promise<FfprobeMetadata>;
  ffprobePath?: string;
  enableFfprobeProbe?: boolean;
  skipContainerInspection?: boolean;
}

/**
 * Hardened asynchronous verification that a real rendered media asset:
 * 1. Satisfies the non-mock discriminator check (isMock=false, real renderer engine).
 * 2. Physically exists on disk as an accessible regular file.
 * 3. Matches declared fileSizeBytes exactly.
 * 4. Matches declared sha256Hash exactly against the disk file.
 * 5. Possesses valid ISO BMFF MP4 container structure (ftyp, moov, mdat) with no box truncation.
 * 6. (Optional/When probe configured) Passes FFprobe stream, codec, resolution, and duration validation.
 */
export async function verifyPhysicalMediaAsset(
  asset: RenderedMediaAsset,
  deps?: VerifyPhysicalMediaAssetDeps
): Promise<{ isValid: boolean; error?: string }> {
  // 1. Discriminator check
  if (!isRealRenderedMediaAsset(asset)) {
    return {
      isValid: false,
      error: `Asset fails non-mock discriminator check (isMock=${asset.isMock}, engine=${asset.rendererEngine})`,
    };
  }

  // 2. Metadata presence
  if (!asset.filePath || typeof asset.filePath !== 'string') {
    return { isValid: false, error: 'Asset filePath is missing or invalid' };
  }

  if (!asset.sha256Hash || !/^[a-f0-9]{64}$/.test(asset.sha256Hash)) {
    return { isValid: false, error: 'Asset sha256Hash is missing or invalid' };
  }

  // 3. Regular file check
  const statFn = deps?.statFn ?? (async (p: string) => fs.stat(p));
  let stat: { size: number; isFile: () => boolean };
  try {
    stat = await statFn(asset.filePath);
  } catch (err: any) {
    return { isValid: false, error: `Physical media file inaccessible: ${err.message}` };
  }

  if (!stat.isFile()) {
    return { isValid: false, error: `Physical media path is not a regular file: ${asset.filePath}` };
  }

  // 4. File size check
  if (asset.fileSizeBytes !== undefined && stat.size !== asset.fileSizeBytes) {
    return {
      isValid: false,
      error: `File size mismatch: disk size is ${stat.size} bytes, recorded metadata is ${asset.fileSizeBytes} bytes`,
    };
  }

  // 5. Physical SHA-256 hash calculation
  const readFileFn = deps?.readFileFn ?? (async (p: string) => fs.readFile(p));
  let buffer: Buffer;
  try {
    buffer = await readFileFn(asset.filePath);
    const computedHash = crypto.createHash('sha256').update(buffer).digest('hex');
    if (computedHash.toLowerCase() !== asset.sha256Hash.toLowerCase()) {
      return {
        isValid: false,
        error: `SHA-256 hash mismatch: disk file computed ${computedHash}, recorded metadata is ${asset.sha256Hash}`,
      };
    }
  } catch (err: any) {
    return { isValid: false, error: `Failed to compute physical file hash: ${err.message}` };
  }

  // 6. MP4 container structural integrity (ftyp, moov, mdat)
  if (deps?.skipContainerInspection !== true) {
    const container = inspectMp4ContainerStructure(buffer);
    if (!container.isValid) {
      return {
        isValid: false,
        error: container.error || 'Invalid MP4 container structure',
      };
    }
  }

  // 7. FFprobe stream, codec, resolution, and duration inspection (if probeFn or ffprobePath provided)
  if (deps?.probeFn || deps?.ffprobePath || deps?.enableFfprobeProbe) {
    try {
      const probeMetadata = deps.probeFn
        ? await deps.probeFn(asset.filePath, {
            expectedWidth: asset.dimensions.width,
            expectedHeight: asset.dimensions.height,
            expectedDurationMs: Math.round(asset.durationSeconds * 1000),
            expectedVideoCodec: asset.codec.video,
            expectedAudioCodec: asset.codec.audio,
          })
        : await probeMediaFile(asset.filePath, deps.ffprobePath!, {
            expectedWidth: asset.dimensions.width,
            expectedHeight: asset.dimensions.height,
            expectedDurationMs: Math.round(asset.durationSeconds * 1000),
            expectedVideoCodec: asset.codec.video,
            expectedAudioCodec: asset.codec.audio,
          });

      if (!probeMetadata.videoStream) {
        return { isValid: false, error: 'Probe verification failed: missing video stream in media file' };
      }
      if (!probeMetadata.audioStream) {
        return { isValid: false, error: 'Probe verification failed: missing audio stream in media file' };
      }
    } catch (err: any) {
      return { isValid: false, error: `Media probe verification failed: ${err.message}` };
    }
  }

  return { isValid: true };
}
