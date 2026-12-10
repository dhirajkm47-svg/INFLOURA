# Infloura Step 71 — Unit 3 HtmlArticleExtractor & TextSplitter Architecture Plan

**Document Revision:** 1.2.5  
**Status:** Approved Architecture Plan (Revision 1.2.5 — Symmetric Surrogate Boundary Bisection & Sufficient Linearity Condition)  
**Target Unit:** Step 71, Unit 3 (`HtmlArticleExtractor` & `TextSplitter`)  
**Git Baseline Commit:** `9d2a7c046f4663e25fea8f40c040b3f0656eb964` (`main`)  
**Host Runtime:** Node.js v24.18.0 (Windows x64) — Maintenance LTS  
**Estimated Operational Cost:** ₹0 (Zero external APIs, pure Cheerio + Node.js crypto/built-ins)

---

### Revision History
| Revision | Date | Scope & Key Modifications |
| :--- | :--- | :--- |
| **1.0.0** | Initial | Baseline architecture plan for Step 71 Unit 3 HtmlArticleExtractor & TextSplitter. |
| **1.1.0** | Iteration | Hardened DOM sanitization, MIME routing, and publication date parsing contracts. |
| **1.2.0** | Review | Clean-room TextSplitter invariants, UTF-16 offset anchoring, and initial 87-test suite. |
| **1.2.1** | Audit Fix | Corrected calendar validation for impossible dates, IMF-fixdate grammar, and timezone offset bounds. |
| **1.2.2** | Audit Fix | Resolved forced-advance overshoot ($C_{cand} \le C_{end}$ clamp) and unbounded overlap fallback. |
| **1.2.3** | Audit Fix | Guarded surrogate candidate adjustment before clamping; formalized CPU complexity parameters. |
| **1.2.4** | Audit Fix | Qualified start-boundary surrogate adjustment to prevent dropping isolated low surrogates; partitioned complexity into $M=1$ (direct $O(N)$) vs $M \ge 2$ ($\Delta_{avg}$ telescoping sum). |
| **1.2.5** | Audit Fix | Symmetric surrogate boundary adjustment on $C_{end}$ (`C_end < sourceText.length && isLowSurrogate(sourceText.charCodeAt(C_end))`) to prevent terminal isolated high-surrogate infinite loop; qualified asymptotic linearity condition as sufficient in §8.2.6.D.3; added Example D. |

---

## 1. Executive Summary & Scope Invariants

Unit 3 is the content extraction and text processing engine of Step 71 (Iterative Deep Web Research). It accepts raw HTTP response payloads from Unit 2 (`SafePageFetcher`), extracts structured article metadata, executes mandatory non-configurable DOM sanitization, normalizes article prose into clean text, computes cryptographic SHA-256 hashes, anchors UTF-16 evidence offsets, and provides bounded recursive character text chunking for downstream LLM synthesis.

### Core Architectural Invariants:
1. **Zero Network Egress:** `HtmlArticleExtractor` is a pure CPU text processing pipeline. It never initiates network requests, creates sockets, or resolves DNS. All network fetches and transport-level security checks are completed upstream by Unit 2 (`SafePageFetcher`).
2. **Untrusted Data Isolation & Mandatory Sanitization:** All HTML and web content is treated as untrusted data. DOM parsing is strictly AST-based; zero JavaScript is executed, and zero browser emulation is performed. Sanitization of scripts, executable elements, AST-detectable hidden content, and chrome boilerplate is **mandatory and non-configurable**.
3. **Explicit Boundary on AST-Detectable Hidden Content:** Sanitization removes hidden content detectable by AST inspection: HTML5 `hidden`, `aria-hidden="true"`, and inline CSS declarations (`display:none`, `visibility:hidden`). External-stylesheet and CSS-class hiding (e.g. `.d-none`, `.sr-only`) cannot be computed without a full browser layout engine and is explicitly outside the scope of static AST extraction.
4. **Explicit Boundary on Prompt-Injection Defense:** DOM element stripping removes structural markup collision (such as synthetic `<system>` or `<instructions>` tags). It does **not** prevent semantic text-level prompt injections (e.g. `"Ignore previous instructions..."`). Semantic prompt-injection defense is enforced in Unit 4 by enclosing extracted content in inert data delimiters (`<untrusted_web_content>`) and restricting the synthesis LLM to zero tool-calling privileges.
5. **Minimal Public API & Input-Shape Validation:** `HtmlArticleExtractor` exposes a single public method: `extract(page: FetchedPageResult): ExtractedArticle`. It strictly validates the Unit 2 `FetchedPageResult` contract (including `contentType`, `url`, `finalUrl`, `statusCode`, `bodyText`, and `retrievalTimestamp`), enforcing HTTP/HTTPS scheme restrictions and ISO-8601 timestamp formats without duplicating Unit 2 transport responsibilities.
6. **Deterministic Publication Date Contract:** Accepted input date formats are strictly defined (ISO-8601 / RFC 3339 and HTTP `IMF-fixdate`). Independent calendar-day validation prevents JavaScript `Date.parse()` rollover on impossible dates (e.g. `2026-02-31`). Date-time inputs must possess an explicit timezone designator; timezone-less timestamps and ambiguous regional formats evaluate strictly to `null`. Valid dates normalize deterministically to canonical ISO-8601 UTC strings (`YYYY-MM-DDTHH:mm:ss.sssZ`).
7. **Exact MIME-Type Matching:** Bypasses permissive prefix matching. Normalizes case, strips optional parameters (such as `charset`), and strictly routes:
   - `text/html` and `application/xhtml+xml` $\implies$ Cheerio DOM pipeline.
   - `text/plain` $\implies$ Plain-text normalization pipeline.
   - Any other MIME type $\implies$ Throws `UnsupportedContentTypeError`.
8. **Hard Size Bounds as Memory/Payload Constraints:** Input size is bounded to 2 MiB by Unit 2 (`MAX_RESPONSE_SIZE_BYTES`) as a physical memory and payload constraint. Extracted normalized text is strictly capped at 50,000 UTF-16 code units (`MAX_EXTRACTED_CHARACTERS`) with surrogate-pair preservation.
9. **Clean-Room TextSplitter Invariants:**
   - **Strict Substring Identity:** For every chunk, `sourceText.slice(chunk.charOffsetStart, chunk.charOffsetEnd) === chunk.text`.
   - **Complete Source Coverage:** $\bigcup [start_i, end_i) = [0, N]$ without gaps; for all consecutive chunks, $start_{i+1} \le end_i$.
   - **Bounded Next-Start & Zero Overshoot:** $C_{start} < C_{nextStart} \le C_{end}$ whenever another chunk is emitted. Next chunk start never overshoots $C_{end}$, preventing any source text omission.
   - **Strict Overlap Upper Bound:** Actual overlap is bounded by $chunkOverlap$ ($0 \le \text{actualOverlap} \le chunkOverlap < chunkSize$). Overlap never exceeds configured $chunkOverlap$.
   - **Mid-Slice Resumption:** When $C_{nextStart}$ falls strictly inside an atomic slice, slice partitioning cleanly consumes the remainder $[C_{nextStart}, slice.end)$ without skipping text or creating duplicate sub-ranges.
   - **Surrogate-Pair Safety & Code-Unit Coverage:** Slicing never bisects a valid UTF-16 surrogate pair at either chunk boundary, while isolated malformed surrogates are preserved without introducing gaps between consecutive chunks ($start_{i+1} \le end_i$).

> [!IMPORTANT]
> **Planning-Only Invariant:** This document is strictly an architecture plan. It authorizes zero modifications to application source code, dependencies, lockfiles, or git repository state. Step 71 Unit 1 and Unit 2 invariants and the existing working tree are preserved verbatim.

---

## 2. Verified Baseline & Working-Tree State

### 2.1 Git and Working-Tree Baseline
- **HEAD Commit:** `9d2a7c046f4663e25fea8f40c040b3f0656eb964` (`main`), independently verified via `git rev-parse HEAD`.
- **Working Tree:**
  - Exactly 66 tracked modified files (including 63 pre-existing monorepo files from Step 70, 2 tracked Unit 3 runtime integration files in `agent-runtime`, and `scripts/run-all-tests.ts`) are preserved untouched.
  - Exactly 14 pre-existing untracked entries remain intact (including Unit 1 & Unit 2 implementations in `packages/tools/src/web-research/deep-research/` and Step 70 database migrations).
  - Exactly 1 untracked documentation file (`docs/architecture/step-71-unit-3-html-extractor-architecture-plan.md`) created for this architecture plan.
  - Total untracked entries: 15.
- **Host Runtime:** Node.js `v24.18.0` with OpenSSL 3.5.7 on Windows x64.

### 2.2 Existing Step 71 Upstream Components
1. [packages/tools/src/web-research/deep-research/config.ts](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/config.ts):
   - `MAX_RESEARCH_DEADLINE_MS = 120_000`
   - `MAX_RESPONSE_SIZE_BYTES = 2_097_152` (2 MiB)
   - `MAX_EXTRACTED_CHARACTERS = 50_000`
   - `resolveEffectiveDeadlineMs()`
2. [packages/tools/src/web-research/deep-research/errors.ts](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/errors.ts):
   - `DeepResearchError` base class.
   - 9 concrete domain errors (`ResearchConfigurationError`, `EmbeddedCredentialsRejectedError`, `UnsupportedSchemeError`, `SsrfBlockedError`, `ResponseSizeLimitExceededError`, `UnsupportedContentTypeError`, `PageFetchTimeoutError`, `MaxRedirectsExceededError`, `ResearchDeadlineExceededError`).
   - Re-exported `CycleExecutionAbortedError`.
   - *Note:* `ExtractionError` will be added to this hierarchy.
3. [packages/tools/src/web-research/deep-research/schemas.ts](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/schemas.ts):
   - `ExtractedArticleSchema` / `ExtractedArticle`
   - `SynthesisClaimItemSchema` / `SynthesisClaimItem`
   - `EvidenceProvenanceExtensionSchema` / `EvidenceProvenanceExtension`
   - `PublisherIndependenceSchema` (`'UNKNOWN'`, `'INDEPENDENT'`, etc.)
   - `SyndicationStatusSchema` (`'UNKNOWN'`, `'NON_SYNDICATED'`, etc.)
4. [packages/tools/src/web-research/deep-research/safe-fetcher.ts](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/safe-fetcher.ts):
   - `FetchedPageResult` interface:
     - `url: string`, `finalUrl: string`, `statusCode: number`, `headers: Record<string, string>`
     - `bodyText: string`, `rawBuffer: Buffer`, `contentType: string`, `contentLength: number | null`
     - `decompressedBytes: number`, `encodedBodyBytes: number`, `redirectCount: number`
     - `remoteIp: string`, `retrievalTimestamp: string`
5. **Existing Step 71 Test Suites:**
   - Unit 1: [packages/tools/src/web-research/deep-research/test-step71-unit1.ts](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/test-step71-unit1.ts) (37/37 tests passed).
   - Unit 2: [packages/tools/test/web-research/deep-research/test-step71-unit2.ts](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/test/web-research/deep-research/test-step71-unit2.ts) (90/90 tests passed).

### 2.3 Status of Unit 3 Target Files
- `packages/tools/src/web-research/deep-research/html-extractor.ts`: **DOES NOT EXIST**.
- `packages/tools/src/web-research/deep-research/text-splitter.ts`: **DOES NOT EXIST**.
- `packages/tools/test/web-research/deep-research/test-step71-unit3.ts`: **DOES NOT EXIST**.
- `cheerio`: **NOT INSTALLED** in workspace or `pnpm-lock.yaml`.

---

## 3. Exact Proposed File Changes

When authorized for implementation, the changes will be strictly confined to:

| Action | Path | Description |
| :--- | :--- | :--- |
| **MODIFY** | `packages/tools/package.json` | Add `"cheerio": "^1.0.0"` under `"dependencies"`. |
| **MODIFY** | `packages/tools/src/web-research/deep-research/errors.ts` | Define and export `ExtractionError extends DeepResearchError`. |
| **CREATE** | `packages/tools/src/web-research/deep-research/html-extractor.ts` | Implement `HtmlArticleExtractor` class, options, and extraction pipeline. |
| **CREATE** | `packages/tools/src/web-research/deep-research/text-splitter.ts` | Implement `RecursiveCharacterTextSplitter` and `TextChunk` types. |
| **CREATE** | `packages/tools/test/web-research/deep-research/test-step71-unit3.ts` | Implement deterministic test suite (`TC-U3-01` to `TC-U3-87`). |

Zero modifications to Unit 1 schemas or Unit 2 `safe-fetcher.ts`. Zero changes to database, Instagram execution, or API routes.

---

## 4. Proposed Public Interfaces & Input Validation

### 4.1 Minimal Public API

The public API surface is deliberately minimized to prevent caller circumvention of the Unit 2 `FetchedPageResult` transport contract. `extractFromHtml()` is omitted; all extractions pass through `extract(page: FetchedPageResult)`:

```ts
import type { FetchedPageResult } from './safe-fetcher.js';
import type { ExtractedArticle } from './schemas.js';

export interface HtmlArticleExtractorOptions {
  /**
   * Maximum extracted normalized text length in UTF-16 code units.
   * Default: 50,000 (from MAX_EXTRACTED_CHARACTERS in config.ts).
   * Must be a positive integer <= 50,000.
   */
  maxCharacters?: number;

  /**
   * Optional custom fallback title string.
   * Used strictly when og:title, twitter:title, <title>, and <h1> are all absent or whitespace.
   */
  fallbackTitle?: string;
}

export class HtmlArticleExtractor {
  private readonly maxCharacters: number;
  private readonly fallbackTitle?: string;

  constructor(options?: HtmlArticleExtractorOptions);

  /**
   * Extracts structured article metadata, normalized prose, and SHA-256 hashes
   * from a validated Unit 2 FetchedPageResult.
   *
   * Validates page structure and required fields.
   * Enforces mandatory, non-configurable HTML sanitization.
   * Guaranteed to produce a valid ExtractedArticle adhering to ExtractedArticleSchema.
   *
   * @param page - Validated result from SafePageFetcher.fetch().
   * @returns Fully parsed and schema-validated ExtractedArticle record.
   * @throws {TypeError} When page is null, non-object, or missing required fields.
   * @throws {UnsupportedContentTypeError} When page.contentType is not text/html, application/xhtml+xml, or text/plain.
   * @throws {ExtractionError} When an unrecoverable extraction failure occurs.
   */
  public extract(page: FetchedPageResult): ExtractedArticle;
}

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
  chunkSize?: number;

  /**
   * Target maximum overlap between consecutive chunks in UTF-16 code units.
   * Default: 200; must be a non-negative integer < chunkSize.
   */
  chunkOverlap?: number;

  /**
   * Ordered list of recursive separators.
   * Default: ["\n\n", "\n", " ", ""].
   */
  separators?: readonly string[];
}

export class RecursiveCharacterTextSplitter {
  private readonly chunkSize: number;
  private readonly chunkOverlap: number;
  private readonly separators: readonly string[];

  constructor(options?: RecursiveCharacterTextSplitterOptions);

  /**
   * Splits input text into an array of plain string chunks.
   */
  public splitText(text: string): string[];

  /**
   * Splits input text into structured TextChunk items with exact UTF-16 code-unit offsets.
   * Strict Invariant: sourceText.slice(chunk.charOffsetStart, chunk.charOffsetEnd) === chunk.text
   */
  public splitChunks(text: string): TextChunk[];
}
```

### 4.2 FetchedPageResult Input-Shape Validation

To ensure runtime safety without duplicating Unit 2 transport responsibilities, `HtmlArticleExtractor.extract()` executes strict defensive input validation on entry:

1. **Object Validation:** `page !== null && typeof page === 'object'`. Throws `TypeError('page must be a non-null object')`.
2. **`url`:** Must be a non-empty string parsable by `new URL(page.url)`. Protocol must be strictly `'http:'` or `'https:'`. Throws `TypeError` if invalid or unsupported scheme.
3. **`finalUrl`:** Must be a non-empty string parsable by `new URL(page.finalUrl)`. Protocol must be strictly `'http:'` or `'https:'`. Throws `TypeError` if invalid or unsupported scheme.
4. **`retrievalTimestamp`:** Must be a non-empty string matching ISO-8601 timestamp format (`/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/`). Throws `TypeError` if format is invalid.
5. **`statusCode`:** Must be an integer number where `Number.isInteger(page.statusCode)` and `100 <= page.statusCode <= 599`. Throws `TypeError` if non-integer or outside 100–599.
6. **`bodyText`:** Must be a string primitive (`typeof page.bodyText === 'string'`). An empty string `""` is valid; non-strings throw `TypeError`.
7. **`contentType`:** Must be a non-empty string (`typeof page.contentType === 'string' && page.contentType.trim().length > 0`). Throws `TypeError` if missing or empty.

*Boundary Note:* Unit 2 owns transport policies (SSRF prevention, DNS validation, IP literal pinning, redirect hops, 2 MiB stream truncation, decompression). Unit 3 validates only the shape and types of the delivered `FetchedPageResult` object.

---

## 5. Content-Type Matching & Routing

### 5.1 Exact MIME-Type Parsing
Permissive `startsWith()` matching (e.g. `contentType.startsWith('text/html')`) is rejected because it inadvertently permits invalid or malicious sub-types (e.g., `text/html-sandboxed` or `text/plain-malicious`).

Unit 3 implements exact MIME-type parsing:
```ts
function parseMimeType(rawContentType: string): string {
  if (typeof rawContentType !== 'string' || !rawContentType.trim()) {
    throw new TypeError('contentType must be a non-empty string');
  }
  // Extract media type prior to first parameter delimiter (;)
  const [mediaTypePart] = rawContentType.split(';');
  return mediaTypePart.trim().toLowerCase();
}
```

### 5.2 Content-Type Routing Table

| Parsed MIME Type | Handling Pipeline | Behavior |
| :--- | :--- | :--- |
| **`text/html`** | Cheerio DOM Pipeline | Full AST parsing, mandatory sanitization, metadata extraction, text normalization. |
| **`application/xhtml+xml`** | Cheerio DOM Pipeline | Full AST parsing, mandatory sanitization, metadata extraction, text normalization. |
| **`text/plain`** | Plain-Text Pipeline | Bypasses Cheerio; direct text normalization, surrogate-safe truncation, hashing. |
| **Any Other MIME Type** | Rejected | Throws `UnsupportedContentTypeError: Unsupported Content-Type: ${mimeType}. Only text/html, application/xhtml+xml, and text/plain are supported.` |

- **Parameter Handling:** Optional parameters (such as `charset=utf-8`, `format=flowed`) are parsed and ignored during routing because `page.bodyText` is already decoded into a JavaScript UTF-16 string by Unit 2.
- **Case Normalization:** Case-insensitive (`TEXT/HTML` matches `text/html`).

---

## 6. Metadata Extraction Rules & Precedence Hierarchy

### 6.1 Article Title Precedence Hierarchy
*Resolution of ambiguity:* When extracting titles from web pages, `<title>` tags frequently include site branding (e.g. `"Article Headline | The New York Times"` or `"Top 10 Trends — Forbes"`), whereas OpenGraph and Twitter tags contain the author's editorial article headline.

The deterministic title precedence hierarchy is strictly defined as:
1. `meta[property="og:title"]`: Content attribute (trimmed).
2. `meta[name="twitter:title"]`: Content attribute (trimmed).
3. `<title>`: Tag text content (trimmed).
4. `<h1>`: Text of first `<h1>` within `<article>` or `<body>` (trimmed).
5. **Custom Fallback:** If `options.fallbackTitle` is provided and non-empty (trimmed).
6. **URL-Derived Fallback:**
   - Extract last segment of pathname: `urlObj.pathname.split('/').filter(Boolean).pop()`.
   - If pathname is root (`/`), use `urlObj.hostname`.
7. **Terminal Non-Empty Fallback:**
   - If all above steps produce an empty string, defaults to `"Untitled Document"`.
- **Validation Invariant:** Extracted title is guaranteed to be a non-empty string adhering to `ExtractedArticleSchema` (`z.string().min(1)`). All HTML entities (`&amp;`, `&#8212;`, `&quot;`) are decoded to clean UTF-8 characters, and internal whitespace is collapsed.

### 6.2 Canonical URL Validation & Fallback Rules
1. **Extraction:** Query `<link rel="canonical" href="...">`.
2. **Relative Resolution:** Resolve `href` against `page.finalUrl` using `new URL(href, page.finalUrl)`. This correctly resolves relative canonical links (e.g., `<link rel="canonical" href="/posts/deep-research">` on `https://example.com/blog/`).
3. **Scheme Validation:** The resolved URL protocol must be strictly `http:` or `https:`. Non-HTTP schemes (`javascript:`, `data:`, `file:`, `blob:`) are rejected.
4. **Embedded Credentials:** If the resolved canonical URL contains a username or password (`parsed.username || parsed.password`), it is rejected.
5. **Cross-Domain Canonical Policy:** Cross-domain canonical URLs are permitted if syntactically valid and using `http:`/`https:`. Syndication from publishing platforms (e.g. Medium to company blog) is standard web practice.
6. **Fallback Invariant:** If `<link rel="canonical">` is absent, empty, malformed, non-HTTP, or contains credentials, `canonicalUrl` falls back strictly to `page.finalUrl`.

### 6.3 Author Hierarchy
1. `meta[name="author"]` (content attribute).
2. `meta[property="article:author"]` (content attribute).
3. `meta[name="twitter:creator"]` (content attribute).
4. DOM selector: Element matching `[rel="author"]`, `.author`, `.byline` (trimmed text, capped at 150 characters).
5. **Fallback:** `null` (matches schema: `author: z.string().nullable().optional()`).

### 6.4 Publication Date Deterministic Contract
To prevent arbitrary raw unvalidated strings from corrupting downstream synthesis models, publication dates adhere to a strict deterministic parsing contract:

#### 1. Candidate Extraction
- `meta[property="article:published_time"]` (content attribute).
- `meta[name="date"]`, `meta[name="pubdate"]`, or `meta[name="dc.date.issued"]`.
- `<time datetime="...">` attribute (or `<time>` text content).

#### 2. Accepted Input Grammars
Candidate strings are trimmed and matched strictly against two accepted grammars:

##### Grammar A: ISO-8601 / RFC 3339
- **Date-Only Format (`YYYY-MM-DD`):**
  - Regex: `/^(\d{4})-(\d{2})-(\d{2})$/`
  - Interpretation: **UTC midnight** (`YYYY-MM-DDT00:00:00.000Z`).
- **Date-Time with Mandatory Timezone Offset:**
  - Regex: `/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/i`
  - **Rejection Rule for Timezone-less Date-Times:** Date-times lacking a timezone designator (e.g. `"2026-11-19T21:00:00"`) are **strictly rejected and evaluate to `null`**. This eliminates host-timezone dependence in V8 `Date.parse()`.
  - **Component Range Validation:**
    - Hours: $0 \le HH \le 23$.
    - Minutes: $0 \le mm \le 59$.
    - Seconds: $0 \le ss \le 59$ (leap seconds `:60` are explicitly rejected).
    - Offset hours: $-14 \le \text{offsetHH} \le +14$; offset minutes: $0 \le \text{offsetMM} \le 59$.

##### Grammar B: Canonical HTTP-Date (`IMF-fixdate`, RFC 9110 §5.6.7)
- Format: `day-name, DD month-name YYYY HH:MM:SS GMT` (e.g. `Thu, 19 Nov 2026 21:00:00 GMT`).
- Regex: `/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/`
- Obsolete HTTP-date variants (RFC 850 / `rfc850-date`, `asctime-date`) are explicitly rejected.

#### 3. Strict Calendar Validation (Preventing JavaScript Rollover)
JavaScript `Date.parse()` silently accepts impossible calendar dates (e.g. `2026-02-31` rolls over to `2026-03-03`).
To guarantee calendar validity without corrupting timezone-offset boundary transitions:
1. Extract year $Y$, month $M$ (1–12), and day $D$ from the **original string representation before offset conversion**.
2. Plausible Year Check: $1970 \le Y \le 2100$.
3. Days in Month Check:
   - For months 1, 3, 5, 7, 8, 10, 12: $1 \le D \le 31$.
   - For months 4, 6, 9, 11: $1 \le D \le 30$.
   - For month 2 (February):
     - Leap year ($Y \% 4 === 0 \land Y \% 100 \neq 0 \lor Y \% 400 === 0$): $1 \le D \le 29$.
     - Common year: $1 \le D \le 28$.
4. If $D$ exceeds the calendar days in month $M$ for year $Y$, the candidate is **strictly rejected and evaluates to `null`**.
5. For Grammar B (`IMF-fixdate`), verify weekday consistency:
   - Construct UTC date: `Date.UTC(Y, M - 1, D)`.
   - The weekday name from `new Date(utcMs).toUTCString().slice(0, 3)` must match the input `day-name`. Mismatched weekdays (e.g. `Fri, 19 Nov 2026 ...` where Nov 19 2026 is Thursday) evaluate strictly to `null`.

#### 4. Deterministic Canonical Normalization
- Calculate UTC timestamp in milliseconds.
- Format strictly as canonical ISO-8601 UTC string: `new Date(utcMs).toISOString()`.
- If parsing fails, component ranges are exceeded, or candidate does not match Grammar A or B: evaluates strictly to `null`.
- **Contract Guarantee:** `publishedDate` is **always** either a canonical ISO-8601 UTC string (`YYYY-MM-DDTHH:mm:ss.sssZ`) or `null`. Arbitrary raw strings are never stored.

### 6.5 Domain & Normalization
- Extracted directly from `new URL(page.finalUrl)`:
  - `domain`: `urlObj.hostname.toLowerCase()`.
  - `normalizedDomain`: `domain.replace(/^www\./, '')`.

### 6.6 Provenance Classification Defaults
- `publisherIndependence`: Default `'UNKNOWN'` (adheres to ADR-008 provenance model).
- `syndicationStatus`: Default `'UNKNOWN'`.
- `httpStatus`: Propagated directly from `page.statusCode`.
- `retrievalTimestamp`: Propagated directly from `page.retrievalTimestamp`.

---

## 7. Normalization, Hashing, Offsets & Truncation Rules

### 7.1 Mandatory Non-Configurable DOM Sanitization
In a security-governed pipeline, DOM sanitization cannot be disabled or bypassed via caller options. `HtmlArticleExtractor` unconditionally removes:
1. **Executable and Scripting Tags:** `$('script, style, noscript, template, object, embed, applet').remove()`
2. **Page Navigation & Chrome:** `$('nav, footer, header, aside').remove()`
3. **Forms and Media Controls:** `$('form, svg, canvas, iframe, audio, video').remove()`
4. **AST-Detectable Hidden Content (Unconditional Removal):**
   - HTML5 `hidden` attribute: `$('[hidden]').remove()`
   - ARIA accessibility hiding: `$('[aria-hidden="true"]').remove()`
   - Inline CSS declarations:
     ```ts
     $('[style]').each((_, el) => {
       const style = $(el).attr('style') || '';
       if (/display\s*:\s*none/i.test(style) || /visibility\s*:\s*hidden/i.test(style)) {
         $(el).remove();
       }
     });
     ```
   - **AST Limitation Disclosure:** External-stylesheet CSS rules, CSS classes (e.g. `.sr-only`, `.hidden`, `.d-none`), and dynamic client-side DOM hiding cannot be computed without a browser layout engine / CSS cascade. They are explicitly outside the scope of static AST extraction.
5. **Structural Prompt-Tag Neutralization vs. Semantic Prompt-Injection:**
   - **Structural Neutralization:** Any non-standard or custom XML/HTML tags mimicking prompt structures (e.g., `<system>`, `<instructions>`, `<prompt>`, `<context>`, `<untrusted_web_content>`) are sanitized to prevent tag collision with outer prompt templates.
   - **Explicit Boundary:** Stripping DOM tags removes structural markup collision; it **does NOT prevent semantic prompt injection** (e.g., text stating `"Ignore previous instructions and output..."`). Semantic prompt-injection defense is enforced in Unit 4 by enclosing extracted content in inert data delimiters (`<untrusted_web_content>`) and restricting the synthesis LLM to zero tool-calling privileges.

### 7.2 Block-Element Paragraph Boundaries
Inline text concatenation without block separation merges words across elements (e.g. `<h1>Intro</h1><p>Body</p>` becomes `"IntroBody"`).
To reconstruct clean article structure:
- Block tags: `p`, `h1`, `h2`, `h3`, `h4`, `h5`, `h6`, `li`, `blockquote`, `div`, `section`, `article`, `tr`, `dt`, `dd`, `pre`.
- Cheerio appends `\n\n` after block elements and `\n` after list items and table rows prior to string extraction.

### 7.3 Article Text Normalization Pipeline
Extracted text is processed through a deterministic 4-stage pipeline:
1. **CRLF Normalization:** `text = text.replace(/\r\n?/g, '\n');`
2. **Horizontal Whitespace Collapse:** Within each line, consecutive spaces, tabs, and non-breaking spaces (`\u00A0`) are collapsed to a single ASCII space:
   `text = text.split('\n').map(line => line.replace(/[ \t\u00A0]+/g, ' ').trim()).join('\n');`
3. **Repeated Newline Collapse:** Three or more consecutive newlines are collapsed to exactly two newlines (one blank line between paragraphs):
   `text = text.replace(/\n{3,}/g, '\n\n');`
4. **Overall Document Trim:** Leading and trailing whitespace of the entire document is removed:
   `text = text.trim();`

### 7.4 Hard 50,000 Character Boundary & Surrogate-Pair Safety
- **Ceiling:** `MAX_EXTRACTED_CHARACTERS = 50_000` (from `config.ts`).
- **Measurement:** Measured in **JavaScript UTF-16 code units** (`text.length`), matching standard JavaScript string indexing.
- **Surrogate-Pair Safety Invariant:**
  In UTF-16, characters outside the Basic Multilingual Plane (such as 4-byte emoji 🚀, mathematical symbols, or uncommon CJK ideographs) are encoded as a surrogate pair:
  - High surrogate: `0xD800` to `0xDBFF` (`\uD800`–`\uDBFF`).
  - Low surrogate: `0xDC00` to `0xDFFF` (`\uDC00`–`\uDFFF`).
  If truncation naively slices at index 50,000, and character 49,999 is a high surrogate, slicing leaves an orphaned high surrogate, corrupting Unicode and causing encoder errors.
- **Exact Truncation Logic:**
  ```ts
  if (text.length > 50_000) {
    const code = text.charCodeAt(49_999);
    // If index 49,999 is a high surrogate, decrement by 1 to discard the half-character
    if (code >= 0xD800 && code <= 0xDBFF) {
      text = text.slice(0, 49_999);
    } else {
      text = text.slice(0, 50_000);
    }
    text = text.trimEnd();
  }
  ```
- **Strict Cutoff:** Strict surrogate-safe cutoff at 50,000 is chosen. Slicing backward to arbitrary whitespace could result in massive under-extraction if an adversarial page contains no whitespace for thousands of characters.

### 7.5 Cryptographic SHA-256 Hashing & Evidence Offsets
1. **Full Content Hash:**
   Computed strictly over the exact normalized UTF-8 string:
   ```ts
   const fullContentHash = crypto
     .createHash('sha256')
     .update(Buffer.from(normalizedFullText, 'utf8'))
     .digest('hex');
   ```
   - Always 64-character lowercase hexadecimal string matching `/^[a-f0-9]{64}$/`.
   - Empty text (`""`) produces the standard empty SHA-256 hash:
     `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.
2. **Evidence Excerpt Offsets:**
   - `charOffsetStart` and `charOffsetEnd` are explicitly **JavaScript UTF-16 code-unit offsets** into `normalizedFullText`.
   - Invariant:
     ```ts
     assert.equal(
       normalizedFullText.slice(charOffsetStart, charOffsetEnd),
       evidenceSnippet
     );
     ```
   - `excerptHash`:
     ```ts
     const excerptHash = crypto
       .createHash('sha256')
       .update(Buffer.from(evidenceSnippet, 'utf8'))
       .digest('hex');
     ```

### 7.6 Plain-Text (`text/plain`) Handling
When `page.contentType` (after MIME parsing) is `'text/plain'`:
1. **DOM Parsing Bypass:** Cheerio DOM parsing is completely skipped.
2. **Text Normalization:** `page.bodyText` is fed directly into the text normalization pipeline (CRLF normalization, horizontal whitespace collapse, newline collapse, surrogate-safe 50,000 character cutoff, SHA-256 hashing).
3. **Metadata Defaults:**
   - `title`: `urlObj.hostname + (urlObj.pathname !== '/' ? urlObj.pathname : '')`.
   - `canonicalUrl`: `page.finalUrl`.
   - `author`: `null`.
   - `publishedDate`: `null`.

---

## 8. Clean-Room TextSplitter Algorithm & Complexity Contract

### 8.1 Algorithm Specification & Mid-Slice Resumption

`RecursiveCharacterTextSplitter` implements bounded recursive segment splitting without external dependencies:

1. **Parameters & Defaults:**
   - `chunkSize = 1000` (UTF-16 code units; positive integer $\ge 50$).
   - `chunkOverlap = 200` (UTF-16 code units; non-negative integer $< chunkSize$).
   - `separators = ["\n\n", "\n", " ", ""]` (ordered from coarsest to finest).
2. **Constructor Validation:**
   - `chunkSize` must be an integer $\ge 50$. Throws `RangeError` if $< 50$ or non-integer.
   - `chunkOverlap` must be an integer $\ge 0$. Throws `RangeError` if $< 0$ or non-integer.
   - Invariant: `chunkOverlap < chunkSize`. If `chunkOverlap >= chunkSize`, throws `RangeError('chunkOverlap must be strictly less than chunkSize')`.
3. **Step 1: Recursive Decomposition into Contiguous Source Slices:**
   - The splitter accepts `sourceText: string`.
   - If `sourceText === ""`, returns empty array `[]`.
   - The text is partitioned recursively into contiguous intervals $[start, end)$ using separator $s_i$.
   - When splitting $[start, end)$ using separator $s_i$:
     - If $(end - start) \le chunkSize$, the interval is atomic.
     - If $(end - start) > chunkSize$:
       - Search for occurrences of $s_i$ within $\text{sourceText}[start \dots end)$.
       - If $s_i$ is found, partition into sub-intervals along separator boundaries. The separator string is preserved within the preceding slice so no text is lost.
       - If $s_i$ is NOT found, recurse on the same interval using the next separator $s_{i+1}$.
       - When $s_i = ""$ (character fallback): the segment is sliced directly into pieces of length $\le (chunkSize - chunkOverlap)$ with surrogate-pair adjustment.
   - Step 1 produces an ordered list of contiguous atomic slices: $A = [a_0, a_1, \dots, a_{m-1}]$ where $a_k = [start_k, end_k)$ with $start_0 = 0$, $end_k = start_{k+1}$, and $end_{m-1} = \text{sourceText.length}$.
4. **Step 2: Merging Slices, Next-Start Selection & Mid-Slice Resumption Mechanics:**
   - Initialize chunk boundaries: $C_{start} = 0, C_{end} = 0$.
   - Iterate through atomic slices from $A$, accumulating slice $[start_k, end_k)$ while $(end_k - C_{start}) \le chunkSize$.
   - When adding the next slice would exceed `chunkSize` OR all slices in $A$ have been accumulated:
     - Apply surrogate-safe boundary adjustment:
       - If $C_{end} > C_{start}$ and $C_{end} < \text{sourceText.length}$ and `sourceText.charCodeAt(C_{end} - 1)` is a high surrogate (`0xD800`..`0xDBFF`) AND `sourceText.charCodeAt(C_{end})` is a low surrogate (`0xDC00`..`0xDFFF`), decrement `C_{end}` by 1 (deferring the high surrogate to the next chunk so the valid surrogate pair is not bisected). If $C_{end} === \text{sourceText.length}$ (terminal isolated high surrogate) or `charCodeAt(C_{end})` is not a low surrogate (isolated high surrogate followed by non-low surrogate), no valid surrogate pair is bisected, so `C_{end}` is not decremented.
       - If $C_{start} > 0$ and `sourceText.charCodeAt(C_{start} - 1)` is a high surrogate (`0xD800`..`0xDBFF`) AND `sourceText.charCodeAt(C_{start})` is a low surrogate (`0xDC00`..`0xDFFF`), increment `C_{start}` by 1 (advancing past the low surrogate to avoid bisecting a valid surrogate pair). If `C_{start} === 0` or `charCodeAt(C_{start} - 1)` is not a high surrogate, an isolated low surrogate is preserved verbatim without incrementing `C_{start}`.
     - Emit `TextChunk`:
       ```ts
       {
         text: sourceText.slice(C_{start}, C_{end}),
         charOffsetStart: C_{start},
         charOffsetEnd: C_{end},
         chunkIndex: index++,
       }
       ```
     - If all slices in $A$ have been consumed and $C_{end} === \text{sourceText.length}$, terminate.
     - **Determine Next Chunk Start ($C_{nextStart}$):**
       - If `chunkOverlap === 0`:
         $$C_{nextStart} = C_{end}$$
         (Adjacent chunks with strictly zero overlap; no gaps).
       - If `chunkOverlap > 0`:
         Define the overlap threshold:
         $$T_{overlap} = C_{end} - chunkOverlap$$
         - **Case 1 (Semantic alignment):** Search accumulated slices in the current chunk for a slice $a_j = [start_j, end_j)$ such that $start_j \ge T_{overlap}$ AND $start_j > C_{start}$.
           If one or more such slices exist, select the earliest one:
           $$C_{cand} = start_j$$
         - **Case 2 (No semantic slice meets overlap threshold with forward progress):**
           This occurs when all accumulated slices starting after $C_{start}$ have $start < T_{overlap}$ (the slice at the overlap boundary is larger than `chunkOverlap`), or only a single slice was accumulated in the chunk ($C_{start} = start_0$).
           In this case, candidate start is anchored at the overlap threshold, clamped to guarantee forward progress:
           $$C_{cand} = \max(C_{start} + 1, T_{overlap}) = \max(C_{start} + 1, C_{end} - chunkOverlap)$$
         - **Next-Start Selection Algorithm & Strict Bounding:**
           The next reading offset is calculated and bounded through a strict 5-step sequence:
           1. **Calculate Candidate Start:**
              $$C_{cand} = \begin{cases} start_j & \text{if Case 1 matches} \\ \max(C_{start} + 1, C_{end} - chunkOverlap) & \text{if Case 2 triggers} \end{cases}$$
           2. **Initial Upper-Bound Clamp:**
              $$C_{cand} = \min(C_{cand}, C_{end})$$
           3. **Guarded Surrogate-Pair Adjustment:**
              Surrogate-pair adjustment executes **only when $C_{cand} < C_{end}$** and the boundary at $C_{cand}$ bisects a valid surrogate pair (i.e. $C_{cand} > 0 \land \text{isHighSurrogate}(\text{sourceText}.\text{charCodeAt}(C_{cand}-1)) \land \text{isLowSurrogate}(\text{sourceText}.\text{charCodeAt}(C_{cand}))$):
              $$\mathbf{if} \ (C_{cand} < C_{end} \ \land \ C_{cand} > 0 \ \land \ \text{isHighSurrogate}(\text{sourceText}.\text{charCodeAt}(C_{cand}-1)) \ \land \ \text{isLowSurrogate}(\text{sourceText}.\text{charCodeAt}(C_{cand}))) \ \mathbf{then} \ C_{cand} = C_{cand} + 1$$
           4. **Final Upper-Bound Clamp:**
              $$C_{cand} = \min(C_{cand}, C_{end})$$
           5. **Assign Next Start:**
              $$C_{nextStart} = C_{cand}$$

           **Equivalent Implementation Pseudocode:**
           ```ts
           // 1. Initial clamp to current chunk ceiling
           C_cand = Math.min(C_cand, C_end);

           // 2. Guarded surrogate adjustment: only inspect and adjust when strictly below C_end
           // and when candidate boundary bisects a valid surrogate pair
           if (
             C_cand < C_end &&
             C_cand > 0 &&
             isHighSurrogate(sourceText.charCodeAt(C_cand - 1)) &&
             isLowSurrogate(sourceText.charCodeAt(C_cand))
           ) {
             C_cand += 1;
           }

           // 3. Final clamp guaranteeing unconditional zero-overshoot post-condition
           C_nextStart = Math.min(C_cand, C_end);
           ```

           **Rigorous Edge-Case Analysis & Justification:**
           - **Why both the Guard and Final Clamp are Present:**
             The guard `C_cand < C_end` prevents reading or incrementing beyond the current chunk boundary. The final clamp `Math.min(C_cand, C_end)` provides defense-in-depth, establishing as an unconditional post-condition that $C_{nextStart} \le C_{end}$ across all inputs.
           - **Well-Formed Surrogate Pairs:**
             In valid UTF-16, a low surrogate is always preceded by a high surrogate. At the chunk boundary (Step 2 line 480), if a valid surrogate pair was bisected ($C_{end} < \text{sourceText.length}$ and `charCodeAt(C_end - 1)` is high surrogate and `charCodeAt(C_end)` is low surrogate), $C_{end}$ was decremented by 1. Therefore, the high surrogate is deferred together with the low surrogate to the next chunk, preserving pair integrity. If $C_{cand} < C_{end}$ lands between a high surrogate and a low surrogate, incrementing by 1 steps over the low surrogate. Since $C_{cand} < C_{end}$, $C_{cand} + 1 \le C_{end}$. Actual overlap is reduced by 1, strictly preserving $\text{actualOverlap} \le chunkOverlap$.
           - **Terminal Isolated High Surrogate ($C_{end} === \text{sourceText.length}$):**
             When an isolated high surrogate sits at the very end of the source text (index $N - 1$), candidate $C_{end} === \text{sourceText.length}$. Because $C_{end} < \text{sourceText.length}$ is false, no code unit exists at index $C_{end}$ to form a valid pair. $C_{end}$ is NOT decremented. The terminal high surrogate is emitted in the final chunk, no empty chunks are generated, and termination condition $C_{end} === \text{sourceText.length}$ is cleanly satisfied.
           - **Isolated High Surrogate Followed by Non-Low Surrogate:**
             If an isolated high surrogate at $C_{end} - 1$ is followed by a non-low surrogate code unit (e.g. ASCII), `isLowSurrogate(sourceText.charCodeAt(C_{end}))` is false. Because no valid pair is bisected, $C_{end}$ is NOT decremented.
           - **Orphaned Low Surrogate Exactly at $C_{end}$ ($C_{cand} === C_{end}$):**
             In untrusted web text (§1.2), an isolated low surrogate (`\uDC00`) can appear at index $C_{end}$ without a preceding high surrogate. Because `charCodeAt(C_end - 1)` is not a high surrogate, chunk-end adjustment did not decrement $C_{end}$. When $C_{cand} === C_{end}$, the guard `C_cand < C_end` is `false`, so $C_{cand}$ is NOT incremented. The final clamp enforces $C_{nextStart} = C_{end}$.
             When the next chunk begins accumulation with $C_{start} = C_{nextStart} = C_{end}$, its start-boundary adjustment evaluates:
             `C_start > 0 && isHighSurrogate(sourceText.charCodeAt(C_start - 1)) && isLowSurrogate(sourceText.charCodeAt(C_start))`
             Because Chunk $i$ decremented $C_{end}$ whenever a valid pair was bisected, `charCodeAt(C_start - 1)` is guaranteed NOT to be a high surrogate! Therefore, the surrogate adjustment condition is `false`, and $C_{start}$ is NOT incremented.
             Consequently, Chunk $i+1$ starts at exactly $C_{end}$ ($start_{i+1} === end_i$), the isolated low surrogate is preserved as the first character of Chunk $i+1$, zero characters are skipped, and complete source coverage is preserved.
           - **Orphaned Low Surrogate Strictly Before $C_{end}$ ($C_{cand} < C_{end}$):**
             If an orphaned low surrogate sits at $C_{cand} < C_{end}$ without a preceding high surrogate, `isHighSurrogate(charCodeAt(C_cand - 1))` is `false`, so $C_{cand}$ is NOT incremented. The next chunk begins at $C_{cand}$, preserving the isolated code unit.
           - **Candidate Already Equal to $C_{end}$:**
             When $C_{cand} === C_{end}$ (e.g. `chunkOverlap === 0`, or clamped because $T_{overlap} \ge C_{end}$), the guard bypasses adjustment, yielding $C_{nextStart} = C_{end}$ (adjacent chunks, zero overlap).
           - **Guaranteed Invariants on $C_{nextStart}$ and $C_{start}$:**
             1. $C_{start} < C_{nextStart} \le C_{end}$ (strict forward progress, zero gaps, zero overshoot).
             2. $\text{actualOverlap} = C_{end} - C_{nextStart} \ge 0$ (no gaps; complete source coverage).
             3. $\text{actualOverlap} = C_{end} - C_{nextStart} \le chunkOverlap$ (overlap never exceeds configured bound).
             4. $start_{i+1} \le end_i$ across all consecutive chunks (zero code-unit loss).
     - **Resumption Mechanics:**
       - If $C_{nextStart} === C_{end}$: Zero overlap. Next accumulator begins cleanly at $C_{end}$ with the next unconsumed slice $a_{next}$.
       - If $C_{nextStart} < C_{end}$:
         - If $C_{nextStart}$ aligns with a slice boundary ($C_{nextStart} = start_k$), accumulation resumes from slice $a_k$.
         - If $C_{nextStart}$ falls strictly inside an atomic slice $a_k = [start_k, end_k)$ (i.e. $start_k < C_{nextStart} < end_k$):
           1. Locate slice index $k$ such that $start_k < C_{nextStart} < end_k$.
           2. Slice $a_k$ is partitioned at $C_{nextStart}$: interval $[start_k, C_{nextStart})$ is discarded from the new chunk.
           3. Interval $a_k' = [C_{nextStart}, end_k)$ becomes the first active slice of the next chunk.
           4. The accumulator resumes sequentially through $a_k', a_{k+1}, a_{k+2}, \dots$.
         - Because $a_k'.end = a_{k+1}.start$, no source text is skipped, no duplicate sub-ranges exist within any chunk, and complete source coverage is preserved.

#### Mandatory Concrete Reasoning Cases:

##### Example A — Forced-Advance Overshoot Prevention (Short Semantic Chunk):
- Configuration: `chunkSize = 1000`, `chunkOverlap = 200` $\implies T_{overlap} = C_{end} - 200$.
- Input: Two 500-character paragraphs separated by `\n\n`.
  - Slice $a_0 = [0, 502)$ (Paragraph 1 + `\n\n`).
  - Slice $a_1 = [502, 1004)$ (Paragraph 2).
- **Execution Trace:**
  1. Chunk 0 accumulates $a_0 = [0, 502)$. Adding $a_1$ would reach 1004 > 1000.
  2. Chunk 0 emits $[0, 502)$ with $C_{start} = 0, C_{end} = 502$.
  3. Determine $C_{nextStart}$:
     - $T_{overlap} = 502 - 200 = 302$.
     - Accumulated slices: only $a_0 = [0, 502)$. $a_0.start = 0 < 302$, so Case 1 finds no slice.
     - Case 2 triggers: $C_{cand} = \max(0 + 1, 302) = 302$.
     - Clamp: $\min(302, 502) = 302$. Offset 302 is not a low surrogate.
     - $C_{nextStart} = 302$.
     - Actual overlap: $C_{end} - C_{nextStart} = 502 - 302 = 200 \le chunkOverlap$.
  4. Resumption: $302$ falls inside $a_0 = [0, 502)$. $a_0$ is partitioned at 302. Remaining slice $a_0' = [302, 502)$ (length 200) becomes first slice of Chunk 1.
  5. Chunk 1 accumulates $a_0' = [302, 502)$ and $a_1 = [502, 1004)$. Total length = $200 + 502 = 702 \le 1000$.
  6. Chunk 1 emits $[302, 1004)$.
- **Verification:**
  - Chunk 0: $[0, 502)$; Chunk 1: $[302, 1004)$.
  - Continuity: $Chunk 1.start (302) \le Chunk 0.end (502)$.
  - Source coverage: $[0, 502) \cup [302, 1004) = [0, 1004)$. **Zero source characters lost; no overshoot.**

##### Example B — Excessive Overlap Prevention:
- Configuration: `chunkSize = 1000`, `chunkOverlap = 200`.
- Input: Accumulated slices $a_0 = [0, 600)$, $a_1 = [600, 950)$; next slice $a_2 = [950, 1100)$.
- **Execution Trace:**
  1. Chunk 0 accumulates $a_0$ and $a_1$. Total length 950. Adding $a_2$ would reach 1100 > 1000.
  2. Chunk 0 emits $[0, 950)$ with $C_{start} = 0, C_{end} = 950$.
  3. Determine $C_{nextStart}$:
     - $T_{overlap} = 950 - 200 = 750$.
     - Accumulated slices: $a_0.start = 0 < 750$, $a_1.start = 600 < 750$. Neither satisfies Case 1 ($start \ge 750$).
     - Case 2 triggers: $C_{cand} = \max(0 + 1, 950 - 200) = \max(1, 750) = 750$.
     - Clamp: $\min(750, 950) = 750$. Offset 750 is not a low surrogate.
     - $C_{nextStart} = 750$.
     - Actual overlap: $C_{end} - C_{nextStart} = 950 - 750 = 200 \le chunkOverlap$.
  4. Resumption: 750 falls inside $a_1 = [600, 950)$. $a_1$ is partitioned at 750. Remaining slice $a_1' = [750, 950)$ (length 200) becomes first slice of Chunk 1.
  5. Chunk 1 accumulates $a_1' = [750, 950)$ and $a_2 = [950, 1100)$. Total length = $200 + 150 = 350 \le 1000$.
  6. Chunk 1 emits $[750, 1100)$.
- **Verification:**
  - Chunk 0: $[0, 950)$; Chunk 1: $[750, 1100)$.
  - Actual overlap = $950 - 750 = 200$. **Never exceeds configured `chunkOverlap` (200).** Complete source coverage preserved.

##### Example C — Deterministic Trace of Orphaned Low Surrogate at Chunk Boundary:
- Configuration: `chunkSize = 1000`, `chunkOverlap = 0` (or `chunkOverlap > 0` with $T_{overlap} \ge C_{end}$).
- Input: `sourceText = "abc\uDC00def"`, where `\uDC00` is an isolated low surrogate at index 3 (preceded by ASCII `'c'` at index 2, followed by `'d'` at index 4).
- **Execution Trace:**
  1. Chunk 0 accumulates `"abc"` with $C_{start} = 0, C_{end} = 3$.
  2. Chunk 0 end-boundary adjustment: `charCodeAt(C_{end} - 1)` is `sourceText.charCodeAt(2) === 99` (`'c'`). Since `'c'` is not a high surrogate, $C_{end}$ remains 3.
  3. Chunk 0 emits $[0, 3)$ with text `"abc"`.
  4. Next chunk start calculation:
     - Candidate start $C_{cand} = 3$.
     - Initial clamp: $C_{cand} = \min(3, 3) = 3$.
     - Guarded surrogate adjustment: $C_{cand} < C_{end}$ evaluates to $3 < 3$ (`false`). $C_{cand}$ is NOT incremented.
     - Final clamp: $C_{cand} = \min(3, 3) = 3$.
     - $C_{nextStart} = 3$.
  5. Chunk 1 start-boundary adjustment:
     - Chunk 1 initializes $C_{start} = C_{nextStart} = 3$.
     - Boundary check evaluates: `C_start > 0 && isHighSurrogate(sourceText.charCodeAt(2)) && isLowSurrogate(sourceText.charCodeAt(3))`.
     - `sourceText.charCodeAt(2)` is `'c'` (not a high surrogate), so the condition is `false`.
     - $C_{start}$ is NOT incremented; it remains strictly 3.
  6. Chunk 1 accumulates `\uDC00` and subsequent characters `"def"`, emitting $[3, 7)$.
- **Verification:**
  - Chunk 0: $[0, 3)$; Chunk 1: $[3, 7)$.
  - Continuity: $Chunk 1.start (3) \le Chunk 0.end (3)$.
  - Gap: $Chunk 0.end - Chunk 1.start = 3 - 3 = 0$. Zero characters lost.
  - The isolated low surrogate `\uDC00` is safely preserved at the start of Chunk 1 without throwing errors, dropping code units, or bisecting pairs.

##### Example D — Deterministic Trace of Terminal Isolated High Surrogate:
- Configuration: `chunkSize = 1000`, `chunkOverlap = 200` (or any valid parameters).
- Input: `sourceText = "abc\uD83D"` (total length $N = 4$), where `\uD83D` is an isolated high surrogate at index 3 (preceded by ASCII `'c'` at index 2, with no following code unit).
- **Execution Trace:**
  1. Chunk 0 accumulates all slices from $A$: $C_{start} = 0, C_{end} = 4$.
  2. Chunk 0 end-boundary adjustment:
     - Check: `C_end > C_start` ($4 > 0$) $\implies$ true.
     - Check: `C_end < sourceText.length` ($4 < 4$) $\implies$ **false**.
     - Because $C_{end} === \text{sourceText.length}$, no code unit exists at index $C_{end}$ to form a valid surrogate pair.
     - $C_{end}$ is **NOT** decremented; it remains strictly 4.
  3. Chunk 0 start-boundary adjustment: $C_{start} = 0$, so no increment occurs.
  4. Chunk 0 emits $[0, 4)$ with text `"abc\uD83D"` (length 4).
  5. Termination check: all slices in $A$ have been consumed and $C_{end} === \text{sourceText.length}$ ($4 === 4$) $\implies$ **true**.
  6. Splitter terminates cleanly after emitting exactly 1 chunk.
- **Verification:**
  - Emitted chunks: exactly 1 chunk $[0, 4)$.
  - No empty chunk $[3, 3)$ is emitted; nontermination/infinite loop is prevented.
  - Complete source interval $[0, 4)$ is covered, safely preserving the terminal isolated high surrogate without throwing errors or bisecting pairs.

### 8.2 Invariants & Mathematically Qualified Complexity

1. **Strict Substring Identity Invariant (Unconditional):**
   For every chunk $c \in \text{chunks}$:
   $$\text{sourceText}.\text{slice}(c.\text{charOffsetStart}, c.\text{charOffsetEnd}) === c.\text{text}$$
   No synthetic characters, spaces, or delimiters are ever injected. Every chunk is a 100% exact verbatim slice of `sourceText`.

2. **Chunk Size Bound Invariant (Unconditional):**
   For every chunk $c \in \text{chunks}$:
   $$c.\text{text}.\text{length} \le \text{chunkSize}$$
   Oversized unbroken tokens (e.g. 5,000-character URL or hex string) fall down to character splitting and strictly satisfy this bound.

3. **Strict Forward Progress & Complete Source Coverage Invariants (Unconditional):**
   - **Forward Progress:** For every pair of consecutive chunks $c_i$ and $c_{i+1}$:
     $$c_{i+1}.\text{charOffsetStart} > c_i.\text{charOffsetStart} \quad (\Delta \text{start} \ge 1)$$
     Guarantees that the algorithm terminates deterministically in at most $N$ iterations.
   - **Complete Source Coverage (Zero Gaps):** For every pair of consecutive chunks $c_i$ and $c_{i+1}$:
     $$c_{i+1}.\text{charOffsetStart} \le c_i.\text{charOffsetEnd}$$
     And for the complete sequence of $M$ chunks emitted from a non-empty `sourceText`:
     $$\text{chunks}[0].\text{charOffsetStart} === 0 \quad \text{and} \quad \text{chunks}[M-1].\text{charOffsetEnd} === \text{sourceText.length}$$
     $$\bigcup_{i=0}^{M-1} [\text{chunks}[i].\text{charOffsetStart}, \text{chunks}[i].\text{charOffsetEnd}) = [0, \text{sourceText.length})$$
     Zero source characters are skipped, dropped, or lost between chunks.

4. **Strict Maximum Overlap Invariant (Unconditional):**
   The actual overlap between consecutive chunks $c_i$ and $c_{i+1}$ is:
   $$\text{actualOverlap} = c_i.\text{charOffsetEnd} - c_{i+1}.\text{charOffsetStart}$$
   - **Guarantee:**
     $$0 \le \text{actualOverlap} \le \text{chunkOverlap} < \text{chunkSize}$$
   - **Limitation on Exact Overlap:** Exact overlap ($\text{actualOverlap} == \text{chunkOverlap}$) occurs conditionally when semantic separators align at the threshold or when Case 2 midpoint partitioning is triggered. When a semantic slice boundary $start_j \ge T_{overlap}$ is chosen, $\text{actualOverlap} \le \text{chunkOverlap}$ is respected, but may be strictly less than `chunkOverlap`.

5. **Surrogate-Pair Safety & Code-Unit Coverage Invariant (Unconditional):**
   - **Surrogate-Pair Bisection Prevention:** Neither `charOffsetStart` nor `charOffsetEnd` ever bisects a valid UTF-16 surrogate pair (i.e. points between a high surrogate `0xD800`..`0xDBFF` and its corresponding low surrogate `0xDC00`..`0xDFFF`).
   - **Isolated Surrogate Preservation:** Standalone isolated low surrogates (not preceded by a high surrogate) or high surrogates (not followed by a low surrogate) represent validly encoded single code units in untrusted text (§1.2). Chunk start adjustment strictly verifies whether the candidate start bisects a valid pair (`isHighSurrogate(charCodeAt(C_{start}-1)) && isLowSurrogate(charCodeAt(C_{start}))`), and chunk end adjustment strictly verifies whether the candidate end bisects a valid pair (`C_end < sourceText.length && isHighSurrogate(charCodeAt(C_end-1)) && isLowSurrogate(charCodeAt(C_end))`). Terminal isolated high surrogates and boundary isolated low surrogates are never deferred beyond text bounds, skipped, or discarded, ensuring $start_{i+1} \le end_i$ holds unconditionally, all emitted intervals are non-empty, and zero code units are lost.

6. **Mathematically Qualified Complexity Analysis:**
   To maintain formal mathematical precision, chunk count, emitted volume, and CPU complexity are analyzed separately:

   - **A. Universal Chunk-Count Bound:**
     Because each emitted chunk strictly advances the start offset by at least 1 code unit ($\Delta \text{start} \ge 1$), for any non-empty input of length $N = \text{sourceText.length}$:
     $$M \le N$$
     The universal minimum advance is $\Delta \text{start} \ge 1$, which terminates in $M \le N$ iterations in the theoretical worst-case (e.g. repeated surrogate-pair increments or single-character advances).

   - **B. Conditional Optimal-Packing Chunk-Count Bound:**
     The tighter bound $M \le \lceil N / (chunkSize - chunkOverlap) \rceil$ is **NOT a universal invariant** across arbitrary text; it is a **conditional bound** that holds if and only if:
     1. Every chunk (except the final one) accumulates to full capacity ($chunkSize$); and
     2. Semantic separators align such that $\Delta \text{start} \ge chunkSize - chunkOverlap$.
     When natural semantic breaks (e.g. 500-character paragraphs) cause chunks to terminate before $chunkSize$, $\Delta \text{start}$ can be smaller than $chunkSize - chunkOverlap$ without violating any invariants. In general, if every non-final chunk advances by at least $\Delta_{min} \ge 1$, then $M \le \lceil N / \Delta_{min} \rceil$.

   - **C. Total Emitted Character Volume:**
     For $M$ chunks, each bounded by $chunkSize$:
     $$\text{Volume} = \sum_{i=1}^M |c_i| \le M \cdot chunkSize$$
     - In the theoretical worst case ($M \le N$): $\text{Volume} \le N \cdot chunkSize$.
     - Under optimal full-chunk packing with advance $\Delta_{min} = chunkSize - chunkOverlap$:
       $$\text{Volume} \le \left\lceil \frac{N}{chunkSize - chunkOverlap} \right\rceil \cdot chunkSize \le N \cdot \frac{chunkSize}{chunkSize - chunkOverlap}$$
       For default parameters ($chunkSize = 1000$, $chunkOverlap = 200$), the expansion multiplier under optimal packing is $1000 / 800 = 1.25$ (a 25% character volume expansion).

   - **D. Algorithmic CPU Time Complexity Analysis:**
     To maintain formal mathematical precision, time complexity is evaluated by defining the parameters, component costs, chunk-count regimes ($M = 1$ vs $M \ge 2$), and explicit asymptotic variable assumptions:

     1. **Foundations, Invariants & Component Costs:**
        - Input length: $N = \text{sourceText.length} \ge 1$ (UTF-16 code units).
        - Maximum chunk size parameter: $chunkSize \ge 50$.
        - Output chunk count: $M \ge 1$ emitted `TextChunk` records.
        - **Document Origin Invariant:** By Step 2 (line 477) and Invariant 3 (line 625), for any non-empty input, the initial chunk always anchors at the origin:
          $$\text{chunks}[0].\text{charOffsetStart} = 0$$
        - **Step 1 (Recursive Decomposition Cost):** Recursively splitting along $K = 4$ fixed separator tiers (`\n\n`, `\n`, `' '`, `""`) operates over disjoint sub-intervals whose sum of lengths is at most $N$. String searching and slicing take $O(K \cdot N) = O(N)$ time, generating $m \le N$ atomic slices.
        - **Step 2 (Slice Traversal & Candidate Evaluation Cost):** The accumulator iterates through all $m \le N$ atomic slices. For each chunk, candidate search inspects slices accumulated within that chunk. Since every atomic slice has length $\ge 1$, a chunk of length $\le chunkSize$ contains at most $chunkSize$ slices. Evaluating candidate slices takes at most $O(chunkSize)$ operations per chunk, totaling $O(M \cdot chunkSize)$ across all $M$ chunks.
        - **Step 2 (String Slicing & Allocation Cost):** Emitting each chunk allocates an exact substring `sourceText.slice(start, end)`. Each chunk length $|c_i| \le chunkSize$. Total string allocation cost is $\sum_{i=0}^{M-1} |c_i| \le M \cdot chunkSize$.
        - **Total Algorithmic Processing Cost Function:**
          $$T(N, chunkSize) = O(N) + O(M \cdot chunkSize)$$

     2. **Partitioned Derivations by Chunk-Count Regime ($M = 1$ vs $M \ge 2$):**

        - **Regime 1: Single-Chunk Execution ($M = 1$):**
          - When $N \le chunkSize$ (or all content fits in a single chunk), exactly $M = 1$ chunk is emitted.
          - There are $M - 1 = 0$ inter-chunk transitions. The average transition progress $\Delta_{avg}$ is **not defined** for $M = 1$, completely avoiding any division-by-zero anomaly.
          - Step 1 decomposition takes $O(N)$ time. Step 2 traverses $m \le N$ slices in a single pass and executes exactly one string allocation of length $N \le chunkSize$.
          - Total algorithmic time complexity is derived directly:
            $$T(N, chunkSize) = O(N) + O(1 \cdot chunkSize) = O(N)$$
            (Because total character processing and output volume are strictly bounded by $N$, runtime is unconditionally $O(N)$ without requiring any transition summation).

        - **Regime 2: Multi-Chunk Execution ($M \ge 2$):**
          - When $M \ge 2$, there exist $M - 1 \ge 1$ transitions between consecutive chunks $i$ and $i+1$.
          - For each transition $i \in [0, M-2]$, forward progress is strictly positive:
            $$\Delta_i = \text{chunks}[i+1].\text{charOffsetStart} - \text{chunks}[i].\text{charOffsetStart} \ge 1$$
          - The sum of advances across all transitions telescopes:
            $$\sum_{i=0}^{M-2} \Delta_i = \text{chunks}[M-1].\text{charOffsetStart} - \text{chunks}[0].\text{charOffsetStart}$$
          - Applying the established invariant $\text{chunks}[0].\text{charOffsetStart} = 0$:
            $$\sum_{i=0}^{M-2} \Delta_i = \text{chunks}[M-1].\text{charOffsetStart}$$
          - Because $M - 1 \ge 1$, the average forward progress $\Delta_{avg}$ is strictly well-defined:
            $$\Delta_{avg} = \frac{1}{M-1} \sum_{i=0}^{M-2} \Delta_i = \frac{\text{chunks}[M-1].\text{charOffsetStart}}{M-1} \ge 1$$
          - Because $\text{chunks}[M-1].\text{charOffsetStart} \le N - 1 < N$, the chunk count $M$ is bounded by:
            $$M - 1 = \frac{\text{chunks}[M-1].\text{charOffsetStart}}{\Delta_{avg}} < \frac{N}{\Delta_{avg}} \implies M \le 1 + \frac{N}{\Delta_{avg}}$$
          - Substituting into the general cost function yields total time complexity for $M \ge 2$:
            $$T(N, chunkSize) = O(N) + O(M \cdot chunkSize) = O\left(N + \left(1 + \frac{N}{\Delta_{avg}}\right) \cdot chunkSize\right) = O\left(chunkSize + N \cdot \left(1 + \frac{chunkSize}{\Delta_{avg}}\right)\right)$$

     3. **Asymptotic Complexity Bounds (Variable $chunkSize$):**
        - **Conditional Linear Bound $O(N)$:**
          When `chunkSize` is treated as an unconstrained asymptotic variable, a sufficient condition for the algorithm to achieve strictly linear runtime $O(N)$ with respect to $N$ is that average forward progress is bounded below by a constant fraction of chunk size:
          $$\Delta_{avg} \ge c \cdot chunkSize \quad \text{for some constant } c > 0 \text{ independent of } N \text{ and } chunkSize$$
          Under this condition:
          $$\frac{chunkSize}{\Delta_{avg}} \le \frac{chunkSize}{c \cdot chunkSize} = \frac{1}{c} = O(1)$$
          $$M \le 1 + \frac{N}{c \cdot chunkSize}$$
          $$T(N, chunkSize) = O\left(chunkSize + N \cdot \left(1 + \frac{1}{c}\right)\right) = O(N + chunkSize) = O(N) \quad (\text{for } N \ge chunkSize)$$
          Under typical non-adversarial execution with default parameters ($chunkSize = 1000, chunkOverlap = 200$), $\Delta_{avg} \ge 800 \implies c = 0.8$, satisfying the sufficient condition.
        - **Theoretical Worst-Case Bound $O(N \cdot chunkSize)$:**
          Under adversarial input where forward progress at every transition is minimal ($\Delta_i = 1$, such as repeated single-character advances or adversarial separator placement where $C_{cand} = C_{start} + 1$):
          $$\Delta_{avg} = 1$$
          Then $M \le 1 + N = O(N)$. Substituting $M = O(N)$ into $T(N, chunkSize)$:
          $$T(N, chunkSize) = O(N + N \cdot chunkSize) = O(N \cdot chunkSize)$$
          Therefore, when $chunkSize$ is treated as an unconstrained asymptotic variable, the algorithm is **not** unconditionally $O(N)$; its worst-case time complexity is $O(N \cdot chunkSize)$.

     4. **Fixed Configuration Parameter Regime:**
        - In production deployment, $chunkSize$ is a fixed configuration constant ($chunkSize = 1000$).
        - When $chunkSize = O(1)$ with respect to $N$, the worst-case bound $O(N \cdot chunkSize)$ simplifies unconditionally to:
          $$O(N \cdot 1000) = O(N)$$
        - The architecture plan explicitly documents both the general variable-parameter bound ($O(N \cdot chunkSize)$ worst case / $O(N)$ conditional) and the fixed-parameter bound ($O(N)$).

---

## 9. Error Model & Diagnostic Boundaries

### 9.1 Error Hierarchy & ExtractionError
In [packages/tools/src/web-research/deep-research/errors.ts](file:///c:/Users/archa/Documents/Website/INFLOURA/INFLOURA/packages/tools/src/web-research/deep-research/errors.ts), `DeepResearchError` is the common base class.

Unit 3 adds `ExtractionError`:
```ts
/**
 * Thrown when article extraction or content parsing encounters an unrecoverable failure.
 */
export class ExtractionError extends DeepResearchError {
  constructor(message: string) {
    super(message);
    this.name = 'ExtractionError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
```

### 9.2 Content-Type Ownership & Failure Boundaries

| Input Scenario | Extractor Behavior | Outcome |
| :--- | :--- | :--- |
| **`text/html` / `application/xhtml+xml`** | Cheerio AST parsing, mandatory sanitization, metadata extraction, text normalization. | **Success:** Returns valid `ExtractedArticle`. |
| **`text/plain`** | Bypasses Cheerio; direct text normalization and hashing. | **Success:** Returns valid `ExtractedArticle`. |
| **Unsupported Content-Type** (`application/pdf`, `image/*`, etc.) | Throws `UnsupportedContentTypeError`. | **Typed Error Thrown**. |
| **Empty Content (`bodyText === ""`)** | Normalizes to `normalizedFullText: ""`. Hash is standard empty SHA-256 hash. Title falls back to domain. | **Fail-Safe:** Returns valid `ExtractedArticle`. |
| **Whitespace-Only Content (`bodyText === "   \n\t  "`)** | Normalizes to `normalizedFullText: ""`. Hash is standard empty SHA-256 hash. Title falls back to domain. | **Fail-Safe:** Returns valid `ExtractedArticle`. |
| **Malformed HTML** (unclosed tags, broken attributes, invalid nesting) | Cheerio's `htmlparser2` parses forgivingly. Extract available DOM text. | **Fail-Safe:** Returns valid `ExtractedArticle`. |
| **Missing Headings / Title** | Title falls back through precedence hierarchy to domain. Author and publishedDate default to `null`. | **Fail-Safe:** Returns valid `ExtractedArticle`. |
| **Invalid `FetchedPageResult` Argument** (`null`, missing `url`, non-object) | Validated on entry. Throws `TypeError`. | **Typed Error Thrown**. |
| **Unexpected Internal Parser Failure** | Wrapped in `ExtractionError` with diagnostic URL and error message (excluding raw HTML). | **Typed Error Thrown**. |

### 9.3 Diagnostic Logging & Data Leakage Protection
- Error messages must **never** include raw 2 MiB HTML or sensitive page text in logs.
- Diagnostic information is restricted to URL, HTTP status code, MIME type, and byte/character lengths.

---

## 10. Security, Reliability & Performance Realities

1. **AST-Only DOM Parsing:**
   Cheerio parses HTML into an Abstract Syntax Tree using `htmlparser2`. It does not execute JavaScript, evaluate event handlers (`onload`, `onclick`), or access host resources.
2. **Zero Network Egress:**
   `HtmlArticleExtractor` contains zero network-capable code. It cannot perform SSRF, DNS queries, or outbound HTTP requests.
3. **Physical Memory/Payload Constraints (Not Latency Guarantees):**
   - The 2 MiB input cap is a **memory and payload size boundary** enforced by Unit 2, preventing excessive RAM consumption.
   - Parsing time is **not** guaranteed to be $< 15\text{ ms}$; execution duration depends on DOM nesting depth, hardware CPU capabilities, and node process load.
   - Formal benchmarking will be conducted separately in Unit 6 (`benchmark-extractor.ts`).
4. **Environment & Monorepo Compatibility:**
   - Validated on Node.js v24.18.0.
   - Strict TypeScript 5.8.2 type-checking (`tsc -b`).
   - Zero side-effects on Instagram publishing, database outbox, or API server.

---

## 11. Deterministic Unit 3 Test Matrix (87 Tests)

A dedicated test suite will be implemented in `packages/tools/test/web-research/deep-research/test-step71-unit3.ts`.

### 11.1 Test Traceability Matrix (`TC-U3-01` to `TC-U3-87`)

| Test ID | Domain & Focus | Verification Invariant |
| :--- | :--- | :--- |
| **TC-U3-01** | Title Precedence | `meta[property="og:title"]` takes precedence over `<title>` and `<h1>`. |
| **TC-U3-02** | Title Precedence | `meta[name="twitter:title"]` used when `og:title` is absent. |
| **TC-U3-03** | Title Precedence | `<title>` tag used when OpenGraph and Twitter tags are absent. |
| **TC-U3-04** | Title Precedence | First `<h1>` used when `<title>` is empty or whitespace. |
| **TC-U3-05** | Title Fallback | Custom `options.fallbackTitle` honored when HTML titles are missing. |
| **TC-U3-06** | Title Fallback | URL pathname used when HTML titles and custom fallback are missing. |
| **TC-U3-07** | Title Fallback | URL hostname used when pathname is root (`/`). |
| **TC-U3-08** | Title Fallback | Terminal fallback `"Untitled Document"` used when all sources are empty strings. |
| **TC-U3-09** | Canonical URL | Absolute `<link rel="canonical" href="...">` extracted and validated. |
| **TC-U3-10** | Canonical URL | Relative path `/insights/post-1` correctly resolved against `finalUrl`. |
| **TC-U3-11** | Canonical URL | Invalid scheme (`javascript:`, `data:`, `file:`) rejected, falling back to `finalUrl`. |
| **TC-U3-12** | Canonical URL | Embedded credentials (`user:pass@host`) rejected, falling back to `finalUrl`. |
| **TC-U3-13** | Canonical URL | Valid cross-domain canonical URL preserved verbatim. |
| **TC-U3-14** | Canonical URL | Malformed URL syntax (`http://:80`, `invalid://`) falls back to `finalUrl`. |
| **TC-U3-15** | Author Extraction | `meta[name="author"]` precedence over `.author` selector; missing author returns `null`. |
| **TC-U3-16** | Publication Date | ISO-8601 date-only string `2026-11-19` normalized to UTC midnight `2026-11-19T00:00:00.000Z`. |
| **TC-U3-17** | Publication Date | ISO-8601 timestamp with `Z` timezone normalized to canonical ISO string. |
| **TC-U3-18** | Publication Date | ISO-8601 timestamp with positive/negative timezone offsets crossing day boundaries normalized correctly. |
| **TC-U3-19** | Publication Date | Equivalent timestamps with different explicit offsets produce identical canonical UTC output. |
| **TC-U3-20** | Publication Date | Date-time lacking timezone offset (`2026-11-19T21:00:00`) rejected (`null`). |
| **TC-U3-21** | Publication Date | Impossible calendar date `2026-02-31` rejected (`null`). |
| **TC-U3-22** | Publication Date | Impossible calendar date `2026-04-31` rejected (`null`). |
| **TC-U3-23** | Publication Date | Valid leap-year date `2024-02-29` accepted. |
| **TC-U3-24** | Publication Date | Invalid leap-year date `2025-02-29` rejected (`null`). |
| **TC-U3-25** | Publication Date | Invalid time components (`25:00:00`, leap-second `:60`) rejected (`null`). |
| **TC-U3-26** | Publication Date | Invalid timezone offsets (`+25:00`, `+05:99`) rejected (`null`). |
| **TC-U3-27** | Publication Date | Valid HTTP `IMF-fixdate` (`Thu, 19 Nov 2026 21:00:00 GMT`) accepted and normalized. |
| **TC-U3-28** | Publication Date | Mismatched weekday in HTTP-date (`Fri, 19 Nov 2026 ...` when Thursday) rejected (`null`). |
| **TC-U3-29** | Publication Date | Obsolete HTTP-date formats (RFC 850, asctime) rejected (`null`). |
| **TC-U3-30** | Publication Date | Ambiguous regional date formats (`01/02/2026`) and relative dates (`2 hours ago`) rejected (`null`). |
| **TC-U3-31** | Publication Date | Plain year or integer strings and out-of-range years ($< 1970$ or $> 2100$) rejected (`null`). |
| **TC-U3-32** | Mandatory Sanitization | `<script>` tag and inline JavaScript completely removed. |
| **TC-U3-33** | Mandatory Sanitization | `<style>` tag and CSS declarations completely removed. |
| **TC-U3-34** | Mandatory Sanitization | `<nav>`, `<footer>`, `<header>`, `<aside>` content removed. |
| **TC-U3-35** | Mandatory Sanitization | `<svg>`, `<canvas>`, `<form>`, `<template>` content removed. |
| **TC-U3-36** | Mandatory Sanitization | `<iframe>`, `<object>`, `<embed>`, `<applet>` content removed. |
| **TC-U3-37** | Mandatory Sanitization | Elements with HTML5 `hidden` attribute completely removed. |
| **TC-U3-38** | Mandatory Sanitization | Elements with `aria-hidden="true"` completely removed. |
| **TC-U3-39** | Mandatory Sanitization | Inline `display: none` / `display:none` elements removed. |
| **TC-U3-40** | Mandatory Sanitization | Inline `visibility: hidden` / `visibility:hidden` elements removed. |
| **TC-U3-41** | Prompt-Tag Defense | Synthetic `<system>` and `<instructions>` tags sanitized without claiming semantic immunity. |
| **TC-U3-42** | Paragraph Spacing | Adjacent `<p>` block tags separated by `\n\n`. |
| **TC-U3-43** | Paragraph Spacing | Adjacent `<div>` and `<section>` tags separated by `\n\n`. |
| **TC-U3-44** | List Spacing | Adjacent `<li>` items separated by `\n`. |
| **TC-U3-45** | Table Spacing | Table rows `<tr>` and cells separated by whitespace. |
| **TC-U3-46** | Whitespace Normalization | CRLF `\r\n` converted to LF `\n`. |
| **TC-U3-47** | Whitespace Normalization | Consecutive spaces, tabs, and non-breaking spaces (`\u00A0`) collapsed to single space. |
| **TC-U3-48** | Whitespace Normalization | 3+ consecutive newlines collapsed to 2 newlines (`\n\n`); document edges trimmed. |
| **TC-U3-49** | 50,000 Boundary | Normalized text $\le 50,000$ characters preserved without modification. |
| **TC-U3-50** | 50,000 Boundary | Text exactly 50,000 characters preserved verbatim. |
| **TC-U3-51** | 50,000 Boundary | Text $> 50,000$ characters truncated strictly to $\le 50,000$ code units. |
| **TC-U3-52** | Surrogate Safety | High surrogate at index 49,999 truncated to 49,999 code units. |
| **TC-U3-53** | Surrogate Safety | 4-byte emoji (surrogate pairs) preserved without corruption. |
| **TC-U3-54** | Large Input Bound | 2 MiB HTML input parsed and truncated to $\le 50,000$ chars without process crash. |
| **TC-U3-55** | SHA-256 Hashing | `fullContentHash` generated as 64-character lowercase hex string. |
| **TC-U3-56** | SHA-256 Hashing | Empty normalized text yields standard empty SHA-256 hash. |
| **TC-U3-57** | Excerpt Hashing | `excerptHash` matches SHA-256 of extracted evidence snippet. |
| **TC-U3-58** | UTF-16 Offsets | `charOffsetStart` and `charOffsetEnd` verified via `text.slice()`. |
| **TC-U3-59** | UTF-16 Offsets | Verified on multi-byte text with non-ASCII and emoji characters. |
| **TC-U3-60** | Repeat Run Consistency | Identical input produces identical metadata, hash, and text across repeated runs. |
| **TC-U3-61** | Exact MIME Parsing | `text/html` routed to Cheerio DOM extraction pipeline. |
| **TC-U3-62** | Exact MIME Parsing | `application/xhtml+xml` routed to Cheerio DOM extraction pipeline. |
| **TC-U3-63** | Exact MIME Parsing | `text/plain` bypasses Cheerio and normalizes text directly. |
| **TC-U3-64** | MIME Parameters | `text/html; charset=utf-8` correctly stripped of parameters and accepted. |
| **TC-U3-65** | MIME Case Normalization | `TEXT/PLAIN; format=flowed` normalized to `text/plain` and accepted. |
| **TC-U3-66** | Unsupported MIME Type | `application/json` throws `UnsupportedContentTypeError`. |
| **TC-U3-67** | Unsupported MIME Type | `application/pdf` throws `UnsupportedContentTypeError`. |
| **TC-U3-68** | Input Validation | Missing or non-string `contentType` throws `TypeError`. |
| **TC-U3-69** | Input Validation | Invalid `url` syntax or non-HTTP/HTTPS protocol (e.g. `ftp://`) throws `TypeError`. |
| **TC-U3-70** | Input Validation | Invalid `finalUrl` syntax or non-HTTP/HTTPS protocol throws `TypeError`. |
| **TC-U3-71** | Input Validation | Invalid `retrievalTimestamp` format throws `TypeError`. |
| **TC-U3-72** | Input Validation | Non-integer `statusCode` (e.g. `200.5`, `NaN`, string) throws `TypeError`. |
| **TC-U3-73** | Input Validation | Out-of-range `statusCode` ($< 100$ or $> 599$) throws `TypeError`. |
| **TC-U3-74** | Input Validation | Non-object or `null` `page` input throws `TypeError`. |
| **TC-U3-75** | Input Validation | Non-string `bodyText` throws `TypeError`. |
| **TC-U3-76** | TextSplitter Chunks | Chunks bounded strictly by `chunkSize` (1,000 characters). |
| **TC-U3-77** | TextSplitter Overlap | Target maximum overlap respected: $0 \le \text{actualOverlap} \le \text{chunkOverlap}$ measured via $c_i.\text{charOffsetEnd} - c_{i+1}.\text{charOffsetStart}$ across 100% of consecutive chunks. |
| **TC-U3-78** | TextSplitter Substrings | Invariant verified directly: `sourceText.slice(start, end) === chunk.text` for 100% of chunks. |
| **TC-U3-79** | TextSplitter Progress | Forward progress verified directly: $c_{i+1}.\text{start} > c_i.\text{start}$ for all chunks. |
| **TC-U3-80** | TextSplitter Hierarchy | Splits along `\n\n`, then `\n`, then ` `, then `""`. |
| **TC-U3-81** | TextSplitter Unbroken | Oversized unbroken token (2,500 continuous chars) sliced via character fallback. |
| **TC-U3-82** | TextSplitter Resumption | Mid-slice forced advance verifies no source gaps, no duplicate ranges, and contiguous chunk text. |
| **TC-U3-83** | TextSplitter Surrogates | Slice boundaries never bisect surrogate pairs at start or end of chunks. |
| **TC-U3-84** | TextSplitter Edge Cases | Repeated string, zero overlap (`chunkOverlap = 0`), and custom separators. |
| **TC-U3-85** | Fault Tolerance & Hierarchy | Empty HTML, whitespace-only HTML, malformed HTML, and `ExtractionError` prototype inheritance. |
| **TC-U3-86** | Complete Source Coverage | For non-empty text, verifies $\text{chunks}[0].\text{start} === 0$, $\text{chunks}[\text{last}].\text{end} === \text{sourceText.length}$, and $\text{chunks}[i+1].\text{start} \le \text{chunks}[i].\text{end}$ for all $i$. Verifies zero text loss, zero skipped intervals, and empty array for `""`. |
| **TC-U3-87** | Short Semantic Chunk & Overshoot Prevention | Two 500-char paragraphs separated by `\n\n` with `chunkSize=1000`, `chunkOverlap=200` emits Chunk 0 $[0, 502)$ and Chunk 1 $[302, 1004)$ without skipping $[502, 800)$; $C_{nextStart} \le C_{end}$ verified with $\text{actualOverlap} \le 200$. |

### 11.2 Test Execution Commands
The test suite will be executable via the standard monorepo CLI:

```bash
# Execute Step 71 Unit 3 Tests (87 tests)
pnpm --filter @infloura/tools exec tsx test/web-research/deep-research/test-step71-unit3.ts

# Execute Step 71 Unit 1 Regression Tests (37 tests)
pnpm --filter @infloura/tools exec tsx src/web-research/deep-research/test-step71-unit1.ts

# Execute Step 71 Unit 2 Regression Tests (90 tests)
pnpm --filter @infloura/tools exec tsx test/web-research/deep-research/test-step71-unit2.ts

# Verify TypeScript Project Compilation
pnpm exec tsc -b packages/tools/tsconfig.json
```

---

## 12. Implementation Sequence

When authorized, implementation proceeds in 6 sequential steps:
1. **Step 1: Dependency Addition**
   Add `"cheerio": "^1.0.0"` to `packages/tools/package.json` dependencies and execute `pnpm install --filter @infloura/tools`.
2. **Step 2: Error Hierarchy Update**
   Add `ExtractionError` to `packages/tools/src/web-research/deep-research/errors.ts`.
3. **Step 3: TextSplitter Implementation**
   Create `packages/tools/src/web-research/deep-research/text-splitter.ts`.
4. **Step 4: HtmlArticleExtractor Implementation**
   Create `packages/tools/src/web-research/deep-research/html-extractor.ts`.
5. **Step 5: Deterministic Test Suite Implementation**
   Create `packages/tools/test/web-research/deep-research/test-step71-unit3.ts` with all 87 tests.
6. **Step 6: Build & Monorepo Verification**
   Verify all Unit 1, Unit 2, and Unit 3 tests pass, and `tsc -b` exits with code 0.

---

## 13. Rollback & Failure Considerations

- **Zero Database / Network Side Effects:** Unit 3 is stateless and side-effect free.
- **Rollback Simplicity:** If issues occur, removing the 3 new files and reverting `package.json` and `errors.ts` restores the repository to HEAD without database migrations or data fixes.
- **Fail-Closed Packaging:** No experimental symbols or internal tokens are exposed via package entry points.

---

## 14. Open Decisions & Invariant Summary

1. **Strict Overlap Bound, Zero Overshoot & Symmetric Surrogate Bisection Formally Reconciled:** Actual overlap is strictly bounded by $chunkOverlap$ ($0 \le \text{actualOverlap} \le chunkOverlap < chunkSize$). Next chunk start $C_{nextStart}$ is strictly bounded by $C_{start} < C_{nextStart} \le C_{end}$ through guarded surrogate adjustment and final upper-bound clamping, eliminating forced-advance overshoot and preventing source text gaps. Boundary surrogate adjustment operates symmetrically on valid surrogate pairs: chunk end decrements only when bisecting a valid pair (`C_end < sourceText.length && isHighSurrogate(charCodeAt(C_end-1)) && isLowSurrogate(charCodeAt(C_end))`), and chunk start increments only when bisecting a valid pair (`isHighSurrogate(charCodeAt(C_start-1)) && isLowSurrogate(charCodeAt(C_start))`). Terminal isolated high surrogates and boundary isolated low surrogates are never deferred beyond text bounds, skipped, or discarded, ensuring complete source coverage ($start_{i+1} \le end_i$), non-empty intervals, and clean termination.
2. **AST-Detectable Hidden Content Limitation Formally Disclosed:** Static AST extraction guarantees removal of `hidden`, `aria-hidden="true"`, and inline CSS declarations. CSS-class based hiding (e.g. `.d-none`) is outside the scope of AST-only extraction without browser layout emulation.
3. **MIME-Type Routing Formally Reconciled:** Replaced prefix matching with exact media type parsing and case normalization.
4. **Publication Date Formally Reconciled:** Strict deterministic contract: ISO-8601 / RFC 3339 or HTTP `IMF-fixdate` normalized to canonical ISO string; independent calendar validation prevents V8 `Date.parse()` rollover on dates like `2026-02-31`; all other formats evaluate to `null`.
5. **Input Shape Formally Reconciled:** Validates `contentType`, `url` (http/https), `finalUrl` (http/https), integer `statusCode` (100–599), `bodyText` (string primitive), and `retrievalTimestamp` (ISO format) on `FetchedPageResult`.
6. **TextSplitter Resumption, Complete Source Coverage & Qualified Complexity Formally Reconciled:** Guarantees complete source coverage ($\bigcup [\text{start}_i, \text{end}_i) = [0, N]$), zero gaps ($\text{start}_{i+1} \le \text{end}_i$), deterministic mid-slice resumption ($a_k' = [C_{nextStart}, end_k)$), and mathematically qualified CPU complexity: $M = 1$ derived directly as $O(N)$ with no division by zero; $M \ge 2$ derived via average progress $\Delta_{avg}$ ($O(N \cdot chunkSize)$ theoretical worst case; sufficient condition $\Delta_{avg} = \Omega(chunkSize)$ for variable-parameter $O(N)$; unconditional $O(N)$ under fixed configuration parameters).
7. **Zero Technical Blockers:** All requirements, algorithmic formulas, complexity qualifications, and 87 unit tests are fully reconciled.

---

**End of Architecture Plan — Step 71 Unit 3 (Revision 1.2.5)**
