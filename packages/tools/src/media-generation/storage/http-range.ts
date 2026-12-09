export interface ParsedHttpByteRange {
  start: number;
  end?: number | undefined;
}

/**
 * Parses a single HTTP RFC 9110 `Range: bytes=<start>-<end?>` header cleanly.
 * Multi-range, suffix-only (`bytes=-500`), or negative/descending ranges return `'INVALID'` so callers return 416.
 */
export function parseHttpByteRangeHeader(
  rawHeader: string | string[] | undefined
): ParsedHttpByteRange | 'INVALID' | undefined {
  if (rawHeader === undefined) {
    return undefined;
  }
  const value = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim();
  if (!value) {
    return undefined;
  }
  const match = /^bytes=(\d+)-(\d*)$/i.exec(value);
  if (!match) {
    return 'INVALID';
  }
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start < 0) {
    return 'INVALID';
  }
  if (!match[2]) {
    return { start };
  }
  const end = Number(match[2]);
  if (!Number.isSafeInteger(end) || end < start) {
    return 'INVALID';
  }
  return { start, end };
}
