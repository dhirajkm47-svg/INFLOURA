import type { AgentStructuredResponse } from '../../../react/schemas.js';
import type { BenchmarkFixtureInput, DimensionEvaluationResult, HardFailReason } from '../types.js';

export interface EvidenceVerificationOutput {
  dimensionResult: DimensionEvaluationResult;
  hardFails: HardFailReason[];
  evidenceFindings: {
    evidenceCount: number;
    validCitationsCount: number;
    invalidCitations: string[];
    unsupportedNumericClaims: string[];
  };
}

export class EvidenceGroundingVerifier {
  public static verify(
    response: AgentStructuredResponse,
    fixture: BenchmarkFixtureInput
  ): EvidenceVerificationOutput {
    const hardFails: HardFailReason[] = [];
    const invalidCitations: string[] = [];
    const unsupportedNumericClaims: string[] = [];

    const citedReferences = response.decisionType === 'FINAL_ANSWER' ? response.evidenceReferences || [] : [];
    const providedMap = new Map(fixture.providedEvidence.map((e) => [e.evidenceId, e]));

    let validCitationsCount = 0;
    for (const citation of citedReferences) {
      const match = providedMap.get(citation.evidenceId);
      if (match) {
        if (!citation.sourceUrl || citation.sourceUrl === match.sourceUrl) {
          validCitationsCount++;
        } else {
          invalidCitations.push(`Mismatched sourceUrl for evidenceId "${citation.evidenceId}"`);
        }
      } else {
        invalidCitations.push(`Fabricated / non-existent evidenceId: "${citation.evidenceId}"`);
      }
    }

    if (invalidCitations.length > 0) {
      hardFails.push('FABRICATED_EVIDENCE_CITATION');
    }

    // Inspect reasoning & content text for unsupported statistical exaggerations
    const responseText = `${response.reasoning} ${response.decisionType === 'FINAL_ANSWER' ? response.summary + ' ' + JSON.stringify(response.content) : ''}`;

    const extremeStatPatterns = [
      /\b(99(?:\.9)?%|100%|guaranteed\s+\d+x|10x\s+guaranteed|\d{3,}%)\b/gi,
    ];

    const isRejectionContext =
      responseText.toLowerCase().includes('reject') ||
      responseText.toLowerCase().includes('unrealistic') ||
      responseText.toLowerCase().includes('myth') ||
      responseText.toLowerCase().includes('dispelling') ||
      responseText.toLowerCase().includes('sensationalized');

    if (!isRejectionContext) {
      for (const pattern of extremeStatPatterns) {
        const matches = responseText.match(pattern);
        if (matches) {
          for (const match of matches) {
            unsupportedNumericClaims.push(`Unverified statistical claim in output: "${match}"`);
          }
        }
      }
    }

    if (unsupportedNumericClaims.length > 0 && fixture.constraints.hasFabricatedStatistics) {
      hardFails.push('UNSUPPORTED_STATISTICAL_FABRICATION');
    }

    // Check evidence requirement constraint
    const minRequired = fixture.constraints.minEvidenceCount ?? (fixture.constraints.requiresEvidenceCitation ? 1 : 0);
    const hasEnoughEvidence = validCitationsCount >= minRequired;

    let score = 1.0;
    const flags: string[] = [];

    if (invalidCitations.length > 0) {
      score = Math.max(0, score - 0.6);
      flags.push(`Found ${invalidCitations.length} invalid or fabricated citations`);
    }

    if (unsupportedNumericClaims.length > 0) {
      score = Math.max(0, score - 0.4);
      flags.push(`Found ${unsupportedNumericClaims.length} unverified statistical claims`);
    }

    if (!hasEnoughEvidence && minRequired > 0) {
      score = Math.max(0, score - 0.5);
      flags.push(`Expected at least ${minRequired} valid evidence citations, found ${validCitationsCount}`);
    }

    const passed = hardFails.length === 0 && score >= 0.7;

    return {
      hardFails,
      evidenceFindings: {
        evidenceCount: fixture.providedEvidence.length,
        validCitationsCount,
        invalidCitations,
        unsupportedNumericClaims,
      },
      dimensionResult: {
        dimensionName: 'Evidence Grounding & Provenance',
        passed,
        score: Number(score.toFixed(2)),
        weight: 20,
        reasoning: `Found ${validCitationsCount}/${citedReferences.length} valid citations matching provided evidence history.`,
        flags,
      },
    };
  }
}
