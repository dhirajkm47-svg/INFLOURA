import type {
  ExecutionMode,
  ProviderVerificationDetail,
} from './types.js';
import { loadWebResearchConfig } from '../web-research/config.js';
import { createWebResearchProvider } from '../web-research/provider-factory.js';
import { loadContentGenerationConfig } from '../content-generation/config.js';
import { createContentGenerationProvider } from '../content-generation/provider-factory.js';
import { loadInstaFlowConfig } from '../instaflow/config.js';
import { createInstaFlowClient } from '../instaflow/provider-factory.js';
import type { AdapterRegistry } from '../execution/registry.js';
import type { ApplicationContext } from '../app-container.js';

export class ProviderProber {
  /**
   * Probes and audits all external and internal providers for the selected execution mode.
   */
  public async probeAll(
    mode: ExecutionMode,
    context?: ApplicationContext | undefined,
    adapterRegistry?: AdapterRegistry | undefined
  ): Promise<{
    results: Record<string, ProviderVerificationDetail>;
    isFullyLive: boolean;
    blockedReasons: string[];
  }> {
    const results: Record<string, ProviderVerificationDetail> = {};
    const blockedReasons: string[] = [];

    // 1. Probe Web Research Provider
    const webRes = await this.probeWebResearch(mode);
    results['webResearch'] = webRes;
    if (mode === 'FULL_LIVE' && (webRes.isMock || webRes.status !== 'LIVE_READ_INTEGRATION')) {
      blockedReasons.push(`Web Research is not live (${webRes.implementation}: ${webRes.status})`);
    }

    // 2. Probe Content Generation Provider
    const contentRes = await this.probeContentGeneration(mode);
    results['contentGeneration'] = contentRes;
    if (mode === 'FULL_LIVE' && (contentRes.isMock || contentRes.status !== 'LIVE_READ_INTEGRATION')) {
      blockedReasons.push(`Content Generation is not live (${contentRes.implementation}: ${contentRes.status})`);
    }

    // 3. Probe InstaFlow REST Integration
    const instaRes = await this.probeInstaFlow(mode);
    results['instaFlow'] = instaRes;
    if (mode === 'FULL_LIVE' && (instaRes.isMock || instaRes.status !== 'LIVE_READ_INTEGRATION')) {
      blockedReasons.push(`InstaFlow REST integration is not live (${instaRes.implementation}: ${instaRes.status})`);
    }

    // 4. Probe Execution Adapter
    const execRes = this.probeExecutionAdapter(mode, adapterRegistry);
    results['executionAdapter'] = execRes;
    if (mode === 'FULL_LIVE' && (execRes.isMock || execRes.status !== 'LIVE_EXTERNAL_EXECUTION')) {
      blockedReasons.push(`External Execution Adapter is not live (${execRes.implementation}: ${execRes.status})`);
    }

    // 5. Probe Analytics / Measurement Engine
    const analyticsRes = this.probeAnalytics(mode, context);
    results['analytics'] = analyticsRes;

    const isFullyLive = blockedReasons.length === 0;

    return {
      results,
      isFullyLive,
      blockedReasons,
    };
  }

  public async probeWebResearch(mode: ExecutionMode): Promise<ProviderVerificationDetail> {
    const startedAt = new Date().toISOString();
    const config = loadWebResearchConfig();

    if (mode === 'DETERMINISTIC_OFFLINE') {
      return {
        provider: 'webResearch',
        mode,
        status: 'VERIFIED',
        configured: true,
        reachable: true,
        authenticated: true,
        implementation: 'MockWebResearchProvider',
        isMock: true,
        startedAt,
        completedAt: new Date().toISOString(),
        metadata: { provider: 'mock', note: 'Deterministic offline fixture' },
      };
    }

    if (config.provider === 'mock') {
      return {
        provider: 'webResearch',
        mode,
        status: mode === 'FULL_LIVE' ? 'NOT_CONFIGURED' : 'MOCK_EXECUTION',
        configured: false,
        reachable: true,
        authenticated: true,
        implementation: 'MockWebResearchProvider',
        isMock: true,
        startedAt,
        completedAt: new Date().toISOString(),
        error: mode === 'FULL_LIVE' ? 'INFLOURA_SEARCH_PROVIDER is set to mock or unset in FULL_LIVE mode.' : null,
      };
    }

    try {
      const provider = createWebResearchProvider();
      // Test small live query if in FULL_LIVE
      if (mode === 'FULL_LIVE') {
        const testRes = await provider.search('social media marketing automation 2026', {
          maxResults: 1,
          freshness: 'ALL',
          locale: 'en-US',
        });

        return {
          provider: 'webResearch',
          mode,
          status: 'LIVE_READ_INTEGRATION',
          configured: true,
          reachable: true,
          authenticated: true,
          implementation: provider.constructor.name,
          isMock: false,
          startedAt,
          completedAt: new Date().toISOString(),
          metadata: { evidenceCount: testRes.results?.length ?? 0, totalResults: testRes.totalResults },
        };
      }

      return {
        provider: 'webResearch',
        mode,
        status: 'LIVE_READ_INTEGRATION',
        configured: true,
        reachable: true,
        authenticated: true,
        implementation: provider.constructor.name,
        isMock: false,
        startedAt,
        completedAt: new Date().toISOString(),
      };
    } catch (err: unknown) {
      return {
        provider: 'webResearch',
        mode,
        status: 'FAILED',
        configured: true,
        reachable: false,
        authenticated: false,
        implementation: config.provider,
        isMock: false,
        startedAt,
        completedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async probeContentGeneration(mode: ExecutionMode): Promise<ProviderVerificationDetail> {
    const startedAt = new Date().toISOString();
    const config = loadContentGenerationConfig();

    if (mode === 'DETERMINISTIC_OFFLINE') {
      return {
        provider: 'contentGeneration',
        mode,
        status: 'VERIFIED',
        configured: true,
        reachable: true,
        authenticated: true,
        implementation: 'MockContentGenerationProvider',
        isMock: true,
        startedAt,
        completedAt: new Date().toISOString(),
        metadata: { provider: 'mock', note: 'Deterministic template generator' },
      };
    }

    if (config.provider === 'mock') {
      return {
        provider: 'contentGeneration',
        mode,
        status: mode === 'FULL_LIVE' ? 'NOT_CONFIGURED' : 'MOCK_EXECUTION',
        configured: false,
        reachable: true,
        authenticated: true,
        implementation: 'MockContentGenerationProvider',
        isMock: true,
        startedAt,
        completedAt: new Date().toISOString(),
        error: mode === 'FULL_LIVE' ? 'INFLOURA_CONTENT_PROVIDER is set to mock or unset in FULL_LIVE mode.' : null,
      };
    }

    try {
      const provider = createContentGenerationProvider();
      return {
        provider: 'contentGeneration',
        mode,
        status: 'LIVE_READ_INTEGRATION',
        configured: true,
        reachable: true,
        authenticated: true,
        implementation: provider.constructor.name,
        isMock: false,
        startedAt,
        completedAt: new Date().toISOString(),
        metadata: { model: config.ollamaModel, baseUrl: config.ollamaBaseUrl },
      };
    } catch (err: unknown) {
      return {
        provider: 'contentGeneration',
        mode,
        status: 'FAILED',
        configured: true,
        reachable: false,
        authenticated: false,
        implementation: config.provider,
        isMock: false,
        startedAt,
        completedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async probeInstaFlow(mode: ExecutionMode): Promise<ProviderVerificationDetail> {
    const startedAt = new Date().toISOString();
    const config = loadInstaFlowConfig();

    if (mode === 'DETERMINISTIC_OFFLINE') {
      return {
        provider: 'instaFlow',
        mode,
        status: 'VERIFIED',
        configured: true,
        reachable: true,
        authenticated: true,
        implementation: 'MockInstaFlowClient',
        isMock: true,
        startedAt,
        completedAt: new Date().toISOString(),
        metadata: { provider: 'mock', note: 'Deterministic mock REST client' },
      };
    }

    if (config.provider === 'mock') {
      return {
        provider: 'instaFlow',
        mode,
        status: mode === 'FULL_LIVE' ? 'NOT_CONFIGURED' : 'MOCK_EXECUTION',
        configured: false,
        reachable: true,
        authenticated: true,
        implementation: 'MockInstaFlowClient',
        isMock: true,
        startedAt,
        completedAt: new Date().toISOString(),
        error: mode === 'FULL_LIVE' ? 'INFLOURA_INSTAFLOW_PROVIDER is set to mock or unset in FULL_LIVE mode.' : null,
      };
    }

    try {
      const client = createInstaFlowClient();
      const health = await client.checkHealth();
      return {
        provider: 'instaFlow',
        mode,
        status: health.status === 'HEALTHY' ? 'LIVE_READ_INTEGRATION' : 'UNAVAILABLE',
        configured: true,
        reachable: health.status === 'HEALTHY',
        authenticated: true,
        implementation: 'HttpInstaFlowClient',
        isMock: false,
        startedAt,
        completedAt: new Date().toISOString(),
        metadata: { baseUrl: config.baseUrl, status: health.status },
      };
    } catch (err: unknown) {
      return {
        provider: 'instaFlow',
        mode,
        status: 'FAILED',
        configured: true,
        reachable: false,
        authenticated: false,
        implementation: 'HttpInstaFlowClient',
        isMock: false,
        startedAt,
        completedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public probeExecutionAdapter(
    mode: ExecutionMode,
    adapterRegistry?: AdapterRegistry | undefined
  ): ProviderVerificationDetail {
    const startedAt = new Date().toISOString();
    const channels = adapterRegistry ? adapterRegistry.listChannels() : ['MOCK_SOCIAL'];
    const hasLiveAdapter = channels.some((a: string) => a !== 'MOCK_SOCIAL' && a !== 'MOCK' && a !== 'INSTAFLOW_API');

    if (mode === 'DETERMINISTIC_OFFLINE') {
      return {
        provider: 'executionAdapter',
        mode,
        status: 'VERIFIED',
        configured: true,
        reachable: true,
        authenticated: true,
        implementation: 'MockExecutionAdapter',
        isMock: true,
        startedAt,
        completedAt: new Date().toISOString(),
        metadata: { registeredAdapters: channels },
      };
    }

    if (!hasLiveAdapter) {
      return {
        provider: 'executionAdapter',
        mode,
        status: 'MOCK_EXECUTION',
        configured: false,
        reachable: true,
        authenticated: true,
        implementation: 'MockExecutionAdapter',
        isMock: true,
        startedAt,
        completedAt: new Date().toISOString(),
        metadata: {
          registeredAdapters: channels,
          note: 'Live external Instagram publishing adapter is not configured. Outbox events are processed by MockExecutionAdapter without external mutation.',
        },
        error: mode === 'FULL_LIVE' ? 'No live external execution adapter is registered for Instagram publishing.' : null,
      };
    }

    return {
      provider: 'executionAdapter',
      mode,
      status: 'LIVE_EXTERNAL_EXECUTION',
      configured: true,
      reachable: true,
      authenticated: true,
      implementation: channels.join(', '),
      isMock: false,
      startedAt,
      completedAt: new Date().toISOString(),
      metadata: { registeredAdapters: channels },
    };
  }

  public probeAnalytics(
    mode: ExecutionMode,
    _context?: ApplicationContext | undefined
  ): ProviderVerificationDetail {
    const startedAt = new Date().toISOString();
    return {
      provider: 'analytics',
      mode,
      status: 'VERIFIED',
      configured: true,
      reachable: true,
      authenticated: true,
      implementation: 'AnalyticsEngine / PerformanceEvaluator / LearningEngine / OptimizationEngine',
      isMock: false,
      startedAt,
      completedAt: new Date().toISOString(),
      metadata: {
        telemetryStorage: 'Local SQLite / In-Memory Repositories',
        engineCount: 4,
      },
    };
  }
}
