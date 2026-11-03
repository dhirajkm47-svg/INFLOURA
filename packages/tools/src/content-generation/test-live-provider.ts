import { OllamaContentGenerationProvider } from './ollama-provider.js';
import { INSTAFLOW_VERIFIED_PRODUCT_FACTS } from './product-facts.js';
import { mockStrategyReel } from './mock-generation-data.js';
import type { ProviderGenerationInput } from './provider.interface.js';

/**
 * Opt-In Live Smoke Test for Ollama Content Generation Provider.
 * Executes live generation ONLY if INFLOURA_CONTENT_PROVIDER=ollama and OLLAMA_MODEL is configured.
 * Never leaks or prints credentials/secrets.
 */
export async function runLiveOllamaSmokeTest(): Promise<{
  executed: boolean;
  success: boolean;
  message: string;
  format?: string;
}> {
  const providerType = process.env.INFLOURA_CONTENT_PROVIDER;
  const model = process.env.OLLAMA_MODEL;
  const baseUrl = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';

  if (providerType !== 'ollama' || !model || model.trim().length === 0) {
    console.log(
      '[SKIP] Live Ollama smoke test skipped: INFLOURA_CONTENT_PROVIDER is not "ollama" or OLLAMA_MODEL is not set.'
    );
    return {
      executed: false,
      success: true,
      message: 'Skipped: Ollama not configured for live testing.',
    };
  }

  console.log(`[LIVE TEST] Ollama provider detected (${model} @ ${baseUrl}). Executing live generation test...`);

  const provider = new OllamaContentGenerationProvider({
    baseUrl,
    model: model.trim(),
    timeoutMs: 45000,
    maxRetries: 1,
    temperature: 0.7,
  });

  const sampleInput: ProviderGenerationInput = {
    strategy: mockStrategyReel,
    contentType: 'INSTAGRAM_REEL',
    variant: 'DIRECT',
    verifiedProductFacts: INSTAFLOW_VERIFIED_PRODUCT_FACTS,
    brandVoice: {
      tone: 'EMPOWERING_PRACTICAL',
      targetReadingGradeLevel: 7,
      styleGuidelines: {
        useShortParagraphs: true,
        avoidFluffAndBuzzwords: true,
        leadWithProblemOrInsight: true,
        emphasizeTimeSavingsAndSpeed: true,
      },
      forbiddenWords: ['guaranteed 10x sales', 'get rich quick', 'foolproof algorithm hack'],
    },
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

  try {
    const output = await provider.generateDraft(sampleInput);

    if (!output || !output.primaryBody || !output.structuredContent) {
      throw new Error('Live generation returned empty text or structured content.');
    }

    console.log('Live Ollama Content Generation Smoke Test PASSED:', {
      providerName: output.generationMetadata.providerName,
      modelName: output.generationMetadata.modelName,
      title: output.title,
      hookText: output.hookText,
      primaryBodyLength: output.primaryBody.length,
      captionLength: output.caption.length,
      hashtagsCount: output.hashtags.length,
      durationMs: output.generationMetadata.durationMs,
    });

    return {
      executed: true,
      success: true,
      message: `Live Ollama generation succeeded with ${output.primaryBody.length} chars.`,
      format: sampleInput.contentType,
    };
  } catch (err: any) {
    console.error('Live Ollama Content Generation Smoke Test FAILED:', err.message);
    return {
      executed: true,
      success: false,
      message: `Live Ollama generation failed: ${err.message}`,
    };
  }
}

// Self-executing runner when executed directly
if (
  process.argv[1]?.endsWith('test-live-provider.ts') ||
  process.argv[1]?.endsWith('test-live-provider.js')
) {
  runLiveOllamaSmokeTest().then((res) => {
    if (!res.success) {
      process.exit(1);
    }
  });
}
