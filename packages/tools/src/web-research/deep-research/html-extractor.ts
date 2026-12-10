/**
 * INFLOURA — HtmlArticleExtractor (Step 71 Unit 3)
 *
 * Implements deterministic HTML article content extraction, mandatory AST sanitization,
 * metadata extraction cascades, exact MIME-type routing, deterministic publication date parsing,
 * text normalization, surrogate-safe 50,000-character truncation, and cryptographic SHA-256 hashing.
 *
 * Reference: Step 71 Unit 3 Architecture Plan Revision 1.2.5 §4–§7
 */

import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { MAX_EXTRACTED_CHARACTERS } from './config.js';
import { UnsupportedContentTypeError, ExtractionError } from './errors.js';
import { ExtractedArticleSchema, type ExtractedArticle } from './schemas.js';
import type { FetchedPageResult } from './safe-fetcher.js';

export interface HtmlArticleExtractorOptions {
  /** Optional fallback title when all metadata sources are missing. */
  fallbackTitle?: string | undefined;
}

export class HtmlArticleExtractor {
  private readonly fallbackTitle?: string | undefined;

  constructor(options?: HtmlArticleExtractorOptions) {
    this.fallbackTitle = options?.fallbackTitle;
  }

  /**
   * Extracts clean, structured article content and metadata from a validated FetchedPageResult.
   *
   * @param page - Validated result from SafePageFetcher.fetch().
   * @returns Fully parsed and schema-validated ExtractedArticle record.
   * @throws {TypeError} When page is null, non-object, or missing required fields.
   * @throws {UnsupportedContentTypeError} When page.contentType is not text/html, application/xhtml+xml, or text/plain.
   * @throws {ExtractionError} When an unrecoverable extraction failure occurs.
   */
  public extract(page: FetchedPageResult): ExtractedArticle {
    // 1. Defensive Input-Shape Validation (§4.2)
    if (page === null || typeof page !== 'object') {
      throw new TypeError('page must be a non-null object');
    }

    if (typeof page.url !== 'string' || !page.url.trim()) {
      throw new TypeError('page.url must be a non-empty string');
    }

    let urlObj: URL;
    try {
      urlObj = new URL(page.url);
    } catch {
      throw new TypeError('page.url must be a valid URL');
    }

    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      throw new TypeError('page.url must use http: or https: scheme');
    }

    if (typeof page.finalUrl !== 'string' || !page.finalUrl.trim()) {
      throw new TypeError('page.finalUrl must be a non-empty string');
    }

    let finalUrlObj: URL;
    try {
      finalUrlObj = new URL(page.finalUrl);
    } catch {
      throw new TypeError('page.finalUrl must be a valid URL');
    }

    if (finalUrlObj.protocol !== 'http:' && finalUrlObj.protocol !== 'https:') {
      throw new TypeError('page.finalUrl must use http: or https: scheme');
    }

    if (
      typeof page.retrievalTimestamp !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(page.retrievalTimestamp)
    ) {
      throw new TypeError(
        'page.retrievalTimestamp must be a non-empty ISO-8601 UTC timestamp string'
      );
    }

    if (
      typeof page.statusCode !== 'number' ||
      !Number.isInteger(page.statusCode) ||
      page.statusCode < 100 ||
      page.statusCode > 599
    ) {
      throw new TypeError('page.statusCode must be an integer between 100 and 599');
    }

    if (typeof page.bodyText !== 'string') {
      throw new TypeError('page.bodyText must be a string');
    }

    if (typeof page.contentType !== 'string' || page.contentType.trim().length === 0) {
      throw new TypeError('page.contentType must be a non-empty string');
    }

    // 2. Exact MIME-Type Parsing & Routing (§5.1, §5.2)
    const rawMediaType = page.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (rawMediaType === 'text/plain') {
      return this.extractPlainText(page, finalUrlObj);
    }

    if (rawMediaType !== 'text/html' && rawMediaType !== 'application/xhtml+xml') {
      throw new UnsupportedContentTypeError(
        `Unsupported Content-Type: ${rawMediaType}. Only text/html, application/xhtml+xml, and text/plain are supported.`
      );
    }

    return this.extractHtml(page, finalUrlObj);
  }

  /**
   * Plain-text pipeline bypassing Cheerio DOM parsing (§7.6).
   */
  private extractPlainText(page: FetchedPageResult, finalUrlObj: URL): ExtractedArticle {
    const domain = finalUrlObj.hostname.toLowerCase();
    const normalizedDomain = domain.replace(/^www\./, '');

    let title = (
      finalUrlObj.hostname + (finalUrlObj.pathname !== '/' ? finalUrlObj.pathname : '')
    ).trim();
    if (!title) {
      title = 'Untitled Document';
    }

    const normalizedFullText = this.normalizeText(page.bodyText);
    const fullContentHash = this.computeSha256(normalizedFullText);

    const article: ExtractedArticle = {
      url: page.url,
      canonicalUrl: page.finalUrl,
      title,
      author: null,
      publishedDate: null,
      normalizedFullText,
      fullContentHash,
      retrievalTimestamp: page.retrievalTimestamp,
      httpStatus: page.statusCode,
      domain,
      normalizedDomain,
      publisherIndependence: 'UNKNOWN',
      syndicationStatus: 'UNKNOWN',
    };

    return ExtractedArticleSchema.parse(article);
  }

  /**
   * Full HTML extraction pipeline with Cheerio DOM sanitization and metadata cascades (§6, §7).
   */
  private extractHtml(page: FetchedPageResult, finalUrlObj: URL): ExtractedArticle {
    const domain = finalUrlObj.hostname.toLowerCase();
    const normalizedDomain = domain.replace(/^www\./, '');

    let $: cheerio.CheerioAPI;
    try {
      $ = cheerio.load(page.bodyText);
    } catch (err) {
      throw new ExtractionError(
        `Failed to parse HTML document: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // 1. Mandatory Non-Configurable DOM Sanitization (§7.1)
    // Structural / executable scripting tags
    $('script, style, noscript, template, object, embed, applet').remove();

    // Chrome and navigation
    $('nav, footer, header, aside').remove();

    // Forms and media controls
    $('form, svg, canvas, iframe, audio, video').remove();

    // AST-detectable hidden content
    $('[hidden]').remove();
    $('[aria-hidden="true"]').remove();
    $('[style]').each((_, el) => {
      const style = $(el).attr('style') || '';
      if (/display\s*:\s*none/i.test(style) || /visibility\s*:\s*hidden/i.test(style)) {
        $(el).remove();
      }
    });

    // Structural prompt-tag neutralization (§7.1.5)
    $('system, instructions, prompt, context, untrusted_web_content').remove();

    // 2. Canonical URL validation & fallback rules (§6.2)
    let canonicalUrl = page.finalUrl;
    const canonicalHref = $('link[rel="canonical"]').attr('href')?.trim();
    if (canonicalHref) {
      try {
        const resolved = new URL(canonicalHref, page.finalUrl);
        if (
          (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
          !resolved.username &&
          !resolved.password
        ) {
          canonicalUrl = resolved.href;
        }
      } catch {
        canonicalUrl = page.finalUrl;
      }
    }

    // 3. Article Title Precedence Hierarchy (§6.1)
    let title = '';
    const ogTitle = $('meta[property="og:title"]').attr('content')?.trim();
    const twitterTitle = $('meta[name="twitter:title"]').attr('content')?.trim();
    const docTitle = $('title').first().text().trim();
    const h1Text = $('article h1, body h1, h1').first().text().trim();

    if (ogTitle) {
      title = ogTitle;
    } else if (twitterTitle) {
      title = twitterTitle;
    } else if (docTitle) {
      title = docTitle;
    } else if (h1Text) {
      title = h1Text;
    } else if (this.fallbackTitle?.trim()) {
      title = this.fallbackTitle.trim();
    } else {
      const lastPathSegment = finalUrlObj.pathname.split('/').filter(Boolean).pop();
      if (lastPathSegment && lastPathSegment.trim()) {
        title = lastPathSegment.trim();
      } else if (finalUrlObj.hostname) {
        title = finalUrlObj.hostname.trim();
      } else {
        title = 'Untitled Document';
      }
    }

    // Collapse internal whitespace
    title = title.replace(/\s+/g, ' ').trim();
    if (!title) {
      title = 'Untitled Document';
    }

    // 4. Author Hierarchy (§6.3)
    let author: string | null = null;
    const metaAuthor = $('meta[name="author"]').attr('content')?.trim();
    const articleAuthor = $('meta[property="article:author"]').attr('content')?.trim();
    const twitterCreator = $('meta[name="twitter:creator"]').attr('content')?.trim();
    const authorSelector = $('[rel="author"], .author, .byline').first().text().trim();

    if (metaAuthor) {
      author = metaAuthor;
    } else if (articleAuthor) {
      author = articleAuthor;
    } else if (twitterCreator) {
      author = twitterCreator;
    } else if (authorSelector) {
      author = authorSelector.slice(0, 150);
    }

    // 5. Publication Date Deterministic Contract (§6.4)
    let publishedDateCandidate: string | null = null;
    const articlePublishedTime = $('meta[property="article:published_time"]').attr('content')?.trim();
    const metaDate = $(
      'meta[name="date"], meta[name="pubdate"], meta[name="dc.date.issued"]'
    ).attr('content')?.trim();
    const timeDatetime = $('time[datetime]').attr('datetime')?.trim();
    const timeText = $('time').first().text().trim();

    if (articlePublishedTime) {
      publishedDateCandidate = articlePublishedTime;
    } else if (metaDate) {
      publishedDateCandidate = metaDate;
    } else if (timeDatetime) {
      publishedDateCandidate = timeDatetime;
    } else if (timeText) {
      publishedDateCandidate = timeText;
    }

    const publishedDate = publishedDateCandidate
      ? this.parsePublicationDate(publishedDateCandidate)
      : null;

    // 6. Block-Element Paragraph Boundaries & Extraction (§7.2, §7.3)
    $('p, h1, h2, h3, h4, h5, h6, blockquote, tr, dt, dd, pre, div, section, article').after('\n\n');
    $('li').after('\n');

    const rawExtractedText = $('body').length > 0 ? $('body').text() : $.root().text();
    const normalizedFullText = this.normalizeText(rawExtractedText);
    const fullContentHash = this.computeSha256(normalizedFullText);

    const article: ExtractedArticle = {
      url: page.url,
      canonicalUrl,
      title,
      author: author || null,
      publishedDate,
      normalizedFullText,
      fullContentHash,
      retrievalTimestamp: page.retrievalTimestamp,
      httpStatus: page.statusCode,
      domain,
      normalizedDomain,
      publisherIndependence: 'UNKNOWN',
      syndicationStatus: 'UNKNOWN',
    };

    return ExtractedArticleSchema.parse(article);
  }

  /**
   * Deterministic publication date parser adhering strictly to Revision 1.2.5 §6.4.
   */
  public parsePublicationDate(raw: string): string | null {
    const str = raw.trim();
    if (!str) return null;

    const isPlausibleYear = (y: number) => y >= 1970 && y <= 2100;
    const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

    const isValidCalendarDay = (y: number, m: number, d: number): boolean => {
      if (!isPlausibleYear(y) || m < 1 || m > 12 || d < 1) return false;
      if (m === 2) {
        return d <= (isLeapYear(y) ? 29 : 28);
      }
      if ([4, 6, 9, 11].includes(m)) {
        return d <= 30;
      }
      return d <= 31;
    };

    // Grammar A: ISO-8601 / RFC 3339
    // 1. Date-only format: YYYY-MM-DD
    const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (dateOnlyMatch) {
      const y = parseInt(dateOnlyMatch[1]!, 10);
      const m = parseInt(dateOnlyMatch[2]!, 10);
      const d = parseInt(dateOnlyMatch[3]!, 10);
      if (!isValidCalendarDay(y, m, d)) return null;
      return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0)).toISOString();
    }

    // 2. Date-time with mandatory timezone offset
    const dateTimeMatch =
      /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/i.exec(
        str
      );
    if (dateTimeMatch) {
      const y = parseInt(dateTimeMatch[1]!, 10);
      const m = parseInt(dateTimeMatch[2]!, 10);
      const d = parseInt(dateTimeMatch[3]!, 10);
      const hh = parseInt(dateTimeMatch[4]!, 10);
      const mm = parseInt(dateTimeMatch[5]!, 10);
      const ss = parseInt(dateTimeMatch[6]!, 10);

      if (!isValidCalendarDay(y, m, d)) return null;
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;

      let ms = 0;
      if (dateTimeMatch[7]) {
        ms = Math.floor(parseFloat(`0.${dateTimeMatch[7]}`) * 1000);
      }

      const tz = dateTimeMatch[8]!;
      let offsetMinutes = 0;
      if (tz.toUpperCase() !== 'Z') {
        const sign = tz[0] === '-' ? -1 : 1;
        const tzHH = parseInt(tz.slice(1, 3), 10);
        const tzMM = parseInt(tz.length === 6 ? tz.slice(4, 6) : tz.slice(3, 5), 10);
        if (tzHH < 0 || tzHH > 14 || tzMM < 0 || tzMM > 59) return null;
        if (tzHH === 14 && tzMM > 0) return null;
        offsetMinutes = sign * (tzHH * 60 + tzMM);
      }

      const utcMs = Date.UTC(y, m - 1, d, hh, mm, ss, ms) - offsetMinutes * 60 * 1000;
      return new Date(utcMs).toISOString();
    }

    // Grammar B: Canonical HTTP-Date (IMF-fixdate, RFC 9110 §5.6.7)
    const imfMatch =
      /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(
        str
      );
    if (imfMatch) {
      const monthMap: Record<string, number> = {
        Jan: 1,
        Feb: 2,
        Mar: 3,
        Apr: 4,
        May: 5,
        Jun: 6,
        Jul: 7,
        Aug: 8,
        Sep: 9,
        Oct: 10,
        Nov: 11,
        Dec: 12,
      };
      const dayName = imfMatch[1]!;
      const d = parseInt(imfMatch[2]!, 10);
      const m = monthMap[imfMatch[3]!]!;
      const y = parseInt(imfMatch[4]!, 10);
      const hh = parseInt(imfMatch[5]!, 10);
      const mm = parseInt(imfMatch[6]!, 10);
      const ss = parseInt(imfMatch[7]!, 10);

      if (!isValidCalendarDay(y, m, d)) return null;
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;

      const utcMs = Date.UTC(y, m - 1, d, hh, mm, ss, 0);
      const expectedWeekday = new Date(utcMs).toUTCString().slice(0, 3);
      if (dayName !== expectedWeekday) return null;

      return new Date(utcMs).toISOString();
    }

    return null;
  }

  /**
   * Deterministic 4-stage text normalization pipeline with surrogate-safe truncation (§7.3, §7.4).
   */
  public normalizeText(text: string): string {
    if (!text) return '';

    // 1. CRLF normalization
    let normalized = text.replace(/\r\n?/g, '\n');

    // 2. Horizontal whitespace collapse
    normalized = normalized
      .split('\n')
      .map((line) => line.replace(/[ \t\u00A0]+/g, ' ').trim())
      .join('\n');

    // 3. Repeated newline collapse
    normalized = normalized.replace(/\n{3,}/g, '\n\n');

    // 4. Overall document trim
    normalized = normalized.trim();

    // 5. Hard 50,000 character cutoff with surrogate-pair safety (§7.4)
    if (normalized.length > MAX_EXTRACTED_CHARACTERS) {
      const code = normalized.charCodeAt(MAX_EXTRACTED_CHARACTERS - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        normalized = normalized.slice(0, MAX_EXTRACTED_CHARACTERS - 1);
      } else {
        normalized = normalized.slice(0, MAX_EXTRACTED_CHARACTERS);
      }
      normalized = normalized.trimEnd();
    }

    return normalized;
  }

  /**
   * Cryptographic SHA-256 lowercase hexadecimal hash (§7.5).
   */
  public computeSha256(text: string): string {
    return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
  }
}
