import type {
  ExtractedResearchSignal,
  CandidateTrendCluster,
  TrendCategory,
} from './types.js';

const STOPWORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'to', 'for', 'in',
  'of', 'with', 'by', 'as', 'how', 'what', 'why', 'this', 'that', 'from', 'new',
  'top', 'best', 'will', 'are', 'be', 'can', 'your', 'you', 'their', 'our', 'all',
  'about', 'more', 'into', 'over', 'after', 'report', 'guide', 'trends', 'trend',
]);

/**
 * Tokenizes text into normalized, filtered keywords
 */
export function tokenizeText(text: string): string[] {
  if (!text || typeof text !== 'string') return [];

  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => (w.length >= 3 || w === 'dm' || w === 'ai' || w === 'ig') && !STOPWORDS.has(w));
}

/**
 * Calculates Jaccard similarity between two token sets
 */
export function calculateJaccardSimilarity(tokensA: string[], tokensB: string[]): number {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);

  let intersectionCount = 0;
  for (const item of setA) {
    if (setB.has(item)) {
      intersectionCount++;
    }
  }

  const unionCount = setA.size + setB.size - intersectionCount;
  return unionCount === 0 ? 0 : intersectionCount / unionCount;
}

/**
 * Detects if two signals are likely syndicated reprints of the same root article
 */
export function isSyndicatedSignal(
  sigA: ExtractedResearchSignal,
  sigB: ExtractedResearchSignal
): boolean {
  // 1. Same URL or domain + exact path
  if (sigA.sourceUrl === sigB.sourceUrl) {
    return true;
  }

  // 2. High title similarity (Jaccard > 0.85)
  const tokensA = tokenizeText(sigA.title);
  const tokensB = tokenizeText(sigB.title);
  const titleSimilarity = calculateJaccardSimilarity(tokensA, tokensB);

  return titleSimilarity >= 0.85;
}

/**
 * Classifies a cluster into the most relevant TrendCategory based on token weights
 */
export function classifyTrendCategory(tokens: string[]): TrendCategory {
  const tokenSet = new Set(tokens);

  if (tokenSet.has('dm') || (tokenSet.has('direct') && tokenSet.has('message')) || tokenSet.has('inbox') || tokenSet.has('chat')) {
    return 'DM_AUTOMATION';
  }

  if (tokenSet.has('instagram') || tokenSet.has('reels') || tokenSet.has('stories') || tokenSet.has('meta')) {
    return 'INSTAGRAM';
  }

  if (tokenSet.has('lead') || tokenSet.has('funnel') || tokenSet.has('conversion') || tokenSet.has('prospects')) {
    return 'LEAD_GENERATION';
  }

  if (tokenSet.has('creator') || tokenSet.has('influencer') || tokenSet.has('ugc') || tokenSet.has('sponsorship')) {
    return 'CREATOR_ECONOMY';
  }

  if (tokenSet.has('ai') || tokenSet.has('autonomous') || tokenSet.has('agent') || tokenSet.has('automation')) {
    return 'AI_MARKETING';
  }

  if (tokenSet.has('video') || tokenSet.has('carousel') || tokenSet.has('hooks') || tokenSet.has('format')) {
    return 'CONTENT_FORMAT';
  }

  if (tokenSet.has('competitor') || tokenSet.has('launch') || tokenSet.has('funding') || tokenSet.has('pricing')) {
    return 'COMPETITOR_ACTIVITY';
  }

  if (tokenSet.has('audience') || tokenSet.has('behavior') || tokenSet.has('engagement') || tokenSet.has('retention')) {
    return 'AUDIENCE_BEHAVIOR';
  }

  return 'GENERAL_MARKETING';
}

/**
 * Clusters individual research signals into candidate trend groups
 */
export function clusterResearchSignals(
  signals: ExtractedResearchSignal[]
): CandidateTrendCluster[] {
  const clusters: CandidateTrendCluster[] = [];

  for (const signal of signals) {
    const signalTokens = tokenizeText(`${signal.title} ${signal.snippet}`);
    if (signalTokens.length === 0) continue;

    let matchedCluster: CandidateTrendCluster | null = null;
    let highestScore = 0;

    for (const cluster of clusters) {
      const clusterTokens = cluster.keywords;
      const sim = calculateJaccardSimilarity(signalTokens, clusterTokens);

      const clusterSet = new Set(clusterTokens);
      let sharedCount = 0;
      for (const t of signalTokens) {
        if (clusterSet.has(t)) {
          sharedCount++;
        }
      }

      // Match if Jaccard similarity is >= 0.18 or shares 2+ meaningful theme keywords
      if ((sim >= 0.18 || sharedCount >= 2) && (sim + sharedCount * 0.1) > highestScore) {
        highestScore = sim + sharedCount * 0.1;
        matchedCluster = cluster;
      }
    }

    if (matchedCluster) {
      matchedCluster.signals.push(signal);
      // Merge unique keywords
      const merged = Array.from(new Set([...matchedCluster.keywords, ...signalTokens])).slice(0, 15);
      matchedCluster.keywords = merged;
      matchedCluster.category = classifyTrendCategory(merged);
    } else {
      const keywords = signalTokens.slice(0, 10);
      const category = classifyTrendCategory(keywords);
      const topicKey = keywords.slice(0, 3).join('_');

      clusters.push({
        topicKey,
        title: signal.title,
        category,
        keywords,
        signals: [signal],
      });
    }
  }

  return clusters;
}
