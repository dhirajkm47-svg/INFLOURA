/**
 * Base class for all Tool System errors
 */
export abstract class ToolError extends Error {
  public abstract readonly code: string;
  public readonly timestamp: string = new Date().toISOString();

  constructor(
    message: string,
    public readonly toolName?: string | undefined,
    public readonly executionId?: string | undefined,
    public readonly isRetryable: boolean = false,
    public readonly originalError?: unknown
  ) {
    super(message);
    this.name = this.constructor.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when attempting to invoke a tool that is not registered in the ToolRegistry
 */
export class ToolNotFoundError extends ToolError {
  public readonly code = 'TOOL_NOT_FOUND';

  constructor(toolName: string, executionId?: string | undefined) {
    super(`Tool '${toolName}' is not registered in the tool registry`, toolName, executionId, false);
  }
}

/**
 * Thrown when a registered tool is disabled or currently unavailable
 */
export class ToolUnavailableError extends ToolError {
  public readonly code = 'TOOL_UNAVAILABLE';

  constructor(
    toolName: string,
    message = `Tool '${toolName}' is currently unavailable or disabled`,
    executionId?: string | undefined
  ) {
    super(message, toolName, executionId, true);
  }
}

/**
 * Thrown when the caller identity lacks required permissions/scopes for a tool
 */
export class ToolPermissionDeniedError extends ToolError {
  public readonly code = 'TOOL_PERMISSION_DENIED';

  constructor(
    toolName: string,
    public readonly missingScopes: string[],
    executionId?: string | undefined
  ) {
    super(
      `Permission denied for tool '${toolName}'. Missing required scopes: [${missingScopes.join(', ')}]`,
      toolName,
      executionId,
      false
    );
  }
}

/**
 * Thrown when incoming tool input fails Zod schema validation
 */
export class ToolInputValidationError extends ToolError {
  public readonly code = 'TOOL_INPUT_VALIDATION_ERROR';

  constructor(
    toolName: string,
    public readonly issues: unknown[],
    executionId?: string | undefined
  ) {
    super(
      `Input validation failed for tool '${toolName}'`,
      toolName,
      executionId,
      false
    );
  }
}

/**
 * Thrown when tool execution output fails Zod output schema validation
 */
export class ToolOutputValidationError extends ToolError {
  public readonly code = 'TOOL_OUTPUT_VALIDATION_ERROR';

  constructor(
    toolName: string,
    public readonly issues: unknown[],
    executionId?: string | undefined
  ) {
    super(
      `Output validation failed for tool '${toolName}'`,
      toolName,
      executionId,
      false
    );
  }
}

/**
 * Thrown when tool execution exceeds configured timeoutMs
 */
export class ToolTimeoutError extends ToolError {
  public readonly code = 'TOOL_TIMEOUT';

  constructor(
    toolName: string,
    public readonly timeoutMs: number,
    executionId?: string | undefined
  ) {
    super(`Execution of tool '${toolName}' timed out after ${timeoutMs}ms`, toolName, executionId, false);
  }
}

/**
 * Thrown when tool execution is cancelled via AbortSignal
 */
export class ToolCancelledError extends ToolError {
  public readonly code = 'TOOL_CANCELLED';

  constructor(
    toolName: string,
    message = `Execution of tool '${toolName}' was cancelled`,
    executionId?: string | undefined
  ) {
    super(message, toolName, executionId, false);
  }
}

/**
 * Thrown when unhandled runtime exceptions occur inside tool execution logic
 */
export class ToolExecutionFailedError extends ToolError {
  public readonly code = 'TOOL_EXECUTION_FAILED';

  constructor(
    toolName: string,
    message: string,
    executionId?: string | undefined,
    originalError?: unknown
  ) {
    super(`Tool '${toolName}' failed: ${message}`, toolName, executionId, false, originalError);
  }
}
