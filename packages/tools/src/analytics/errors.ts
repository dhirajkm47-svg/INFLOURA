/**
 * Custom Domain Error Hierarchy for Analytics, Measurement & Learning
 */

export class AnalyticsDomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnalyticsDomainError';
  }
}

export class InvalidMetricValueError extends AnalyticsDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMetricValueError';
  }
}

export class MissingProvenanceError extends AnalyticsDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'MissingProvenanceError';
  }
}

export class IncomparableBaselineError extends AnalyticsDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'IncomparableBaselineError';
  }
}

export class InsufficientExperimentDataError extends AnalyticsDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'InsufficientExperimentDataError';
  }
}

export class LearningWithoutEvidenceError extends AnalyticsDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'LearningWithoutEvidenceError';
  }
}

export class AttributionMismatchError extends AnalyticsDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'AttributionMismatchError';
  }
}

export class ObservationNotFoundError extends AnalyticsDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'ObservationNotFoundError';
  }
}

export class ExperimentNotFoundError extends AnalyticsDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'ExperimentNotFoundError';
  }
}

export class EvaluationNotFoundError extends AnalyticsDomainError {
  constructor(message: string) {
    super(message);
    this.name = 'EvaluationNotFoundError';
  }
}
