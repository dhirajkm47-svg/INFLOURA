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
import type { IToolRegistry, IToolExecutor, ToolContext, ITool } from '@infloura/tools';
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
import {
  SkillMissingRequiredToolError,
  SkillUnknownDeclaredToolError,
  SkillInaccessibleDeclaredToolError,
  SkillUnauthorizedToolError,
  type MarketingSkillEngine,
} from '../skills/index.js';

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
  skillEngine?: MarketingSkillEngine | undefined;
}

/**
 * Governed ReAct Agent Runtime
 * Executes bounded iterative reasoning through an ILLMProvider and authoritative StandardToolExecutor.
 */
export class GovernedReActAgentRuntime implements IAgentRuntime {
  public readonly name: string;
  public readonly version: string;
  private readonly toolBridge: ToolBridge;
  private readonly toolRegistry: IToolRegistry;
  private readonly defaultMaxTurns: number;
  private readonly defaultTimeoutMs: number;
  private readonly verifiedFacts?: GovernedReActRuntimeOptions['verifiedFacts'] | undefined;
  private readonly governedLearnings?: string[] | undefined;
  private skillEngine?: MarketingSkillEngine | undefined;
  private readonly startedTime = Date.now();

  constructor(
    private readonly llmProvider: ILLMProvider,
    toolRegistry: IToolRegistry,
    toolExecutor: IToolExecutor,
    options?: GovernedReActRuntimeOptions
  ) {
    this.name = options?.name ?? `react-agent-runtime-${llmProvider.providerName}`;
    this.version = options?.version ?? '1.0.0-governed';
    this.toolRegistry = toolRegistry;
    this.toolBridge = new ToolBridge(toolRegistry, toolExecutor);
    this.defaultMaxTurns = options?.defaultMaxTurns ?? 5;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 60000;
    this.verifiedFacts = options?.verifiedFacts;
    this.governedLearnings = options?.governedLearnings;
    this.skillEngine = options?.skillEngine;
  }

  /**
   * Atomically updates the active MarketingSkillEngine snapshot for subsequent task executions.
   */
  public updateSkillEngine(engine: MarketingSkillEngine): void {
    this.skillEngine = engine;
  }

  /**
   * Returns the currently active MarketingSkillEngine snapshot, if any.
   */
  public getSkillEngine(): MarketingSkillEngine | undefined {
    return this.skillEngine;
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
    // Capture the engine snapshot reference once at the start of execution
    const activeSkillEngine = this.skillEngine;
    const selectedSkills = activeSkillEngine ? activeSkillEngine.getSkillsForTask(task) : undefined;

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

    // Build Context & Message History using the captured skills snapshot
    const messages: LLMMessage[] = ReActContextBuilder.buildInitialMessages(task, {
      verifiedFacts: this.verifiedFacts,
      governedLearnings: this.governedLearnings,
      skills: selectedSkills,
    });

    const allowedScopes = (task.context.metadata?.scopes as string[]) || ['*'];
    const isSuperAdmin = allowedScopes.includes('*');
    const isToolScopePermitted = (tool: ITool): boolean => {
      if (isSuperAdmin) return true;
      if (tool.requiredScopes.length === 0) return true;
      return tool.requiredScopes.some((scope) => allowedScopes.includes(scope));
    };

    // Pre-flight Validation of declared skill tools against registry and caller scopes
    if (selectedSkills && selectedSkills.length > 0) {
      for (const skill of selectedSkills) {
        // Pre-flight 1: requiredTools validation (deterministic priority)
        if (skill.metadata.requiredTools && skill.metadata.requiredTools.length > 0) {
          const missingRequired: string[] = [];
          for (const reqToolName of skill.metadata.requiredTools) {
            if (!this.toolRegistry.has(reqToolName)) {
              missingRequired.push(reqToolName);
              continue;
            }
            const tool = this.toolRegistry.get(reqToolName)!;
            if (!isToolScopePermitted(tool)) {
              missingRequired.push(reqToolName);
            }
          }
          if (missingRequired.length > 0) {
            const availableTools = this.toolRegistry
              .list()
              .filter((t) => isToolScopePermitted(t))
              .map((t) => t.name);
            throw new SkillMissingRequiredToolError(
              skill.metadata.id,
              missingRequired,
              availableTools
            );
          }
        }

        // Pre-flight 2: allowedTools validation
        if (skill.metadata.allowedTools && skill.metadata.allowedTools.length > 0) {
          for (const toolName of skill.metadata.allowedTools) {
            if (!this.toolRegistry.has(toolName)) {
              const availableTools = this.toolRegistry.list().map((t) => t.name);
              throw new SkillUnknownDeclaredToolError(
                skill.metadata.id,
                toolName,
                availableTools
              );
            }
            const tool = this.toolRegistry.get(toolName)!;
            if (!isToolScopePermitted(tool)) {
              throw new SkillInaccessibleDeclaredToolError(
                skill.metadata.id,
                toolName,
                tool.requiredScopes,
                allowedScopes
              );
            }
          }
        }
      }
    }

    // Compute Effective Skill-to-Tool Authorization Policy
    let effectiveAllowedTools: Set<string> | null = null;
    if (selectedSkills && selectedSkills.length > 0) {
      const constrainedSkills = selectedSkills.filter(
        (s) => s.metadata.allowedTools !== undefined
      );

      if (constrainedSkills.length > 0) {
        // Dominant Constrained Union: union of all declared allowlists
        const unionSet = new Set<string>();
        for (const cs of constrainedSkills) {
          for (const toolName of cs.metadata.allowedTools!) {
            unionSet.add(toolName);
          }
        }
        effectiveAllowedTools = unionSet;

        const unconstrainedCount = selectedSkills.length - constrainedSkills.length;
        if (unconstrainedCount > 0) {
          console.warn(
            `[GovernedReActRuntime] Active skills contain mixed authorization policies (${constrainedSkills.length} constrained, ${unconstrainedCount} unconstrained). Enforcing dominant constrained union [${Array.from(unionSet).join(', ')}].`
          );
        }
      }
    }

    let toolDefinitions = this.toolBridge.getSanitizedToolDefinitions(allowedScopes);
    if (effectiveAllowedTools !== null) {
      toolDefinitions = toolDefinitions.filter((def) => effectiveAllowedTools!.has(def.name));
    }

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
            // Skill-to-Tool Runtime Authorization Enforcement
            if (effectiveAllowedTools !== null && !effectiveAllowedTools.has(call.function.name)) {
              const sanitizedInputPayload: Record<string, unknown> = {
                _redacted: true,
                argumentKeys: Object.keys(call.function.arguments || {}),
              };

              const activeSkillIds = selectedSkills?.map((s) => s.metadata.id) ?? [];
              const unauthorizedErr = new SkillUnauthorizedToolError(
                call.function.name,
                Array.from(effectiveAllowedTools),
                activeSkillIds[0]
              );
              const unauthorizedMsg = unauthorizedErr.message;

              console.warn(
                `[SECURITY_AUDIT] Unauthorized tool invocation intercepted: tool="${call.function.name}", taskId="${task.id}", activeSkills=[${activeSkillIds.join(', ')}]`
              );

              executedToolEvents.push({
                toolCallId: call.id,
                toolName: call.function.name,
                inputPayload: sanitizedInputPayload,
                durationMs: 0,
                status: 'ERROR',
                errorMessage: unauthorizedMsg,
              });

              messages.push({
                role: 'tool',
                toolCallId: call.id,
                name: call.function.name,
                content: JSON.stringify({
                  status: 'UNAUTHORIZED_TOOL',
                  error: `Tool "${call.function.name}" is not permitted under active skill policy. Permitted tools: [${Array.from(effectiveAllowedTools).join(', ')}]`,
                }),
              });

              continue;
            }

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
