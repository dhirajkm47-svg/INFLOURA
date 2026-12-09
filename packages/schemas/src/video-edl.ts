import { z } from 'zod';
import { IdSchema, UtcIsoTimestampSchema } from './common.js';

// Re-check: if VideoProjectProfileSchema is not exported from video-editing.ts, define it here cleanly.
export const EDL_PROFILES = ['REEL_9_16', 'SHORT_9_16', 'LINKEDIN_4_5', 'YOUTUBE_16_9'] as const;
export const EdlProfileSchema = z.enum(EDL_PROFILES);
export type EdlProfile = z.infer<typeof EdlProfileSchema>;

export const EDL_PROFILE_DEFAULTS: Record<
  EdlProfile,
  { width: number; height: number; fpsNum: number; fpsDen: number; maxDurationMs: number }
> = {
  REEL_9_16: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1, maxDurationMs: 60_000 },
  SHORT_9_16: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1, maxDurationMs: 60_000 },
  LINKEDIN_4_5: { width: 1080, height: 1350, fpsNum: 30, fpsDen: 1, maxDurationMs: 180_000 },
  YOUTUBE_16_9: { width: 1920, height: 1080, fpsNum: 30, fpsDen: 1, maxDurationMs: 180_000 },
};

// ============================================================================
// Integer / BigInt Rational Timeline Mathematics
// ============================================================================

export function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x === 0n ? 1n : x;
}

export function normalizeRationalFps(
  fpsNum: number,
  fpsDen: number
): { fpsNum: number; fpsDen: number } {
  if (!Number.isInteger(fpsNum) || !Number.isInteger(fpsDen) || fpsNum <= 0 || fpsDen <= 0) {
    throw new Error(`Invalid rational frame rate: ${fpsNum}/${fpsDen}`);
  }
  const divisor = gcdBigInt(BigInt(fpsNum), BigInt(fpsDen));
  return {
    fpsNum: Number(BigInt(fpsNum) / divisor),
    fpsDen: Number(BigInt(fpsDen) / divisor),
  };
}

/**
 * Converts integer frames at rational (fpsNum / fpsDen) to integer milliseconds (floor).
 */
export function framesToMs(frames: number, fpsNum: number, fpsDen = 1): number {
  if (!Number.isInteger(frames) || frames < 0) {
    throw new Error(`Invalid frame count: ${frames}`);
  }
  if (!Number.isInteger(fpsNum) || !Number.isInteger(fpsDen) || fpsNum <= 0 || fpsDen <= 0) {
    throw new Error(`Invalid rational frame rate: ${fpsNum}/${fpsDen}`);
  }
  const num = BigInt(frames) * BigInt(fpsDen) * 1000n;
  const den = BigInt(fpsNum);
  return Number(num / den);
}

/**
 * Converts integer milliseconds to integer frames at rational (fpsNum / fpsDen) (round-half-up).
 */
export function msToFrames(ms: number, fpsNum: number, fpsDen = 1): number {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new Error(`Invalid milliseconds: ${ms}`);
  }
  if (!Number.isInteger(fpsNum) || !Number.isInteger(fpsDen) || fpsNum <= 0 || fpsDen <= 0) {
    throw new Error(`Invalid rational frame rate: ${fpsNum}/${fpsDen}`);
  }
  const msInt = BigInt(Math.round(ms));
  const num = msInt * BigInt(fpsNum);
  const den = BigInt(fpsDen) * 1000n;
  return Number((num + den / 2n) / den);
}

/**
 * Converts integer frames to a deterministic fixed-point seconds string (6 decimal places)
 * using BigInt arithmetic without floating-point accumulation.
 */
export function framesToSecondsFixed(frames: number, fpsNum: number, fpsDen = 1): string {
  if (!Number.isInteger(frames) || frames < 0) {
    throw new Error(`Invalid frame count: ${frames}`);
  }
  if (!Number.isInteger(fpsNum) || !Number.isInteger(fpsDen) || fpsNum <= 0 || fpsDen <= 0) {
    throw new Error(`Invalid rational frame rate: ${fpsNum}/${fpsDen}`);
  }
  const scaled = (BigInt(frames) * BigInt(fpsDen) * 1_000_000n + BigInt(fpsNum) / 2n) / BigInt(fpsNum);
  const whole = scaled / 1_000_000n;
  const frac = String(scaled % 1_000_000n).padStart(6, '0');
  return `${whole}.${frac}`;
}

/**
 * Converts a source frame count (at sourceFpsNum/sourceFpsDen) into project timeline frames
 * (at projectFpsNum/projectFpsDen) using exact rational scaling.
 */
export function convertSourceFramesToProjectFrames(
  sourceFrames: number,
  sourceFpsNum: number,
  sourceFpsDen: number,
  projectFpsNum: number,
  projectFpsDen: number
): number {
  if (!Number.isInteger(sourceFrames) || sourceFrames < 0) {
    throw new Error(`Invalid source frame count: ${sourceFrames}`);
  }
  const num = BigInt(sourceFrames) * BigInt(sourceFpsDen) * BigInt(projectFpsNum);
  const den = BigInt(sourceFpsNum) * BigInt(projectFpsDen);
  return Number((num + den / 2n) / den);
}

// ============================================================================
// EDL V1 Zod Schemas
// ============================================================================

export const EdlCanvasSchema = z
  .object({
    width: z.number().int().min(16).max(3840),
    height: z.number().int().min(16).max(3840),
    fpsNum: z.number().int().min(1).max(240000),
    fpsDen: z.number().int().min(1).max(1001).default(1),
    sar: z.literal('1:1').default('1:1'),
  })
  .refine((c) => c.width % 2 === 0 && c.height % 2 === 0, {
    message: 'Canvas width and height must be even integers for yuv420p H.264 encoding',
  });

export const EdlSafeZoneSchema = z.object({
  topMarginPx: z.number().int().min(0),
  bottomMarginPx: z.number().int().min(0),
  leftMarginPx: z.number().int().min(0),
  rightMarginPx: z.number().int().min(0),
});

export const EdlTransitionSchema = z.object({
  type: z.enum(['NONE', 'CROSSFADE']),
  durationFrames: z.number().int().min(0).max(300),
});

export const EdlVideoClipV1Schema = z
  .object({
    id: IdSchema,
    assetId: IdSchema,
    sourceInFrame: z.number().int().min(0),
    sourceOutFrame: z.number().int().positive(),
    sourceFpsNum: z.number().int().min(1).max(240000).default(30),
    sourceFpsDen: z.number().int().min(1).max(1001).default(1),
    timelineStartFrame: z.number().int().min(0),
    timelineEndFrame: z.number().int().positive(),
    scaleMode: z.enum(['COVER_CENTER', 'CONTAIN_PAD']).default('COVER_CENTER'),
    padColorHex: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .default('#000000'),
    transitionIn: EdlTransitionSchema.default({ type: 'NONE', durationFrames: 0 }),
    clipVolume: z.number().min(0).max(2).default(1),
  })
  .refine((c) => c.sourceOutFrame > c.sourceInFrame, {
    message: 'sourceOutFrame must be strictly greater than sourceInFrame',
  })
  .refine((c) => c.timelineEndFrame > c.timelineStartFrame, {
    message: 'timelineEndFrame must be strictly greater than timelineStartFrame',
  });
export type EdlVideoClipV1 = z.infer<typeof EdlVideoClipV1Schema>;

export const EdlAudioDuckingSchema = z.object({
  enabled: z.boolean().default(false),
  duckGain: z.number().min(0).max(1).default(0.25),
});

export const EdlAudioTrackV1Schema = z
  .object({
    id: IdSchema,
    trackKind: z.enum(['VOICEOVER', 'BACKGROUND_MUSIC', 'SFX']),
    assetId: IdSchema,
    sourceInFrame: z.number().int().min(0),
    sourceOutFrame: z.number().int().positive(),
    sourceFpsNum: z.number().int().min(1).max(240000).default(30),
    sourceFpsDen: z.number().int().min(1).max(1001).default(1),
    timelineStartFrame: z.number().int().min(0),
    timelineEndFrame: z.number().int().positive(),
    gain: z.number().min(0).max(2).default(1),
    fadeInFrames: z.number().int().min(0).default(0),
    fadeOutFrames: z.number().int().min(0).default(0),
    ducking: EdlAudioDuckingSchema.optional(),
  })
  .refine((t) => t.sourceOutFrame > t.sourceInFrame, {
    message: 'Audio sourceOutFrame must be strictly greater than sourceInFrame',
  })
  .refine((t) => t.timelineEndFrame > t.timelineStartFrame, {
    message: 'Audio timelineEndFrame must be strictly greater than timelineStartFrame',
  });
export type EdlAudioTrackV1 = z.infer<typeof EdlAudioTrackV1Schema>;

export const EdlSubtitleCueV1Schema = z
  .object({
    id: IdSchema,
    startFrame: z.number().int().min(0),
    endFrame: z.number().int().positive(),
    text: z.string().trim().min(1).max(500),
  })
  .refine((c) => c.endFrame > c.startFrame, {
    message: 'Subtitle cue endFrame must be strictly greater than startFrame',
  });
export type EdlSubtitleCueV1 = z.infer<typeof EdlSubtitleCueV1Schema>;

export const EdlSubtitleStyleSchema = z.object({
  fontFamily: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9 _-]+$/, 'fontFamily must match /^[a-zA-Z0-9 _-]+$/')
    .default('Arial'),
  fontSizePx: z.number().int().min(14).max(120).default(54),
  primaryColorHex: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#FFFFFF'),
  outlineColorHex: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#000000'),
  alignment: z.union([z.literal(2), z.literal(5), z.literal(8)]).default(2),
});

export const EdlSubtitlesV1Schema = z.object({
  enabled: z.boolean().default(false),
  source: z
    .discriminatedUnion('kind', [
      z.object({
        kind: z.literal('ASSET'),
        assetId: IdSchema,
      }),
      z.object({
        kind: z.literal('INLINE_CUES'),
        cues: z.array(EdlSubtitleCueV1Schema).max(500),
      }),
    ])
    .optional(),
  style: EdlSubtitleStyleSchema.default({}),
});

export const EdlOutputSettingsV1Schema = z.object({
  container: z.literal('mp4').default('mp4'),
  videoCodec: z.literal('libx264').default('libx264'),
  pixelFormat: z.literal('yuv420p').default('yuv420p'),
  preset: z.enum(['ultrafast', 'veryfast', 'fast', 'medium']).default('fast'),
  crf: z.number().int().min(16).max(32).default(23),
  audioCodec: z.literal('aac').default('aac'),
  audioBitrateKbps: z.number().int().min(64).max(320).default(128),
  audioSampleRateHz: z.literal(48000).default(48000),
  audioChannels: z.literal(2).default(2),
});

export const VideoEdlV1Schema = z
  .object({
    schemaVersion: z.literal('1.0'),
    projectId: IdSchema,
    workspaceId: IdSchema,
    edlRevision: z.number().int().min(1),
    profile: EdlProfileSchema,
    canvas: EdlCanvasSchema,
    safeZone: EdlSafeZoneSchema,
    videoClips: z.array(EdlVideoClipV1Schema).min(1).max(100),
    audioTracks: z.array(EdlAudioTrackV1Schema).max(32).default([]),
    subtitles: EdlSubtitlesV1Schema.default({ enabled: false }),
    output: EdlOutputSettingsV1Schema.default({}),
  })
  .superRefine((edl, ctx) => {
    // 1. Safe zone bounds against canvas
    if (edl.safeZone.topMarginPx + edl.safeZone.bottomMarginPx >= edl.canvas.height) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['safeZone'],
        message: 'Safe zone vertical margins exceed canvas height',
      });
    }
    if (edl.safeZone.leftMarginPx + edl.safeZone.rightMarginPx >= edl.canvas.width) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['safeZone'],
        message: 'Safe zone horizontal margins exceed canvas width',
      });
    }

    // 2. Sort & validate contiguous video clips and crossfade transitions
    const clips = edl.videoClips;
    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i]!;
      if (i > 0 && clip.timelineStartFrame < clips[i - 1]!.timelineStartFrame) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['videoClips', i, 'timelineStartFrame'],
          message: 'videoClips must be ordered by timelineStartFrame',
        });
      }

      // Source duration vs timeline duration (1:1 playback within 1 project frame rounding tolerance)
      const sourceMs = framesToMs(
        clip.sourceOutFrame - clip.sourceInFrame,
        clip.sourceFpsNum,
        clip.sourceFpsDen
      );
      const timelineMs = framesToMs(
        clip.timelineEndFrame - clip.timelineStartFrame,
        edl.canvas.fpsNum,
        edl.canvas.fpsDen
      );
      const oneProjectFrameMs = Math.max(1, framesToMs(1, edl.canvas.fpsNum, edl.canvas.fpsDen));
      if (Math.abs(sourceMs - timelineMs) > oneProjectFrameMs) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['videoClips', i],
          message: `Clip "${clip.id}" source duration (${sourceMs}ms) must match timeline duration (${timelineMs}ms) for 1:1 V1 playback`,
        });
      }

      if (i === 0) {
        if (clip.timelineStartFrame !== 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['videoClips', 0, 'timelineStartFrame'],
            message: 'First video clip must start at timeline frame 0',
          });
        }
        if (clip.transitionIn.type !== 'NONE' || clip.transitionIn.durationFrames !== 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['videoClips', 0, 'transitionIn'],
            message: 'First video clip cannot have an incoming transition',
          });
        }
      } else {
        const prev = clips[i - 1]!;
        const prevDur = prev.timelineEndFrame - prev.timelineStartFrame;
        const currDur = clip.timelineEndFrame - clip.timelineStartFrame;

        if (clip.transitionIn.type === 'NONE') {
          if (clip.transitionIn.durationFrames !== 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['videoClips', i, 'transitionIn', 'durationFrames'],
              message: 'NONE transition must have durationFrames = 0',
            });
          }
          if (clip.timelineStartFrame !== prev.timelineEndFrame) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['videoClips', i, 'timelineStartFrame'],
              message: `Clip "${clip.id}" must be contiguous with previous clip end (${prev.timelineEndFrame})`,
            });
          }
        } else if (clip.transitionIn.type === 'CROSSFADE') {
          const td = clip.transitionIn.durationFrames;
          if (td <= 0 || td >= prevDur || td >= currDur) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['videoClips', i, 'transitionIn', 'durationFrames'],
              message: `CROSSFADE duration (${td}) must be > 0 and shorter than both adjacent clips (${prevDur}, ${currDur})`,
            });
          }
          const expectedStart = prev.timelineEndFrame - td;
          if (clip.timelineStartFrame !== expectedStart) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['videoClips', i, 'timelineStartFrame'],
              message: `CROSSFADE clip "${clip.id}" must start at ${expectedStart}, got ${clip.timelineStartFrame}`,
            });
          }
        }
      }
    }

    const totalTimelineFrames = clips[clips.length - 1]!.timelineEndFrame;
    const totalDurationMs = framesToMs(totalTimelineFrames, edl.canvas.fpsNum, edl.canvas.fpsDen);
    const maxAllowedMs = EDL_PROFILE_DEFAULTS[edl.profile].maxDurationMs;
    if (totalDurationMs <= 0 || totalDurationMs > maxAllowedMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['videoClips'],
        message: `Total timeline duration (${totalDurationMs}ms) exceeds profile "${edl.profile}" limit (${maxAllowedMs}ms)`,
      });
    }

    // 3. Validate audio tracks within timeline bounds & source-vs-window duration policy
    const oneProjectFrameMs = Math.max(1, framesToMs(1, edl.canvas.fpsNum, edl.canvas.fpsDen));
    for (let i = 0; i < edl.audioTracks.length; i++) {
      const track = edl.audioTracks[i]!;
      if (track.timelineEndFrame > totalTimelineFrames) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['audioTracks', i, 'timelineEndFrame'],
          message: `Audio track "${track.id}" extends past total timeline frames (${totalTimelineFrames})`,
        });
      }
      const trackDur = track.timelineEndFrame - track.timelineStartFrame;
      if (track.fadeInFrames + track.fadeOutFrames > trackDur) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['audioTracks', i],
          message: `Audio track "${track.id}" fadeInFrames + fadeOutFrames exceeds track duration`,
        });
      }
      const audioSourceMs = framesToMs(
        track.sourceOutFrame - track.sourceInFrame,
        track.sourceFpsNum,
        track.sourceFpsDen
      );
      const audioWindowMs = framesToMs(trackDur, edl.canvas.fpsNum, edl.canvas.fpsDen);
      if (audioSourceMs > audioWindowMs + oneProjectFrameMs) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['audioTracks', i],
          message: `Audio track "${track.id}" source trim duration (${audioSourceMs}ms) exceeds timeline placement window (${audioWindowMs}ms)`,
        });
      }
    }

    // 4. Validate inline subtitle cues within timeline bounds & non-overlapping
    if (edl.subtitles.enabled) {
      if (!edl.subtitles.source) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['subtitles', 'source'],
          message: 'Subtitles source is required when subtitles.enabled is true',
        });
      } else if (edl.subtitles.source.kind === 'INLINE_CUES') {
        const cues = edl.subtitles.source.cues;
        for (let i = 0; i < cues.length; i++) {
          const cue = cues[i]!;
          if (cue.endFrame > totalTimelineFrames) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['subtitles', 'source', 'cues', i, 'endFrame'],
              message: `Subtitle cue "${cue.id}" extends past total timeline frames (${totalTimelineFrames})`,
            });
          }
          if (i > 0 && cue.startFrame < cues[i - 1]!.endFrame) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['subtitles', 'source', 'cues', i, 'startFrame'],
              message: `Subtitle cue "${cue.id}" overlaps previous cue`,
            });
          }
        }
      }
    }
  });
export type VideoEdlV1 = z.infer<typeof VideoEdlV1Schema>;

// ============================================================================
// Persistence & Render Output Schemas
// ============================================================================

export const VideoProjectEdlRecordSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  revision: z.number().int().min(1),
  isCurrent: z.boolean(),
  edlJson: VideoEdlV1Schema,
  edlHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdBy: z.string().min(1),
  createdAt: UtcIsoTimestampSchema,
});
export type VideoProjectEdlRecord = z.infer<typeof VideoProjectEdlRecordSchema>;

export const RENDER_OUTPUT_STATUSES = [
  'STAGING',
  'COMMITTED',
  'DELETION_PENDING',
  'DELETED',
  'FAILED',
] as const;
export const RenderOutputStatusSchema = z.enum(RENDER_OUTPUT_STATUSES);
export type RenderOutputStatus = z.infer<typeof RenderOutputStatusSchema>;

export const VideoRenderOutputSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  videoEditingJobId: IdSchema,
  workspaceId: IdSchema,
  edlRevision: z.number().int().min(1),
  compilerVersion: z.string().min(1),
  compilerPlanHash: z.string().regex(/^[a-f0-9]{64}$/),
  status: RenderOutputStatusSchema,
  storageKey: z.string().nullable().optional(),
  stagingKey: z.string().nullable().optional(),
  leaseEpoch: z.number().int().min(0),
  attemptNumber: z.number().int().min(1),
  quotaReservedBytes: z.number().int().min(0),
  quotaUsedBytes: z.number().int().min(0),
  fileSizeBytes: z.number().int().positive().nullable().optional(),
  sha256Hex: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  durationMs: z.number().int().positive().nullable().optional(),
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  fps: z.number().positive().nullable().optional(),
  videoCodec: z.string().nullable().optional(),
  audioCodec: z.string().nullable().optional(),
  objectDeletedAt: UtcIsoTimestampSchema.nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type VideoRenderOutput = z.infer<typeof VideoRenderOutputSchema>;

export const PublicVideoRenderOutputDtoSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  videoEditingJobId: IdSchema,
  workspaceId: IdSchema,
  edlRevision: z.number().int().min(1),
  compilerVersion: z.string().min(1),
  compilerPlanHash: z.string(),
  status: RenderOutputStatusSchema,
  fileSizeBytes: z.number().int().positive().nullable().optional(),
  sha256Hex: z.string().nullable().optional(),
  durationMs: z.number().int().positive().nullable().optional(),
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  fps: z.number().positive().nullable().optional(),
  videoCodec: z.string().nullable().optional(),
  audioCodec: z.string().nullable().optional(),
  objectDeletedAt: UtcIsoTimestampSchema.nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type PublicVideoRenderOutputDto = z.infer<typeof PublicVideoRenderOutputDtoSchema>;

export const PutVideoProjectEdlInputSchema = z.object({
  expectedRevision: z.number().int().min(0).optional(),
  edl: VideoEdlV1Schema,
});
export type PutVideoProjectEdlInput = z.infer<typeof PutVideoProjectEdlInputSchema>;
