/**
 * Domain Errors for Autonomous Marketing Operating System Orchestrator
 */

export class OrchestratorDomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrchestratorDomainError';
  }
}

export class InvalidCycleStateTransitionError extends OrchestratorDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidCycleStateTransitionError';
  }
}

export class CycleNotFoundError extends OrchestratorDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'CycleNotFoundError';
  }
}

export class StageNotFoundError extends OrchestratorDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'StageNotFoundError';
  }
}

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
