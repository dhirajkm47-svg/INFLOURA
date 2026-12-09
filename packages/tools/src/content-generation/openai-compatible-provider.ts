import crypto from 'node:crypto';
import {
  OpenAICompatibleTransport,
  OpenAICompatibleTransportError,
} from '@infloura/shared';
import type {
  IContentGenerationProvider,
  ProviderGenerationInput,
  ProviderGenerationOutput,
} from './provider.interface.js';
import { buildOllamaPrompt } from './prompt-builder.js';
import {
  extractJsonCandidate,
  ModelOutputValidationError,
  validateRawModelOutput,
  validateStructuredContentForType,
} from './ollama-provider.js';

export interface OpenAICompatibleContentProviderOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  providerPrefix?: string | undefined;
  temperature?: number | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
  supportsJsonResponseFormat?: boolean | undefined;
  extraHeaders?: Record<string, string> | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * OpenAI-Compatible Content Generation Provider
 * Executes structured draft generation against OmniRoute or any OpenAI-compatible gateway
 * using the shared OpenAICompatibleTransport.
 */
export class OpenAICompatibleContentGenerationProvider implements IContentGenerationProvider {
  public readonly name: string;
  private readonly transport: OpenAICompatibleTransport;
  private readonly model: string;
  private readonly temperature: number;
  private readonly supportsJsonResponseFormat: boolean;

  constructor(options: OpenAICompatibleContentProviderOptions) {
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

    this.model = this.transport.model;
    const prefix = options.providerPrefix?.trim() || 'openai-compatible';
    this.name = `${prefix}-${this.model}`;
    this.temperature = options.temperature ?? 0.7;
    this.supportsJsonResponseFormat = options.supportsJsonResponseFormat ?? true;
  }

  public async generateDraft(input: ProviderGenerationInput): Promise<ProviderGenerationOutput> {
    const startTime = Date.now();
    const { systemPrompt, userPrompt } = buildOllamaPrompt(input);

    let response;
    try {
      response = await this.transport.createChatCompletion({
        model: this.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: this.temperature,
        ...(this.supportsJsonResponseFormat ? { response_format: { type: 'json_object' } } : {}),
        stream: false,
      });
    } catch (err: unknown) {
      if (err instanceof OpenAICompatibleTransportError && err.errorType === 'MALFORMED') {
        throw new ModelOutputValidationError(err.message);
      }
      throw err;
    }

    const primaryChoice = response.choices[0];
    const rawContent = primaryChoice?.message?.content;

    if (typeof rawContent !== 'string' || rawContent.trim().length === 0) {
      throw new ModelOutputValidationError(
        'OpenAI-compatible gateway response missing non-empty "choices[0].message.content" string.'
      );
    }

    const jsonCandidate = extractJsonCandidate(rawContent);
    let parsedRawModelOutput: unknown;
    try {
      parsedRawModelOutput = JSON.parse(jsonCandidate);
    } catch {
      throw new ModelOutputValidationError(
        'Model generated invalid or unparseable JSON text in "choices[0].message.content".'
      );
    }

    const parsedModelData = validateRawModelOutput(parsedRawModelOutput);
    const validatedStructuredContent = validateStructuredContentForType(
      parsedModelData.structuredContent,
      input.contentType
    );

    const durationMs = Date.now() - startTime;
    const payloadHash = crypto
      .createHash('sha256')
      .update(`${input.strategy.id}::${input.contentType}::${parsedModelData.hookText}::${parsedModelData.primaryBody}`)
      .digest('hex');

    return {
      title: parsedModelData.title,
      hookText: parsedModelData.hookText,
      primaryBody: parsedModelData.primaryBody,
      caption: parsedModelData.caption,
      callToActionText: parsedModelData.callToActionText,
      keywordTrigger: parsedModelData.keywordTrigger || input.strategy.ctaStrategy.suggestedKeywordTrigger || undefined,
      hashtags: parsedModelData.hashtags,
      visualSuggestions: parsedModelData.visualSuggestions,
      structuredContent: validatedStructuredContent,
      generationMetadata: {
        providerName: this.name,
        modelName: this.model,
        durationMs,
        payloadHash,
      },
    };
  }
}
