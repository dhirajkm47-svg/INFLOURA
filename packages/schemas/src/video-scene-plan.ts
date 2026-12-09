import { z } from 'zod';
import { IdSchema, UtcIsoTimestampSchema } from './common.js';
import { EdlProfileSchema, EDL_PROFILE_DEFAULTS, framesToMs } from './video-edl.js';

export const AI_PLANNING_JOB_STATUSES = [
  'QUEUED',
  'RUNNING',
  'RETRY_WAIT',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export const VideoAiPlanningJobStatusSchema = z.enum(AI_PLANNING_JOB_STATUSES);
export type VideoAiPlanningJobStatus = z.infer<typeof VideoAiPlanningJobStatusSchema>;

export const SCENE_PLAN_STATUSES = ['PROPOSED', 'ACCEPTED', 'REJECTED', 'SUPERSEDED'] as const;
export const VideoScenePlanStatusSchema = z.enum(SCENE_PLAN_STATUSES);
export type VideoScenePlanStatus = z.infer<typeof VideoScenePlanStatusSchema>;

export const SCENE_NARRATIVE_PURPOSES = [
  'HOOK',
  'PROBLEM',
  'SOLUTION',
  'PROOF',
  'CTA',
  'TRANSITION_BEAT',
] as const;
export const SceneNarrativePurposeSchema = z.enum(SCENE_NARRATIVE_PURPOSES);

export const SCENE_SHOT_TYPES = [
  'CLOSE_UP',
  'MEDIUM',
  'WIDE',
  'SCREEN_RECORDING',
  'B_ROLL',
  'TITLE_CARD',
] as const;
export const SceneShotTypeSchema = z.enum(SCENE_SHOT_TYPES);

export const SCENE_CAMERA_MOVEMENTS = [
  'STATIC',
  'PAN',
  'ZOOM_IN',
  'ZOOM_OUT',
  'HANDHELD',
] as const;
export const SceneCameraMovementSchema = z.enum(SCENE_CAMERA_MOVEMENTS);

export const SceneTransitionRecommendationSchema = z
  .object({
    type: z.enum(['NONE', 'CROSSFADE']),
    durationFrames: z.number().int().min(0).max(300),
  })
  .strict();

export const SceneProposalV1Schema = z
  .object({
    sceneId: IdSchema,
    orderIndex: z.number().int().min(0).max(49),
    narrativePurpose: SceneNarrativePurposeSchema,
    objective: z.string().trim().min(1).max(300),
    startFrame: z.number().int().min(0),
    endFrame: z.number().int().positive(),
    scriptSegment: z.string().trim().max(1000),
    visualIntent: z.string().trim().min(1).max(500),
    shotType: SceneShotTypeSchema,
    cameraMovement: SceneCameraMovementSchema.default('STATIC'),
    suggestedAssetId: IdSchema.nullable().optional(),
    suggestedSourceInFrame: z.number().int().min(0).default(0),
    suggestedSourceOutFrame: z.number().int().positive().optional(),
    transitionToNext: SceneTransitionRecommendationSchema.default({
      type: 'NONE',
      durationFrames: 0,
    }),
    subtitleOverlayText: z.string().trim().max(300).optional(),
    confidence: z.number().min(0).max(1),
    explanation: z.string().trim().min(1).max(500),
  })
  .strict()
  .refine((s) => s.endFrame > s.startFrame, {
    message: 'Scene endFrame must be strictly greater than startFrame',
  })
  .refine(
    (s) =>
      s.suggestedSourceOutFrame === undefined ||
      s.suggestedSourceOutFrame > s.suggestedSourceInFrame,
    {
      message: 'suggestedSourceOutFrame must be strictly greater than suggestedSourceInFrame',
    }
  );
export type SceneProposalV1 = z.infer<typeof SceneProposalV1Schema>;

export const ScenePlanAudioRecommendationSchema = z
  .object({
    voiceoverAssetId: IdSchema.nullable().optional(),
    backgroundMusicAssetId: IdSchema.nullable().optional(),
    duckingEnabled: z.boolean().default(true),
    rationale: z.string().trim().min(1).max(500),
  })
  .strict();

export const ScenePlanV1Schema = z
  .object({
    schemaVersion: z.literal('1.0'),
    projectId: IdSchema,
    workspaceId: IdSchema,
    planRevision: z.number().int().min(1),
    sourcePlanningJobId: IdSchema,
    promptVersion: z.string().trim().min(1).max(64),
    profile: EdlProfileSchema,
    fpsNum: z.number().int().min(1).max(240000).default(30),
    fpsDen: z.number().int().min(1).max(1001).default(1),
    targetDurationMs: z.number().int().min(1000).max(180_000),
    narrativeSummary: z.string().trim().min(1).max(1000),
    scenes: z.array(SceneProposalV1Schema).min(1).max(50),
    audioPlan: ScenePlanAudioRecommendationSchema.optional(),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const maxProfileMs = EDL_PROFILE_DEFAULTS[plan.profile].maxDurationMs;
    if (plan.targetDurationMs > maxProfileMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetDurationMs'],
        message: `targetDurationMs (${plan.targetDurationMs}ms) exceeds profile "${plan.profile}" limit (${maxProfileMs}ms)`,
      });
    }

    for (let i = 0; i < plan.scenes.length; i++) {
      const scene = plan.scenes[i]!;
      if (scene.orderIndex !== i) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['scenes', i, 'orderIndex'],
          message: `Scene orderIndex must be sequential (expected ${i}, got ${scene.orderIndex})`,
        });
      }
      if (i === 0 && scene.startFrame !== 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['scenes', 0, 'startFrame'],
          message: 'First scene must start at frame 0',
        });
      }
      if (i > 0) {
        const prev = plan.scenes[i - 1]!;
        if (scene.startFrame < prev.endFrame && prev.transitionToNext.type === 'NONE') {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['scenes', i, 'startFrame'],
            message: `Scene "${scene.sceneId}" overlaps previous scene without a transition`,
          });
        }
        if (scene.startFrame > prev.endFrame) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['scenes', i, 'startFrame'],
            message: `Scene "${scene.sceneId}" leaves an unintended gap after previous scene`,
          });
        }
      }
      if (i === plan.scenes.length - 1 && scene.transitionToNext.type !== 'NONE') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['scenes', i, 'transitionToNext'],
          message: 'Last scene cannot have transitionToNext',
        });
      }
    }

    const lastScene = plan.scenes[plan.scenes.length - 1]!;
    const totalMs = framesToMs(lastScene.endFrame, plan.fpsNum, plan.fpsDen);
    if (totalMs > maxProfileMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scenes'],
        message: `Total scene duration (${totalMs}ms) exceeds profile "${plan.profile}" limit (${maxProfileMs}ms)`,
      });
    }
  });
export type ScenePlanV1 = z.infer<typeof ScenePlanV1Schema>;

export const EnqueueAiPlanningJobInputSchema = z
  .object({
    profile: EdlProfileSchema.optional().default('REEL_9_16'),
    targetDurationMs: z.number().int().min(1000).max(180_000).optional().default(30_000),
    brief: z.string().trim().min(1).max(4000),
    script: z.string().trim().max(8000).optional(),
    targetAudience: z.string().trim().max(500).optional(),
    tone: z.string().trim().max(200).optional(),
    maxAttempts: z.number().int().min(1).max(10).optional().default(3),
  })
  .strict();
export type EnqueueAiPlanningJobInput = z.infer<typeof EnqueueAiPlanningJobInputSchema>;

export const AiPlanningTokenUsageSchema = z
  .object({
    promptTokens: z.number().int().min(0),
    completionTokens: z.number().int().min(0),
    totalTokens: z.number().int().min(0),
  })
  .strict();
export type AiPlanningTokenUsage = z.infer<typeof AiPlanningTokenUsageSchema>;

export const VideoAiPlanningJobSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  status: VideoAiPlanningJobStatusSchema,
  idempotencyKey: z.string().regex(/^[a-zA-Z0-9._-]{8,128}$/),
  requestHash: z.string().min(1),
  briefJson: EnqueueAiPlanningJobInputSchema,
  promptVersion: z.string().min(1),
  modelId: z.string().nullable().optional(),
  providerName: z.string().nullable().optional(),
  correlationId: z.string().min(1),
  attemptCount: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  totalAttempts: z.number().int().min(0),
  retryGeneration: z.number().int().min(0),
  leaseOwner: z.string().nullable().optional(),
  leaseExpiresAt: UtcIsoTimestampSchema.nullable().optional(),
  leaseEpoch: z.number().int().min(0),
  version: z.number().int().min(1),
  availableAt: UtcIsoTimestampSchema,
  startedAt: UtcIsoTimestampSchema.nullable().optional(),
  completedAt: UtcIsoTimestampSchema.nullable().optional(),
  tokenUsageJson: AiPlanningTokenUsageSchema.nullable().optional(),
  lastErrorCode: z.string().nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type VideoAiPlanningJob = z.infer<typeof VideoAiPlanningJobSchema>;

export const PublicVideoAiPlanningJobDtoSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  status: VideoAiPlanningJobStatusSchema,
  promptVersion: z.string().min(1),
  correlationId: z.string().min(1),
  attemptCount: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  totalAttempts: z.number().int().min(0),
  retryGeneration: z.number().int().min(0),
  availableAt: UtcIsoTimestampSchema,
  startedAt: UtcIsoTimestampSchema.nullable().optional(),
  completedAt: UtcIsoTimestampSchema.nullable().optional(),
  tokenUsageJson: AiPlanningTokenUsageSchema.nullable().optional(),
  lastErrorCode: z.string().nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type PublicVideoAiPlanningJobDto = z.infer<typeof PublicVideoAiPlanningJobDtoSchema>;

export const VideoScenePlanRecordSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  planningJobId: IdSchema,
  planRevision: z.number().int().min(1),
  status: VideoScenePlanStatusSchema,
  promptVersion: z.string().min(1),
  modelId: z.string().nullable().optional(),
  scenePlanJson: ScenePlanV1Schema,
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
  acceptedEdlRevision: z.number().int().min(1).nullable().optional(),
  createdBy: z.string().min(1),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type VideoScenePlanRecord = z.infer<typeof VideoScenePlanRecordSchema>;

export const SCENE_PLAN_WORKFLOW_STATES = [
  'AI_PROPOSAL_GENERATED',
  'HUMAN_REVIEW_REQUIRED',
  'PROPOSAL_EDITED',
  'PROPOSAL_ACCEPTED',
  'PROPOSAL_REJECTED',
  'EDL_CANDIDATE_GENERATED',
  'EDL_VALIDATION_PASSED',
  'EDL_VALIDATION_FAILED',
  'EDL_APPROVED',
] as const;
export const ScenePlanWorkflowStateSchema = z.enum(SCENE_PLAN_WORKFLOW_STATES);
export type ScenePlanWorkflowState = z.infer<typeof ScenePlanWorkflowStateSchema>;

export const VideoScenePlanReviewSchema = z.object({
  id: IdSchema,
  scenePlanId: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  workflowStatus: ScenePlanWorkflowStateSchema,
  candidateEdlJson: z.record(z.unknown()).nullable().optional(),
  candidateEdlHash: z.string().nullable().optional(),
  validationErrorsJson: z.array(z.string()).nullable().optional(),
  approvedEdlRevision: z.number().int().min(1).nullable().optional(),
  reviewedBy: z.string().nullable().optional(),
  decisionNotes: z.string().nullable().optional(),
  version: z.number().int().min(1),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type VideoScenePlanReview = z.infer<typeof VideoScenePlanReviewSchema>;

export const VideoScenePlanAuditEventSchema = z.object({
  id: IdSchema,
  scenePlanId: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  eventType: z.string().min(1),
  actorSubject: z.string().min(1),
  planRevision: z.number().int().min(1),
  previousWorkflowStatus: ScenePlanWorkflowStateSchema.nullable(),
  newWorkflowStatus: ScenePlanWorkflowStateSchema,
  detailsJson: z.record(z.unknown()).nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
});
export type VideoScenePlanAuditEvent = z.infer<typeof VideoScenePlanAuditEventSchema>;

export const EditScenePlanInputSchema = z
  .object({
    expectedRevision: z.number().int().min(1),
    narrativeSummary: z.string().trim().min(1).max(1000).optional(),
    scenes: z.array(SceneProposalV1Schema).min(1).max(50),
    audioPlan: ScenePlanAudioRecommendationSchema.optional(),
    editNotes: z.string().trim().max(500).optional(),
  })
  .strict();
export type EditScenePlanInput = z.infer<typeof EditScenePlanInputSchema>;

export const ReviewDecisionInputSchema = z
  .object({
    expectedVersion: z.number().int().min(1).optional(),
    decisionNotes: z.string().trim().max(500).optional(),
  })
  .strict();

export const ApproveEdlFromPlanInputSchema = z
  .object({
    expectedVersion: z.number().int().min(1).optional(),
    expectedEdlRevision: z.number().int().min(0).optional(),
    decisionNotes: z.string().trim().max(500).optional(),
  })
  .strict();

export const PublicVideoScenePlanDtoSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  planningJobId: IdSchema,
  planRevision: z.number().int().min(1),
  status: VideoScenePlanStatusSchema,
  promptVersion: z.string().min(1),
  scenePlanJson: ScenePlanV1Schema,
  planHash: z.string(),
  acceptedEdlRevision: z.number().int().min(1).nullable().optional(),
  createdBy: z.string().min(1),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type PublicVideoScenePlanDto = z.infer<typeof PublicVideoScenePlanDtoSchema>;
