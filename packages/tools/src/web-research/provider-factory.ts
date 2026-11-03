import type { IWebResearchProvider } from './provider.interface.js';
import { MockWebResearchProvider } from './mock-provider.js';
import { TavilyWebResearchProvider } from './tavily-provider.js';
import { SearxngWebResearchProvider } from './searxng-provider.js';
import { loadWebResearchConfig, type WebResearchConfig } from './config.js';

export interface ProviderFactoryCustomOptions extends Partial<WebResearchConfig> {
  fetchFn?: typeof fetch | undefined;
}

/**
 * Creates and initializes the active IWebResearchProvider based on validated configuration.
 *
 * Enforces strict fail-closed behavior:
 * - INFLOURA_SEARCH_PROVIDER=mock -> Returns MockWebResearchProvider explicitly.
 * - INFLOURA_SEARCH_PROVIDER=tavily -> Requires valid TAVILY_API_KEY. Throws if missing/empty. Never silently falls back to mock.
 * - INFLOURA_SEARCH_PROVIDER=searxng -> Requires valid SEARXNG_URL. Throws if missing/empty. Never silently falls back to mock.
 * - Unknown provider -> Throws configuration error.
 */
export function createWebResearchProvider(
  options?: ProviderFactoryCustomOptions,
  env: NodeJS.ProcessEnv = process.env
): IWebResearchProvider {
  const config = loadWebResearchConfig(options, env);

  switch (config.provider) {
    case 'mock': {
      if (config.nodeEnv === 'production' && !config.allowMockResearch) {
        throw new Error(
          'Web research provider configuration error: Mock search provider is forbidden in production (NODE_ENV=production). ' +
          'Configure a real search provider (INFLOURA_SEARCH_PROVIDER=tavily with TAVILY_API_KEY, or INFLOURA_SEARCH_PROVIDER=searxng with SEARXNG_URL), ' +
          'or explicitly opt in by setting INFLOURA_ALLOW_MOCK_RESEARCH=true.'
        );
      }
      return new MockWebResearchProvider();
    }

    case 'tavily': {
      if (!config.tavilyApiKey || config.tavilyApiKey.trim().length === 0) {
        throw new Error(
          'Web research provider configuration error: INFLOURA_SEARCH_PROVIDER is set to "tavily" but TAVILY_API_KEY is missing or empty. Refusing to silently fallback to mock data in production mode.'
        );
      }

      return new TavilyWebResearchProvider({
        apiKey: config.tavilyApiKey.trim(),
        apiUrl: config.tavilyApiUrl,
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        retryBaseDelayMs: config.retryBaseDelayMs,
        retryMaxDelayMs: config.retryMaxDelayMs,
        fetchFn: options?.fetchFn,
      });
    }

    case 'searxng': {
      if (!config.searxngUrl || config.searxngUrl.trim().length === 0) {
        throw new Error(
          'Web research provider configuration error: INFLOURA_SEARCH_PROVIDER is set to "searxng" but SEARXNG_URL is missing or empty. Refusing to silently fallback to mock data in production mode.'
        );
      }

      return new SearxngWebResearchProvider({
        instanceUrl: config.searxngUrl.trim(),
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        retryBaseDelayMs: config.retryBaseDelayMs,
        retryMaxDelayMs: config.retryMaxDelayMs,
        fetchFn: options?.fetchFn,
      });
    }

    default:
      throw new Error(
        `Web research provider configuration error: Unsupported provider "${config.provider}". Supported: "mock", "tavily", "searxng".`
      );
  }
}
