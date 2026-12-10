import type {
  ApprovalActionType,
  ApprovalActorType,
  ApprovalAuditEntry,
  ApprovalRequest,
  ApprovalStatus,
  ReviewFeedbackCategory,
} from '@infloura/schemas';
import type { WorkerFencingContext, WriterTestHooks } from '@infloura/database';
import type { GeneratedContent } from '../content-generation/types.js';

export interface ApprovalCallerIdentity {
  subject: string;
  actorType: ApprovalActorType;
  scopes: string[];
}

export interface CreateApprovalFromContentInput {
  content: GeneratedContent;
  actionType?: ApprovalActionType | undefined;
  expiresAt?: string | undefined;
}

export interface ApprovalDecisionInput {
  approvalId: string;
  decision: 'APPROVED' | 'REJECTED' | 'REVISION_REQUESTED';
  reviewerId: string;
  expectedPayloadHash: string;
  feedback?: string | undefined;
  feedbackCategory?: ReviewFeedbackCategory | undefined;
  workerFencing?: WorkerFencingContext | undefined;
  testHooks?: WriterTestHooks | undefined;
}

export interface ApprovalQueueItem {
  approvalId: string;
  draftId: string;
  contentId: string;
  contentType: string;
  channel: string;
  format: string;
  version: number;
  title: string;
  hookText: string;
  primaryBody: string;
  caption: string;
  callToActionText: string;
  keywordTrigger?: string | undefined;
  structuredContent: unknown;
  qualityScore: number;
  claimSafetyPassed: boolean;
  productFactsVerified: boolean;
  payloadHash: string;
  status: ApprovalStatus;
  expiresAt?: string | null | undefined;
  createdAt: string;
}

export interface IApprovalService {
  createApprovalRequest(input: CreateApprovalFromContentInput): Promise<ApprovalRequest>;
  getApprovalRequest(approvalId: string): Promise<ApprovalRequest | null>;
  listPendingQueue(options?: { limit?: number; offset?: number }): Promise<ApprovalQueueItem[]>;
  submitDecision(input: ApprovalDecisionInput, identity: ApprovalCallerIdentity): Promise<ApprovalRequest>;
  getAuditHistory(approvalId: string): Promise<ApprovalAuditEntry[]>;
}
