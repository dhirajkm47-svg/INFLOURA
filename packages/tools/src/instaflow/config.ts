import { z } from 'zod';

/**
 * InstaFlow Integration Configuration Schema
 */
export const InstaFlowConfigSchema = z.object({
  provider: z.enum(['mock', 'http']).default('mock'),
  baseUrl: z.string().url().default('http://localhost:3000'),
  apiKey: z.string().optional(),
  timeoutMs: z.coerce.number().int().min(1000).max(60000).default(15000),
  maxRetries: z.coerce.number().int().min(0).max(5).default(2),
  retryBaseDelayMs: z.coerce.number().int().min(100).max(5000).default(500),
  retryMaxDelayMs: z.coerce.number().int().min(500).max(15000).default(3000),
});

export type InstaFlowConfig = z.infer<typeof InstaFlowConfigSchema>;

/**
 * Loads and validates InstaFlow configuration from environment variables or custom overrides.
 * Never logs or exposes API keys or secrets.
 */
export function loadInstaFlowConfig(
  overrides?: Partial<InstaFlowConfig>,
  env: NodeJS.ProcessEnv = process.env
): InstaFlowConfig {
  return InstaFlowConfigSchema.parse({
    provider: overrides?.provider || env.INFLOURA_INSTAFLOW_PROVIDER || 'mock',
    baseUrl: overrides?.baseUrl || env.INFLOURA_INSTAFLOW_BASE_URL || 'http://localhost:3000',
    apiKey: overrides?.apiKey || env.INFLOURA_INSTAFLOW_API_KEY,
    timeoutMs: overrides?.timeoutMs,
    maxRetries: overrides?.maxRetries,
    retryBaseDelayMs: overrides?.retryBaseDelayMs,
    retryMaxDelayMs: overrides?.retryMaxDelayMs,
  });
}
