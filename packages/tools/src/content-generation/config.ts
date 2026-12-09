import { z } from 'zod';

/**
 * Content Generation Configuration Schema
 */
export const ContentGenerationConfigSchema = z.object({
  provider: z.enum(['mock', 'ollama', 'omniroute', 'openai_compatible']).default('mock'),
  ollamaBaseUrl: z.string().url().default('http://localhost:11434'),
  ollamaModel: z.string().optional(),
  gatewayBaseUrl: z.string().optional(),
  gatewayApiKey: z.string().optional(),
  gatewayModel: z.string().optional(),
  supportsJsonResponseFormat: z.boolean().optional(),
  temperature: z.coerce.number().min(0).max(2).default(0.7),
  timeoutMs: z.coerce.number().int().min(1000).max(300000).default(60000), // 60s for LLM inference
  maxRetries: z.coerce.number().int().min(0).max(5).default(2),
  retryBaseDelayMs: z.coerce.number().int().min(100).max(5000).default(1000),
  retryMaxDelayMs: z.coerce.number().int().min(500).max(15000).default(10000),
});

export type ContentGenerationConfig = z.infer<typeof ContentGenerationConfigSchema>;

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

/**
 * Loads and validates content generation configuration from environment variables or custom overrides.
 * Never exposes secrets in logs.
 */
export function loadContentGenerationConfig(
  overrides?: Partial<ContentGenerationConfig>,
  env: NodeJS.ProcessEnv = process.env
): ContentGenerationConfig {
  const rawTimeout = firstNonEmpty(env.OMNIROUTE_TIMEOUT_MS, env.AI_GATEWAY_TIMEOUT_MS);
  const rawRetries = firstNonEmpty(env.OMNIROUTE_MAX_RETRIES, env.AI_GATEWAY_MAX_RETRIES);

  return ContentGenerationConfigSchema.parse({
    provider: overrides?.provider || firstNonEmpty(env.INFLOURA_CONTENT_PROVIDER) || 'mock',
    ollamaBaseUrl: overrides?.ollamaBaseUrl || firstNonEmpty(env.OLLAMA_BASE_URL) || 'http://localhost:11434',
    ollamaModel: overrides?.ollamaModel || firstNonEmpty(env.OLLAMA_MODEL),
    gatewayBaseUrl:
      overrides?.gatewayBaseUrl ||
      firstNonEmpty(env.OMNIROUTE_BASE_URL, env.AI_GATEWAY_BASE_URL),
    gatewayApiKey:
      overrides?.gatewayApiKey ||
      firstNonEmpty(env.OMNIROUTE_API_KEY, env.AI_GATEWAY_API_KEY),
    gatewayModel:
      overrides?.gatewayModel ||
      firstNonEmpty(env.INFLOURA_CONTENT_MODEL, env.OMNIROUTE_MODEL, env.AI_GATEWAY_MODEL),
    supportsJsonResponseFormat: overrides?.supportsJsonResponseFormat,
    temperature: overrides?.temperature ?? (env.OLLAMA_TEMPERATURE !== undefined && env.OLLAMA_TEMPERATURE !== '' ? Number(env.OLLAMA_TEMPERATURE) : undefined),
    timeoutMs: overrides?.timeoutMs ?? (rawTimeout !== undefined ? Number(rawTimeout) : undefined),
    maxRetries: overrides?.maxRetries ?? (rawRetries !== undefined ? Number(rawRetries) : undefined),
    retryBaseDelayMs: overrides?.retryBaseDelayMs,
    retryMaxDelayMs: overrides?.retryMaxDelayMs,
  });
}
