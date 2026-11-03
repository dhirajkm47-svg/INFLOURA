import crypto from 'node:crypto';
import type { ContentFormat, ContentPillar, ContentStrategy } from './types.js';
import type { TargetAudience } from '../opportunity-engine/types.js';

/**
 * Generate a deterministic strategy fingerprint
 */
export function generateStrategyFingerprint(
  opportunityId: string,
  targetAudience: TargetAudience,
  pillar: ContentPillar,
  format: ContentFormat
): string {
  const payload = `${opportunityId}::${targetAudience}::${pillar}::${format}`;
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

/**
 * Deduplicate a list of ContentStrategy objects based on their fingerprint
 */
export function deduplicateStrategies(strategies: ContentStrategy[]): ContentStrategy[] {
  const seen = new Map<string, ContentStrategy>();

  for (const strategy of strategies) {
    if (!seen.has(strategy.fingerprint)) {
      seen.set(strategy.fingerprint, strategy);
    } else {
      // If duplicate exists, keep the one with higher strategy score
      const existing = seen.get(strategy.fingerprint)!;
      if (strategy.scoring.totalScore > existing.scoring.totalScore) {
        seen.set(strategy.fingerprint, strategy);
      }
    }
  }

  return Array.from(seen.values()).sort((a, b) => b.scoring.totalScore - a.scoring.totalScore);
}
