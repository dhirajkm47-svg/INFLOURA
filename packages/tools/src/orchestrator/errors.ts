/**
 * Domain Errors for Autonomous Marketing Operating System Orchestrator
 */

export class OrchestratorDomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrchestratorDomainError';
  }
}

export {
  CycleRepositoryError,
  CycleNotFoundError,
  StageNotFoundError,
  InvalidCycleStateTransitionError,
  CycleStreamEpochMismatchError,
  CycleStateMutationFencedError,
  StageMutationFencedError,
} from '@infloura/database';

export class CycleLockedError extends OrchestratorDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'CycleLockedError';
  }
}

export class StageExecutionError extends OrchestratorDomainError {
  constructor(
    message: string,
    public readonly stageType: string,
    public readonly isRetryable: boolean = true
  ) {
    super(message);
    this.name = 'StageExecutionError';
  }
}

export class UnauthorizedCycleActionError extends OrchestratorDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'UnauthorizedCycleActionError';
  }
}

export class CorruptedStageCheckpointError extends OrchestratorDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'CorruptedStageCheckpointError';
  }
}

export class UnsupportedExecutionModeError extends OrchestratorDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedExecutionModeError';
  }
}

export class CycleExecutionAbortedError extends OrchestratorDomainError {
  constructor(message: string = 'Cycle execution was aborted by cancellation signal') {
    super(message);
    this.name = 'CycleExecutionAbortedError';
  }
}
