import { z } from 'zod';
import { IdSchema, UtcIsoTimestampSchema } from './common.js';

export const AUDIO_MEASUREMENT_ORIGINS = [
  'MEASURED',
  'HEURISTIC',
  'PROVIDER_GENERATED',
  'UNAVAILABLE',
] as const;
export const AudioMeasurementOriginSchema = z.enum(AUDIO_MEASUREMENT_ORIGINS);
export type AudioMeasurementOrigin = z.infer<typeof AudioMeasurementOriginSchema>;

export const AudioSilenceSegmentSchema = z
  .object({
    startMs: z.number().int().min(0),
    endMs: z.number().int().positive(),
    durationMs: z.number().int().positive(),
    origin: AudioMeasurementOriginSchema,
  })
  .strict();
export type AudioSilenceSegment = z.infer<typeof AudioSilenceSegmentSchema>;

export const AudioTranscriptSegmentSchema = z
  .object({
    startMs: z.number().int().min(0),
    endMs: z.number().int().positive(),
    text: z.string().trim().min(1).max(500),
    confidence: z.number().min(0).max(1),
    origin: z.enum(['PROVIDER_GENERATED']),
  })
  .strict();
export type AudioTranscriptSegment = z.infer<typeof AudioTranscriptSegmentSchema>;

export const AudioIntelligenceReportV1Schema = z
  .object({
    schemaVersion: z.literal('1.0'),
    assetId: IdSchema,
    workspaceId: IdSchema,
    hasAudioStream: z.boolean(),
    durationMs: z.number().int().min(0).nullable(),
    sampleRateHz: z.number().int().positive().nullable(),
    channels: z.number().int().positive().nullable(),
    codecName: z.string().nullable(),
    metadataOrigin: AudioMeasurementOriginSchema,
    silenceSegments: z.array(AudioSilenceSegmentSchema).max(200),
    silenceDetectionOrigin: AudioMeasurementOriginSchema,
    integratedLufs: z.number().min(-100).max(10).nullable(),
    loudnessRangeLu: z.number().min(0).max(100).nullable(),
    truePeakDbtp: z.number().min(-100).max(20).nullable(),
    clippingDetected: z.boolean().nullable(),
    loudnessOrigin: AudioMeasurementOriginSchema,
    speechActivityBasis: AudioMeasurementOriginSchema,
    transcriptSegments: z.array(AudioTranscriptSegmentSchema).max(500),
    transcriptionExecuted: z.boolean(),
    unavailableReasons: z.array(z.string().trim().min(1).max(400)).max(20),
    correlationId: z.string().trim().min(1).max(190),
    analyzedAt: UtcIsoTimestampSchema,
  })
  .strict()
  .refine(
    (r) => r.transcriptionExecuted === true || r.transcriptSegments.length === 0,
    { message: 'transcriptSegments cannot be populated unless transcriptionExecuted is true' }
  )
  .refine(
    (r) =>
      r.loudnessOrigin === 'MEASURED' ||
      (r.integratedLufs === null && r.truePeakDbtp === null && r.clippingDetected === null),
    { message: 'Loudness metrics must be null unless loudnessOrigin is MEASURED' }
  );
export type AudioIntelligenceReportV1 = z.infer<typeof AudioIntelligenceReportV1Schema>;

export const SubtitleSyncIssueSchema = z
  .object({
    issueCode: z.enum([
      'SUBTITLE_OVERLAP',
      'SUBTITLE_EXCESSIVE_GAP',
      'SUBTITLE_READING_SPEED_HIGH',
      'SUBTITLE_OUT_OF_TIMELINE_BOUNDS',
      'SUBTITLE_SCENE_CUT_MISALIGNMENT',
      'AUDIO_AV_DURATION_MISMATCH',
      'AUDIO_MISSING_FADE_CONTINUITY',
      'AUDIO_BGM_UNDUCKED_OVER_VOICEOVER',
    ]),
    severity: z.enum(['LOW', 'MEDIUM', 'HIGH']),
    cueId: z.string().min(1).max(120).optional(),
    trackId: z.string().min(1).max(120).optional(),
    sceneId: z.string().min(1).max(120).optional(),
    origin: AudioMeasurementOriginSchema,
    explanation: z.string().trim().min(1).max(500),
  })
  .strict();
export type SubtitleSyncIssue = z.infer<typeof SubtitleSyncIssueSchema>;

export const SubtitleAndAudioSyncReportV1Schema = z
  .object({
    schemaVersion: z.literal('1.0'),
    projectId: IdSchema,
    workspaceId: IdSchema,
    fpsNum: z.number().int().positive(),
    fpsDen: z.number().int().positive(),
    totalTimelineFrames: z.number().int().min(0),
    totalTimelineDurationMs: z.number().int().min(0),
    cueCount: z.number().int().min(0),
    overlapCount: z.number().int().min(0),
    gapCount: z.number().int().min(0),
    maxObservedCps: z.number().min(0),
    issues: z.array(SubtitleSyncIssueSchema).max(100),
    evaluatedAt: UtcIsoTimestampSchema,
  })
  .strict();
export type SubtitleAndAudioSyncReportV1 = z.infer<typeof SubtitleAndAudioSyncReportV1Schema>;
