import fs from 'node:fs/promises';
import type { MediaAssetKind } from '@infloura/schemas';

export class SourceMediaSignatureError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'UNSUPPORTED_SIGNATURE'
      | 'MALFORMED_CONTAINER'
      | 'CORRUPT_IMAGE'
      | 'DIMENSION_LIMIT_EXCEEDED'
  ) {
    super(message);
    this.name = 'SourceMediaSignatureError';
  }
}

export interface StagedSignatureInspection {
  mediaKind: MediaAssetKind;
  detectedMimeType: string;
  containerFormat: string;
  width?: number | undefined;
  height?: number | undefined;
  majorBrand?: string | undefined;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ALLOWED_ISO_BMFF_VIDEO_BRANDS = new Set([
  'isom',
  'iso2',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'hvc1',
  'hev1',
  'M4V ',
  'qt  ',
]);
const ALLOWED_ISO_BMFF_AUDIO_BRANDS = new Set([
  'M4A ',
  'M4B ',
  'isom',
  'iso2',
  'mp41',
  'mp42',
]);
const MAX_MP4_BOX_COUNT = 10_000;
const MAX_IMAGE_HEADER_READ_BYTES = 512 * 1024;

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

export function inspectImageHeaderBuffer(buf: Buffer): StagedSignatureInspection {
  if (buf.length >= 24 && buf.subarray(0, 8).equals(PNG_MAGIC)) {
    const chunkLen = buf.readUInt32BE(8);
    const chunkType = buf.toString('ascii', 12, 16);
    if (chunkType !== 'IHDR' || chunkLen < 13) {
      throw new SourceMediaSignatureError('Malformed PNG container: missing valid leading IHDR chunk.', 'CORRUPT_IMAGE');
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width <= 0 || height <= 0) {
      throw new SourceMediaSignatureError('Malformed PNG dimensions in IHDR chunk.', 'CORRUPT_IMAGE');
    }
    return {
      mediaKind: 'IMAGE',
      detectedMimeType: 'image/png',
      containerFormat: 'png',
      width,
      height,
    };
  }

  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let offset = 2;
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        throw new SourceMediaSignatureError('Malformed JPEG marker framing.', 'CORRUPT_IMAGE');
      }
      while (offset < buf.length && buf[offset] === 0xff) {
        offset++;
      }
      if (offset >= buf.length) break;

      const marker = buf[offset]!;
      offset++;

      // Standalone markers (TEM, RST0..7, SOI, EOI)
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
        if (marker === 0xd9) break; // EOI
        continue;
      }

      if (offset + 2 > buf.length) {
        throw new SourceMediaSignatureError('Truncated JPEG marker length.', 'CORRUPT_IMAGE');
      }
      const segLength = buf.readUInt16BE(offset);
      if (segLength < 2 || offset + segLength > buf.length) {
        throw new SourceMediaSignatureError('Corrupt JPEG segment bounds.', 'CORRUPT_IMAGE');
      }

      if (isJpegSofMarker(marker)) {
        if (segLength < 7 || offset + 7 > buf.length) {
          throw new SourceMediaSignatureError('Truncated JPEG SOF frame header.', 'CORRUPT_IMAGE');
        }
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        if (width <= 0 || height <= 0) {
          throw new SourceMediaSignatureError('Malformed JPEG frame dimensions.', 'CORRUPT_IMAGE');
        }
        return {
          mediaKind: 'IMAGE',
          detectedMimeType: 'image/jpeg',
          containerFormat: 'jpeg',
          width,
          height,
        };
      }

      if (marker === 0xda) {
        // Start of Scan without SOF encountered first
        break;
      }

      offset += segLength;
    }
    throw new SourceMediaSignatureError(
      'Unable to parse JPEG frame dimensions from image header.',
      'CORRUPT_IMAGE'
    );
  }

  throw new SourceMediaSignatureError(
    'Unrecognized or unsupported image file signature (only valid JPEG and PNG are permitted).',
    'UNSUPPORTED_SIGNATURE'
  );
}

/**
 * Memory-bounded seek-based ISO BMFF (MP4 / MOV / M4A) box structure inspector.
 * Reads only 8-16 byte box headers via FileHandle and skips mdat payloads in O(boxes) RAM.
 */
export async function inspectIsoBmffFileStructure(filePath: string): Promise<{
  isValid: boolean;
  hasFtyp: boolean;
  hasMoov: boolean;
  hasMdat: boolean;
  majorBrand: string;
  boxes: string[];
}> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(filePath, 'r');
    const st = await handle.stat();
    const fileSize = st.size;

    if (fileSize < 16) {
      throw new SourceMediaSignatureError(
        `ISO BMFF container is too small (${fileSize} bytes; minimum 16).`,
        'MALFORMED_CONTAINER'
      );
    }

    const headerBuf = Buffer.allocUnsafe(16);
    const { bytesRead } = await handle.read(headerBuf, 0, 16, 0);
    if (bytesRead < 16) {
      throw new SourceMediaSignatureError('Failed to read initial container header.', 'MALFORMED_CONTAINER');
    }

    const firstType = headerBuf.toString('ascii', 4, 8);
    if (firstType !== 'ftyp') {
      throw new SourceMediaSignatureError(
        `Malformed ISO BMFF container: expected leading 'ftyp' box, found '${firstType}'.`,
        'UNSUPPORTED_SIGNATURE'
      );
    }

    const majorBrand = headerBuf.toString('ascii', 8, 12);
    let offset = 0;
    let hasFtyp = false;
    let hasMoov = false;
    let hasMdat = false;
    const boxes: string[] = [];

    while (offset + 8 <= fileSize) {
      if (boxes.length >= MAX_MP4_BOX_COUNT) {
        throw new SourceMediaSignatureError(
          `ISO BMFF box count exceeded safety bound (${MAX_MP4_BOX_COUNT}).`,
          'MALFORMED_CONTAINER'
        );
      }

      const boxHdr = Buffer.allocUnsafe(16);
      const readRes = await handle.read(boxHdr, 0, Math.min(16, fileSize - offset), offset);
      if (readRes.bytesRead < 8) {
        throw new SourceMediaSignatureError('Truncated container box header.', 'MALFORMED_CONTAINER');
      }

      let boxSize = boxHdr.readUInt32BE(0);
      const boxType = boxHdr.toString('ascii', 4, 8);
      boxes.push(boxType);

      if (boxType === 'ftyp') hasFtyp = true;
      if (boxType === 'moov') hasMoov = true;
      if (boxType === 'mdat') hasMdat = true;

      if (boxSize === 0) {
        offset = fileSize;
        break;
      }

      if (boxSize === 1) {
        if (readRes.bytesRead < 16) {
          throw new SourceMediaSignatureError(
            `Truncated 64-bit box header '${boxType}' at offset ${offset}.`,
            'MALFORMED_CONTAINER'
          );
        }
        const high = boxHdr.readUInt32BE(8);
        const low = boxHdr.readUInt32BE(12);
        boxSize = high * 2 ** 32 + low;
      }

      if (boxSize < 8 || offset + boxSize > fileSize) {
        throw new SourceMediaSignatureError(
          `Invalid or truncated box '${boxType}' size (${boxSize}) at offset ${offset}.`,
          'MALFORMED_CONTAINER'
        );
      }

      offset += boxSize;
    }

    if (offset !== fileSize || !hasFtyp || !hasMoov || !hasMdat) {
      throw new SourceMediaSignatureError(
        `Malformed ISO BMFF container (hasFtyp=${hasFtyp}, hasMoov=${hasMoov}, hasMdat=${hasMdat}, trailing=${fileSize - offset}).`,
        'MALFORMED_CONTAINER'
      );
    }

    return {
      isValid: true,
      hasFtyp,
      hasMoov,
      hasMdat,
      majorBrand,
      boxes,
    };
  } finally {
    await handle?.close().catch(() => {});
  }
}

function isValidMp3FrameHeader(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  if (buf[0] !== 0xff || (buf[1]! & 0xe0) !== 0xe0) return false;
  const versionBits = (buf[1]! >> 3) & 0x03;
  const layerBits = (buf[1]! >> 1) & 0x03;
  const bitrateIdx = (buf[2]! >> 4) & 0x0f;
  const sampleRateIdx = (buf[2]! >> 2) & 0x03;
  // versionBits=1 reserved; layerBits=1 is Layer III (MP3); bitrateIdx=0x0F invalid; sampleRateIdx=3 reserved
  return versionBits !== 1 && layerBits !== 0 && bitrateIdx !== 0x0f && sampleRateIdx !== 3;
}

export async function inspectSourceFileSignature(
  filePath: string,
  expectedMediaKind: MediaAssetKind
): Promise<StagedSignatureInspection> {
  if (expectedMediaKind === 'IMAGE') {
    let handle: fs.FileHandle | null = null;
    try {
      handle = await fs.open(filePath, 'r');
      const st = await handle.stat();
      const len = Math.min(st.size, MAX_IMAGE_HEADER_READ_BYTES);
      const buf = Buffer.allocUnsafe(len);
      const { bytesRead } = await handle.read(buf, 0, len, 0);
      return inspectImageHeaderBuffer(buf.subarray(0, bytesRead));
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  if (expectedMediaKind === 'VIDEO') {
    const bmff = await inspectIsoBmffFileStructure(filePath);
    if (!ALLOWED_ISO_BMFF_VIDEO_BRANDS.has(bmff.majorBrand)) {
      throw new SourceMediaSignatureError(
        `Unsupported MP4/MOV major brand "${bmff.majorBrand}".`,
        'UNSUPPORTED_SIGNATURE'
      );
    }
    const isMov = bmff.majorBrand === 'qt  ';
    return {
      mediaKind: 'VIDEO',
      detectedMimeType: isMov ? 'video/quicktime' : 'video/mp4',
      containerFormat: isMov ? 'mov' : 'mp4',
      majorBrand: bmff.majorBrand,
    };
  }

  // AUDIO: WAV (RIFF....WAVE), MP3 (ID3 / sync frame), M4A/MP4 audio
  let handle: fs.FileHandle | null = null;
  let head: Buffer;
  try {
    handle = await fs.open(filePath, 'r');
    const buf = Buffer.allocUnsafe(32);
    const { bytesRead } = await handle.read(buf, 0, 32, 0);
    head = buf.subarray(0, bytesRead);
  } finally {
    await handle?.close().catch(() => {});
  }

  if (
    head.length >= 12 &&
    head.toString('ascii', 0, 4) === 'RIFF' &&
    head.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return {
      mediaKind: 'AUDIO',
      detectedMimeType: 'audio/wav',
      containerFormat: 'wav',
    };
  }

  if (head.length >= 4 && head.toString('ascii', 0, 4) === 'ftyp') {
    const bmff = await inspectIsoBmffFileStructure(filePath);
    if (!ALLOWED_ISO_BMFF_AUDIO_BRANDS.has(bmff.majorBrand)) {
      throw new SourceMediaSignatureError(
        `Unsupported audio container brand "${bmff.majorBrand}".`,
        'UNSUPPORTED_SIGNATURE'
      );
    }
    return {
      mediaKind: 'AUDIO',
      detectedMimeType: 'audio/mp4',
      containerFormat: 'm4a',
      majorBrand: bmff.majorBrand,
    };
  }

  if (
    (head.length >= 3 && head.toString('ascii', 0, 3) === 'ID3') ||
    isValidMp3FrameHeader(head)
  ) {
    return {
      mediaKind: 'AUDIO',
      detectedMimeType: 'audio/mpeg',
      containerFormat: 'mp3',
    };
  }

  throw new SourceMediaSignatureError(
    'Unrecognized or unsupported audio file signature (expected WAV, M4A/MP4, or MP3).',
    'UNSUPPORTED_SIGNATURE'
  );
}
