import type {
  ILLMProvider,
  LLMMessage,
  LLMCompletionOptions,
  LLMResponse,
  LLMToolCall,
} from './types.js';
import {
  LLMProviderUnavailableError,
  LLMTimeoutError,
  LLMMalformedResponseError,
} from './types.js';

export interface MockLLMProviderOptions {
  providerName?: string | undefined;
  defaultModel?: string | undefined;
  isAvailable?: boolean | undefined;
  simulatedDelayMs?: number | undefined;
  forceUnavailable?: boolean | undefined;
  forceTimeout?: boolean | undefined;
  forceMalformed?: boolean | undefined;
  programmedToolCalls?: LLMToolCall[] | undefined;
  programmedFinalAnswer?: string | Record<string, unknown> | undefined;
  customHandler?: (
    messages: LLMMessage[],
    options?: LLMCompletionOptions
  ) => Promise<LLMResponse> | LLMResponse;
}

/**
 * Deterministic In-Memory Mock LLM Provider for Unit Testing
 */
export class MockLLMProvider implements ILLMProvider {
  public readonly providerName: string;
  public readonly defaultModel: string;
  private isAvailable: boolean;
  private simulatedDelayMs: number;
  private forceUnavailable: boolean;
  private forceTimeout: boolean;
  private forceMalformed: boolean;
  private programmedToolCalls?: LLMToolCall[] | undefined;
  private programmedFinalAnswer?: string | Record<string, unknown> | undefined;
  private customHandler?: MockLLMProviderOptions['customHandler'] | undefined;
  public invocationHistory: { messages: LLMMessage[]; options?: LLMCompletionOptions | undefined }[] = [];

  constructor(options?: MockLLMProviderOptions) {
    this.providerName = options?.providerName ?? 'mock-llm-provider';
    this.defaultModel = options?.defaultModel ?? 'mock-model-v1';
    this.isAvailable = options?.isAvailable ?? true;
    this.simulatedDelayMs = options?.simulatedDelayMs ?? 0;
    this.forceUnavailable = options?.forceUnavailable ?? false;
    this.forceTimeout = options?.forceTimeout ?? false;
    this.forceMalformed = options?.forceMalformed ?? false;
    this.programmedToolCalls = options?.programmedToolCalls;
    this.programmedFinalAnswer = options?.programmedFinalAnswer;
    this.customHandler = options?.customHandler;
  }

  public setProgrammedResponse(
    toolCalls?: LLMToolCall[],
    finalAnswer?: string | Record<string, unknown>
  ): void {
    this.programmedToolCalls = toolCalls;
    this.programmedFinalAnswer = finalAnswer;
  }

  public setAvailability(available: boolean): void {
    this.isAvailable = available;
    this.forceUnavailable = !available;
  }

  public async checkAvailability(): Promise<boolean> {
    return this.isAvailable && !this.forceUnavailable;
  }

  public async generateChatCompletion(
    messages: LLMMessage[],
    options?: LLMCompletionOptions
  ): Promise<LLMResponse> {
    this.invocationHistory.push({ messages, options });

    if (this.forceUnavailable || !this.isAvailable) {
      throw new LLMProviderUnavailableError(this.providerName, 'Server offline or uninitialized');
    }

    if (this.forceTimeout) {
      throw new LLMTimeoutError(this.providerName, options?.timeoutMs ?? 30000);
    }

    if (options?.abortSignal?.aborted) {
      const error = new Error('Operation aborted');
      error.name = 'AbortError';
      throw error;
    }

    if (this.simulatedDelayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, this.simulatedDelayMs);
        if (options?.abortSignal) {
          options.abortSignal.addEventListener('abort', () => {
            clearTimeout(timer);
            const error = new Error('Operation aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }
      });
    }

    if (this.forceMalformed) {
      throw new LLMMalformedResponseError(this.providerName, 'Invalid JSON formatting');
    }

    // If explicit programmed tool calls exist, emit them first
    if (this.programmedToolCalls && this.programmedToolCalls.length > 0) {
      const calls = this.programmedToolCalls;
      // Clear tool calls so next turn produces final answer if configured
      this.programmedToolCalls = undefined;
      return {
        message: {
          role: 'assistant',
          content: 'I will analyze the research by calling the appropriate tool.',
          toolCalls: calls,
        },
        finishReason: 'tool_calls',
        usage: {
          promptTokens: 150,
          completionTokens: 40,
          totalTokens: 190,
        },
      };
    }

    if (this.customHandler) {
      return this.customHandler(messages, options);
    }

    // Default mock behavior
    const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user' || m.role === 'tool');
    const contentText = lastUserMessage?.content || '';

    // Otherwise emit final answer
    let finalPayload: string;
    if (this.programmedFinalAnswer) {
      finalPayload =
        typeof this.programmedFinalAnswer === 'string'
          ? this.programmedFinalAnswer
          : JSON.stringify(this.programmedFinalAnswer);
    } else {
      finalPayload = JSON.stringify({
        decisionType: 'FINAL_ANSWER',
        reasoning: 'Synthesized all available observations and verified evidence.',
        summary: 'Synthesized reasoning and decision.',
        content: `Deterministic response to: ${contentText.substring(0, 50)}`,
        evidenceReferences: [],
        confidenceScore: 0.95,
      });
    }

    return {
      message: {
        role: 'assistant',
        content: finalPayload,
      },
      finishReason: 'stop',
      usage: {
        promptTokens: 120,
        completionTokens: 60,
        totalTokens: 180,
      },
    };
  }
}
