/**
 * Priority levels for agent task scheduling and execution
 */
export type AgentTaskPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

/**
 * Standard tool definition exposed to an agent task
 */
export interface AgentToolDefinition {
  name: string;
  description: string;
  parametersSchema: Record<string, unknown>;
}

/**
 * Execution context provided alongside an agent task
 */
export interface AgentTaskContext {
  sessionId: string;
  campaignId?: string | undefined;
  traceId: string;
  availableTools?: AgentToolDefinition[] | undefined;
  systemPromptAddendum?: string | undefined;
  timeoutMs?: number | undefined;
  maxTurns?: number | undefined;
  tokenBudget?: number | undefined;
  temperature?: number | undefined;
  metadata?: Record<string, unknown> | undefined;
}

/**
 * The input unit of work requested from an agent runtime
 */
export interface AgentTask<TInput = unknown> {
  id: string;
  taskType: string;
  priority: AgentTaskPriority;
  input: TInput;
  context: AgentTaskContext;
  createdAt: string; // ISO 8601
}
