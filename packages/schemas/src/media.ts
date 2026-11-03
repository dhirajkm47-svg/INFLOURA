import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';

/**
 * Controlled Media-Type Taxonomy
 */
export const MediaTypeSchema = z.enum(['VIDEO_REEL', 'IMAGE_POST']);

/**
 * Storage Location and Mode
 */
export const MediaStorageModeSchema = z.enum(['LOCAL_FILE', 'REMOTE_STORAGE']);

/**
 * Pixel Dimensions Schema (Vertical 9:16 for Reels)
 */
export const MediaDimensionsSchema = z.object({
  width: z.number().int().positive('Width must be a positive integer'),
  height: z.number().int().positive('Height must be a positive integer'),
});

/**
 * Audio / Video Codec Information
 */
export const MediaCodecInfoSchema = z.object({
  video: z.string().min(1, 'Video codec cannot be empty').default('h264'),
  audio: z.string().min(1, 'Audio codec cannot be empty').default('aac'),
});

/**
 * Configurable Safe-Zone Margins for Vertical Reel Overlays (Heuristic Defaults)
 */
export const ReelSafeZoneConfigSchema = z.object({
  topMarginPx: z.number().int().nonnegative('topMarginPx must be non-negative').default(220),
  bottomMarginPx: z.number().int().nonnegative('bottomMarginPx must be non-negative').default(380),
  leftMarginPx: z.number().int().nonnegative('leftMarginPx must be non-negative').default(80),
  rightMarginPx: z.number().int().nonnegative('rightMarginPx must be non-negative').default(140),
});

/**
 * Strict validator for local preview URLs (DEF-54.1 & DEF-54.2 Hardening).
 * Allows:
 * - Safe relative application paths starting with a single '/' (e.g. '/v1/media/reels/reel_123.mp4')
 * - Absolute HTTP / HTTPS URLs where hostname is strictly loopback: 'localhost', '127.0.0.1', or '[::1]'
 * Rejects:
 * - Surrounding whitespace (leading or trailing)
 * - ASCII control characters (0x00-0x1F, 0x7F) including NUL, CR, and LF
 * - Backslashes ('\') anywhere in the URL (rejects '/\', '/\\', '\\', and internal backslashes)
 * - Protocol-relative paths (starting with '//')
 * - Dangerous schemes ('javascript:', 'file:', 'data:', 'vbscript:', etc.)
 * - URLs with embedded credentials (e.g. 'http://user:pass@localhost:3000')
 * - Non-loopback hostnames or external IPs
 * - Malformed URLs
 *
 * NOTE: Schema validation ensures shape safety and rejects structural traversal/injection patterns,
 * but is not a replacement for route-level authentication, authorization, or filesystem containment.
 */
export function validateLocalPreviewUrl(val: string): { isValid: boolean; normalized?: string; error?: string } {
  if (typeof val !== 'string' || val.length === 0) {
    return { isValid: false, error: 'localPreviewUrl cannot be empty' };
  }

  // Reject surrounding whitespace
  if (val.trim() !== val) {
    return { isValid: false, error: 'Surrounding whitespace in localPreviewUrl is prohibited' };
  }

  // Reject ASCII control characters (0x00-0x1F, 0x7F) including NUL, CR, LF
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1F\x7F]/.test(val)) {
    return { isValid: false, error: 'localPreviewUrl contains prohibited ASCII control characters' };
  }

  // Reject backslashes anywhere in the URL (prevents '/\', '/\\', and path confusion)
  if (val.includes('\\')) {
    return { isValid: false, error: 'Backslashes are prohibited in localPreviewUrl' };
  }

  // Reject protocol-relative URLs (e.g. '//evil.com/video.mp4')
  if (val.startsWith('//')) {
    return { isValid: false, error: 'Protocol-relative localPreviewUrl is prohibited' };
  }

  // Check if it is a safe relative application path
  if (val.startsWith('/')) {
    return { isValid: true, normalized: val };
  }

  // If not starting with '/', must be an absolute HTTP or HTTPS URL
  let parsed: URL;
  try {
    parsed = new URL(val);
  } catch {
    return {
      isValid: false,
      error: 'localPreviewUrl must be a valid relative path starting with "/" or an absolute loopback URL',
    };
  }

  // Reject dangerous schemes
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    return {
      isValid: false,
      error: `Dangerous or disallowed URL protocol "${parsed.protocol}" in localPreviewUrl`,
    };
  }

  // Reject embedded credentials
  if (parsed.username || parsed.password) {
    return {
      isValid: false,
      error: 'Embedded credentials in localPreviewUrl are strictly prohibited',
    };
  }

  // Enforce loopback hostname
  const hostname = parsed.hostname.toLowerCase();
  const isLoopback =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1';

  if (!isLoopback) {
    return {
      isValid: false,
      error: `Non-loopback host "${hostname}" is prohibited in localPreviewUrl`,
    };
  }

  return { isValid: true, normalized: val };
}

export const LocalPreviewUrlSchema = z.string().superRefine((val, ctx) => {
  const result = validateLocalPreviewUrl(val);
  if (!result.isValid) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: result.error || 'Invalid localPreviewUrl',
    });
  }
});

/**
 * Base Rendered Media Asset Schema (Unrefined Object)
 */
export const BaseRenderedMediaAssetSchema = z.object({
  assetId: IdSchema,
  draftId: IdSchema.optional(),
  mediaType: MediaTypeSchema.default('VIDEO_REEL'),
  storageMode: MediaStorageModeSchema.default('LOCAL_FILE'),
  filePath: z.string().min(1, 'filePath cannot be empty'),
  localPreviewUrl: LocalPreviewUrlSchema,
  publicMediaUrl: z
    .null({
      errorMap: () => ({
        message: 'publicMediaUrl must remain null or unset in Step 54 (public media hosting is not enabled)',
      }),
    })
    .optional()
    .default(null),
  durationSeconds: z
    .number()
    .positive('durationSeconds must be a positive number')
    .max(60, 'Reel duration cannot exceed 60 seconds'),
  dimensions: MediaDimensionsSchema,
  fps: z.number().positive('fps must be positive').default(30),
  codec: MediaCodecInfoSchema.default({ video: 'h264', audio: 'aac' }),
  sha256Hash: z
    .string()
    .regex(/^[a-f0-9]{64}$/, 'sha256Hash must be a valid 64-character lowercase hexadecimal SHA-256 hash'),
  fileSizeBytes: z.number().int().positive('fileSizeBytes must be a positive integer').optional(),
  renderedAt: IsoDateTimeSchema,
  rendererEngine: z.string().min(1).default('ffmpeg'),
  ttsVoice: z.string().optional(),
  safeZone: ReelSafeZoneConfigSchema.default({
    topMarginPx: 220,
    bottomMarginPx: 380,
    leftMarginPx: 80,
    rightMarginPx: 140,
  }),
  isMock: z.boolean().default(false),
});

/**
 * Strict Step 54 Rendered Media Asset Schema
 * Binds local-first physical MP4 attributes to content drafts with vertical aspect-ratio enforcement.
 * Crucially enforces that publicMediaUrl remains null or unset in Step 54.
 */
export const RenderedMediaAssetSchema = BaseRenderedMediaAssetSchema.refine(
  (data) => {
    if (data.mediaType === 'VIDEO_REEL') {
      return data.dimensions.height > data.dimensions.width;
    }
    return true;
  },
  {
    message: 'Vertical video reel height must be greater than width (vertical 9:16 aspect ratio required)',
    path: ['dimensions'],
  }
);

export const CreateRenderedMediaAssetInputSchema = BaseRenderedMediaAssetSchema.omit({
  renderedAt: true,
});

export type MediaType = z.infer<typeof MediaTypeSchema>;
export type MediaStorageMode = z.infer<typeof MediaStorageModeSchema>;
export type MediaDimensions = z.infer<typeof MediaDimensionsSchema>;
export type MediaCodecInfo = z.infer<typeof MediaCodecInfoSchema>;
export type ReelSafeZoneConfig = z.infer<typeof ReelSafeZoneConfigSchema>;
export type RenderedMediaAsset = z.infer<typeof RenderedMediaAssetSchema>;
export type CreateRenderedMediaAssetInput = z.infer<typeof CreateRenderedMediaAssetInputSchema>;

/**
 * Asserts or verifies whether a RenderedMediaAsset represents verified physical media (non-mock).
 * Rejects assets generated by MockVideoRenderer or synthetic test fixtures from downstream production flows.
 * Requires that isMock is explicitly false AND the renderer engine is not a mock renderer.
 */
export function isRealRenderedMediaAsset(asset: RenderedMediaAsset): boolean {
  return asset.isMock === false && asset.rendererEngine !== 'mock-video-renderer';
}
