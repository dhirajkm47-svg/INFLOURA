import type {
  ApprovalAuditEntry,
  ApprovalRequest,
  ContentDraft,
  CreateContentDraftInput,
  ContentStatus,
  ContentPlatform,
  ContentFormat,
  RenderedMediaAsset,
} from '@infloura/schemas';
import type { WorkerFencingContext, WriterTestHooks } from './cycle.interface.js';

export interface AtomicDraftEditInput {
  draftId: string;
  updates: Partial<
    Pick<
      ContentDraft,
      'title' | 'body' | 'caption' | 'hook' | 'callToAction' | 'hashtags' | 'visualSuggestions' | 'structuredContent'
    >
  >;
  editedFields: string[];
  editorSubject: string;
  computeHash: (
    mergedDraft: ContentDraft,
    latestApprovalPayload?: Record<string, unknown>
  ) => {
    newHash: string;
    buildApprovalPayload: (existingPayload: Record<string, unknown>) => Record<string, unknown>;
  };
  beforeCommitHook?: (() => Promise<void> | void) | undefined;
}

export interface AtomicDraftEditResult {
  draft: ContentDraft;
  updatedApprovals: ApprovalRequest[];
  createdApproval: ApprovalRequest | null;
  auditEntries: ApprovalAuditEntry[];
}

export interface ContentDraftFilterOptions {
  workspaceId?: string | null | undefined;
  cycleId?: string | undefined;
  strategyId?: string | undefined;
  status?: ContentStatus | undefined;
  platform?: ContentPlatform | undefined;
  format?: ContentFormat | undefined;
  opportunityId?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface AttachMediaAssetOptions {
  expectedOriginalHash?: string | undefined;
  reason?: string | undefined;
}

export interface IContentDraftRepository {
  create(
    input: CreateContentDraftInput & { id?: string; workspaceId?: string | null | undefined },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<ContentDraft>;
  getById(id: string): Promise<ContentDraft | null>;
  list(options?: ContentDraftFilterOptions): Promise<ContentDraft[]>;
  updateStatus(id: string, status: ContentStatus): Promise<ContentDraft | null>;
  updateContent(
    id: string,
    updates: Partial<
      Pick<
        ContentDraft,
        'title' | 'body' | 'caption' | 'hook' | 'callToAction' | 'hashtags' | 'visualSuggestions' | 'structuredContent' | 'payloadHash' | 'mediaAsset'
      >
    >
  ): Promise<ContentDraft | null>;
  attachMediaAssetAndInvalidateApprovals(
    draftId: string,
    mediaAsset: RenderedMediaAsset,
    newPayloadHash: string,
    options?: AttachMediaAssetOptions
  ): Promise<ContentDraft>;
  editDraftAndSyncApprovalsAtomically?(input: AtomicDraftEditInput): Promise<AtomicDraftEditResult | null>;
  isMediaFilenameReferenced(filename: string): Promise<boolean>;
  delete(id: string): Promise<boolean>;
}
