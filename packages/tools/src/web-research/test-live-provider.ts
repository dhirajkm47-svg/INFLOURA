import { TavilyWebResearchProvider } from './tavily-provider.js';
import { WebResearchTool } from './tool.js';
import type { ToolContext } from '../types/index.js';

/**
 * Opt-In Live Smoke Test for Tavily Search Provider
 * Executes live search ONLY if TAVILY_API_KEY is explicitly configured in environment.
 * Never leaks or prints the API key.
 */
export async function runLiveTavilySmokeTest(): Promise<{
  executed: boolean;
  success: boolean;
  message: string;
  resultCount?: number;
}> {
  const apiKey = process.env.TAVILY_API_KEY;

  if (!apiKey || apiKey.trim().length === 0) {
    console.log('[SKIP] Live Tavily smoke test skipped: TAVILY_API_KEY environment variable is not configured.');
    return {
      executed: false,
      success: true,
      message: 'Skipped: TAVILY_API_KEY not configured.',
    };
  }

  console.log('[LIVE TEST] TAVILY_API_KEY detected. Executing live web research query...');

  const provider = new TavilyWebResearchProvider({
    apiKey: apiKey.trim(),
    timeoutMs: 15000,
    maxRetries: 1,
  });

  const tool = new WebResearchTool({ provider });

  const context: ToolContext = {
    executionId: `live_exec_${Date.now()}`,
    taskId: `live_task_${Date.now()}`,
    correlationId: `live_corr_${Date.now()}`,
    identity: {
      subject: 'live_test_runner',
      scopes: ['research:web:read'],
    },
    timeoutMs: 15000,
  };

  try {
    const result = await tool.execute(
      {
        query: 'Instagram DM automation creator marketing trends',
        intent: 'MARKETING_TREND',
        freshness: 'MONTH',
        maxResults: 3,
        locale: 'en-US',
      },
      context
    );

    if (!result || !Array.isArray(result.results) || result.results.length === 0) {
      throw new Error('Live search succeeded but returned zero results.');
    }

    if (!result.evidence || result.evidence.length === 0) {
      throw new Error('Live search succeeded but produced zero evidence citations.');
    }

    // Validate URLs in results
    for (const item of result.results) {
      if (!item.url.startsWith('http://') && !item.url.startsWith('https://')) {
        throw new Error(`Invalid URL scheme in live search result: '${item.url}'`);
      }
      if (!item.domain || item.domain.length === 0) {
        throw new Error(`Missing domain in live search result for URL '${item.url}'`);
      }
    }

    console.log('Live Web Research Smoke Test PASSED:', {
      query: result.query,
      resultsCount: result.results.length,
      evidenceCount: result.evidence.length,
      domainsFound: result.results.map((r) => r.domain),
      durationMs: result.metadata.durationMs,
    });

    return {
      executed: true,
      success: true,
      message: `Live search succeeded with ${result.results.length} results.`,
      resultCount: result.results.length,
    };
  } catch (err: any) {
    console.error('Live Web Research Smoke Test FAILED:', err.message);
    return {
      executed: true,
      success: false,
      message: `Live search failed: ${err.message}`,
    };
  }
}

// Self-executing runner when executed directly
if (
  process.argv[1]?.endsWith('test-live-provider.ts') ||
  process.argv[1]?.endsWith('test-live-provider.js')
) {
  runLiveTavilySmokeTest().then((res) => {
    if (!res.success) {
      process.exit(1);
    }
  });
}
