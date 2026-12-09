import { z } from 'zod';
import { IdSchema, UtcIsoTimestampSchema } from './common.js';
import { MediaAssetKindSchema } from './media-asset.js';

export const MULTIMODAL_ANALYSIS_MODES = [
  'METADATA_ONLY',
  'VISUAL_FRAMES_AND_METADATA',
  'PROVIDER_INTERPRETATION',
  'UNAVAILABLE',
] as const;
export const MultimodalAnalysisModeSchema = z.enum(MULTIMODAL_ANALYSIS_MODES);
export type MultimodalAnalysisMode = z.infer<typeof MultimodalAnalysisModeSchema>;

export const MULTIMODAL_EVIDENCE_ORIGINS = [
  'ACTUAL_VISUAL_ANALYSIS',
  'PROVIDER_INTERPRETATION',
  'METADATA_ONLY',
  'UNAVAILABLE',
] as const;
export const MultimodalEvidenceOriginSchema = z.enum(MULTIMODAL_EVIDENCE_ORIGINS);
export type MultimodalEvidenceOrigin = z.infer<typeof MultimodalEvidenceOriginSchema>;

export const MULTIMODAL_RESULT_STATUSES = [
  'METADATA_ONLY',
  'FRAME_EXTRACTED',
  'ACTUAL_VISUAL_ANALYSIS',
  'PROVIDER_UNAVAILABLE',
  'ANALYSIS_FAILED',
] as const;
export const MultimodalResultStatusSchema = z.enum(MULTIMODAL_RESULT_STATUSES);
export type MultimodalResultStatus = z.infer<typeof MultimodalResultStatusSchema>;

export const MultimodalLimitsSchema = z
  .object({
    maxFramesPerAsset: z.number().int().min(1).max(8).default(4),
    maxImageBytes: z.number().int().min(1024).max(2_097_152).default(524_288),
    maxTotalPayloadBytes: z.number().int().min(1024).max(4_194_304).default(2_097_152),
    maxDurationMs: z.number().int().min(1000).max(600_000).default(180_000),
    maxResponseBytes: z.number().int().min(1024).max(262_144).default(65_536),
    timeoutMs: z.number().int().min(500).max(30_000).default(8_000),
  })
  .strict();
export type MultimodalLimits = z.infer<typeof MultimodalLimitsSchema>;

export const MultimodalProviderCapabilitiesSchema = z
  .object({
    supportsImages: z.boolean(),
    supportsVideoFrames: z.boolean(),
    textTransportOnly: z.boolean(),
    maxImagesPerRequest: z.number().int().min(0).max(16),
    maxImageBytes: z.number().int().min(0),
  })
  .strict();
export type MultimodalProviderCapabilities = z.infer<typeof MultimodalProviderCapabilitiesSchema>;

export const MultimodalFrameSampleRefSchema = z
  .object({
    assetId: IdSchema,
    timestampMs: z.number().int().min(0),
    frameIndex: z.number().int().min(0),
    mimeType: z.string().min(1).max(100),
    byteSize: z.number().int().min(1),
    sha256Hex: z.string().regex(/^[a-f0-9]{64}$/),
    extractionMethod: z.enum(['IMAGE_DIRECT', 'LOCAL_FRAME_SAMPLE']),
  })
  .strict();
export type MultimodalFrameSampleRef = z.infer<typeof MultimodalFrameSampleRefSchema>;

export const MultimodalVisualObservationSchema = z
  .object({
    timestampMs: z.number().int().min(0),
    frameIndex: z.number().int().min(0),
    evidenceOrigin: MultimodalEvidenceOriginSchema,
    summary: z.string().trim().min(1).max(500),
    detectedSubjects: z.array(z.string().trim().min(1).max(80)).max(15),
    confidence: z.number().min(0).max(1),
  })
  .strict();
export type MultimodalVisualObservation = z.infer<typeof MultimodalVisualObservationSchema>;

export const MultimodalAssetAnalysisResultV1Schema = z
  .object({
    schemaVersion: z.literal('1.0'),
    assetId: IdSchema,
    workspaceId: IdSchema,
    mediaKind: MediaAssetKindSchema,
    analysisMode: MultimodalAnalysisModeSchema,
    evidenceOrigin: MultimodalEvidenceOriginSchema,
    isMetadataOnlyFallback: z.boolean(),
    providerName: z.string().trim().min(1).max(120),
    resultStatus: MultimodalResultStatusSchema.optional(),
    submittedImageEvidenceToProvider: z.boolean().default(false),
    capabilities: MultimodalProviderCapabilitiesSchema,
    frameSamples: z.array(MultimodalFrameSampleRefSchema).max(16),
    visualObservations: z.array(MultimodalVisualObservationSchema).max(32),
    unavailableReasons: z.array(z.string().trim().min(1).max(400)).max(20),
    correlationId: z.string().trim().min(1).max(190),
    latencyMs: z.number().int().min(0),
    sanitizedError: z.string().trim().max(400).nullable().optional(),
    analyzedAt: UtcIsoTimestampSchema,
  })
  .strict()
  .refine(
    (r) =>
      !(
        r.analysisMode === 'METADATA_ONLY' &&
        (r.evidenceOrigin === 'ACTUAL_VISUAL_ANALYSIS' || r.visualObservations.length > 0)
      ),
    {
      message: 'Metadata-only results cannot report ACTUAL_VISUAL_ANALYSIS or visualObservations',
    }
  )
  .refine(
    (r) =>
      r.resultStatus !== 'ACTUAL_VISUAL_ANALYSIS' ||
      (r.submittedImageEvidenceToProvider === true && r.frameSamples.length > 0),
    {
      message:
        'ACTUAL_VISUAL_ANALYSIS requires verified submittedImageEvidenceToProvider=true and at least 1 frame sample',
    }
  );
export type MultimodalAssetAnalysisResultV1 = z.infer<typeof MultimodalAssetAnalysisResultV1Schema>;
