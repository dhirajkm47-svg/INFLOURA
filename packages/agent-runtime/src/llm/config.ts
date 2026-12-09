import { z } from 'zod';

export const AgentLLMProviderTypeSchema = z.enum([
  'mock',
  'ollama',
  'omniroute',
  'openai_compatible',
]);

export type AgentLLMProviderType = z.infer<typeof AgentLLMProviderTypeSchema>;

export const AgentLLMConfigSchema = z.object({
  provider: AgentLLMProviderTypeSchema.default('mock'),
  ollamaBaseUrl: z.string().url().default('http://localhost:11434'),
  ollamaModel: z.string().optional(),
  gatewayBaseUrl: z.string().optional(),
  gatewayApiKey: z.string().optional(),
  gatewayModel: z.string().optional(),
  temperature: z.coerce.number().min(0).max(2).default(0.2),
  timeoutMs: z.coerce.number().int().min(1000).max(300_000).default(60_000),
  maxRetries: z.coerce.number().int().min(0).max(5).default(2),
});

export type AgentLLMConfig = z.infer<typeof AgentLLMConfigSchema>;

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

/**
 * Loads explicit configuration for the Agent Runtime ILLMProvider.
 * Intentionally decoupled from INFLOURA_CONTENT_PROVIDER so agent reasoning
 * and content generation can be configured independently.
 */
export function loadAgentLLMConfig(
  overrides?: Partial<AgentLLMConfig>,
  env: NodeJS.ProcessEnv = process.env
): AgentLLMConfig {
  const rawTimeout = firstNonEmpty(env.OMNIROUTE_TIMEOUT_MS, env.AI_GATEWAY_TIMEOUT_MS);
  const rawRetries = firstNonEmpty(env.OMNIROUTE_MAX_RETRIES, env.AI_GATEWAY_MAX_RETRIES);

  return AgentLLMConfigSchema.parse({
    provider: overrides?.provider || firstNonEmpty(env.INFLOURA_AGENT_LLM_PROVIDER) || 'mock',
    ollamaBaseUrl:
      overrides?.ollamaBaseUrl ||
      firstNonEmpty(env.INFLOURA_OLLAMA_BASE_URL, env.OLLAMA_BASE_URL) ||
      'http://localhost:11434',
    ollamaModel:
      overrides?.ollamaModel ||
      firstNonEmpty(env.INFLOURA_AGENT_LLM_MODEL, env.OLLAMA_MODEL),
    gatewayBaseUrl:
      overrides?.gatewayBaseUrl ||
      firstNonEmpty(env.OMNIROUTE_BASE_URL, env.AI_GATEWAY_BASE_URL),
    gatewayApiKey:
      overrides?.gatewayApiKey ||
      firstNonEmpty(env.OMNIROUTE_API_KEY, env.AI_GATEWAY_API_KEY),
    gatewayModel:
      overrides?.gatewayModel ||
      firstNonEmpty(env.INFLOURA_AGENT_LLM_MODEL, env.OMNIROUTE_MODEL, env.AI_GATEWAY_MODEL),
    temperature: overrides?.temperature,
    timeoutMs: overrides?.timeoutMs ?? (rawTimeout !== undefined ? Number(rawTimeout) : undefined),
    maxRetries: overrides?.maxRetries ?? (rawRetries !== undefined ? Number(rawRetries) : undefined),
  });
}
