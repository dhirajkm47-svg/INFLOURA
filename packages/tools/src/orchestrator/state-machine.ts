import type {
  CycleStageType,
  CycleState,
  StageStatus,
} from '@infloura/schemas';
import { ORDERED_CYCLE_STAGES } from '@infloura/schemas';
import { InvalidCycleStateTransitionError } from './errors.js';

/**
 * Valid cycle state transition mapping
 */
const VALID_CYCLE_TRANSITIONS: Record<CycleState, readonly CycleState[]> = {
  CREATED: ['RUNNING', 'CANCELLED'],
  RUNNING: [
    'WAITING_FOR_APPROVAL',
    'WAITING_FOR_DEPENDENCY',
    'PAUSED',
    'COMPLETED',
    'PARTIALLY_COMPLETED',
    'FAILED',
    'CANCELLED',
  ],
  WAITING_FOR_APPROVAL: ['RUNNING', 'CANCELLED', 'PAUSED'],
  WAITING_FOR_DEPENDENCY: ['RUNNING', 'PAUSED', 'FAILED', 'CANCELLED'],
  PAUSED: ['RUNNING', 'CANCELLED'],
  COMPLETED: [],
  PARTIALLY_COMPLETED: [],
  FAILED: ['RUNNING'], // Only via explicit operator retry
  CANCELLED: [],
};

/**
 * Valid stage status transition mapping
 */
const VALID_STAGE_TRANSITIONS: Record<StageStatus, readonly StageStatus[]> = {
  PENDING: ['RUNNING', 'SKIPPED', 'CANCELLED'],
  RUNNING: ['WAITING', 'COMPLETED', 'FAILED', 'SKIPPED', 'CANCELLED'],
  WAITING: ['RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  COMPLETED: ['RUNNING'], // In case of explicit stage re-run
  SKIPPED: ['RUNNING'],
  FAILED: ['RUNNING', 'CANCELLED'],
  CANCELLED: [],
};

export class CycleStateMachine {
  /**
   * Asserts and validates a cycle state transition. Throws InvalidCycleStateTransitionError on violation.
   */
  public static assertCycleTransition(from: CycleState, to: CycleState): void {
    if (from === to) return;

    const allowed = VALID_CYCLE_TRANSITIONS[from];
    if (!allowed || !allowed.includes(to)) {
      throw new InvalidCycleStateTransitionError(
        `Illegal cycle state transition from "${from}" to "${to}". Allowed transitions: [${(allowed || []).join(', ')}]`
      );
    }
  }

  /**
   * Asserts and validates a stage status transition.
   */
  public static assertStageTransition(from: StageStatus, to: StageStatus): void {
    if (from === to) return;

    const allowed = VALID_STAGE_TRANSITIONS[from];
    if (!allowed || !allowed.includes(to)) {
      throw new InvalidCycleStateTransitionError(
        `Illegal stage status transition from "${from}" to "${to}". Allowed transitions: [${(allowed || []).join(', ')}]`
      );
    }
  }

  /**
   * Determines the next stage in the standard pipeline sequence.
   */
  public static getNextStage(current: CycleStageType): CycleStageType | null {
    const idx = ORDERED_CYCLE_STAGES.indexOf(current);
    if (idx === -1 || idx === ORDERED_CYCLE_STAGES.length - 1) {
      return null;
    }
    return ORDERED_CYCLE_STAGES[idx + 1]!;
  }

  /**
   * Returns sequence order index (0 to 10).
   */
  public static getStageSequenceOrder(stage: CycleStageType): number {
    const idx = ORDERED_CYCLE_STAGES.indexOf(stage);
    return idx === -1 ? 0 : idx;
  }
}
