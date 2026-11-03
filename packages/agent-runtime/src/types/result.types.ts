/**
 * Execution outcome status
 */
export type AgentExecutionStatus =
  | 'SUCCESS'
  | 'APPROVAL_REQUIRED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'MAX_TURNS_EXCEEDED'
  | 'FAILED';

/**
 * Structured tool call event during task execution
 */
export interface AgentToolExecutionEvent {
  toolCallId: string;
  toolName: string;
  inputPayload: Record<string, unknown>;
  outputPayload?: Record<string, unknown> | undefined;
  durationMs: number;
  status: 'SUCCESS' | 'ERROR';
  errorMessage?: string | undefined;
}

/**
 * Structured pending action requesting human approval (HITL boundary)
 */
export interface AgentPendingAction {
  actionType: string;
  targetPlatform?: string | undefined;
  payload: Record<string, unknown>;
  payloadHash: string;
  reasoning: string;
}

/**
 * Resource usage and telemetry metrics
 */
export interface AgentExecutionMetrics {
  totalTokensUsed?: number | undefined;
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
  turnsTaken: number;
  durationMs: number;
  toolExecutionsCount: number;
}

/**
 * Deterministic execution result envelope
 */
export interface AgentExecutionResult<TOutput = unknown> {
  taskId: string;
  executionId: string;
  runtimeName: string;
  runtimeVersion: string;
  status: AgentExecutionStatus;
  output?: TOutput | undefined;
  summary?: string | undefined;
  pendingActions?: AgentPendingAction[] | undefined;
  toolExecutions?: AgentToolExecutionEvent[] | undefined;
  metrics: AgentExecutionMetrics;
  startedAt: string; // ISO 8601
  completedAt: string; // ISO 8601
}
