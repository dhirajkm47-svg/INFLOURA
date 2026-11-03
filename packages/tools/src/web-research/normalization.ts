import type {
  RawSearchResult,
  WebSearchResultItem,
  WebResearchEvidenceItem,
} from './types.js';

export interface NormalizedUrlResult {
  valid: boolean;
  normalizedUrl?: string | undefined;
  domain?: string | undefined;
  warning?: string | undefined;
}

/**
 * Sanitizes and validates an external URL:
 * - Ensures strictly http: or https: scheme
 * - Rejects dangerous schemes (javascript:, data:, file:, etc.)
 * - Strips common tracking parameters (utm_*, ref, fbclid)
 * - Extracts clean normalized domain
 */
export function sanitizeAndNormalizeUrl(rawUrl: string): NormalizedUrlResult {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, warning: 'Empty or invalid URL string' };
  }

  try {
    const parsed = new URL(rawUrl);

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        valid: false,
        warning: `Rejected non-HTTP(S) URL scheme: '${parsed.protocol}'`,
      };
    }

    const domain = parsed.hostname.toLowerCase().replace(/^www\./, '');

    // Strip common tracking parameters while preserving functional parameters
    const searchParams = new URLSearchParams(parsed.search);
    const trackingKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'fbclid', 'gclid'];
    for (const key of trackingKeys) {
      searchParams.delete(key);
    }
    parsed.search = searchParams.toString();
    parsed.hash = ''; // Strip fragments

    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      domain,
    };
  } catch {
    return { valid: false, warning: `Malformed URL: '${rawUrl}'` };
  }
}

/**
 * Checks if a domain matches a target filter domain (exact match or subdomain match)
 */
export function domainMatches(domain: string, targetDomain: string): boolean {
  const normDomain = domain.toLowerCase().replace(/^www\./, '');
  const normTarget = targetDomain.toLowerCase().replace(/^www\./, '');

  return normDomain === normTarget || normDomain.endsWith(`.${normTarget}`);
}

export interface DomainFilterResult {
  passed: RawSearchResult[];
  warnings: string[];
}

/**
 * Applies domain allowlist and blocklist filters with deterministic precedence
 */
export function filterResultsByDomain(
  results: RawSearchResult[],
  allowedDomains?: string[] | undefined,
  excludedDomains?: string[] | undefined
): DomainFilterResult {
  const passed: RawSearchResult[] = [];
  const warnings: string[] = [];

  for (const item of results) {
    const urlCheck = sanitizeAndNormalizeUrl(item.url);
    if (!urlCheck.valid || !urlCheck.domain) {
      if (urlCheck.warning) {
        warnings.push(`Filtered invalid URL '${item.url}': ${urlCheck.warning}`);
      }
      continue;
    }

    const domain = urlCheck.domain;

    // 1. Allowlist Filter: if defined, domain MUST match at least one allowed domain
    if (allowedDomains && allowedDomains.length > 0) {
      const isAllowed = allowedDomains.some((allowed) => domainMatches(domain, allowed));
      if (!isAllowed) {
        continue;
      }
    }

    // 2. Blocklist Filter: if defined, domain MUST NOT match any excluded domain
    if (excludedDomains && excludedDomains.length > 0) {
      const isExcluded = excludedDomains.some((excluded) => domainMatches(domain, excluded));
      if (isExcluded) {
        continue;
      }
    }

    passed.push(item);
  }

  return { passed, warnings };
}

/**
 * Deduplicates search results by normalized canonical URL
 */
export function deduplicateSearchResults(results: RawSearchResult[]): RawSearchResult[] {
  const seenUrls = new Set<string>();
  const deduplicated: RawSearchResult[] = [];

  for (const item of results) {
    const urlCheck = sanitizeAndNormalizeUrl(item.url);
    const key = urlCheck.normalizedUrl || item.url;

    if (!seenUrls.has(key)) {
      seenUrls.add(key);
      deduplicated.push(item);
    }
  }

  return deduplicated;
}

/**
 * Normalizes external publication timestamps:
 * - Missing, undefined, null, empty string (""), or whitespace-only ("   ") -> null
 * - Non-empty string -> trimmed string (preserved verbatim for downstream validation)
 * - Never fabricates timestamps or substitutes retrievedAt / Date.now()
 */
export function normalizePublicationDate(rawDate?: string | null | undefined): string | null {
  if (typeof rawDate !== 'string') {
    return null;
  }
  const trimmed = rawDate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Constructs structured evidence citations from validated search results
 */
export function constructEvidenceItems(
  results: WebSearchResultItem[],
  retrievedAt: string
): WebResearchEvidenceItem[] {
  return results.map((res) => ({
    sourceUrl: res.url,
    domain: res.domain,
    title: res.title,
    evidenceSnippet: res.snippet,
    retrievedAt,
    publishedAt: normalizePublicationDate(res.publishedAt),
  }));
}
