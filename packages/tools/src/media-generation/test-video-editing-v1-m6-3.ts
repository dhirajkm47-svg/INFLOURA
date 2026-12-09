import assert from 'node:assert/strict';
import {
  analyzeContentForPlanning,
  detectTextLanguageHeuristic,
} from './index.js';

export async function runVideoEditingV1M63Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 6.3 Script & Content Intelligence Tests...\n');

  // 1. Preserves original script verbatim & normalizes whitespace
  {
    const rawScript = '  Stop   scrolling!\n\n\nHere is why Infloura saves time.  Follow for more!  ';
    const res = await analyzeContentForPlanning({
      profile: 'REEL_9_16',
      targetDurationMs: 15_000,
      brief: '  Launch   brief  ',
      script: rawScript,
      maxAttempts: 3,
    });
    assert.equal(res.originalScript, rawScript);
    assert.equal(res.normalizedBrief, 'Launch brief');
    assert.equal(res.segments.length, 3);
    testsPassed++;
  }

  // 2. Narrative structure ordering, Hook & CTA detection
  {
    const res = await analyzeContentForPlanning({
      profile: 'REEL_9_16',
      targetDurationMs: 20_000,
      brief: 'Product walkthrough',
      script: 'Tired of manual edits? Creators waste hours every week. Infloura automates timelines safely. Sign up via the link in bio today!',
      maxAttempts: 3,
    });
    assert.equal(res.hasHook, true);
    assert.equal(res.hasCta, true);
    assert.equal(res.segments[0]!.section, 'HOOK');
    assert.equal(res.segments[res.segments.length - 1]!.section, 'CTA');
    for (let i = 1; i < res.segments.length; i++) {
      assert.equal(res.segments[i]!.recommendedStartFrame, res.segments[i - 1]!.recommendedEndFrame);
    }
    testsPassed++;
  }

  // 3. Configurable WPM changes estimated durations cleanly
  {
    const fast = await analyzeContentForPlanning(
      { profile: 'YOUTUBE_16_9', targetDurationMs: 30_000, brief: 'B', script: 'One two three. Four five six.', maxAttempts: 3 },
      { speakingWpm: 200 }
    );
    const slow = await analyzeContentForPlanning(
      { profile: 'YOUTUBE_16_9', targetDurationMs: 30_000, brief: 'B', script: 'One two three. Four five six.', maxAttempts: 3 },
      { speakingWpm: 90 }
    );
    assert.equal(fast.speakingWpmUsed, 200);
    assert.equal(slow.speakingWpmUsed, 90);
    assert.equal(fast.segments[0]!.isEstimate, true);
    testsPassed++;
  }

  // 4. Repetition check & warning
  {
    const res = await analyzeContentForPlanning({
      profile: 'REEL_9_16',
      targetDurationMs: 15_000,
      brief: 'Repeat check',
      script: 'Save hours every day. Save hours every day. Follow now!',
      maxAttempts: 3,
    });
    assert.ok(res.warnings.some((w) => w.includes('repeated')));
    testsPassed++;
  }

  // 5. Fallback when script is omitted (uses brief)
  {
    const res = await analyzeContentForPlanning({
      profile: 'LINKEDIN_4_5',
      targetDurationMs: 12_000,
      brief: 'Explain deterministic video pipelines cleanly.',
      maxAttempts: 3,
    });
    assert.equal(res.segments.length, 1);
    assert.equal(res.normalizedScript, '');
    testsPassed++;
  }

  // 6. Long input safely bounded within character budget
  {
    const hugeScript = Array.from({ length: 400 }, (_, i) => `Sentence number ${i} about editing cleanly.`).join(' ');
    const res = await analyzeContentForPlanning({
      profile: 'REEL_9_16',
      targetDurationMs: 30_000,
      brief: 'Long brief',
      script: hugeScript,
      maxAttempts: 3,
    });
    assert.ok(res.normalizedScript.length <= 12_000);
    assert.ok(res.warnings.some((w) => w.includes('bounded')));
    assert.ok(res.totalEstimatedDurationMs <= 60_000);
    testsPassed++;
  }

  // 7. Multilingual text detection
  {
    assert.equal(detectTextLanguageHeuristic('नमस्ते दोस्तों आज हम वीडियो बनाएंगे'), 'hi');
    assert.equal(detectTextLanguageHeuristic('Hola amigos cómo están todos hoy'), 'es');
    assert.equal(detectTextLanguageHeuristic('Bonjour pour vous aujourd hui merci'), 'fr');
    testsPassed++;
  }

  // 8. Malformed/throwing model enricher falls back deterministically
  {
    const res = await analyzeContentForPlanning(
      {
        profile: 'REEL_9_16',
        targetDurationMs: 10_000,
        brief: 'Brief',
        script: 'Hook line! CTA follow now!',
        maxAttempts: 3,
      },
      {
        modelEnricher: async () => {
          throw new Error('Provider timeout');
        },
      }
    );
    assert.equal(res.analysisSource, 'DETERMINISTIC');
    assert.ok(res.warnings.some((w) => w.includes('fell back')));
    testsPassed++;
  }

  console.log(`\nAI Video Editing V1 M6.3 Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m6-3.ts')) {
  runVideoEditingV1M63Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
