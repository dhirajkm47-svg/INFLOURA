import type { GeneratedContent } from './types.js';

export interface DraftRevisionRequest {
  parentContent: GeneratedContent;
  revisionReason: string;
  updatedCopyOverrides?: Partial<GeneratedContent>;
}

/**
 * Creates an incremented, versioned draft with parent lineage tracking
 */
export function createDraftRevision(
  request: DraftRevisionRequest,
  newId: string,
  nowIso: string = new Date().toISOString()
): GeneratedContent {
  const { parentContent, revisionReason, updatedCopyOverrides } = request;

  return {
    ...parentContent,
    ...updatedCopyOverrides,
    id: newId,
    version: parentContent.version + 1,
    parentContentId: parentContent.id,
    revisionReason,
    status: 'NEEDS_REVIEW',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}
