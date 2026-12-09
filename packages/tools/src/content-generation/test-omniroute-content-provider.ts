import assert from 'node:assert/strict';
import { OpenAICompatibleTransportError } from '@infloura/shared';
import {
  OpenAICompatibleContentGenerationProvider,
  createContentGenerationProvider,
  MockContentGenerationProvider,
  OllamaContentGenerationProvider,
  ModelOutputValidationError,
} from './index.js';
import type { ProviderGenerationInput } from './provider.interface.js';

function createMockStrategyInput(): ProviderGenerationInput {
  return {
    strategy: {
      id: 'str_test_1',
      opportunityId: 'opp_test_1',
      trendId: 'trd_test_1',
      title: 'Local-first AI automation',
      status: 'APPROVED',
      funnelStage: { primaryStage: 'TOFU', strategicIntent: 'Educate creators' },
      contentPillar: 'AI_AUTOMATION',
      positioning: {
        approach: 'EDUCATIONAL',
        coreMessage: 'Automate your workflow safely.',
        differentiator: 'Zero monthly SaaS fees',
      },
      narrativePattern: 'PROBLEM_SOLUTION',
      hookStrategy: {
        primaryHookAngle: 'Still doing this manually?',
        hookType: 'QUESTION',
        urgencyLevel: 'MEDIUM',
      },
      channelRecommendations: [
        {
          channel: 'INSTAGRAM',
          format: 'REEL',
          suitabilityScore: 92,
          rationale: 'High short-form engagement',
        },
      ],
      ctaStrategy: {
        ctaType: 'COMMENT_TRIGGER',
        primaryCta: 'Comment FLOW for the guide',
        suggestedKeywordTrigger: 'FLOW',
      },
      claimGovernance: {
        requiresProof: false,
        claimRisk: 'LOW',
        allowedClaimScope: 'PRODUCT_FACTS_ONLY',
        safetyNotes: [],
      },
      strategyScore: 88,
      variants: [],
      warnings: [],
      createdAt: new Date().toISOString(),
      evaluatedAt: new Date().toISOString(),
    } as any,
    contentType: 'INSTAGRAM_REEL',
    variant: 'EDUCATIONAL',
    brandVoice: {
      tone: 'Direct, practical, builder-focused',
      forbiddenWords: [],
      styleGuidelines: ['Keep sentences crisp'],
    } as any,
    verifiedProductFacts: [
      { id: 'fact_1', statement: 'Supports mock-safe Instagram workflows.', source: 'docs' },
    ] as any,
    formatConstraints: {
      maxCaptionLength: 2200,
      maxHashtags: 10,
      targetDurationSeconds: 20,
    } as any,
  };
}

function createValidReelPayloadJson(): Record<string, unknown> {
  return {
    title: 'Automate Creator Workflows Safely',
    hookText: 'Still manually replying to every single DM?',
    primaryBody: 'Here is how a governed workflow saves hours every week.',
    caption: 'Automate your workflow without losing control. Comment FLOW below.',
    callToActionText: 'Comment FLOW below to get the checklist.',
    keywordTrigger: 'FLOW',
    hashtags: ['#automation', '#creators'],
    visualSuggestions: ['Close up of dashboard', 'Split screen before and after'],
    structuredContent: {
      reelType: 'TUTORIAL',
      targetDurationSec: 20,
      hook: {
        spokenHook: 'Still manually replying to every single DM?',
        visualHook: 'Fast text punch-in',
        onScreenTitle: 'Stop Manual DMs',
      },
      beats: [
        {
          beatNumber: 1,
          spokenScript: 'First, connect your workflow trigger.',
          visualDirection: 'Screen recording of trigger setup',
          onScreenText: '1. Connect Trigger',
          timestampSeconds: '0:03-0:10',
        },
        {
          beatNumber: 2,
          spokenScript: 'Second, enable human approval before publishing.',
          visualDirection: 'Approval gate UI highlight',
          onScreenText: '2. Human Approval',
          timestampSeconds: '0:10-0:16',
        },
      ],
      callToAction: {
        spokenCta: 'Comment FLOW below to get the checklist.',
        keywordTrigger: 'FLOW',
        visualEnding: 'Arrow pointing to comments',
      },
      caption: 'Automate your workflow without losing control. Comment FLOW below.',
    },
  };
}

export async function runOmniRouteContentProviderTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 7;

  console.log('\nRunning OmniRoute Phase 1 Content Generation Provider Tests...\n');

  // 1. Successful JSON generation & metadata
  {
    let capturedAuth = '';
    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = (init?.headers || {}) as Record<string, string>;
      capturedAuth = headers['Authorization'] || '';
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify(createValidReelPayloadJson()),
              },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const provider = new OpenAICompatibleContentGenerationProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-content-key',
      model: 'gemini-2.0-flash',
      providerPrefix: 'omniroute',
      fetchFn: mockFetch,
    });

    const out = await provider.generateDraft(createMockStrategyInput());
    assert.strictEqual(capturedAuth, 'Bearer test-placeholder-content-key');
    assert.strictEqual(out.title, 'Automate Creator Workflows Safely');
    assert.strictEqual(out.generationMetadata.providerName, 'omniroute-gemini-2.0-flash');
    assert.strictEqual(out.generationMetadata.modelName, 'gemini-2.0-flash');
    assert.ok(out.generationMetadata.payloadHash.length === 64);
    testsPassed++;
    console.log('  [PASS] 1. Successful structured draft generation & metadata');
  }

  // 2. Markdown-fenced JSON extraction
  {
    const fenced = `Here is the generated JSON:\n\`\`\`json\n${JSON.stringify(createValidReelPayloadJson())}\n\`\`\``;
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: fenced }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const provider = new OpenAICompatibleContentGenerationProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-content-key',
      model: 'auto',
      supportsJsonResponseFormat: false,
      fetchFn: mockFetch,
    });

    const out = await provider.generateDraft(createMockStrategyInput());
    assert.strictEqual(out.keywordTrigger, 'FLOW');
    testsPassed++;
    console.log('  [PASS] 2. Markdown-fenced JSON extraction & responseFormat capability toggle');
  }

  // 3. Malformed / Zod-invalid model output throws ModelOutputValidationError without retry
  {
    let callCount = 0;
    const mockFetch: typeof fetch = async () => {
      callCount++;
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '{"title":"Only title"}' }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const provider = new OpenAICompatibleContentGenerationProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-content-key',
      model: 'auto',
      maxRetries: 2,
      fetchFn: mockFetch,
    });

    await assert.rejects(
      () => provider.generateDraft(createMockStrategyInput()),
      (err: unknown) => err instanceof ModelOutputValidationError
    );
    assert.strictEqual(callCount, 1);
    testsPassed++;
    console.log('  [PASS] 3. Invalid model output rejects with ModelOutputValidationError and no retry');
  }

  // 4. 401 authentication failure fails closed with secret redaction
  {
    let callCount = 0;
    const mockFetch: typeof fetch = async () => {
      callCount++;
      return new Response('Unauthorized test-placeholder-content-key', { status: 401 });
    };

    const provider = new OpenAICompatibleContentGenerationProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-content-key',
      model: 'auto',
      maxRetries: 2,
      fetchFn: mockFetch,
    });

    await assert.rejects(
      () => provider.generateDraft(createMockStrategyInput()),
      (err: unknown) => {
        assert.ok(err instanceof OpenAICompatibleTransportError);
        assert.strictEqual(err.errorType, 'AUTH');
        assert.ok(!err.message.includes('test-placeholder-content-key'));
        return true;
      }
    );
    assert.strictEqual(callCount, 1);
    testsPassed++;
    console.log('  [PASS] 4. 401 fails closed with no retry and redacts key');
  }

  // 5. Factory fail-closed on missing omniroute config
  {
    assert.throws(
      () =>
        createContentGenerationProvider(undefined, {
          INFLOURA_CONTENT_PROVIDER: 'omniroute',
          OMNIROUTE_BASE_URL: 'http://localhost:20128/v1',
          OMNIROUTE_MODEL: 'auto',
        } as unknown as NodeJS.ProcessEnv),
      /OMNIROUTE_API_KEY/
    );
    assert.throws(
      () =>
        createContentGenerationProvider(undefined, {
          INFLOURA_CONTENT_PROVIDER: 'openai_compatible',
          OMNIROUTE_API_KEY: 'test-key-1234',
        } as unknown as NodeJS.ProcessEnv),
      /OMNIROUTE_BASE_URL/
    );
    testsPassed++;
    console.log('  [PASS] 5. Content factory fails closed on missing gateway config');
  }

  // 6. Factory wires omniroute, mock, and ollama independently
  {
    const omni = createContentGenerationProvider(undefined, {
      INFLOURA_CONTENT_PROVIDER: 'omniroute',
      OMNIROUTE_BASE_URL: 'http://localhost:20128/v1',
      OMNIROUTE_API_KEY: 'test-key-123456',
      OMNIROUTE_MODEL: 'groq/llama-3.3-70b-versatile',
    } as unknown as NodeJS.ProcessEnv);
    assert.ok(omni instanceof OpenAICompatibleContentGenerationProvider);
    assert.strictEqual(omni.name, 'omniroute-groq/llama-3.3-70b-versatile');

    const mock = createContentGenerationProvider(undefined, {} as unknown as NodeJS.ProcessEnv);
    assert.ok(mock instanceof MockContentGenerationProvider);

    const ollama = createContentGenerationProvider(undefined, {
      INFLOURA_CONTENT_PROVIDER: 'ollama',
      OLLAMA_MODEL: 'llama3.2',
    } as unknown as NodeJS.ProcessEnv);
    assert.ok(ollama instanceof OllamaContentGenerationProvider);
    testsPassed++;
    console.log('  [PASS] 6. Content factory wires omniroute, mock, and ollama');
  }

  // 7. 429 retry recovery in content generation adapter
  {
    let attempts = 0;
    const mockFetch: typeof fetch = async () => {
      attempts++;
      if (attempts === 1) {
        return new Response('Rate limited', { status: 429, headers: { 'retry-after': '0' } });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: JSON.stringify(createValidReelPayloadJson()) }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const provider = new OpenAICompatibleContentGenerationProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-content-key',
      model: 'auto',
      maxRetries: 2,
      retryBaseDelayMs: 5,
      fetchFn: mockFetch,
    });

    const out = await provider.generateDraft(createMockStrategyInput());
    assert.strictEqual(attempts, 2);
    assert.strictEqual(out.title, 'Automate Creator Workflows Safely');
    testsPassed++;
    console.log('  [PASS] 7. Content generation 429 Retry-After recovery');
  }

  console.log(`\nOmniRoute Content Provider Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (
  process.argv[1]?.endsWith('test-omniroute-content-provider.ts') ||
  process.argv[1]?.endsWith('test-omniroute-content-provider.js')
) {
  runOmniRouteContentProviderTests()
    .then((res) => process.exit(res.success ? 0 : 1))
    .catch((err) => {
      console.error('OmniRoute Content Provider Tests failed:', err);
      process.exit(1);
    });
}
