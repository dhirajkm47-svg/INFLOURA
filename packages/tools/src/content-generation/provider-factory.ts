import type { IContentGenerationProvider } from './provider.interface.js';
import { MockContentGenerationProvider } from './mock-provider.js';
import { OllamaContentGenerationProvider } from './ollama-provider.js';
import { OpenAICompatibleContentGenerationProvider } from './openai-compatible-provider.js';
import { loadContentGenerationConfig, type ContentGenerationConfig } from './config.js';

export interface ContentProviderFactoryOptions extends Partial<ContentGenerationConfig> {
  fetchFn?: typeof fetch | undefined;
  extraHeaders?: Record<string, string> | undefined;
}

/**
 * Creates and initializes the active IContentGenerationProvider based on configuration.
 *
 * Enforces strict fail-closed behavior:
 * - INFLOURA_CONTENT_PROVIDER=mock -> Returns MockContentGenerationProvider explicitly.
 * - INFLOURA_CONTENT_PROVIDER=ollama -> Requires non-empty OLLAMA_MODEL. Throws if missing. Never silently falls back to mock.
 * - INFLOURA_CONTENT_PROVIDER=omniroute | openai_compatible -> Requires gatewayBaseUrl, gatewayApiKey, gatewayModel. Throws if missing.
 * - Unknown provider value -> Throws explicit configuration error.
 */
export function createContentGenerationProvider(
  options?: ContentProviderFactoryOptions,
  env: NodeJS.ProcessEnv = process.env
): IContentGenerationProvider {
  const config = loadContentGenerationConfig(options, env);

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

    case 'omniroute':
    case 'openai_compatible': {
      const missing: string[] = [];
      if (!config.gatewayBaseUrl || config.gatewayBaseUrl.trim().length === 0) {
        missing.push('OMNIROUTE_BASE_URL / AI_GATEWAY_BASE_URL');
      }
      if (!config.gatewayApiKey || config.gatewayApiKey.trim().length === 0) {
        missing.push('OMNIROUTE_API_KEY / AI_GATEWAY_API_KEY');
      }
      if (!config.gatewayModel || config.gatewayModel.trim().length === 0) {
        missing.push('INFLOURA_CONTENT_MODEL / OMNIROUTE_MODEL / AI_GATEWAY_MODEL');
      }

      if (missing.length > 0) {
        throw new Error(
          `Content generation provider configuration error: INFLOURA_CONTENT_PROVIDER="${config.provider}" is missing required configuration: ${missing.join(', ')}. Refusing to silently fallback to mock in production mode.`
        );
      }

      return new OpenAICompatibleContentGenerationProvider({
        baseUrl: config.gatewayBaseUrl!.trim(),
        apiKey: config.gatewayApiKey!.trim(),
        model: config.gatewayModel!.trim(),
        providerPrefix: config.provider,
        temperature: config.temperature,
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        retryBaseDelayMs: config.retryBaseDelayMs,
        retryMaxDelayMs: config.retryMaxDelayMs,
        supportsJsonResponseFormat: config.supportsJsonResponseFormat,
        extraHeaders: options?.extraHeaders,
        fetchFn: options?.fetchFn,
      });
    }

    default:
      throw new Error(
        `Content generation provider configuration error: Unsupported provider "${config.provider}". Supported: "mock", "ollama", "omniroute", "openai_compatible".`
      );
  }
}
