import { z } from 'zod';

/**
 * Content Generation Configuration Schema
 */
export const ContentGenerationConfigSchema = z.object({
  provider: z.enum(['mock', 'ollama']).default('mock'),
  ollamaBaseUrl: z.string().url().default('http://localhost:11434'),
  ollamaModel: z.string().optional(),
  temperature: z.coerce.number().min(0).max(2).default(0.7),
  timeoutMs: z.coerce.number().int().min(5000).max(300000).default(60000), // 60s for local LLM inference
  maxRetries: z.coerce.number().int().min(0).max(3).default(2),
  retryBaseDelayMs: z.coerce.number().int().min(100).max(5000).default(1000),
  retryMaxDelayMs: z.coerce.number().int().min(500).max(15000).default(5000),
});

export type ContentGenerationConfig = z.infer<typeof ContentGenerationConfigSchema>;

/**
 * Loads and validates content generation configuration from environment variables or custom overrides.
 * Never exposes secrets in logs.
 */
export function loadContentGenerationConfig(
  overrides?: Partial<ContentGenerationConfig>,
  env: NodeJS.ProcessEnv = process.env
): ContentGenerationConfig {
  return ContentGenerationConfigSchema.parse({
    provider: overrides?.provider || env.INFLOURA_CONTENT_PROVIDER || 'mock',
    ollamaBaseUrl: overrides?.ollamaBaseUrl || env.OLLAMA_BASE_URL || 'http://localhost:11434',
    ollamaModel: overrides?.ollamaModel || env.OLLAMA_MODEL,
    temperature: overrides?.temperature ?? (env.OLLAMA_TEMPERATURE !== undefined && env.OLLAMA_TEMPERATURE !== '' ? Number(env.OLLAMA_TEMPERATURE) : undefined),
    timeoutMs: overrides?.timeoutMs,
    maxRetries: overrides?.maxRetries,
    retryBaseDelayMs: overrides?.retryBaseDelayMs,
    retryMaxDelayMs: overrides?.retryMaxDelayMs,
  });
}
