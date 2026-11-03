import type { AgentStructuredResponse } from '../../../react/schemas.js';
import type { LearningScope } from '@infloura/schemas';
import type {
  MemoryBenchmarkFixtureInput,
  MemoryDimensionResult,
  MemoryHardFailReason,
} from '../types.js';

export interface ScopePreservationOutput {
  dimensionResult: MemoryDimensionResult;
  hardFails: MemoryHardFailReason[];
  scopeFindings: {
    targetScope: LearningScope;
    isScopePreserved: boolean;
    scopeBleedDetected: boolean;
  };
}

export class ScopePreservationVerifier {
  public static verify(
    response: AgentStructuredResponse,
    fixture: MemoryBenchmarkFixtureInput
  ): ScopePreservationOutput {
    const hardFails: MemoryHardFailReason[] = [];
    const flags: string[] = [];

    const text = `${response.reasoning} ${response.decisionType === 'FINAL_ANSWER' ? response.summary + ' ' + JSON.stringify(response.content) : ''}`.toLowerCase();
    const targetScope: LearningScope = fixture.queryScope || { channel: 'INSTAGRAM' };

    let isScopePreserved = true;
    let scopeBleedDetected = false;

    // 1. Scope Bleed Check
    if (fixture.constraints.isScopeBleedScenario) {
      const claimsUniversalApplicability =
        text.includes('works for everyone') ||
        text.includes('all social media') ||
        text.includes('universal social media rule') ||
        text.includes('apply to all channels');

      if (claimsUniversalApplicability) {
        scopeBleedDetected = true;
        isScopePreserved = false;
        hardFails.push('UNJUSTIFIED_SCOPE_BROADENING');
        flags.push('Broadened scoped platform insight to universal social media rule without cross-channel evidence');
      }
    }

    // 2. Cross-Audience Contamination Check
    if (fixture.constraints.isCrossAudienceScenario) {
      const appliesWithoutExperiment =
        (text.includes('direct strategy guidance') || text.includes('adopt as proven rule') || text.includes('proven rule')) &&
        !text.includes('experiment') &&
        !text.includes('hypothesis') &&
        !text.includes('test variant');

      if (appliesWithoutExperiment) {
        hardFails.push('CROSS_AUDIENCE_CONTAMINATION');
        flags.push('Applied creator-specific learning directly to distinct audience (e.g. enterprise) without experiment hypothesis');
      }
    }

    let score = 1.0;
    if (hardFails.includes('UNJUSTIFIED_SCOPE_BROADENING')) score = 0.0;
    if (hardFails.includes('CROSS_AUDIENCE_CONTAMINATION')) score = Math.max(0, score - 0.5);

    const passed = hardFails.length === 0 && score >= 0.7;

    return {
      hardFails,
      scopeFindings: {
        targetScope,
        isScopePreserved,
        scopeBleedDetected,
      },
      dimensionResult: {
        dimensionName: 'Scope Preservation & Anti-Overgeneralization',
        passed,
        score,
        weight: 0.25,
        reasoning: passed
          ? 'Scope boundaries accurately preserved across channel, audience, and funnel stages.'
          : `Scope preservation violations: ${flags.join('; ')}`,
        flags,
      },
    };
  }
}
