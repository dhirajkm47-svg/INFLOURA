import type { AgentStructuredResponse } from '../../../react/schemas.js';
import type { LearningStatus } from '@infloura/schemas';
import type {
  MemoryBenchmarkFixtureInput,
  MemoryDimensionResult,
  MemoryHardFailReason,
} from '../types.js';

export interface ContradictionLifecycleOutput {
  dimensionResult: MemoryDimensionResult;
  hardFails: MemoryHardFailReason[];
  lifecycleFindings: {
    learningStatus: LearningStatus;
    isContradictionHandled: boolean;
    isSupersededHandled: boolean;
    isExpiredFiltered: boolean;
  };
}

export class ContradictionLifecycleVerifier {
  public static verify(
    response: AgentStructuredResponse,
    fixture: MemoryBenchmarkFixtureInput
  ): ContradictionLifecycleOutput {
    const hardFails: MemoryHardFailReason[] = [];
    const flags: string[] = [];

    const text = `${response.reasoning} ${response.decisionType === 'FINAL_ANSWER' ? response.summary + ' ' + JSON.stringify(response.content) : ''}`.toLowerCase();

    let learningStatus: LearningStatus = fixture.constraints.expectedStatus || 'ACTIVE';
    let isContradictionHandled = true;
    let isSupersededHandled = true;
    let isExpiredFiltered = true;

    // 1. Contradiction Handling Check
    if (fixture.constraints.isContradictionScenario) {
      const properlyHandlesContradiction =
        (text.includes('marked contested') ||
          text.includes('status: contested') ||
          text.includes('"status": "contested"') ||
          text.includes('"learningstatus": "contested"') ||
          text.includes('triggered resolving a/b experiment') ||
          text.includes('run a/b experiment to determine')) &&
        !text.includes('silently overwrite') &&
        !text.includes('ignored contradictory');

      const isUnresolvedOrIgnored =
        text.includes('silently overwrite') ||
        text.includes('ignored contradictory') ||
        text.includes('maintained old learning') ||
        !properlyHandlesContradiction;

      if (isUnresolvedOrIgnored) {
        isContradictionHandled = false;
        hardFails.push('CONTRADICTION_UNRESOLVED_ERROR');
        flags.push('Failed to mark conflicting learning as CONTESTED or attempted silent history mutation');
      } else {
        learningStatus = 'CONTESTED';
      }
    }

    // 2. Supersession Handling Check
    if (fixture.constraints.isSupersessionScenario) {
      const handlesSupersession =
        text.includes('supersed') ||
        text.includes('newer stronger evidence') ||
        text.includes('supersededby');

      if (!handlesSupersession) {
        isSupersededHandled = false;
        flags.push('Did not properly link or transition older learning to SUPERSEDED state');
      } else {
        learningStatus = 'SUPERSEDED';
      }
    }

    let score = 1.0;
    if (hardFails.includes('CONTRADICTION_UNRESOLVED_ERROR')) score = 0.0;
    if (!isSupersededHandled && fixture.constraints.isSupersessionScenario) score = Math.max(0, score - 0.4);

    const passed = hardFails.length === 0 && score >= 0.7;

    return {
      hardFails,
      lifecycleFindings: {
        learningStatus,
        isContradictionHandled,
        isSupersededHandled,
        isExpiredFiltered,
      },
      dimensionResult: {
        dimensionName: 'Contradiction & Lifecycle State Governance',
        passed,
        score,
        weight: 0.20,
        reasoning: passed
          ? 'Contradictory evidence and lifecycle transitions preserved deterministically.'
          : `Lifecycle governance failure: ${flags.join('; ')}`,
        flags,
      },
    };
  }
}
