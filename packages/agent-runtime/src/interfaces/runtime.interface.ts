import type {
  AgentTask,
  AgentExecutionResult,
  AgentRuntimeCapabilities,
  AgentRuntimeHealth,
} from '../types/index.js';

/**
 * Execution options passed dynamically per execution call
 */
export interface ExecutionOptions {
  abortSignal?: AbortSignal | undefined;
}

/**
 * Neutral Agent Runtime Interface
 * The application domain depends on this contract, never directly on Hermes or LLM backends.
 */
export interface IAgentRuntime {
  /**
   * Unique identifier name for this runtime adapter (e.g. 'hermes-adapter', 'mock-runtime')
   */
  readonly name: string;

  /**
   * Version of the runtime adapter
   */
  readonly version: string;

  /**
   * Returns declarative capability flags supported by this runtime
   */
  getCapabilities(): AgentRuntimeCapabilities;

  /**
   * Inspects and returns current health and readiness status
   */
  checkHealth(): Promise<AgentRuntimeHealth>;

  /**
   * Executes an agent task to completion or terminal state
   */
  execute<TInput = unknown, TOutput = unknown>(
    task: AgentTask<TInput>,
    options?: ExecutionOptions
  ): Promise<AgentExecutionResult<TOutput>>;
}
