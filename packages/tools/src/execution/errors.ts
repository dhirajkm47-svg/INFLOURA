/**
 * Execution Domain Errors
 */

export class UnapprovedActionError extends Error {
  constructor(message = 'Action cannot be executed because it lacks an authoritative APPROVED human approval record.') {
    super(message);
    this.name = 'UnapprovedActionError';
  }
}

export class ApprovalTamperError extends Error {
  constructor(message = 'Approved content fails cryptographic tamper verification against recorded approval payload hash.') {
    super(message);
    this.name = 'ApprovalTamperError';
  }
}

export class AgentSelfApprovalExecutionError extends Error {
  constructor(message = 'Execution rejected: approval record was created or approved by an autonomous agent without human authorization.') {
    super(message);
    this.name = 'AgentSelfApprovalExecutionError';
  }
}

export class InvalidActionStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidActionStateError';
  }
}

export class AdapterNotFoundError extends Error {
  constructor(channelName: string) {
    super(`No execution adapter registered for channel "${channelName}".`);
    this.name = 'AdapterNotFoundError';
  }
}

export class AdapterExecutionError extends Error {
  constructor(
    message: string,
    public readonly isRetryable: boolean = false,
    public readonly errorCategory: string = 'UNKNOWN_ERROR'
  ) {
    super(message);
    this.name = 'AdapterExecutionError';
  }
}

export class LeaseExpiredError extends Error {
  constructor(message = 'Worker lease has expired or was claimed by another worker.') {
    super(message);
    this.name = 'LeaseExpiredError';
  }
}

export class WorkerDrainTimeoutError extends Error {
  public readonly timeoutMs: number;
  public readonly pendingJobCount: number;
  public readonly activeJobIds: string[];

  constructor(message: string, timeoutMs: number, activeJobIds: string[]) {
    super(message);
    this.name = 'WorkerDrainTimeoutError';
    this.timeoutMs = timeoutMs;
    this.pendingJobCount = activeJobIds.length;
    this.activeJobIds = activeJobIds;
  }
}

