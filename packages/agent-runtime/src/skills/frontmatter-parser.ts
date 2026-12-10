import { SkillParseError, SkillValidationError } from './errors.js';
import { MarketingSkillMetadataSchema, validateSkillDirectoryMatch } from './schemas.js';
import type { MarketingSkill, ParseSkillOptions } from './types.js';

/**
 * Whitelist of permitted metadata keys in SKILL.md YAML frontmatter
 */
const ALLOWED_METADATA_KEYS = new Set<string>([
  'id',
  'name',
  'version',
  'taskTypes',
  'tags',
  'description',
  'allowedTools',
  'requiredTools',
]);

/**
 * Strips comments from an unquoted scalar, or verifies trailing comments after quoted strings.
 */
function stripInlineComment(val: string): string {
  const trimmed = val.trim();
  if (trimmed.startsWith('"')) {
    let escaped = false;
    for (let i = 1; i < trimmed.length; i++) {
      const c = trimmed[i]!;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (c === '\\') {
        escaped = true;
        continue;
      }
      if (c === '"') {
        const afterQuote = trimmed.slice(i + 1).trim();
        if (afterQuote.startsWith('#') || afterQuote === '') {
          return trimmed.slice(0, i + 1);
        }
        throw new SkillParseError(`Unexpected trailing characters after quoted string: "${afterQuote}"`);
      }
    }
    throw new SkillParseError(`Unclosed double quote in: "${trimmed}"`);
  }

  if (trimmed.startsWith("'")) {
    for (let i = 1; i < trimmed.length; i++) {
      const c = trimmed[i]!;
      if (c === "'") {
        const afterQuote = trimmed.slice(i + 1).trim();
        if (afterQuote.startsWith('#') || afterQuote === '') {
          return trimmed.slice(0, i + 1);
        }
        throw new SkillParseError(`Unexpected trailing characters after quoted string: "${afterQuote}"`);
      }
    }
    throw new SkillParseError(`Unclosed single quote in: "${trimmed}"`);
  }

  const commentIdx = trimmed.indexOf('#');
  if (commentIdx !== -1) {
    return trimmed.slice(0, commentIdx).trim();
  }
  return trimmed;
}

/**
 * Unescapes standard escape sequences in a double-quoted string.
 * Strictly rejects any unsupported escape sequence.
 */
function unescapeDoubleQuotedString(str: string): string {
  let result = '';
  for (let i = 0; i < str.length; i++) {
    const char = str[i]!;
    if (char === '\\') {
      if (i + 1 >= str.length) {
        throw new SkillParseError('Dangling backslash escape in double-quoted string');
      }
      const next = str[i + 1]!;
      switch (next) {
        case '\\':
          result += '\\';
          break;
        case '"':
          result += '"';
          break;
        case 'n':
          result += '\n';
          break;
        case 'r':
          result += '\r';
          break;
        case 't':
          result += '\t';
          break;
        case "'":
          result += "'";
          break;
        default:
          throw new SkillParseError(`Unsupported escape sequence "\\${next}" in double-quoted string`);
      }
      i++;
    } else {
      result += char;
    }
  }
  return result;
}

/**
 * Parses a scalar value (unquoted, single-quoted, or double-quoted)
 */
function parseScalar(val: string): string {
  const trimmed = val.trim();
  if (trimmed.length === 0) return '';

  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      throw new SkillParseError(`Unclosed single quote: ${trimmed}`);
    }
    const inside = trimmed.slice(1, -1);
    return inside.replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  }

  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) {
      throw new SkillParseError(`Unclosed double quote: ${trimmed}`);
    }
    const inside = trimmed.slice(1, -1);
    return unescapeDoubleQuotedString(inside);
  }

  return trimmed;
}

/**
 * Parses an inline bracket array, e.g. `[item1, "item2", 'item3']` or `[]`
 */
function parseInlineArray(inner: string, keyName: string): string[] {
  const items: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;

  for (let i = 0; i < inner.length; i++) {
    const char = inner[i]!;

    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }

    if (char === '\\' && (inSingleQuote || inDoubleQuote)) {
      current += char;
      escaped = true;
      continue;
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      current += char;
      continue;
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      current += char;
      continue;
    }

    if ((char === '[' || char === ']') && !inSingleQuote && !inDoubleQuote) {
      throw new SkillParseError(
        `Malformed array for "${keyName}": unexpected unquoted bracket "${char}"`
      );
    }

    if (char === ',' && !inSingleQuote && !inDoubleQuote) {
      const itemTrimmed = current.trim();
      if (itemTrimmed.length === 0) {
        throw new SkillParseError(`Malformed array for "${keyName}": empty element or leading comma`);
      }
      items.push(parseScalar(itemTrimmed));
      current = '';
      continue;
    }

    current += char;
  }

  if (inSingleQuote || inDoubleQuote) {
    throw new SkillParseError(`Malformed array for "${keyName}": unclosed quote inside array`);
  }

  const itemTrimmed = current.trim();
  if (itemTrimmed.length === 0) {
    if (items.length > 0) {
      throw new SkillParseError(`Malformed array for "${keyName}": trailing comma with empty element`);
    }
  } else {
    items.push(parseScalar(itemTrimmed));
  }

  return items;
}

/**
 * Extracts and parses the YAML frontmatter block from raw text.
 * Strictly checks tabs, duplicate keys, unknown keys, and syntax.
 */
export function parseFrontmatter(rawText: string): {
  metadata: Record<string, unknown>;
  body: string;
  rawFrontmatter: string;
} {
  const lines = rawText.split(/\r?\n/);
  if (lines.length === 0 || lines[0]?.trim() !== '---') {
    throw new SkillParseError('Missing opening frontmatter delimiter "---" on line 1');
  }

  let closingIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === '---') {
      closingIndex = i;
      break;
    }
  }

  if (closingIndex === -1) {
    throw new SkillParseError('Missing closing frontmatter delimiter "---"');
  }

  const frontmatterLines = lines.slice(1, closingIndex);
  const rawFrontmatter = frontmatterLines.join('\n');
  const body = lines.slice(closingIndex + 1).join('\n');

  // Check for tab characters in frontmatter lines
  for (let i = 0; i < frontmatterLines.length; i++) {
    const line = frontmatterLines[i]!;
    if (line.includes('\t')) {
      throw new SkillParseError(`Tab characters are not permitted in frontmatter (line ${i + 2})`);
    }
  }

  const seenKeys = new Set<string>();
  const metadata: Record<string, unknown> = {};

  for (let i = 0; i < frontmatterLines.length; i++) {
    const line = frontmatterLines[i]!;
    const trimmed = line.trim();

    if (trimmed === '' || trimmed.startsWith('#')) {
      continue;
    }

    // Line should not start with unexpected leading spaces (unless parsing list items)
    if (/^\s+/.test(line)) {
      throw new SkillParseError(`Unexpected indentation on line ${i + 2}: "${line}"`);
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) {
      throw new SkillParseError(`Invalid frontmatter line (missing colon) on line ${i + 2}: "${line}"`);
    }

    const rawKey = line.slice(0, colonIdx).trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(rawKey)) {
      throw new SkillParseError(`Invalid key format on line ${i + 2}: "${rawKey}"`);
    }

    if (!ALLOWED_METADATA_KEYS.has(rawKey)) {
      throw new SkillParseError(`Unrecognized metadata key on line ${i + 2}: "${rawKey}"`);
    }

    if (seenKeys.has(rawKey)) {
      throw new SkillParseError(`Duplicate metadata key on line ${i + 2}: "${rawKey}"`);
    }
    seenKeys.add(rawKey);

    const valStr = line.slice(colonIdx + 1).trim();

    if (valStr === '[]') {
      metadata[rawKey] = [];
    } else if (valStr === '') {
      // Possible multi-line list
      let nextIdx = i + 1;
      const listItems: string[] = [];
      let isList = false;

      while (nextIdx < frontmatterLines.length) {
        const nextLine = frontmatterLines[nextIdx]!;
        if (nextLine.trim() === '' || nextLine.trim().startsWith('#')) {
          nextIdx++;
          continue;
        }

        const listMatch = nextLine.match(/^(\s+)-\s+(.*)$/);
        if (listMatch) {
          isList = true;
          const rawItem = listMatch[2]!.trim();
          if (rawItem === '') {
            throw new SkillParseError(`Malformed list item (empty) on line ${nextIdx + 2}`);
          }
          const stripped = stripInlineComment(rawItem);
          if (stripped === '') {
            throw new SkillParseError(`Malformed list item (empty after stripping comment) on line ${nextIdx + 2}`);
          }
          listItems.push(parseScalar(stripped));
          nextIdx++;
        } else {
          break;
        }
      }

      if (isList) {
        metadata[rawKey] = listItems;
        i = nextIdx - 1;
      } else {
        metadata[rawKey] = '';
      }
    } else if (valStr.startsWith('[')) {
      if (!valStr.endsWith(']')) {
        throw new SkillParseError(`Malformed array: unclosed bracket for key "${rawKey}" on line ${i + 2}`);
      }
      const inner = valStr.slice(1, -1).trim();
      if (inner === '') {
        metadata[rawKey] = [];
      } else {
        metadata[rawKey] = parseInlineArray(inner, rawKey);
      }
    } else {
      const stripped = stripInlineComment(valStr);
      metadata[rawKey] = parseScalar(stripped);
    }
  }

  return { metadata, body, rawFrontmatter };
}

/**
 * Parses and strictly validates a complete SKILL.md document.
 * Throws SkillParseError on YAML syntax errors.
 * Throws SkillValidationError on schema violations or directory mismatches.
 * Returns an immutable MarketingSkill. Never returns partially validated output.
 */
export function parseSkillContent(
  rawContent: string,
  options?: ParseSkillOptions
): MarketingSkill {
  const { metadata: rawMetadata, body, rawFrontmatter } = parseFrontmatter(rawContent);

  const parseResult = MarketingSkillMetadataSchema.safeParse(rawMetadata);
  if (!parseResult.success) {
    const firstIssue = parseResult.error.issues[0];
    const pathStr = firstIssue?.path.join('.') ?? 'metadata';
    const msg = firstIssue?.message ?? 'Invalid metadata';
    throw new SkillValidationError(
      `Metadata validation failed for "${pathStr}": ${msg}`,
      typeof rawMetadata['id'] === 'string' ? rawMetadata['id'] : undefined,
      parseResult.error
    );
  }

  const metadata = parseResult.data;

  if (options?.expectedDirectoryName !== undefined) {
    validateSkillDirectoryMatch(metadata.id, options.expectedDirectoryName);
  }

  return Object.freeze({
    metadata: Object.freeze({
      ...metadata,
      taskTypes: Object.freeze([...metadata.taskTypes]),
      tags: Object.freeze([...metadata.tags]),
      allowedTools: metadata.allowedTools ? Object.freeze([...metadata.allowedTools]) : undefined,
      requiredTools: metadata.requiredTools ? Object.freeze([...metadata.requiredTools]) : undefined,
    }),
    content: body,
    rawFrontmatter,
  });
}
