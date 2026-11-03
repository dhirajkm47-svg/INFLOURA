import {
  OllamaContentGenerationProvider,
  extractJsonCandidate,
  ModelOutputValidationError,
  ContentGenerationEngine,
  mockStrategyReel,
} from './content-generation/index.js';
import type { IContentGenerationProvider, ProviderGenerationInput, ProviderGenerationOutput } from './content-generation/provider.interface.js';

/**
 * Step 40 Verification Test Suite
 * Tests resilient JSON extraction, markdown code-fence parsing,
 * ambiguous JSON candidate rejection, schema validation preservation,
 * and graceful fallback when optional secondary variant generation fails.
 */
export async function runStep40Tests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 11;

  const samplePromptInput: ProviderGenerationInput = {
    strategy: mockStrategyReel,
    contentType: 'INSTAGRAM_REEL',
    variant: 'DIRECT',
    brandVoice: {
      tone: 'EMPOWERING_PRACTICAL',
      targetReadingGradeLevel: 7,
      styleGuidelines: {
        useShortParagraphs: true,
        avoidFluffAndBuzzwords: true,
        leadWithProblemOrInsight: true,
        emphasizeTimeSavingsAndSpeed: true,
      },
      forbiddenWords: ['revolutionary', 'game-changing'],
    },
    verifiedProductFacts: [],
    formatConstraints: {
      maxCaptionLength: 2200,
      maxReelDurationSeconds: 60,
      minReelBeats: 2,
      maxReelBeats: 6,
      minCarouselSlides: 3,
      maxCarouselSlides: 10,
      requireKeywordCta: true,
    },
  };

  const validReelData = {
    title: 'How to Automate Instagram DMs in 2026',
    hookText: 'Stop manually answering every Instagram DM.',
    primaryBody: 'Here is how high-growth creators automate outbound lead capture using official Meta APIs.',
    caption: 'Save 10+ hours a week with automated DM funnels built on official Meta APIs.',
    callToActionText: 'Comment FLOW below to get the free setup guide.',
    keywordTrigger: 'FLOW',
    hashtags: ['#InstagramMarketing', '#CreatorEconomy', '#DMAugmentation', '#SaaS'],
    visualSuggestions: ['Close-up of notification screen', 'Diagram of webhook event handling'],
    structuredContent: {
      hook: {
        spokenHook: 'Stop manually answering every single DM.',
        visualHook: 'Close up screen showing inbox overflow',
        onScreenTitle: 'Automate Your DMs',
      },
      beats: [
        {
          beatNumber: 1,
          timestampSeconds: '0:00 - 0:05',
          spokenScript: 'If you are answering DMs by hand, you are losing 80% of warm leads.',
          visualDirection: 'Screen recording showing manual chat fatigue',
          onScreenText: 'The Manual DM Problem',
        },
        {
          beatNumber: 2,
          timestampSeconds: '0:05 - 0:15',
          spokenScript: 'InstaFlow listens for keyword triggers and delivers resources instantly.',
          visualDirection: 'Show automated response popup on screen',
          onScreenText: 'Instant Keyword Triggers',
        },
      ],
      callToAction: {
        spokenCta: 'Comment FLOW below to get the free setup guide.',
        keywordTrigger: 'FLOW',
        visualEnding: 'Screen showing keyword trigger guide download',
      },
      caption: 'Save 10+ hours a week with automated DM funnels built on official Meta APIs.',
      suggestedAudioType: 'TALKING_HEAD' as const,
    },
  };

  // -------------------------------------------------------------
  // Test 1: Raw valid JSON parses successfully
  // -------------------------------------------------------------
  const rawJson = JSON.stringify(validReelData);
  const candidate1 = extractJsonCandidate(rawJson);
  const parsed1 = JSON.parse(candidate1);
  if (parsed1.title !== validReelData.title || parsed1.hookText !== validReelData.hookText) {
    throw new Error('Test 1 failed: Raw valid JSON not extracted properly');
  }
  passed++;
  console.log('✓ Test 1 Passed: Raw valid JSON parses successfully');

  // -------------------------------------------------------------
  // Test 2: Valid JSON in a ```json code fence parses successfully
  // -------------------------------------------------------------
  const markdownFencedJson = `\`\`\`json\n${JSON.stringify(validReelData, null, 2)}\n\`\`\``;
  const candidate2 = extractJsonCandidate(markdownFencedJson);
  const parsed2 = JSON.parse(candidate2);
  if (parsed2.title !== validReelData.title || parsed2.structuredContent.beats.length !== 2) {
    throw new Error('Test 2 failed: ```json fenced JSON not extracted properly');
  }
  passed++;
  console.log('✓ Test 2 Passed: JSON wrapped in ```json code fence parses successfully');

  // -------------------------------------------------------------
  // Test 3: Valid JSON in a plain ``` code fence parses successfully
  // -------------------------------------------------------------
  const plainFencedJson = `\`\`\`\n${JSON.stringify(validReelData)}\n\`\`\``;
  const candidate3 = extractJsonCandidate(plainFencedJson);
  const parsed3 = JSON.parse(candidate3);
  if (parsed3.callToActionText !== validReelData.callToActionText) {
    throw new Error('Test 3 failed: Plain fenced JSON not extracted properly');
  }
  passed++;
  console.log('✓ Test 3 Passed: JSON wrapped in plain ``` code fence parses successfully');

  // -------------------------------------------------------------
  // Test 4: JSON surrounded by ordinary explanatory prose
  // -------------------------------------------------------------
  const proseJson = `Here is the requested Instagram Reel copy:\n\n${JSON.stringify(validReelData)}\n\nLet me know if you need revisions!`;
  const candidate4 = extractJsonCandidate(proseJson);
  const parsed4 = JSON.parse(candidate4);
  if (parsed4.title !== validReelData.title) {
    throw new Error('Test 4 failed: JSON surrounded by prose not extracted properly');
  }
  passed++;
  console.log('✓ Test 4 Passed: JSON surrounded by explanatory prose is safely identified and extracted');

  // -------------------------------------------------------------
  // Test 5: Malformed JSON syntax is rejected
  // -------------------------------------------------------------
  let malformedCaught = false;
  try {
    const malformed = 'Here is the output: { "title": "Missing closing quote, "hookText": 123 }';
    const cand = extractJsonCandidate(malformed);
    JSON.parse(cand);
  } catch (err: any) {
    if (err instanceof ModelOutputValidationError || err instanceof SyntaxError) {
      malformedCaught = true;
    }
  }
  if (!malformedCaught) {
    throw new Error('Test 5 failed: Malformed JSON was not rejected');
  }
  passed++;
  console.log('✓ Test 5 Passed: Malformed JSON syntax is rejected safely');

  // -------------------------------------------------------------
  // Test 6: Multiple ambiguous JSON objects in text are rejected
  // -------------------------------------------------------------
  let ambiguousCaught = false;
  try {
    const multipleObjects = `Option A: {"title": "A"} and Option B: {"title": "B"}`;
    extractJsonCandidate(multipleObjects);
  } catch (err: any) {
    if (err instanceof ModelOutputValidationError && err.message.includes('multiple ambiguous')) {
      ambiguousCaught = true;
    }
  }
  if (!ambiguousCaught) {
    throw new Error('Test 6 failed: Ambiguous multiple JSON objects were not rejected');
  }
  passed++;
  console.log('✓ Test 6 Passed: Ambiguous multiple JSON objects are rejected safely');

  // -------------------------------------------------------------
  // Test 7: Valid JSON with invalid schema fields is rejected by Zod
  // -------------------------------------------------------------
  const providerWithInvalidSchema = new OllamaContentGenerationProvider({
    model: 'llama3.2',
    fetchFn: async () => new Response(
      JSON.stringify({
        model: 'llama3.2',
        response: `\`\`\`json\n${JSON.stringify({
          title: 'Valid title',
          // missing hookText, primaryBody, caption, etc.
        })}\n\`\`\``,
        done: true,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    ),
  });

  let schemaValidationCaught = false;
  try {
    await providerWithInvalidSchema.generateDraft(samplePromptInput);
  } catch (err: any) {
    if (err instanceof ModelOutputValidationError && err.message.includes('failed top-level schema validation')) {
      schemaValidationCaught = true;
    }
  }
  if (!schemaValidationCaught) {
    throw new Error('Test 7 failed: Invalid schema fields were not rejected by Zod validation');
  }
  passed++;
  console.log('✓ Test 7 Passed: Valid JSON with missing schema fields is rejected by Zod validation');

  // -------------------------------------------------------------
  // Test 8: Primary succeeds while optional alternative fails: primary remains available
  // -------------------------------------------------------------
  let callCount = 0;
  const mockFlakyProvider: IContentGenerationProvider = {
    name: 'mock-flaky-provider',
    generateDraft: async (input: ProviderGenerationInput): Promise<ProviderGenerationOutput> => {
      callCount++;
      if (input.variant === 'DIRECT') {
        return {
          title: validReelData.title,
          hookText: validReelData.hookText,
          primaryBody: validReelData.primaryBody,
          caption: validReelData.caption,
          callToActionText: validReelData.callToActionText,
          keywordTrigger: validReelData.keywordTrigger,
          hashtags: validReelData.hashtags,
          visualSuggestions: validReelData.visualSuggestions,
          structuredContent: validReelData.structuredContent,
          generationMetadata: {
            providerName: 'mock-flaky',
            modelName: 'flaky-model',
            durationMs: 15,
            payloadHash: 'hash-primary',
          },
        };
      }
      // Alternative variant fails
      throw new Error('Ollama out of memory on secondary variant generation');
    },
  };

  const engineWithFallback = new ContentGenerationEngine(mockFlakyProvider);
  const result8 = await engineWithFallback.generate({
    strategy: mockStrategyReel,
    requestedVariant: 'DIRECT',
  });

  if (!result8.content || result8.content.status !== 'NEEDS_REVIEW' || result8.content.title !== validReelData.title) {
    throw new Error('Test 8 failed: Primary draft was not preserved when alternative failed');
  }
  if (result8.executionVariants.length !== 0) {
    throw new Error('Test 8 failed: executionVariants should be empty when alternative fails');
  }
  const hasWarning = result8.warnings.some((w) => w.includes('Optional alternative variant (STORYTELLING) generation failed'));
  if (!hasWarning) {
    throw new Error('Test 8 failed: Diagnostic warning was not recorded in result warnings');
  }
  passed++;
  console.log('✓ Test 8 Passed: Primary draft is preserved when secondary variant fails');

  // -------------------------------------------------------------
  // Test 9: Primary generation fails: entire operation fails
  // -------------------------------------------------------------
  const mockFailingPrimaryProvider: IContentGenerationProvider = {
    name: 'mock-failing-primary',
    generateDraft: async () => {
      throw new Error('Primary generation server unreachable');
    },
  };

  const engineFailingPrimary = new ContentGenerationEngine(mockFailingPrimaryProvider);
  let primaryFailCaught = false;
  try {
    await engineFailingPrimary.generate({
      strategy: mockStrategyReel,
      requestedVariant: 'DIRECT',
    });
  } catch (err: any) {
    if (err.message.includes('Primary generation server unreachable')) {
      primaryFailCaught = true;
    }
  }
  if (!primaryFailCaught) {
    throw new Error('Test 9 failed: Primary failure was improperly swallowed');
  }
  passed++;
  console.log('✓ Test 9 Passed: Primary generation failure is properly thrown and not swallowed');

  // -------------------------------------------------------------
  // Test 10: Caller cancellation during alternative generation is rethrown
  // -------------------------------------------------------------
  const mockAbortingProvider: IContentGenerationProvider = {
    name: 'mock-aborting-provider',
    generateDraft: async (input: ProviderGenerationInput): Promise<ProviderGenerationOutput> => {
      if (input.variant === 'DIRECT') {
        return {
          title: validReelData.title,
          hookText: validReelData.hookText,
          primaryBody: validReelData.primaryBody,
          caption: validReelData.caption,
          callToActionText: validReelData.callToActionText,
          keywordTrigger: validReelData.keywordTrigger,
          hashtags: validReelData.hashtags,
          visualSuggestions: validReelData.visualSuggestions,
          structuredContent: validReelData.structuredContent,
          generationMetadata: {
            providerName: 'mock-aborting',
            modelName: 'aborting-model',
            durationMs: 15,
            payloadHash: 'hash-abort',
          },
        };
      }
      const abortError = new Error('Operation was cancelled by user');
      abortError.name = 'AbortError';
      throw abortError;
    },
  };

  const engineWithAbort = new ContentGenerationEngine(mockAbortingProvider);
  let abortCaught = false;
  try {
    await engineWithAbort.generate({
      strategy: mockStrategyReel,
      requestedVariant: 'DIRECT',
    });
  } catch (err: any) {
    if (err.name === 'AbortError' || err.message.includes('cancelled')) {
      abortCaught = true;
    }
  }
  if (!abortCaught) {
    throw new Error('Test 10 failed: Cancellation during alternative generation was swallowed');
  }
  passed++;
  console.log('✓ Test 10 Passed: Caller cancellation during alternative generation is rethrown');

  // -------------------------------------------------------------
  // Test 11: End-to-end Ollama provider with Markdown code block
  // -------------------------------------------------------------
  const providerWithMarkdownOutput = new OllamaContentGenerationProvider({
    model: 'llama3.2',
    fetchFn: async () => new Response(
      JSON.stringify({
        model: 'llama3.2',
        response: `\`\`\`json\n${JSON.stringify(validReelData)}\n\`\`\``,
        done: true,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    ),
  });

  const fullEngine = new ContentGenerationEngine(providerWithMarkdownOutput);
  const fullResult = await fullEngine.generate({
    strategy: mockStrategyReel,
    requestedVariant: 'DIRECT',
  });

  if (
    !fullResult.content ||
    fullResult.content.status !== 'NEEDS_REVIEW' ||
    fullResult.content.title !== validReelData.title ||
    fullResult.content.qualityReport.overallScore < 75
  ) {
    throw new Error('Test 11 failed: E2E Markdown-wrapped Ollama generation did not produce valid draft');
  }
  passed++;
  console.log('✓ Test 11 Passed: End-to-end Markdown-fenced Ollama generation produces verified draft in NEEDS_REVIEW');

  return { passed, total };
}

// Run if executed directly
if (process.argv[1]?.includes('test-step40-ollama-robustness')) {
  runStep40Tests()
    .then(({ passed, total }) => {
      console.log(`\n========================================`);
      console.log(`Step 40 Verification Summary: ${passed}/${total} tests passed.`);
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
