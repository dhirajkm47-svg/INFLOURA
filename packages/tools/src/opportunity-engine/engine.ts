import crypto from 'node:crypto';
import {
  OpportunityEngineInputSchema,
  OpportunityEngineResultSchema,
} from './schemas.js';
import type {
  IOpportunityEngine,
  MarketingOpportunity,
  OpportunityEngineInput,
  OpportunityEngineResult,
  OpportunityLifecycle,
} from './types.js';
import type { TrendSignal } from '../trend-intelligence/types.js';
import { normalizeDomainString } from '../trend-intelligence/scoring.js';
import { resolveTargetAudience, resolveTargetOutcomes } from './audience.js';
import { classifyOpportunityType, generateDirectionDetails } from './direction.js';
import {
  calculateOpportunityScore,
  classifyEffort,
  classifyExpectedImpact,
  classifyRisk,
  classifyUrgencyLevel,
} from './scoring.js';
import { deduplicateOpportunities } from './deduplication.js';

interface CorroborationVerificationResult {
  passed: boolean;
  independentDomainCount: number;
  creditedCitationCount: number;
  creditedDomains: string[];
  failureReasons: string[];
}

/**
 * Marketing Opportunity Engine (Step 11)
 *
 * Deterministically synthesizes validated TrendSignal[] records into
 * prioritized, explainable MarketingOpportunity[] items for InstaFlow.
 */
export class MarketingOpportunityEngine implements IOpportunityEngine {
  /**
   * Authoritative Cross-Domain Corroboration Verification (Step 66)
   *
   * Enforces multi-publisher independence:
   * 1. Rejects missing, unverified, or ambiguous raw provenance (before Zod defaults).
   * 2. Requires raw item explicitly owns `isSyndicated === false`.
   * 3. Rejects duplicate raw or parsed sourceUrls.
   * 4. Enforces strict domain normalization on sourceUrl hostname and declared domain.
   * 5. Requires sourceUrl hostname to match declared domain exactly.
   * 6. Requires at least 2 independent citations across at least 2 unique normalized domains.
   */
  private verifyOpportunityCorroboration(
    trend: TrendSignal,
    rawTrend: unknown
  ): CorroborationVerificationResult {
    const failureReasons: string[] = [];

    if (typeof rawTrend !== 'object' || rawTrend === null) {
      return {
        passed: false,
        independentDomainCount: 0,
        creditedCitationCount: 0,
        creditedDomains: [],
        failureReasons: ['Missing or malformed raw trend object; provenance could not be verified.'],
      };
    }

    const rawEvidence = (rawTrend as Record<string, unknown>).evidence;
    if (!Array.isArray(rawEvidence)) {
      return {
        passed: false,
        independentDomainCount: 0,
        creditedCitationCount: 0,
        creditedDomains: [],
        failureReasons: ['Raw evidence array is missing or not an array.'],
      };
    }

    // Detect duplicate sourceUrls in raw evidence
    const rawUrlCounts = new Map<string, number>();
    const rawItemsByUrl = new Map<string, Record<string, unknown>>();

    for (const item of rawEvidence) {
      if (typeof item === 'object' && item !== null && typeof (item as Record<string, unknown>).sourceUrl === 'string') {
        const url = (item as Record<string, unknown>).sourceUrl as string;
        rawUrlCounts.set(url, (rawUrlCounts.get(url) || 0) + 1);
        if (!rawItemsByUrl.has(url)) {
          rawItemsByUrl.set(url, item as Record<string, unknown>);
        }
      }
    }

    // Detect duplicate sourceUrls in parsed evidence
    const parsedUrlCounts = new Map<string, number>();
    for (const ev of trend.evidence) {
      parsedUrlCounts.set(ev.sourceUrl, (parsedUrlCounts.get(ev.sourceUrl) || 0) + 1);
    }

    const creditedDomainsSet = new Set<string>();
    let creditedCitationCount = 0;

    for (const ev of trend.evidence) {
      const url = ev.sourceUrl;

      // Duplicate detection in raw or parsed evidence
      const rawCount = rawUrlCounts.get(url) || 0;
      const parsedCount = parsedUrlCounts.get(url) || 0;
      if (rawCount > 1 || parsedCount > 1) {
        failureReasons.push(`Citation '${url}' is duplicated (${rawCount} in raw, ${parsedCount} in parsed); fails closed.`);
        continue;
      }

      // Raw counterpart lookup
      const rawItem = rawItemsByUrl.get(url);
      if (!rawItem) {
        failureReasons.push(`Citation '${url}' has no matching item in raw evidence.`);
        continue;
      }

      // Check explicit own property isSyndicated === false in raw provenance
      const hasOwnSyndicated = Object.prototype.hasOwnProperty.call(rawItem, 'isSyndicated');
      const rawSyndicatedVal = rawItem.isSyndicated;
      if (!hasOwnSyndicated || typeof rawSyndicatedVal !== 'boolean' || rawSyndicatedVal !== false) {
        failureReasons.push(`Citation '${url}' lacks explicit raw 'isSyndicated: false' provenance (owns=${hasOwnSyndicated}, val=${String(rawSyndicatedVal)}).`);
        continue;
      }

      // Validate URL scheme and structure
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        failureReasons.push(`Citation '${url}' is not a valid URL.`);
        continue;
      }

      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        failureReasons.push(`Citation '${url}' has unsupported protocol '${parsedUrl.protocol}'.`);
        continue;
      }

      // Normalize sourceUrl hostname and declared domain
      const normalizedHost = normalizeDomainString(parsedUrl.hostname);
      const normalizedDomain = normalizeDomainString(ev.domain);

      if (!normalizedHost) {
        failureReasons.push(`Citation '${url}' has invalid or rejected hostname '${parsedUrl.hostname}'.`);
        continue;
      }

      if (!normalizedDomain) {
        failureReasons.push(`Citation declared domain '${ev.domain}' failed normalization/validation.`);
        continue;
      }

      // Hostname and declared domain must match exactly
      if (normalizedHost !== normalizedDomain) {
        failureReasons.push(`Citation hostname '${normalizedHost}' does not match declared domain '${normalizedDomain}'.`);
        continue;
      }

      // Valid credited citation!
      creditedCitationCount++;
      creditedDomainsSet.add(normalizedHost);
    }

    const independentDomainCount = creditedDomainsSet.size;
    const passed = creditedCitationCount >= 2 && independentDomainCount >= 2;

    if (!passed) {
      if (creditedCitationCount < 2) {
        failureReasons.push(`Insufficient independent citations: required at least 2, found ${creditedCitationCount}.`);
      }
      if (independentDomainCount < 2) {
        failureReasons.push(`Insufficient independent domains: required at least 2 unique domains, found ${independentDomainCount}.`);
      }
    }

    return {
      passed,
      independentDomainCount,
      creditedCitationCount,
      creditedDomains: Array.from(creditedDomainsSet),
      failureReasons,
    };
  }

  public async evaluate(rawInput: OpportunityEngineInput): Promise<OpportunityEngineResult> {
    const startTime = Date.now();
    const input = OpportunityEngineInputSchema.parse(rawInput);
    const evaluatedAt = input.evaluatedAt || new Date().toISOString();

    const warnings: string[] = [];
    const allOpportunities: MarketingOpportunity[] = [];
    let rejectedCount = 0;

    // Correlate raw trends by stable array position and detect duplicate raw IDs
    const rawTrendSignals =
      typeof rawInput === 'object' && rawInput !== null && Array.isArray((rawInput as any).trendSignals)
        ? (rawInput as any).trendSignals
        : [];

    const rawIdCounts = new Map<string, number>();
    for (const rawT of rawTrendSignals) {
      if (typeof rawT === 'object' && rawT !== null && typeof (rawT as any).id === 'string') {
        const id = (rawT as any).id;
        rawIdCounts.set(id, (rawIdCounts.get(id) || 0) + 1);
      }
    }

    const hasArrayParity = rawTrendSignals.length === input.trendSignals.length;

    for (let i = 0; i < input.trendSignals.length; i++) {
      const trend = input.trendSignals[i]!;
      const rawTrend =
        hasArrayParity &&
        typeof rawTrendSignals[i] === 'object' &&
        rawTrendSignals[i] !== null &&
        (rawTrendSignals[i] as any).id === trend.id
          ? rawTrendSignals[i]
          : null;

      const isDuplicateRawId = (rawIdCounts.get(trend.id) || 0) > 1;

      let corroboration: CorroborationVerificationResult;
      if (!rawTrend || isDuplicateRawId) {
        corroboration = {
          passed: false,
          independentDomainCount: 0,
          creditedCitationCount: 0,
          creditedDomains: [],
          failureReasons: [
            isDuplicateRawId
              ? `Ambiguous trend correlation: duplicate raw trend ID '${trend.id}' detected.`
              : 'Ambiguous trend correlation: raw and parsed trend array length or position mismatch.',
          ],
        };
      } else {
        corroboration = this.verifyOpportunityCorroboration(trend, rawTrend);
      }

      // 1. Resolve Audience & Outcomes
      const targetAudience = resolveTargetAudience(
        trend,
        input.targetBrandContext.supportedAudiences
      );
      const { primaryOutcome, secondaryOutcomes } = resolveTargetOutcomes(trend, targetAudience);

      // 2. Classify Opportunity Type & Risk
      const opportunityType = classifyOpportunityType(trend);
      const { riskLevel, isSensitive, warnings: riskWarnings } = classifyRisk(trend);

      // 3. Compute Deterministic Scoring
      const scoring = calculateOpportunityScore(trend, targetAudience, opportunityType);

      // 4. Compute Qualitative Metrics
      const urgency = classifyUrgencyLevel(scoring.urgency, trend);
      const expectedImpact = classifyExpectedImpact(scoring.relevance, scoring.audienceFit);
      const effort = classifyEffort(opportunityType);

      // 5. Generate Direction Hypotheses
      const directionDetails = generateDirectionDetails(
        trend,
        opportunityType,
        targetAudience,
        primaryOutcome,
        isSensitive,
        riskWarnings,
        {
          brandName: input.targetBrandContext.brandName,
          primaryFocus: input.targetBrandContext.primaryFocus,
        }
      );

      // 6. Formulate Explainable Rationale
      const evidenceSummary = corroboration.passed
        ? `Backed by ${trend.evidence.length} evidence citation(s) across ${corroboration.independentDomainCount} verified independent domain(s): ${corroboration.creditedDomains.slice(0, 3).join(', ')}.`
        : `Backed by ${trend.evidence.length} citation(s) across ${corroboration.independentDomainCount} verified independent domain(s) (uncorroborated; capped at QUALIFIED).`;

      const whyNow = `Trend lifecycle is ${trend.lifecycle} with recency score ${trend.score.recencyScore.toFixed(2)} and category ${trend.category}.`;
      const brandName = input.targetBrandContext.brandName;
      const isLegacyInstaFlow = brandName === 'InstaFlow';
      const businessImpactThesis = isLegacyInstaFlow
        ? `Targets ${primaryOutcome} by positioning InstaFlow's DM automation for ${targetAudience.toLowerCase().replace('_', ' ')}.`
        : `Targets ${primaryOutcome} by positioning ${brandName} (${input.targetBrandContext.primaryFocus}) for ${targetAudience.toLowerCase().replace('_', ' ')}.`;
      const strategicFitExplanation = isLegacyInstaFlow
        ? `Aligns with InstaFlow focus on "${input.targetBrandContext.primaryFocus}" with relevance score ${scoring.relevance.toFixed(2)}.`
        : `Aligns with ${brandName} focus on "${input.targetBrandContext.primaryFocus}" with relevance score ${scoring.relevance.toFixed(2)}.`;

      const uncertainties: string[] = [];
      if (trend.score.confidenceScore < 0.5) {
        uncertainties.push('Moderate confidence in source evidence; requires validation.');
      }
      if (trend.lifecycle === 'UNKNOWN') {
        uncertainties.push('Temporal trend momentum is unconfirmed.');
      }
      if (!corroboration.passed) {
        uncertainties.push(
          `Corroboration requirement not met: trend lacks at least 2 independent publisher citations (verified independent domains: ${corroboration.independentDomainCount}).`
        );
      }

      // 7. Determine Lifecycle
      let lifecycle: OpportunityLifecycle = 'IDENTIFIED';
      const isQualified = scoring.total >= input.minOpportunityThreshold;

      if (!isQualified) {
        lifecycle = 'REJECTED';
        rejectedCount++;
      } else if (isSensitive) {
        lifecycle = 'MONITORING';
      } else if (corroboration.passed && scoring.total >= 70 && riskLevel === 'LOW') {
        lifecycle = 'READY_FOR_STRATEGY';
      } else {
        lifecycle = 'QUALIFIED';
      }

      // 8. Evidence URLs and references
      const supportingEvidenceUrls = Array.from(new Set(trend.evidence.map((e) => e.sourceUrl)));

      const opportunityWarnings = [...trend.warnings, ...riskWarnings];
      if (isQualified && !corroboration.passed) {
        opportunityWarnings.push(
          `Single-source / uncorroborated trend: verified ${corroboration.independentDomainCount} independent publisher domain(s). Opportunity lifecycle capped at QUALIFIED.`
        );
      }

      const opportunity: MarketingOpportunity = {
        id: `opp_${crypto.randomUUID()}`,
        trendId: trend.id,
        title: `Opportunity: ${trend.title}`,
        description: trend.summary,
        opportunityType,
        targetOutcome: primaryOutcome,
        primaryOutcome,
        secondaryOutcomes,
        targetAudience,
        rationale: {
          whyNow,
          businessImpactThesis,
          strategicFitExplanation,
          evidenceSummary,
          identifiedUncertainties: uncertainties,
        },
        supportingEvidence: trend.evidence,
        supportingEvidenceUrls,
        confidence: trend.score.confidenceScore,
        opportunityScore: scoring.total,
        urgency,
        expectedImpact,
        effort,
        risk: riskLevel,
        recommendedDirection: directionDetails,
        lifecycle,
        scoring,
        createdAt: evaluatedAt,
        warnings: opportunityWarnings,
      };

      allOpportunities.push(opportunity);
    }

    // 9. Deduplicate & cluster overlapping opportunities
    const deduplicated = deduplicateOpportunities(allOpportunities);
    const qualifiedOpportunities = deduplicated.filter((o) => o.lifecycle !== 'REJECTED');

    if (allOpportunities.length === 0) {
      warnings.push('No opportunities could be generated from the provided trend signals.');
    }

    const durationMs = Date.now() - startTime;

    const result: OpportunityEngineResult = {
      analyzedAt: evaluatedAt,
      opportunities: deduplicated,
      summary: {
        totalTrendsIngested: input.trendSignals.length,
        opportunitiesIdentified: deduplicated.length,
        qualifiedOpportunities: qualifiedOpportunities.length,
        rejectedCount,
        durationMs,
      },
      warnings,
    };

    return OpportunityEngineResultSchema.parse(result);
  }
}
