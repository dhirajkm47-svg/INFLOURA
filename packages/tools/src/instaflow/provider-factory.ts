import type { IInstaFlowClient } from './provider.interface.js';
import { MockInstaFlowClient, type MockInstaFlowClientOptions } from './mock-client.js';
import { HttpInstaFlowClient, type HttpInstaFlowClientOptions } from './http-client.js';
import { loadInstaFlowConfig, type InstaFlowConfig } from './config.js';
import { InstaFlowConfigError } from './errors.js';

export interface InstaFlowFactoryOptions extends Partial<InstaFlowConfig> {
  fetchFn?: typeof fetch | undefined;
  mockOptions?: MockInstaFlowClientOptions | undefined;
}

/**
 * Creates and initializes the active IInstaFlowClient based on configuration.
 *
 * Enforces strict fail-closed behavior:
 * - INFLOURA_INSTAFLOW_PROVIDER=mock -> Returns MockInstaFlowClient explicitly.
 * - INFLOURA_INSTAFLOW_PROVIDER=http -> Requires non-empty API key when in production. Throws InstaFlowConfigError if invalid. Never silently falls back to mock.
 * - Unknown provider value -> Throws InstaFlowConfigError.
 */
export function createInstaFlowClient(
  options?: InstaFlowFactoryOptions,
  env: NodeJS.ProcessEnv = process.env
): IInstaFlowClient {
  const config = loadInstaFlowConfig(options, env);

  switch (config.provider) {
    case 'mock':
      return new MockInstaFlowClient(options?.mockOptions);

    case 'http': {
      if (!config.baseUrl || config.baseUrl.trim().length === 0) {
        throw new InstaFlowConfigError(
          'InstaFlow client configuration error: INFLOURA_INSTAFLOW_PROVIDER is set to "http" but INFLOURA_INSTAFLOW_BASE_URL is missing or empty.'
        );
      }

      // Check API Key requirement in production
      const isProd = env.NODE_ENV === 'production';
      if (isProd && (!config.apiKey || config.apiKey.trim().length === 0)) {
        throw new InstaFlowConfigError(
          'InstaFlow client configuration error: INFLOURA_INSTAFLOW_API_KEY is required when INFLOURA_INSTAFLOW_PROVIDER is "http" in production.'
        );
      }

      const clientOptions: HttpInstaFlowClientOptions = {
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        retryBaseDelayMs: config.retryBaseDelayMs,
        retryMaxDelayMs: config.retryMaxDelayMs,
        fetchFn: options?.fetchFn,
      };

      return new HttpInstaFlowClient(clientOptions);
    }

    default:
      throw new InstaFlowConfigError(
        `InstaFlow client configuration error: Unsupported provider "${config.provider}". Supported: "mock", "http".`
      );
  }
}
