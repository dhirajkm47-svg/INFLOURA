import crypto from 'node:crypto';
import { z } from 'zod';
import type { IContentGenerationProvider, ProviderGenerationInput, ProviderGenerationOutput } from './provider.interface.js';
import type { ContentType, StructuredContent } from './types.js';
import {
  InstagramReelStructureSchema,
  CarouselStructureSchema,
  LinkedInPostStructureSchema,
  BlogPostStructureSchema,
} from './schemas.js';
import { buildOllamaPrompt } from './prompt-builder.js';
import { executeWithRetry, ProviderHttpError } from '../web-research/retry.js';

export interface OllamaProviderOptions {
  baseUrl?: string | undefined;
  model: string;
  temperature?: number | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Top-Level Raw Model Output Schema
 * Validates structural integrity before format-specific validation.
 */
export const RawModelOutputSchema = z.object({
  title: z.string().min(1, 'Model output title must be non-empty'),
  hookText: z.string().min(1, 'Model output hookText must be non-empty'),
  primaryBody: z.string().min(1, 'Model output primaryBody must be non-empty'),
  caption: z.string().min(1, 'Model output caption must be non-empty'),
  callToActionText: z.string().min(1, 'Model output callToActionText must be non-empty'),
  keywordTrigger: z.string().optional(),
  hashtags: z.array(z.string().min(1)).min(1, 'Model output hashtags must contain at least 1 hashtag'),
  visualSuggestions: z.array(z.string().min(1)).min(1, 'Model output visualSuggestions must contain at least 1 visual cue'),
  structuredContent: z.record(z.unknown()),
});

export type RawModelOutput = z.infer<typeof RawModelOutputSchema>;

export class ModelOutputValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelOutputValidationError';
  }
}

export class ModelNotFoundError extends Error {
  constructor(model: string, details?: string) {
    super(`Ollama model "${model}" was not found or is unavailable on the server. ${details || ''}`);
    this.name = 'ModelNotFoundError';
  }
}

/**
 * Safely extracts a candidate JSON string from raw model output.
 * Handles:
 * 1. Direct raw JSON
 * 2. Markdown fenced code blocks (```json ... ``` or ``` ... ```)
 * 3. Surrounding explanatory prose with unambiguous balanced outer braces { ... }
 *
 * Rejects ambiguous candidates (e.g. multiple distinct top-level JSON objects).
 */
export function extractJsonCandidate(rawText: string): string {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new ModelOutputValidationError('Model response is empty or non-string.');
  }

  const trimmed = rawText.trim();

  // 1. If it already starts with '{' and ends with '}', try direct parsing first
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      // If direct parse fails (e.g., malformed or multiple concatenated blocks), continue to extraction
    }
  }

  // 2. Check for Markdown code fence blocks: ```json ... ``` or ``` ... ```
  const codeBlockRegex = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
  const matches = [...trimmed.matchAll(codeBlockRegex)];

  if (matches.length === 1 && matches[0] && matches[0][1]) {
    const innerContent = matches[0][1].trim();
    if (innerContent.startsWith('{') && innerContent.endsWith('}')) {
      return innerContent;
    }
    return findSingleBalancedJsonObject(innerContent);
  } else if (matches.length > 1) {
    throw new ModelOutputValidationError('Model response contains multiple ambiguous markdown code blocks.');
  }

  // 3. Scan for balanced top-level JSON objects in trimmed rawText
  return findSingleBalancedJsonObject(trimmed);
}

/**
 * Finds exactly one balanced top-level { ... } object in the provided text,
 * properly tracking quoted strings and escape characters so braces inside strings
 * do not interfere with brace counting.
 */
function findSingleBalancedJsonObject(text: string): string {
  const candidates: { start: number; end: number }[] = [];
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  let candidateStart = -1;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];

    if (escapeNext) {
      escapeNext = false;
      continue;
    }

    if (char === '\\' && inString) {
      escapeNext = true;
      continue;
    }

    if (char === '"') {
      inString = !inString;
      continue;
    }

    if (!inString) {
      if (char === '{') {
        if (depth === 0) {
          candidateStart = i;
        }
        depth++;
      } else if (char === '}') {
        if (depth > 0) {
          depth--;
          if (depth === 0 && candidateStart !== -1) {
            candidates.push({ start: candidateStart, end: i + 1 });
            candidateStart = -1;
          }
        }
      }
    }
  }

  if (candidates.length === 0) {
    throw new ModelOutputValidationError('Model response did not contain a valid JSON object structure.');
  }

  if (candidates.length > 1) {
    throw new ModelOutputValidationError('Model response contains multiple ambiguous JSON objects.');
  }

  const singleCandidate = candidates[0];
  if (!singleCandidate) {
    throw new ModelOutputValidationError('Model response did not contain a valid JSON object structure.');
  }

  return text.substring(singleCandidate.start, singleCandidate.end).trim();
}

/**
 * Ollama Content Generation Provider
 * Executes local LLM inference over HTTP with structured JSON enforcement,
 * strict type parsing, and non-retryable schema validation.
 */
export class OllamaContentGenerationProvider implements IContentGenerationProvider {
  public readonly name: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly temperature: number;
  private readonly defaultTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly customFetchFn: typeof fetch | undefined;

  constructor(options: OllamaProviderOptions) {
    if (!options.model || typeof options.model !== 'string' || options.model.trim().length === 0) {
      throw new Error('OllamaContentGenerationProvider initialization error: "model" must be a non-empty string.');
    }

    this.model = options.model.trim();
    this.name = `ollama-${this.model}`;
    this.baseUrl = (options.baseUrl || 'http://localhost:11434').trim().replace(/\/+$/, '');
    this.temperature = options.temperature ?? 0.7;
    this.defaultTimeoutMs = options.timeoutMs ?? 60000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1000;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 5000;
    this.customFetchFn = options.fetchFn;
  }

  private get fetchImpl(): typeof fetch {
    return this.customFetchFn ?? globalThis.fetch;
  }

  public async generateDraft(input: ProviderGenerationInput): Promise<ProviderGenerationOutput> {
    const startTime = Date.now();
    const { systemPrompt, userPrompt } = buildOllamaPrompt(input);

    const payload = {
      model: this.model,
      system: systemPrompt,
      prompt: userPrompt,
      format: 'json',
      stream: false,
      options: {
        temperature: this.temperature,
      },
    };

    return executeWithRetry(
      async () => {
        const controller = new AbortController();
        let timeoutTriggered = false;

        const timeoutTimer = setTimeout(() => {
          timeoutTriggered = true;
          controller.abort(new Error(`Ollama generation request timed out after ${this.defaultTimeoutMs}ms`));
        }, this.defaultTimeoutMs);

        try {
          const response = await this.fetchImpl(`${this.baseUrl}/api/generate`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });

          if (!response.ok) {
            let errorBody = '';
            try {
              errorBody = await response.text();
            } catch {
              errorBody = response.statusText;
            }

            if (response.status === 404) {
              throw new ModelNotFoundError(this.model, errorBody.substring(0, 200));
            }

            throw new ProviderHttpError(
              response.status,
              response.statusText,
              `Ollama API responded with HTTP ${response.status} (${response.statusText}): ${errorBody.substring(0, 200)}`
            );
          }

          let responseJson: unknown;
          try {
            responseJson = await response.json();
          } catch {
            throw new ModelOutputValidationError('Ollama API returned malformed or non-JSON HTTP response.');
          }

          if (!responseJson || typeof responseJson !== 'object') {
            throw new ModelOutputValidationError('Ollama API response is malformed: expected JSON object.');
          }

          const rawResponseText = (responseJson as { response?: unknown }).response;
          if (typeof rawResponseText !== 'string' || rawResponseText.trim().length === 0) {
            throw new ModelOutputValidationError('Ollama API response missing non-empty "response" string field.');
          }

          // Resilient extraction and strict JSON parsing of the model output
          const jsonCandidate = extractJsonCandidate(rawResponseText);
          let parsedRawModelOutput: unknown;
          try {
            parsedRawModelOutput = JSON.parse(jsonCandidate);
          } catch {
            throw new ModelOutputValidationError('Model generated invalid or unparseable JSON text in "response".');
          }

          // Schema validation: validate top-level properties (rejects missing fields)
          const parsedModelData = this.validateTopLevelOutput(parsedRawModelOutput);

          // Format-specific schema validation: validate concrete structured content
          const validatedStructuredContent = this.validateStructuredContent(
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
        } catch (err: unknown) {
          if (err instanceof Error && err.name === 'AbortError' && !timeoutTriggered) {
            // Caller cancellation: strictly non-retryable
            throw new Error('Ollama generation was cancelled by caller AbortSignal.');
          }
          throw err;
        } finally {
          clearTimeout(timeoutTimer);
        }
      },
      {
        maxRetries: this.maxRetries,
        baseDelayMs: this.retryBaseDelayMs,
        maxDelayMs: this.retryMaxDelayMs,
      }
    );
  }

  private validateTopLevelOutput(data: unknown): RawModelOutput {
    return validateRawModelOutput(data);
  }

  private validateStructuredContent(
    structuredData: unknown,
    contentType: ContentType
  ): StructuredContent {
    return validateStructuredContentForType(structuredData, contentType);
  }
}

export function validateRawModelOutput(data: unknown): RawModelOutput {
  const parseResult = RawModelOutputSchema.safeParse(data);
  if (!parseResult.success) {
    const errorDetails = parseResult.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ');
    throw new ModelOutputValidationError(`Model output failed top-level schema validation: ${errorDetails}`);
  }
  return parseResult.data;
}

export function validateStructuredContentForType(
  structuredData: unknown,
  contentType: ContentType
): StructuredContent {
  switch (contentType) {
    case 'INSTAGRAM_REEL':
    case 'YOUTUBE_SHORT': {
      const result = InstagramReelStructureSchema.safeParse(structuredData);
      if (!result.success) {
        throw new ModelOutputValidationError(
          `Model output failed Instagram Reel structured schema validation: ${result.error.message}`
        );
      }
      return result.data;
    }

    case 'INSTAGRAM_CAROUSEL':
    case 'LINKEDIN_CAROUSEL': {
      const result = CarouselStructureSchema.safeParse(structuredData);
      if (!result.success) {
        throw new ModelOutputValidationError(
          `Model output failed Carousel structured schema validation: ${result.error.message}`
        );
      }
      return result.data;
    }

    case 'LINKEDIN_POST': {
      const result = LinkedInPostStructureSchema.safeParse(structuredData);
      if (!result.success) {
        throw new ModelOutputValidationError(
          `Model output failed LinkedIn Post structured schema validation: ${result.error.message}`
        );
      }
      return result.data;
    }

    case 'BLOG_POST':
    case 'CASE_STUDY':
    default: {
      const result = BlogPostStructureSchema.safeParse(structuredData);
      if (!result.success) {
        throw new ModelOutputValidationError(
          `Model output failed Blog Post structured schema validation: ${result.error.message}`
        );
      }
      return result.data;
    }
  }
}
