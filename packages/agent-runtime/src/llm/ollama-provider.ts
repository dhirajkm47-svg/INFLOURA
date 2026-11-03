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
  LLMProviderError,
} from './types.js';

export interface OllamaLLMProviderOptions {
  baseUrl?: string | undefined;
  model: string;
  temperature?: number | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

interface OllamaChatMessage {
  role: string;
  content: string;
  tool_calls?: Array<{
    id?: string;
    function: {
      name: string;
      arguments: Record<string, unknown> | string;
    };
  }>;
}

interface OllamaChatResponse {
  model: string;
  created_at: string;
  message: OllamaChatMessage;
  done: boolean;
  done_reason?: string;
  total_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
}

/**
 * Production Ollama LLM Provider
 * Executes local LLM inference over HTTP with structured output and governed tool-calling.
 */
export class OllamaLLMProvider implements ILLMProvider {
  public readonly providerName: string;
  public readonly defaultModel: string;
  private readonly baseUrl: string;
  private readonly temperature: number;
  private readonly defaultTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly customFetchFn: typeof fetch | undefined;

  constructor(options: OllamaLLMProviderOptions) {
    if (!options.model || typeof options.model !== 'string' || options.model.trim().length === 0) {
      throw new Error('OllamaLLMProvider initialization error: "model" must be a non-empty string.');
    }

    this.defaultModel = options.model.trim();
    this.providerName = `ollama-${this.defaultModel}`;
    this.baseUrl = (options.baseUrl || process.env.INFLOURA_OLLAMA_BASE_URL || 'http://localhost:11434')
      .trim()
      .replace(/\/+$/, '');
    this.temperature = options.temperature ?? 0.2;
    this.defaultTimeoutMs = options.timeoutMs ?? 60000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1000;
    this.customFetchFn = options.fetchFn;
  }

  private get fetchImpl(): typeof fetch {
    return this.customFetchFn ?? globalThis.fetch;
  }

  /**
   * Probes Ollama service availability via GET /api/tags
   */
  public async checkAvailability(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await this.fetchImpl(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Generates a chat completion with structured tool-calling support
   */
  public async generateChatCompletion(
    messages: LLMMessage[],
    options?: LLMCompletionOptions
  ): Promise<LLMResponse> {
    const model = options?.model || this.defaultModel;
    const timeoutMs = options?.timeoutMs || this.defaultTimeoutMs;
    const temperature = options?.temperature ?? this.temperature;

    const ollamaMessages: OllamaChatMessage[] = messages.map((m) => {
      const msg: OllamaChatMessage = {
        role: m.role,
        content: m.content,
      };
      if (m.toolCalls && m.toolCalls.length > 0) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          function: {
            name: tc.function.name,
            arguments: tc.function.arguments,
          },
        }));
      }
      return msg;
    });

    const requestBody: Record<string, unknown> = {
      model,
      messages: ollamaMessages,
      stream: false,
      options: {
        temperature,
      },
    };

    if (options?.responseFormat === 'json_object') {
      requestBody.format = 'json';
    }

    if (options?.tools && options.tools.length > 0) {
      requestBody.tools = options.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parametersSchema,
        },
      }));
    }

    let lastError: Error | null = null;
    const attempts = this.maxRetries + 1;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      const abortController = new AbortController();
      const timer = setTimeout(() => abortController.abort(), timeoutMs);

      if (options?.abortSignal) {
        options.abortSignal.addEventListener('abort', () => abortController.abort());
      }

      try {
        const response = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(requestBody),
          signal: abortController.signal,
        });

        clearTimeout(timer);

        if (!response.ok) {
          const errorText = await response.text().catch(() => '');
          if (response.status === 404) {
            throw new LLMProviderError(`Model "${model}" not found on Ollama server. ${errorText}`, false, 404);
          }
          if (response.status === 503 || response.status === 504 || response.status === 429) {
            throw new LLMProviderError(`Ollama HTTP ${response.status}: ${errorText}`, true, response.status);
          }
          throw new LLMProviderError(`Ollama request failed with HTTP ${response.status}: ${errorText}`, false, response.status);
        }

        const data = (await response.json()) as OllamaChatResponse;
        if (!data || !data.message) {
          throw new LLMMalformedResponseError(this.providerName, 'Empty or missing message payload in response');
        }

        const toolCalls: LLMToolCall[] = [];
        if (data.message.tool_calls && Array.isArray(data.message.tool_calls)) {
          for (let i = 0; i < data.message.tool_calls.length; i++) {
            const tc = data.message.tool_calls[i]!;
            const rawArgs = tc.function.arguments;
            let parsedArgs: Record<string, unknown> = {};

            if (typeof rawArgs === 'string') {
              try {
                parsedArgs = JSON.parse(rawArgs);
              } catch {
                parsedArgs = { rawText: rawArgs };
              }
            } else if (typeof rawArgs === 'object' && rawArgs !== null) {
              parsedArgs = rawArgs;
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

        const finishReason = toolCalls.length > 0 ? 'tool_calls' : (data.done ? 'stop' : 'length');

        return {
          message: {
            role: 'assistant',
            content: data.message.content || '',
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
          },
          finishReason,
          usage: {
            promptTokens: data.prompt_eval_count ?? 0,
            completionTokens: data.eval_count ?? 0,
            totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
          },
          rawPayload: data as unknown as Record<string, unknown>,
        };
      } catch (err: unknown) {
        clearTimeout(timer);

        if (options?.abortSignal?.aborted) {
          const abortErr = new Error('Operation aborted by caller');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        if (err instanceof Error && err.name === 'AbortError') {
          lastError = new LLMTimeoutError(this.providerName, timeoutMs);
        } else if (err instanceof LLMProviderError) {
          lastError = err;
        } else {
          lastError = new LLMProviderUnavailableError(
            this.providerName,
            err instanceof Error ? err.message : String(err)
          );
        }

        const isRetryable = (lastError as LLMProviderError).isRetryable ?? false;
        if (attempt < attempts && isRetryable) {
          const delay = this.retryBaseDelayMs * Math.pow(2, attempt - 1);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }

        throw lastError;
      }
    }

    throw lastError || new LLMProviderUnavailableError(this.providerName);
  }
}
