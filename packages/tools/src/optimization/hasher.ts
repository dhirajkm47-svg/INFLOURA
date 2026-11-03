import crypto from 'node:crypto';
import type { PolicyScope } from '@infloura/schemas';

/**
 * Recursively sorts keys for deterministic JSON serialization
 */
function canonicalize(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (Array.isArray(val)) return val.map(canonicalize);
  if (typeof val === 'object') {
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(val as Record<string, unknown>).sort();
    for (const k of keys) {
      sorted[k] = canonicalize((val as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return val;
}

/**
 * Computes canonical SHA-256 hash of policy configuration
 */
export function computeCanonicalConfigurationHash(config: Record<string, unknown>): string {
  const canonical = JSON.stringify(canonicalize(config));
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Computes canonical SHA-256 hash of optimization proposal payload for Step 14 approval binding
 */
export function computeCanonicalProposalHash(proposal: {
  id: string;
  targetType: string;
  targetScope: PolicyScope;
  proposedConfiguration: Record<string, unknown>;
}): string {
  const payload = {
    proposalId: proposal.id,
    targetType: proposal.targetType,
    targetScope: proposal.targetScope,
    proposedConfiguration: proposal.proposedConfiguration,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonicalize(payload)), 'utf8').digest('hex');
}

/**
 * Computes deterministic specificity score for a PolicyScope.
 * More specific criteria = higher score.
 */
export function calculateScopeSpecificity(scope: PolicyScope): number {
  let score = 0;
  if (scope.channel) score += 10;
  if (scope.targetAudience) score += 10;
  if (scope.funnelStage) score += 10;
  if (scope.contentFormat) score += 10;
  if (scope.contentPillar) score += 10;
  if (scope.targetOutcome) score += 10;
  return score;
}
