import type { IContentGenerationProvider } from './provider.interface.js';
import { MockContentGenerationProvider } from './mock-provider.js';
import { OllamaContentGenerationProvider } from './ollama-provider.js';
import { loadContentGenerationConfig, type ContentGenerationConfig } from './config.js';

export interface ContentProviderFactoryOptions extends Partial<ContentGenerationConfig> {
  fetchFn?: typeof fetch | undefined;
}

/**
 * Creates and initializes the active IContentGenerationProvider based on configuration.
 *
 * Enforces strict fail-closed behavior:
 * - INFLOURA_CONTENT_PROVIDER=mock -> Returns MockContentGenerationProvider explicitly.
 * - INFLOURA_CONTENT_PROVIDER=ollama -> Requires non-empty OLLAMA_MODEL. Throws if missing. Never silently falls back to mock.
 * - Unknown provider value -> Throws explicit configuration error.
 */
export function createContentGenerationProvider(options?: ContentProviderFactoryOptions): IContentGenerationProvider {
  const config = loadContentGenerationConfig(options);

  switch (config.provider) {
    case 'mock':
      return new MockContentGenerationProvider();

    case 'ollama': {
      if (!config.ollamaModel || config.ollamaModel.trim().length === 0) {
        throw new Error(
          'Content generation provider configuration error: INFLOURA_CONTENT_PROVIDER is set to "ollama" but OLLAMA_MODEL is missing or empty. Refusing to silently fallback to mock in production mode.'
        );
      }

      return new OllamaContentGenerationProvider({
        baseUrl: config.ollamaBaseUrl,
        model: config.ollamaModel.trim(),
        temperature: config.temperature,
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        retryBaseDelayMs: config.retryBaseDelayMs,
        retryMaxDelayMs: config.retryMaxDelayMs,
        fetchFn: options?.fetchFn,
      });
    }

    default:
      throw new Error(
        `Content generation provider configuration error: Unsupported provider "${config.provider}". Supported: "mock", "ollama".`
      );
  }
}
