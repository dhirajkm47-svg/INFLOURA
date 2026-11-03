import crypto from 'node:crypto';

export interface IdempotencyKeyInput {
  approvalId: string;
  contentVersion: number;
  actionType: string;
  channel: string;
}

/**
 * Computes a deterministic SHA-256 idempotency key for an executable marketing action.
 * Binds approval ID, content version, action type, and destination channel.
 */
export function computeDeterministicIdempotencyKey(input: IdempotencyKeyInput): string {
  const canonicalString = `${input.approvalId}::${input.contentVersion}::${input.actionType}::${input.channel}`;
  return crypto.createHash('sha256').update(canonicalString).digest('hex');
}
