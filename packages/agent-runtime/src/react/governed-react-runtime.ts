import crypto from 'node:crypto';
import type { IAgentRuntime, ExecutionOptions } from '../interfaces/runtime.interface.js';
import type {
  AgentTask,
  AgentExecutionResult,
  AgentRuntimeCapabilities,
  AgentRuntimeHealth,
  AgentToolExecutionEvent,
  AgentPendingAction,
} from '../types/index.js';
import type { ILLMProvider, LLMMessage } from '../llm/types.js';
import type { IToolRegistry, IToolExecutor, ToolContext } from '@infloura/tools';
import { ToolBridge } from './tool-bridge.js';
import { ReActContextBuilder } from './context-builder.js';
import {
  AgentStructuredResponseSchema,
  type AgentStructuredResponse,
} from './schemas.js';
import {
  AgentRuntimeUnavailableError,
  AgentExecutionTimeoutError,
  AgentExecutionCancelledError,
  AgentMalformedResponseError,
  AgentMaxTurnsExceededError,
} from '../errors/index.js';

export interface GovernedReActRuntimeOptions {
  name?: string | undefined;
  version?: string | undefined;
  defaultMaxTurns?: number | undefined;
  defaultTimeoutMs?: number | undefined;
  verifiedFacts?: Array<{
    factId: string;
    featureName: string;
    verifiedCapability: string;
    verifiedLimitation?: string | undefined;
    complianceRule: string;
  }> | undefined;
  governedLearnings?: string[] | undefined;
}

/**
 * Governed ReAct Agent Runtime
 * Executes bounded iterative reasoning through an ILLMProvider and authoritative StandardToolExecutor.
 */
export class GovernedReActAgentRuntime implements IAgentRuntime {
  public readonly name: string;
  public readonly version: string;
  private readonly toolBridge: ToolBridge;
  private readonly defaultMaxTurns: number;
  private readonly defaultTimeoutMs: number;
  private readonly verifiedFacts?: GovernedReActRuntimeOptions['verifiedFacts'] | undefined;
  private readonly governedLearnings?: string[] | undefined;
  private readonly startedTime = Date.now();

  constructor(
    private readonly llmProvider: ILLMProvider,
    toolRegistry: IToolRegistry,
    toolExecutor: IToolExecutor,
    options?: GovernedReActRuntimeOptions
  ) {
    this.name = options?.name ?? `react-agent-runtime-${llmProvider.providerName}`;
    this.version = options?.version ?? '1.0.0-governed';
    this.toolBridge = new ToolBridge(toolRegistry, toolExecutor);
    this.defaultMaxTurns = options?.defaultMaxTurns ?? 5;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 60000;
    this.verifiedFacts = options?.verifiedFacts;
    this.governedLearnings = options?.governedLearnings;
  }

  public getCapabilities(): AgentRuntimeCapabilities {
    return {
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      supportsStreaming: false,
      supportsCancellation: true,
      supportsScheduledExecution: true,
      supportsMediaGeneration: false,
      supportsBrowserAccess: false,
      supportsFileSystemAccess: false,
      maxContextTokens: 32768,
      supportedModels: [this.llmProvider.defaultModel],
    };
  }

  public async checkHealth(): Promise<AgentRuntimeHealth> {
    const isAvailable = await this.llmProvider.checkAvailability();
    const uptimeSeconds = Math.floor((Date.now() - this.startedTime) / 1000);

    return {
      status: isAvailable ? 'HEALTHY' : 'UNAVAILABLE',
      runtimeName: this.name,
      version: this.version,
      adapterType: `react-${this.llmProvider.providerName}`,
      uptimeSeconds,
      lastCheckedAt: new Date().toISOString(),
      ...(isAvailable ? {} : { message: `LLM backend "${this.llmProvider.providerName}" is unreachable.` }),
    };
  }

  public async execute<TInput = unknown, TOutput = unknown>(
    task: AgentTask<TInput>,
    options?: ExecutionOptions
  ): Promise<AgentExecutionResult<TOutput>> {
    const startedAt = new Date().toISOString();
    const startTimeMs = Date.now();
    const executionId = `exec_${crypto.randomUUID()}`;
    const maxTurns = task.context.maxTurns || this.defaultMaxTurns;
    const timeoutMs = task.context.timeoutMs || this.defaultTimeoutMs;

    // Check availability first
    const isReady = await this.llmProvider.checkAvailability();
    if (!isReady) {
      throw new AgentRuntimeUnavailableError(
        `LLM Provider "${this.llmProvider.providerName}" is offline or unreachable.`
      );
    }

    // Cancellation check
    if (options?.abortSignal?.aborted) {
      throw new AgentExecutionCancelledError('Task execution cancelled before starting.', executionId);
    }

    const abortController = new AbortController();
    const timeoutTimer = setTimeout(() => {
      abortController.abort();
    }, timeoutMs);

    if (options?.abortSignal) {
      options.abortSignal.addEventListener('abort', () => abortController.abort());
    }

    // Build Context & Message History
    const messages: LLMMessage[] = ReActContextBuilder.buildInitialMessages(task, {
      verifiedFacts: this.verifiedFacts,
      governedLearnings: this.governedLearnings,
    });

    const allowedScopes = (task.context.metadata?.scopes as string[]) || ['*'];
    const toolDefinitions = this.toolBridge.getSanitizedToolDefinitions(allowedScopes);

    const executedToolEvents: AgentToolExecutionEvent[] = [];
    const pendingActions: AgentPendingAction[] = [];
    const executedToolCallSignatures = new Set<string>();

    let turnsTaken = 0;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let finalResultOutput: TOutput | undefined;
    let finalSummary = 'Agent reasoning completed.';

    try {
      while (turnsTaken < maxTurns) {
        if (abortController.signal.aborted) {
          if (options?.abortSignal?.aborted) {
            throw new AgentExecutionCancelledError('Execution cancelled by caller signal.', task.id, executionId);
          }
          throw new AgentExecutionTimeoutError(timeoutMs, task.id, executionId);
        }

        turnsTaken++;

        // 1. Invoke Governed LLM Provider
        const completion = await this.llmProvider.generateChatCompletion(messages, {
          timeoutMs,
          abortSignal: abortController.signal,
          tools: toolDefinitions,
          temperature: task.context.temperature ?? 0.2,
        });

        if (completion.usage) {
          totalPromptTokens += completion.usage.promptTokens;
          totalCompletionTokens += completion.usage.completionTokens;
        }

        const assistantMsg = completion.message;
        messages.push(assistantMsg);

        // 2. Case A: Model issued Tool Calls
        if (assistantMsg.toolCalls && assistantMsg.toolCalls.length > 0) {
          let hitApprovalGate = false;

          for (const call of assistantMsg.toolCalls) {
            const toolCallSignature = `${call.function.name}:${JSON.stringify(call.function.arguments)}`;

            // Duplicate Tool Call Protection within same execution
            if (executedToolCallSignatures.has(toolCallSignature)) {
              messages.push({
                role: 'tool',
                toolCallId: call.id,
                name: call.function.name,
                content: JSON.stringify({
                  error: `Duplicate identical tool call detected for "${call.function.name}". Avoid redundant invocations.`,
                }),
              });
              continue;
            }
            executedToolCallSignatures.add(toolCallSignature);

            const toolStartTime = Date.now();
            const toolContext: ToolContext = {
              executionId: `tool_exec_${crypto.randomUUID()}`,
              taskId: task.id,
              correlationId: task.context.traceId,
              abortSignal: abortController.signal,
              identity: {
                subject: task.context.sessionId,
                scopes: allowedScopes,
              },
            };

            const { result, formattedOutput } = await this.toolBridge.executeTool({
              toolName: call.function.name,
              arguments: call.function.arguments,
              toolContext,
            });

            const toolDurationMs = Date.now() - toolStartTime;

            executedToolEvents.push({
              toolCallId: call.id,
              toolName: call.function.name,
              inputPayload: call.function.arguments,
              outputPayload: typeof result.output === 'object' && result.output !== null ? (result.output as Record<string, unknown>) : undefined,
              durationMs: toolDurationMs,
              status: result.status === 'SUCCEEDED' ? 'SUCCESS' : 'ERROR',
              errorMessage: result.errorMessage,
            });

            // Handle HITL Boundary (APPROVAL_REQUIRED)
            if (result.status === 'APPROVAL_REQUIRED' && result.pendingAction) {
              pendingActions.push({
                actionType: result.pendingAction.actionType,
                targetPlatform: (call.function.arguments?.channel as string) || 'UNKNOWN',
                payload: result.pendingAction.payload,
                payloadHash: result.pendingAction.payloadHash,
                reasoning: result.pendingAction.reasoning,
              });

              hitApprovalGate = true;
              break;
            }

            // Feed tool result back to LLM context
            messages.push({
              role: 'tool',
              toolCallId: call.id,
              name: call.function.name,
              content: formattedOutput,
            });
          }

          if (hitApprovalGate) {
            clearTimeout(timeoutTimer);
            return {
              taskId: task.id,
              executionId,
              runtimeName: this.name,
              runtimeVersion: this.version,
              status: 'APPROVAL_REQUIRED',
              output: undefined,
              summary: 'Execution paused. Human operator approval is required to proceed with external marketing action.',
              pendingActions,
              toolExecutions: executedToolEvents,
              metrics: {
                totalTokensUsed: totalPromptTokens + totalCompletionTokens,
                promptTokens: totalPromptTokens,
                completionTokens: totalCompletionTokens,
                turnsTaken,
                durationMs: Date.now() - startTimeMs,
                toolExecutionsCount: executedToolEvents.length,
              },
              startedAt,
              completedAt: new Date().toISOString(),
            };
          }

          continue; // Proceed to next reasoning turn with tool results
        }

        // 3. Case B: Model produced structured textual response / decision
        let rawContent = assistantMsg.content.trim();
        // Extract JSON if wrapped in markdown code blocks
        if (rawContent.startsWith('```json')) {
          rawContent = rawContent.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
        } else if (rawContent.startsWith('```')) {
          rawContent = rawContent.replace(/^```\s*/, '').replace(/\s*```$/, '');
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawContent);
        } catch {
          // If non-JSON text was produced, construct fallback FINAL_ANSWER
          parsedJson = {
            decisionType: 'FINAL_ANSWER',
            reasoning: 'Synthesized response from task input and context.',
            summary: rawContent.substring(0, 120),
            content: rawContent,
            evidenceReferences: [],
            confidenceScore: 0.9,
          };
        }

        const validation = AgentStructuredResponseSchema.safeParse(parsedJson);
        if (!validation.success) {
          throw new AgentMalformedResponseError(
            `Agent response failed structured schema validation: ${validation.error.message}`,
            executionId
          );
        }

        const decision: AgentStructuredResponse = validation.data;

        if (decision.decisionType === 'FINAL_ANSWER') {
          finalResultOutput = decision.content as TOutput;
          finalSummary = decision.summary;
          break;
        } else if (decision.decisionType === 'NEED_MORE_INFORMATION') {
          finalResultOutput = { missingInformation: decision.missingInformation, reasoning: decision.reasoning } as TOutput;
          finalSummary = `Agent requires additional information: ${decision.missingInformation.join(', ')}`;
          break;
        }
      }

      clearTimeout(timeoutTimer);

      if (turnsTaken >= maxTurns && !finalResultOutput) {
        throw new AgentMaxTurnsExceededError(
          maxTurns,
          task.id,
          executionId
        );
      }

      return {
        taskId: task.id,
        executionId,
        runtimeName: this.name,
        runtimeVersion: this.version,
        status: 'SUCCESS',
        output: finalResultOutput,
        summary: finalSummary,
        pendingActions: undefined,
        toolExecutions: executedToolEvents,
        metrics: {
          totalTokensUsed: totalPromptTokens + totalCompletionTokens,
          promptTokens: totalPromptTokens,
          completionTokens: totalCompletionTokens,
          turnsTaken,
          durationMs: Date.now() - startTimeMs,
          toolExecutionsCount: executedToolEvents.length,
        },
        startedAt,
        completedAt: new Date().toISOString(),
      };
    } catch (err: unknown) {
      clearTimeout(timeoutTimer);

      if (
        err instanceof AgentRuntimeUnavailableError ||
        err instanceof AgentExecutionTimeoutError ||
        err instanceof AgentExecutionCancelledError ||
        err instanceof AgentMalformedResponseError ||
        err instanceof AgentMaxTurnsExceededError
      ) {
        throw err;
      }

      if (err instanceof Error && err.name === 'AbortError') {
        if (options?.abortSignal?.aborted) {
          throw new AgentExecutionCancelledError('Execution cancelled by caller signal.', task.id, executionId);
        }
        throw new AgentExecutionTimeoutError(timeoutMs, task.id, executionId);
      }

      throw err;
    }
  }
}
