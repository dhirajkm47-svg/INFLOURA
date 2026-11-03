import { z } from 'zod';

/**
 * Strict boolean environment variable schema.
 * Parses true/false booleans and strings strictly, rejecting ambiguous strings ("0", "1", "yes", "no").
 */
export const StrictBooleanEnvSchema = z
  .union([
    z.boolean(),
    z.string().transform((val, ctx) => {
      const normalized = val.trim().toLowerCase();
      if (normalized === 'true') return true;
      if (normalized === 'false') return false;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Invalid boolean environment variable: "${val}". Expected "true" or "false".`,
      });
      return z.NEVER;
    }),
  ])
  .default(false);

/**
 * Web Research Configuration Schema
 */
export const WebResearchConfigSchema = z.object({
  provider: z.enum(['mock', 'tavily', 'searxng']).default('mock'),
  tavilyApiKey: z.string().optional(),
  tavilyApiUrl: z.string().url().default('https://api.tavily.com/search'),
  searxngUrl: z.string().optional(),
  timeoutMs: z.coerce.number().int().min(1000).max(60000).default(10000),
  maxRetries: z.coerce.number().int().min(0).max(5).default(2),
  retryBaseDelayMs: z.coerce.number().int().min(100).max(5000).default(500),
  retryMaxDelayMs: z.coerce.number().int().min(500).max(15000).default(3000),
  nodeEnv: z.enum(['development', 'test', 'production']).default('development'),
  allowMockResearch: StrictBooleanEnvSchema,
});

export type WebResearchConfig = z.infer<typeof WebResearchConfigSchema>;

/**
 * Loads and validates web research configuration from environment variables or custom overrides.
 * Never logs or exposes API keys or secrets.
 */
export function loadWebResearchConfig(
  overrides?: Partial<WebResearchConfig>,
  env: NodeJS.ProcessEnv = process.env
): WebResearchConfig {
  const rawNodeEnv = overrides?.nodeEnv ?? env.NODE_ENV;
  const nodeEnv =
    rawNodeEnv && rawNodeEnv !== 'undefined' && rawNodeEnv !== 'null' && rawNodeEnv.trim().length > 0
      ? rawNodeEnv
      : 'development';

  const rawAllowMock = overrides?.allowMockResearch ?? env.INFLOURA_ALLOW_MOCK_RESEARCH;
  const allowMockResearch =
    rawAllowMock !== undefined && rawAllowMock !== 'undefined' && rawAllowMock !== 'null'
      ? rawAllowMock
      : undefined;

  return WebResearchConfigSchema.parse({
    provider: overrides?.provider || env.INFLOURA_SEARCH_PROVIDER || 'mock',
    tavilyApiKey: overrides?.tavilyApiKey || env.TAVILY_API_KEY,
    tavilyApiUrl: overrides?.tavilyApiUrl || env.TAVILY_API_URL || 'https://api.tavily.com/search',
    searxngUrl: overrides?.searxngUrl || env.SEARXNG_URL,
    timeoutMs: overrides?.timeoutMs,
    maxRetries: overrides?.maxRetries,
    retryBaseDelayMs: overrides?.retryBaseDelayMs,
    retryMaxDelayMs: overrides?.retryMaxDelayMs,
    nodeEnv,
    allowMockResearch,
  });
}
