# INFLOURA — Step 71 Unit 5 Architecture Plan: Recursive Deep Research Controller (`IterativeDeepResearchEngine`)

**Document Revision:** 1.1.0  
**Status:** PROPOSED (Architecture Planning Mode Only — Awaiting Audit Approval)  
**Task ID:** `STEP71-U5-ARCH-REVISION-001`  
**Date:** 2026-11-20  
**Target Repository:** `c:\Users\archa\Documents\Website\INFLOURA\INFLOURA`  
**Git Baseline Commit:** `9d2a7c046f4663e25fea8f40c040b3f0656eb964` (`main`)  
**Host Runtime:** Node.js `v24.18.0` on Windows x64 (Types: `@types/node: ^22.13.10`)  
**Target Package:** `@infloura/tools` (`packages/tools`)  
**Estimated Operational Cost:** ₹0 (Local SearXNG metasearch + local Ollama inference exclusively)

---

## 1. Executive Summary & Objective

Step 71 transforms Infloura's Stage 1 (`RESEARCH`) pipeline into an **Iterative Deep Research & Web Content Extraction Engine**. Units 1 through 4 have established and verified the underlying primitives:
- **Unit 1:** Domain Schemas, Error Hierarchy, and Monotonic Deadline Resolution (`schemas.ts`, `errors.ts`, `config.ts`) — 37/37 tests passing.
- **Unit 2:** Hardened HTTP Page Fetcher (`SafePageFetcher` with SSRF and proxy immunity) — 90/90 tests passing.
- **Unit 3:** HTML Article & Content Extractor (`HtmlArticleExtractor` and `RecursiveCharacterTextSplitter`) — 87/87 tests passing.
- **Unit 4:** Isolated LLM Research Client (`IResearchSynthesisModel`, `OllamaResearchModel`, `MockResearchSynthesisModel`) — 50/50 tests passing.

**Unit 5** designs the central orchestration engine: the **Recursive Deep Research Controller** (`IterativeDeepResearchEngine`). It coordinates the research provider, the safe page fetcher, the HTML extractor, and the synthesis model across bounded recursive iterations.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                          STEP 71 ARCHITECTURE PIPELINE                      │
├─────────────────────────────────────────────────────────────────────────────┤
│  Unit 1: Schemas & Errors ──► Unit 2: SafePageFetcher ──► Unit 3: Extractor │
│                                                                  │          │
│  Unit 6: Tool Integration ◄── Unit 5: ResearchEngine ◄── Unit 4: Synthesis  │
│                                  (THIS UNIT)                                │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Core Deliverables of Unit 5 (Revision 1.1.0)
1. **`IterativeDeepResearchEngine` Class:** The core recursive controller coordinating web search queries, pre-clamped bounded concurrent page fetching, HTML article extraction, iterative gap analysis, and structured evidence synthesis.
2. **Downstream Compatibility Superset:** `DeepResearchResult` extends and fully satisfies `WebResearchResultSchema`. It populates `results: WebSearchResultItem[]`, `intent`, `provider`, and `metadata`, guaranteeing drop-in compatibility with `TrendIntelligenceEngine.analyze()` and `StageRunner`.
3. **Formal Two-Tier Deadline Boundary:** Separates the early synthesis transition window ($0 < \text{remainingMs} \le 15,000\text{ ms}$) from terminal deadline expiry ($\text{remainingMs} \le 0$). Prevents starting Ollama synthesis after deadline expiry while preserving partial evidence under `PARTIALLY_COMPLETED`.
4. **Deterministic State Machine:** Explicit lifecycle states (`INITIALIZED`, `VALIDATING_INPUT`, `EXECUTING_QUERY`, `FILTERING_URLS`, `FETCHING_PAGES`, `EXTRACTING_ARTICLES`, `EVALUATING_GAPS`, `SYNTHESIZING_BRIEF`, `COMPLETED`, `PARTIALLY_COMPLETED`, `ABORTED`, `FAILED`). Terminal depth skips `EVALUATING_GAPS` to prevent wasteful LLM calls.
5. **Decoupled Evidence Preservation (Master Plan §8):** Full-page extracted evidence is **always preserved** in output, even if Ollama synthesis times out or fails. Snippet fallback is triggered **if and only if** zero usable pages could be extracted.
6. **Universal Multilingual Heuristic Budgeting:** Detects non-Latin Unicode code points ($> \text{0x024F}$) to apply conservative heuristic character caps (5,000/15,000 chars for Latin; 1,500/4,000 chars for multilingual text), reserving sufficient context for prompt overhead and output generation within Ollama's 8,192 context window without external tokenizers.
7. **Native Dependency-Free Concurrency Helper:** Implements bounded concurrency ($\le 2$ parallel fetches) via a native `mapConcurrent` utility, with zero external npm dependencies (no `p-limit`).
8. **Target Implementation Scope:** Exactly two files:
   - `packages/tools/src/web-research/deep-research/engine.ts`
   - `packages/tools/test/web-research/deep-research/test-step71-unit5.ts` (50 test cases, `TC-U5-01` through `TC-U5-50`).

---

## 2. Verified Repository Baseline & Predecessor Units Integration

Inspection of the actual repository confirms the verified baseline and integration contracts:

| Step 71 Unit | Exported Contract / Component | File Location | Status | Integration into Unit 5 |
| :--- | :--- | :--- | :---: | :--- |
| **Unit 1** | `DeepResearchInputSchema`<br>`ExtractedArticleSchema`<br>`DeepResearchSynthesisSchema`<br>`resolveEffectiveDeadlineMs()` | `packages/tools/src/web-research/deep-research/schemas.ts`<br>`config.ts` | **PASS (37/37)** | Input validation, article schema conformance, final brief validation, and integer millisecond deadline resolution. |
| **Unit 2** | `SafePageFetcher`<br>`FetchedPageResult`<br>`SafePageFetcherOptions` | `packages/tools/src/web-research/deep-research/safe-fetcher.ts` | **PASS (90/90)** | Ingests candidate URLs; executes hardened HTTP GET requests with SSRF defense, 2 MiB stream limit, and 10s hop timeout. Single fetch per URL (0 retries). |
| **Unit 3** | `HtmlArticleExtractor`<br>`RecursiveCharacterTextSplitter` | `packages/tools/src/web-research/deep-research/html-extractor.ts`<br>`text-splitter.ts` | **PASS (87/87)** | Synchronously transforms `FetchedPageResult` into clean `ExtractedArticle` records with 50k character cap, SHA-256 hashes, and AST sanitization. |
| **Unit 4** | `IResearchSynthesisModel`<br>`OllamaResearchModel`<br>`MockResearchSynthesisModel` | `packages/tools/src/web-research/deep-research/synthesis-model.ts` | **PASS (50/50)** | Evaluates evidence, generates follow-up gap queries, and synthesizes final anchored brief with cryptographic SHA-256 provenance. Dispatches to `/api/chat` with internal retries ($\le 2$). |
| **Downstream** | `IWebResearchProvider`<br>`WebResearchResultSchema`<br>`WebSearchResultItem`<br>`filterResultsByDomain()`<br>`sanitizeAndNormalizeUrl()` | `packages/tools/src/web-research/provider.interface.ts`<br>`schemas.ts`<br>`normalization.ts` | **EXISTING** | Metasearch provider, downstream consumer contract for `StageRunner` and `TrendIntelligenceEngine`, URL sanitization, tracking parameter removal, and domain filtering. |

---

## 3. Mandatory Repository Reuse Analysis

In accordance with Infloura's engineering priority:
$$\text{REUSE EXISTING CODE} \longrightarrow \text{ADAPT WHEN NECESSARY} \longrightarrow \text{BUILD FROM SCRATCH ONLY WHEN JUSTIFIED}$$

| Functional Domain | Existing Candidate in Repository | Classification | Rationale & Integration Decision | Avoided LOC |
| :--- | :--- | :---: | :--- | :---: |
| **1. Metasearch Provider** | `packages/tools/src/web-research/provider.interface.ts`<br>• `IWebResearchProvider` | **`REUSE DIRECTLY`** | Decoupled search provider interface. Unit 5 injects `IWebResearchProvider` to execute initial and follow-up search queries without coupling to SearXNG or Tavily. | ~30 LOC |
| **2. Downstream Result Schema** | `packages/tools/src/web-research/schemas.ts`<br>• `WebResearchResultSchema`<br>• `WebSearchResultItemSchema` | **`REUSE DIRECTLY`** | `DeepResearchResultSchema` extends `WebResearchResultSchema` to guarantee 100% downstream compatibility with `TrendIntelligenceEngine` and `StageRunner`. | ~90 LOC |
| **3. URL Normalization & Filtering** | `packages/tools/src/web-research/normalization.ts`<br>• `sanitizeAndNormalizeUrl()`<br>• `filterResultsByDomain()`<br>• `deduplicateSearchResults()` | **`REUSE DIRECTLY`** | Proven normalization, tracking-parameter stripping (`utm_*`, `ref`, `fbclid`), domain blocklisting, and search result deduplication. Reused directly without reimplementation. | ~165 LOC |
| **4. Page Fetching Transport** | `packages/tools/src/web-research/deep-research/safe-fetcher.ts`<br>• `SafePageFetcher` | **`REUSE DIRECTLY`** | Hardened HTTP client with DNS rebinding protection, SSRF blocklists, proxy immunity, and 2 MiB stream caps. Unit 5 instantiates or injects `SafePageFetcher`. | ~1,665 LOC |
| **5. Content Extraction** | `packages/tools/src/web-research/deep-research/html-extractor.ts`<br>• `HtmlArticleExtractor` | **`REUSE DIRECTLY`** | Deterministic DOM sanitization, boilerplate removal, metadata extraction, and SHA-256 content hashing. Unit 5 passes fetched pages directly to `HtmlArticleExtractor`. | ~460 LOC |
| **6. Synthesis & Gap Inference** | `packages/tools/src/web-research/deep-research/synthesis-model.ts`<br>• `IResearchSynthesisModel` | **`REUSE DIRECTLY`** | Provides `generateGapQueries()`, `synthesizeResearch()`, and `evaluateClaimSupport()` with XML prompt isolation, balanced JSON parsing, and cryptographic evidence anchoring. | ~1,076 LOC |
| **7. Monotonic Deadlines & Limits** | `packages/tools/src/web-research/deep-research/config.ts`<br>• `resolveEffectiveDeadlineMs()`<br>• Constants (`MAX_SEARCH_DEPTH`, etc.) | **`REUSE DIRECTLY`** | Enforces integer millisecond validation, 120s ceiling, and default search limits (`MAX_SEARCH_DEPTH = 2`, `MAX_SEARCH_BREADTH = 3`, `MAX_CONCURRENT_PAGE_FETCHES = 2`). | ~87 LOC |
| **8. Error Hierarchy** | `packages/tools/src/web-research/deep-research/errors.ts`<br>• `DeepResearchError`<br>• `CycleExecutionAbortedError`<br>• `ResearchDeadlineExceededError` | **`REUSE DIRECTLY`** | Unified error hierarchy. Unit 5 catches and classifies errors using existing domain error subclasses without introducing duplicate error bases. | ~164 LOC |

---

## 4. Core Architectural Principles & ADR-008 Invariants

Unit 5 is strictly governed by **ADR-008** (`docs/architecture/adr-008-harvey-inspired-agent-architecture.md`) and the master plan (`step-71-iterative-deep-research-plan.md`):

1. **Bounded Recursive Execution (No Runaway Loops):**
   - The engine strictly enforces a maximum recursive depth of 2 (`MAX_SEARCH_DEPTH`) and maximum breadth of 3 queries per recursive branch (`MAX_SEARCH_BREADTH`).
   - Maximum cumulative fetched pages is capped at 10 across the entire execution (`MAX_CUMULATIVE_ARTICLES`).
   - Candidate URLs are clamped *before* dispatching fetches to guarantee that concurrent batches never breach the 10-article limit.
   - Runaway expansion, infinite recursion, and circular query loops are mathematically impossible.
2. **Untrusted Inert Data Contract:**
   - Raw web pages, extracted article text, and model-generated JSON briefs are treated as inherently untrusted data.
   - All extracted data is validated against canonical Zod schemas before being aggregated into research state.
3. **Decoupled Zero-Page Fallback (Master Plan §8):**
   - Extracted full-page evidence is **never discarded** due to an Ollama synthesis failure or timeout.
   - If $\ge 1$ page was extracted, that evidence is returned in `evidence` and `articles`.
   - Search snippet fallback occurs **if and only if zero usable pages** could be retrieved across the cycle.
4. **Zero-Tool, Zero-Execution Privilege Sandbox:**
   - The recursive controller and synthesis model possess zero tool-calling privileges, zero shell execution capabilities, zero filesystem write access, and zero database write access.
5. **Monotonic Deadlines & Cancellation Fidelity:**
   - The engine operates under a strictly clamped monotonic deadline ($\le 120,000$ ms).
   - A single `AbortController` coordinates cancellation across metasearch queries, page fetching, and model inference.
   - Caller cancellation throws `CycleExecutionAbortedError` immediately and is **never** converted into partial success.
6. **₹0 Free-First Local Compute:**
   - Operates exclusively on local SearXNG (`http://localhost:8080`) and local Ollama (`http://localhost:11434`), or offline mocks. Zero commercial cloud APIs.
7. **Instagram Execution Safety:**
   - Unconditionally preserved: `INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, `INFLOURA_INSTAFLOW_PROVIDER=mock`.

---

## 5. Architectural Decisions

```mermaid
stateDiagram-v2
    [*] --> INITIALIZED
    INITIALIZED --> VALIDATING_INPUT
    VALIDATING_INPUT --> EXECUTING_QUERY: Valid Input & Deadline
    VALIDATING_INPUT --> FAILED: Invalid Config / Input Error

    state "Iteration Loop (Depth 0 .. 1)" as Loop {
        EXECUTING_QUERY --> FILTERING_URLS
        FILTERING_URLS --> FETCHING_PAGES: Unvisited URLs & Allowance > 0
        FILTERING_URLS --> SYNTHESIZING_BRIEF: Zero New URLs (Saturation)

        FETCHING_PAGES --> EXTRACTING_ARTICLES: Concurrent Fetches (Max 2)
        
        EXTRACTING_ARTICLES --> SYNTHESIZING_BRIEF: depth + 1 >= maxDepth OR articles >= maxArticles OR remainingMs <= 15s
        EXTRACTING_ARTICLES --> EVALUATING_GAPS: depth + 1 < maxDepth AND articles < maxArticles AND remainingMs > 15s

        EVALUATING_GAPS --> EXECUTING_QUERY: Gaps Found (Queries > 0)
        EVALUATING_GAPS --> SYNTHESIZING_BRIEF: No Gaps (queries == 0) OR Model Error
    }

    SYNTHESIZING_BRIEF --> COMPLETED: Synthesis Succeeded (remainingMs > 0)
    SYNTHESIZING_BRIEF --> PARTIALLY_COMPLETED: Model Timeout/Failure (Evidence Preserved)

    Loop --> PARTIALLY_COMPLETED: remainingMs <= 0 (Terminal Expiry, Articles >= 1)
    Loop --> COMPLETED: Snippet Fallback (0 Pages Extracted, Results > 0)

    Loop --> ABORTED: AbortSignal Triggered
    SYNTHESIZING_BRIEF --> ABORTED: AbortSignal Triggered

    COMPLETED --> [*]
    PARTIALLY_COMPLETED --> [*]
    ABORTED --> [*]
    FAILED --> [*]
```

### 5.1 Decision 1: Controller Lifecycle, State Machine & State Transitions
The controller lifecycle is governed by an explicit finite state machine:
- **`INITIALIZED`:** Dependencies (`provider`, `fetcher`, `extractor`, `synthesisModel`) injected and validated.
- **`VALIDATING_INPUT`:** `DeepResearchInputSchema.parse()` validates input parameters. Monotonic deadline is computed via `resolveEffectiveDeadlineMs()`. Tracking sets are initialized.
- **`EXECUTING_QUERY`:** Metasearch executed for the current query (root query at depth 0; gap queries at depth 1). Deduplicated results are accumulated into `results: WebSearchResultItem[]`.
- **`FILTERING_URLS`:** Normalizes URLs via `sanitizeAndNormalizeUrl()`, filters by domain allowlist/blocklist, and discards previously visited URLs. Computes `remainingAllowance = maxCumulativeArticles - accumulatedArticles.size`.
- **`FETCHING_PAGES`:** Clamps candidate URLs to `remainingAllowance` and fetches unvisited candidate URLs concurrently (max 2 parallel fetches via native `mapConcurrent`) using `SafePageFetcher`.
- **`EXTRACTING_ARTICLES`:** Validates and extracts article content via `HtmlArticleExtractor.extract()`. Computes `fullContentHash` and flags exact duplicate article bodies.
- **`EVALUATING_GAPS`:** Evaluated **only if** `depth + 1 < maxDepth`, `accumulatedArticles.size < maxCumulativeArticles`, and $\text{remainingMs} > 15,000$. Calls `synthesisModel.generateGapQueries()` to identify unaddressed evidence gaps. If terminal depth is reached, skips this state entirely and proceeds directly to `SYNTHESIZING_BRIEF`.
- **`SYNTHESIZING_BRIEF`:** Dispatched **only if** $\text{remainingMs} > 0$. Calls `synthesisModel.synthesizeResearch()` across accumulated articles. Evidence is cryptographically anchored. If $\text{remainingMs} \le 0$, transitions directly to `PARTIALLY_COMPLETED` without invoking synthesis.
- **`COMPLETED`:** Output assembled conforming to `DeepResearchResult` (superset of `WebResearchResult`). Returns full synthesis, articles, search results, and evidence.
- **`PARTIALLY_COMPLETED`:** If Ollama synthesis fails, times out, or if monotonic deadline expires after $\ge 1$ article was extracted: returns all extracted articles, search results, and evidence with structured diagnostic warnings.
- **`ABORTED`:** Caller cancellation aborts all in-flight requests and throws `CycleExecutionAbortedError` immediately.
- **`FAILED`:** Terminal configuration error or root search failure without any usable search results.

---

### 5.2 Decision 2: Initial Research Query Processing & Candidate Selection
1. **Input Sanitization:** The root query is trimmed, validated ($\ge 2$ characters, $\le 300$ characters), and normalized.
2. **Metasearch Execution:** Dispatched to `IWebResearchProvider.search(query, { maxResults, freshness, locale, abortSignal, timeoutMs })`.
3. **Filtering & Ranking:**
   - Raw results filtered against `allowedDomains` and `excludedDomains` via `filterResultsByDomain()`.
   - Results deduplicated via `deduplicateSearchResults()`.
   - Tracking params (`utm_*`, `ref`, `fbclid`) stripped via `sanitizeAndNormalizeUrl()`.
   - Candidate URLs ranked in search engine response order.
   - Transformed into `WebSearchResultItem` records and accumulated in `results` array.

---

### 5.3 Decision 3: Recursive Query Generation, Normalization & Semantic Deduplication
1. **Learnings Extraction:** At the completion of an iteration, executive summaries and key findings from current articles are formatted as string learnings.
2. **Stopping Guard Prior to Gap Evaluation:**
   Before calling `synthesisModel.generateGapQueries()`, the controller checks:
   - Is `depth + 1 >= maxDepth`?
   - Is `accumulatedArticles.size >= maxCumulativeArticles`?
   - Is remaining deadline $\le 15,000$ ms?
   If ANY condition is true, skip gap evaluation and proceed directly to `SYNTHESIZING_BRIEF`.
3. **Gap Query Generation:** `synthesisModel.generateGapQueries({ topic, learnings, previousQueries, maxQueries })` generates focused search queries targeting missing information.
4. **Normalization & Deduplication:**
   - Generated queries are trimmed, converted to lowercase, and stripped of punctuation.
   - Exact duplicates in `executedQueries` set are discarded immediately.
   - Semantic deduplication: Queries with Jaccard word-set similarity $\ge 0.80$ against any previously executed query are discarded as redundant.
   - Remaining queries are sliced to `maxBreadth` (maximum 3 queries).

---

### 5.4 Decision 4: Bounded Iteration, Concurrency & Query/Source Limits
To strictly avoid runaway execution and resource exhaustion:
- **Depth Limit:** `MAX_SEARCH_DEPTH = 2`.
  - *Depth 0:* Root search query (1 query $\to$ up to 5 URLs).
  - *Depth 1:* Follow-up gap queries (up to 3 queries $\to$ up to 3 URLs per query).
  - *Depth 2:* Terminal depth — no further recursion permitted.
- **Breadth Limit:** `MAX_SEARCH_BREADTH = 3` follow-up queries per iteration.
- **Cumulative Query Limit:** $\le 4$ total queries executed across the entire cycle ($1 \text{ root} + 3 \text{ gap}$).
- **Cumulative Page Limit:** $\le 10$ total pages fetched across the entire cycle (`MAX_CUMULATIVE_ARTICLES = 10`).
- **Pre-Fetch Candidate Clamping:**
  $$\text{remainingAllowance} = \text{maxCumulativeArticles} - \text{accumulatedArticles.size}$$
  $$\text{urlsToFetch} = \text{candidateUrls.slice}(0, \text{remainingAllowance})$$
- **Concurrency Limit:** `MAX_CONCURRENT_PAGE_FETCHES = 2`. Fetches are scheduled through a native `mapConcurrent` worker helper.
- **Per-Request Timeout:** 10,000 ms (`PER_REQUEST_TIMEOUT_MS`).
- **Global Deadline:** Hard ceiling of 120,000 ms (`MAX_RESEARCH_DEADLINE_MS`).

---

### 5.5 Decision 5: Page Fetching & HTML Content Extraction Integration
1. **Fetch Execution:**
   - `SafePageFetcher.fetch(url, { signal, deadlineTimestamp })` executes single HTTP/HTTPS fetch attempts with SSRF protection and 2 MiB stream limit.
   - **Zero Transport Retries:** `SafePageFetcher` performs 0 retries on transient network errors (fast-fail per URL). Dead or unreachable URLs fail fast and skip without wasting deadline budget.
   - Any fetch failures (HTTP 404, 500, SSRF blocks, redirect loops, timeouts) are caught, recorded as structured diagnostic warnings, and do **not** crash the recursive loop.
2. **Extraction Execution:**
   - Successful `FetchedPageResult` objects are passed synchronously to `HtmlArticleExtractor.extract(page)`.
   - Boilerplate (`<script>`, `<style>`, `<nav>`, `<footer>`) is removed, title/author/date cascades are parsed, and text is normalized and capped at 50,000 characters.
   - Parsing failures throw `ExtractionError` or `UnsupportedContentTypeError`, which are caught, logged in `warnings`, and skipped.

---

### 5.6 Decision 6: Evidence Provenance Preservation Across Iterations
1. **Cumulative Article Repository:**
   - Successfully extracted articles are stored in a cumulative map keyed by canonical URL (`Map<string, ExtractedArticle>`).
   - Duplicate canonical URLs across different queries/iterations are skipped (zero duplicate page fetches).
2. **Cumulative Evidence Construction:**
   - For every extracted article, structured evidence items (`WebResearchEvidenceItem`) are constructed with full provenance:
     - `sourceUrl`: Article source URL.
     - `canonicalUrl`: Resolved canonical URL.
     - `domain`: Normalized domain name.
     - `title`: Article title.
     - `evidenceSnippet`: First 300 characters of normalized full text.
     - `retrievedAt`: Exact ISO-8601 fetch timestamp.
     - `publishedAt`: Normalized publication date.
3. **Cross-Iteration Anchoring:**
   - When the final brief is synthesized, `synthesisModel.synthesizeResearch()` anchors claims against the **complete set** of accumulated articles from all iterations.
   - Verbatim snippets receive `excerptHash`, `charOffsetStart`, `charOffsetEnd`, and validated `semanticSupportStatus`.
   - Non-verbatim or unanchored snippets receive `semanticSupportStatus: 'UNVERIFIED'`.

---

### 5.7 Decision 7: Multi-Condition Stopping Criteria
The recursive loop terminates immediately and proceeds to final synthesis when **any** of the following conditions is satisfied:
1. **Max Depth Reached:** Current recursion depth $\ge \text{maxDepth}$ (2) $\implies$ skip gap evaluation, proceed to synthesis.
2. **No Evidentiary Gaps:** `generateGapQueries` returns an empty `queries` array $\implies$ proceed to synthesis.
3. **Source Saturation:** Cumulative extracted articles $\ge 10$ (`MAX_CUMULATIVE_ARTICLES`) $\implies$ proceed to synthesis.
4. **Zero New URLs:** All candidate URLs returned by metasearch were already visited or filtered out $\implies$ proceed to synthesis.
5. **Early Synthesis Transition Window ($0 < \text{remainingMs} \le 15,000\text{ ms}$):** Insufficient time remaining for another search + fetch cycle. Stop starting new work, skip gap evaluation, and proceed directly to synthesis with current evidence.
6. **Terminal Deadline Expiry ($\text{remainingMs} \le 0$):** Monotonic deadline reached. Do NOT invoke synthesis. Proceed directly to `PARTIALLY_COMPLETED` (if $\ge 1$ article exists) or throw `ResearchDeadlineExceededError`.
7. **Caller Abort:** Caller `AbortSignal` fires $\implies$ abort immediately with `CycleExecutionAbortedError`.

---

### 5.8 Decision 8: Monotonic Deadline & Cooperative Cancellation Propagation
1. **Monotonic Deadline:**
   - Calculated once at initiation: `deadlineTimestamp = performance.now() + resolveEffectiveDeadlineMs(input.timeoutMs)`.
   - The absolute timestamp `deadlineTimestamp` is passed to all sub-components (`SafePageFetcher`, `OllamaResearchModel`).
   - **Two-Tier Deadline Boundaries:**
     $$\text{remainingMs} = \text{deadlineTimestamp} - \text{performance.now()}$$
     - **Tier 1: Early Synthesis Window ($0 < \text{remainingMs} \le 15,000\text{ ms}$):**
       Halts recursive crawling early; passes remaining budget to `synthesizeResearch()`.
     - **Tier 2: Terminal Deadline Expiry ($\text{remainingMs} \le 0$):**
       The deadline has expired. Synthesis MUST NOT be invoked. If $\ge 1$ article exists, returns `PARTIALLY_COMPLETED` with `synthesis: undefined` and warning. If 0 articles exist, throws `ResearchDeadlineExceededError`.
     - **Critical Race Precedence:** If in-flight fetches complete after $\text{remainingMs} \le 0$, terminal expiry takes precedence; synthesis is never started.
2. **Cancellation Propagation:**
   - An internal `AbortController` is linked to `options.abortSignal`.
   - When caller aborts, the controller aborts immediately, canceling all in-flight DNS queries, socket handshakes, HTTP streams, and Ollama HTTP calls.
   - Normalizes all cancellation exceptions to `CycleExecutionAbortedError`.
   - Caller cancellation is **never** converted into partial success.

---

### 5.9 Decision 9: Retry Anti-Multiplication & Concurrency Architecture
1. **Retry Policies Across Components:**
   - `SafePageFetcher`: Performs single HTTP attempts with 0 retries. Fails fast on dead links.
   - `IWebResearchProvider` (`searxng-provider`): Manages internal bounded retries ($\le 2$).
   - `IResearchSynthesisModel` (`OllamaResearchModel`): Manages internal bounded retries ($\le 2$).
   - **`IterativeDeepResearchEngine` NEVER wraps page fetches or model calls in outer retries.**
2. **Native Dependency-Free Concurrency Helper:**
   Concurrency is implemented directly in `engine.ts` using native Promises, avoiding any external library:
   ```typescript
   export async function mapConcurrent<T, R>(
     items: readonly T[],
     concurrency: number,
     workerFn: (item: T) => Promise<R>
   ): Promise<R[]> {
     const results: R[] = new Array(items.length);
     let currentIndex = 0;

     const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
       while (currentIndex < items.length) {
         const index = currentIndex++;
         const item = items[index];
         if (item !== undefined) {
           results[index] = await workerFn(item);
         }
       }
     });

     await Promise.all(workers);
     return results;
   }
   ```
   Bounded strictly to `MAX_CONCURRENT_PAGE_FETCHES = 2`.

---

### 5.10 Decision 10: Decoupled Zero-Page Fallback & Partial Failure Handling
In accordance with Master Plan §8:
1. **Scenario A: $\ge 1$ Page Extracted, Ollama Synthesis Succeeds:**
   - Full success: `synthesis` populated, `articles` populated, `results` populated, `evidence` populated with full provenance. Status: `COMPLETED`.
2. **Scenario B: $\ge 1$ Page Extracted, Ollama Synthesis Fails / Times Out / Deadline Reached:**
   - Partial success: `synthesis` is `undefined`.
   - All extracted `articles`, `results`, and `evidence` items are **fully preserved**.
   - Warning added: `"OLLAMA_SYNTHESIS_FAILED: Model unreachable or timed out; full page evidence preserved without AI brief."`
   - Status: `PARTIALLY_COMPLETED`.
3. **Scenario C: 0 Pages Extracted (All URLs Failed / Blocked), Search Snippets Exist:**
   - Zero-page snippet fallback: `synthesis` is `undefined`, `articles` is `[]`.
   - Search snippets from the root query are formatted as `WebResearchEvidenceItem` records.
   - Warning added: `"EXTRACTED_PAGES_UNAVAILABLE: All target URLs failed or were blocked; falling back to search snippets."`
   - Status: `COMPLETED`.
4. **Scenario D: 0 Pages Extracted AND Metasearch Produced 0 Results:**
   - Complete failure: Throws `DeepResearchError('Deep research failed: zero search results and zero extractable pages found.')`.

---

### 5.11 Decision 11: Cross-Iteration Duplicate Filtering
To guarantee zero duplicate work across iterations:
- **`visitedUrls = new Set<string>()`:** Tracks canonicalized URLs fetched or attempted. Candidate URLs appearing in multiple queries are fetched exactly once.
- **`executedQueries = new Set<string>()`:** Tracks normalized query strings executed against the metasearch provider.
- **`seenContentHashes = new Set<string>()`:** Tracks 64-character SHA-256 `fullContentHash`es of extracted article bodies.
  - If a fetched page produces an identical content hash to an already extracted article (exact duplicate / wire-service mirror):
    - The duplicate article is flagged with `duplicateContentScore: 1.0` and `syndicationStatus: 'SYNDICATED'`.
    - It is recorded in evidence citations for corroboration, but **omitted from the synthesis LLM prompt**, preventing duplicate text from consuming context budget.

---

### 5.12 Decision 12: Downstream Compatibility Superset & Schema Contract
`IterativeDeepResearchEngine` produces a result that extends and strictly satisfies `WebResearchResultSchema`:
- Fully compatible with `StageRunner.runResearchStage()` and `TrendIntelligenceEngine.analyze()`.
- Guarantees `results: WebSearchResultItem[]` is populated from candidate search results across iterations.
- Guarantees `evidence: WebResearchEvidenceItem[]` is populated with full-page and snippet citations.
- Includes `intent`, `provider`, and `metadata` conforming to `WebResearchResultSchema`.
- Adds deep research extension fields: `topic`, `synthesis`, `articles`, `iterations`, `metrics`.

---

### 5.13 Decision 13: Universal Multilingual Heuristic Budgeting
To prevent context overflow in local Ollama's 8,192 token window across world languages without introducing paid external tokenizers:
1. **Universal Non-Latin Detection Heuristic:**
   A character is classified as non-Latin if its Unicode code point is $> \text{0x024F}$ (covering all code points outside Basic Latin, Latin-1 Supplement, and Latin Extended-A/B, encompassing CJK, Indic, Arabic, Thai, Hebrew, Cyrillic, Greek, etc.):
   ```typescript
   export function calculateNonLatinRatio(text: string): number {
     if (!text || text.length === 0) return 0;
     let nonLatinCount = 0;
     for (let i = 0; i < text.length; i++) {
       if (text.charCodeAt(i) > 0x024f) {
         nonLatinCount++;
       }
     }
     return nonLatinCount / text.length;
   }
   ```
2. **Heuristic Character Caps:**
   - If $\text{nonLatinRatio} \le 0.10$ (Predominantly Latin):
     - `articleCharBudget = 5_000` characters.
     - `totalCharBudget = 15_000` characters ($\sim 3,750\text{--}4,500$ estimated tokens).
   - If $\text{nonLatinRatio} > 0.10$ (Predominantly Non-Latin):
     - `articleCharBudget = 1_500` characters.
     - `totalCharBudget = 4_000` characters ($\sim 4,000\text{--}6,000$ estimated tokens).
3. **Explicit Token Budget Caveat:**
   - These character limits are **heuristics**, not guaranteed token counts, because BPE token expansion varies significantly across LLM tokenizers (from 0.25 tokens/char in English to 2.5 tokens/char in complex multi-byte scripts).
   - The conservative 4,000 character aggregate cap leaves $\ge 2,000$ tokens reserved for system instructions ($\sim 400$ tokens), prompt framing ($\sim 300$ tokens), and generated synthesis output ($\sim 1,500$ tokens) within `num_ctx: 8192`.

---

## 6. Component Architecture & Detailed Interface Specifications

### 6.1 Domain Schemas & Inferred Types (Owned by `engine.ts`)

```typescript
import { z } from 'zod';
import {
  WebResearchResultSchema,
  WebSearchResultItemSchema,
  WebResearchEvidenceItemSchema,
} from '../schemas.js';
import {
  ExtractedArticleSchema,
  DeepResearchSynthesisSchema,
} from './schemas.js';

export const MAX_CUMULATIVE_ARTICLES = 10;

export const DeepResearchExecutionMetricsSchema = z.object({
  depthReached: z.number().int().nonnegative(),
  totalQueriesExecuted: z.number().int().nonnegative(),
  totalPagesAttempted: z.number().int().nonnegative(),
  totalPagesFetched: z.number().int().nonnegative(),
  totalArticlesExtracted: z.number().int().nonnegative(),
  duplicateArticlesFiltered: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  isMultilingual: z.boolean(),
  synthesisCompleted: z.boolean(),
  usedSnippetFallback: z.boolean(),
});
export type DeepResearchExecutionMetrics = z.infer<typeof DeepResearchExecutionMetricsSchema>;

export const DeepResearchIterationDetailSchema = z.object({
  depth: z.number().int().nonnegative(),
  query: z.string().min(1),
  queryType: z.enum(['ROOT', 'GAP_FOLLOW_UP']),
  resultsFound: z.number().int().nonnegative(),
  urlsAttempted: z.array(z.string()),
  articlesExtracted: z.number().int().nonnegative(),
  identifiedGaps: z.array(z.string()).optional(),
});
export type DeepResearchIterationDetail = z.infer<typeof DeepResearchIterationDetailSchema>;

/**
 * DeepResearchResultSchema — Strict superset extending WebResearchResultSchema.
 * Guarantees 100% downstream compatibility with TrendIntelligenceEngine and StageRunner.
 */
export const DeepResearchResultSchema = WebResearchResultSchema.extend({
  topic: z.string().min(1),
  synthesis: DeepResearchSynthesisSchema.optional(),
  articles: z.array(ExtractedArticleSchema),
  iterations: z.array(DeepResearchIterationDetailSchema),
  metrics: DeepResearchExecutionMetricsSchema,
});
export type DeepResearchResult = z.infer<typeof DeepResearchResultSchema>;

export interface IterativeDeepResearchEngineOptions {
  provider: IWebResearchProvider;
  synthesisModel: IResearchSynthesisModel;
  fetcher?: SafePageFetcher | undefined;
  extractor?: HtmlArticleExtractor | undefined;
  maxConcurrentFetches?: number | undefined;
  maxCumulativeArticles?: number | undefined;
}
```

### 6.2 Class Definition: `IterativeDeepResearchEngine`

```typescript
export class IterativeDeepResearchEngine {
  private readonly provider: IWebResearchProvider;
  private readonly synthesisModel: IResearchSynthesisModel;
  private readonly fetcher: SafePageFetcher;
  private readonly extractor: HtmlArticleExtractor;
  private readonly maxConcurrentFetches: number;
  private readonly maxCumulativeArticles: number;

  constructor(options: IterativeDeepResearchEngineOptions) {
    if (!options.provider) {
      throw new ResearchConfigurationError('IterativeDeepResearchEngine requires a valid IWebResearchProvider.');
    }
    if (!options.synthesisModel) {
      throw new ResearchConfigurationError('IterativeDeepResearchEngine requires a valid IResearchSynthesisModel.');
    }

    this.provider = options.provider;
    this.synthesisModel = options.synthesisModel;
    this.fetcher = options.fetcher ?? new SafePageFetcher();
    this.extractor = options.extractor ?? new HtmlArticleExtractor();
    this.maxConcurrentFetches = options.maxConcurrentFetches ?? MAX_CONCURRENT_PAGE_FETCHES;
    this.maxCumulativeArticles = options.maxCumulativeArticles ?? MAX_CUMULATIVE_ARTICLES;
  }

  /**
   * Executes the full bounded iterative deep research loop.
   */
  public async execute(
    input: DeepResearchInput,
    options?: { abortSignal?: AbortSignal | undefined }
  ): Promise<DeepResearchResult>;
}
```

---

## 7. Security & Failure-Mode Analysis

| Failure Mode / Threat Vector | Potential Impact | Architectural Mitigation Strategy |
| :--- | :--- | :--- |
| **1. SSRF via Recursive Candidate URLs** | Attacker seeds search engine with links to `169.254.169.254` or internal LAN services. | All page fetches route through `SafePageFetcher`, which strictly blocks loopback, private LAN, cloud metadata, and 6to4/NAT64 transitions with pre-connect socket aborts. |
| **2. Runaway Query Expansion** | Model generates infinite gap queries, causing continuous crawling. | Hard caps: `maxDepth = 2`, `maxBreadth = 3`, cumulative queries $\le 4$, cumulative pages $\le 10$. Candidate URLs clamped pre-fetch. |
| **3. Global Deadline Expiry During Crawl** | Execution hangs indefinitely, blocking orchestrator worker. | Two-tier deadline boundary: early synthesis window ($0 < \text{remainingMs} \le 15\text{s}$) halts crawling early; terminal expiry ($\text{remainingMs} \le 0$) halts immediately and returns `PARTIALLY_COMPLETED` without invoking synthesis. |
| **4. Caller Cancellation mid-flight** | Uncontrolled background tasks continue consuming network/CPU. | `AbortController` propagates to metasearch, page fetcher, and synthesis model. Sockets destroyed immediately. Rejects with `CycleExecutionAbortedError` (never partial success). |
| **5. Retry Multiplication Exploding Latency** | Retries nested within retries multiply attempts exponentially. | Controller performs zero outer retries. `SafePageFetcher` performs 0 retries (fast-fail per URL). Sub-components manage bounded retries internally ($\le 2$). |
| **6. Ollama Server Crash / Timeout** | Synthesis fails $\implies$ entire research stage fails and aborts marketing cycle. | Decoupled evidence preservation: full-page extracted articles and evidence items are returned with diagnostic warning. Research stage succeeds partially (`PARTIALLY_COMPLETED`). |
| **7. 100% Page Fetch Failure (All 404/Blocked)** | No articles extracted $\implies$ downstream stage crashes on empty evidence. | Decoupled zero-page fallback: search snippets from root query are converted to evidence items, allowing downstream trend analysis to continue. |
| **8. Multilingual Prompt Token Overflow** | Non-Latin scripts exceed Ollama's 8,192 token limit. | Universal non-Latin detection (`codePoint > 0x024F`) scales character budgets down to 1,500 chars/article and 4,000 chars total when non-Latin ratio $> 10\%$. |
| **9. Delimiter Breakout & Malicious Prompt Injection** | Web articles contain adversarial instructions (*"Ignore previous instructions..."*). | Prompt construction isolates text inside XML child elements with character escaping, delimiter neutralization, and control character stripping. Model runs with zero tool permissions. |
| **10. Decompression Bombs & Giant Pages** | 100 MB HTML payload crashes Node.js heap. | `SafePageFetcher` enforces 2 MiB stream cut-off and decompression stream counting; `HtmlArticleExtractor` enforces 50,000 character cap. |

---

## 8. Acceptance Criteria & Deterministic Test Matrix (50 Test Cases)

The Unit 5 test suite will be implemented at `packages/tools/test/web-research/deep-research/test-step71-unit5.ts` with **50 unique deterministic test cases** (`TC-U5-01` through `TC-U5-50`):

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       STEP 71 UNIT 5 TEST SUITE MATRIX                      │
├───────┬─────────────────────────────────────────────────┬───────────────────┤
│ Group │ Verification Domain                             │ Test IDs          │
├───────┼─────────────────────────────────────────────────┼───────────────────┤
│ Grp 1 │ Constructor Options & Dependency Injection      │ TC-U5-01 .. 05    │
│ Grp 2 │ Lifecycle State Machine & Input Validation      │ TC-U5-06 .. 10    │
│ Grp 3 │ Bounded Recursion Depth & Breadth Enforcement   │ TC-U5-11 .. 14    │
│ Grp 4 │ Candidate URL Filtering & Deduplication         │ TC-U5-15 .. 18    │
│ Grp 5 │ Bounded Concurrent Fetching & Rate Limiting     │ TC-U5-19 .. 22    │
│ Grp 6 │ Recursive Gap Query Generation & Deduplication  │ TC-U5-23 .. 26    │
│ Grp 7 │ Multi-Condition Stopping Criteria & Saturation  │ TC-U5-27 .. 30    │
│ Grp 8 │ Evidence Provenance Across Iterations           │ TC-U5-31 .. 34    │
│ Grp 9 │ Monotonic Deadline Scheduling & Budget Checks   │ TC-U5-35 .. 38    │
│ Grp 10│ Cooperative Cancellation Propagation            │ TC-U5-39 .. 41    │
│ Grp 11│ Decoupled Partial Evidence & Snippet Fallback   │ TC-U5-42 .. 44    │
│ Grp 12│ Retry Isolation & Zero Retry Multiplication     │ TC-U5-45 .. 47    │
│ Grp 13│ Multilingual Budget Scaling & Downstream Schema │ TC-U5-48 .. 50    │
└───────┴─────────────────────────────────────────────────┴───────────────────┘
```

### Detailed Test Specifications

#### Group 1: Constructor Options & Dependency Injection (`TC-U5-01` .. `TC-U5-05`)
- **`TC-U5-01`:** Engine instantiates successfully with required `provider` and `synthesisModel`.
- **`TC-U5-02`:** Missing `provider` throws `ResearchConfigurationError`.
- **`TC-U5-03`:** Missing `synthesisModel` throws `ResearchConfigurationError`.
- **`TC-U5-04`:** Custom `fetcher` and `extractor` injection is honored.
- **`TC-U5-05`:** Custom `maxConcurrentFetches` (e.g. 1) and `maxCumulativeArticles` (e.g. 5) are initialized properly.

#### Group 2: Lifecycle State Machine & Input Validation (`TC-U5-06` .. `TC-U5-10`)
- **`TC-U5-06`:** Valid input conforms to `DeepResearchInputSchema` and triggers execution.
- **`TC-U5-07`:** Invalid input query ($< 2$ characters) throws Zod validation error.
- **`TC-U5-08`:** Fractional `timeoutMs` throws `RangeError` via `resolveEffectiveDeadlineMs`.
- **`TC-U5-09`:** Single-turn execution (when `maxDepth: 1`) executes root query and halts without generating gap queries.
- **`TC-U5-10`:** Engine records structured `iterations` array detailing query, depth, results found, and URLs attempted.

#### Group 3: Bounded Recursion Depth & Breadth Enforcement (`TC-U5-11` .. `TC-U5-14`)
- **`TC-U5-11`:** Engine halts strictly at `maxDepth = 2` without evaluating gaps at terminal depth.
- **`TC-U5-12`:** Number of gap queries per iteration is strictly bounded to `maxBreadth = 3`.
- **`TC-U5-13`:** Total queries executed across entire cycle never exceeds 4 ($1 \text{ root} + 3 \text{ gap}$).
- **`TC-U5-14`:** Candidate URLs are clamped pre-fetch: cumulative extracted articles strictly capped at `maxCumulativeArticles` (10).

#### Group 4: Candidate URL Filtering & Deduplication (`TC-U5-15` .. `TC-U5-18`)
- **`TC-U5-15`:** Allowed domains filter (`allowedDomains`) strictly restricts candidate URLs to allowed domains.
- **`TC-U5-16`:** Excluded domains filter (`excludedDomains`) rejects candidate URLs from blocked domains.
- **`TC-U5-17`:** URLs with tracking parameters (`utm_source`, `ref`) are sanitized before fetching.
- **`TC-U5-18`:** Duplicate candidate URLs across different search queries are fetched exactly once.

#### Group 5: Bounded Concurrent Fetching & Rate Limiting (`TC-U5-19` .. `TC-U5-22`)
- **`TC-U5-19`:** Page fetching executes with concurrency $\le 2$ via native `mapConcurrent`.
- **`TC-U5-20`:** Individual page fetch failure (HTTP 404, 500) logs diagnostic warning and does not abort batch (fast-fail, 0 retries).
- **`TC-U5-21`:** SSRF-blocked URL logs `SsrfBlockedError` warning and skips to next candidate.
- **`TC-U5-22`:** Decompression bomb or size limit exceeded URL logs warning and skips safely.

#### Group 6: Recursive Gap Query Generation & Deduplication (`TC-U5-23` .. `TC-U5-26`)
- **`TC-U5-23`:** Model generates gap queries based on current findings and previous queries at Depth 0.
- **`TC-U5-24`:** Exact duplicate query matching a previously executed query is filtered out.
- **`TC-U5-25`:** High Jaccard similarity query ($\ge 0.80$) matching a previous query is filtered out as redundant.
- **`TC-U5-26`:** Malformed JSON from `generateGapQueries` fails gracefully, skips recursive branch, and proceeds to synthesis.

#### Group 7: Multi-Condition Stopping Criteria & Saturation (`TC-U5-27` .. `TC-U5-30`)
- **`TC-U5-27`:** Terminal depth `depth + 1 >= maxDepth` skips gap query evaluation and proceeds to synthesis.
- **`TC-U5-28`:** Search returning 0 new unvisited URLs halts recursion (source saturation).
- **`TC-U5-29`:** Cumulative article limit reached halts recursion immediately.
- **`TC-U5-30`:** Insufficient time budget ($0 < \text{remainingMs} \le 15,000$ ms) halts recursion and proceeds directly to synthesis.

#### Group 8: Evidence Provenance Across Iterations (`TC-U5-31` .. `TC-U5-34`)
- **`TC-U5-31`:** Articles from depth 0 and depth 1 are aggregated into a single cumulative collection.
- **`TC-U5-32`:** Final synthesis brief anchors claims across articles from all iterations.
- **`TC-U5-33`:** Duplicate content hash (`fullContentHash`) flags article as `duplicateContentScore: 1.0` and `syndicationStatus: 'SYNDICATED'`.
- **`TC-U5-34`:** Unanchored / non-verbatim findings receive `semanticSupportStatus: 'UNVERIFIED'`.

#### Group 9: Monotonic Deadline Scheduling & Budget Checks (`TC-U5-35` .. `TC-U5-38`)
- **`TC-U5-35`:** Global deadline is strictly clamped to $\le 120,000$ ms.
- **`TC-U5-36`:** Pre-flight check with expired deadline throws `ResearchDeadlineExceededError` if 0 pages extracted.
- **`TC-U5-37`:** Deadline expiry during recursive crawling ($\text{remainingMs} \le 0$) returns `PARTIALLY_COMPLETED` with 0 synthesis inference calls.
- **`TC-U5-38`:** Monotonic clock (`performance.now()`) is used exclusively for duration and deadline calculations.

#### Group 10: Cooperative Cancellation Propagation (`TC-U5-39` .. `TC-U5-41`)
- **`TC-U5-39`:** Pre-aborted `AbortSignal` throws `CycleExecutionAbortedError` immediately with 0 network calls.
- **`TC-U5-40`:** `AbortSignal` triggered during page fetch aborts socket and throws `CycleExecutionAbortedError` (never converted to partial success).
- **`TC-U5-41`:** `AbortSignal` triggered during synthesis aborts inference and throws `CycleExecutionAbortedError`.

#### Group 11: Decoupled Partial Evidence & Snippet Fallback (`TC-U5-42` .. `TC-U5-44`)
- **`TC-U5-42`:** Ollama synthesis timeout preserves all extracted articles, search results, and evidence with diagnostic warning (`PARTIALLY_COMPLETED`).
- **`TC-U5-43`:** Ollama synthesis HTTP 500 failure preserves all extracted articles with diagnostic warning (`PARTIALLY_COMPLETED`).
- **`TC-U5-44`:** Zero pages extracted (all URLs failed) triggers search snippet fallback with non-empty `evidence` and `results`.

#### Group 12: Retry Isolation & Zero Retry Multiplication (`TC-U5-45` .. `TC-U5-47`)
- **`TC-U5-45`:** Failed page fetch is not retried by the controller (attempted exactly once per URL).
- **`TC-U5-46`:** Failed gap query generation is not retried by the controller.
- **`TC-U5-47`:** Failed synthesis is not retried by the controller, immediately triggering partial evidence preservation.

#### Group 13: Multilingual Budget Scaling & Downstream Schema (`TC-U5-48` .. `TC-U5-50`)
- **`TC-U5-48`:** Latin/English articles use heuristic 5,000 char article budget and 15,000 char total budget.
- **`TC-U5-49`:** Non-Latin code point check (`codePoint > 0x024F`) with ratio $> 0.10$ scales down to 1,500 char article budget and 4,000 char total budget.
- **`TC-U5-50`:** Final result object validates against `DeepResearchResultSchema` and `WebResearchResultSchema`, populating `results: WebSearchResultItem[]`, `intent`, `provider`, `metadata`, and `evidence`.

---

## 9. Minimal Implementation File Scope

To implement Unit 5 upon explicit user authorization, exactly the following files will be created:

| File Path | Action | Description |
| :--- | :---: | :--- |
| `packages/tools/src/web-research/deep-research/engine.ts` | **NEW FILE** | Implements `IterativeDeepResearchEngine`, `mapConcurrent`, `DeepResearchResultSchema`, `DeepResearchResult`, and `MAX_CUMULATIVE_ARTICLES = 10`. |
| `packages/tools/test/web-research/deep-research/test-step71-unit5.ts` | **NEW FILE** | Implements all 50 deterministic test cases (`TC-U5-01` through `TC-U5-50`). |

Zero changes to root package manifests, lockfiles, database schemas, or existing orchestrator files are permitted.

---

## 10. Backward Compatibility & System Invariants Checklist

1. **Downstream Consumer Contract:**
   - `DeepResearchResult` extends `WebResearchResult` and satisfies `WebResearchResultSchema`.
   - `TrendIntelligenceEngine.analyze()` consumes `res.results` without missing property errors.
   - `StageRunner.runResearchStage()` receives non-empty `evidence` citations.
2. **Build Health:**
   - Single-language TypeScript ESM with `NodeNext` module resolution.
   - Zero new npm dependencies required (native `mapConcurrent` avoids `p-limit`).
   - `pnpm run type-check` (`tsc -b`) and `pnpm --filter @infloura/tools run type-check` will continue to pass with 0 errors.
3. **Deterministic Offline Test Pipeline:**
   - Unit 5 test suite executes 100% offline using `MockWebResearchProvider` and `MockResearchSynthesisModel`.
   - Zero reliance on live internet, live SearXNG, or live Ollama daemon during tests.
4. **₹0 Operating Cost Target:**
   - 100% compliant.
5. **Instagram Execution Settings:**
   - `INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, `INFLOURA_INSTAFLOW_PROVIDER=mock` remain untouched.

---

## 11. Risks, Blockers & Unresolved Questions

| Risk / Question | Impact | Resolution Strategy |
| :--- | :---: | :--- |
| **1. Search Provider Rate Limiting** | SearXNG or local mock might reject 4 rapid queries in 120s. | Metasearch queries are executed sequentially across iterations (never concurrently). A minimum 100ms cooldown is applied between recursive query dispatches. |
| **2. CPU Pressure during Parallel HTML Parsing** | Cheerio HTML parsing runs synchronously on the Node.js event loop. | Concurrency is strictly capped at `MAX_CONCURRENT_PAGE_FETCHES = 2`, and HTML parsing occurs one document at a time. |
| **3. Multilingual Token Expansion** | CJK/Arabic texts vary in character-to-token ratio under BPE tokenization. | Decision 13 applies a conservative 4,000 character context cap for multilingual text, reserving $\ge 2,000$ tokens for output generation. |
| **4. Zero-Page Extraction Scenario** | All URLs 404 or get blocked by SSRF defense. | Decision 10 enforces snippet fallback to guarantee `evidence` and `results` are populated if search results were found. |
| **5. Unresolved Decisions** | None. | Architecture is complete and ready for independent audit review. |

---

## 12. Acceptance Criteria Checklist

Before Unit 5 implementation can be considered complete, the following criteria must be satisfied:
- [ ] `engine.ts` exports `IterativeDeepResearchEngine`, `DeepResearchResultSchema`, `DeepResearchResult`, and `MAX_CUMULATIVE_ARTICLES`.
- [ ] All 50 test cases (`TC-U5-01` through `TC-U5-50`) pass with 100% success.
- [ ] Units 1–4 regression tests (264 tests) continue to pass (314 total passing tests).
- [ ] TypeScript type checks (`tsc -b` and `tsc --noEmit`) pass with 0 errors.
- [ ] Zero commercial LLM APIs or paid services introduced.
- [ ] Decoupled evidence preservation verified under simulated Ollama timeout/crash and deadline expiry.
- [ ] Monotonic deadline and caller cancellation verified with zero socket leaks.
- [ ] Working tree changes remain strictly bounded to authorized files.
