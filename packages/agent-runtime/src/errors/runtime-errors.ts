/**
 * Base error class for all agent runtime errors
 */
export abstract class AgentRuntimeError extends Error {
  public abstract readonly code: string;
  public readonly timestamp: string = new Date().toISOString();

  constructor(
    message: string,
    public readonly taskId?: string | undefined,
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
 * Thrown when the agent runtime process / backend is unavailable or not responding
 */
export class AgentRuntimeUnavailableError extends AgentRuntimeError {
  public readonly code = 'RUNTIME_UNAVAILABLE';

  constructor(
    message = 'Agent runtime backend is currently unavailable',
    taskId?: string | undefined,
    executionId?: string | undefined,
    originalError?: unknown
  ) {
    super(message, taskId, executionId, true, originalError);
  }
}

/**
 * Thrown when an execution exceeds its configured timeout
 */
export class AgentExecutionTimeoutError extends AgentRuntimeError {
  public readonly code = 'EXECUTION_TIMEOUT';

  constructor(
    public readonly timeoutMs: number,
    taskId?: string | undefined,
    executionId?: string | undefined
  ) {
    super(`Agent execution timed out after ${timeoutMs}ms`, taskId, executionId, false);
  }
}

/**
 * Thrown when an execution is cancelled via AbortSignal
 */
export class AgentExecutionCancelledError extends AgentRuntimeError {
  public readonly code = 'EXECUTION_CANCELLED';

  constructor(
    message = 'Agent execution was cancelled',
    taskId?: string | undefined,
    executionId?: string | undefined
  ) {
    super(message, taskId, executionId, false);
  }
}

/**
 * Thrown when the runtime response cannot be parsed or does not match expected schema
 */
export class AgentMalformedResponseError extends AgentRuntimeError {
  public readonly code = 'MALFORMED_RESPONSE';

  constructor(
    message: string,
    taskId?: string | undefined,
    executionId?: string | undefined,
    originalError?: unknown
  ) {
    super(message, taskId, executionId, false, originalError);
  }
}

/**
 * Thrown when an agent tool invocation fails during a turn
 */
export class AgentToolExecutionError extends AgentRuntimeError {
  public readonly code = 'TOOL_EXECUTION_FAILED';

  constructor(
    public readonly toolName: string,
    message: string,
    taskId?: string | undefined,
    executionId?: string | undefined,
    originalError?: unknown
  ) {
    super(`Tool '${toolName}' execution failed: ${message}`, taskId, executionId, false, originalError);
  }
}

/**
 * Thrown when an agent exceeds the maximum allowed turns/iterations
 */
export class AgentMaxTurnsExceededError extends AgentRuntimeError {
  public readonly code = 'MAX_TURNS_EXCEEDED';

  constructor(
    public readonly maxTurns: number,
    taskId?: string | undefined,
    executionId?: string | undefined
  ) {
    super(`Agent exceeded maximum allowed turns (${maxTurns})`, taskId, executionId, false);
  }
}
