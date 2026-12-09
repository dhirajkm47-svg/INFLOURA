import type { ILLMProvider } from './types.js';
import { MockLLMProvider } from './mock-llm-provider.js';
import { OllamaLLMProvider } from './ollama-provider.js';
import { OpenAICompatibleLLMProvider } from './openai-compatible-provider.js';
import { loadAgentLLMConfig, type AgentLLMConfig } from './config.js';

export interface AgentLLMProviderFactoryOptions extends Partial<AgentLLMConfig> {
  fetchFn?: typeof fetch | undefined;
  extraHeaders?: Record<string, string> | undefined;
}

/**
 * Creates and initializes the active ILLMProvider for Agent Runtime.
 *
 * Enforces strict fail-closed behavior:
 * - INFLOURA_AGENT_LLM_PROVIDER=mock -> MockLLMProvider
 * - INFLOURA_AGENT_LLM_PROVIDER=ollama -> Requires non-empty model
 * - INFLOURA_AGENT_LLM_PROVIDER=omniroute | openai_compatible -> Requires gatewayBaseUrl, gatewayApiKey, gatewayModel
 */
export function createAgentLLMProvider(
  options?: AgentLLMProviderFactoryOptions,
  env: NodeJS.ProcessEnv = process.env
): ILLMProvider {
  const config = loadAgentLLMConfig(options, env);

  switch (config.provider) {
    case 'mock':
      return new MockLLMProvider();

    case 'ollama': {
      if (!config.ollamaModel || config.ollamaModel.trim().length === 0) {
        throw new Error(
          'Agent LLM provider configuration error: INFLOURA_AGENT_LLM_PROVIDER is set to "ollama" but model is missing or empty. Refusing to silently fallback to mock.'
        );
      }

      return new OllamaLLMProvider({
        baseUrl: config.ollamaBaseUrl,
        model: config.ollamaModel.trim(),
        temperature: config.temperature,
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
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
        missing.push('INFLOURA_AGENT_LLM_MODEL / OMNIROUTE_MODEL / AI_GATEWAY_MODEL');
      }

      if (missing.length > 0) {
        throw new Error(
          `Agent LLM provider configuration error: INFLOURA_AGENT_LLM_PROVIDER="${config.provider}" is missing required configuration: ${missing.join(', ')}. Refusing to silently fallback to mock.`
        );
      }

      return new OpenAICompatibleLLMProvider({
        baseUrl: config.gatewayBaseUrl!.trim(),
        apiKey: config.gatewayApiKey!.trim(),
        model: config.gatewayModel!.trim(),
        providerPrefix: config.provider,
        temperature: config.temperature,
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        extraHeaders: options?.extraHeaders,
        fetchFn: options?.fetchFn,
      });
    }

    default:
      throw new Error(
        `Agent LLM provider configuration error: Unsupported provider "${config.provider}".`
      );
  }
}
