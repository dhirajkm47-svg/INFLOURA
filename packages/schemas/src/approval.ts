import crypto from 'node:crypto';
import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';

/**
 * Human Approval System & Audit Schemas
 */

export const ApprovalStatusSchema = z.enum([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'REVISION_REQUESTED',
  'EXPIRED',
  'CANCELLED',
]);

export const ApprovalActionTypeSchema = z.enum([
  'PUBLISH_SOCIAL_POST',
  'UPDATE_CAMPAIGN',
  'DISPATCH_NEWSLETTER',
  'EXTERNAL_MUTATION',
  'UPDATE_MARKETING_POLICY',
]);

export const ApprovalActorTypeSchema = z.enum([
  'HUMAN_OPERATOR',
  'AGENT',
  'SYSTEM',
]);

export const ReviewFeedbackCategorySchema = z.enum([
  'GENERAL',
  'CLAIM_CONCERN',
  'PRODUCT_FACT_CONCERN',
  'BRAND_VOICE_CONCERN',
  'FORMAT_CONCERN',
  'FACTUAL_CONCERN',
  'CTA_CONCERN',
]);

export const ApprovalDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'REVISION_REQUESTED', 'CANCELLED']),
  reviewerId: z.string().min(1, 'Reviewer ID cannot be empty'),
  feedback: z.string().optional(),
  feedbackCategory: ReviewFeedbackCategorySchema.default('GENERAL'),
  editedPayload: z.record(z.unknown()).optional(),
});

export const HumanApprovalDecisionInputSchema = z.object({
  approvalId: IdSchema,
  decision: z.enum(['APPROVED', 'REJECTED', 'REVISION_REQUESTED']),
  reviewerId: z.string().min(1, 'Reviewer ID cannot be empty'),
  expectedPayloadHash: z.string().min(1, 'Expected payload hash cannot be empty'),
  feedback: z.string().optional(),
  feedbackCategory: ReviewFeedbackCategorySchema.default('GENERAL'),
});

export const ApprovalRequestSchema = z.object({
  id: IdSchema,
  draftId: IdSchema,
  actionType: ApprovalActionTypeSchema,
  payload: z.record(z.unknown()),
  payloadHash: z.string().min(1, 'Payload hash cannot be empty'),
  status: ApprovalStatusSchema,
  reviewerFeedback: z.string().optional().nullable(),
  approvedBy: z.string().optional().nullable(),
  approvedAt: IsoDateTimeSchema.optional().nullable(),
  expiresAt: IsoDateTimeSchema.optional().nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

export const CreateApprovalRequestInputSchema = ApprovalRequestSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const ApprovalAuditEntrySchema = z.object({
  id: IdSchema,
  approvalId: IdSchema,
  previousStatus: z.string().min(1),
  newStatus: z.string().min(1),
  actor: ApprovalActorTypeSchema,
  metadata: z.record(z.unknown()).optional(),
  createdAt: IsoDateTimeSchema,
});

export const CreateApprovalAuditEntryInputSchema = ApprovalAuditEntrySchema.omit({
  id: true,
  createdAt: true,
});

export interface CanonicalContentSnapshotInput {
  contentId: string;
  version: number;
  title: string;
  hookText: string;
  primaryBody: string;
  caption: string;
  callToActionText: string;
  keywordTrigger?: string | undefined;
  structuredContent?: unknown;
}

export function computeCanonicalApprovalHash(input: CanonicalContentSnapshotInput): string {
  const canonicalRepresentation = {
    contentId: input.contentId,
    version: input.version,
    title: input.title,
    hookText: input.hookText,
    primaryBody: input.primaryBody,
    caption: input.caption,
    callToActionText: input.callToActionText,
    keywordTrigger: input.keywordTrigger || '',
    structuredContent: input.structuredContent || {},
  };

  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalRepresentation))
    .digest('hex');
}

export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type ApprovalActionType = z.infer<typeof ApprovalActionTypeSchema>;
export type ApprovalActorType = z.infer<typeof ApprovalActorTypeSchema>;
export type ReviewFeedbackCategory = z.infer<typeof ReviewFeedbackCategorySchema>;
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;
export type HumanApprovalDecisionInput = z.infer<typeof HumanApprovalDecisionInputSchema>;
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;
export type CreateApprovalRequestInput = z.infer<typeof CreateApprovalRequestInputSchema>;
export type ApprovalAuditEntry = z.infer<typeof ApprovalAuditEntrySchema>;
export type CreateApprovalAuditEntryInput = z.infer<typeof CreateApprovalAuditEntryInputSchema>;
