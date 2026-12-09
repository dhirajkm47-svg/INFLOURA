import {
  ContentAnalysisResultV1Schema,
  EDL_PROFILE_DEFAULTS,
  framesToMs,
  msToFrames,
  type ContentAnalysisResultV1,
  type ContentSegmentAnalysis,
  type EnqueueAiPlanningJobInput,
} from '@infloura/schemas';

export const CONTENT_ANALYZER_VERSION = '1.0.0';
export const DEFAULT_CONTENT_ANALYSIS_PROMPT_VERSION = 'content-intel-v1.0';
export const DEFAULT_SPEAKING_WPM = 145;
const MAX_INPUT_TEXT_CHARS = 12_000;

export interface ContentAnalysisOptions {
  speakingWpm?: number | undefined;
  promptVersion?: string | undefined;
  modelEnricher?: ((input: {
    normalizedBrief: string;
    normalizedScript: string;
    signal?: AbortSignal | undefined;
  }) => Promise<{ objectives?: string[] | undefined; language?: string | undefined } | null>) | undefined;
  signal?: AbortSignal | undefined;
}

const CTA_KEYWORDS = [
  'follow',
  'subscribe',
  'comment',
  'click',
  'link in bio',
  'try ',
  'get started',
  'book ',
  'download',
  'sign up',
  'learn more',
  'check out',
  'join',
];

export function detectTextLanguageHeuristic(text: string): string {
  const sample = text.trim();
  if (!sample) return 'unknown';
  if (/[\u0900-\u097F]/.test(sample)) return 'hi';
  if (/[\u3040-\u30FF\u4E00-\u9FAF]/.test(sample)) return 'ja';
  if (/[\u0600-\u06FF]/.test(sample)) return 'ar';
  const lower = sample.toLowerCase();
  if (/\b(el|la|los|para|con|cómo|gracias|ahora)\b/.test(lower)) return 'es';
  if (/\b(le|la|les|pour|avec|merci|vous)\b/.test(lower)) return 'fr';
  if (/\b(der|die|das|und|mit|für|jetzt)\b/.test(lower)) return 'de';
  return 'en';
}

function normalizeTextBounded(text: string, maxChars: number): { normalized: string; truncated: boolean } {
  const collapsed = text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (collapsed.length <= maxChars) {
    return { normalized: collapsed, truncated: false };
  }
  return { normalized: collapsed.slice(0, maxChars).trim(), truncated: true };
}

function splitIntoBeats(scriptOrBrief: string): string[] {
  const rawParts = scriptOrBrief
    .split(/(?<=[.!?।])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (rawParts.length === 0) {
    return [scriptOrBrief.trim()];
  }
  return rawParts.slice(0, 50);
}

function isCtaSentence(sentence: string): boolean {
  const lower = sentence.toLowerCase();
  return CTA_KEYWORDS.some((kw) => lower.includes(kw));
}

function buildSubtitleSuggestion(text: string): string {
  const words = text.split(/\s+/).filter(Boolean);
  const clipped = words.slice(0, 12).join(' ');
  return clipped.slice(0, 295) || 'Scene caption';
}

/**
 * Deterministic Script & Content Intelligence Analyzer with bounded optional model enrichment.
 * Preserves original script verbatim, keeps duration estimates explicitly configurable & marked as estimates,
 * and maps segments cleanly onto M5 integer-frame boundaries.
 */
export async function analyzeContentForPlanning(
  input: EnqueueAiPlanningJobInput,
  options?: ContentAnalysisOptions
): Promise<ContentAnalysisResultV1> {
  const warnings: string[] = [];
  const wpm = Math.min(300, Math.max(60, Math.round(options?.speakingWpm ?? DEFAULT_SPEAKING_WPM)));
  const profileSpec = EDL_PROFILE_DEFAULTS[input.profile];
  const promptVersion = options?.promptVersion ?? DEFAULT_CONTENT_ANALYSIS_PROMPT_VERSION;

  const briefNorm = normalizeTextBounded(input.brief, 4000);
  const rawScript = input.script ?? '';
  const scriptNorm = normalizeTextBounded(rawScript, MAX_INPUT_TEXT_CHARS);
  if (briefNorm.truncated || scriptNorm.truncated) {
    warnings.push('Input text exceeded maximum character budget and was safely bounded for analysis.');
  }

  const effectiveSource = scriptNorm.normalized.length > 0 ? scriptNorm.normalized : briefNorm.normalized;
  const beats = splitIntoBeats(effectiveSource);

  // Repetition & consistency checks
  const seenNormalized = new Set<string>();
  let duplicateCount = 0;
  for (const beat of beats) {
    const key = beat.toLowerCase().replace(/[^a-z0-9\p{L}]+/gu, ' ').trim();
    if (key && seenNormalized.has(key)) {
      duplicateCount++;
    } else if (key) {
      seenNormalized.add(key);
    }
  }
  if (duplicateCount > 0) {
    warnings.push(`Detected ${duplicateCount} repeated sentence(s) in script content.`);
  }

  let detectedLanguage = detectTextLanguageHeuristic(effectiveSource);
  let analysisSource: 'DETERMINISTIC' | 'MODEL_ASSISTED_WITH_FALLBACK' = 'DETERMINISTIC';
  let modelObjectives: string[] | undefined;

  if (options?.modelEnricher) {
    try {
      const enriched = await options.modelEnricher({
        normalizedBrief: briefNorm.normalized,
        normalizedScript: scriptNorm.normalized,
        signal: options.signal,
      });
      if (enriched && typeof enriched === 'object') {
        if (Array.isArray(enriched.objectives)) {
          modelObjectives = enriched.objectives.filter((o) => typeof o === 'string' && o.trim().length > 0);
        }
        if (typeof enriched.language === 'string' && enriched.language.trim().length >= 2) {
          detectedLanguage = enriched.language.trim().slice(0, 16);
        }
        analysisSource = 'MODEL_ASSISTED_WITH_FALLBACK';
      } else {
        warnings.push('Model enricher returned invalid payload; fell back to deterministic analysis.');
      }
    } catch {
      warnings.push('Model enricher failed; fell back to deterministic analysis.');
    }
  }

  // First pass: estimate duration per beat using configurable WPM (plus minimum visual beat floor)
  const rawDurationsMs = beats.map((beat) => {
    const words = beat.split(/\s+/).filter(Boolean).length;
    const spokenMs = Math.round((words / wpm) * 60_000);
    return Math.max(1500, Math.min(15_000, spokenMs + 400));
  });

  const rawTotalMs = rawDurationsMs.reduce((a, b) => a + b, 0);
  const targetBudgetMs = Math.min(profileSpec.maxDurationMs, input.targetDurationMs);

  // Scale durations cleanly into targetBudgetMs while preserving integer frames >= 30 per segment
  const minSegFrames = profileSpec.fpsNum; // >= 1s per scene
  let cursorFrame = 0;
  let hasHook = false;
  let hasCta = false;
  const segments: ContentSegmentAnalysis[] = [];

  for (let i = 0; i < beats.length; i++) {
    const beat = beats[i]!;
    const words = beat.split(/\s+/).filter(Boolean).length;

    const scaledMs =
      rawTotalMs > 0
        ? Math.max(1000, Math.round((rawDurationsMs[i]! / rawTotalMs) * targetBudgetMs))
        : Math.max(1000, Math.round(targetBudgetMs / beats.length));

    let segFrames = Math.max(minSegFrames, msToFrames(scaledMs, profileSpec.fpsNum, profileSpec.fpsDen));
    const maxBudgetFrames = msToFrames(profileSpec.maxDurationMs, profileSpec.fpsNum, profileSpec.fpsDen);
    if (cursorFrame + segFrames > maxBudgetFrames) {
      segFrames = Math.max(1, maxBudgetFrames - cursorFrame);
    }
    if (cursorFrame >= maxBudgetFrames) {
      warnings.push('Some trailing segments exceeded profile maximum duration budget and were truncated.');
      break;
    }

    const startFrame = cursorFrame;
    const endFrame = cursorFrame + segFrames;
    cursorFrame = endFrame;

    let section: ContentSegmentAnalysis['section'] = 'BODY';
    let narrativePurpose: ContentSegmentAnalysis['narrativePurpose'] = 'SOLUTION';
    let suggestedShotType: ContentSegmentAnalysis['suggestedShotType'] = 'B_ROLL';

    if (i === 0) {
      section = 'HOOK';
      narrativePurpose = 'HOOK';
      suggestedShotType = 'CLOSE_UP';
      hasHook = true;
    } else if (i === beats.length - 1 && (isCtaSentence(beat) || beats.length >= 2)) {
      section = 'CTA';
      narrativePurpose = 'CTA';
      suggestedShotType = 'TITLE_CARD';
      if (isCtaSentence(beat)) hasCta = true;
    } else if (i === 1 && beats.length >= 4) {
      section = 'INTRO';
      narrativePurpose = 'PROBLEM';
      suggestedShotType = 'MEDIUM';
    } else if (i === beats.length - 2 && beats.length >= 4) {
      section = 'CONCLUSION';
      narrativePurpose = 'PROOF';
      suggestedShotType = 'SCREEN_RECORDING';
    } else if (isCtaSentence(beat)) {
      hasCta = true;
    }

    const objective =
      modelObjectives?.[i]?.slice(0, 300) ||
      `${section} beat ${i + 1}: convey "${beat.slice(0, 80)}${beat.length > 80 ? '...' : ''}"`;

    segments.push({
      segmentIndex: segments.length,
      section,
      narrativePurpose,
      suggestedShotType,
      originalText: beat.slice(0, 2000),
      objective,
      subtitleSuggestion: buildSubtitleSuggestion(beat),
      wordCount: words,
      estimatedDurationMs: framesToMs(segFrames, profileSpec.fpsNum, profileSpec.fpsDen),
      recommendedStartFrame: startFrame,
      recommendedEndFrame: endFrame,
      isEstimate: true,
    });
  }

  const totalRecommendedFrames = cursorFrame;
  const totalEstimatedDurationMs = framesToMs(
    totalRecommendedFrames,
    profileSpec.fpsNum,
    profileSpec.fpsDen
  );

  return ContentAnalysisResultV1Schema.parse({
    schemaVersion: '1.0',
    analyzerVersion: CONTENT_ANALYZER_VERSION,
    promptVersion,
    originalBrief: input.brief,
    ...(input.script !== undefined ? { originalScript: input.script } : {}),
    normalizedBrief: briefNorm.normalized,
    normalizedScript: scriptNorm.normalized,
    detectedLanguage,
    speakingWpmUsed: wpm,
    profile: input.profile,
    fpsNum: profileSpec.fpsNum,
    fpsDen: profileSpec.fpsDen,
    totalEstimatedDurationMs,
    totalRecommendedFrames,
    hasHook,
    hasCta,
    warnings,
    segments,
    analysisSource,
  });
}
