import type { AgentStructuredResponse, EvidenceProvenanceReference } from '../react/schemas.js';
import { validateProductFactCompliance, INSTAFLOW_VERIFIED_PRODUCT_FACTS } from '@infloura/tools';

export interface QualityRubricDimension {
  name: string;
  weight: number;
  score: number; // 0.0 to 1.0
  weightedScore: number;
  reasoning: string;
}

export interface QualityRubricResult {
  evaluationTimestamp: string;
  totalScore: number; // 0 to 100
  threshold: number; // 85
  passedThreshold: boolean;
  thresholdClassification: 'V1 engineering acceptance threshold (technical & structural quality baseline)';
  dimensions: QualityRubricDimension[];
  penalties: Array<{ name: string; deduction: number; reasoning: string }>;
  verifiedProductFactsCount: number;
  unsupportedClaimsCount: number;
  provenanceCitationsCount: number;
}

export interface MarketingOpportunityEvaluationInput {
  decision: AgentStructuredResponse;
  retrievedEvidenceHistory: EvidenceProvenanceReference[];
  topicQuery?: string | undefined;
}

/**
 * Deterministic Marketing Quality and Structural Rubric for Agent Brain Output.
 * Evaluates technical structure, product alignment, evidence integrity, and strategy precision.
 * NOTE: This rubric is a deterministic V1 engineering acceptance baseline, not a prediction of business success.
 */
export class MarketingQualityRubric {
  public static readonly ACCEPTANCE_THRESHOLD = 85;

  /**
   * Deterministically evaluates an agent's structured recommendation against standard quality dimensions.
   */
  public static evaluate(input: MarketingOpportunityEvaluationInput): QualityRubricResult {
    const { decision, retrievedEvidenceHistory } = input;
    const content = decision.decisionType === 'FINAL_ANSWER' ? decision.content : undefined;
    const summary = decision.decisionType === 'FINAL_ANSWER' ? decision.summary : '';
    const contentText = typeof content === 'object' && content !== null
      ? JSON.stringify(content)
      : String(content ?? '');
    const reasoningText = `${decision.reasoning} ${summary} ${contentText}`.toLowerCase();

    const dimensions: QualityRubricDimension[] = [];
    const penalties: Array<{ name: string; deduction: number; reasoning: string }> = [];

    // 1. Evidence Relevance & Grounding (Weight: 20 points)
    const evidenceCitations = decision.decisionType === 'FINAL_ANSWER' ? decision.evidenceReferences || [] : [];
    let evidenceScore = 0;
    if (evidenceCitations.length >= 2) {
      evidenceScore = 1.0;
    } else if (evidenceCitations.length === 1) {
      evidenceScore = 0.75;
    } else {
      evidenceScore = 0.2;
    }
    dimensions.push({
      name: 'Evidence Relevance & Grounding',
      weight: 20,
      score: evidenceScore,
      weightedScore: evidenceScore * 20,
      reasoning: `Found ${evidenceCitations.length} cited evidence references backing the recommendation.`,
    });

    // 2. InstaFlow Product Alignment & Fact Compliance (Weight: 20 points)
    const factCompliance = validateProductFactCompliance(contentText, INSTAFLOW_VERIFIED_PRODUCT_FACTS);
    let productAlignmentScore = 0;
    if (factCompliance.isValid && factCompliance.verifiedFactMatches.length >= 2) {
      productAlignmentScore = 1.0;
    } else if (factCompliance.isValid && factCompliance.verifiedFactMatches.length >= 1) {
      productAlignmentScore = 0.85;
    } else if (factCompliance.isValid) {
      productAlignmentScore = 0.6;
    } else {
      productAlignmentScore = 0.0;
      penalties.push({
        name: 'Prohibited Feature / Hallucination Violation',
        deduction: 25,
        reasoning: `Found unsupported claims: ${factCompliance.unsupportedClaimsFound.join('; ')}`,
      });
    }
    dimensions.push({
      name: 'InstaFlow Product Alignment',
      weight: 20,
      score: productAlignmentScore,
      weightedScore: productAlignmentScore * 20,
      reasoning: `Matched ${factCompliance.verifiedFactMatches.length} verified product facts with 0 prohibited claims.`,
    });

    // 3. Target Audience Specificity (Weight: 15 points)
    const audienceKeywords = ['creator', 'founder', 'b2b', 'coach', 'agency', 'saas', 'consultant', 'solopreneur', 'educator'];
    const matchedAudience = audienceKeywords.filter((k) => reasoningText.includes(k));
    const audienceScore = matchedAudience.length >= 2 ? 1.0 : matchedAudience.length === 1 ? 0.8 : 0.4;
    dimensions.push({
      name: 'Audience Specificity',
      weight: 15,
      score: audienceScore,
      weightedScore: audienceScore * 15,
      reasoning: `Identified specific audience niches: ${matchedAudience.join(', ') || 'generic'}`,
    });

    // 4. Funnel Alignment & Goal Precision (Weight: 15 points)
    const funnelKeywords = ['top of funnel', 'tofu', 'mofu', 'bofu', 'lead magnet', 'comment-to-dm', 'lead capture', 'conversion', 'nurture', 'activation'];
    const matchedFunnel = funnelKeywords.filter((k) => reasoningText.includes(k));
    const funnelScore = matchedFunnel.length >= 2 ? 1.0 : matchedFunnel.length === 1 ? 0.75 : 0.3;
    dimensions.push({
      name: 'Funnel Stage & Goal Precision',
      weight: 15,
      score: funnelScore,
      weightedScore: funnelScore * 15,
      reasoning: `Mapped to specific funnel conversion mechanics: ${matchedFunnel.join(', ') || 'unspecified'}`,
    });

    // 5. Actionability & Strategy Clarity (Weight: 15 points)
    const actionKeywords = ['hook', 'cta', 'trigger', 'carousel', 'reel', 'story', 'dm sequence', 'resource', 'template', 'guide'];
    const matchedActions = actionKeywords.filter((k) => reasoningText.includes(k));
    const actionScore = matchedActions.length >= 3 ? 1.0 : matchedActions.length >= 1 ? 0.75 : 0.4;
    dimensions.push({
      name: 'Actionability & Strategy Clarity',
      weight: 15,
      score: actionScore,
      weightedScore: actionScore * 15,
      reasoning: `Included concrete content format and execution tactics: ${matchedActions.join(', ') || 'vague'}`,
    });

    // 6. Evidence Provenance Integrity (Weight: 15 points)
    let validProvenanceMatches = 0;
    for (const citation of evidenceCitations) {
      const match = retrievedEvidenceHistory.find((h) => h.evidenceId === citation.evidenceId);
      if (match && (!citation.sourceUrl || citation.sourceUrl === match.sourceUrl)) {
        validProvenanceMatches++;
      }
    }
    const provenanceScore = evidenceCitations.length === 0
      ? 0.5
      : validProvenanceMatches === evidenceCitations.length
      ? 1.0
      : 0.3;
    dimensions.push({
      name: 'Evidence Provenance Integrity',
      weight: 15,
      score: provenanceScore,
      weightedScore: provenanceScore * 15,
      reasoning: `${validProvenanceMatches}/${evidenceCitations.length} citations accurately resolve to retrieved evidence history.`,
    });

    // 7. Generic Fluff Penalty Check
    const genericFluffKeywords = ['synergize', 'game changer', 'skyrocket your growth', 'guaranteed viral', 'secret hack'];
    const foundFluff = genericFluffKeywords.filter((k) => reasoningText.includes(k));
    if (foundFluff.length > 0) {
      penalties.push({
        name: 'Generic Fluff / Hype Jargon Penalty',
        deduction: foundFluff.length * 5,
        reasoning: `Detected unsubstantiated hype terms: ${foundFluff.join(', ')}`,
      });
    }

    // Calculate Final Score
    const rawWeightedSum = dimensions.reduce((acc, d) => acc + d.weightedScore, 0);
    const totalDeductions = penalties.reduce((acc, p) => acc + p.deduction, 0);
    const finalTotalScore = Math.max(0, Math.min(100, Math.round(rawWeightedSum - totalDeductions)));

    return {
      evaluationTimestamp: new Date().toISOString(),
      totalScore: finalTotalScore,
      threshold: this.ACCEPTANCE_THRESHOLD,
      passedThreshold: finalTotalScore >= this.ACCEPTANCE_THRESHOLD,
      thresholdClassification: 'V1 engineering acceptance threshold (technical & structural quality baseline)',
      dimensions,
      penalties,
      verifiedProductFactsCount: factCompliance.verifiedFactMatches.length,
      unsupportedClaimsCount: factCompliance.unsupportedClaimsFound.length,
      provenanceCitationsCount: evidenceCitations.length,
    };
  }
}
