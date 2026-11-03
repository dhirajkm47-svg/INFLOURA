# STEP 28 ARCHITECTURE: LIVE INSTAGRAM / META EXECUTION INTEGRATION

**System:** INFLOURA Marketing Operating System  
**Step:** 28 — Live Instagram / Meta Execution Integration  
**Status:** **ACTIVE / VERIFIED (485/485 Tests Passing Across 24 Suites)**  
**Target Action:** Single-Image Instagram Feed Post Publishing with Approved Copy and Verified Meta Graph API Boundary  

---

## 1. Architectural Invariant: Intelligence vs Authority

In INFLOURA, the Agent Brain possesses **intelligence, not authority**.

Under no circumstances can an LLM agent directly dispatch external HTTP calls, modify social accounts, or publish unreviewed content.

### Authoritative Execution Pipeline
```text
Agent Brain (Governed ReAct Runtime)
    ↓ (proposes strategy, draft copy, & CTA keyword)
Deterministic Validation (Product Facts & Claim Safety)
    ↓ (validates claims against INSTAFLOW_VERIFIED_PRODUCT_FACTS)
Human Operator (HITL Review)
    ↓ (submits human review decision via API/Console)
ApprovalService
    ↓ (verifies reviewer != agent, generates canonical SHA-256 payloadHash)
ExecutionGateway
    ↓ (enforces approved state, immutability, & deterministic idempotencyKey)
Durable Execution Outbox (marketing_outbox)
    ↓ (atomic INSERT or deduplication)
ExecutionWorker (Durable Lease)
    ↓ (claims pending job with worker lease)
InstagramExecutionAdapter (IInstagramExecutionAdapter)
    ↓ (validates SSRF allowlist, caption length <= 2200, kill switch)
InstaFlow REST Execution Boundary (POST /v1/channels/instagram/publish)
    ↓ (M2M authenticated with X-InstaFlow-Service-Key)
Meta Graph API (v21.0 Container Lifecycle)
    ↓ (POST /{ig_user_id}/media -> POST /{ig_user_id}/media_publish)
External Media Reference ID (ig_media_id)
    ↓ (recorded in outbox SENT state)
Attribution, Analytics & Learning Engines
```

---

## 2. Selected Action Scope: Single-Image Feed Post Only

To ensure absolute reliability, Step 28 implements **exactly one narrow, high-value external action**:

* **Action Name:** Publish Single-Image Feed Post
* **Channel:** `INSTAGRAM`
* **Meta API Mechanism:** Two-step media container lifecycle.
  1. `POST /{ig_user_id}/media?image_url={url}&caption={caption}` $\rightarrow$ Returns Container ID (`creation_id`).
  2. `POST /{ig_user_id}/media_publish?creation_id={creation_id}` $\rightarrow$ Publishes post and returns `id` (`ig_media_id`).
* **Explicit Exclusions for Step 28:**
  - Carousels, Reels, and Stories are strictly future work.
  - Comment automation and DM delivery remain within InstaFlow's runtime and are not triggered by Infloura during publishing.

---

## 3. Production Credential Architecture: InstaFlow REST Delegation

Infloura strictly delegates credential management to the **InstaFlow REST Execution Boundary**:

* **Zero Token Storage:** Infloura does **NOT** store Meta user access tokens, page tokens, or app secrets in its database or memory.
* **InstaFlow REST Endpoint:** `POST /v1/channels/instagram/publish`
* **Strongly Typed Contract:**
  - Request: `{ approvalId, payloadHash, idempotencyKey, correlationId, targetAccountRef, content: { title, caption, mediaUrl, hashtags } }`
  - Response: `{ success: true, externalMediaId, publishedAt, channel: 'INSTAGRAM', safeMetadata }`
* **Zero Credential Leakage:** All error messages, logs, and telemetry pass through recursive sanitization (`sanitizeLogOutput` and `SecretSanitizer`), ensuring no Bearer tokens or API keys can ever be persisted or exported.

---

## 4. Security & Pre-Execution Validation Gates

Before any outbound publishing request is dispatched, `InstagramExecutionAdapter` enforces four synchronous security gates:

1. **Kill Switch Gate:** Checks `INSTAGRAM_EXECUTION_ENABLED`. If `false` and mode is `LIVE`, immediately halts execution with a `POLICY_VIOLATION` error.
2. **SSRF Defense Gate (`validateMediaUrl`):**
   - Media URLs must use `http:` or `https:`.
   - Strictly blocks `localhost`, `127.0.0.1`, `0.0.0.0`, `::1`, `[::1]`.
   - Strictly blocks cloud metadata (`169.254.169.254`) and private IPv4 ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`).
   - Enforces domain allowlist (`assets.infloura.com`, `cdn.infloura.com`, `res.cloudinary.com`, `scontent.cdninstagram.com`, `fbcdn.net`, `images.unsplash.com`, `storage.googleapis.com`, `s3.amazonaws.com`).
3. **Caption Constraint Gate:** Verifies caption length does not exceed Meta's limit of 2,200 characters.
4. **Account Isolation Gate:** Validates that `targetAccountRef` belongs to the authorized workspace connection context, preventing cross-tenant injection.

---

## 5. Deterministic Idempotency & Ambiguous Outcome Handling

1. **Deterministic Idempotency Key:**
   $$\text{IdempotencyKey} = \text{SHA256}(\text{approvalId} \parallel \text{contentVersion} \parallel \text{"PUBLISH_SOCIAL_POST"} \parallel \text{"INSTAGRAM"})$$
2. **Atomic Outbox Deduplication:** `ExecutionGateway.enqueueAction()` guarantees that duplicate requests with the same idempotency key return the existing record with `isDuplicate: true` without creating duplicate queue jobs.
3. **Ambiguous Post-Send Timeout Handling:**
   - If a network timeout occurs *after* a request has been transmitted:
   - The adapter classifies the error as `NETWORK_TIMEOUT` and marks `isRetryable: false`.
   - It **does NOT** automatically retry publishing, preventing accidental duplicate public posts.
   - Status reconciliation is initiated via `reconcileStatus()` to confirm external publication status safely.

---

## 6. Error Classification Matrix

| Error Class | Category | Retry Policy | Description |
| :--- | :--- | :---: | :--- |
| `InstaFlowRateLimitedError` | `RATE_LIMITED` | Retryable | Meta/InstaFlow rate limit exceeded (HTTP 429); exponential backoff applied. |
| `InstaFlowUnavailableError` | `SERVICE_UNAVAILABLE` | Retryable | Temporary 502/503 outage; scheduled for retry. |
| `InstaFlowTimeoutError` | `NETWORK_TIMEOUT` | Non-retryable | Ambiguous post-send outcome; fails closed to prevent duplicates. |
| `InstaFlowAuthError` | `AUTHENTICATION_FAILED` | Non-retryable | Meta token invalid or expired (HTTP 401); transitions to `DEAD_LETTER`. |
| `InstaFlowForbiddenError` | `POLICY_VIOLATION` | Non-retryable | Missing `instagram_content_publish` permission (HTTP 403). |
| `InstagramSSRFError` | `INVALID_PAYLOAD` | Non-retryable | Media URL failed SSRF check. |
| `InstagramCaptionLengthExceededError` | `INVALID_PAYLOAD` | Non-retryable | Caption $> 2,200$ characters. |
| `InstagramExecutionDisabledError` | `POLICY_VIOLATION` | Non-retryable | Execution disabled via Kill Switch. |

---

## 7. Verified Meta API Version & Permission Requirements

* **Verified Meta Graph API Version:** `v21.0` (Supported: v20.0, v21.0)
* **Required Meta App Permissions:**
  - `instagram_basic`: Required to read basic account profile and ID.
  - `instagram_content_publish`: Required to create and publish media containers.
  - `pages_show_list`: Required to discover connected Facebook Pages.
  - `pages_read_engagement`: Required for webhook and engagement confirmation.
* **Account Requirement:** Instagram Professional (Business or Creator) Account connected to an authenticated Facebook Page.
