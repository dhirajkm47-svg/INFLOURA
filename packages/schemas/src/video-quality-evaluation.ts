import { z } from 'zod';
import { IdSchema, UtcIsoTimestampSchema } from './common.js';

export const QUALITY_EVALUATION_DIMENSIONS = [
  'BRIEF_SCRIPT_RELEVANCE',
  'NARRATIVE_CONTINUITY',
  'PACING_RETENTION',
  'VISUAL_CONTINUITY',
  'SUBTITLE_QUALITY',
  'AUDIO_BALANCE',
  'AUDIO_VIDEO_SYNC',
  'ASSET_RELEVANCE_AND_REUSE',
  'TECHNICAL_OUTPUT_QUALITY',
  'TIMELINE_ASSET_COMPLETENESS',
] as const;
export const QualityEvaluationDimensionSchema = z.enum(QUALITY_EVALUATION_DIMENSIONS);
export type QualityEvaluationDimension = z.infer<typeof QualityEvaluationDimensionSchema>;

export const EVIDENCE_BASIS_VALUES = [
  'MEASURED',
  'HEURISTIC_ESTIMATE',
  'PROVIDER_INTERPRETATION',
  'UNAVAILABLE',
] as const;
export const EvidenceBasisSchema = z.enum(EVIDENCE_BASIS_VALUES);
export type EvidenceBasis = z.infer<typeof EvidenceBasisSchema>;

export const QUALITY_FINDING_SEVERITIES = [
  'INFO',
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
] as const;
export const QualityFindingSeveritySchema = z.enum(QUALITY_FINDING_SEVERITIES);
export type QualityFindingSeverity = z.infer<typeof QualityFindingSeveritySchema>;

export const QUALITY_TARGET_KINDS = ['SCENE_PLAN', 'EDL', 'RENDER_OUTPUT'] as const;
export const QualityTargetKindSchema = z.enum(QUALITY_TARGET_KINDS);
export type QualityTargetKind = z.infer<typeof QualityTargetKindSchema>;

export const QUALITY_SUGGESTED_OPERATIONS = [
  'NONE',
  'REORDER_SCENE',
  'ADJUST_TIMING',
  'REPLACE_ASSET',
  'CORRECT_SUBTITLE',
  'ADJUST_TRANSITION',
] as const;
export const QualitySuggestedOperationSchema = z.enum(QUALITY_SUGGESTED_OPERATIONS);
export type QualitySuggestedOperation = z.infer<typeof QualitySuggestedOperationSchema>;

export const QualityEvaluationFindingV1Schema = z
  .object({
    id: z.string().min(1).max(120),
    dimension: QualityEvaluationDimensionSchema,
    severity: QualityFindingSeveritySchema,
    confidence: z.number().min(0).max(1),
    evidenceBasis: EvidenceBasisSchema,
    explanation: z.string().trim().min(1).max(1000),
    evidenceRefs: z.array(z.string().trim().min(1).max(200)).max(20),
    recommendedAction: z.string().trim().min(1).max(500),
    suggestedOperation: QualitySuggestedOperationSchema.default('NONE'),
    targetSceneId: z.string().min(1).max(190).optional(),
    targetAssetId: z.string().min(1).max(190).optional(),
  })
  .strict();
export type QualityEvaluationFindingV1 = z.infer<typeof QualityEvaluationFindingV1Schema>;

export const DimensionScoreEntrySchema = z
  .object({
    score: z.number().min(0).max(100).nullable(),
    evidenceBasis: EvidenceBasisSchema,
    summary: z.string().trim().min(1).max(400),
  })
  .strict();
export type DimensionScoreEntry = z.infer<typeof DimensionScoreEntrySchema>;

export const UnavailableSignalSchema = z
  .object({
    dimension: QualityEvaluationDimensionSchema,
    signalName: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(1).max(400),
  })
  .strict();
export type UnavailableSignal = z.infer<typeof UnavailableSignalSchema>;

export const MeasuredFactsSummarySchema = z
  .object({
    sceneCount: z.number().int().min(0),
    edlVideoClipCount: z.number().int().min(0),
    edlAudioTrackCount: z.number().int().min(0),
    linkedValidatedAssetCount: z.number().int().min(0),
    missingOrInvalidAssetCount: z.number().int().min(0),
    timelineCoverageFrames: z.number().int().min(0),
    renderOutputVerified: z.boolean(),
    subtitleCueCount: z.number().int().min(0),
  })
  .strict();
export type MeasuredFactsSummary = z.infer<typeof MeasuredFactsSummarySchema>;

export const VideoQualityEvaluationReportV1Schema = z
  .object({
    schemaVersion: z.literal('1.0'),
    evaluatorVersion: z.string().trim().min(1).max(64),
    videoProjectId: IdSchema,
    workspaceId: IdSchema,
    targetKind: QualityTargetKindSchema,
    targetId: IdSchema,
    scenePlanRevision: z.number().int().min(1).nullable().optional(),
    edlRevision: z.number().int().min(1).nullable().optional(),
    renderOutputId: IdSchema.nullable().optional(),
    overallScore: z.number().min(0).max(100),
    dimensionScores: z.record(QualityEvaluationDimensionSchema, DimensionScoreEntrySchema),
    findings: z.array(QualityEvaluationFindingV1Schema).max(60),
    measuredFactsSummary: MeasuredFactsSummarySchema,
    unavailableSignals: z.array(UnavailableSignalSchema).max(30),
    providerAssisted: z.boolean(),
    providerName: z.string().trim().max(120).nullable().optional(),
    correlationId: z.string().trim().min(1).max(190),
    evaluatedAt: UtcIsoTimestampSchema,
  })
  .strict();
export type VideoQualityEvaluationReportV1 = z.infer<typeof VideoQualityEvaluationReportV1Schema>;

export const EvaluateVideoQualityInputSchema = z
  .object({
    targetKind: QualityTargetKindSchema.optional(),
    scenePlanId: IdSchema.optional(),
    edlRevision: z.number().int().min(1).optional(),
    renderOutputId: IdSchema.optional(),
    brief: z.string().trim().max(4000).optional(),
    script: z.string().trim().max(8000).optional(),
    useProviderAssist: z.boolean().optional().default(false),
  })
  .strict();
export type EvaluateVideoQualityInput = z.infer<typeof EvaluateVideoQualityInputSchema>;

export const VideoQualityEvaluationRecordSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  idempotencyKey: z.string().nullable().optional(),
  requestHash: z.string().min(1),
  targetKind: QualityTargetKindSchema,
  targetId: IdSchema,
  reportRevision: z.number().int().min(1),
  overallScore: z.number().min(0).max(100),
  reportJson: VideoQualityEvaluationReportV1Schema,
  reportHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdBy: z.string().min(1),
  createdAt: UtcIsoTimestampSchema,
});
export type VideoQualityEvaluationRecord = z.infer<typeof VideoQualityEvaluationRecordSchema>;

export const PublicVideoQualityEvaluationDtoSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  targetKind: QualityTargetKindSchema,
  targetId: IdSchema,
  reportRevision: z.number().int().min(1),
  overallScore: z.number().min(0).max(100),
  reportJson: VideoQualityEvaluationReportV1Schema,
  reportHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdBy: z.string().min(1),
  createdAt: UtcIsoTimestampSchema,
});
export type PublicVideoQualityEvaluationDto = z.infer<typeof PublicVideoQualityEvaluationDtoSchema>;
