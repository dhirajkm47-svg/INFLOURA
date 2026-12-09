import { z } from 'zod';
import { IdSchema, UtcIsoTimestampSchema } from './common.js';
import { ScenePlanV1Schema, SceneTransitionRecommendationSchema } from './video-scene-plan.js';

export const REVISION_OPERATION_TYPES = [
  'REORDER_SCENE',
  'ADJUST_TIMING',
  'REPLACE_ASSET',
  'CORRECT_SUBTITLE',
  'ADJUST_TRANSITION',
] as const;
export const RevisionOperationTypeSchema = z.enum(REVISION_OPERATION_TYPES);
export type RevisionOperationType = z.infer<typeof RevisionOperationTypeSchema>;

export const REVISION_PROPOSAL_STATUSES = [
  'PROPOSED',
  'VALIDATED',
  'VALIDATION_FAILED',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
] as const;
export const RevisionProposalStatusSchema = z.enum(REVISION_PROPOSAL_STATUSES);
export type RevisionProposalStatus = z.infer<typeof RevisionProposalStatusSchema>;

export const RevisionPatchOperationSchema = z
  .object({
    operationType: RevisionOperationTypeSchema,
    sourceFindingId: z.string().trim().min(1).max(120),
    rationale: z.string().trim().min(1).max(500),
    targetSceneId: IdSchema,
    newOrderIndex: z.number().int().min(0).max(49).optional(),
    newStartFrame: z.number().int().min(0).optional(),
    newEndFrame: z.number().int().positive().optional(),
    replacementAssetId: IdSchema.optional(),
    newSubtitleText: z.string().trim().max(300).optional(),
    newTransition: SceneTransitionRecommendationSchema.optional(),
  })
  .strict();
export type RevisionPatchOperation = z.infer<typeof RevisionPatchOperationSchema>;

export const RevisionBeforeAfterDiffEntrySchema = z
  .object({
    sceneId: IdSchema,
    field: z.string().min(1).max(80),
    beforeValue: z.unknown(),
    afterValue: z.unknown(),
    sourceFindingId: z.string().min(1).max(120),
    rationale: z.string().min(1).max(500),
  })
  .strict();
export type RevisionBeforeAfterDiffEntry = z.infer<typeof RevisionBeforeAfterDiffEntrySchema>;

export const CreateRevisionProposalInputSchema = z
  .object({
    evaluationId: IdSchema,
    baseScenePlanId: IdSchema.optional(),
    cycleKey: z.string().trim().min(1).max(120).optional(),
    maxAttemptsPerCycle: z.number().int().min(1).max(10).optional().default(5),
    operations: z.array(RevisionPatchOperationSchema).max(20).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .strict();
export type CreateRevisionProposalInput = z.infer<typeof CreateRevisionProposalInputSchema>;

export const RevisionDecisionInputSchema = z
  .object({
    expectedVersion: z.number().int().min(1).optional(),
    expectedEdlRevision: z.number().int().min(0).optional(),
    decisionNotes: z.string().trim().max(500).optional(),
  })
  .strict();
export type RevisionDecisionInput = z.infer<typeof RevisionDecisionInputSchema>;

export const VideoRevisionProposalRecordSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  evaluationId: IdSchema,
  baseScenePlanId: IdSchema,
  baseScenePlanRevision: z.number().int().min(1),
  baseEdlRevision: z.number().int().min(0),
  cycleKey: z.string().min(1),
  attemptNumber: z.number().int().min(1),
  maxAttemptsPerCycle: z.number().int().min(1),
  idempotencyKey: z.string().nullable().optional(),
  requestHash: z.string().min(1),
  status: RevisionProposalStatusSchema,
  operationsJson: z.array(RevisionPatchOperationSchema),
  beforeAfterDiffJson: z.array(RevisionBeforeAfterDiffEntrySchema),
  proposedScenePlanJson: ScenePlanV1Schema,
  candidateEdlJson: z.record(z.unknown()).nullable().optional(),
  candidateEdlHash: z.string().nullable().optional(),
  validationErrorsJson: z.array(z.string()).nullable().optional(),
  approvedEdlRevision: z.number().int().min(1).nullable().optional(),
  approvedScenePlanRevision: z.number().int().min(1).nullable().optional(),
  decidedBy: z.string().nullable().optional(),
  decisionNotes: z.string().nullable().optional(),
  version: z.number().int().min(1),
  createdBy: z.string().min(1),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type VideoRevisionProposalRecord = z.infer<typeof VideoRevisionProposalRecordSchema>;

export const VideoRevisionProposalEventSchema = z.object({
  id: IdSchema,
  proposalId: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  eventType: z.string().min(1),
  actorSubject: z.string().min(1),
  previousStatus: RevisionProposalStatusSchema.nullable(),
  newStatus: RevisionProposalStatusSchema,
  detailsJson: z.record(z.unknown()).nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
});
export type VideoRevisionProposalEvent = z.infer<typeof VideoRevisionProposalEventSchema>;
