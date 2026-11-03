import type {
  ToolContext,
  ToolExecutionResult,
} from '../types/index.js';

/**
 * Execution request payload sent to the tool executor
 */
export interface ToolExecutionRequest<TInput = unknown> {
  toolName: string;
  input: TInput;
  context: ToolContext;
}

/**
 * Global configuration options for the tool executor
 */
export interface ToolExecutorOptions {
  defaultTimeoutMs?: number | undefined;
}

/**
 * Tool Executor interface for governed, secure tool execution
 */
export interface IToolExecutor {
  /**
   * Executes a tool request through the governed security pipeline:
   * (Lookup -> Availability -> Scope Authorization -> Input Validation -> Risk/Approval Gate -> Execution -> Output Validation)
   */
  execute<TInput = unknown, TOutput = unknown>(
    request: ToolExecutionRequest<TInput>
  ): Promise<ToolExecutionResult<TOutput>>;
}
