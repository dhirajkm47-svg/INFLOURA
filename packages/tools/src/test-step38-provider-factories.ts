import { createApplicationContext } from './app-container.js';
import type { IWebResearchProvider } from './web-research/provider.interface.js';
import type { IContentGenerationProvider } from './content-generation/provider.interface.js';
import { WebResearchTool } from './web-research/tool.js';
import { MockWebResearchProvider } from './web-research/mock-provider.js';
import { ContentGenerationEngine } from './content-generation/engine.js';

/**
 * Step 38 Verification Test Suite
 * Validates dynamic provider factory wiring, fail-closed configuration enforcement,
 * and dependency injection override semantics in ApplicationContext.
 */
export async function runStep38Tests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 18;

  const originalEnv = { ...process.env };

  function restoreEnv() {
    process.env = { ...originalEnv };
  }

  function cleanEnv() {
    delete process.env.INFLOURA_SEARCH_PROVIDER;
    delete process.env.TAVILY_API_KEY;
    delete process.env.TAVILY_API_URL;
    delete process.env.SEARXNG_URL;
    delete process.env.INFLOURA_CONTENT_PROVIDER;
    delete process.env.OLLAMA_MODEL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.NODE_ENV;
    delete process.env.INFLOURA_ALLOW_MOCK_RESEARCH;
  }

  try {
    // -------------------------------------------------------------
    // Test 1: Default environment returns mock providers seamlessly
    // -------------------------------------------------------------
    cleanEnv();
    const defaultCtx = createApplicationContext();
    if (!defaultCtx.webResearchTool || !defaultCtx.contentGenerationEngine) {
      throw new Error('Test 1 failed: Default context missing tools/engines');
    }
    const defaultAvailability = await defaultCtx.webResearchTool.checkAvailability();
    if (defaultAvailability !== 'AVAILABLE') {
      throw new Error(`Test 1 failed: Expected 'AVAILABLE', got ${defaultAvailability}`);
    }
    passed++;
    console.log('✓ Test 1 Passed: Default environment initializes with mock providers');

    // -------------------------------------------------------------
    // Test 2: Explicit MOCK configuration
    // -------------------------------------------------------------
    cleanEnv();
    process.env.INFLOURA_SEARCH_PROVIDER = 'mock';
    process.env.INFLOURA_CONTENT_PROVIDER = 'mock';
    const explicitMockCtx = createApplicationContext();
    if (!explicitMockCtx.webResearchTool || !explicitMockCtx.contentGenerationEngine) {
      throw new Error('Test 2 failed: Explicit mock context missing tools/engines');
    }
    const explicitAvailability = await explicitMockCtx.webResearchTool.checkAvailability();
    if (explicitAvailability !== 'AVAILABLE') {
      throw new Error(`Test 2 failed: Expected 'AVAILABLE', got ${explicitAvailability}`);
    }
    passed++;
    console.log('✓ Test 2 Passed: Explicit MOCK configuration initializes properly');

    // -------------------------------------------------------------
    // Test 3: Live Ollama content provider configuration
    // -------------------------------------------------------------
    cleanEnv();
    process.env.INFLOURA_CONTENT_PROVIDER = 'ollama';
    process.env.OLLAMA_MODEL = 'llama3.2';
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
    const ollamaCtx = createApplicationContext();
    if (!ollamaCtx.contentGenerationEngine) {
      throw new Error('Test 3 failed: Ollama content engine not created');
    }
    passed++;
    console.log('✓ Test 3 Passed: Live Ollama content provider resolves from environment');

    // -------------------------------------------------------------
    // Test 4: Live SearxNG search provider configuration
    // -------------------------------------------------------------
    cleanEnv();
    process.env.INFLOURA_SEARCH_PROVIDER = 'searxng';
    process.env.SEARXNG_URL = 'http://localhost:8080';
    const searxngCtx = createApplicationContext();
    if (!searxngCtx.webResearchTool) {
      throw new Error('Test 4 failed: Searxng research tool not created');
    }
    passed++;
    console.log('✓ Test 4 Passed: Live SearxNG search provider resolves from environment');

    // -------------------------------------------------------------
    // Test 5: Live Tavily search provider configuration
    // -------------------------------------------------------------
    cleanEnv();
    process.env.INFLOURA_SEARCH_PROVIDER = 'tavily';
    process.env.TAVILY_API_KEY = 'tvly-step38-test-key-valid';
    const tavilyCtx = createApplicationContext();
    if (!tavilyCtx.webResearchTool) {
      throw new Error('Test 5 failed: Tavily research tool not created');
    }
    passed++;
    console.log('✓ Test 5 Passed: Live Tavily search provider resolves from environment');

    // -------------------------------------------------------------
    // Test 6: Fail-closed: Missing OLLAMA_MODEL when provider is ollama
    // -------------------------------------------------------------
    cleanEnv();
    process.env.INFLOURA_CONTENT_PROVIDER = 'ollama';
    delete process.env.OLLAMA_MODEL;
    let test6FailedAsExpected = false;
    try {
      createApplicationContext();
    } catch (err: any) {
      if (err.message.includes('OLLAMA_MODEL is missing or empty')) {
        test6FailedAsExpected = true;
      }
    }
    if (!test6FailedAsExpected) {
      throw new Error('Test 6 failed: Did not throw expected error for missing OLLAMA_MODEL');
    }
    passed++;
    console.log('✓ Test 6 Passed: Fail-closed when OLLAMA_MODEL is missing');

    // -------------------------------------------------------------
    // Test 7: Fail-closed: Missing TAVILY_API_KEY when provider is tavily
    // -------------------------------------------------------------
    cleanEnv();
    process.env.INFLOURA_SEARCH_PROVIDER = 'tavily';
    delete process.env.TAVILY_API_KEY;
    let test7FailedAsExpected = false;
    try {
      createApplicationContext();
    } catch (err: any) {
      if (err.message.includes('TAVILY_API_KEY is missing or empty')) {
        test7FailedAsExpected = true;
      }
    }
    if (!test7FailedAsExpected) {
      throw new Error('Test 7 failed: Did not throw expected error for missing TAVILY_API_KEY');
    }
    passed++;
    console.log('✓ Test 7 Passed: Fail-closed when TAVILY_API_KEY is missing');

    // -------------------------------------------------------------
    // Test 8: Fail-closed: Missing SEARXNG_URL when provider is searxng
    // -------------------------------------------------------------
    cleanEnv();
    process.env.INFLOURA_SEARCH_PROVIDER = 'searxng';
    delete process.env.SEARXNG_URL;
    let test8FailedAsExpected = false;
    try {
      createApplicationContext();
    } catch (err: any) {
      if (err.message.includes('SEARXNG_URL is missing or empty')) {
        test8FailedAsExpected = true;
      }
    }
    if (!test8FailedAsExpected) {
      throw new Error('Test 8 failed: Did not throw expected error for missing SEARXNG_URL');
    }
    passed++;
    console.log('✓ Test 8 Passed: Fail-closed when SEARXNG_URL is missing');

    // -------------------------------------------------------------
    // Test 9: Fail-closed: Unsupported search provider
    // -------------------------------------------------------------
    cleanEnv();
    process.env.INFLOURA_SEARCH_PROVIDER = 'unsupported_engine';
    let test9FailedAsExpected = false;
    try {
      createApplicationContext();
    } catch (err: any) {
      if (err.message.includes('Invalid enum value') || err.message.includes('Unsupported provider') || err.name === 'ZodError') {
        test9FailedAsExpected = true;
      }
    }
    if (!test9FailedAsExpected) {
      throw new Error('Test 9 failed: Did not throw expected error for unsupported search provider');
    }
    passed++;
    console.log('✓ Test 9 Passed: Fail-closed for unsupported search provider');

    // -------------------------------------------------------------
    // Test 10: Fail-closed: Unsupported content provider
    // -------------------------------------------------------------
    cleanEnv();
    process.env.INFLOURA_CONTENT_PROVIDER = 'unsupported_llm';
    let test10FailedAsExpected = false;
    try {
      createApplicationContext();
    } catch (err: any) {
      if (err.message.includes('Invalid enum value') || err.message.includes('Unsupported provider') || err.name === 'ZodError') {
        test10FailedAsExpected = true;
      }
    }
    if (!test10FailedAsExpected) {
      throw new Error('Test 10 failed: Did not throw expected error for unsupported content provider');
    }
    passed++;
    console.log('✓ Test 10 Passed: Fail-closed for unsupported content provider');

    // -------------------------------------------------------------
    // Test 11: Explicit provider injection overrides environment
    // -------------------------------------------------------------
    cleanEnv();
    // Set invalid env that would otherwise throw
    process.env.INFLOURA_SEARCH_PROVIDER = 'tavily';
    delete process.env.TAVILY_API_KEY;
    process.env.INFLOURA_CONTENT_PROVIDER = 'ollama';
    delete process.env.OLLAMA_MODEL;

    const customSearchProvider: IWebResearchProvider = {
      name: 'custom-search',
      version: '1.0.0',
      search: async () => {
        return { query: 'test', results: [], totalResults: 0 };
      },
      checkAvailability: async () => 'DISABLED',
    };

    const customContentProvider: IContentGenerationProvider = {
      name: 'custom-content',
      generateDraft: async () => {
        return {
          title: 'Custom Title',
          hookText: 'Custom Hook',
          primaryBody: 'Custom Body',
          caption: 'Custom Caption',
          callToActionText: 'Custom CTA',
          hashtags: ['#custom'],
          visualSuggestions: ['Custom Visual'],
          structuredContent: {
            hook: {
              spokenHook: 'Stop wasting hours manually DMing creators.',
              visualHook: 'Screen showing creator inbox',
              onScreenTitle: 'Automate Creator Growth',
            },
            beats: [
              {
                beatNumber: 1,
                timestampSeconds: '0-5s',
                spokenScript: 'Here is the secret to scaling creator campaigns.',
                visualDirection: 'Dashboard screen walkthrough',
                onScreenText: 'Automated Outreach',
              },
              {
                beatNumber: 2,
                timestampSeconds: '5-15s',
                spokenScript: 'InstaFlow handles automated outbound messaging.',
                visualDirection: 'Show analytics chart',
                onScreenText: 'Scale Faster',
              },
            ],
            callToAction: {
              spokenCta: 'Comment FLOW to test it now.',
              visualEnding: 'End screen with CTA link',
              keywordTrigger: 'FLOW',
            },
            suggestedAudioType: 'TRENDING_VOICEOVER',
            caption: 'Scale creator partnerships with InstaFlow #saas',
          },
          generationMetadata: {
            providerName: 'custom-content',
            modelName: 'custom-v1',
            durationMs: 5,
            payloadHash: 'hash-123',
          },
        };
      },
    };

    const injectedCtx = createApplicationContext({
      webResearchProvider: customSearchProvider,
      contentGenerationProvider: customContentProvider,
    });

    const checkAvail = await injectedCtx.webResearchTool.checkAvailability();
    if (checkAvail !== 'DISABLED') {
      throw new Error(`Test 11 failed: Expected 'DISABLED', got ${checkAvail}`);
    }
    passed++;
    console.log('✓ Test 11 Passed: Explicit provider injection overrides environment resolution');

    // -------------------------------------------------------------
    // Test 12: Explicit tool/engine injection overrides provider resolution
    // -------------------------------------------------------------
    cleanEnv();
    const explicitTool = new WebResearchTool({ provider: customSearchProvider });
    const explicitEngine = new ContentGenerationEngine(customContentProvider);

    const explicitCtx = createApplicationContext({
      webResearchTool: explicitTool,
      contentGenerationEngine: explicitEngine,
    });

    if (explicitCtx.webResearchTool !== explicitTool) {
      throw new Error('Test 12 failed: explicit webResearchTool was not preserved');
    }
    if (explicitCtx.contentGenerationEngine !== explicitEngine) {
      throw new Error('Test 12 failed: explicit contentGenerationEngine was not preserved');
    }
    passed++;
    console.log('✓ Test 12 Passed: Explicit tool/engine instances are preserved directly');

    // -------------------------------------------------------------
    // Test 13: DI Case 1 - Injected real tool in production without search env vars
    // -------------------------------------------------------------
    cleanEnv();
    process.env.NODE_ENV = 'production';
    const customRealProvider: IWebResearchProvider = {
      name: 'custom-real-search',
      version: '1.0.0',
      search: async () => ({ query: 'test', results: [], totalResults: 0 }),
      checkAvailability: async () => 'AVAILABLE',
    };
    const realTool = new WebResearchTool({ provider: customRealProvider });
    const ctx13 = createApplicationContext({ webResearchTool: realTool });
    if (ctx13.webResearchTool !== realTool || ctx13.webResearchTool.getProvider().name !== 'custom-real-search') {
      throw new Error('Test 13 failed: Injected real tool was not preserved in production');
    }
    passed++;
    console.log('✓ Test 13 Passed: Injected real tool succeeds in production without default search provider config');

    // -------------------------------------------------------------
    // Test 14: DI Case 2 - Injected Mock tool in production throws
    // -------------------------------------------------------------
    cleanEnv();
    process.env.NODE_ENV = 'production';
    const mockTool = new WebResearchTool({ provider: new MockWebResearchProvider() });
    let threw14 = false;
    try {
      createApplicationContext({ webResearchTool: mockTool });
    } catch (err: any) {
      if (err.message.includes('Mock web research provider is forbidden in production')) {
        threw14 = true;
      }
    }
    if (!threw14) {
      throw new Error('Test 14 failed: Injected Mock tool did not fail-closed in production');
    }
    passed++;
    console.log('✓ Test 14 Passed: Injected Mock tool fails closed in production');

    // -------------------------------------------------------------
    // Test 15: DI Case 3 - Injected real provider in production without search env vars
    // -------------------------------------------------------------
    cleanEnv();
    process.env.NODE_ENV = 'production';
    const ctx15 = createApplicationContext({ webResearchProvider: customRealProvider });
    if (ctx15.webResearchTool.getProvider() !== customRealProvider) {
      throw new Error('Test 15 failed: Injected real provider was not wrapped in webResearchTool');
    }
    passed++;
    console.log('✓ Test 15 Passed: Injected real provider succeeds in production without search env vars');

    // -------------------------------------------------------------
    // Test 16: DI Case 4 - Injected Mock provider in production throws
    // -------------------------------------------------------------
    cleanEnv();
    process.env.NODE_ENV = 'production';
    let threw16 = false;
    try {
      createApplicationContext({ webResearchProvider: new MockWebResearchProvider() });
    } catch (err: any) {
      if (err.message.includes('Mock web research provider is forbidden in production')) {
        threw16 = true;
      }
    }
    if (!threw16) {
      throw new Error('Test 16 failed: Injected Mock provider did not fail-closed in production');
    }
    passed++;
    console.log('✓ Test 16 Passed: Injected Mock provider fails closed in production');

    // -------------------------------------------------------------
    // Test 17: DI Case 5 - Conflicting injections in production
    // -------------------------------------------------------------
    cleanEnv();
    process.env.NODE_ENV = 'production';
    let threw17A = false;
    try {
      createApplicationContext({ webResearchTool: realTool, webResearchProvider: new MockWebResearchProvider() });
    } catch (err: any) {
      if (err.message.includes('Mock web research provider is forbidden in production')) {
        threw17A = true;
      }
    }
    if (!threw17A) {
      throw new Error('Test 17 failed: Real tool + Mock provider did not fail-closed in production');
    }

    let threw17B = false;
    try {
      createApplicationContext({ webResearchTool: mockTool, webResearchProvider: customRealProvider });
    } catch (err: any) {
      if (err.message.includes('Mock web research provider is forbidden in production')) {
        threw17B = true;
      }
    }
    if (!threw17B) {
      throw new Error('Test 17 failed: Mock tool + Real provider did not fail-closed in production');
    }

    const realProvB: IWebResearchProvider = {
      name: 'real-provider-b',
      version: '1.0.0',
      search: async () => ({ query: 'test', results: [], totalResults: 0 }),
      checkAvailability: async () => 'AVAILABLE',
    };
    const ctx17C = createApplicationContext({ webResearchTool: realTool, webResearchProvider: realProvB });
    if (ctx17C.webResearchTool !== realTool || ctx17C.webResearchTool.getProvider() !== customRealProvider) {
      throw new Error('Test 17 failed: Real tool should take precedence over real provider');
    }
    passed++;
    console.log('✓ Test 17 Passed: Conflicting provider identities evaluated and enforced safely');

    // -------------------------------------------------------------
    // Test 18: DI Case 6 - Explicit production Mock opt-in
    // -------------------------------------------------------------
    cleanEnv();
    process.env.NODE_ENV = 'production';
    process.env.INFLOURA_ALLOW_MOCK_RESEARCH = 'true';
    const ctx18Tool = createApplicationContext({ webResearchTool: mockTool });
    const ctx18Prov = createApplicationContext({ webResearchProvider: new MockWebResearchProvider() });
    if (!ctx18Tool.webResearchTool || !ctx18Prov.webResearchTool) {
      throw new Error('Test 18 failed: Explicit opt-in did not allow mock tool/provider in production');
    }
    passed++;
    console.log('✓ Test 18 Passed: Explicit production Mock opt-in honored for injected tool and provider');

  } finally {
    restoreEnv();
  }

  return { passed, total };
}

// Run when executed directly
if (process.argv[1]?.includes('test-step38-provider-factories')) {
  runStep38Tests()
    .then(({ passed, total }) => {
      console.log(`\n========================================`);
      console.log(`Step 38 Verification Summary: ${passed}/${total} tests passed.`);
      console.log(`========================================\n`);
      if (passed !== total) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Test suite execution failed:', err);
      process.exit(1);
    });
}
