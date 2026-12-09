import { z } from 'zod';
import { IdSchema, UtcIsoTimestampSchema } from './common.js';
import { EnqueueAiPlanningJobInputSchema } from './video-scene-plan.js';

export const INTELLIGENT_WORKFLOW_STATES = [
  'BRIEF_VALIDATED',
  'CONTENT_ANALYZED',
  'ASSETS_ANALYZED',
  'PLANNING_QUEUED',
  'PLANNING_COMPLETED',
  'CANDIDATE_EDL_VALIDATED',
  'QUALITY_EVALUATED',
  'REVISION_PROPOSED',
  'AWAITING_HUMAN_REVIEW',
  'HUMAN_APPROVED',
  'HUMAN_REJECTED',
  'RENDER_AUTHORIZED',
  'RETRY_WAIT',
  'FAILED',
  'CANCELLED',
] as const;
export const IntelligentWorkflowStateSchema = z.enum(INTELLIGENT_WORKFLOW_STATES);
export type IntelligentWorkflowState = z.infer<typeof IntelligentWorkflowStateSchema>;

export const StartIntelligentWorkflowInputSchema = z
  .object({
    brief: EnqueueAiPlanningJobInputSchema,
    autoProposeRevisions: z.boolean().optional().default(true),
    maxAttempts: z.number().int().min(1).max(10).optional().default(3),
  })
  .strict();
export type StartIntelligentWorkflowInput = z.infer<typeof StartIntelligentWorkflowInputSchema>;

export const VideoIntelligentWorkflowSchema = z.object({
  id: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  idempotencyKey: z.string().regex(/^[a-zA-Z0-9._-]{8,128}$/),
  requestHash: z.string().min(1),
  status: IntelligentWorkflowStateSchema,
  inputJson: StartIntelligentWorkflowInputSchema,
  correlationId: z.string().min(1),
  planningJobId: IdSchema.nullable().optional(),
  scenePlanId: IdSchema.nullable().optional(),
  scenePlanRevision: z.number().int().min(1).nullable().optional(),
  qualityEvaluationId: IdSchema.nullable().optional(),
  revisionProposalId: IdSchema.nullable().optional(),
  approvedEdlRevision: z.number().int().min(1).nullable().optional(),
  renderJobId: IdSchema.nullable().optional(),
  attemptCount: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  retryGeneration: z.number().int().min(0),
  leaseOwner: z.string().nullable().optional(),
  leaseExpiresAt: UtcIsoTimestampSchema.nullable().optional(),
  leaseEpoch: z.number().int().min(0),
  version: z.number().int().min(1),
  availableAt: UtcIsoTimestampSchema,
  lastErrorCode: z.string().nullable().optional(),
  createdBy: z.string().min(1),
  createdAt: UtcIsoTimestampSchema,
  updatedAt: UtcIsoTimestampSchema,
});
export type VideoIntelligentWorkflow = z.infer<typeof VideoIntelligentWorkflowSchema>;

export const VideoIntelligentWorkflowEventSchema = z.object({
  id: IdSchema,
  workflowId: IdSchema,
  videoProjectId: IdSchema,
  workspaceId: IdSchema,
  eventType: z.string().min(1),
  actorSubject: z.string().min(1),
  correlationId: z.string().min(1),
  previousStatus: IntelligentWorkflowStateSchema.nullable(),
  newStatus: IntelligentWorkflowStateSchema,
  leaseEpoch: z.number().int().min(0),
  detailsJson: z.record(z.unknown()).nullable().optional(),
  createdAt: UtcIsoTimestampSchema,
});
export type VideoIntelligentWorkflowEvent = z.infer<typeof VideoIntelligentWorkflowEventSchema>;
