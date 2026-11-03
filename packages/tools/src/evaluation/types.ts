import type {
  CycleStageType,
  StageStatus,
  CycleState,
  PolicyScope,
} from '@infloura/schemas';

/**
 * Step 25 Evaluation Execution Modes
 */
export type ExecutionMode =
  | 'FULL_LIVE'
  | 'CONTROLLED_INTEGRATION'
  | 'DETERMINISTIC_OFFLINE';

/**
 * Explicit Provider Statuses
 */
export type ProviderClassification =
  | 'LIVE_READ_INTEGRATION'
  | 'LIVE_EXTERNAL_EXECUTION'
  | 'MOCK_EXECUTION'
  | 'NOT_CONFIGURED'
  | 'UNAVAILABLE'
  | 'FAILED'
  | 'VERIFIED';

/**
 * Provider Verification Result Detail
 */
export interface ProviderVerificationDetail {
  provider: string;
  mode: ExecutionMode;
  status: ProviderClassification;
  configured: boolean;
  reachable: boolean;
  authenticated: boolean;
  implementation: string;
  isMock: boolean;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  error?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
}

/**
 * Stage Execution Evaluation Detail
 */
export interface StageEvaluationDetail {
  stageNumber: number;
  stageType: CycleStageType;
  status: StageStatus;
  isMock: boolean;
  durationMs: number;
  checkpointId?: string | undefined;
  outputReferences: Record<string, unknown>;
  provenance: string;
}

/**
 * Failure Injection Scenario Result
 */
export interface FailureScenarioResult {
  id: string;
  name: string;
  expectedBehavior: string;
  actualBehavior: string;
  passed: boolean;
  durationMs: number;
  evidence: Record<string, unknown>;
  error?: string | undefined;
}

/**
 * Complete Machine-Readable Step 25 Evaluation Report
 */
export interface EvaluationReportData {
  timestamp: string;
  evaluationId: string;
  selectedMode: ExecutionMode;
  overallResult: 'PASS' | 'BLOCKED_EXTERNAL_DEPENDENCY' | 'FAIL';
  environment: {
    nodeVersion: string;
    platform: string;
    dbPath: string;
    isMemory: boolean;
  };
  providerVerification: Record<string, ProviderVerificationDetail>;
  cycleExecution?: {
    cycleId: string;
    correlationId: string;
    scope: PolicyScope;
    finalState: CycleState;
    totalDurationMs: number;
    stages: StageEvaluationDetail[];
    persistedArtifacts: {
      researchSignalCount: number;
      trendSignalCount: number;
      opportunityCount: number;
      strategyPlanId: string | null;
      draftId: string | null;
      approvalId: string | null;
      approvalStatus: string | null;
      outboxMessageId: string | null;
      outboxStatus: string | null;
      measurementCount: number;
      learningCount: number;
      proposalCount: number;
    };
    observabilityTrace: {
      cycleId: string;
      correlationId: string;
      idempotencyKey: string;
      eventCount: number;
      secretsFound: boolean;
    };
  } | undefined;
  failureInjectionResults: FailureScenarioResult[];
  realityBoundary: {
    real: string[];
    configured: string[];
    mock: string[];
    notYetImplemented: string[];
  };
  productionReadinessConclusion: {
    readyForProduction: boolean;
    status: 'VERIFIED_DETERMINISTIC_MOS' | 'BLOCKED_EXTERNAL_DEPENDENCY' | 'NOT_READY';
    blockers: string[];
    gaps: string[];
    recommendation: string;
  };
}
