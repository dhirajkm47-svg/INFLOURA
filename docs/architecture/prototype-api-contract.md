# INFLOURA Working Prototype — Backend API Contract (P0–P3)

**Status:** Verified against implemented P0–P4.1 routes and Zod schemas (`INFLOURA-PROTOTYPE-P4-1-SAFETY-CONTRACT-FIX-001`)  
**Target Consumer:** Frontend UI Integration (Kunal)  
**API Mount Prefix:** `/v1` (registered in [server.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/server.ts) and [index.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/index.ts))

---

## 1. Global Conventions, Authentication & Workspace Isolation

### 1.1 Response Envelope
All `/v1` JSON endpoints use the standard Fastify + Zod response wrapper (`createApiResponseSchema`):

- **Success:**
  ```json
  {
    "success": true,
    "data": {},
    "timestamp": "2026-12-07T03:30:00.000Z"
  }
  ```
- **Error:**
  ```json
  {
    "success": false,
    "error": {
      "code": "STRING_ERROR_CODE",
      "message": "Human-readable error explanation"
    },
    "timestamp": "2026-12-07T03:30:00.000Z"
  }
  ```

### 1.2 Authentication Headers
Enforced by `requireAuth(authenticator, requiredScopes)` ([api-key-authenticator.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/security/authenticators/api-key-authenticator.ts), [dev-authenticator.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/security/authenticators/dev-authenticator.ts)):

- **Production / API Key Mode (`ApiKeyAuthenticator`):**
  - `x-api-key: <configured_key>` or `Authorization: Bearer <configured_key>`
- **Development / Test Mode Only (`NODE_ENV=development|test`, `DevAuthenticator`):**
  - `x-dev-subject: <principal_id>` + optional `x-dev-scopes: <comma_separated_scopes_or_*>`
  - Or `Authorization: Bearer dev:<subject>:<comma_separated_scopes>`
  - *Note:* `DevAuthenticator` always returns `null` when `NODE_ENV=production`.
- **Common Auth Errors:**
  - `401 UNAUTHORIZED` when credentials are missing or invalid.
  - `403 FORBIDDEN` when credentials lack the required route scope.

### 1.3 Workspace Authorization (`x-workspace-id`)
Enforced via `SqliteWorkspaceAuthorizationService.assertWorkspaceAccess(identity, workspaceId, requiredRole)` across both the six prototype endpoints documented below and all eight legacy cycle/draft/approval read & revision routes (`GET /v1/cycles`, `GET /v1/cycles/:id`, `GET /v1/cycles/:id/stages`, `GET /v1/content-drafts/:id`, `GET /v1/approvals`, `GET /v1/approvals/:id`, `GET /v1/approvals/:id/audit`, `POST /v1/approvals/:id/request-revision`):

- **Header:** `x-workspace-id: <workspace_id>` (optional only for unscoped legacy single-tenant records where `workspaceId === null`; **required** when accessing or mutating workspace-owned resources).
- **Minimum Roles:**
  - Read endpoints (`GET /v1/cycles/:id/status`, `GET /v1/content-drafts`): `'VIEWER'`
  - Mutation endpoints (`POST /v1/cycles`, `PATCH /v1/content-drafts/:id`, `POST /v1/approvals/:id/approve`, `POST /v1/approvals/:id/reject`): `'OPERATOR'`
- **Workspace Errors:**
  - `400 INVALID_WORKSPACE_HEADER` — header is present but empty or non-string.
  - `403 FORBIDDEN_WORKSPACE_ACCESS` — caller lacks an active membership at the required role, or resource belongs to a different workspace (`resourceWs !== callerWs`).
  - `403 WORKSPACE_AUTHORIZATION_UNAVAILABLE` — `workspaceAuthService` is not wired.

### 1.4 Supported Platform × Format Matrix
`StageRunner` + `resolveCampaignPlatformFormat()` ([engine.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/tools/src/content-generation/engine.ts)) strictly generate **only** explicitly mapped pairs and skip unsupported combinations without silent substitution (if 0 supported pairs result, Stage 5 throws `UnsupportedPlatformFormatError`):

| Platform (`ContentPlatform`) | Desired Format (`ContentFormat`) | Generated Structured Type (`ContentType`) |
|---|---|---|
| `INSTAGRAM` | `SHORT_VIDEO_SCRIPT` | `INSTAGRAM_REEL` |
| `INSTAGRAM` | `CAROUSEL_OUTLINE` | `INSTAGRAM_CAROUSEL` |
| `LINKEDIN` | `POST` | `LINKEDIN_POST` |
| `LINKEDIN` | `CAROUSEL_OUTLINE` | `LINKEDIN_CAROUSEL` |
| `YOUTUBE_SHORTS` | `SHORT_VIDEO_SCRIPT` | `YOUTUBE_SHORT` |
| `BLOG` | `ARTICLE` | `BLOG_POST` |
| `NEWSLETTER` | `ARTICLE` | `BLOG_POST` |

*Unsupported in current prototype:* `X_TWITTER`, `THREAD`, `INSTAGRAM + POST`, and any unlisted combination.

---

## 2. Endpoint Contracts

### 2.1 `POST /v1/cycles` — Create & Execute Campaign Brief Workflow

Runs campaign creation and advances Stages 1–7 synchronously in-request until `HUMAN_APPROVAL` pauses the cycle in `WAITING_FOR_APPROVAL` (or completes/fails earlier if validation or lock acquisition fails). Implemented in [cycles.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/cycles.ts).

- **Authentication & Permission:** Required scope `cycles:write`.
- **Workspace Requirement:** Optional `x-workspace-id` (requires `'OPERATOR'` role if supplied; stored as `cycle.metadata.workspaceId` and propagated to generated drafts & scope locks).
- **Request Headers:**
  - Auth headers + `Content-Type: application/json`
  - `x-workspace-id` (recommended for workspace-scoped campaigns)
- **Request Body (`StartCycleBodySchema`):**
  - `triggerType` (`enum`, default `'MANUAL_OPERATOR'`): `'MANUAL_OPERATOR' | 'SCHEDULED_CADENCE' | 'EVENT_DRIVEN_WEBHOOK' | 'RETRY_RECOVERY' | 'OPTIMIZATION_RETEST'`
  - `scope` (`PolicyScopeSchema`, default `{}`): e.g. `{ "channel": "INSTAGRAM" }`
  - `correlationId` (`string`, optional)
  - `idempotencyKey` (`string`, optional)
  - `maxStageAttempts` (`integer 1..10`, optional)
  - `executionMode` (`enum`, optional): `'AUTO_RUN_UNTIL_PAUSE' | 'STEP_BY_STEP' | 'DRY_RUN_EXPORT'`
  - `campaignExecutionMode` (`enum`, optional): `'DRY_RUN_EXPORT' | 'LIVE_OUTBOX'`
    - **Prototype Safety Rule (Enforced Server-Side):** When `brief` is provided, `MarketingOrchestrator.startCycle()` forces `metadata.executionMode = 'DRY_RUN_EXPORT'`. Supplying `'LIVE_OUTBOX'` in `campaignExecutionMode` or `metadata.executionMode` is rejected with HTTP `400 UNSUPPORTED_EXECUTION_MODE` (`UnsupportedExecutionModeError` at both API and orchestrator layers). Omit `campaignExecutionMode` or send `'DRY_RUN_EXPORT'`.
  - `brief` (`CampaignBriefSchema`, `.strict()`, optional — required for Campaign Brief prototype flows):
    - `businessName`: non-empty trimmed string (`1..160`)
    - `productSummary`: non-empty trimmed string (`1..1000`)
    - `targetAudience`: non-empty trimmed string (`1..500`)
    - `marketingObjective`: non-empty trimmed string (`1..500`)
    - `platforms`: array (`1..6`) of `'X_TWITTER' | 'LINKEDIN' | 'INSTAGRAM' | 'YOUTUBE_SHORTS' | 'BLOG' | 'NEWSLETTER'`
    - `desiredFormats`: array (`1..5`) of `'THREAD' | 'POST' | 'CAROUSEL_OUTLINE' | 'SHORT_VIDEO_SCRIPT' | 'ARTICLE'`
    - `brandVoice`: non-empty trimmed string (`1..500`)
    - `keyConstraints`: array of trimmed strings (`<=20`, each `1..300`, default `[]`)
  - `metadata` (`Record<string, unknown>`, optional)

- **Example Request:**
  ```json
  {
    "triggerType": "MANUAL_OPERATOR",
    "scope": { "channel": "INSTAGRAM" },
    "campaignExecutionMode": "DRY_RUN_EXPORT",
    "idempotencyKey": "idem_camp_harvest_01",
    "brief": {
      "businessName": "HarvestRoast Coffee",
      "productSummary": "Small-batch light roast subscription for pour-over brewers.",
      "targetAudience": "Home pour-over coffee drinkers looking for fresh single-origin beans",
      "marketingObjective": "Showcase roast clarity and brew recipe guide without discounts",
      "platforms": ["INSTAGRAM", "LINKEDIN"],
      "desiredFormats": ["SHORT_VIDEO_SCRIPT", "POST"],
      "brandVoice": "Warm, transparent, craft-focused",
      "keyConstraints": ["Do not invent customer testimonials"]
    }
  }
  ```

- **Success Response (`201 Created`):** `createApiResponseSchema(MarketingCycleSchema)`
  ```json
  {
    "success": true,
    "data": {
      "id": "cyc_...",
      "triggerType": "MANUAL_OPERATOR",
      "correlationId": "corr_...",
      "scope": { "channel": "INSTAGRAM" },
      "state": "WAITING_FOR_APPROVAL",
      "currentStage": "HUMAN_APPROVAL",
      "idempotencyKey": "idem_camp_harvest_01",
      "generatedContentDraftIds": ["draft_...", "draft_..."],
      "approvalRequestIds": ["appr_...", "appr_..."],
      "outboxMessageIds": [],
      "metadata": {
        "workspaceId": "ws_alpha",
        "campaignBrief": { "...": "..." },
        "executionMode": "DRY_RUN_EXPORT"
      },
      "createdAt": "2026-12-07T03:30:00.000Z",
      "startedAt": "2026-12-07T03:30:00.050Z",
      "completedAt": null,
      "pausedAt": null,
      "failureReason": null,
      "retryCount": 0
    },
    "timestamp": "2026-12-07T03:30:01.000Z"
  }
  ```

- **Status Codes & Error Codes:**
  - `201` — Cycle created and executed Stages 1–7 synchronously: inspect `data.state` (`'WAITING_FOR_APPROVAL'` normally, `'COMPLETED'` if auto-approved, or `'FAILED'` with `data.failureReason` and `generatedContentDraftIds: []` if all requested platform×format combinations are unsupported at Stage 5).
  - `400 UNSUPPORTED_EXECUTION_MODE` — Caller supplied `LIVE_OUTBOX` (disabled in prototype).
  - `400 VALIDATION_ERROR` / `INVALID_WORKSPACE_HEADER` — Invalid Zod payload (including unknown keys on `.strict()` `brief`), empty fields, or invalid `x-workspace-id`.
  - `401 UNAUTHORIZED` / `403 FORBIDDEN` / `403 FORBIDDEN_WORKSPACE_ACCESS`.
  - `409 CONFLICT` (`CycleLockedError`) — Another active cycle currently holds the workspace + scope lock (`(scope, workspaceId)`).
- **UI State & Known Limitations:**
  - Request executes Stages 1–7 synchronously before returning HTTP `201`; UI must display a loading spinner during `POST /v1/cycles` creation.
  - Concurrency lock is scoped by `(scope, workspaceId)`; concurrent creates with identical `scope` inside the same workspace return `409` unless idempotent (`idempotencyKey` returns the existing cycle).

---

### 2.2 `GET /v1/cycles/:id/status` — Retrieve Full Campaign Status Bundle

Returns complete campaign state, brief, execution mode, stage checkpoints, audit events, intelligence provenance/report, selected strategy, drafts, approvals, immutable approval audit history, and final `dryRunResult` using batched SQLite queries. Implemented in [cycles.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/cycles.ts).

- **Authentication & Permission:** Required scope `cycles:read`.
- **Workspace Requirement:** Optional `x-workspace-id` (`VIEWER` role if present). Rejects cross-workspace reads (`cycleWs !== callerWs`) with `403 FORBIDDEN_WORKSPACE_ACCESS`.
- **Path Params (`CycleStatusParamSchema`):**
  - `id`: `^[a-zA-Z0-9_\-]+$`, length `1..190`.
- **Success Response (`200 OK`):** `createApiResponseSchema(CycleStatusBundleSchema)`
  - `cycle`: `MarketingCycle`
  - `campaignBrief`: `CampaignBrief | null`
  - `executionMode`: `'DRY_RUN_EXPORT' | 'LIVE_OUTBOX' | null`
  - `isLocked`, `canResume`, `canPause`, `canCancel`: `boolean`
  - `waitingReason`: `string` (optional; populated when waiting)
  - `stages`: `CycleStage[]`
  - `events`: `CycleEvent[]`
  - `intelligence`: `Record<string, unknown> | null` (contains `provenance`, `providerName`, `researchQuery`, `corroboration`, `researchFindings`, `mockFixtures`, `generatedAssumptions`, `warnings` when Stage 1/3/4 produced it; `null` otherwise)
  - `strategy`: `Record<string, unknown> | null`
  - `drafts`: `ContentDraft[]`
  - `approvals`: `ApprovalRequest[]`
  - `approvalAuditHistory`: `ApprovalAuditEntry[]`
  - `dryRunResult`: `DryRunExportArtifact | null` (validated strictly by `DryRunExportArtifactSchema` via `normalizeDryRunExportArtifact`)
    - *Canonical schema & runtime structure persisted by Stage 8 (`DRY_RUN_EXPORT`):*
      ```json
      {
        "mode": "DRY_RUN_EXPORT",
        "cycleId": "cyc_...",
        "completedAt": "2026-12-07T03:32:00.000Z",
        "externalPublishingDisabled": true,
        "outboxDispatched": false,
        "publishedCount": 0,
        "outboxEnqueuedCount": 0,
        "approvedDraftCount": 2,
        "exportedDrafts": [
          {
            "approvalId": "appr_...",
            "draftId": "draft_...",
            "payloadHash": "e3b0c442...",
            "platform": "INSTAGRAM",
            "format": "SHORT_VIDEO_SCRIPT",
            "title": "..."
          }
        ]
      }
      ```

- **Status Codes & Error Codes:**
  - `200` — Bundle returned cleanly; missing optional artifacts return `null` (never fabricated).
  - `400` (`INVALID_WORKSPACE_HEADER` or Zod param validation error).
  - `401` / `403 FORBIDDEN` / `403 FORBIDDEN_WORKSPACE_ACCESS`.
  - `404 NOT_FOUND` — Cycle ID does not exist.
- **UI State Mapping & Known Limitations:**
  - `cycle.state === 'WAITING_FOR_APPROVAL'`: render drafts & pending approval actions.
  - `cycle.state === 'PAUSED'`: at least one draft was rejected (`REJECTED` draft requires edit via `PATCH /v1/content-drafts/:id` to re-open approval).
  - `cycle.state === 'COMPLETED'` + non-null `dryRunResult`: render read-only completed campaign export view (`externalPublishingDisabled: true`, `outboxDispatched: false`, `publishedCount: 0`, `outboxEnqueuedCount: 0`).

---

### 2.3 `GET /v1/content-drafts` — Filterable & Workspace-Isolated Draft Listing

Lists persisted drafts ordered cleanly with optional cycle/strategy/status/platform/format filtering and pagination. Implemented in [content-drafts.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/content-drafts.ts).

- **Authentication & Permission:** Required scope `content:read`.
- **Workspace Requirement:** Optional `x-workspace-id` (`VIEWER` role if present; filters results strictly to matching `workspaceId`, or `workspaceId IS NULL` when `x-workspace-id` is omitted).
- **Query Params (`DraftListQuerySchema`):**
  - `cycleId` (`string 1..190`, optional)
  - `strategyId` (`string 1..190`, optional)
  - `status` (`'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'EXECUTING' | 'PUBLISHED' | 'FAILED' | 'CANCELLED'`, optional)
  - `platform` (`ContentPlatform`, optional)
  - `format` (`ContentFormat`, optional)
  - `limit` (`integer 1..100`, default `20`)
  - `offset` (`integer >= 0`, default `0`)

- **Success Response (`200 OK`):** `createApiResponseSchema(z.array(ContentDraftSchema))`
  ```json
  {
    "success": true,
    "data": [
      {
        "id": "draft_...",
        "workspaceId": "ws_alpha",
        "cycleId": "cyc_...",
        "strategyId": "strat_...",
        "opportunityId": null,
        "platform": "INSTAGRAM",
        "format": "SHORT_VIDEO_SCRIPT",
        "status": "PENDING_APPROVAL",
        "title": "Single-Origin Morning Pour Guide",
        "hook": { "hookText": "Why most home pour-overs taste muted in the cup" },
        "body": "...",
        "caption": "...",
        "callToAction": "Save this recipe for tomorrow morning.",
        "hashtags": ["#pourover"],
        "visualSuggestions": ["Overhead kettle pour"],
        "structuredContent": { "beats": [{ "...": "..." }] },
        "payloadHash": "a7f9...",
        "createdAt": "2026-12-07T03:30:00.000Z",
        "updatedAt": "2026-12-07T03:30:00.000Z"
      }
    ],
    "timestamp": "2026-12-07T03:30:01.000Z"
  }
  ```

- **Status Codes & Error Codes:**
  - `200` — Array of drafts (empty `[]` if none match).
  - `400` (`INVALID_WORKSPACE_HEADER` or invalid query params).
  - `401` / `403 FORBIDDEN` / `403 FORBIDDEN_WORKSPACE_ACCESS`.
- **Known Limitations:**
  - Do **not** mix workspace-scoped `POST /v1/cycles` with unscoped `GET /v1/content-drafts` calls (omitting `x-workspace-id` queries only `workspaceId IS NULL` drafts).
  - `GET /v1/content-drafts/:id` also enforces `x-workspace-id` ownership isolation, though `GET /v1/cycles/:id/status` is preferred for reloading full review screens in a single request.

---

### 2.4 `PATCH /v1/content-drafts/:id` — Atomic Draft Edit & Approval Hash Sync

Edits draft content atomically inside one SQLite `SAVEPOINT`, runs copy claim-safety and `structuredContent` validation, recomputes the 9-field SHA-256 `computeCanonicalApprovalHash()`, updates linked `PENDING` approvals (or supersedes `REJECTED`/`REVISION_REQUESTED` approvals and re-opens a fresh `PENDING` approval + moves a `PAUSED` cycle back to `WAITING_FOR_APPROVAL`), and appends immutable `DRAFT_EDITED` / `CREATED_AFTER_EDIT` audit entries. Implemented in [content-drafts.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/content-drafts.ts) and [content-draft.repository.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/packages/database/src/repositories/content-draft.repository.ts).

- **Authentication & Permission:** Required scope `content:write`.
- **Workspace Requirement:** `OPERATOR` role on `x-workspace-id` (must match `draft.workspaceId`).
- **Path Params:** `id` (`^[a-zA-Z0-9_\-]+$`, `1..190`).
- **Request Body (`PatchContentDraftBodySchema`, `.strict()`, at least 1 field required):**
  - `title` (`string 1..300`, optional)
  - `body` (`string 1..20000`, optional)
  - `content` (`string 1..20000`, optional alias for `body`; sending conflicting non-equal `body` and `content` returns `400 VALIDATION_ERROR`)
  - `caption` (`string 1..10000`, optional)
  - `hook` (`string 1..2000` **or** `{ hookText: string (1..2000), hookPattern?: string, targetEmotion?: string }`, optional)
  - `callToAction` (`string 1..2000`, optional)
  - `hashtags` (`string[]`, max 50 items, each `1..100`, optional)
  - `visualSuggestions` (`string[]`, max 30 items, each `1..500`, optional)
  - `structuredContent` (`Record<string, unknown>`, non-empty plain object; if `beats`, `slides`, or `bulletTakeaways` keys exist, their array shape is validated strictly)

- **Success Response (`200 OK`):**
  ```json
  {
    "success": true,
    "data": {
      "draft": { "id": "draft_...", "status": "IN_REVIEW", "payloadHash": "new_sha256..." },
      "updatedApprovals": [],
      "createdApproval": { "id": "appr_new...", "status": "PENDING", "payloadHash": "new_sha256..." },
      "auditEntries": [{ "id": "aud_...", "newStatus": "PENDING", "metadata": { "action": "CREATED_AFTER_EDIT" } }]
    },
    "timestamp": "2026-12-07T03:31:00.000Z"
  }
  ```
  - *Note:* When editing a still-`PENDING` draft, `updatedApprovals` contains the refreshed `PENDING` approval(s) and `createdApproval` is `null`. When editing a `REJECTED` draft, `updatedApprovals` may contain superseded rows and `createdApproval` contains the newly opened `PENDING` approval whose `id` and `payloadHash` UI should use on subsequent approval calls.

- **Status Codes & Error Codes:**
  - `200` — Draft edited, hash refreshed, approvals synchronized atomically.
  - `400 VALIDATION_ERROR` — Empty body, unknown keys, conflicting `body` & `content`, or invalid params.
  - `400 INVALID_STRUCTURED_CONTENT` — Empty object, array, or corrupted `beats` / `slides` / `bulletTakeaways`.
  - `400 CLAIM_SAFETY_VIOLATION` — Copy contains prohibited superlatives (e.g. `#1 platform`, `guaranteed results`) or fabricated testimonial patterns (`validateDraftCopySafety`).
  - `401` / `403 FORBIDDEN` / `403 FORBIDDEN_WORKSPACE_ACCESS`.
  - `404 NOT_FOUND` — Draft does not exist.
  - `409 IMMUTABLE_DRAFT` — Draft is already `APPROVED`, `EXECUTING`, `PUBLISHED`, or `CANCELLED`, or has an already-`APPROVED` linked approval.
  - `409 CONFLICT` — Concurrent edit / approval decision raced during CAS update.
- **UI Conflict Handling:** Always pass `createdApproval?.payloadHash ?? updatedApprovals[0]?.payloadHash ?? draft.payloadHash` to subsequent `approve`/`reject` requests because the previous `payloadHash` is immediately invalidated.

---

### 2.5 `POST /v1/approvals/:id/approve` — Approve Content Draft & Trigger Multi-Draft Aggregation

Atomically approves a `PENDING` approval request if and only if caller is a human operator (not `agent:*`), workspace ownership matches, `expectedPayloadHash` matches both the approval row and current canonical digest of the persisted draft, draft status is valid, and physical media passes verification (when `mediaAsset` exists). Updates `content_drafts.status = 'APPROVED'` inside the transaction, evaluates all `cycle.approvalRequestIds`, and resumes `DRY_RUN_EXPORT` completion **only** when every required approval is `APPROVED`. Implemented in [approvals.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/approvals.ts).

- **Authentication & Permission:** Required scope `approvals:write`. Must NOT be an agent principal (`agent:*` or `actorType === 'AGENT'`).
- **Workspace Requirement:** `OPERATOR` role on `x-workspace-id` (must match linked draft's `workspaceId`).
- **Request Body (`ApproveRequestBodySchema`):**
  - `expectedPayloadHash` (`string min(1)`, required) — pass exact `approval.payloadHash` from `GET /v1/cycles/:id/status` or `PATCH /v1/content-drafts/:id`.
  - `feedback` (`string`, optional)

- **Example Request / Response (`200 OK`):**
  ```json
  // Request POST /v1/approvals/appr_123/approve
  {
    "expectedPayloadHash": "a7f9c8...",
    "feedback": "Copy and CTA verified."
  }
  ```
  ```json
  {
    "success": true,
    "data": {
      "id": "appr_123",
      "draftId": "draft_123",
      "actionType": "PUBLISH_SOCIAL_POST",
      "payload": { "...": "..." },
      "payloadHash": "a7f9c8...",
      "status": "APPROVED",
      "reviewerFeedback": "Copy and CTA verified.",
      "approvedBy": "user_alpha",
      "approvedAt": "2026-12-07T03:32:00.000Z",
      "expiresAt": null,
      "createdAt": "...",
      "updatedAt": "..."
    },
    "timestamp": "2026-12-07T03:32:00.000Z"
  }
  ```

- **Status Codes & Error Codes:**
  - `200` — Approval granted (`GET /v1/cycles/:id/status` shows whether cycle remains `WAITING_FOR_APPROVAL`, moved to `PAUSED` due to sibling rejection, or reached `COMPLETED` with `dryRunResult`).
  - `400 HASH_MISMATCH` — `expectedPayloadHash !== approval.payloadHash` (stale client state; re-fetch campaign status).
  - `400 EXPIRED` — Approval request passed `expiresAt`.
  - `400 MEDIA_INTEGRITY_COMPROMISED` — Attached `mediaAsset` failed verification.
  - `401` / `403 FORBIDDEN` / `403 FORBIDDEN_AGENT_SELF_APPROVAL` / `403 FORBIDDEN_WORKSPACE_ACCESS`.
  - `404 NOT_FOUND` — Approval ID missing.
  - `409 INVALID_STATUS` — Approval is not `PENDING` (already approved/rejected/duplicate call).
  - `409 INVALID_DRAFT_STATUS` — Linked draft is `REJECTED`, `CANCELLED`, or `PUBLISHED`.
  - `409 STALE_PAYLOAD_HASH` — Linked draft digest diverged from pending approval hash.
  - `409 CONFLICT` — Concurrent decision won CAS race.

---

### 2.6 `POST /v1/approvals/:id/reject` — Reject Content Draft & Block Campaign Completion

Atomically rejects a `PENDING` approval request, marks the linked draft `status = 'REJECTED'`, and updates campaign cycle aggregation so the campaign **cannot** complete. When no pending approvals remain (`pendingCount === 0`), transitions the cycle via CAS from `WAITING_FOR_APPROVAL` to `PAUSED` until the rejected draft is edited via `PATCH /v1/content-drafts/:id`. Implemented in [approvals.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/approvals.ts).

- **Authentication & Permission:** Required scope `approvals:write`. Human operator only (agents receive `403 FORBIDDEN_AGENT_SELF_APPROVAL`).
- **Workspace Requirement:** `OPERATOR` role on `x-workspace-id` (must match linked draft's `workspaceId`).
- **Request Body (`RejectRequestBodySchema`):**
  - `expectedPayloadHash` (`string min(1)`, required)
  - `feedback` (`string`, optional)
  - `feedbackCategory` (`enum`, optional): `'GENERAL' | 'CLAIM_CONCERN' | 'PRODUCT_FACT_CONCERN' | 'BRAND_VOICE_CONCERN' | 'FORMAT_CONCERN' | 'FACTUAL_CONCERN' | 'CTA_CONCERN'`

- **Example Request / Response (`200 OK`):**
  ```json
  // Request POST /v1/approvals/appr_456/reject
  {
    "expectedPayloadHash": "b82d11...",
    "feedback": "Emphasize grind size over generic tasting notes.",
    "feedbackCategory": "BRAND_VOICE_CONCERN"
  }
  ```
  ```json
  {
    "success": true,
    "data": {
      "id": "appr_456",
      "draftId": "draft_456",
      "actionType": "PUBLISH_SOCIAL_POST",
      "payload": { "...": "..." },
      "payloadHash": "b82d11...",
      "status": "REJECTED",
      "reviewerFeedback": "Emphasize grind size over generic tasting notes.",
      "approvedBy": "user_alpha",
      "approvedAt": null,
      "expiresAt": null,
      "createdAt": "...",
      "updatedAt": "..."
    },
    "timestamp": "2026-12-07T03:32:10.000Z"
  }
  ```

- **Status Codes & Error Codes:**
  - `200` — Rejection recorded (`REJECTED` draft can now be edited via `PATCH /v1/content-drafts/:id` to generate a new `PENDING` approval and resume review).
  - `400 HASH_MISMATCH` / `400 INVALID_WORKSPACE_HEADER`.
  - `401` / `403 FORBIDDEN` / `403 FORBIDDEN_AGENT_SELF_APPROVAL` / `403 FORBIDDEN_WORKSPACE_ACCESS`.
  - `404 NOT_FOUND`.
  - `409 INVALID_STATUS` / `409 STALE_PAYLOAD_HASH` / `409 CONFLICT`.

---

### 2.7 `POST /v1/approvals/:id/request-revision` — Request Draft Revision

Transitions a `PENDING` approval request to `REVISION_REQUESTED` with mandatory reviewer feedback and appends an immutable `approval_audit_entries` record. Subsequent inline edit via `PATCH /v1/content-drafts/:id` supersedes the `REVISION_REQUESTED` approval and opens a new `PENDING` approval with refreshed `payloadHash`. Implemented in [approvals.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/approvals.ts).

- **Authentication & Permission:** Required scope `approvals:write`. Human operator only (agents receive `403 FORBIDDEN_AGENT_SELF_APPROVAL`).
- **Workspace Requirement:** `OPERATOR` role on `x-workspace-id` (must match linked draft's `workspaceId`).
- **Request Body (`RequestRevisionBodySchema`):**
  - `expectedPayloadHash` (`string min(1)`, required)
  - `feedback` (`string min(1)`, required — empty string fails Zod validation)
  - `feedbackCategory` (`enum`, optional): `'GENERAL' | 'CLAIM_CONCERN' | 'PRODUCT_FACT_CONCERN' | 'BRAND_VOICE_CONCERN' | 'FORMAT_CONCERN' | 'FACTUAL_CONCERN' | 'CTA_CONCERN'`

- **Example Request / Response (`200 OK`):**
  ```json
  // Request POST /v1/approvals/appr_789/request-revision
  {
    "expectedPayloadHash": "c91e44...",
    "feedback": "Add brewing water temperature guidance to Step 2.",
    "feedbackCategory": "FACTUAL_CONCERN"
  }
  ```
  ```json
  {
    "success": true,
    "data": {
      "id": "appr_789",
      "draftId": "draft_789",
      "actionType": "PUBLISH_SOCIAL_POST",
      "payload": { "...": "..." },
      "payloadHash": "c91e44...",
      "status": "REVISION_REQUESTED",
      "reviewerFeedback": "Add brewing water temperature guidance to Step 2.",
      "approvedBy": "user_alpha",
      "approvedAt": null,
      "expiresAt": null,
      "createdAt": "...",
      "updatedAt": "..."
    },
    "timestamp": "2026-12-07T03:32:20.000Z"
  }
  ```

- **Status Codes & Error Codes:** `200`, `400 HASH_MISMATCH` / `VALIDATION_ERROR`, `401`, `403 FORBIDDEN` / `FORBIDDEN_AGENT_SELF_APPROVAL` / `FORBIDDEN_WORKSPACE_ACCESS`, `404 NOT_FOUND`, `409 INVALID_STATUS` / `STALE_PAYLOAD_HASH` / `CONFLICT`.

---

### 2.8 `GET /v1/approvals/:id/audit` — Retrieve Immutable Approval Audit Trail

Returns chronological `ApprovalAuditEntry[]` records for a single approval request (also batched inside `GET /v1/cycles/:id/status` as `approvalAuditHistory`). Implemented in [approvals.ts](file:///C:/Users/dhira/Downloads/infloura-clean-recovery/apps/api/src/routes/v1/approvals.ts).

- **Authentication & Permission:** Required scope `approvals:read`.
- **Workspace Requirement:** `VIEWER` role on `x-workspace-id` (must match linked draft's `workspaceId`).
- **Success Response (`200 OK`):** `createApiResponseSchema(z.array(ApprovalAuditEntrySchema))`
  ```json
  {
    "success": true,
    "data": [
      {
        "id": "aud_...",
        "approvalId": "appr_123",
        "previousStatus": "PENDING",
        "newStatus": "PENDING",
        "actor": "HUMAN_OPERATOR",
        "metadata": {
          "action": "DRAFT_EDITED",
          "editorSubject": "user_alpha",
          "editedFields": ["title", "body"],
          "previousPayloadHash": "old_...",
          "newPayloadHash": "new_..."
        },
        "createdAt": "2026-12-07T03:31:00.000Z"
      }
    ],
    "timestamp": "2026-12-07T03:32:30.000Z"
  }
  ```
- **Status Codes & Error Codes:** `200`, `400 INVALID_WORKSPACE_HEADER`, `401`, `403 FORBIDDEN` / `FORBIDDEN_WORKSPACE_ACCESS`, `404 NOT_FOUND`.

---

## 3. Recommended UI Workflow Sequence for Kunal

1. **Create Campaign:** `POST /v1/cycles` (with `brief`, `x-workspace-id`, `campaignExecutionMode: "DRY_RUN_EXPORT"`).
2. **Load Review Screen:** `GET /v1/cycles/:id/status` (with `x-workspace-id`) -> render `intelligence` (explicitly distinguishing `researchFindings` vs `mockFixtures` vs `generatedAssumptions`), `strategy`, `drafts`, `approvals`, and `approvalAuditHistory`.
3. **Optional Inline Edit / Revision Fix:** `PATCH /v1/content-drafts/:draftId` -> store the newly returned `payloadHash` (and `createdApproval.id` if the draft had previously been `REJECTED` or `REVISION_REQUESTED`).
4. **Decide Each Draft:** Call `POST /v1/approvals/:approvalId/approve`, `POST /v1/approvals/:approvalId/reject`, or `POST /v1/approvals/:approvalId/request-revision` with current `expectedPayloadHash`. Refresh `GET /v1/cycles/:id/status` after each decision.
5. **Final State:** Once every required draft approval resolves to `APPROVED`, the cycle finishes automatically with `cycle.state === "COMPLETED"` and `dryRunResult` (`mode: "DRY_RUN_EXPORT"`, `externalPublishingDisabled: true`, `outboxDispatched: false`, `publishedCount: 0`, `outboxEnqueuedCount: 0`).
