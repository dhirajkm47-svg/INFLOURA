import type { BrandVoiceConfig } from './types.js';

export const DEFAULT_INSTAFLOW_BRAND_VOICE: BrandVoiceConfig = {
  tone: 'EMPOWERING_PRACTICAL',
  targetReadingGradeLevel: 7,
  styleGuidelines: {
    useShortParagraphs: true,
    avoidFluffAndBuzzwords: true,
    leadWithProblemOrInsight: true,
    emphasizeTimeSavingsAndSpeed: true,
  },
  forbiddenWords: [
    'revolutionary',
    'game-changing',
    '10x your sales overnight',
    'guaranteed riches',
    'secret hack',
    'magic bullet',
    'guaranteed',
    '100% success',
    'synergy',
    'disruptive paradigm',
  ],
};

/**
 * Validate generated text against brand voice guidelines and forbidden buzzwords
 */
export function evaluateBrandVoiceCompliance(
  text: string,
  config: BrandVoiceConfig = DEFAULT_INSTAFLOW_BRAND_VOICE
): {
  isCompliant: boolean;
  forbiddenWordsFound: string[];
  feedbackNotes: string[];
} {
  const lower = text.toLowerCase();
  const forbiddenWordsFound: string[] = [];
  const feedbackNotes: string[] = [];

  for (const word of config.forbiddenWords) {
    if (lower.includes(word.toLowerCase())) {
      forbiddenWordsFound.push(word);
      feedbackNotes.push(`Forbidden buzzword detected: "${word}".`);
    }
  }

  // Check paragraph length heuristic
  const paragraphs = text.split(/\n+/).filter((p) => p.trim().length > 0);
  const hasOverlyLongParagraphs = paragraphs.some((p) => p.split(/\s+/).length > 60);
  if (hasOverlyLongParagraphs && config.styleGuidelines.useShortParagraphs) {
    feedbackNotes.push('Contains paragraphs exceeding 60 words; recommend breaking into punchier lines.');
  }

  return {
    isCompliant: forbiddenWordsFound.length === 0,
    forbiddenWordsFound,
    feedbackNotes,
  };
}
