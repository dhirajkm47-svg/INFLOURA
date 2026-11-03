import crypto from 'node:crypto';
import type { IAgentRuntime, ExecutionOptions } from '../interfaces/index.js';
import type {
  AgentTask,
  AgentExecutionResult,
  AgentRuntimeCapabilities,
  AgentRuntimeHealth,
  AgentRuntimeHealthStatus,
  AgentPendingAction,
  AgentToolExecutionEvent,
} from '../types/index.js';
import {
  AgentRuntimeUnavailableError,
  AgentExecutionTimeoutError,
  AgentExecutionCancelledError,
  AgentMalformedResponseError,
  AgentToolExecutionError,
  AgentMaxTurnsExceededError,
} from '../errors/index.js';

export interface MockAgentRuntimeOptions {
  name?: string | undefined;
  version?: string | undefined;
  healthStatus?: AgentRuntimeHealthStatus | undefined;
  healthMessage?: string | undefined;
  capabilities?: Partial<AgentRuntimeCapabilities> | undefined;
  simulatedDelayMs?: number | undefined;
  forceUnavailable?: boolean | undefined;
  forceMaxTurnsExceeded?: boolean | undefined;
  forceMalformedResponse?: boolean | undefined;
  forceToolError?: { toolName: string; message: string } | undefined;
  requireApproval?: boolean | undefined;
  customHandler?: (
    task: AgentTask<any>,
    executionId: string
  ) => Promise<Partial<AgentExecutionResult<any>>> | Partial<AgentExecutionResult<any>>;
}

/**
 * In-memory Mock Agent Runtime for tests.
 * Provides deterministic behavior without connecting to Hermes, LLMs, or external APIs.
 */
export class MockAgentRuntime implements IAgentRuntime {
  public readonly name: string;
  public readonly version: string;
  private healthStatus: AgentRuntimeHealthStatus;
  private healthMessage?: string | undefined;
  private capabilities: AgentRuntimeCapabilities;
  private simulatedDelayMs: number;
  private forceUnavailable: boolean;
  private forceMaxTurnsExceeded: boolean;
  private forceMalformedResponse: boolean;
  private forceToolError?: { toolName: string; message: string } | undefined;
  private requireApproval: boolean;
  private customHandler?: MockAgentRuntimeOptions['customHandler'] | undefined;
  private readonly startedTime = Date.now();

  constructor(options?: MockAgentRuntimeOptions) {
    this.name = options?.name ?? 'mock-agent-runtime';
    this.version = options?.version ?? '1.0.0-mock';
    this.healthStatus = options?.healthStatus ?? 'HEALTHY';
    this.healthMessage = options?.healthMessage;
    this.simulatedDelayMs = options?.simulatedDelayMs ?? 0;
    this.forceUnavailable = options?.forceUnavailable ?? false;
    this.forceMaxTurnsExceeded = options?.forceMaxTurnsExceeded ?? false;
    this.forceMalformedResponse = options?.forceMalformedResponse ?? false;
    this.forceToolError = options?.forceToolError;
    this.requireApproval = options?.requireApproval ?? false;
    this.customHandler = options?.customHandler;

    this.capabilities = {
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      supportsStreaming: false,
      supportsCancellation: true,
      supportsScheduledExecution: false,
      supportsMediaGeneration: false,
      supportsBrowserAccess: false,
      supportsFileSystemAccess: false,
      maxContextTokens: 32768,
      supportedModels: ['mock-model-v1'],
      ...options?.capabilities,
    };
  }

  getCapabilities(): AgentRuntimeCapabilities {
    return { ...this.capabilities };
  }

  async checkHealth(): Promise<AgentRuntimeHealth> {
    const uptimeSeconds = Math.floor((Date.now() - this.startedTime) / 1000);
    return {
      status: this.forceUnavailable ? 'UNAVAILABLE' : this.healthStatus,
      runtimeName: this.name,
      version: this.version,
      adapterType: 'mock',
      uptimeSeconds,
      lastCheckedAt: new Date().toISOString(),
      ...(this.healthMessage ? { message: this.healthMessage } : {}),
    };
  }

  async execute<TInput = unknown, TOutput = unknown>(
    task: AgentTask<TInput>,
    options?: ExecutionOptions
  ): Promise<AgentExecutionResult<TOutput>> {
    const executionId = `exec_${crypto.randomUUID()}`;
    const startedAt = new Date().toISOString();
    const startTime = Date.now();

    // 1. Check runtime availability
    if (this.forceUnavailable || this.healthStatus === 'UNAVAILABLE') {
      throw new AgentRuntimeUnavailableError(
        'Mock runtime is configured as unavailable',
        task.id,
        executionId
      );
    }

    // 2. Check early cancellation
    if (options?.abortSignal?.aborted) {
      throw new AgentExecutionCancelledError(
        'Execution was aborted prior to start',
        task.id,
        executionId
      );
    }

    // 3. Handle simulated delay with timeout and cancellation support
    if (this.simulatedDelayMs > 0) {
      const timeoutLimit = task.context.timeoutMs ?? Infinity;

      if (this.simulatedDelayMs > timeoutLimit) {
        // Fast-forward wait up to timeout then fail
        await this.sleepWithAbort(timeoutLimit, options?.abortSignal, task.id, executionId);
        throw new AgentExecutionTimeoutError(timeoutLimit, task.id, executionId);
      }

      await this.sleepWithAbort(this.simulatedDelayMs, options?.abortSignal, task.id, executionId);
    }

    // 4. Check simulated max turns exceeded
    if (this.forceMaxTurnsExceeded) {
      const maxTurns = task.context.maxTurns ?? 5;
      throw new AgentMaxTurnsExceededError(maxTurns, task.id, executionId);
    }

    // 5. Check simulated tool error
    if (this.forceToolError) {
      throw new AgentToolExecutionError(
        this.forceToolError.toolName,
        this.forceToolError.message,
        task.id,
        executionId
      );
    }

    // 6. Check simulated malformed response
    if (this.forceMalformedResponse) {
      throw new AgentMalformedResponseError(
        'Simulated malformed response payload',
        task.id,
        executionId
      );
    }

    // 7. Custom handler execution if provided
    if (this.customHandler) {
      const customRes = await this.customHandler(task, executionId);
      const completedAt = new Date().toISOString();
      const durationMs = Date.now() - startTime;

      return {
        taskId: task.id,
        executionId,
        runtimeName: this.name,
        runtimeVersion: this.version,
        status: customRes.status ?? 'SUCCESS',
        output: customRes.output as TOutput | undefined,
        summary: customRes.summary ?? 'Executed via custom mock handler',
        pendingActions: customRes.pendingActions,
        toolExecutions: customRes.toolExecutions,
        metrics: customRes.metrics ?? {
          turnsTaken: 1,
          durationMs,
          toolExecutionsCount: customRes.toolExecutions?.length ?? 0,
        },
        startedAt,
        completedAt,
      };
    }

    // 8. Build tool executions if tools were available in context
    const toolExecutions: AgentToolExecutionEvent[] = [];
    if (task.context.availableTools && task.context.availableTools.length > 0) {
      for (const tool of task.context.availableTools) {
        toolExecutions.push({
          toolCallId: `call_${crypto.randomUUID()}`,
          toolName: tool.name,
          inputPayload: { query: 'mock query' },
          outputPayload: { success: true, count: 1 },
          durationMs: 12,
          status: 'SUCCESS',
        });
      }
    }

    // 9. Handle Human-In-The-Loop (APPROVAL_REQUIRED)
    if (this.requireApproval) {
      const pendingActionPayload = {
        action: 'PUBLISH_CONTENT',
        taskId: task.id,
        content: 'Autonomous marketing draft ready for human sign-off',
      };
      const payloadHash = crypto
        .createHash('sha256')
        .update(JSON.stringify(pendingActionPayload))
        .digest('hex');

      const pendingActions: AgentPendingAction[] = [
        {
          actionType: 'PUBLISH_SOCIAL_POST',
          targetPlatform: 'LINKEDIN',
          payload: pendingActionPayload,
          payloadHash,
          reasoning: 'Draft generation completed; publishing requires human approval boundary',
        },
      ];

      const completedAt = new Date().toISOString();
      const durationMs = Date.now() - startTime;

      return {
        taskId: task.id,
        executionId,
        runtimeName: this.name,
        runtimeVersion: this.version,
        status: 'APPROVAL_REQUIRED',
        summary: 'Agent task reached human approval checkpoint',
        pendingActions,
        toolExecutions: toolExecutions.length > 0 ? toolExecutions : undefined,
        metrics: {
          totalTokensUsed: 450,
          promptTokens: 300,
          completionTokens: 150,
          turnsTaken: 2,
          durationMs,
          toolExecutionsCount: toolExecutions.length,
        },
        startedAt,
        completedAt,
      };
    }

    // 10. Default deterministic successful execution
    const completedAt = new Date().toISOString();
    const durationMs = Date.now() - startTime;

    return {
      taskId: task.id,
      executionId,
      runtimeName: this.name,
      runtimeVersion: this.version,
      status: 'SUCCESS',
      output: {
        taskType: task.taskType,
        result: 'Executed successfully by MockAgentRuntime',
        echoInput: task.input,
      } as unknown as TOutput,
      summary: `Successfully executed task ${task.id} (${task.taskType})`,
      toolExecutions: toolExecutions.length > 0 ? toolExecutions : undefined,
      metrics: {
        totalTokensUsed: 350,
        promptTokens: 250,
        completionTokens: 100,
        turnsTaken: 1,
        durationMs,
        toolExecutionsCount: toolExecutions.length,
      },
      startedAt,
      completedAt,
    };
  }

  private sleepWithAbort(
    ms: number,
    signal?: AbortSignal,
    taskId?: string,
    executionId?: string
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;

      const abortHandler = () => {
        if (timer) clearTimeout(timer);
        reject(new AgentExecutionCancelledError('Execution was cancelled', taskId, executionId));
      };

      if (signal?.aborted) {
        abortHandler();
        return;
      }

      signal?.addEventListener('abort', abortHandler, { once: true });

      timer = setTimeout(() => {
        signal?.removeEventListener('abort', abortHandler);
        resolve();
      }, ms);
    });
  }
}
