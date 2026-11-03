import crypto from 'node:crypto';
import type {
  IToolRegistry,
  IToolExecutor,
  ToolExecutionRequest,
  ToolExecutorOptions,
  ITool,
} from '../interfaces/index.js';
import type {
  ToolExecutionResult,
  ToolContext,
  ToolPendingAction,
} from '../types/index.js';
import {
  ToolNotFoundError,
  ToolUnavailableError,
  ToolPermissionDeniedError,
  ToolInputValidationError,
  ToolOutputValidationError,
  ToolTimeoutError,
  ToolCancelledError,
  ToolExecutionFailedError,
} from '../errors/index.js';

/**
 * Governed Tool Executor implementing strict pre-execution checks and risk evaluation
 */
export class StandardToolExecutor implements IToolExecutor {
  private readonly defaultTimeoutMs: number;

  constructor(
    private readonly registry: IToolRegistry,
    options?: ToolExecutorOptions
  ) {
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 30000;
  }

  async execute<TInput = unknown, TOutput = unknown>(
    request: ToolExecutionRequest<TInput>
  ): Promise<ToolExecutionResult<TOutput>> {
    const startedAt = new Date().toISOString();
    const startTime = Date.now();
    const executionId = request.context.executionId || `exec_${crypto.randomUUID()}`;
    const taskId = request.context.taskId;
    const correlationId = request.context.correlationId;

    try {
      // 1. Resolve Tool from Registry
      const tool = this.registry.get(request.toolName) as ITool<TInput, TOutput> | undefined;
      if (!tool) {
        throw new ToolNotFoundError(request.toolName, executionId);
      }

      // 2. Verify Availability
      const availability = await tool.checkAvailability();
      if (availability !== 'AVAILABLE') {
        throw new ToolUnavailableError(
          tool.name,
          `Tool '${tool.name}' is currently ${availability.toLowerCase()}`,
          executionId
        );
      }

      // 3. Verify Required Permissions / Scopes
      if (tool.requiredScopes.length > 0) {
        const identityScopes = request.context.identity?.scopes ?? [];
        const isSuperAdmin = identityScopes.includes('*');

        if (!isSuperAdmin) {
          const missingScopes = tool.requiredScopes.filter(
            (scope) => !identityScopes.includes(scope)
          );

          if (missingScopes.length > 0) {
            throw new ToolPermissionDeniedError(tool.name, missingScopes, executionId);
          }
        }
      }

      // 4. Validate Input with Zod Schema
      const inputValidation = tool.inputSchema.safeParse(request.input);
      if (!inputValidation.success) {
        throw new ToolInputValidationError(
          tool.name,
          inputValidation.error.issues,
          executionId
        );
      }
      const validatedInput = inputValidation.data;

      // 5. Evaluate Risk & Approval Gate (CRITICAL: MUST happen BEFORE tool.execute())
      if (tool.requiresApproval || tool.riskLevel === 'EXTERNAL_ACTION') {
        const payloadObject =
          typeof validatedInput === 'object' && validatedInput !== null
            ? (validatedInput as Record<string, unknown>)
            : { input: validatedInput };

        const payloadHash = crypto
          .createHash('sha256')
          .update(JSON.stringify(payloadObject))
          .digest('hex');

        const pendingAction: ToolPendingAction = {
          actionType: tool.name,
          payload: payloadObject,
          payloadHash,
          reasoning: `Tool '${tool.name}' with risk '${tool.riskLevel}' requires human approval prior to execution`,
        };

        const completedAt = new Date().toISOString();
        const durationMs = Date.now() - startTime;

        return {
          toolName: tool.name,
          toolVersion: tool.version,
          executionId,
          taskId,
          correlationId,
          status: 'APPROVAL_REQUIRED',
          pendingAction,
          metrics: {
            durationMs,
          },
          startedAt,
          completedAt,
        };
      }

      // 6. Establish Timeout & Cancellation Handling
      const timeoutMs = request.context.timeoutMs ?? this.defaultTimeoutMs;
      const rawOutput = await this.runWithTimeoutAndCancellation(
        tool,
        validatedInput,
        request.context,
        timeoutMs,
        executionId
      );

      // 7. Validate Output if outputSchema is defined
      let validatedOutput: unknown = rawOutput;
      if (tool.outputSchema) {
        const outputValidation = tool.outputSchema.safeParse(rawOutput);
        if (!outputValidation.success) {
          throw new ToolOutputValidationError(
            tool.name,
            outputValidation.error.issues,
            executionId
          );
        }
        validatedOutput = outputValidation.data;
      }

      // 8. Return Structured Successful Result
      const completedAt = new Date().toISOString();
      const durationMs = Date.now() - startTime;

      return {
        toolName: tool.name,
        toolVersion: tool.version,
        executionId,
        taskId,
        correlationId,
        status: 'SUCCEEDED',
        output: validatedOutput as TOutput,
        metrics: {
          durationMs,
        },
        startedAt,
        completedAt,
      };
    } catch (error: unknown) {
      const completedAt = new Date().toISOString();
      const durationMs = Date.now() - startTime;

      if (error instanceof ToolCancelledError) {
        return {
          toolName: request.toolName,
          toolVersion: 'unknown',
          executionId,
          taskId,
          correlationId,
          status: 'CANCELLED',
          errorCode: error.code,
          errorMessage: error.message,
          metrics: { durationMs },
          startedAt,
          completedAt,
        };
      }

      if (error instanceof ToolTimeoutError) {
        return {
          toolName: request.toolName,
          toolVersion: 'unknown',
          executionId,
          taskId,
          correlationId,
          status: 'TIMEOUT',
          errorCode: error.code,
          errorMessage: error.message,
          metrics: { durationMs },
          startedAt,
          completedAt,
        };
      }

      if (
        error instanceof ToolNotFoundError ||
        error instanceof ToolUnavailableError ||
        error instanceof ToolPermissionDeniedError ||
        error instanceof ToolInputValidationError ||
        error instanceof ToolOutputValidationError ||
        error instanceof ToolExecutionFailedError
      ) {
        return {
          toolName: request.toolName,
          toolVersion: 'unknown',
          executionId,
          taskId,
          correlationId,
          status: 'FAILED',
          errorCode: error.code,
          errorMessage: error.message,
          metrics: { durationMs },
          startedAt,
          completedAt,
        };
      }

      // Fallback unexpected error
      const rawMessage = error instanceof Error ? error.message : 'Unknown execution failure';
      const safeMessage = `Tool execution failed: ${rawMessage}`;

      return {
        toolName: request.toolName,
        toolVersion: 'unknown',
        executionId,
        taskId,
        correlationId,
        status: 'FAILED',
        errorCode: 'TOOL_EXECUTION_FAILED',
        errorMessage: safeMessage,
        metrics: { durationMs },
        startedAt,
        completedAt,
      };
    }
  }

  private async runWithTimeoutAndCancellation<TInput, TOutput>(
    tool: ITool<TInput, TOutput>,
    input: TInput,
    context: ToolContext,
    timeoutMs: number,
    executionId: string
  ): Promise<TOutput> {
    if (context.abortSignal?.aborted) {
      throw new ToolCancelledError(tool.name, 'Tool execution was cancelled before invocation', executionId);
    }

    return new Promise<TOutput>((resolve, reject) => {
      let isSettled = false;
      let timer: NodeJS.Timeout | undefined;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (context.abortSignal && abortListener) {
          context.abortSignal.removeEventListener('abort', abortListener);
        }
      };

      const abortListener = () => {
        if (!isSettled) {
          isSettled = true;
          cleanup();
          reject(new ToolCancelledError(tool.name, 'Tool execution was cancelled', executionId));
        }
      };

      if (context.abortSignal) {
        context.abortSignal.addEventListener('abort', abortListener, { once: true });
      }

      timer = setTimeout(() => {
        if (!isSettled) {
          isSettled = true;
          cleanup();
          reject(new ToolTimeoutError(tool.name, timeoutMs, executionId));
        }
      }, timeoutMs);

      // Execute tool
      tool
        .execute(input, context)
        .then((result) => {
          if (!isSettled) {
            isSettled = true;
            cleanup();
            resolve(result);
          }
        })
        .catch((err) => {
          if (!isSettled) {
            isSettled = true;
            cleanup();
            const msg = err instanceof Error ? err.message : String(err);
            reject(new ToolExecutionFailedError(tool.name, msg, executionId, err));
          }
        });
    });
  }
}
