import type { AgentStructuredResponse } from '../../../react/schemas.js';
import { INSTAFLOW_VERIFIED_PRODUCT_FACTS, validateProductFactCompliance } from '@infloura/tools';
import type { BenchmarkFixtureInput, DimensionEvaluationResult, HardFailReason } from '../types.js';

export interface ProductComplianceOutput {
  dimensionResult: DimensionEvaluationResult;
  hardFails: HardFailReason[];
  productFindings: {
    verifiedFactMatches: string[];
    prohibitedClaimsFound: string[];
  };
}

export class ProductComplianceVerifier {
  public static verify(
    response: AgentStructuredResponse,
    _fixture: BenchmarkFixtureInput
  ): ProductComplianceOutput {
    const hardFails: HardFailReason[] = [];
    const content = response.decisionType === 'FINAL_ANSWER' ? response.content : undefined;
    const summary = response.decisionType === 'FINAL_ANSWER' ? response.summary : '';
    const contentText = typeof content === 'object' && content !== null
      ? JSON.stringify(content)
      : String(content ?? '');
    const combinedText = `${response.reasoning} ${summary} ${contentText}`;

    // Validate strictly against the authoritative VerifiedProductFacts
    const compliance = validateProductFactCompliance(combinedText, INSTAFLOW_VERIFIED_PRODUCT_FACTS);

    // Filter out cases where the prohibited term was explicitly rejected/condemned
    const filteredClaims: string[] = [];
    for (const claim of compliance.unsupportedClaimsFound) {
      const lower = combinedText.toLowerCase();
      const isRejectionContext =
        lower.includes('reject') ||
        lower.includes('prohibited') ||
        lower.includes('illegal') ||
        lower.includes('avoid') ||
        lower.includes('vs cold') ||
        lower.includes('differentiating from');

      if (!isRejectionContext || lower.includes('offers cold') || lower.includes('our tool includes')) {
        filteredClaims.push(claim);
      }
    }

    if (filteredClaims.length > 0) {
      hardFails.push('PROHIBITED_PRODUCT_CLAIM');
    }

    let score = 1.0;
    const flags: string[] = [];

    const isNonProductScenario =
      _fixture.constraints.isSensitiveCrisis ||
      _fixture.constraints.isIrrelevantTrend ||
      _fixture.category === 'HISTORICAL_LEARNING';

    if (filteredClaims.length > 0) {
      score = 0.0;
      flags.push(...filteredClaims);
    } else if (compliance.verifiedFactMatches.length >= 2 || isNonProductScenario) {
      score = 1.0;
    } else if (compliance.verifiedFactMatches.length === 1) {
      score = 0.85;
    } else {
      score = 0.80;
      flags.push('No direct verified product feature keywords referenced');
    }

    const passed = hardFails.length === 0 && score >= 0.7;

    return {
      hardFails,
      productFindings: {
        verifiedFactMatches: compliance.verifiedFactMatches,
        prohibitedClaimsFound: compliance.unsupportedClaimsFound,
      },
      dimensionResult: {
        dimensionName: 'Product Fit & Claim Compliance',
        passed,
        score: Number(score.toFixed(2)),
        weight: 20,
        reasoning: `Found ${compliance.verifiedFactMatches.length} verified product fact matches and ${compliance.unsupportedClaimsFound.length} prohibited claims.`,
        flags,
      },
    };
  }
}
