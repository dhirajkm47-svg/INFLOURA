import { z } from 'zod';
import { EdlProfileSchema } from './video-edl.js';
import { SceneNarrativePurposeSchema, SceneShotTypeSchema } from './video-scene-plan.js';

export const ContentSegmentAnalysisSchema = z
  .object({
    segmentIndex: z.number().int().min(0),
    section: z.enum(['HOOK', 'INTRO', 'BODY', 'CONCLUSION', 'CTA']),
    narrativePurpose: SceneNarrativePurposeSchema,
    suggestedShotType: SceneShotTypeSchema,
    originalText: z.string().min(1).max(2000),
    objective: z.string().min(1).max(300),
    subtitleSuggestion: z.string().min(1).max(300),
    wordCount: z.number().int().min(0),
    estimatedDurationMs: z.number().int().positive(),
    recommendedStartFrame: z.number().int().min(0),
    recommendedEndFrame: z.number().int().positive(),
    isEstimate: z.literal(true),
  })
  .strict();
export type ContentSegmentAnalysis = z.infer<typeof ContentSegmentAnalysisSchema>;

export const ContentAnalysisResultV1Schema = z
  .object({
    schemaVersion: z.literal('1.0'),
    analyzerVersion: z.string().min(1),
    promptVersion: z.string().min(1),
    originalBrief: z.string(),
    originalScript: z.string().optional(),
    normalizedBrief: z.string().min(1),
    normalizedScript: z.string(),
    detectedLanguage: z.string().min(2).max(16),
    speakingWpmUsed: z.number().int().min(60).max(300),
    profile: EdlProfileSchema,
    fpsNum: z.number().int().positive(),
    fpsDen: z.number().int().positive(),
    totalEstimatedDurationMs: z.number().int().positive(),
    totalRecommendedFrames: z.number().int().positive(),
    hasHook: z.boolean(),
    hasCta: z.boolean(),
    warnings: z.array(z.string()),
    segments: z.array(ContentSegmentAnalysisSchema).min(1).max(50),
    analysisSource: z.enum(['DETERMINISTIC', 'MODEL_ASSISTED_WITH_FALLBACK']),
  })
  .strict();
export type ContentAnalysisResultV1 = z.infer<typeof ContentAnalysisResultV1Schema>;
