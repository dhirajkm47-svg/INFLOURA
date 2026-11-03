import type {
  ToolCategory,
  ToolRiskLevel,
  ToolAvailabilityStatus,
  ToolExecutionStatus,
} from './tool.types.js';

/**
 * Structured pending action for Human-in-the-Loop (HITL) approval boundary
 */
export interface ToolPendingAction {
  actionType: string;
  targetPlatform?: string | undefined;
  payload: Record<string, unknown>;
  payloadHash: string; // SHA-256 hex digest
  reasoning: string;
}

/**
 * Telemetry and resource metrics for a tool execution
 */
export interface ToolExecutionMetrics {
  durationMs: number;
  inputBytes?: number | undefined;
  outputBytes?: number | undefined;
}

/**
 * Deterministic, strongly-typed tool execution result envelope
 */
export interface ToolExecutionResult<TOutput = unknown> {
  toolName: string;
  toolVersion: string;
  executionId: string;
  taskId: string;
  correlationId: string;
  status: ToolExecutionStatus;
  output?: TOutput | undefined;
  errorMessage?: string | undefined;
  errorCode?: string | undefined;
  pendingAction?: ToolPendingAction | undefined;
  metrics: ToolExecutionMetrics;
  startedAt: string; // ISO 8601
  completedAt: string; // ISO 8601
}

/**
 * Safe public discovery descriptor for an agent/runtime to inspect
 */
export interface ToolDescriptor {
  name: string;
  description: string;
  version: string;
  category: ToolCategory;
  riskLevel: ToolRiskLevel;
  requiredScopes: string[];
  requiresApproval: boolean;
  availability: ToolAvailabilityStatus;
  parametersJsonSchema: Record<string, unknown>;
}

/**
 * Query criteria for filtering tools in registry
 */
export interface ToolFilterCriteria {
  category?: ToolCategory | undefined;
  riskLevel?: ToolRiskLevel | undefined;
  requiresApproval?: boolean | undefined;
  status?: ToolAvailabilityStatus | undefined;
}
