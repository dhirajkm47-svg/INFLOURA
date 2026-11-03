import crypto from 'node:crypto';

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

/**
 * Computes a deterministic canonical SHA-256 hash for a reviewed content snapshot.
 * Binds contentId, version, and the reviewed content payload.
 */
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
