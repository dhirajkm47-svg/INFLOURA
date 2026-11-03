import type { ReelSafeZoneConfig } from '@infloura/schemas';
import type {
  SubtitleCue,
  SubtitleGenerationInput,
  SubtitleGenerationResult,
  TimingSource,
  WordTiming,
} from '../types.js';
import { SubtitleTimingValidationError, VideoRenderError } from '../errors.js';

export const DEFAULT_SAFE_ZONE: ReelSafeZoneConfig = {
  topMarginPx: 220,
  bottomMarginPx: 380,
  leftMarginPx: 80,
  rightMarginPx: 140,
};

/**
 * Formats a millisecond timestamp into ASS format (H:MM:SS.cs)
 * Note: ASS uses centiseconds (2 digits).
 */
export function formatAssTimestamp(ms: number): string {
  const totalSeconds = Math.max(0, ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60);
  const centiseconds = Math.floor((ms % 1000) / 10);

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const cs = String(centiseconds).padStart(2, '0');

  return `${hours}:${mm}:${ss}.${cs}`;
}

/**
 * Formats a millisecond timestamp into standard SRT format (HH:MM:SS,mmm)
 */
export function formatSrtTimestamp(ms: number): string {
  const totalSeconds = Math.max(0, ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60);
  const milliseconds = Math.floor(ms % 1000);

  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const mmm = String(milliseconds).padStart(3, '0');

  return `${hh}:${mm}:${ss},${mmm}`;
}

/**
 * Parses timestamp string like "0:03-0:07" or "0:15 - 0:22" into millisecond boundaries
 */
export function parseTimestampRange(rangeStr?: string): { startMs: number; endMs: number } | null {
  if (!rangeStr) return null;
  const match = rangeStr.match(/(\d+):(\d+)(?:\.(\d+))?\s*-\s*(\d+):(\d+)(?:\.(\d+))?/);
  if (!match) return null;

  const sMin = parseInt(match[1]!, 10);
  const sSec = parseInt(match[2]!, 10);
  const sMs = match[3] ? parseInt(match[3]!.padEnd(3, '0').slice(0, 3), 10) : 0;
  const startMs = (sMin * 60 + sSec) * 1000 + sMs;

  const eMin = parseInt(match[4]!, 10);
  const eSec = parseInt(match[5]!, 10);
  const eMs = match[6] ? parseInt(match[6]!.padEnd(3, '0').slice(0, 3), 10) : 0;
  const endMs = (eMin * 60 + eSec) * 1000 + eMs;

  return endMs > startMs ? { startMs, endMs } : null;
}

/**
 * Validates sequential ordering, non-negative bounds, and positive durations for subtitle cues.
 */
export function validateSubtitleCues(cues: SubtitleCue[]): void {
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;

    if (cue.startMs < 0) {
      throw new SubtitleTimingValidationError(`Cue startMs cannot be negative (got ${cue.startMs}ms)`, cue.index);
    }
    if (cue.endMs <= cue.startMs) {
      throw new SubtitleTimingValidationError(
        `Cue duration must be strictly positive (startMs=${cue.startMs}ms, endMs=${cue.endMs}ms)`,
        cue.index
      );
    }
    if (i > 0) {
      const prev = cues[i - 1]!;
      if (cue.startMs < prev.startMs) {
        throw new SubtitleTimingValidationError(
          `Cues must be ordered chronologically (cue #${cue.index} starts at ${cue.startMs}ms before cue #${prev.index} at ${prev.startMs}ms)`,
          cue.index
        );
      }
    }
  }
}

/**
 * Escapes text for safe inclusion in ASS v4.00+ dialogue events according to libass parsing rules.
 * - Literal curly braces are escaped as '\{' and '\}' so libass renders them as glyphs rather than override tags.
 * - Literal backslashes are disarmed with a word-joiner ('\\\u2060') to prevent accidental command/tag execution.
 */
export function escapeAssWord(rawWord: string): string {
  // 1. Disarm literal backslashes so they are not parsed as ASS commands
  let escaped = rawWord.replace(/\\/g, '\\\u2060');
  // 2. Escape literal curly braces using libass \{ and \}
  escaped = escaped.replace(/\{/g, '\\{').replace(/\}/g, '\\}');
  return escaped;
}

/**
 * Builds compliant ASS v4.00+ subtitle file content with Instagram safe-zone margins and kinetic styling.
 * Note: Margin dimensions (top, bottom, left, right) are client-side UI layout heuristics based on
 * typical Instagram Reel viewport overlay patterns across iOS/Android, and are not guaranteed platform specifications.
 */
export function buildAssContent(
  cues: SubtitleCue[],
  safeZone: ReelSafeZoneConfig,
  canvas?: { width?: number; height?: number }
): string {
  const width = canvas?.width ?? 1080;
  const height = canvas?.height ?? 1920;

  // Validate vertical 9:16 aspect ratio
  if (height <= width) {
    throw new VideoRenderError(
      `Unsupported canvas dimensions: must be vertical 9:16 aspect ratio with height > width (got ${width}x${height})`,
      'INVALID_CANVAS'
    );
  }
  const aspectRatio = height / width;
  if (Math.abs(aspectRatio - 16 / 9) > 0.05) {
    throw new VideoRenderError(
      `Unsupported canvas dimensions: aspect ratio must be 9:16 (~1.777), got ${aspectRatio.toFixed(3)} (${width}x${height})`,
      'INVALID_CANVAS'
    );
  }

  const scaleX = width / 1080;
  const scaleY = height / 1920;

  const marginV = Math.round(safeZone.bottomMarginPx * scaleY);
  const marginL = Math.round(safeZone.leftMarginPx * scaleX);
  const marginR = Math.round(safeZone.rightMarginPx * scaleX);
  const topMargin = Math.round(safeZone.topMarginPx * scaleY);

  const usableWidth = width - marginL - marginR;
  const usableHeight = height - marginV - topMargin;
  if (usableWidth <= 0 || usableHeight <= 0) {
    throw new VideoRenderError(
      `Safe zone margins exceed canvas bounds: usable width=${usableWidth}px, usable height=${usableHeight}px`,
      'INVALID_CANVAS'
    );
  }

  const fontSize = Math.round(64 * scaleY);
  const highlightFontSize = Math.round(68 * scaleY);

  const header = `[Script Info]
; Script generated by Infloura Kinetic Subtitle Generator
Title: Infloura Reel Subtitles
ScriptType: v4.00+
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709
PlayResX: ${width}
PlayResY: ${height}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: ReelDefault,Arial,${fontSize},&H00FFFFFF,&H0000FFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,4,1,2,${marginL},${marginR},${marginV},1
Style: ReelHighlight,Arial,${highlightFontSize},&H0000FFFF,&H0000FFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,2,${marginL},${marginR},${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const dialogueLines = cues.map((cue) => {
    const startStr = formatAssTimestamp(cue.startMs);
    const endStr = formatAssTimestamp(cue.endMs);

    // Handle potential multiline cues, preserving linebreaks as ASS \N
    const rawLines = cue.text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const formattedLines = (rawLines.length > 0 ? rawLines : [cue.text]).map((line, lineIdx) => {
      const words = line.trim().split(/\s+/).filter((w) => w.length > 0);
      if (words.length === 0) return '';
      return words
        .map((w, wordIdx) => {
          const escaped = escapeAssWord(w);
          const upper = escaped.toUpperCase();
          // Highlight first word of the cue with bold override tags
          return lineIdx === 0 && wordIdx === 0 ? `{\\b1}${upper}{\\b0}` : upper;
        })
        .join(' ');
    });

    const textFormatted = formattedLines.filter(Boolean).join('\\N');
    return `Dialogue: 0,${startStr},${endStr},ReelDefault,,0,0,0,,${textFormatted}`;
  });

  return header + dialogueLines.join('\n') + '\n';
}

/**
 * Builds standard SubRip (.srt) subtitle content from cues.
 */
export function buildSrtContent(cues: SubtitleCue[]): string {
  return cues
    .map((cue) => {
      const startStr = formatSrtTimestamp(cue.startMs);
      const endStr = formatSrtTimestamp(cue.endMs);
      return `${cue.index}\n${startStr} --> ${endStr}\n${cue.text}\n`;
    })
    .join('\n');
}

/**
 * Kinetic Subtitle Generator
 * Transforms script beats and speech timing into verified, Instagram-safe kinetic subtitle cues.
 */
export class KineticSubtitleGenerator {
  /**
   * Generates subtitle cues, ASS, and SRT content from speech timing or marked fallback estimation.
   */
  public generateSubtitles(input: SubtitleGenerationInput): SubtitleGenerationResult {
    const {
      scriptBeats,
      wordTimings,
      timingSource,
      safeZone = DEFAULT_SAFE_ZONE,
      maxWordsPerCue = 4,
      totalAudioDurationMs,
    } = input;

    const warnings: string[] = [];
    const cues: SubtitleCue[] = [];

    const hasMeasuredTimings = timingSource === 'MEASURED' && wordTimings.length > 0;
    const hasMockTimings = timingSource === 'MOCK' && wordTimings.length > 0;
    const isVerifiedTiming = hasMeasuredTimings || hasMockTimings;

    if (isVerifiedTiming) {
      // Strategy 1: Verified speech timing from TTS engine
      let cueIndex = 1;
      for (let i = 0; i < wordTimings.length; i += maxWordsPerCue) {
        const chunk = wordTimings.slice(i, i + maxWordsPerCue);
        if (chunk.length === 0) continue;

        const firstWord = chunk[0]!;
        const lastWord = chunk[chunk.length - 1]!;
        const text = chunk.map((w) => w.word).join(' ');

        cues.push({
          index: cueIndex++,
          startMs: firstWord.startMs,
          endMs: Math.max(firstWord.startMs + 300, lastWord.endMs),
          text,
          words: chunk,
          isFallbackTiming: false,
        });
      }
    } else {
      // Strategy 2: Clearly marked fallback timing strategy
      warnings.push(
        'Subtitle cues generated using character-interpolated fallback timing strategy (unverified speech timing).'
      );

      let cueIndex = 1;
      let runningStartMs = 200;

      // Check if beats have parsed timestampRanges (e.g. "0:03-0:07")
      for (const beat of scriptBeats) {
        const beatText = beat.onScreenText || beat.spokenScript;
        const words = beatText.split(/\s+/).filter((w) => w.length > 0);
        if (words.length === 0) continue;

        const range = parseTimestampRange(beat.timestampSeconds);
        const beatStartMs = range ? Math.max(runningStartMs, range.startMs) : runningStartMs;
        const beatEndMs = range ? range.endMs : beatStartMs + Math.max(1500, words.length * 350);
        const beatDuration = Math.max(500, beatEndMs - beatStartMs);

        // Group beat words into chunks
        const chunks: string[][] = [];
        for (let i = 0; i < words.length; i += maxWordsPerCue) {
          chunks.push(words.slice(i, i + maxWordsPerCue));
        }

        const chunkDuration = Math.round(beatDuration / chunks.length);
        let currentChunkStart = beatStartMs;

        for (const chunk of chunks) {
          const chunkEnd = currentChunkStart + chunkDuration;
          const chunkWords: WordTiming[] = chunk.map((w, wIdx) => {
            const wDur = Math.round(chunkDuration / chunk.length);
            const wStart = currentChunkStart + wIdx * wDur;
            return {
              word: w,
              startMs: wStart,
              endMs: wStart + wDur,
              isEstimated: true, // EXPLICITLY MARKED AS ESTIMATED
            };
          });

          cues.push({
            index: cueIndex++,
            startMs: currentChunkStart,
            endMs: chunkEnd,
            text: chunk.join(' '),
            words: chunkWords,
            isFallbackTiming: true, // EXPLICITLY MARKED AS FALLBACK
          });

          currentChunkStart = chunkEnd;
        }

        runningStartMs = beatEndMs;
      }

      // If no script beats were provided or produced zero cues, create a fallback cue
      if (cues.length === 0 && wordTimings.length > 0) {
        let chunkStart = 200;
        for (let i = 0; i < wordTimings.length; i += maxWordsPerCue) {
          const chunk = wordTimings.slice(i, i + maxWordsPerCue);
          const chunkDuration = Math.max(800, chunk.length * 350);
          cues.push({
            index: cueIndex++,
            startMs: chunkStart,
            endMs: chunkStart + chunkDuration,
            text: chunk.map((w) => w.word).join(' '),
            words: chunk.map((w) => ({ ...w, isEstimated: true })),
            isFallbackTiming: true,
          });
          chunkStart += chunkDuration;
        }
      }
    }

    // Strict boundary & chronological validation
    validateSubtitleCues(cues);

    const effectiveTimingSource: TimingSource = isVerifiedTiming ? timingSource : 'ESTIMATED';
    const lastCue = cues[cues.length - 1];
    const totalDurationMs = totalAudioDurationMs ?? (lastCue ? lastCue.endMs + 300 : 0);

    const assContent = buildAssContent(cues, safeZone, input.canvas);
    const srtContent = buildSrtContent(cues);

    return {
      cues,
      assContent,
      srtContent,
      totalDurationMs,
      timingSource: effectiveTimingSource,
      warnings,
    };
  }

  /**
   * Alias for generateSubtitles to conform to standard generator interface.
   */
  public generate(input: SubtitleGenerationInput): SubtitleGenerationResult {
    return this.generateSubtitles(input);
  }
}

export { KineticSubtitleGenerator as AssSubtitleGenerator };
