import crypto from 'node:crypto';
import type { GeneratedContent } from './types.js';

/**
 * Generate a deterministic payload hash for generated copy
 */
export function generateContentPayloadHash(
  strategyId: string,
  hookText: string,
  primaryBody: string,
  ctaText: string
): string {
  const payload = `${strategyId}::${hookText.trim()}::${primaryBody.trim()}::${ctaText.trim()}`;
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Check if a newly generated draft duplicates an existing draft
 */
export function isDuplicateContent(
  candidate: GeneratedContent,
  existingDrafts: GeneratedContent[]
): boolean {
  const candidateHash = candidate.generationMetadata.payloadHash;
  return existingDrafts.some(
    (draft) => draft.id !== candidate.id && draft.generationMetadata.payloadHash === candidateHash
  );
}
