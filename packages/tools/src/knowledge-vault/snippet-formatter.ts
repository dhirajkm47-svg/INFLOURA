import type { SnippetSegment } from './types.js';

/**
 * Escapes special HTML characters to prevent XSS in server-rendered or headless environments.
 */
export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Parses snippet segments delimited by U+0002 and U+0003.
 * Preserves raw text for native React text node rendering ({segment.text})
 * without executing scripts or double-escaping HTML entities.
 */
export function parseSnippetSegments(rawSnippet: string): SnippetSegment[] {
  if (!rawSnippet || typeof rawSnippet !== 'string') return [];

  const segments: SnippetSegment[] = [];
  let i = 0;
  const len = rawSnippet.length;
  let currentText = '';
  let inHighlight = false;

  while (i < len) {
    const char = rawSnippet[i];
    if (!char) break;

    if (char === '\u0002') {
      if (inHighlight) {
        if (currentText.length > 0) {
          segments.push({ text: currentText, isHighlighted: true });
          currentText = '';
        }
      } else {
        if (currentText.length > 0) {
          segments.push({ text: currentText, isHighlighted: false });
          currentText = '';
        }
        inHighlight = true;
      }
      i++;
      continue;
    }

    if (char === '\u0003') {
      if (inHighlight) {
        if (currentText.length > 0) {
          segments.push({ text: currentText, isHighlighted: true });
          currentText = '';
        }
        inHighlight = false;
      } else {
        // Lone/unmatched closing delimiter: drop it silently
      }
      i++;
      continue;
    }

    // Filter out forbidden ASCII control characters (U+0000..U+0008, U+000B..U+000C, U+000E..U+001F)
    const code = char.charCodeAt(0);
    if ((code >= 0 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31)) {
      i++;
      continue;
    }

    currentText += char;
    i++;
  }

  if (currentText.length > 0) {
    segments.push({ text: currentText, isHighlighted: inHighlight });
  }

  return segments;
}

/**
 * Headless HTML renderer for environments where React text nodes are unavailable.
 * Strictly escapes all segment text.
 */
export function renderSnippetToHtml(segments: SnippetSegment[]): string {
  return segments
    .map((seg) =>
      seg.isHighlighted
        ? `<mark class="kv-match">${escapeHtml(seg.text)}</mark>`
        : escapeHtml(seg.text)
    )
    .join('');
}

export interface TextChunk {
  chunkIndex: number;
  charOffsetStart: number;
  charOffsetEnd: number;
  chunkText: string;
}

/**
 * Splits document text into overlapping chunks, respecting paragraph and word boundaries.
 */
export function chunkDocumentText(
  text: string,
  options?: { chunkSize?: number; chunkOverlap?: number }
): TextChunk[] {
  const chunkSize = options?.chunkSize ?? 500;
  const chunkOverlap = options?.chunkOverlap ?? 50;

  if (!text || text.length === 0) return [];

  // If text is shorter than chunkSize, return single chunk
  if (text.length <= chunkSize) {
    return [
      {
        chunkIndex: 0,
        charOffsetStart: 0,
        charOffsetEnd: text.length,
        chunkText: text,
      },
    ];
  }

  const chunks: TextChunk[] = [];
  let start = 0;
  let chunkIndex = 0;

  while (start < text.length) {
    let end = Math.min(start + chunkSize, text.length);

    // If not at end of text, attempt to break on a word or sentence boundary
    if (end < text.length) {
      const lastSpace = text.lastIndexOf(' ', end);
      const lastNewline = text.lastIndexOf('\n', end);
      const boundary = Math.max(lastSpace, lastNewline);

      // Only break on boundary if it doesn't shrink the chunk too much (at least 60% of chunkSize)
      if (boundary > start + chunkSize * 0.6) {
        end = boundary;
      }
    }

    const chunkText = text.slice(start, end).trim();
    if (chunkText.length > 0) {
      chunks.push({
        chunkIndex,
        charOffsetStart: start,
        charOffsetEnd: end,
        chunkText,
      });
      chunkIndex++;
    }

    if (end >= text.length) break;

    // Advance start position considering overlap
    start = end - chunkOverlap;
    const lastChunk = chunks[chunks.length - 1];
    if (lastChunk && start <= lastChunk.charOffsetStart) {
      start = lastChunk.charOffsetStart + 1;
    }
  }

  return chunks;
}
