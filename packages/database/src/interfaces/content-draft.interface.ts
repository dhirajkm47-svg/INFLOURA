import type {
  ContentDraft,
  CreateContentDraftInput,
  ContentStatus,
  ContentPlatform,
  RenderedMediaAsset,
} from '@infloura/schemas';
import type { WorkerFencingContext, WriterTestHooks } from './cycle.interface.js';

export interface ContentDraftFilterOptions {
  status?: ContentStatus | undefined;
  platform?: ContentPlatform | undefined;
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
    input: CreateContentDraftInput & { id?: string },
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
        'body' | 'hook' | 'callToAction' | 'hashtags' | 'visualSuggestions' | 'payloadHash' | 'mediaAsset'
      >
    >
  ): Promise<ContentDraft | null>;
  attachMediaAssetAndInvalidateApprovals(
    draftId: string,
    mediaAsset: RenderedMediaAsset,
    newPayloadHash: string,
    options?: AttachMediaAssetOptions
  ): Promise<ContentDraft>;
  isMediaFilenameReferenced(filename: string): Promise<boolean>;
  delete(id: string): Promise<boolean>;
}
