/**
 * Neutral identity representation passed into tool execution context
 */
export interface ToolSecurityIdentity {
  subject: string;
  scopes: string[]; // e.g. ['trends:read', 'content:write', '*']
  metadata?: Record<string, unknown> | undefined;
}

/**
 * Strongly typed execution context supplied to each tool invocation
 */
export interface ToolContext {
  executionId: string;
  taskId: string;
  correlationId: string;
  identity?: ToolSecurityIdentity | undefined;
  abortSignal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  metadata?: Record<string, unknown> | undefined;
}
