import type {
  CreateMarketingCycleInput,
  CycleEvent,
  CycleStage,
  CycleStageType,
  CycleState,
  MarketingCycle,
  StageStatus,
} from '@infloura/schemas';

/**
 * Options for starting or resuming a marketing cycle
 */
export interface StartCycleInput extends CreateMarketingCycleInput {
  maxStageAttempts?: number | undefined;
  executionMode?: 'AUTO_RUN_UNTIL_PAUSE' | 'STEP_BY_STEP' | undefined;
  mockSimulations?: {
    measurementDelayMs?: number | undefined;
    autoApproveHumanReview?: boolean | undefined;
  } | undefined;
}

export interface ResumeCycleInput {
  cycleId: string;
  actorType?: 'SYSTEM' | 'AGENT' | 'HUMAN_OPERATOR' | undefined;
  actorId?: string | undefined;
  reason?: string | undefined;
  executionMode?: 'AUTO_RUN_UNTIL_PAUSE' | 'STEP_BY_STEP' | undefined;
  mockSimulations?: {
    measurementDelayMs?: number | undefined;
    autoApproveHumanReview?: boolean | undefined;
  } | undefined;
}

export interface PauseCycleInput {
  cycleId: string;
  actorType?: 'SYSTEM' | 'AGENT' | 'HUMAN_OPERATOR' | undefined;
  actorId?: string | undefined;
  reason: string;
}

export interface CancelCycleInput {
  cycleId: string;
  actorType?: 'SYSTEM' | 'AGENT' | 'HUMAN_OPERATOR' | undefined;
  actorId?: string | undefined;
  reason: string;
}

export interface RetryStageInput {
  cycleId: string;
  stageType: CycleStageType;
  actorType?: 'SYSTEM' | 'AGENT' | 'HUMAN_OPERATOR' | undefined;
  actorId?: string | undefined;
  reason: string;
}

export interface CycleFilterOptions {
  state?: CycleState | undefined;
  currentStage?: CycleStageType | undefined;
  correlationId?: string | undefined;
  workspaceId?: string | null | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface StageExecutionResult {
  stageType: CycleStageType;
  status: StageStatus;
  outputReferences: Record<string, unknown>;
  nextStage: CycleStageType | null;
  cycleStateChange?: CycleState | undefined;
  error?: Error | undefined;
}

export interface CycleStatusReport {
  cycle: MarketingCycle;
  stages: CycleStage[];
  events: CycleEvent[];
  isLocked: boolean;
  canResume: boolean;
  canPause: boolean;
  canCancel: boolean;
  waitingReason?: string | undefined;
}

/**
 * IMarketingOrchestrator interface
 */
export interface IMarketingOrchestrator {
  startCycle(input: StartCycleInput): Promise<MarketingCycle>;
  resumeCycle(input: ResumeCycleInput): Promise<MarketingCycle>;
  pauseCycle(input: PauseCycleInput): Promise<MarketingCycle>;
  cancelCycle(input: CancelCycleInput): Promise<MarketingCycle>;
  retryStage(input: RetryStageInput): Promise<MarketingCycle>;
  getCycleStatus(cycleId: string): Promise<CycleStatusReport>;
  listCycles(filter?: CycleFilterOptions): Promise<MarketingCycle[]>;
  processPendingCycles(): Promise<MarketingCycle[]>;
}
