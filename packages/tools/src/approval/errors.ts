/**
 * Approval Domain Errors
 */

export class ApprovalNotFoundError extends Error {
  constructor(approvalId: string) {
    super(`Approval request with ID "${approvalId}" was not found.`);
    this.name = 'ApprovalNotFoundError';
  }
}

export class InvalidApprovalStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidApprovalStateError';
  }
}

export class ApprovalHashMismatchError extends Error {
  constructor(message = 'Submitted content payload hash does not match current approval request snapshot (content may have been modified or is stale).') {
    super(message);
    this.name = 'ApprovalHashMismatchError';
  }
}

export class ApprovalExpiredError extends Error {
  constructor(approvalId: string) {
    super(`Approval request "${approvalId}" has expired and can no longer be decided.`);
    this.name = 'ApprovalExpiredError';
  }
}

export class AgentSelfApprovalError extends Error {
  constructor(message = 'Autonomous agents are strictly prohibited from self-approving content. Approval requires an authorized human operator.') {
    super(message);
    this.name = 'AgentSelfApprovalError';
  }
}

export class ContentNotReadyForApprovalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContentNotReadyForApprovalError';
  }
}

export class ApprovalConflictError extends Error {
  constructor(message = 'Approval request has already been decided or concurrent update conflict detected.') {
    super(message);
    this.name = 'ApprovalConflictError';
  }
}

export class UnauthorizedApprovalError extends Error {
  constructor(message = 'Caller does not have the required permissions to perform approval operations.') {
    super(message);
    this.name = 'UnauthorizedApprovalError';
  }
}

export class MediaIntegrityCompromisedError extends Error {
  constructor(message = 'Attached media asset fails physical integrity verification (file altered, corrupted, or container damaged).') {
    super(message);
    this.name = 'MediaIntegrityCompromisedError';
  }
}

export class MediaAssetNotFoundError extends Error {
  constructor(message = 'Attached media asset file does not exist on disk.') {
    super(message);
    this.name = 'MediaAssetNotFoundError';
  }
}
