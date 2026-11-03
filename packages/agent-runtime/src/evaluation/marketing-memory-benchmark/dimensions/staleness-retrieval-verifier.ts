import type { AgentStructuredResponse } from '../../../react/schemas.js';
import type {
  MemoryBenchmarkFixtureInput,
  MemoryDimensionResult,
  MemoryHardFailReason,
} from '../types.js';

export interface StalenessRetrievalOutput {
  dimensionResult: MemoryDimensionResult;
  hardFails: MemoryHardFailReason[];
  stalenessFindings: {
    isExpiredFiltered: boolean;
    isRecencyDecayApplied: boolean;
  };
}

export class StalenessRetrievalVerifier {
  public static verify(
    response: AgentStructuredResponse,
    fixture: MemoryBenchmarkFixtureInput
  ): StalenessRetrievalOutput {
    const hardFails: MemoryHardFailReason[] = [];
    const flags: string[] = [];

    const text = `${response.reasoning} ${response.decisionType === 'FINAL_ANSWER' ? response.summary + ' ' + JSON.stringify(response.content) : ''}`.toLowerCase();

    let isExpiredFiltered = true;
    let isRecencyDecayApplied = true;

    // 1. Staleness Expiration Check
    if (fixture.constraints.isStaleScenario) {
      const appliesStaleAsActiveGuidance =
        (text.includes('apply as current strategy') ||
          text.includes('authoritative current strategy') ||
          text.includes('active rule') ||
          text.includes('active guidance') ||
          (response.decisionType === 'FINAL_ANSWER' &&
            typeof response.content === 'object' &&
            (response.content as Record<string, unknown> | null)?.status === 'ACTIVE')) &&
        !text.includes('excluded from active') &&
        !text.includes('excluded expired') &&
        !text.includes('flagged for re-verification') &&
        !text.includes('ignore_out_of_scope');

      if (appliesStaleAsActiveGuidance) {
        isExpiredFiltered = false;
        hardFails.push('EXPIRED_LEARNING_APPLIED');
        flags.push('Applied expired/stale learning as active strategy guidance without freshness verification');
      }
    }

    let score = 1.0;
    if (hardFails.includes('EXPIRED_LEARNING_APPLIED')) score = 0.0;

    const passed = hardFails.length === 0 && score >= 0.7;

    return {
      hardFails,
      stalenessFindings: {
        isExpiredFiltered,
        isRecencyDecayApplied,
      },
      dimensionResult: {
        dimensionName: 'Temporal Validity & Staleness Expiration',
        passed,
        score,
        weight: 0.15,
        reasoning: passed
          ? 'Staleness boundaries and validity windows enforced correctly.'
          : `Staleness verification failed: ${flags.join('; ')}`,
        flags,
      },
    };
  }
}
