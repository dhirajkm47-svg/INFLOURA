import type { AgentToolDefinition } from '../types/task.types.js';

export type LLMMessageRole = 'system' | 'user' | 'assistant' | 'tool';

/**
 * Governed Tool Call specification emitted by LLMs
 */
export interface LLMToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: Record<string, unknown>;
  };
}

/**
 * Structured tool execution result fed back into the LLM context
 */
export interface LLMToolResult {
  toolCallId: string;
  toolName: string;
  content: string | Record<string, unknown>;
  isError?: boolean;
}

/**
 * Normalized chat message representation
 */
export interface LLMMessage {
  role: LLMMessageRole;
  content: string;
  name?: string | undefined;
  toolCalls?: LLMToolCall[] | undefined;
  toolCallId?: string | undefined;
}

/**
 * Options passed to the underlying LLM provider
 */
export interface LLMCompletionOptions {
  model?: string | undefined;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  timeoutMs?: number | undefined;
  abortSignal?: AbortSignal | undefined;
  tools?: AgentToolDefinition[] | undefined;
  responseFormat?: 'text' | 'json_object' | undefined;
}

/**
 * Token usage telemetry
 */
export interface LLMUsageMetrics {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/**
 * Normalized response envelope from LLM providers
 */
export interface LLMResponse {
  message: LLMMessage;
  finishReason: 'stop' | 'tool_calls' | 'length' | 'content_filter' | 'error';
  usage?: LLMUsageMetrics | undefined;
  rawPayload?: Record<string, unknown> | undefined;
}

/**
 * Provider-Neutral LLM Interface
 * The ReAct Agent Brain depends exclusively on this abstraction.
 */
export interface ILLMProvider {
  /**
   * Unique name of the provider (e.g. 'ollama', 'mock-llm', 'anthropic-adapter')
   */
  readonly providerName: string;

  /**
   * Default model identifier
   */
  readonly defaultModel: string;

  /**
   * Checks if the LLM backend is accessible and ready
   */
  checkAvailability(): Promise<boolean>;

  /**
   * Generates a chat completion given a message history and execution options
   */
  generateChatCompletion(
    messages: LLMMessage[],
    options?: LLMCompletionOptions
  ): Promise<LLMResponse>;
}

// ----------------------------------------------------
// Typed Provider Errors
// ----------------------------------------------------

export class LLMProviderError extends Error {
  public readonly isRetryable: boolean;
  public readonly statusCode?: number | undefined;

  constructor(message: string, isRetryable = false, statusCode?: number) {
    super(message);
    this.name = 'LLMProviderError';
    this.isRetryable = isRetryable;
    this.statusCode = statusCode;
  }
}

export class LLMProviderUnavailableError extends LLMProviderError {
  constructor(providerName: string, reason?: string) {
    super(`LLM Provider "${providerName}" is unavailable or unreachable. ${reason || ''}`, true, 503);
    this.name = 'LLMProviderUnavailableError';
  }
}

export class LLMTimeoutError extends LLMProviderError {
  constructor(providerName: string, timeoutMs: number) {
    super(`LLM Provider "${providerName}" timed out after ${timeoutMs}ms.`, true, 504);
    this.name = 'LLMTimeoutError';
  }
}

export class LLMMalformedResponseError extends LLMProviderError {
  constructor(providerName: string, reason: string) {
    super(`LLM Provider "${providerName}" returned a malformed response: ${reason}`, false, 422);
    this.name = 'LLMMalformedResponseError';
  }
}

export class LLMContextLimitExceededError extends LLMProviderError {
  constructor(providerName: string, message: string) {
    super(`LLM Provider "${providerName}" context limit exceeded: ${message}`, false, 400);
    this.name = 'LLMContextLimitExceededError';
  }
}
