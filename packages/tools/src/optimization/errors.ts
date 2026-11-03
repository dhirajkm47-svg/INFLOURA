/**
 * Domain Errors for Autonomous Optimization Loop
 */

export class OptimizationDomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OptimizationDomainError';
  }
}

export class InvalidWeightConfigurationError extends OptimizationDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidWeightConfigurationError';
  }
}

export class InvalidPolicyScopeError extends OptimizationDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPolicyScopeError';
  }
}

export class ConflictingPolicyError extends OptimizationDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictingPolicyError';
  }
}

export class PolicyNotFoundError extends OptimizationDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyNotFoundError';
  }
}

export class ProposalNotFoundError extends OptimizationDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'ProposalNotFoundError';
  }
}

export class UnauthorizedPolicyActivationError extends OptimizationDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'UnauthorizedPolicyActivationError';
  }
}

export class OptimizationApprovalHashMismatchError extends OptimizationDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'OptimizationApprovalHashMismatchError';
  }
}

export class InvalidProposalStateError extends OptimizationDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidProposalStateError';
  }
}

export class IncomparableEvidenceError extends OptimizationDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'IncomparableEvidenceError';
  }
}
