import crypto from 'node:crypto';
import {
  TrendIntelligenceInputSchema,
} from './schemas.js';
import type {
  TrendIntelligenceInput,
  TrendIntelligenceResult,
  TrendSignal,
  TrendEvidenceReference,
  ExtractedResearchSignal,
} from './types.js';
import {
  clusterResearchSignals,
  isSyndicatedSignal,
} from './clustering.js';
import {
  calculateEvidenceStrength,
  calculateSourceDiversity,
  calculateRecencyScore,
  calculateInstaFlowRelevance,
  calculateBrandRelevance,
  calculateCompositeConfidence,
  normalizeDomainString,
} from './scoring.js';
import { classifyTrendLifecycle } from './lifecycle.js';
import { normalizePublicationDate } from '../web-research/normalization.js';

/**
 * TrendIntelligenceEngine — Analyzes research evidence to produce grounded TrendSignals
 */
export class TrendIntelligenceEngine {
  constructor(private readonly options?: { clockFn?: (() => number) | undefined }) {}

  /**
   * Analyzes structured research results to synthesize evidence-backed trend signals
   */
  async analyze(
    input: TrendIntelligenceInput,
    analyzeOptions?: { referenceTimeMs?: number | undefined }
  ): Promise<TrendIntelligenceResult> {
    const startTime = Date.now();
    const referenceTimeMs = analyzeOptions?.referenceTimeMs ?? this.options?.clockFn?.() ?? Date.now();
    const analyzedAt = new Date(referenceTimeMs).toISOString();

    // 1. Validate Input Schema
    const validatedInput = TrendIntelligenceInputSchema.parse(input);
    const warnings: string[] = [];

    // 2. Extract and flatten signals from research results
    const extractedSignals: ExtractedResearchSignal[] = [];

    for (const res of validatedInput.researchResults) {
      if (res.warnings && res.warnings.length > 0) {
        warnings.push(...res.warnings);
      }

      for (const item of res.results) {
        extractedSignals.push({
          sourceUrl: item.url,
          domain: item.domain,
          title: item.title,
          snippet: item.snippet,
          publishedAt: normalizePublicationDate(item.publishedAt),
          retrievedAt: res.executedAt,
          intent: res.intent,
          relevanceScore: item.relevanceScore,
        });
      }
    }

    if (extractedSignals.length === 0) {
      return {
        analyzedAt,
        trends: [],
        summary: {
          totalResearchResultsIngested: validatedInput.researchResults.length,
          totalRawEvidenceItems: 0,
          trendsIdentified: 0,
          rejectedLowConfidenceCount: 0,
          durationMs: Date.now() - startTime,
        },
        warnings: ['No signals extracted from input research results'],
      };
    }

    // 3. Cluster signals into candidate trend groups
    const candidateClusters = clusterResearchSignals(extractedSignals);

    const trends: TrendSignal[] = [];
    let rejectedLowConfidenceCount = 0;

    // 4. Score and classify each cluster
    for (const cluster of candidateClusters) {
      const clusterSignals = cluster.signals;

      // Identify syndicated copies within cluster
      let syndicatedCount = 0;
      const syndicatedUrls = new Set<string>();

      for (let i = 0; i < clusterSignals.length; i++) {
        for (let j = i + 1; j < clusterSignals.length; j++) {
          const sigA = clusterSignals[i]!;
          const sigB = clusterSignals[j]!;

          if (isSyndicatedSignal(sigA, sigB)) {
            syndicatedCount++;
            syndicatedUrls.add(sigB.sourceUrl);
          }
        }
      }

      const normalizedDomains = clusterSignals
        .map((s) => normalizeDomainString(s.domain))
        .filter((d): d is string => d.length > 0);
      const uniqueDomains = new Set(normalizedDomains);
      const uniqueDomainCount = uniqueDomains.size;

      // Calculate bounded score breakdown
      const evidenceStrength = calculateEvidenceStrength(clusterSignals.length, syndicatedCount);
      const sourceDiversity = calculateSourceDiversity(clusterSignals.length, uniqueDomainCount);
      const recencyScore = calculateRecencyScore(clusterSignals, referenceTimeMs);
      const isCustomBrand =
        Boolean(validatedInput.targetBrandContext?.brandName) &&
        validatedInput.targetBrandContext.brandName !== 'InstaFlow';

      const instaFlowRelevance = isCustomBrand
        ? calculateBrandRelevance(
            cluster.keywords,
            cluster.title,
            validatedInput.targetBrandContext.corePillars
          )
        : calculateInstaFlowRelevance(cluster.keywords, cluster.category);
      const score = calculateCompositeConfidence(
        evidenceStrength,
        sourceDiversity,
        recencyScore,
        instaFlowRelevance
      );

      // Classify evidence-backed lifecycle
      const lifecycle = classifyTrendLifecycle(clusterSignals.length, uniqueDomainCount, score);

      // Construct evidence references
      const evidence: TrendEvidenceReference[] = clusterSignals.map((sig, idx) => ({
        sourceUrl: sig.sourceUrl,
        domain: normalizeDomainString(sig.domain) || sig.domain,
        title: sig.title,
        snippet: sig.snippet,
        retrievedAt: sig.retrievedAt,
        publishedAt: normalizePublicationDate(sig.publishedAt),
        isPrimarySource: idx === 0,
        isSyndicated: syndicatedUrls.has(sig.sourceUrl),
      }));

      const clusterWarnings: string[] = [];
      if (syndicatedCount > 0) {
        clusterWarnings.push(`Detected ${syndicatedCount} syndicated/duplicate sources in cluster`);
      }
      if (uniqueDomainCount === 1 && clusterSignals.length > 1) {
        clusterWarnings.push('All signals originate from a single domain; confidence penalized for low diversity');
      }

      const explanation = `Identified trend in '${cluster.category}' supported by ${clusterSignals.length} signals across ${uniqueDomainCount} unique domains (Confidence: ${score.confidenceScore}, Lifecycle: ${lifecycle}).`;

      const trendSignal: TrendSignal = {
        id: `trd_${crypto.randomUUID()}`,
        title: cluster.title,
        summary: `Synthesized trend pattern: ${cluster.keywords.slice(0, 5).join(', ')}`,
        category: cluster.category,
        lifecycle,
        keywords: cluster.keywords,
        score,
        evidence,
        sourceCount: clusterSignals.length,
        uniqueDomainCount,
        explanation,
        observedAt: analyzedAt,
        warnings: clusterWarnings,
      };

      // Filter by minimum confidence threshold
      if (score.confidenceScore >= validatedInput.minConfidenceThreshold) {
        trends.push(trendSignal);
      } else {
        rejectedLowConfidenceCount++;
      }
    }

    const durationMs = Date.now() - startTime;

    return {
      analyzedAt,
      trends,
      summary: {
        totalResearchResultsIngested: validatedInput.researchResults.length,
        totalRawEvidenceItems: extractedSignals.length,
        trendsIdentified: trends.length,
        rejectedLowConfidenceCount,
        durationMs,
      },
      warnings,
    };
  }
}
