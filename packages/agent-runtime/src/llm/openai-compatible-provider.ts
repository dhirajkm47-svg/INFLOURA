import {
  OpenAICompatibleTransport,
  OpenAICompatibleTransportError,
  type OpenAIChatMessage,
  type OpenAIToolDefinition,
} from '@infloura/shared';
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
  LLMContextLimitExceededError,
  LLMProviderError,
} from './types.js';

export interface OpenAICompatibleLLMProviderOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  providerPrefix?: string | undefined;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
  extraHeaders?: Record<string, string> | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Production OpenAI-Compatible LLM Provider
 * Supports OmniRoute and remote OpenAI-compatible AI gateways (e.g. Groq, Gemini OpenAI endpoint)
 * using the shared OpenAICompatibleTransport.
 */
export class OpenAICompatibleLLMProvider implements ILLMProvider {
  public readonly providerName: string;
  public readonly defaultModel: string;
  private readonly transport: OpenAICompatibleTransport;
  private readonly temperature: number;
  private readonly maxTokens?: number | undefined;
  private readonly defaultTimeoutMs: number;

  constructor(options: OpenAICompatibleLLMProviderOptions) {
    this.transport = new OpenAICompatibleTransport({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      model: options.model,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      retryBaseDelayMs: options.retryBaseDelayMs,
      retryMaxDelayMs: options.retryMaxDelayMs,
      extraHeaders: options.extraHeaders,
      fetchFn: options.fetchFn,
    });

    this.defaultModel = this.transport.model;
    const prefix = options.providerPrefix?.trim() || 'openai-compatible';
    this.providerName = `${prefix}-${this.defaultModel}`;
    this.temperature = options.temperature ?? 0.2;
    this.maxTokens = options.maxTokens;
    this.defaultTimeoutMs = options.timeoutMs ?? 60_000;
  }

  public async checkAvailability(): Promise<boolean> {
    const result = await this.transport.checkModelsAvailability();
    return result.available;
  }

  public async generateChatCompletion(
    messages: LLMMessage[],
    options?: LLMCompletionOptions
  ): Promise<LLMResponse> {
    const model = options?.model?.trim() || this.defaultModel;
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const temperature = options?.temperature ?? this.temperature;
    const maxTokens = options?.maxTokens ?? this.maxTokens;

    const openAiMessages: OpenAIChatMessage[] = messages.map((msg) => {
      const mapped: OpenAIChatMessage = {
        role: msg.role,
        content: msg.content ?? '',
      };
      if (msg.name) {
        mapped.name = msg.name;
      }
      if (msg.role === 'tool' && msg.toolCallId) {
        mapped.tool_call_id = msg.toolCallId;
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        mapped.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.function.name,
            arguments: JSON.stringify(tc.function.arguments ?? {}),
          },
        }));
      }
      return mapped;
    });

    const openAiTools: OpenAIToolDefinition[] | undefined =
      options?.tools && options.tools.length > 0
        ? options.tools.map((t) => ({
            type: 'function',
            function: {
              name: t.name,
              description: t.description,
              parameters: t.parametersSchema,
            },
          }))
        : undefined;

    try {
      const data = await this.transport.createChatCompletion(
        {
          model,
          messages: openAiMessages,
          temperature,
          ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
          ...(openAiTools ? { tools: openAiTools } : {}),
          ...(options?.responseFormat ? { response_format: { type: options.responseFormat } } : {}),
          stream: false,
        },
        {
          timeoutMs,
          abortSignal: options?.abortSignal,
        }
      );

      const primaryChoice = data.choices[0];
      if (!primaryChoice || !primaryChoice.message || typeof primaryChoice.message !== 'object') {
        throw new LLMMalformedResponseError(this.providerName, 'Primary choice is missing "message" object.');
      }

      const rawMessage = primaryChoice.message;
      const toolCalls: LLMToolCall[] = [];

      if (rawMessage.tool_calls !== undefined) {
        if (!Array.isArray(rawMessage.tool_calls)) {
          throw new LLMMalformedResponseError(this.providerName, '"tool_calls" field must be an array.');
        }

        for (let i = 0; i < rawMessage.tool_calls.length; i++) {
          const tc = rawMessage.tool_calls[i];
          if (!tc || !tc.function || typeof tc.function.name !== 'string' || tc.function.name.trim().length === 0) {
            throw new LLMMalformedResponseError(
              this.providerName,
              `Tool call at index ${i} is missing a valid function name.`
            );
          }

          let parsedArgs: Record<string, unknown>;
          const rawArgs = tc.function.arguments;
          if (typeof rawArgs === 'string') {
            try {
              const parsed = rawArgs.trim() ? JSON.parse(rawArgs) : {};
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error('Arguments must parse to a JSON object.');
              }
              parsedArgs = parsed as Record<string, unknown>;
            } catch {
              throw new LLMMalformedResponseError(
                this.providerName,
                `Tool call "${tc.function.name}" returned malformed JSON arguments.`
              );
            }
          } else if (typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)) {
            parsedArgs = rawArgs as Record<string, unknown>;
          } else {
            throw new LLMMalformedResponseError(
              this.providerName,
              `Tool call "${tc.function.name}" has unsupported arguments type.`
            );
          }

          toolCalls.push({
            id: tc.id || `call_${Date.now()}_${i}`,
            type: 'function',
            function: {
              name: tc.function.name,
              arguments: parsedArgs,
            },
          });
        }
      }

      const content = typeof rawMessage.content === 'string' ? rawMessage.content : '';
      if (!content && toolCalls.length === 0) {
        throw new LLMMalformedResponseError(
          this.providerName,
          'Gateway returned empty content with no tool_calls.'
        );
      }

      const finishReason = this.mapFinishReason(primaryChoice.finish_reason, toolCalls.length > 0);

      const usage = data.usage
        ? {
            promptTokens: typeof data.usage.prompt_tokens === 'number' ? data.usage.prompt_tokens : 0,
            completionTokens: typeof data.usage.completion_tokens === 'number' ? data.usage.completion_tokens : 0,
            totalTokens: typeof data.usage.total_tokens === 'number' ? data.usage.total_tokens : 0,
          }
        : undefined;

      return {
        message: {
          role: 'assistant',
          content,
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
        },
        finishReason,
        ...(usage ? { usage } : {}),
      };
    } catch (err: unknown) {
      if (err instanceof LLMProviderError) {
        throw err;
      }

      if (err instanceof OpenAICompatibleTransportError) {
        switch (err.errorType) {
          case 'CONTEXT_LIMIT':
            throw new LLMContextLimitExceededError(this.providerName, err.message);
          case 'TIMEOUT':
            throw new LLMTimeoutError(this.providerName, timeoutMs);
          case 'MALFORMED':
            throw new LLMMalformedResponseError(this.providerName, err.message);
          case 'RATE_LIMIT':
          case 'UNAVAILABLE':
            throw new LLMProviderUnavailableError(this.providerName, err.message);
          case 'AUTH':
          case 'VALIDATION':
          case 'CANCELLED':
          case 'HTTP':
          default:
            throw new LLMProviderError(err.message, false, err.statusCode);
        }
      }

      const msg = err instanceof Error ? err.message : String(err);
      throw new LLMProviderError(msg, false);
    }
  }

  private mapFinishReason(
    rawFinishReason: string | null | undefined,
    hasToolCalls: boolean
  ): LLMResponse['finishReason'] {
    if (hasToolCalls || rawFinishReason === 'tool_calls') {
      return 'tool_calls';
    }
    switch (rawFinishReason) {
      case 'stop':
        return 'stop';
      case 'length':
        return 'length';
      case 'content_filter':
        return 'content_filter';
      case 'error':
        return 'error';
      default:
        return 'stop';
    }
  }
}
