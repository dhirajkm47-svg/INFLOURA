import type { MarketingOpportunity } from './types.js';

const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'in',
  'on',
  'at',
  'to',
  'for',
  'with',
  'by',
  'of',
  'is',
  'are',
  'was',
  'were',
  'be',
  'this',
  'that',
  'how',
  'what',
  'why',
  'from',
]);

/**
 * Tokenize and normalize string for Jaccard calculation
 */
export function extractNormalizedTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  return new Set(words);
}

/**
 * Compute Jaccard similarity coefficient between two token sets
 */
export function calculateOpportunityTokenSimilarity(tokensA: Set<string>, tokensB: Set<string>): number {
  if (tokensA.size === 0 && tokensB.size === 0) return 1.0;
  if (tokensA.size === 0 || tokensB.size === 0) return 0.0;

  let intersectionCount = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      intersectionCount++;
    }
  }

  const unionCount = tokensA.size + tokensB.size - intersectionCount;
  return unionCount === 0 ? 0 : intersectionCount / unionCount;
}


/**
 * Merge two overlapping opportunities into a single comprehensive record
 */
export function mergeOpportunities(
  primary: MarketingOpportunity,
  secondary: MarketingOpportunity
): MarketingOpportunity {
  // Keep the higher scoring opportunity as base
  const winner = primary.opportunityScore >= secondary.opportunityScore ? primary : secondary;
  const loser = primary.opportunityScore >= secondary.opportunityScore ? secondary : primary;

  // Merge unique evidence URLs
  const mergedUrls = Array.from(new Set([...winner.supportingEvidenceUrls, ...loser.supportingEvidenceUrls]));

  // Merge supporting evidence items
  const evidenceMap = new Map<string, (typeof winner.supportingEvidence)[0]>();
  for (const ev of [...winner.supportingEvidence, ...loser.supportingEvidence]) {
    if (!evidenceMap.has(ev.sourceUrl)) {
      evidenceMap.set(ev.sourceUrl, ev);
    }
  }

  // Merge secondary outcomes
  const mergedSecondaries = Array.from(
    new Set([...winner.secondaryOutcomes, ...loser.secondaryOutcomes, loser.primaryOutcome])
  ).filter((o) => o !== winner.primaryOutcome);

  // Merge warnings
  const mergedWarnings = Array.from(new Set([...winner.warnings, ...loser.warnings]));

  // Merge uncertainties
  const mergedUncertainties = Array.from(
    new Set([...winner.rationale.identifiedUncertainties, ...loser.rationale.identifiedUncertainties])
  );

  return {
    ...winner,
    secondaryOutcomes: mergedSecondaries,
    supportingEvidenceUrls: mergedUrls,
    supportingEvidence: Array.from(evidenceMap.values()),
    warnings: mergedWarnings,
    rationale: {
      ...winner.rationale,
      identifiedUncertainties: mergedUncertainties,
    },
  };
}

/**
 * Deduplicate marketing opportunities by partitioning on (primaryOutcome, targetAudience)
 * and clustering by Title Token Jaccard Similarity (threshold >= 0.65).
 */
export function deduplicateOpportunities(
  opportunities: MarketingOpportunity[],
  similarityThreshold = 0.65
): MarketingOpportunity[] {
  if (opportunities.length <= 1) return [...opportunities];

  const partitioned = new Map<string, MarketingOpportunity[]>();

  // 1. Partition by outcome and audience
  for (const opp of opportunities) {
    const key = `${opp.primaryOutcome}::${opp.targetAudience}`;
    if (!partitioned.has(key)) {
      partitioned.set(key, []);
    }
    partitioned.get(key)!.push(opp);
  }

  const result: MarketingOpportunity[] = [];

  // 2. Cluster within each partition
  for (const [, group] of partitioned.entries()) {
    const clustered: MarketingOpportunity[] = [];

    for (const candidate of group) {
      const candidateTokens = extractNormalizedTokens(candidate.title);
      let merged = false;

      for (let i = 0; i < clustered.length; i++) {
        const existing = clustered[i]!;
        const existingTokens = extractNormalizedTokens(existing.title);
        const similarity = calculateOpportunityTokenSimilarity(candidateTokens, existingTokens);

        if (similarity >= similarityThreshold) {
          clustered[i] = mergeOpportunities(existing, candidate);
          merged = true;
          break;
        }
      }

      if (!merged) {
        clustered.push(candidate);
      }
    }

    result.push(...clustered);
  }

  // Sort by opportunityScore descending
  return result.sort((a, b) => b.opportunityScore - a.opportunityScore);
}
