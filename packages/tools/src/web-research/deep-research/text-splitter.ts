/**
 * INFLOURA — RecursiveCharacterTextSplitter (Step 71 Unit 3)
 *
 * Implements clean-room recursive character text splitting with semantic separator hierarchy,
 * symmetric surrogate-safe boundary bisection, candidate upper-bound clamping to prevent
 * forced-advance overshoot, midpoint partitioning to prevent excessive overlap, and mid-slice
 * resumption mechanics guaranteeing complete source coverage, zero gaps, and strict forward progress.
 *
 * Reference: Step 71 Unit 3 Architecture Plan Revision 1.2.5 §5.1, §8.1, §8.2
 */

export interface TextChunk {
  /** The exact substring text of the chunk. */
  text: string;
  /** JavaScript UTF-16 code-unit start index into the source text. */
  charOffsetStart: number;
  /** JavaScript UTF-16 code-unit end index into the source text. */
  charOffsetEnd: number;
  /** Zero-based sequential chunk sequence index. */
  chunkIndex: number;
}

export interface RecursiveCharacterTextSplitterOptions {
  /**
   * Target maximum chunk size in UTF-16 code units.
   * Default: 1,000; must be a positive integer >= 50.
   */
  chunkSize?: number | undefined;

  /**
   * Target maximum overlap between consecutive chunks in UTF-16 code units.
   * Default: 200; must be a non-negative integer < chunkSize.
   */
  chunkOverlap?: number | undefined;

  /**
   * Ordered list of recursive separators.
   * Default: ["\n\n", "\n", " ", ""].
   */
  separators?: readonly string[] | undefined;
}

interface TextSlice {
  start: number;
  end: number;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export class RecursiveCharacterTextSplitter {
  public readonly chunkSize: number;
  public readonly chunkOverlap: number;
  public readonly separators: readonly string[];

  constructor(options?: RecursiveCharacterTextSplitterOptions) {
    const chunkSize = options?.chunkSize ?? 1000;
    const chunkOverlap = options?.chunkOverlap ?? 200;
    const separators = options?.separators ?? ['\n\n', '\n', ' ', ''];

    if (
      typeof chunkSize !== 'number' ||
      !Number.isFinite(chunkSize) ||
      !Number.isInteger(chunkSize) ||
      chunkSize < 50
    ) {
      throw new RangeError('chunkSize must be a positive integer >= 50');
    }

    if (
      typeof chunkOverlap !== 'number' ||
      !Number.isFinite(chunkOverlap) ||
      !Number.isInteger(chunkOverlap) ||
      chunkOverlap < 0
    ) {
      throw new RangeError('chunkOverlap must be a non-negative integer >= 0');
    }

    if (chunkOverlap >= chunkSize) {
      throw new RangeError('chunkOverlap must be strictly less than chunkSize');
    }

    if (!Array.isArray(separators)) {
      throw new TypeError('separators must be an array of strings');
    }

    this.chunkSize = chunkSize;
    this.chunkOverlap = chunkOverlap;
    this.separators = separators;
  }

  /**
   * Step 1: Recursive decomposition into contiguous atomic slices along separator hierarchy.
   */
  private decompose(sourceText: string): TextSlice[] {
    if (sourceText.length === 0) {
      return [];
    }

    const slices: TextSlice[] = [];

    const splitInterval = (start: number, end: number, sepIndex: number): void => {
      if (end - start <= this.chunkSize) {
        slices.push({ start, end });
        return;
      }

      if (sepIndex >= this.separators.length) {
        this.splitByCharacter(sourceText, start, end, slices);
        return;
      }

      const separator = this.separators[sepIndex]!;

      if (separator === '') {
        this.splitByCharacter(sourceText, start, end, slices);
        return;
      }

      let matchIdx = sourceText.indexOf(separator, start);
      if (matchIdx === -1 || matchIdx + separator.length > end) {
        splitInterval(start, end, sepIndex + 1);
        return;
      }

      let cur = start;
      while (matchIdx !== -1 && matchIdx + separator.length <= end) {
        const nextCut = matchIdx + separator.length;
        if (nextCut > cur) {
          splitInterval(cur, nextCut, sepIndex + 1);
          cur = nextCut;
        }
        matchIdx = sourceText.indexOf(separator, cur);
      }

      if (cur < end) {
        splitInterval(cur, end, sepIndex + 1);
      }
    };

    splitInterval(0, sourceText.length, 0);
    return slices;
  }

  /**
   * Character fallback: partitions [start, end) into slices of length <= (chunkSize - chunkOverlap)
   * with surrogate-pair adjustment.
   */
  private splitByCharacter(
    sourceText: string,
    start: number,
    end: number,
    slices: TextSlice[]
  ): void {
    const targetStep = Math.max(1, this.chunkSize - this.chunkOverlap);
    let cur = start;

    while (cur < end) {
      let candEnd = Math.min(cur + targetStep, end);

      if (candEnd < end && candEnd > cur) {
        if (
          isHighSurrogate(sourceText.charCodeAt(candEnd - 1)) &&
          isLowSurrogate(sourceText.charCodeAt(candEnd))
        ) {
          if (candEnd - 1 === cur) {
            candEnd += 1;
          } else {
            candEnd -= 1;
          }
        }
      }

      slices.push({ start: cur, end: candEnd });
      cur = candEnd;
    }
  }

  /**
   * Splits input text into structured TextChunk items with exact UTF-16 code-unit offsets.
   * Strict Invariant: sourceText.slice(chunk.charOffsetStart, chunk.charOffsetEnd) === chunk.text
   */
  public splitChunks(text: string): TextChunk[] {
    if (typeof text !== 'string') {
      throw new TypeError('text must be a string');
    }

    if (text.length === 0) {
      return [];
    }

    const atomicSlices = this.decompose(text);
    if (atomicSlices.length === 0) {
      return [];
    }

    const chunks: TextChunk[] = [];
    let remainingSlices: TextSlice[] = [...atomicSlices];

    while (remainingSlices.length > 0) {
      const accumulated: TextSlice[] = [];
      const C_start_initial = remainingSlices[0]!.start;
      let C_end = C_start_initial;

      while (remainingSlices.length > 0) {
        const nextSlice = remainingSlices[0]!;
        if (accumulated.length === 0 || nextSlice.end - C_start_initial <= this.chunkSize) {
          accumulated.push(remainingSlices.shift()!);
          C_end = accumulated[accumulated.length - 1]!.end;
        } else {
          break;
        }
      }

      let C_start = C_start_initial;

      // 1. Chunk end surrogate adjustment:
      // Decrement C_end by 1 if and only if boundary bisects a valid surrogate pair
      if (
        C_end > C_start &&
        C_end < text.length &&
        isHighSurrogate(text.charCodeAt(C_end - 1)) &&
        isLowSurrogate(text.charCodeAt(C_end))
      ) {
        C_end -= 1;
      }

      // 2. Chunk start surrogate adjustment:
      // Increment C_start by 1 if and only if boundary bisects a valid surrogate pair
      if (
        C_start > 0 &&
        isHighSurrogate(text.charCodeAt(C_start - 1)) &&
        isLowSurrogate(text.charCodeAt(C_start))
      ) {
        C_start += 1;
      }

      chunks.push({
        text: text.slice(C_start, C_end),
        charOffsetStart: C_start,
        charOffsetEnd: C_end,
        chunkIndex: chunks.length,
      });

      // Clean termination: all slices consumed and C_end matches full text length
      if (remainingSlices.length === 0 && C_end === text.length) {
        break;
      }

      // Determine Next Chunk Start (C_nextStart):
      let C_cand: number;

      if (this.chunkOverlap === 0) {
        C_cand = C_end;
      } else {
        const T_overlap = C_end - this.chunkOverlap;

        // Case 1 (Semantic alignment):
        // Search accumulated slices in the current chunk for a slice a_j = [start_j, end_j)
        // such that start_j >= T_overlap AND start_j > C_start.
        const candidateSlice = accumulated.find(
          (slice) => slice.start >= T_overlap && slice.start > C_start
        );

        if (candidateSlice) {
          C_cand = candidateSlice.start;
        } else {
          // Case 2 (No semantic slice meets overlap threshold with forward progress):
          C_cand = Math.max(C_start + 1, T_overlap);
        }
      }

      // 1. Initial clamp to current chunk ceiling
      C_cand = Math.min(C_cand, C_end);

      // 2. Guarded surrogate adjustment: only inspect and adjust when strictly below C_end
      // and when candidate boundary bisects a valid surrogate pair
      if (
        C_cand < C_end &&
        C_cand > 0 &&
        isHighSurrogate(text.charCodeAt(C_cand - 1)) &&
        isLowSurrogate(text.charCodeAt(C_cand))
      ) {
        C_cand += 1;
      }

      // 3. Final clamp guaranteeing unconditional zero-overshoot post-condition
      const C_nextStart = Math.min(C_cand, C_end);

      // Invariant sanity check: strict forward progress
      if (C_nextStart <= C_start) {
        const fallbackNext = Math.min(C_start + 1, C_end);
        if (fallbackNext === C_start) {
          break;
        }
      }

      // Mid-Slice Resumption Mechanics:
      // Reconstruct remaining slices starting from C_nextStart
      const newRemaining: TextSlice[] = [];

      for (let i = 0; i < accumulated.length; i++) {
        const slice = accumulated[i]!;
        if (slice.end > C_nextStart) {
          if (slice.start < C_nextStart) {
            newRemaining.push({
              start: C_nextStart,
              end: slice.end,
            });
          } else {
            newRemaining.push(slice);
          }
        }
      }

      for (const slice of remainingSlices) {
        newRemaining.push(slice);
      }

      remainingSlices = newRemaining;

      if (remainingSlices.length === 0 && C_nextStart < text.length) {
        remainingSlices.push({ start: C_nextStart, end: text.length });
      }
    }

    return chunks;
  }

  /**
   * Splits input text into an array of plain string chunks.
   */
  public splitText(text: string): string[] {
    return this.splitChunks(text).map((chunk) => chunk.text);
  }
}
